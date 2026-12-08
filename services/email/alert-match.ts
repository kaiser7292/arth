import { getDatabase } from "@/database";
import { DEFAULT_USER_ID } from "@/constants/app";
import { isIgnoredAccount } from "@/services/account-ignore";
import { sameAccountDigits, sameBankName } from "@/services/financial-account";
import { isBeforeStartDate } from "@/services/start-date";
import type { AlertReading } from "./alerts/read-alert";

/**
 * Matching an alert email to Arth (docs/EMAIL_IMAP_PROPOSAL.md 7.2). Stricter than statement
 * matching: alerts arrive within minutes and carry exact amounts.
 *
 *  1. Same reference number as a transaction (or in an SMS's text): a match.
 *  2. Otherwise same account, same direction, exactly the same amount, date within a day: one
 *     candidate is a match, more than one is "Needs a look".
 *  3. One alert to one transaction: a transaction another email already claimed isn't offered.
 *
 * Compared with approved, pending, rejected and deleted transactions (a match to a rejected or
 * deleted one ends as "Already handled", so it never comes back), both sides of transfers, and
 * split expenses on their full amount. All cards on one shared limit are searched together.
 * Scheduled dues aren't matched here: when a missing alert goes to the review queue,
 * createExpenseFromSms settles a matching due itself, as it does for SMS.
 */

export type AlertMatch =
  | { kind: "matched"; expenseId: string | null; transferId: string | null; accountId: string; handled: boolean; by: "reference" | "amount" }
  | { kind: "ambiguous"; accountId: string; candidates: { id: string; kind: "expense" | "transfer"; date: string }[] }
  | { kind: "none"; accountId: string }
  | { kind: "no_account" }
  | { kind: "ignored"; reason: string };

interface AccountRow {
  id: string;
  bank_name: string | null;
  account_type: string;
}

/** The account for the alert's digits, with its shared-limit siblings for a card. */
export async function accountsForDigits(
  digits: string,
  bank: string | null,
  alsoBank: string | null = null,
  accountType: string | null = null,
): Promise<{ primary: AccountRow; ids: string[] } | null> {
  const db = getDatabase();
  // The same rules as SMS (discoverOrUpdateAccount): last 3 or 4 digits either way ("304" =
  // "9304"), exact first, and the same bank when the alert names one. Another bank's account
  // with the same digits is never used. "Unknown" (generic patterns, templates without a bank)
  // names no bank. `alsoBank` is the email sender's bank: either name is enough.
  const banks = [bank, alsoBank].filter((b): b is string => !!b && b.trim() !== "" && !/^unknown$/i.test(b.trim()));
  const all = await db.getAllAsync<AccountRow & { account_identifier: string }>(
    `SELECT id, bank_name, account_type, account_identifier FROM financial_accounts
      WHERE user_id = ? AND is_active = 1 AND closed_at IS NULL AND account_identifier IS NOT NULL
      ORDER BY created_at ASC;`,
    DEFAULT_USER_ID,
  );
  const fitting = all.filter((a) => sameAccountDigits(a.account_identifier, digits) && (banks.length === 0 || banks.some((b) => sameBankName(a.bank_name, b))));
  // A card alert goes to a card and an account alert to an account, when the alert says which:
  // "SBI Card" counts as SBI, so its card 1234 would otherwise fit an SBI savings account ending 1234.
  // When no account of that kind fits, the others are still used, as SMS does.
  const isCard = (t: string) => t === "credit_card";
  const sameKind = accountType ? fitting.filter((a) => isCard(a.account_type) === isCard(accountType)) : [];
  const fits = sameKind.length > 0 ? sameKind : fitting;
  const rows = [...fits.filter((a) => a.account_identifier === digits), ...fits.filter((a) => a.account_identifier !== digits)];
  const primary = rows[0];
  if (!primary) return null;
  if (primary.account_type !== "credit_card" || !primary.bank_name) return { primary, ids: [primary.id] };
  const pool = await db.getAllAsync<{ id: string }>(
    `SELECT id FROM financial_accounts WHERE user_id = ? AND is_active = 1 AND account_type = 'credit_card' AND bank_name = ?;`,
    DEFAULT_USER_ID,
    primary.bank_name,
  );
  return { primary, ids: Array.from(new Set([primary.id, ...pool.map((p) => p.id)])) };
}

function shiftDay(day: string, days: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

const marks = (n: number) => Array.from({ length: n }, () => "?").join(",");

interface ExpenseCandidate {
  id: string;
  date: string;
  status: string;
  deleted_at: string | null;
}

interface TransferCandidate {
  id: string;
  date: string;
  deleted_at: string | null;
  linked_expense_id: string | null;
}

/** Ids other emails already matched or created (one alert, one transaction). */
async function claimedIds(exceptEmailId: string | null): Promise<{ expenses: Set<string>; transfers: Set<string> }> {
  const rows = await getDatabase().getAllAsync<{ e1: string | null; e2: string | null; t: string | null }>(
    `SELECT matched_expense_id AS e1, created_expense_id AS e2, matched_transfer_id AS t FROM email_messages
      WHERE (matched_expense_id IS NOT NULL OR created_expense_id IS NOT NULL OR matched_transfer_id IS NOT NULL)
        AND (? IS NULL OR id != ?);`,
    exceptEmailId,
    exceptEmailId,
  );
  const expenses = new Set<string>();
  const transfers = new Set<string>();
  for (const r of rows) {
    if (r.e1) expenses.add(r.e1);
    if (r.e2) expenses.add(r.e2);
    if (r.t) transfers.add(r.t);
  }
  return { expenses, transfers };
}

export async function matchAlert(reading: AlertReading, opts: { emailId?: string | null } = {}): Promise<AlertMatch> {
  const db = getDatabase();
  const { parsed } = reading;
  // The sender's bank (from the verified From: domain) is surer than a bank guessed from the text.
  let senderBank: string | null = null;
  if (opts.emailId) {
    const row = await db.getFirstAsync<{ bank: string | null }>(`SELECT bank FROM email_messages WHERE id = ?;`, opts.emailId);
    senderBank = row?.bank ?? null;
  }
  if (isIgnoredAccount(parsed.bank, reading.accountLast4) || (senderBank && isIgnoredAccount(senderBank, reading.accountLast4))) {
    return { kind: "ignored", reason: "An account you told Arth to ignore." };
  }
  if (isBeforeStartDate(reading.date)) return { kind: "ignored", reason: "Before your start date in Arth." };

  const accounts = await accountsForDigits(reading.accountLast4, parsed.bank, senderBank, parsed.accountType ?? null);
  if (!accounts) return { kind: "no_account" };
  const accountId = accounts.primary.id;
  const ids = accounts.ids;
  const claimed = await claimedIds(opts.emailId ?? null);
  const handled = (e: { status?: string; deleted_at: string | null }) => e.deleted_at != null || e.status === "rejected";

  // 1. Reference number.
  if (reading.referenceNo) {
    const byRef = (
      await db.getAllAsync<ExpenseCandidate>(
        `SELECT id, date, status, deleted_at FROM expenses
          WHERE account_id IN (${marks(ids.length)})
            AND (reference_no = ? OR (date BETWEEN ? AND ? AND raw_source_text LIKE ?))
            AND nature IN ('realized', 'credit');`,
        ...ids,
        reading.referenceNo,
        shiftDay(reading.date, -2),
        shiftDay(reading.date, 2),
        `%${reading.referenceNo}%`,
      )
    ).filter((e) => !claimed.expenses.has(e.id));
    if (byRef.length === 1) {
      return { kind: "matched", expenseId: byRef[0].id, transferId: null, accountId, handled: handled(byRef[0]), by: "reference" };
    }
  }

  // 2. Same account, direction, exact amount, within a day.
  const from = shiftDay(reading.date, -1);
  const to = shiftDay(reading.date, 1);
  const nature = reading.direction === "credit" ? "credit" : "realized";
  const expenses = (
    await db.getAllAsync<ExpenseCandidate & { amount: number }>(
      `SELECT id, date, status, deleted_at,
              CASE WHEN split_original_amount IS NOT NULL AND split_original_amount > 0 THEN split_original_amount ELSE amount END AS amount
         FROM expenses
        WHERE account_id IN (${marks(ids.length)}) AND nature = ? AND date BETWEEN ? AND ?;`,
      ...ids,
      nature,
      from,
      to,
    )
  ).filter((e) => Math.abs(e.amount - reading.amount) < 0.005 && !claimed.expenses.has(e.id));

  const transferSide = reading.direction === "debit" ? "from_account_id" : "to_account_id";
  const transfers = (
    await db.getAllAsync<TransferCandidate & { amount: number }>(
      `SELECT id, date, deleted_at, linked_expense_id, amount FROM account_transfers
        WHERE ${transferSide} IN (${marks(ids.length)}) AND date BETWEEN ? AND ?;`,
      ...ids,
      from,
      to,
    )
  ).filter((t) => Math.abs(t.amount - reading.amount) < 0.005 && !claimed.transfers.has(t.id));

  // A transfer and the expense it was made from are one movement, not two candidates.
  const linked = new Set(transfers.map((t) => t.linked_expense_id).filter((x): x is string => !!x));
  const exp = expenses.filter((e) => !linked.has(e.id));
  // Deleted or rejected copies of a live candidate don't make it ambiguous.
  const liveExp = exp.filter((e) => !handled(e));
  const liveTr = transfers.filter((t) => t.deleted_at == null);
  const live = liveExp.length + liveTr.length;

  if (live === 1) {
    if (liveExp.length === 1) return { kind: "matched", expenseId: liveExp[0].id, transferId: null, accountId, handled: false, by: "amount" };
    return { kind: "matched", expenseId: null, transferId: liveTr[0].id, accountId, handled: false, by: "amount" };
  }
  if (live > 1) {
    return {
      kind: "ambiguous",
      accountId,
      candidates: [
        ...liveExp.map((e) => ({ id: e.id, kind: "expense" as const, date: e.date })),
        ...liveTr.map((t) => ({ id: t.id, kind: "transfer" as const, date: t.date })),
      ],
    };
  }
  // Only rejected or deleted ones: already handled, whatever their number.
  const gone = [...exp.filter(handled).map((e) => ({ e, t: null })), ...transfers.filter((t) => t.deleted_at != null).map((t) => ({ e: null, t }))];
  if (gone.length > 0) {
    const g = gone[0];
    return { kind: "matched", expenseId: g.e?.id ?? null, transferId: g.t?.id ?? null, accountId, handled: true, by: "amount" };
  }
  return { kind: "none", accountId };
}
