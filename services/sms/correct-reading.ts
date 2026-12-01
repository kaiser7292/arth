/**
 * Putting a misread bank message right, from Scan history.
 *
 * Arth (a pattern, a template) can read a message wrongly or not at all. From the message in
 * Scan history the person can:
 *  - correct the reading (money in or out, amount, merchant, account) and add it to Catch Up, or
 *  - hand it to the on-device AI to read.
 * Either way it goes through the same path as any scan (processParseResults: ignored accounts,
 * start date, duplicates, account linking, Smart Rules) and waits in Catch Up for approval.
 *
 * Also here: a one-time re-read of messages the built-in helper templates swallowed. Until 5.2.8
 * generic_amount_extractor read any "INR <amount>" message no bank pattern knew as a balance
 * check, which is quietly ignored (sms-template-matcher.ts, matchTemplateRow).
 */

import { DEFAULT_USER_ID } from "@/constants/app";
import { getDatabase } from "@/database";
import { isAiReadingOn } from "@/services/ai/ai-reading";
import { tryTemplateMatch } from "@/services/public-data/sms-template-matcher";
import { bumpDataVersion } from "@/services/settings";
import { settingsStorage } from "@/services/storage";
import { parseBankSMS, type ParsedSMS } from "@/services/sms/bank-patterns";
import { identifyBank } from "@/services/sms/bank-senders";
import { isIgnoredAccount } from "@/services/account-ignore";
import { enrichParsedSms } from "@/services/sms/sms-parser";
import { processParseResults } from "@/services/sms/sms-to-expense";
import { formatLocalDate } from "@/utils/fiscal-year";
import { generateUUID } from "@/utils/uuid";
import { logger } from "@/utils/logger";

/** The message as Scan history knows it. The body there may be cut at 500 characters. */
export interface ScanMessage {
  pendingSmsId: string | null;
  body: string;
  address: string | null;
  smsDate: number;
}

export interface Correction {
  type: "debit" | "credit";
  amount: number;
  merchant: string | null;
  /** The account's last digits, when the person gave them. */
  last4: string | null;
}

interface Row {
  id: string;
  address: string;
  body: string;
  sms_date: number;
  status: string;
  expense_id: string | null;
}

/**
 * Whether Arth already recorded this message: processed into a live transaction, or processed with
 * no transaction of its own (a card bill payment turned into a transfer, a bounce, a reminder).
 * A transaction the person rejected or deleted doesn't count: the message can be read again.
 */
async function recorded(row: Row): Promise<{ done: boolean; expenseId: string | null }> {
  if (row.expense_id) {
    const e = await getDatabase().getFirstAsync<{ status: string; deleted_at: string | null }>(
      `SELECT status, deleted_at FROM expenses WHERE id = ?;`,
      row.expense_id,
    );
    if (e && e.status !== "rejected" && e.deleted_at == null) return { done: true, expenseId: row.expense_id };
    await getDatabase().runAsync(`UPDATE pending_sms SET expense_id = NULL WHERE id = ?;`, row.id);
    return { done: false, expenseId: null };
  }
  return { done: row.status === "processed", expenseId: null };
}

/** The account digits the message names ("A/c XX4821", "card ending 5806"), if any. Pure. */
export function digitsInMessage(body: string): string | null {
  const fromPattern = parseBankSMS(body)?.cardLast4;
  if (fromPattern) return fromPattern;
  const m = /(?:a\/c|ac|account|acct|card)[\s*\-]*(?:no\.?\s*|ending\s*(?:in\s*)?)?[xX*.]*(\d{3,6})\b/i.exec(body);
  return m ? m[1].slice(-4) : null;
}

const PREVIEW = 500;

/**
 * The pending_sms row for a Scan history message: by id when the scan recorded it, else by its
 * date and text. Messages no scan kept (an OTP, say) get a row now, so they can be corrected too.
 */
export async function findOrKeepMessage(m: ScanMessage, userId: string = DEFAULT_USER_ID): Promise<Row> {
  const db = getDatabase();
  if (m.pendingSmsId) {
    const row = await db.getFirstAsync<Row>(`SELECT id, address, body, sms_date, status, expense_id FROM pending_sms WHERE id = ?;`, m.pendingSmsId);
    if (row) return row;
  }
  const prefix = m.body.endsWith("…") ? m.body.slice(0, -1) : m.body;
  const same = await db.getAllAsync<Row>(
    `SELECT id, address, body, sms_date, status, expense_id FROM pending_sms WHERE user_id = ? AND sms_date = ?;`,
    userId,
    m.smsDate,
  );
  const found = same.find((r) => r.body.slice(0, PREVIEW) === prefix.slice(0, PREVIEW) || r.body === prefix);
  if (found) return found;

  const id = generateUUID();
  const address = m.address ?? "";
  await db.runAsync(
    `INSERT INTO pending_sms (id, user_id, sms_id, address, body, sms_date, status, error_message)
     VALUES (?, ?, ?, ?, ?, ?, 'failed', 'unrecognised');`,
    id,
    userId,
    `kept-${id}`,
    address,
    prefix,
    m.smsDate,
  );
  return { id, address, body: prefix, sms_date: m.smsDate, status: "failed", expense_id: null };
}

/** Pure: the person's correction in the shape a bank pattern produces. Exported for tests. */
export function correctionToParsed(c: Correction, sender: string, smsDate: number): ParsedSMS {
  const digits = c.last4?.replace(/\D/g, "") ?? "";
  return {
    amount: c.amount,
    merchant: c.merchant?.trim() || null,
    cardLast4: digits.length >= 3 ? digits.slice(-4) : null,
    date: formatLocalDate(new Date(smsDate)),
    bank: identifyBank(sender)?.bank ?? "Unknown",
    type: c.type,
    skip: false,
    confidence: 0.9,
    dueDate: null,
    isForecast: false,
  };
}

export type CorrectResult =
  | { kind: "added"; expenseId: string }
  /** Arth already recorded this message (expenseId null: as a transfer, a bounce or a reminder). */
  | { kind: "already"; expenseId: string | null }
  /** Arth didn't add it (ignored account, before the start date, a duplicate) or it failed. */
  | { kind: "not_added"; note: string };

/** Correct a message's reading and add it to Catch Up. */
export async function addCorrectedToCatchUp(m: ScanMessage, c: Correction): Promise<CorrectResult> {
  if (!(c.amount > 0)) return { kind: "not_added", note: "The amount must be more than zero." };
  const row = await findOrKeepMessage(m);
  const done = await recorded(row);
  if (done.done) return { kind: "already", expenseId: done.expenseId };

  // The person may leave the account blank: the digits in the message still link it, and still
  // keep out an account they chose to ignore.
  const sender = row.address || m.address || "";
  const correction = { ...c, last4: c.last4 || digitsInMessage(row.body) };
  const parsedBase = correctionToParsed(correction, sender, row.sms_date);
  if (isIgnoredAccount(parsedBase.bank, parsedBase.cardLast4)) {
    return { kind: "not_added", note: "This message is from an account you chose to ignore." };
  }

  const db = getDatabase();
  // Read again, by the person: no longer ignored, unrecognised, or waiting for the AI.
  await db.runAsync(
    `UPDATE pending_sms SET status = 'pending', error_message = NULL, processed_at = NULL,
       ai_status = CASE WHEN ai_status IN ('queued', 'retry') THEN NULL ELSE ai_status END
     WHERE id = ?;`,
    row.id,
  );
  const parsed = enrichParsedSms(parsedBase, row.body);
  try {
    const res = await processParseResults(DEFAULT_USER_ID, [{ pendingSmsId: row.id, parsed, rawBody: row.body, smsDate: row.sms_date }]);
    const expenseId = res.itemResults[0]?.expenseId ?? null;
    if (expenseId) {
      // A transfer between the person's own accounts pairs with its other half, as after a scan.
      try {
        const { settleTransfersAfterScan } = await import("@/services/transfer-detect");
        await settleTransfersAfterScan(DEFAULT_USER_ID, formatLocalDate(new Date(row.sms_date - 4 * 86400000)));
      } catch (e) {
        logger.warn("Correction: settling transfers failed (non-fatal)", e);
      }
      return { kind: "added", expenseId };
    }
    return {
      kind: "not_added",
      note: res.errors[0] ?? "Arth didn't add it: it already has this transaction, or the account is ignored or before your start date.",
    };
  } finally {
    bumpDataVersion();
  }
}

/**
 * Hand a message to the on-device AI: queued as Unrecognised, read right away by the caller
 * (runAiQueue with this id). Returns the row id, or the transaction it already became.
 */
export async function queueForAi(m: ScanMessage): Promise<{ id: string; already: boolean; expenseId: string | null }> {
  const row = await findOrKeepMessage(m);
  const done = await recorded(row);
  if (done.done) return { id: row.id, already: true, expenseId: done.expenseId };
  await getDatabase().runAsync(
    `UPDATE pending_sms SET status = 'failed', error_message = 'unrecognised', processed_at = NULL, ai_status = 'queued'
     WHERE id = ?;`,
    row.id,
  );
  bumpDataVersion();
  return { id: row.id, already: false, expenseId: null };
}

// ─── One-time re-read of swallowed messages ─────────────────────────────────

const REREAD_KEY = "sms_swallowed_reread_done";
/** How far back the re-read looks. */
const REREAD_DAYS = 400;
/** Let the screen breathe every this many messages: the re-read runs at app open. */
const REREAD_BATCH = 25;

/**
 * Messages marked ignored that neither a built-in pattern nor a template reads any more: the
 * generic helper templates swallowed them. Put back as Unrecognised (and queued for the AI when
 * it's on), once. Messages ignored for a real reason (a balance message, an ignored account) still
 * read, so they stay as they are. Returns how many came back.
 */
export async function rereadSwallowedOnce(userId: string = DEFAULT_USER_ID): Promise<number> {
  if (settingsStorage.getBoolean(REREAD_KEY)) return 0;
  const db = getDatabase();
  const rows = await db.getAllAsync<{ id: string; address: string; body: string }>(
    `SELECT id, address, body FROM pending_sms
      WHERE user_id = ? AND status = 'ignored' AND expense_id IS NULL AND ai_status IS NULL AND sms_date >= ?;`,
    userId,
    Date.now() - REREAD_DAYS * 86400000,
  );
  const ai = isAiReadingOn() ? "queued" : null;
  let back = 0;
  let looked = 0;
  for (const r of rows) {
    if (++looked % REREAD_BATCH === 0) await new Promise<void>((resolve) => setTimeout(resolve, 0));
    if (parseBankSMS(r.body)) continue;
    let template: ParsedSMS | null = null;
    try {
      template = await tryTemplateMatch(r.body, r.address);
    } catch (e) {
      logger.warn("Re-read: template match failed (non-fatal)", e);
      continue;
    }
    if (template) continue;
    await db.runAsync(
      `UPDATE pending_sms SET status = 'failed', error_message = 'unrecognised', processed_at = NULL, ai_status = ? WHERE id = ?;`,
      ai,
      r.id,
    );
    back++;
  }
  settingsStorage.set(REREAD_KEY, true);
  if (back > 0) bumpDataVersion();
  return back;
}

/** Who made each template: "user" (the person) or "system" (built into Arth). For Scan history. */
export async function templateSourcesOf(ids: string[]): Promise<Record<string, "user" | "system">> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return {};
  const rows = await getDatabase().getAllAsync<{ id: string; source: string | null }>(
    `SELECT id, source FROM sms_template_patterns WHERE id IN (${unique.map(() => "?").join(", ")});`,
    ...unique,
  );
  const out: Record<string, "user" | "system"> = {};
  for (const r of rows) out[r.id] = r.source === "user" ? "user" : "system";
  return out;
}
