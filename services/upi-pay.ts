/**
 * Settling Hisaab over UPI. Arth never moves money: it opens the phone's own UPI app with the
 * payee and amount filled in (upi://pay), and records the payment only once the user says it went
 * through - a UPI app's answer doesn't come back through a plain link.
 *
 * The bank's SMS about the same payment can land before or after that answer. Both orders end in
 * one transaction: confirmUpiPayment adopts a message that is already here, and
 * claimSmsForUpiPayment (called by sms-to-expense) fills in the recorded payment when it comes later.
 */

import { getDatabase } from "@/database";
import { normaliseUpiId, parseUpiIds } from "@/services/account-upi";
import { createEntry, getPerson, recordPaidBack } from "@/services/hisaab";
import { bumpDataVersion } from "@/services/settings";
import { parseBankSMS } from "@/services/sms/bank-patterns";
import { settingsStorage } from "@/services/storage";
import { isoDate, localClock } from "@/utils/local-date";
import { logger } from "@/utils/logger";

const DAY_MS = 86400000;
/** An unanswered "did it go through?" stops being asked after this. */
export const UPI_WAIT_MS = 3 * DAY_MS;
/** How late the bank may send its message and still be talking about this payment. */
const SMS_WINDOW_MS = 6 * 60 * 60 * 1000;
/** The same, for a message that names nobody we know. */
const UNNAMED_WINDOW_MS = 20 * 60 * 1000;
/** Phone and bank clocks differ a little. */
const CLOCK_SLACK_MS = 2 * 60 * 1000;

// ─── The link ────────────────────────────────────────────

/** What's in an amount box, in rupees and paise; 0 when it isn't a number. "1,500" is 1500, not 1. */
export function parseUpiAmount(text: string): number {
  const n = Number(text.replace(/[,\s]/g, ""));
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : 0;
}

export interface UpiRequest {
  upiId: string;
  name: string;
  amount: number;
  note?: string;
}

/** "1500.5" -> "1,500.50" with the rupee sign: what someone else will read, so never hidden or shortened. */
export function upiAmountText(amount: number): string {
  const whole = Number.isInteger(amount);
  return `₹${amount.toLocaleString("en-IN", { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 })}`;
}

/**
 * The standard UPI payment link, also what a UPI QR holds. The "@" stays as it is (some apps don't
 * decode it) and spaces are %20, not "+" (which they show as a plus sign).
 */
export function buildUpiLink({ upiId, name, amount, note }: UpiRequest): string {
  const pa = normaliseUpiId(upiId);
  if (!pa) throw new Error("That doesn't look like a UPI ID (like name@okicici).");
  if (!Number.isFinite(amount) || amount <= 0) throw new Error("Enter an amount above zero.");
  // Letters, digits and spaces only: banks turn down notes and names with symbols in them.
  const plain = (s: string, max: number) => s.replace(/[^\p{L}\p{M}\p{N} ]/gu, " ").replace(/\s+/g, " ").trim().slice(0, max).trim();
  const parts = [`pa=${pa}`, `pn=${encodeURIComponent(plain(name, 50) || pa.split("@")[0])}`, `am=${amount.toFixed(2)}`, "cu=INR"];
  const tn = note ? plain(note, 50) : "";
  if (tn) parts.push(`tn=${encodeURIComponent(tn)}`);
  return `upi://pay?${parts.join("&")}`;
}

// ─── Waiting for "did it go through?" ────────────────────

export interface PendingUpiPayment {
  personId: string;
  /** Who was paid, to recognise the bank's message about it. */
  upiId: string;
  amount: number;
  accountId: string | null;
  /** When the UPI app was opened (ms). */
  startedAt: number;
}

const PENDING_KEY = "upi_pay_pending";
const AWAITING_SMS_KEY = "upi_pay_awaiting_sms";

function readList<T extends { startedAt: number }>(key: string, keepMs: number): T[] {
  try {
    const list = JSON.parse(settingsStorage.getString(key) ?? "[]");
    return Array.isArray(list) ? (list as T[]).filter((r) => Date.now() - r.startedAt < keepMs) : [];
  } catch {
    return [];
  }
}

const readPending = () => readList<PendingUpiPayment>(PENDING_KEY, UPI_WAIT_MS);

/** Kept on the phone, not in the screen: Android may close Arth while the UPI app is open. */
export function getPendingUpiPayment(personId: string): PendingUpiPayment | null {
  return readPending().find((p) => p.personId === personId) ?? null;
}

export function startUpiPayment(p: Omit<PendingUpiPayment, "startedAt">): PendingUpiPayment {
  const pending = { ...p, startedAt: Date.now() };
  settingsStorage.set(PENDING_KEY, JSON.stringify([...readPending().filter((x) => x.personId !== p.personId), pending]));
  return pending;
}

export function clearUpiPayment(personId: string): void {
  settingsStorage.set(PENDING_KEY, JSON.stringify(readPending().filter((x) => x.personId !== personId)));
}

// ─── One at a time ───────────────────────────────────────

let queue: Promise<unknown> = Promise.resolve();

/**
 * Coming back from the UPI app is when the SMS scan runs AND when the user taps Yes. Each first
 * looks for the other's transaction, so one has to finish before the other starts.
 */
function oneAtATime<T>(fn: () => Promise<T>): Promise<T> {
  const next = queue.then(fn, fn);
  queue = next.catch(() => {});
  return next;
}

/** Wraps the reading of a debit SMS. With no UPI payment around it costs nothing. */
export function withUpiPaymentsHeld<T>(fn: () => Promise<T>): Promise<T> {
  return readPending().length > 0 || readAwaiting().length > 0 ? oneAtATime(fn) : fn();
}

// ─── Is this message about that payment? ─────────────────

interface AwaitingSms {
  expenseId: string;
  upiId: string;
  personName: string;
  startedAt: number;
}

const readAwaiting = () => readList<AwaitingSms>(AWAITING_SMS_KEY, UPI_WAIT_MS);

const inSmsWindow = (smsDate: number, startedAt: number) => smsDate >= startedAt - CLOCK_SLACK_MS && smsDate <= startedAt + SMS_WINDOW_MS;

/** UPI IDs in a message, not email addresses ("care@bank.com"). */
const upiIdsIn = (body: string): string[] =>
  body.toLowerCase().match(/[a-z0-9][a-z0-9._-]+@[a-z][a-z0-9]*\b(?!\.(?:com|in|co|org|net|bank)\b)/g) ?? [];

/** Debits nobody makes by hand in a UPI app. */
const OTHER_KIND = /\b(nach|ecs|ach|mandate|auto-?pay|auto ?debit|standing instruction|emi|atm)\b|cash withdraw/i;

/**
 * How surely a message whose amount fits is about this payment: 3 names their UPI ID, 2 has their
 * name, 1 is just a UPI payment (or from the very account picked) minutes after it, 0 no. A shop can
 * cost the same, so with nobody recognised in it a message only counts right after the payment. A
 * missed match leaves a duplicate to review; a wrong one would hide a real purchase, so doubt is 0.
 */
function matchStrength(
  sms: { body: string; smsDate: number; isUpi: boolean; isCard: boolean; accountMatches: boolean },
  payee: { upiId: string; personName: string; startedAt: number },
  myUpiIds: string[],
): 0 | 1 | 2 | 3 {
  if (sms.isCard || !inSmsWindow(sms.smsDate, payee.startedAt)) return 0;
  const named = upiIdsIn(sms.body).filter((id) => !myUpiIds.includes(id));
  if (named.length > 0) return named.includes(payee.upiId) ? 3 : 0;
  if (OTHER_KIND.test(sms.body)) return 0;
  const first = payee.personName.trim().toLowerCase().split(/\s+/)[0] ?? "";
  if (first.length >= 3 && sms.body.toLowerCase().split(/[^\p{L}\p{M}\p{N}]+/u).includes(first)) return 2;
  if (sms.smsDate > payee.startedAt + UNNAMED_WINDOW_MS) return 0;
  return sms.isUpi || sms.accountMatches || /\bupi\b/i.test(sms.body) ? 1 : 0;
}

// ─── Recording it ────────────────────────────────────────

/**
 * The user said it went through. Writes the "paid back" pair (see recordPaidBack), or, when the
 * bank's message about it is already a transaction, uses that one. Null when this payment was
 * already answered, so a second tap or a retry can't record it twice.
 */
export function confirmUpiPayment(payment: PendingUpiPayment): Promise<{ expenseId: string; fromSms: boolean } | null> {
  return oneAtATime(() => recordConfirmed(payment));
}

async function recordConfirmed(payment: PendingUpiPayment): Promise<{ expenseId: string; fromSms: boolean } | null> {
  const p = getPendingUpiPayment(payment.personId);
  if (!p || p.startedAt !== payment.startedAt) return null;

  const db = getDatabase();
  const person = await getPerson(p.personId);
  if (!person) throw new Error("This person is no longer in your Hisaab.");
  const userId = person.owner_user_id;
  const description = `Paid back ${person.name}`;
  const date = isoDate(new Date(p.startedAt));
  const myUpiIds = await getMyUpiIds(userId);

  // When the bank sent it decides, not when Arth read it: a purchase from this morning may only be
  // read now.
  const candidates = await db.getAllAsync<{
    id: string; status: string; body: string; account_id: string | null; account_type: string | null; mode: string | null; sms_date: number;
  }>(
    `SELECT e.id, e.status, e.raw_source_text AS body, e.account_id, fa.account_type, pm.type AS mode, s.sms_date
     FROM expenses e
     JOIN pending_sms s ON s.expense_id = e.id
     LEFT JOIN financial_accounts fa ON fa.id = e.account_id
     LEFT JOIN payment_modes pm ON pm.id = e.payment_mode_id
     WHERE e.user_id = ? AND e.nature = 'realized' AND e.source IN ('sms_auto', 'email_auto') AND e.deleted_at IS NULL
       AND e.raw_source_text IS NOT NULL AND e.status IN ('pending_review', 'approved') AND ABS(e.amount - ?) < 0.005
       AND s.sms_date >= ? AND s.sms_date <= ?
       AND (? IS NULL OR e.account_id IS NULL OR e.account_id = ?)
       AND e.split_person_id IS NULL AND e.purchase_group_id IS NULL AND e.money_event IS NULL
       AND NOT EXISTS (SELECT 1 FROM hisaab_entries h WHERE h.linked_expense_id = e.id)
       AND NOT EXISTS (SELECT 1 FROM expense_splits x WHERE x.expense_id = e.id)
     ORDER BY ABS(s.sms_date - ?) ASC;`,
    userId,
    p.amount,
    p.startedAt - CLOCK_SLACK_MS,
    p.startedAt + SMS_WINDOW_MS,
    p.accountId,
    p.accountId,
    p.startedAt,
  );
  // Closest in time first (the query's order), so a tie goes to the nearest.
  let fromSms: (typeof candidates)[number] | null = null;
  let best = 0;
  for (const c of candidates) {
    const strength = matchStrength(
      {
        body: c.body,
        smsDate: c.sms_date,
        isUpi: c.mode === "upi" || parseBankSMS(c.body)?.type === "upi_debit",
        isCard: c.account_type === "credit_card" || c.mode === "credit_card" || c.mode === "debit_card",
        accountMatches: !!p.accountId && c.account_id === p.accountId && c.mode !== "bank_transfer",
      },
      { upiId: p.upiId, personName: person.name, startedAt: p.startedAt },
      myUpiIds,
    );
    if (strength > best) {
      best = strength;
      fromSms = c;
    }
  }

  if (fromSms) {
    await createEntry({ hisaab_person_id: p.personId, amount: p.amount, description, date, type: "debit", linked_expense_id: fromSms.id });
    clearUpiPayment(p.personId);
    // The payment is recorded: trouble from here on must not read as "couldn't record it".
    try {
      await db.runAsync(
        `UPDATE expenses SET description = COALESCE(NULLIF(TRIM(description), ''), ?), account_id = COALESCE(account_id, ?), updated_at = datetime('now') WHERE id = ?;`,
        description,
        p.accountId,
        fromSms.id,
      );
      if (fromSms.status === "pending_review") {
        const { approveExpense } = await import("@/services/expense-crud");
        await approveExpense(fromSms.id);
      }
    } catch (e) {
      logger.warn("UPI payment: finishing the SMS transaction failed (non-fatal):", e);
    }
    return { expenseId: fromSms.id, fromSms: true };
  }

  const { expenseId } = await recordPaidBack(p.personId, p.amount, date, undefined, p.accountId ?? undefined, localClock(new Date(p.startedAt)));
  clearUpiPayment(p.personId);
  settingsStorage.set(
    AWAITING_SMS_KEY,
    JSON.stringify([...readAwaiting(), { expenseId, upiId: p.upiId, personName: person.name, startedAt: p.startedAt } satisfies AwaitingSms]),
  );
  try {
    const { findPaymentModeByType } = await import("@/services/account-master");
    const upi = await findPaymentModeByType(userId, "upi");
    if (upi) {
      await db.runAsync(`UPDATE expenses SET payment_mode_id = COALESCE(payment_mode_id, ?) WHERE id = ?;`, upi.id, expenseId);
      bumpDataVersion();
    }
  } catch (e) {
    logger.warn("UPI payment: setting the payment mode failed (non-fatal):", e);
  }
  return { expenseId, fromSms: false };
}

/**
 * A debit SMS arrived: is it the bank's word on a payment already recorded above? Only those exact
 * transactions are looked at, so a payment typed in by hand never swallows a message. Returns the
 * transaction it filled in, or null to carry on as usual. Runs inside withUpiPaymentsHeld.
 */
export async function claimSmsForUpiPayment(sms: {
  userId: string;
  type: string;
  amount: number;
  accountId: string | null;
  accountType: string | null;
  paymentMode: string | null;
  smsDate?: number;
  rawBody: string;
  rawMerchant: string | null;
  transactionTime: string;
}): Promise<{ expenseId: string; hasAccount: boolean } | null> {
  if (sms.type !== "upi_debit" && sms.type !== "debit") return null;
  const { smsDate } = sms;
  if (!smsDate) return null;
  const near = readAwaiting()
    .filter((a) => inSmsWindow(smsDate, a.startedAt))
    .sort((a, b) => Math.abs(smsDate - a.startedAt) - Math.abs(smsDate - b.startedAt));
  if (near.length === 0) return null;

  const db = getDatabase();
  const myUpiIds = await getMyUpiIds(sms.userId);
  const account = sms.accountId
    ? await db.getFirstAsync<{ account_type: string }>(`SELECT account_type FROM financial_accounts WHERE id = ?;`, sms.accountId)
    : null;
  const isCard =
    sms.accountType === "credit_card" || account?.account_type === "credit_card" || sms.paymentMode === "credit_card" || sms.paymentMode === "debit_card";

  let match: { awaiting: AwaitingSms; row: { id: string; account_id: string | null } } | null = null;
  let best = 0;
  for (const a of near) {
    const row = await db.getFirstAsync<{ id: string; account_id: string | null }>(
      `SELECT id, account_id FROM expenses
       WHERE id = ? AND deleted_at IS NULL AND raw_source_text IS NULL AND ABS(amount - ?) < 0.005
         AND (account_id IS NULL OR ? IS NULL OR account_id = ?);`,
      a.expenseId,
      sms.amount,
      sms.accountId,
      sms.accountId,
    );
    if (!row) continue;
    const accountMatches = !!row.account_id && row.account_id === sms.accountId && sms.paymentMode !== "net_banking" && sms.paymentMode !== "auto_debit";
    const isUpi = sms.type === "upi_debit" || sms.paymentMode === "upi";
    const strength = matchStrength({ body: sms.rawBody, smsDate, isUpi, isCard, accountMatches }, a, myUpiIds);
    if (strength > best) {
      best = strength;
      match = { awaiting: a, row };
    }
  }
  if (!match) return null;

  const { awaiting, row } = match;
  await db.runAsync(
    `UPDATE expenses SET account_id = COALESCE(account_id, ?), raw_source_text = ?, raw_merchant_name = COALESCE(raw_merchant_name, ?),
       transaction_time = COALESCE(NULLIF(?, '00:00:00'), transaction_time), updated_at = datetime('now') WHERE id = ?;`,
    sms.accountId,
    sms.rawBody,
    sms.rawMerchant,
    sms.transactionTime,
    row.id,
  );
  settingsStorage.set(AWAITING_SMS_KEY, JSON.stringify(readAwaiting().filter((x) => x.expenseId !== awaiting.expenseId)));
  return { expenseId: row.id, hasAccount: !!(row.account_id ?? sms.accountId) };
}

// ─── Asking to be paid ───────────────────────────────────

const RECEIVE_KEY = "upi_receive_id";

/** Your UPI IDs: the one you last asked with first, then those saved on your accounts. */
export async function getMyUpiIds(userId: string): Promise<string[]> {
  const rows = await getDatabase().getAllAsync<{ upi_ids: string | null }>(
    `SELECT upi_ids FROM financial_accounts WHERE user_id = ? AND is_active = 1 AND closed_at IS NULL AND upi_ids IS NOT NULL ORDER BY created_at;`,
    userId,
  );
  const last = normaliseUpiId(settingsStorage.getString(RECEIVE_KEY) ?? "");
  return [...new Set([...(last ? [last] : []), ...rows.flatMap((r) => parseUpiIds(r.upi_ids))])];
}

export function setReceiveUpiId(id: string): void {
  settingsStorage.set(RECEIVE_KEY, id);
}
