import { getDatabase } from "@/database";
import { markSmsProcessed } from "@/services/sms/sms-parser";
import type { ParsedSMS } from "@/services/sms/bank-patterns";
import { accountsForDigits } from "./alert-match";
import { normaliseReference } from "./alerts/read-alert";

/**
 * Never twice (docs/EMAIL_IMAP_PROPOSAL.md 7.4): an SMS that arrives after its alert email already
 * added the transaction joins that transaction instead of adding a second one. Its pending_sms row
 * points at the email's transaction; the SMS changes nothing on it.
 *
 * Joined only when exactly one transaction from email fits: same account, direction and amount
 * within a day, or the same reference number. No transaction from email = returns null at once.
 */

const CREDIT_TYPES = new Set(["credit", "upi_credit", "refund", "payment_received"]);
const DEBIT_TYPES = new Set(["debit", "upi_debit", "emi", "standing_instruction", "nach_debit"]);

function shiftDay(day: string, days: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** What an SMS joins: the email's expense, or the transfer a card payment from email became. */
export type EmailJoin = { kind: "expense"; id: string; accountId: string | null } | { kind: "transfer"; id: string; emailId: string; accountId: string };

export async function findEmailTransactionForSms(parsed: ParsedSMS, smsDay: string | null): Promise<EmailJoin | null> {
  const db = getDatabase();
  if (parsed.isForecast || parsed.skip) return null;
  const direction = CREDIT_TYPES.has(parsed.type) ? "credit" : DEBIT_TYPES.has(parsed.type) ? "realized" : null;
  if (!direction || !parsed.cardLast4) return null;
  const day = parsed.date ?? smsDay;
  if (!day) return null;

  let any: { n: number } | null = null;
  try {
    any = await db.getFirstAsync<{ n: number }>(
      `SELECT (SELECT COUNT(*) FROM expenses WHERE source = 'email_auto' AND date BETWEEN ?1 AND ?2)
            + (SELECT COUNT(*) FROM email_messages WHERE status = 'missing_added' AND matched_transfer_id IS NOT NULL AND txn_date BETWEEN ?1 AND ?2) AS n;`,
      shiftDay(day, -1),
      shiftDay(day, 1),
    );
  } catch {
    return null;
  }
  if (!any?.n) return null;

  const accounts = await accountsForDigits(parsed.cardLast4.replace(/\D/g, ""), parsed.bank, null, parsed.accountType ?? null);
  if (!accounts) return null;
  const marks = accounts.ids.map(() => "?").join(",");

  // Joined already by another SMS? Then it's taken.
  const free = `NOT EXISTS (SELECT 1 FROM pending_sms p WHERE p.expense_id = e.id AND p.sms_id NOT LIKE 'email:%')`;

  const ref = normaliseReference(parsed.upiRef);
  if (ref) {
    const byRef = await db.getAllAsync<{ id: string; account_id: string | null }>(
      `SELECT e.id, e.account_id FROM expenses e WHERE e.source = 'email_auto' AND e.account_id IN (${marks}) AND e.reference_no = ? AND e.deleted_at IS NULL AND ${free};`,
      ...accounts.ids,
      ref,
    );
    if (byRef.length === 1) return { kind: "expense", id: byRef[0].id, accountId: byRef[0].account_id };
  }

  const rows = await db.getAllAsync<{ id: string; account_id: string | null; amount: number }>(
    `SELECT e.id, e.account_id, CASE WHEN e.split_original_amount > 0 THEN e.split_original_amount ELSE e.amount END AS amount
       FROM expenses e
      WHERE e.source = 'email_auto' AND e.nature = ? AND e.account_id IN (${marks})
        AND e.date BETWEEN ? AND ? AND e.deleted_at IS NULL AND ${free};`,
    direction,
    ...accounts.ids,
    shiftDay(day, -1),
    shiftDay(day, 1),
  );
  const fits = rows.filter((r) => Math.abs(r.amount - parsed.amount) < 0.005);
  if (fits.length === 1) return { kind: "expense", id: fits[0].id, accountId: fits[0].account_id };
  if (fits.length > 1) return null;

  // A card payment the email added became a transfer, not an expense. The SMS for it joins that
  // transfer, so the payment isn't applied to the card a second time. The join is kept on the email
  // row (joined_sms_id): pending_sms.expense_id may only hold an expense.
  const transfers = await db.getAllAsync<{ id: string; email_id: string; account_id: string }>(
    `SELECT t.id, m.id AS email_id, m.account_id FROM email_messages m JOIN account_transfers t ON t.id = m.matched_transfer_id
      WHERE m.status = 'missing_added' AND m.account_id IN (${marks}) AND m.direction = ?
        AND m.txn_date BETWEEN ? AND ? AND ABS(t.amount - ?) < 0.005 AND t.deleted_at IS NULL
        AND (m.joined_sms_id IS NULL OR NOT EXISTS (SELECT 1 FROM pending_sms p WHERE p.id = m.joined_sms_id));`,
    ...accounts.ids,
    direction === "credit" ? "credit" : "debit",
    shiftDay(day, -1),
    shiftDay(day, 1),
    parsed.amount,
  );
  return transfers.length === 1 ? { kind: "transfer", id: transfers[0].id, emailId: transfers[0].email_id, accountId: transfers[0].account_id } : null;
}

/** Marks the SMS as handled by the email's transaction. */
export async function joinSmsToEmail(pendingSmsId: string, join: EmailJoin): Promise<void> {
  if (join.kind === "expense") {
    await markSmsProcessed(pendingSmsId, join.id);
    return;
  }
  // SMS first: if claiming the email then fails, the claim heals once the SMS row is gone, and a
  // processed SMS is never read twice.
  await markSmsProcessed(pendingSmsId, null);
  await getDatabase().runAsync(`UPDATE email_messages SET joined_sms_id = ? WHERE id = ?;`, pendingSmsId, join.emailId);
}
