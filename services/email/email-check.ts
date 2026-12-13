import { openMailConnection, type MailConnection } from "../../modules/arth-mail";
import { getDatabase } from "@/database";
import { DEFAULT_USER_ID } from "@/constants/app";
import { bumpDataVersion } from "@/services/settings";
import { settingsStorage } from "@/services/storage";
import { getStartDate } from "@/services/start-date";
import { isNotificationEnabled, sendLocalNotification } from "@/services/notifications";
import { isSmsDetectionEnabled } from "@/services/sms/sms-permissions";
import { saveScanRun, type ScanDetail, type ScanDetailCategory } from "@/services/sms/sms-scan-logging";
import { createExpenseFromSms } from "@/services/sms/sms-to-expense";
import { logger } from "@/utils/logger";
import { generateUUID } from "@/utils/uuid";
import { todayIso } from "@/utils/local-date";
import { ImapSession, HEADER_FIELDS, type FetchedHeaders, type OpenedMailbox } from "./imap/client";
import { ImapError } from "./imap/protocol";
import { decodeMimeWords, parseHeaders } from "./sender-check";
import { judgeSender, type Genuine, type SenderOrg, orgForDomain } from "./senders";
import { classifyEmail, type EmailKind } from "./classify";
import { addresseeOf, decodeTransfer, listParts, partText, statementFileKind, textPart } from "./mime";
import { readAlert, type AlertReading } from "./alerts/read-alert";
import { matchAlert } from "./alert-match";
import { suggestFromAlert } from "./suggestions";
import { readEmailedStatement, takeCrashMarker } from "./statements";
import { IMAP_HOST, IMAP_PORT, getAppPassword, getConnectedAddress, getEmailKinds, getLastCheckAt, getReadFrom, isAuthBroken, setAuthBroken, setLastCheckAt } from "./settings";
import { READ_REFUSED, setAsideUnreadStatements } from "./store";

/**
 * One email check (docs/EMAIL_IMAP_PROPOSAL.md 3.2), like runSmsScan for SMS:
 *  1. connect, log in, open All Mail read-only;
 *  2. find emails not seen yet (by UID; by date after a UIDVALIDITY change);
 *  3. read their headers and list of parts; work out the sender, whether it's genuine, its kind;
 *  4. download only what each kind needs;
 *  5. alerts: match to Arth, suggest details, or wait for the SMS; statements: reconcile;
 *  6. try waiting alerts again, and send those that waited long enough to the review queue;
 *  7. log the check in Scan history; notify once if something needs you.
 *
 * Never more than one check at a time: a check already running is joined, and a lock shared with
 * the background job expires after 6 minutes so a check that died can't block the next one.
 */

export type EmailStatus =
  | "matched"
  | "suggested"
  | "missing_added"
  | "waiting"
  | "needs_look"
  | "needs_password"
  | "reconciled"
  | "couldnt_read"
  | "handled"
  | "ignored"
  | "error";

export interface EmailCheckOutcome {
  status: "done" | "busy" | "not_connected" | "auth" | "error" | "stopped";
  runId: string | null;
  read: number;
  counts: Partial<Record<EmailStatus, number>>;
  needsYou: { missing: number; statements: number; details: number; look: number };
  error: string | null;
}

export interface EmailCheckOptions {
  manual: boolean;
  /** Approve / Reject notifications for transactions it adds: the background job only, as for SMS. */
  notify?: boolean;
  /** Fetch statements waiting for a password again now (default: when manual). Not from Home's Scan. */
  retryPasswords?: boolean;
  /** Tests pass a fake server. */
  connect?: (host: string, port: number) => Promise<MailConnection>;
  now?: () => number;
}

const LOCK_KEY = "email_check_lock";
const LOCK_MS = 6 * 60_000;
const MAX_EMAILS = 200;
const MAX_CHECK_MS = 5 * 60_000;
const MAX_TEXT_BYTES = 1024 * 1024;
/** How long an alert with no transaction waits for its SMS. Banks send the SMS first, within minutes. */
const WAIT_MS = 2 * 60 * 60_000;
const FETCH_BATCH = 25;
/** Statements waiting for a password are tried again at most this often, unless you ask. */
const PASSWORD_RETRY_MS = 20 * 60 * 60_000;

let running: Promise<EmailCheckOutcome> | null = null;

export function runEmailCheck(opts: EmailCheckOptions): Promise<EmailCheckOutcome> {
  if (running) return running;
  const p = (async () => {
    const now = opts.now ?? Date.now;
    const held = settingsStorage.getNumber(LOCK_KEY);
    if (held != null && held > now()) return emptyOutcome("busy");
    settingsStorage.set(LOCK_KEY, now() + LOCK_MS);
    try {
      return await doCheck(opts);
    } finally {
      settingsStorage.delete(LOCK_KEY);
    }
  })();
  running = p;
  p.finally(() => {
    if (running === p) running = null;
  }).catch(() => undefined);
  return p;
}

/** True when the last check was longer ago than `hours` (or never). For the check on opening Arth. */
export function emailCheckDue(hours = 6, now = Date.now()): boolean {
  const last = getLastCheckAt();
  return last == null || now - last > hours * 3600_000;
}

function emptyOutcome(status: EmailCheckOutcome["status"], error: string | null = null): EmailCheckOutcome {
  return { status, runId: null, read: 0, counts: {}, needsYou: { missing: 0, statements: 0, details: 0, look: 0 }, error };
}

const MONTHS: Record<string, number> = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };

/** IMAP INTERNALDATE ("08-Dec-2026 10:22:33 +0530") as ms. Not Date.parse: its formats vary by engine. */
export function parseInternalDate(s: string | null): number | null {
  const m = s ? /^\s*(\d{1,2})-([A-Za-z]{3})-(\d{4}) (\d{2}):(\d{2}):(\d{2}) ([+-])(\d{2})(\d{2})/.exec(s) : null;
  if (!m) return null;
  const mon = MONTHS[m[2].toLowerCase()];
  if (mon == null) return null;
  const utc = Date.UTC(Number(m[3]), mon, Number(m[1]), Number(m[4]), Number(m[5]), Number(m[6]));
  const offset = (Number(m[8]) * 60 + Number(m[9])) * (m[7] === "-" ? -1 : 1);
  return utc - offset * 60_000;
}

/** SQLite's datetime('now') format (UTC), so it compares with created_at columns. */
function sqlTime(ms: number): string {
  return new Date(ms).toISOString().replace("T", " ").slice(0, 19);
}

function shiftDay(day: string, days: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

interface Handled {
  emailId: string;
  status: EmailStatus;
  kind: EmailKind;
  sender: string | null;
  amount: number | null;
  merchant: string | null;
  direction: string | null;
  reason: string | null;
  receivedMs: number | null;
  createdExpenseId: string | null;
  suggestions: number;
}

const CATEGORY: Record<EmailStatus, ScanDetailCategory> = {
  matched: "email_matched",
  suggested: "email_suggested",
  missing_added: "email_missing",
  waiting: "email_waiting",
  needs_look: "email_needs_look",
  needs_password: "email_statement",
  reconciled: "email_statement",
  couldnt_read: "email_couldnt_read",
  handled: "email_handled",
  ignored: "email_ignored",
  error: "email_error",
};

/** Which emails to read: newer than the highest UID seen, or by date after a UIDVALIDITY change. */
async function newUids(session: ImapSession, box: OpenedMailbox, now: number): Promise<number[]> {
  const db = getDatabase();
  const max = await db.getFirstAsync<{ m: number | null }>(`SELECT MAX(uid) AS m FROM email_messages WHERE uid_validity = ?;`, box.uidValidity);
  if (max?.m != null) return session.uidsFrom(max.m + 1);
  const seenAny = await db.getFirstAsync<{ n: number }>(`SELECT COUNT(*) AS n FROM email_messages;`);
  let from: string;
  if (seenAny?.n) {
    // The mailbox was renumbered: search by date from the last check, minus a day.
    const last = getLastCheckAt();
    from = shiftDay(last ? new Date(last + 330 * 60_000).toISOString().slice(0, 10) : todayIso(), -1);
  } else {
    // First read: from where you chose, else Arth's start date, else 90 days back.
    from = getReadFrom() ?? getStartDate() ?? shiftDay(new Date(now).toISOString().slice(0, 10), -90);
  }
  return session.uidsSince(from);
}

function headerValue(block: string, name: string): string | null {
  return parseHeaders(block).find((h) => h.name === name)?.value ?? null;
}

/** "Name <a@b.com>" → "a@b.com". */
function senderAddress(from: string | null): string | null {
  if (!from) return null;
  const m = /<([^<>]+)>\s*$/.exec(from);
  return (m ? m[1] : from).trim().toLowerCase() || null;
}

async function insertEmail(row: {
  id: string;
  h: FetchedHeaders;
  uidValidity: string;
  sender: string | null;
  subject: string;
  receivedMs: number | null;
  kind: EmailKind;
  org: SenderOrg | null;
  genuine: Genuine;
  messageId: string | null;
}): Promise<void> {
  await getDatabase().runAsync(
    `INSERT OR IGNORE INTO email_messages (id, gm_msgid, message_id, uid, uid_validity, sender, subject, received_at, kind, bank, genuine, status, last_checked_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'error', datetime('now'));`,
    row.id,
    row.h.gmMsgId,
    row.messageId,
    row.h.uid,
    row.uidValidity,
    row.sender,
    row.subject.slice(0, 300),
    row.receivedMs != null ? new Date(row.receivedMs).toISOString() : null,
    row.kind,
    row.org?.bank ?? null,
    row.genuine,
  );
}

async function setEmail(id: string, fields: Record<string, string | number | null>): Promise<void> {
  const keys = Object.keys(fields);
  if (!keys.length) return;
  await getDatabase().runAsync(
    `UPDATE email_messages SET ${keys.map((k) => `${k} = ?`).join(", ")}, last_checked_at = datetime('now') WHERE id = ?;`,
    ...keys.map((k) => fields[k]),
    id,
  );
}

function readingFields(r: AlertReading): Record<string, string | number | null> {
  return {
    amount: r.amount,
    direction: r.direction,
    txn_date: r.date,
    txn_time: r.time,
    account_last4: r.accountLast4,
    merchant: r.merchant,
    reference_no: r.referenceNo,
    payee_vpa: r.payeeVpa,
    balance: r.balance,
    reader: r.reader,
  };
}

/** Acts on a matched / unmatched alert reading. Shared by new alerts and waiting ones. */
async function settleAlert(emailId: string, reading: AlertReading, receivedMs: number | null, now: number, mayAdd: boolean, sender: string | null): Promise<{ status: EmailStatus; reason: string | null; created: string | null; suggestions: number }> {
  const match = await matchAlert(reading, { emailId });
  switch (match.kind) {
    case "ignored":
      await setEmail(emailId, { status: "ignored", reason: match.reason, alert_text: null });
      return { status: "ignored", reason: match.reason, created: null, suggestions: 0 };
    case "no_account": {
      const reason = `Account ending ${reading.accountLast4} isn't in Arth, so nothing is added.`;
      await setEmail(emailId, { status: "needs_look", reason, alert_text: null });
      return { status: "needs_look", reason, created: null, suggestions: 0 };
    }
    case "matched": {
      if (match.handled) {
        const reason = "Its transaction was rejected or deleted.";
        await setEmail(emailId, { status: "handled", reason, account_id: match.accountId, matched_expense_id: match.expenseId, matched_transfer_id: match.transferId, alert_text: null, wait_until: null });
        return { status: "handled", reason, created: null, suggestions: 0 };
      }
      const made = match.expenseId ? await suggestFromAlert(emailId, match.expenseId, reading) : 0;
      const status: EmailStatus = made > 0 ? "suggested" : "matched";
      await setEmail(emailId, { status, reason: null, account_id: match.accountId, matched_expense_id: match.expenseId, matched_transfer_id: match.transferId, alert_text: null, wait_until: null });
      return { status, reason: null, created: null, suggestions: made };
    }
    case "ambiguous": {
      const reason = `${match.candidates.length} transactions in Arth fit this alert, so it was left alone. Nothing was added or changed.`;
      await setEmail(emailId, { status: "needs_look", reason, account_id: match.accountId, alert_text: null, wait_until: null });
      return { status: "needs_look", reason, created: null, suggestions: 0 };
    }
    case "none": {
      if (!mayAdd) {
        const waitUntil = sqlTime((receivedMs ?? now) + WAIT_MS);
        await setEmail(emailId, { status: "waiting", reason: "Waiting for its SMS.", account_id: match.accountId, alert_text: reading.paragraph, wait_until: waitUntil });
        return { status: "waiting", reason: "Waiting for its SMS.", created: null, suggestions: 0 };
      }
      const created = await addToReviewQueue(emailId, reading, receivedMs ?? now, match.accountId, sender);
      return { status: created ? "missing_added" : "couldnt_read", reason: created ? null : "Couldn't add it to the review queue.", created, suggestions: 0 };
    }
  }
}

/**
 * A missing transaction goes to the review queue "From email" (4.3): a pending_sms row with
 * sms_id "email:<id>", the alert's paragraph as its text, then the same path as an SMS.
 */
async function addToReviewQueue(emailId: string, reading: AlertReading, sentMs: number, accountId: string, sender: string | null): Promise<string | null> {
  const db = getDatabase();
  const row = await db.getFirstAsync<{ gm_msgid: string }>(`SELECT gm_msgid FROM email_messages WHERE id = ?;`, emailId);
  if (!row) return null;
  const smsId = `email:${row.gm_msgid}`;
  const existing = await db.getFirstAsync<{ id: string }>(`SELECT id FROM pending_sms WHERE sms_id = ?;`, smsId);
  const pendingId = existing?.id ?? generateUUID();
  if (!existing) {
    await db.runAsync(
      `INSERT INTO pending_sms (id, user_id, sms_id, address, body, sms_date, status) VALUES (?, ?, ?, ?, ?, ?, 'pending');`,
      pendingId,
      DEFAULT_USER_ID,
      smsId,
      sender ?? "email",
      reading.paragraph,
      sentMs,
    );
  }
  const result = await createExpenseFromSms(DEFAULT_USER_ID, pendingId, reading.parsed, reading.paragraph, sentMs);
  if (result.error || !result.expenseId) {
    await setEmail(emailId, { status: "couldnt_read", reason: result.error ?? "Arth didn't add a transaction for it.", alert_text: null });
    return null;
  }
  const id = result.expenseId;
  const isTransfer = await db.getFirstAsync<{ id: string }>(`SELECT id FROM account_transfers WHERE id = ?;`, id);
  if (isTransfer) {
    await setEmail(emailId, { status: "missing_added", matched_transfer_id: id, account_id: accountId, alert_text: null, wait_until: null, reason: null });
    return id;
  }
  // Only the row this alert created: a due it settled or an FD it matched keeps its own source.
  const sources = JSON.stringify({ amount: "email", date: "email", ...(reading.time ? { transaction_time: "email" } : {}), ...(reading.merchant ? { merchant_name: "email" } : {}), ...(reading.referenceNo ? { reference_no: "email" } : {}), ...(reading.payeeVpa ? { payee_vpa: "email" } : {}) });
  await db.runAsync(
    `UPDATE expenses SET source = 'email_auto', reference_no = COALESCE(reference_no, ?), payee_vpa = COALESCE(payee_vpa, ?),
            field_sources = COALESCE(field_sources, ?), account_id = COALESCE(account_id, ?)
      WHERE id = ? AND raw_source_text = ?;`,
    reading.referenceNo,
    reading.payeeVpa,
    sources,
    accountId,
    id,
    reading.paragraph,
  );
  await setEmail(emailId, { status: "missing_added", created_expense_id: id, account_id: accountId, alert_text: null, wait_until: null, reason: null });
  return id;
}

/** Has an SMS scan run since this moment (SQLite UTC text)? */
async function smsScannedSince(sqlMoment: string): Promise<boolean> {
  const r = await getDatabase().getFirstAsync<{ t: string | null }>(`SELECT MAX(created_at) AS t FROM sms_scan_runs WHERE source = 'sms';`);
  return r?.t != null && r.t >= sqlMoment;
}

async function handleEmail(session: ImapSession, box: OpenedMailbox, h: FetchedHeaders, now: number): Promise<Handled | null> {
  const db = getDatabase();
  if (!h.gmMsgId) return null;
  const known = await db.getFirstAsync<{ id: string }>(`SELECT id FROM email_messages WHERE gm_msgid = ?;`, h.gmMsgId);
  if (known) return null;

  const from = headerValue(h.header, "from");
  const sender = senderAddress(from);
  const subject = decodeMimeWords(headerValue(h.header, "subject") ?? "");
  const messageId = headerValue(h.header, "message-id");
  const receivedMs = parseInternalDate(h.internalDate);
  const verdict = judgeSender(h.header);
  const parts = listParts(h.structure);
  const cls = classifyEmail(verdict.org ?? orgForDomain(verdict.facts.fromDomain), subject, parts);
  const id = generateUUID();
  await insertEmail({ id, h, uidValidity: box.uidValidity, sender, subject, receivedMs, kind: cls.kind, org: verdict.org, genuine: verdict.genuine, messageId });

  const out: Handled = { emailId: id, status: "ignored", kind: cls.kind, sender, amount: null, merchant: null, direction: null, reason: null, receivedMs, createdExpenseId: null, suggestions: 0 };
  const finish = async (status: EmailStatus, reason: string | null, extra: Record<string, string | number | null> = {}) => {
    await setEmail(id, { status, reason, ...extra });
    out.status = status;
    out.reason = reason;
    return out;
  };

  try {
    if (cls.kind === "other" || cls.kind === "link_only") return finish("ignored", cls.reason);
    if (verdict.genuine === "fail") return finish("ignored", `Couldn't confirm the sender. ${verdict.why}`);
    const kinds = getEmailKinds();

    if (cls.kind === "cas") {
      if (!kinds.cas) return finish("ignored", "CAS reading is switched off.");
      return finish("ignored", "A CAS. Reading CAS comes in a later version; this email is kept so it can be read then.");
    }
    if (cls.kind === "bill") return finish("ignored", "A card bill summary. Bill details from email come in a later version.");

    if (cls.kind === "statement") {
      if (!kinds.statements) return finish("ignored", "Statements are switched off.");
      const file = cls.file!;
      const fileKind = statementFileKind(file)!;
      await setEmail(id, { attachment_part: file.part, attachment_name: file.filename });
      const raw = await session.fetchPart(h.uid, file.part);
      if (!raw) return finish("couldnt_read", "The attachment couldn't be downloaded.");
      const r = await readEmailedStatement({
        emailMessageId: id,
        gmMsgId: h.gmMsgId,
        org: verdict.org!,
        bytes: decodeTransfer(raw, file.encoding),
        kind: fileKind,
        filename: file.filename ?? `statement.${fileKind}`,
      });
      if (r.status === "needs_password") r.reason = await withAddressee(session, h.uid, parts, r.reason);
      return applyStatementOutcome(id, r, out);
    }

    // Alert.
    if (!kinds.alerts) return finish("ignored", "Alerts are switched off.");
    const tp = textPart(parts);
    if (!tp) return finish("couldnt_read", "The email has no text to read.");
    if (tp.size > MAX_TEXT_BYTES) return finish("couldnt_read", "The email's text is unusually large.");
    const bytes = await session.fetchPart(h.uid, tp.part);
    if (!bytes) return finish("couldnt_read", "The email's text couldn't be downloaded.");
    const read = readAlert(partText(bytes, tp), receivedMs, { orgId: verdict.org?.id ?? null, bank: verdict.org?.bank ?? null });
    if (!read.ok) return finish("couldnt_read", read.reason);
    const reading = read.reading;
    await setEmail(id, readingFields(reading));
    out.amount = reading.amount;
    out.merchant = reading.merchant;
    out.direction = reading.direction;

    // The same alert in two emails (forwarded twice): same reference, or same Message-ID.
    const dup = await db.getFirstAsync<{ id: string }>(
      `SELECT id FROM email_messages WHERE id != ? AND kind = 'alert' AND status != 'error'
         AND ((reference_no IS NOT NULL AND reference_no = ? AND amount = ?) OR (message_id IS NOT NULL AND message_id = ?));`,
      id,
      reading.referenceNo,
      reading.amount,
      messageId,
    );
    if (dup) return finish("handled", "The same alert as an earlier email.");

    // With SMS reading off no SMS is coming: a missing payment goes to review straight away.
    const settled = await settleAlert(id, reading, receivedMs, now, !isSmsDetectionEnabled(), sender);
    out.status = settled.status;
    out.reason = settled.reason;
    out.suggestions = settled.suggestions;
    return out;
  } catch (e) {
    logger.warn("[email] one email failed", e);
    return finish("error", e instanceof Error ? e.message.slice(0, 200) : "Unexpected error.");
  }
}

/**
 * A statement no saved password opens may well be someone else's: a family member's statement
 * forwarded to the same inbox opens only with their password. Say whose name the email greets.
 */
async function withAddressee(session: ImapSession, uid: number, parts: ReturnType<typeof listParts>, reason: string): Promise<string> {
  try {
    const tp = textPart(parts);
    if (!tp || tp.size > MAX_TEXT_BYTES) return reason;
    const bytes = await session.fetchPart(uid, tp.part);
    const name = bytes ? addresseeOf(partText(bytes, tp)) : null;
    return name ? `${reason} The email is addressed to ${name}: if that's someone else, it opens only with their password.` : reason;
  } catch {
    return reason;
  }
}

async function applyStatementOutcome(id: string, r: Awaited<ReturnType<typeof readEmailedStatement>>, out: Handled): Promise<Handled> {
  let status: EmailStatus;
  let reason: string | null = null;
  const extra: Record<string, string | number | null> = {};
  switch (r.status) {
    case "reconciled":
      status = "reconciled";
      reason = `${r.matched} matched, ${r.unmatched} to check.`;
      Object.assign(extra, { recon_session_id: r.sessionId, account_id: r.accountId, reader: r.unlockedWith });
      break;
    case "already_done":
      status = "handled";
      reason = "This statement was already reconciled.";
      Object.assign(extra, { recon_session_id: r.sessionId, account_id: r.accountId });
      break;
    case "needs_password":
      status = "needs_password";
      reason = r.reason;
      break;
    case "needs_account":
      status = "needs_look";
      reason = r.reason;
      break;
    default:
      status = "couldnt_read";
      reason = r.reason;
  }
  await setEmail(id, { status, reason, ...extra });
  out.status = status;
  out.reason = reason;
  return out;
}

/** Waiting alerts: match again; send to the review queue once they've waited long enough (7.3). */
async function revisitWaiting(now: number): Promise<Handled[]> {
  const db = getDatabase();
  const rows = await db.getAllAsync<{ id: string; alert_text: string | null; received_at: string | null; wait_until: string | null; sender: string | null; kind: string }>(
    `SELECT id, alert_text, received_at, wait_until, sender, kind FROM email_messages WHERE status = 'waiting' ORDER BY received_at ASC LIMIT 200;`,
  );
  const out: Handled[] = [];
  const smsOff = !isSmsDetectionEnabled();
  for (const r of rows) {
    if (!r.alert_text) continue;
    const receivedMs = r.received_at ? Date.parse(r.received_at) : null;
    const org = orgForDomain(r.sender?.split("@")[1] ?? null);
    const read = readAlert(r.alert_text, receivedMs, { orgId: org?.id ?? null, bank: org?.bank ?? null });
    if (!read.ok) {
      await setEmail(r.id, { status: "couldnt_read", reason: read.reason, alert_text: null });
      continue;
    }
    const waitOver = r.wait_until != null && sqlTime(now) >= r.wait_until && (smsOff || (await smsScannedSince(r.wait_until)));
    try {
      const s = await settleAlert(r.id, read.reading, receivedMs, now, waitOver, r.sender);
      if (s.status !== "waiting") {
        out.push({ emailId: r.id, status: s.status, kind: "alert", sender: r.sender, amount: read.reading.amount, merchant: read.reading.merchant, direction: read.reading.direction, reason: s.reason, receivedMs, createdExpenseId: s.created, suggestions: s.suggestions });
      }
    } catch (e) {
      logger.warn("[email] a waiting alert failed", e);
    }
  }
  return out;
}

/** Statements that waited for a password: fetched again once one may have been saved. */
async function revisitPasswords(session: ImapSession, box: OpenedMailbox, manual: boolean, now: number): Promise<Handled[]> {
  const db = getDatabase();
  const rows = await db.getAllAsync<{ id: string; gm_msgid: string; uid: number; uid_validity: string; attachment_part: string | null; attachment_name: string | null; bank: string | null; sender: string | null; last_checked_at: string | null }>(
    `SELECT id, gm_msgid, uid, uid_validity, attachment_part, attachment_name, bank, sender, last_checked_at FROM email_messages
      WHERE status = 'needs_password' AND kind = 'statement' LIMIT 20;`,
  );
  const out: Handled[] = [];
  for (const r of rows) {
    if (!manual && r.last_checked_at && sqlTime(now - PASSWORD_RETRY_MS) < r.last_checked_at) continue;
    const handled = await rereadStatement(session, box, r);
    if (handled && handled.status !== "needs_password") out.push(handled);
  }
  return out;
}

async function rereadStatement(
  session: ImapSession,
  box: OpenedMailbox,
  r: { id: string; gm_msgid: string; uid: number; uid_validity: string; attachment_part: string | null; attachment_name: string | null; sender: string | null },
  accountId?: string | null,
): Promise<Handled | null> {
  if (!r.attachment_part) return null;
  const uid = r.uid_validity === box.uidValidity ? r.uid : await session.uidOfGmMsgId(r.gm_msgid);
  if (uid == null) return null;
  const [h] = await session.fetchHeaders([uid], HEADER_FIELDS, true);
  if (!h) return null;
  const verdict = judgeSender(h.header);
  const part = listParts(h.structure).find((p) => p.part === r.attachment_part);
  if (!verdict.org || verdict.genuine === "fail" || !part) return null;
  const kind = statementFileKind(part);
  const raw = kind ? await session.fetchPart(uid, part.part) : null;
  if (!raw || !kind) return null;
  const out: Handled = { emailId: r.id, status: "needs_password", kind: "statement", sender: r.sender, amount: null, merchant: null, direction: null, reason: null, receivedMs: null, createdExpenseId: null, suggestions: 0 };
  const res = await readEmailedStatement({ emailMessageId: r.id, gmMsgId: r.gm_msgid, org: verdict.org, bytes: decodeTransfer(raw, part.encoding), kind, filename: r.attachment_name ?? `statement.${kind}`, accountId });
  if (res.status === "needs_password") res.reason = await withAddressee(session, uid, listParts(h.structure), res.reason);
  return applyStatementOutcome(r.id, res, out);
}

/** Opens the inbox for a one-off job (Try again on a statement). */
export async function retryStatement(emailId: string, accountId?: string | null, connect = openMailConnection): Promise<EmailStatus | null> {
  const db = getDatabase();
  const r = await db.getFirstAsync<{ id: string; gm_msgid: string; uid: number; uid_validity: string; attachment_part: string | null; attachment_name: string | null; sender: string | null }>(
    `SELECT id, gm_msgid, uid, uid_validity, attachment_part, attachment_name, sender FROM email_messages WHERE id = ?;`,
    emailId,
  );
  const address = getConnectedAddress();
  const password = await getAppPassword();
  if (!r || !address || !password) return null;
  const conn = await connect(IMAP_HOST, IMAP_PORT);
  const session = new ImapSession(conn);
  try {
    await session.greeting();
    await session.login(address, password);
    const all = await session.findAllMail();
    if (!all) return null;
    const box = await session.examine(all.name);
    const h = await rereadStatement(session, box, r, accountId);
    bumpDataVersion();
    return h?.status ?? null;
  } finally {
    await session.logout();
    await conn.close().catch(() => undefined);
  }
}

async function doCheck(opts: EmailCheckOptions): Promise<EmailCheckOutcome> {
  const clock = opts.now ?? Date.now;
  const started = clock();
  const address = getConnectedAddress();
  const password = await getAppPassword();
  if (!address || !password) return emptyOutcome("not_connected");
  if (!opts.manual && isAuthBroken()) return emptyOutcome("auth", "Gmail didn't accept the app password.");

  const db = getDatabase();
  // A file that crashed Arth last time is set aside, not read again (10.4).
  const crashed = takeCrashMarker();
  if (crashed) {
    await db.runAsync(`UPDATE email_messages SET status = 'couldnt_read', reason = ? WHERE gm_msgid = ?;`, READ_REFUSED.crashed, crashed);
  }

  const connect = opts.connect ?? openMailConnection;
  const handled: Handled[] = [];
  let conn: MailConnection | null = null;
  let session: ImapSession | null = null;
  let status: EmailCheckOutcome["status"] = "done";
  let error: string | null = null;

  try {
    try {
      conn = await connect(IMAP_HOST, IMAP_PORT);
    } catch (e) {
      const code = (e as { code?: string })?.code;
      throw new Error(code === "ERR_MAIL_NAME_CHECK" ? "Couldn't confirm this is really Gmail. Try another network." : "Couldn't reach Gmail.");
    }
    session = new ImapSession(conn);
    await session.greeting();
    const caps = await session.capability();
    if (!caps.some((c) => c.toUpperCase() === "X-GM-EXT-1")) throw new Error("The server isn't Gmail.");
    try {
      await session.login(address, password);
    } catch (e) {
      if (e instanceof ImapError && e.kind === "auth") {
        const first = !isAuthBroken();
        setAuthBroken(true);
        if (first && isNotificationEnabled("bank_emails")) {
          await sendLocalNotification("Bank emails", "Gmail didn't accept the app password. Google cancels them when you change your password.", { screen: "settings/email" }).catch(() => undefined);
        }
        status = "auth";
        error = "Gmail didn't accept the app password. Google cancels them when you change your password.";
        return await finish();
      }
      throw e;
    }
    setAuthBroken(false);
    const all = await session.findAllMail();
    if (!all) throw new Error("All Mail isn't visible over IMAP. In Gmail settings, turn on Show in IMAP for All Mail.");
    const box = await session.examine(all.name);

    const uids = (await newUids(session, box, started)).slice(0, MAX_EMAILS);
    for (let i = 0; i < uids.length && status === "done"; i += FETCH_BATCH) {
      const heads = await session.fetchHeaders(uids.slice(i, i + FETCH_BATCH), HEADER_FIELDS, true);
      for (const h of heads) {
        if (clock() - started > MAX_CHECK_MS) {
          status = "stopped";
          error = "Stopped after 5 minutes. The rest is read next time.";
          break;
        }
        const r = await handleEmail(session, box, h, clock());
        if (r) handled.push(r);
      }
    }
    if (status === "done") {
      // Statements Arth no longer reads (a broker's, say) stop waiting on you.
      if ((await setAsideUnreadStatements().catch(() => 0)) > 0) bumpDataVersion();
      handled.push(...(await revisitPasswords(session, box, opts.retryPasswords ?? opts.manual, clock())));
    }
  } catch (e) {
    status = "error";
    error = e instanceof Error ? e.message : String(e);
    logger.warn("[email] check failed", e);
  } finally {
    if (session) await session.logout();
    if (conn) await conn.close().catch(() => undefined);
  }

  // Waiting alerts don't need the inbox: their paragraph was kept.
  try {
    // An alert read in this check and settled straight away replaces its "waiting" entry: one email, one line.
    for (const r of await revisitWaiting(clock())) {
      const i = handled.findIndex((h) => h.emailId === r.emailId);
      if (i >= 0) handled[i] = r;
      else handled.push(r);
    }
  } catch (e) {
    logger.warn("[email] waiting alerts failed", e);
  }
  return finish();

  async function finish(): Promise<EmailCheckOutcome> {
    const counts: Partial<Record<EmailStatus, number>> = {};
    for (const h of handled) counts[h.status] = (counts[h.status] ?? 0) + 1;
    const details: ScanDetail[] = handled.map((h) => ({
      smsAddress: h.sender,
      smsBodyPreview: null,
      smsDate: h.receivedMs,
      category: CATEGORY[h.status],
      filterReason: h.reason,
      parsedAmount: h.amount,
      parsedMerchant: h.merchant,
      parsedType: h.direction,
      messageRef: h.emailId,
      addedExpenseId: h.createdExpenseId,
    }));
    const added = counts.missing_added ?? 0;
    const runId = await saveScanRun({
      userId: DEFAULT_USER_ID,
      source: "email",
      label: address,
      isManual: opts.manual,
      smsReadCount: handled.length,
      hardcodedMatchCount: (counts.matched ?? 0) + (counts.suggested ?? 0),
      templateMatchCount: 0,
      filteredCount: counts.ignored ?? 0,
      unrecognizedCount: counts.couldnt_read ?? 0,
      skippedCount: counts.waiting ?? 0,
      expenseCreatedCount: added,
      creditCreatedCount: 0,
      durationMs: clock() - started,
      error,
      details,
    });
    if (status !== "auth") setLastCheckAt(clock());
    if (handled.length) bumpDataVersion();
    if (added > 0) await afterAdding(handled, opts.notify === true);

    const needsYou = {
      missing: added,
      statements: (counts.reconciled ?? 0) + (counts.needs_password ?? 0),
      details: handled.reduce((n, h) => n + (h.suggestions > 0 ? 1 : 0), 0),
      look: counts.needs_look ?? 0,
    };
    if (!opts.manual && isNotificationEnabled("bank_emails")) {
      const parts: string[] = [];
      // Missing transactions get their own Approve / Reject notifications, as SMS ones do.
      if (needsYou.statements) parts.push(`${needsYou.statements} statement${needsYou.statements === 1 ? "" : "s"} to check`);
      if (needsYou.details) parts.push(`${needsYou.details} detail${needsYou.details === 1 ? "" : "s"} to add`);
      if (needsYou.look) parts.push(`${needsYou.look} to look at`);
      if (parts.length) {
        await sendLocalNotification("Bank emails", parts.join(", ") + ".", { screen: "settings/email" }).catch(() => undefined);
      }
    }
    return { status, runId, read: handled.length, counts, needsYou, error };
  }
}

/**
 * What the SMS scan does once its transactions are in (sms-orchestrator), so a payment from email
 * goes the same way: transfers between your own accounts settled now both halves may be in, the
 * AI queue for anything it can still fill in, and Approve / Reject notifications for each new
 * item (only from the background job, as with SMS: never while you're in Arth).
 */
async function afterAdding(handled: Handled[], notify: boolean): Promise<void> {
  const added = handled.filter((h) => h.status === "missing_added");
  try {
    const oldest = Math.min(...added.map((h) => h.receivedMs ?? Date.now()));
    const d = new Date(oldest - 4 * 86400000);
    const since = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const { settleTransfersAfterScan } = await import("@/services/transfer-detect");
    await settleTransfersAfterScan(DEFAULT_USER_ID, since);
  } catch (e) {
    logger.warn("[email] settling transfers failed (non-fatal)", e);
  }
  import("@/services/ai/reading-queue")
    .then((q) => q.scheduleAiQueue())
    .catch((e) => logger.warn("[email] scheduling the AI queue failed (non-fatal)", e));
  if (!notify) return;
  try {
    const ids = added.map((h) => h.createdExpenseId).filter((id): id is string => !!id);
    if (!ids.length) return;
    const ph = ids.map(() => "?").join(",");
    // Still waiting for you: a Smart Rule may have approved some, or settling made them transfers.
    const items = await getDatabase().getAllAsync<{ id: string; amount: number; merchant_name: string | null; nature: string; matched_forecast_id: string | null }>(
      `SELECT id, amount, merchant_name, nature, matched_forecast_id FROM expenses
        WHERE id IN (${ph}) AND status = 'pending_review' AND deleted_at IS NULL AND nature IN ('realized', 'credit') ORDER BY date ASC;`,
      ...ids,
    );
    if (!items.length) return;
    const { postTransactionAlerts } = await import("@/services/transaction-alerts");
    await postTransactionAlerts(items);
    const { refreshHomeWidget } = await import("@/services/home-widget");
    await refreshHomeWidget();
  } catch (e) {
    logger.warn("[email] transaction notifications failed (non-fatal)", e);
  }
}
