/**
 * v15 Phase 2 — DB-backed SMS template fallback.
 *
 * This service kicks in ONLY when the hardcoded BANK_PATTERNS in
 * services/sms/bank-patterns.ts fail to match. It consults the
 * sms_template_patterns table (seeded from assets/data/sms-templates.json),
 * scopes to the sender-resolved bank when possible, and extracts a best-
 * effort ParsedSMS using named capture groups.
 *
 * Precedence (enforced by caller in sms-parser.ts):
 *   1. SKIP_PATTERNS (OTP, etc.)
 *   2. BANK_PATTERNS (hardcoded — v12 through v14 reality)
 *   3. tryTemplateMatch() — this file — flag-gated on v15_sms_template_fallback
 *   4. null (unrecognized)
 *
 * Key safety rules:
 *   - Templates with `bank_name` matching the sender-resolved bank are tried
 *     first. Only after those miss do we try `bank_name = '__generic__'`
 *     templates. This prevents, e.g., a Canara template matching a PNB SMS
 *     just because the regex happens to fit.
 *   - Confidence is fixed at 0.7 for template matches (vs 1.0 for hardcoded)
 *     so downstream code can distinguish.
 *   - reminder_hint matches are returned with skip=true so the parser keeps
 *     them out of the expense path — reminder-hints.ts owns the staging flow.
 */

import { getDatabase } from "@/database";
import { resolveBankFromSender } from "./lookup";
import { identifyBank } from "@/services/sms/bank-senders";
import type { ParsedSMS, TransactionType } from "@/services/sms/bank-patterns";
import { parseDateAny } from "@/services/sms/bank-patterns";
import { normalizeSms } from "@/services/sms/sms-normalize";
import { cleanCounterpartyName, inferDirection } from "@/services/sms/money-signals";
import { logger } from "@/utils/logger";

export interface TemplateRow {
  id: string;
  bank_name: string;
  template_id: string | null;
  pattern_regex: string;
  tx_type: string;
  priority: number;
  /** v15.5: 'system' (seeded from JSON) or 'user' (authored via Settings). */
  source: string | null;
  /** v15.11.0: sender-based routing. */
  sender_match_mode: string | null;
  sender_pattern: string | null;
}

/**
 * v15.11.0 — does an incoming SMS sender match the template's sender pattern?
 * The template's `sender_pattern` is stored upper-cased; we normalise the
 * incoming address the same way before comparing.
 */
export function senderMatches(
  row: TemplateRow,
  senderAddress: string,
  codeFromSender: string | null,
): boolean {
  if (!row.sender_match_mode || !row.sender_pattern) return false;
  const senderUp = senderAddress.toUpperCase();
  const pat = row.sender_pattern.toUpperCase();
  switch (row.sender_match_mode) {
    case "exact":
      return senderUp === pat;
    case "contains":
      return senderUp.includes(pat);
    case "code":
    default:
      return codeFromSender != null && codeFromSender === pat;
  }
}

const TX_TYPE_ALIASES: Record<string, TransactionType> = {
  debit: "debit",
  credit: "credit",
  upi_debit: "upi_debit",
  upi_credit: "upi_credit",
  cc_debit: "debit",
  cc_credit: "credit",
  refund: "refund",
  balance_inquiry: "balance_inquiry",
  reminder_hint: "amount_due_reminder",
};

function parseAmount(raw: string): number {
  // Commas and any padding a sender puts inside the number ("1, 234 . 50").
  const cleaned = raw.replace(/[,\s]/g, "").trim();
  const n = parseFloat(cleaned);
  return Number.isFinite(n) ? n : 0;
}

function normaliseMerchant(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim().replace(/\s+/g, " ").replace(/[.,-]+$/, "");
  if (trimmed.length === 0 || trimmed.length > 200) return null;
  return trimmed;
}

// ── Caches for scanning ──
// A scan runs every message through every candidate template. Fetching the template rows,
// resolving the sender's bank and compiling each pattern used to happen once per MESSAGE; with
// many user templates that made scans noticeably slower. All three are cached here and cleared by
// invalidateTemplateCache() - called on every template write, after built-in templates are
// seeded, and after a backup restore. (Not keyed on the data version: a scan bumps that itself
// every time it adds a transaction, which would empty the cache mid-scan.)
const rowsByBank = new Map<string, Promise<TemplateRow[]>>();
const bankBySender = new Map<string, Promise<string | null>>();
const compiled = new Map<string, RegExp | null>();
let senderScopedRows: Promise<{ sender_match_mode: string | null; sender_pattern: string | null }[]> | null = null;

export function invalidateTemplateCache(): void {
  rowsByBank.clear();
  bankBySender.clear();
  compiled.clear();
  senderScopedRows = null;
}

function compile(pattern: string): RegExp | null {
  if (compiled.has(pattern)) return compiled.get(pattern)!;
  let re: RegExp | null;
  try {
    re = new RegExp(pattern, "i");
  } catch {
    re = null;
  }
  compiled.set(pattern, re);
  return re;
}

/** The user's sender-scoped template rows, read once until a template changes. */
export function getSenderScopedUserRows(): Promise<{ sender_match_mode: string | null; sender_pattern: string | null }[]> {
  if (!senderScopedRows) {
    senderScopedRows = getDatabase()
      .getAllAsync<{ sender_match_mode: string | null; sender_pattern: string | null }>(
        `SELECT sender_match_mode, sender_pattern
           FROM sms_template_patterns
          WHERE source = 'user' AND deleted_at IS NULL
            AND sender_pattern IS NOT NULL
            AND sender_match_mode IS NOT NULL;`,
      )
      .catch((e) => {
        senderScopedRows = null;
        throw e;
      });
  }
  return senderScopedRows;
}

export function resolveSenderBank(senderAddress: string): Promise<string | null> {
  let hit = bankBySender.get(senderAddress);
  if (!hit) {
    hit = resolveSenderBankUncached(senderAddress);
    bankBySender.set(senderAddress, hit);
  }
  return hit;
}

async function resolveSenderBankUncached(senderAddress: string): Promise<string | null> {
  const hardcoded = identifyBank(senderAddress);
  if (hardcoded) return hardcoded.bank;
  const codeMatch = senderAddress.toUpperCase().match(/[A-Z]{4,}/);
  if (!codeMatch) return null;
  return resolveBankFromSender(codeMatch[0]);
}

/**
 * Try to match an SMS body against bank-scoped and generic templates in
 * sms_template_patterns. Returns a ParsedSMS on match, null otherwise.
 */
export async function tryTemplateMatch(
  body: string,
  senderAddress: string,
): Promise<ParsedSMS | null> {
  const db = getDatabase();
  const bank = await resolveSenderBank(senderAddress);

  // v15.10.1: compile-time patterns live in normalized-space (lowercased,
  // comma-stripped, URL-wildcarded, etc.), so match-side must run the
  // incoming SMS through the same pipeline before applying the regex.
  const normalizedBody = normalizeSms(body).text;

  // v15.11.0: extract the DLT code ONCE — reused for every candidate row's
  // `code`-mode senderMatches() check.
  const codeFromSender =
    senderAddress.toUpperCase().match(/[A-Z]{4,}/)?.[0] ?? null;

  let rows: TemplateRow[];
  try {
    const key = bank ?? "";
    let pending = rowsByBank.get(key);
    if (!pending) {
      // v15.11.0: widen the fetch — a user template may match by sender pattern without matching
      // `bank_name` at all (e.g. wallets where the app doesn't know the brand). Fetch any row for
      // the resolved bank or __generic__, plus any user row with a sender pattern (filtered by
      // sender in JS below). Ordering: system first, then user; bank-scoped ahead of __generic__.
      pending = db.getAllAsync<TemplateRow>(
        `SELECT id, bank_name, template_id, pattern_regex, tx_type, priority, source,
                sender_match_mode, sender_pattern
         FROM sms_template_patterns
         WHERE (bank_name = ? OR bank_name = '__generic__'
            OR (sender_pattern IS NOT NULL AND source = 'user'))
           AND (deleted_at IS NULL)
         ORDER BY
           CASE WHEN sender_pattern IS NOT NULL THEN 0 ELSE 1 END,
           CASE WHEN bank_name = '__generic__' THEN 1 ELSE 0 END,
           CASE WHEN COALESCE(source, 'system') = 'system' THEN 0 ELSE 1 END,
           priority ASC;`,
        key,
      );
      rowsByBank.set(key, pending);
      pending.catch(() => rowsByBank.delete(key));
    }
    rows = await pending;
  } catch (e) {
    logger.warn("Template match: DB fetch failed (non-fatal):", e);
    return null;
  }

  for (const row of rows) {
    // v15.11.0: if this row is sender-scoped, it ONLY applies when the
    // incoming sender matches. Skip otherwise — prevents one user's
    // TataNeu template from accidentally matching an Axis SMS.
    if (row.sender_match_mode && row.sender_pattern) {
      if (!senderMatches(row, senderAddress, codeFromSender)) continue;
    }
    const parsed = matchTemplateRow(row, normalizedBody, bank);
    if (parsed) return parsed;
  }

  return null;
}


/**
 * Run ONE template row against an already-normalised SMS body. Returns the parse, or null when
 * the row doesn't match (or matched without an amount). Sender scoping is the caller's job.
 * Shared by the live matcher and by reading the Unrecognised backlog with a new template.
 */
export function matchTemplateRow(row: TemplateRow, normalizedBody: string, bank: string | null): ParsedSMS | null {
  // A balance_inquiry row is a helper pattern (a balance, an amount, an account number, a UPI ref),
  // never a reading of a whole message. Returning it as one made the built-in
  // generic_amount_extractor ("INR <amount>" anywhere) read every message no bank pattern knew as a
  // balance check, which is then quietly ignored: real debits were dropped and never reached the
  // on-device AI. Not a match, so the message stays Unrecognised (and the AI reads it).
  if (row.tx_type === "balance_inquiry") return null;

  const regex = compile(row.pattern_regex);
  if (!regex) return null;

  const match = regex.exec(normalizedBody);
  if (!match) return null;

  const groups = match.groups ?? {};
  const amountRaw = groups["amount"];
  // "auto": money in / out / refund from the words, nearest to the amount.
  let txType: TransactionType = TX_TYPE_ALIASES[row.tx_type] ?? "debit";
  let autoUnsure = false;
  // A transfer template reads its side the same way: money leaving, or money arriving.
  const declaredTransfer = row.tx_type === "transfer";
  if (row.tx_type === "auto" || declaredTransfer) {
    const amountAt = amountRaw ? normalizedBody.indexOf(amountRaw, match.index) : normalizedBody.length;
    const dir = inferDirection(normalizedBody, amountAt >= 0 ? amountAt : normalizedBody.length);
    txType = declaredTransfer && dir.type === "refund" ? "debit" : dir.type;
    autoUnsure = !dir.confident;
  }
  // v15.5: user-authored templates get lower confidence than system ones
  // so downstream (review queue, smart rules) can treat them more
  // cautiously if needed.
  const confidence = autoUnsure ? 0.3 : row.source === "user" ? 0.5 : 0.7;

  // v15.10.0: account capture can be either last-3-6 digits of a card/
  // savings (populate cardLast4, existing behavior) OR a multi-word
  // nickname for a wallet (populate accountNickname, new). Downstream
  // linkExpenseToAccount decides which field to match against.
  const accountRaw = groups["account"];
  const isAllDigits = accountRaw != null && /^\d+$/.test(accountRaw);
  const cardLast4 = isAllDigits ? accountRaw.slice(-4) : null;
  const accountNickname = !isAllDigits && accountRaw ? accountRaw.trim() : null;

  // "17 - 10 - 26" -> "17-10-26": drop padding around separators before reading the date.
  const parsedDate = groups["date"] ? parseDateAny(groups["date"].trim().replace(/\s*([-/.:])\s*/g, "$1")) : null;

  // Name / other account tagged on the template feed own-account transfer detection.
  const counterpartyName = groups["counterparty"] ? cleanCounterpartyName(groups["counterparty"]) : null;
  const otherDigits = groups["other_account"]?.replace(/\D/g, "") ?? "";
  const counterpartyAcctLast4 = otherDigits.length >= 3 ? otherDigits.slice(-4) : null;

  // reminder_hint matches are staged by reminder-hints.ts; we still return
  // a ParsedSMS so the parser records the SMS in pending_sms, but mark it
  // skip so it doesn't flow into the expense path.
  if (row.tx_type === "reminder_hint") {
    return {
      amount: amountRaw ? parseAmount(amountRaw) : 0,
      merchant: normaliseMerchant(groups["merchant"]),
      cardLast4,
      accountNickname,
      date: parsedDate,
      // v15.11.0: sender-scoped templates may be for brands the app
      // doesn't recognise (wallets, new fintechs). Prefer the template's
      // own bank_name when sender routing matched, falling back to the
      // DLT-resolved bank for legacy bank-scoped matches.
      bank: (row.sender_match_mode && row.bank_name) ? row.bank_name : (bank ?? "Unknown"),
      type: txType,
      skip: true,
      confidence,
      dueDate: groups["dueDate"] ?? null,
      isForecast: false,
      upiRef: groups["ref"] ?? null,
    };
  }

  // A card message's "Avl limit" tagged as the balance is the card's available limit, not a bank
  // balance - reported as such so the account is treated as a card.
  const balanceRaw = groups["balance"];
  let isCardLimit = false;
  if (balanceRaw) {
    const at = normalizedBody.indexOf(balanceRaw, match.index);
    const before = normalizedBody.slice(Math.max(0, at - 24), Math.max(0, at)).toLowerCase();
    isCardLimit = /(?:limit|lmt)/.test(before) && !/bal/.test(before);
  }

  // Balance-only / merchant-only patterns that never carry an amount are
  // not expenses on their own — skip so they don't land in pending_sms as
  // a 0-rupee transaction.
  if (!amountRaw) return null;
  const amount = parseAmount(amountRaw);
  if (amount <= 0) return null;

  return {
    amount,
    merchant: normaliseMerchant(groups["merchant"]) ?? counterpartyName,
    cardLast4,
    accountNickname,
    date: parsedDate,
    bank: bank ?? "Unknown",
    type: txType,
    skip: false,
    confidence,
    dueDate: null,
    isForecast: false,
    upiRef: groups["ref"] ?? null,
    availableBalance: balanceRaw && !isCardLimit ? parseAmount(balanceRaw) : null,
    ...(balanceRaw && isCardLimit ? { availableCreditLimit: parseAmount(balanceRaw) } : {}),
    counterpartyName,
    counterpartyAcctLast4,
    ...(declaredTransfer ? { declaredTransfer: true } : {}),
    _matchSource: "template" as const,
    _matchedTemplateId: row.id,
  };
}

// Exposed for unit tests.
export const __test__ = { senderMatches };
