import { File, Paths } from "expo-file-system";
import { getDatabase } from "@/database";
import { DEFAULT_USER_ID } from "@/constants/app";
import { settingsStorage } from "@/services/storage";
import { getStatementPasswordForAccount } from "@/services/vault";
import { existingSessionFor, getSavedSuffixMap, reconcileStatement } from "@/services/reconciliation/auto-reconcile";
import { carryOverWork, deleteSession, getSessionsOverlapping } from "@/services/reconciliation/reconciliation-crud";
import { parsePdfStatement, PdfPasswordError } from "@/services/reconciliation/pdf-parser";
import { parseXlsFile, ParseError, XlsPasswordError, type ParsedStatement } from "@/services/reconciliation/xls-parser";
import type { StatementFileKind } from "./mime";
import type { SenderOrg } from "./senders";
import { READ_REFUSED } from "./store";

/**
 * A statement that arrived by email (docs/EMAIL_IMAP_PROPOSAL.md 10.1): unlock it with the saved
 * statement password, read it with the existing readers, work out its account, and reconcile it
 * unattended into a session you finish in the reconciliation screen. The file lives in the cache
 * folder only while it's read.
 *
 * Reading files safely (10.4): a PDF must start with %PDF, an XLSX's unpacked size is capped, a
 * read has a time limit, and a crash marker set before reading lets the next check set the email
 * aside instead of crashing again.
 */

export type StatementOutcome =
  | { status: "reconciled"; sessionId: string; accountId: string; matched: number; unmatched: number; total: number; unlockedWith: "saved_password" | "no_password" }
  | { status: "already_done"; sessionId: string; accountId: string }
  | { status: "needs_password"; reason: string; accountIds: string[] }
  | { status: "needs_account"; reason: string }
  | { status: "couldnt_read"; reason: string };

const READ_TIMEOUT_MS = 90_000;
const MAX_XLSX_UNPACKED = 60 * 1024 * 1024;
export const READING_MARKER_KEY = "email_reading_file";

/** The email whose file was being read when the app last died, if any. Cleared on read. */
export function takeCrashMarker(): string | null {
  const id = settingsStorage.getString(READING_MARKER_KEY) ?? null;
  if (id) settingsStorage.delete(READING_MARKER_KEY);
  return id;
}

/** Quick checks before a file is handed to a reader. Returns a reason when it's refused. */
export function refuseFile(bytes: Uint8Array, kind: StatementFileKind): string | null {
  if (kind === "pdf") {
    const head = String.fromCharCode(...Array.from(bytes.subarray(0, 1024)));
    return head.includes("%PDF-") ? null : READ_REFUSED.notPdf;
  }
  if (kind === "xlsx") {
    const unpacked = zipUnpackedSize(bytes);
    if (unpacked == null) return READ_REFUSED.notXlsx;
    if (unpacked > MAX_XLSX_UNPACKED) return READ_REFUSED.tooBig;
    return null;
  }
  // XLS (old binary format): an OLE file starts D0 CF 11 E0. Some banks send HTML or text named .xls.
  const ole = bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0;
  const textual = /<(html|table)|\t/i.test(String.fromCharCode(...Array.from(bytes.subarray(0, 512))));
  return ole || textual ? null : READ_REFUSED.notXls;
}

/** Sum of the uncompressed sizes in a ZIP's central directory; null when it isn't a ZIP. */
export function zipUnpackedSize(b: Uint8Array): number | null {
  if (b.length < 22 || b[0] !== 0x50 || b[1] !== 0x4b) return null;
  // End of central directory: signature 50 4B 05 06, within the last 64 KB.
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65_557); i--) {
    if (b[i] === 0x50 && b[i + 1] === 0x4b && b[i + 2] === 0x05 && b[i + 3] === 0x06) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return null;
  const u16 = (o: number) => b[o] | (b[o + 1] << 8);
  const u32 = (o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
  const entries = u16(eocd + 10);
  let p = u32(eocd + 16);
  let total = 0;
  for (let n = 0; n < entries; n++) {
    if (p + 46 > b.length || u32(p) !== 0x02014b50) return null;
    total += u32(p + 24);
    p += 46 + u16(p + 28) + u16(p + 30) + u16(p + 32);
  }
  return total;
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new ParseError("Reading the statement took too long.")), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

const squash = (s: string | null | undefined) => (s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");

interface AccountLite {
  id: string;
  bank_name: string | null;
  account_identifier: string | null;
  account_type: string;
}

/** The sender's accounts in Arth: same bank by name (first word, so "HDFC" fits "HDFC Bank"). */
async function accountsOfOrg(org: SenderOrg): Promise<AccountLite[]> {
  const rows = await getDatabase().getAllAsync<AccountLite>(
    `SELECT id, bank_name, account_identifier, account_type FROM financial_accounts
      WHERE user_id = ? AND is_active = 1 AND closed_at IS NULL
        AND account_type IN ('savings', 'bank', 'credit_card', 'wallet');`,
    DEFAULT_USER_ID,
  );
  // "SBI" and "State Bank of India" both name SBI's accounts.
  const keys = Array.from(new Set([org.bank, org.name].map((n) => squash(n.split(/\s+/)[0])).filter((k) => k.length >= 3)));
  return rows.filter((a) => keys.some((k) => squash(a.bank_name).includes(k)));
}

/** Every other open account, for its saved statement password. */
async function otherAccounts(exclude: string[]): Promise<AccountLite[]> {
  const rows = await getDatabase().getAllAsync<AccountLite>(
    `SELECT id, bank_name, account_identifier, account_type FROM financial_accounts
      WHERE user_id = ? AND is_active = 1 AND closed_at IS NULL;`,
    DEFAULT_USER_ID,
  );
  return rows.filter((r) => !exclude.includes(r.id));
}

/** Opening a PDF with a wrong password is quick, but don't try for ever. */
const MAX_PASSWORD_TRIES = 12;

async function accountById(id: string): Promise<AccountLite | null> {
  return getDatabase().getFirstAsync<AccountLite>(`SELECT id, bank_name, account_identifier, account_type FROM financial_accounts WHERE id = ?;`, id);
}

async function parseFile(uri: string, bytes: Uint8Array, kind: StatementFileKind, filename: string, password?: string): Promise<ParsedStatement> {
  if (kind === "pdf") return withTimeout(parsePdfStatement(uri, filename, password), READ_TIMEOUT_MS);
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  return parseXlsFile(buffer, filename, password);
}

const isPasswordError = (e: unknown) => e instanceof PdfPasswordError || e instanceof XlsPasswordError;

export async function readEmailedStatement(params: {
  emailMessageId: string;
  /** The email's Gmail id, for the crash marker. */
  gmMsgId: string;
  org: SenderOrg;
  bytes: Uint8Array;
  kind: StatementFileKind;
  filename: string;
  /** The account you chose for it (Bank emails → the statement). */
  accountId?: string | null;
}): Promise<StatementOutcome> {
  const { bytes, kind, org } = params;
  const refused = refuseFile(bytes, kind);
  if (refused) return { status: "couldnt_read", reason: refused };

  const safeName = `email-statement-${params.emailMessageId.replace(/[^a-z0-9-]/gi, "")}.${kind}`;
  const file = new File(Paths.cache, safeName);
  try {
    if (file.exists) file.delete();
    file.create();
    file.write(bytes);
  } catch {
    return { status: "couldnt_read", reason: "Couldn't save the statement to read it." };
  }

  settingsStorage.set(READING_MARKER_KEY, params.gmMsgId);
  try {
    const ofOrg = await accountsOfOrg(org);
    const chosen = params.accountId && !ofOrg.some((a) => a.id === params.accountId) ? await accountById(params.accountId) : null;
    const candidates = chosen ? [chosen, ...ofOrg] : ofOrg;
    // Try without a password first, then each saved password for this sender's accounts.
    const tries: { accountId: string | null; password: string | undefined }[] = [{ accountId: null, password: undefined }];
    for (const a of candidates) {
      const pwd = await getStatementPasswordForAccount(a.id);
      if (pwd && !tries.some((t) => t.password === pwd)) tries.push({ accountId: a.id, password: pwd });
    }
    // Then the other accounts' passwords: an account whose bank name doesn't match the sender
    // ("Flipkart card"), or a password saved against another account, still opens it. These only
    // unlock: which account it is still comes from the sender's accounts and the file's digits.
    const others = await otherAccounts(candidates.map((c) => c.id));
    for (const a of others) {
      if (tries.length >= MAX_PASSWORD_TRIES) break;
      const pwd = await getStatementPasswordForAccount(a.id);
      if (pwd && !tries.some((t) => t.password === pwd)) tries.push({ accountId: a.id, password: pwd });
    }

    let parsed: ParsedStatement | null = null;
    let unlockedBy: string | null = null;
    let locked = false;
    for (const t of tries) {
      try {
        parsed = await parseFile(file.uri, bytes, kind, params.filename, t.password);
        unlockedBy = t.password ? t.accountId : null;
        break;
      } catch (e) {
        if (isPasswordError(e)) {
          locked = true;
          continue;
        }
        if (e instanceof ParseError) return { status: "couldnt_read", reason: e.message };
        return { status: "couldnt_read", reason: "The statement reader couldn't open this file." };
      }
    }
    if (!parsed) {
      return locked
        ? {
            status: "needs_password",
            reason: tries.length > 1 ? "None of the saved statement passwords opened it." : "No statement password saved for this bank.",
            accountIds: candidates.map((c) => c.id),
          }
        : { status: "couldnt_read", reason: "The statement reader couldn't open this file." };
    }

    // Which account: the file's digits, then what you said before, then the only candidate.
    let accountId: string | null = params.accountId ?? null;
    const suffix = parsed.detectedAccountSuffix;
    if (suffix && !accountId) {
      accountId = getSavedSuffixMap()[suffix] ?? null;
      if (!accountId) {
        const fits = (c: AccountLite) => !!c.account_identifier && (c.account_identifier.endsWith(suffix) || suffix.endsWith(c.account_identifier));
        const byDigits = candidates.filter(fits);
        if (byDigits.length === 1) accountId = byDigits[0].id;
        // None at the sender's bank by name: an account named otherwise ("Flipkart card") with these digits.
        // Only when that account's own password opened the file, or the file names its bank: digits
        // alone could put the statement of an account not in Arth on another bank's card.
        if (byDigits.length === 0) {
          const elsewhere = others.filter((c) => ["savings", "bank", "credit_card", "wallet"].includes(c.account_type) && fits(c));
          const bankKey = squash(parsed?.detectedBank?.trim().split(/\s+/)[0]);
          const named = (c: AccountLite) => bankKey.length >= 3 && squash(c.bank_name).includes(bankKey);
          if (elsewhere.length === 1 && (elsewhere[0].id === unlockedBy || named(elsewhere[0]))) accountId = elsewhere[0].id;
        }
      }
    }
    if (!accountId && unlockedBy && candidates.filter((c) => c.id === unlockedBy).length === 1 && !suffix) accountId = unlockedBy;
    if (!accountId && candidates.length === 1) accountId = candidates[0].id;
    if (!accountId) {
      return { status: "needs_account", reason: suffix ? `Account ending ${suffix} isn't one Arth knows for ${org.name}.` : `Couldn't tell which ${org.name} account this is.` };
    }

    const existing = await existingSessionFor(accountId, parsed);
    if (existing) return { status: "already_done", sessionId: existing.id, accountId };

    // Opened with a password saved for this very account (not another account's, not none).
    const ownPassword = unlockedBy != null && (unlockedBy === accountId || (await getStatementPasswordForAccount(accountId)) === tries.find((t) => t.accountId === unlockedBy)?.password);
    const before = parsed.startDate && parsed.endDate ? await getSessionsOverlapping(accountId, parsed.startDate, parsed.endDate) : [];
    const r = await reconcileStatement({
      accountId,
      parsed,
      filename: params.filename,
      unattended: true,
      origin: "email",
      emailMessageId: params.emailMessageId,
    });
    // One unfinished reconciliation per day of an account: this one takes over an overlapping one,
    // with the owner's matches and exclusions; a finished one lends its matches.
    const open = before.find((s) => s.status === "in_progress");
    const from = open ?? before.find((s) => s.status === "completed");
    if (from) {
      try {
        await carryOverWork(from.id, r.sessionId);
        if (open) await deleteSession(open.id);
      } catch {
        // The new reconciliation stands on its own; the old one is left as it was.
      }
    }
    return {
      status: "reconciled",
      sessionId: r.sessionId,
      accountId,
      matched: r.matched,
      unmatched: r.unmatched,
      total: r.total,
      unlockedWith: ownPassword ? "saved_password" : "no_password",
    };
  } finally {
    settingsStorage.delete(READING_MARKER_KEY);
    try {
      if (file.exists) file.delete();
    } catch {
      // The cache folder is cleared by Android anyway.
    }
  }
}
