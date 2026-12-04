import { getDatabase } from "@/database";
import { settingsStorage } from "@/services/storage";
import { cachedByVersion } from "@/services/version-cache";
import { todayIso } from "@/utils/local-date";
import { round2 } from "@/utils/math";
import { START_DATE_KEY } from "@/utils/start-date-marker";

/**
 * The balance book: the one place a bank, wallet, pension or deposit balance is worked out.
 * (Credit cards still use the saved month openings in services/account-balance.ts.)
 *
 * A balance the user confirmed is a fixed point: it was true at that moment, whatever Arth had seen.
 * From it, later transactions move the balance on. A transaction dated before it, added or edited at
 * any time, can't change it or anything after it; it only explains part of the gap between what Arth
 * expected and what the user confirmed. That gap is never stored: it's worked out here each time.
 *
 * Fixed points ("anchors") are, in order of date:
 *  - opening balances the user typed for a month (account_month_balances, is_manual_override = 1),
 *    true at the start of the 1st. Rows Arth saved itself (override 0) are ignored;
 *  - balance_checkpoints (migration 102): true at as_of_time, or at the start of the day without one.
 *
 * Before the first fixed point a bank or wallet is worked backwards from it. With none at all, the
 * balance in the bank's latest message stands in, marked as an estimate; without that the balance is
 * not known, and is null, never a sum from ₹0. Pensions and deposits do start at ₹0.
 *
 * Nothing here writes. Reading a balance never changes one.
 */

export type AnchorSource = "month_opening" | "opening" | "confirmed" | "carried" | "kept";

export interface Anchor {
  id: string;
  date: string;
  /** Null: the start of the day, before its transactions. */
  time: string | null;
  balance: number;
  source: AnchorSource;
  note: string | null;
  createdAt: string;
}

/** One month's transactions between two neighbouring anchors. */
interface Cell {
  month: string;
  /** How many anchors come before these transactions. */
  seg: number;
  /** Dated after the cut-off day. */
  late: boolean;
  /** Dated after the bank's latest message (only used when there are no anchors). */
  afterSms: boolean;
  expenses: number;
  credits: number;
  transfersOut: number;
  transfersIn: number;
  adjustments: number;
}

export interface BookAccount {
  id: string;
  type: string;
  /** Pensions and deposits: with no anchor the balance starts at ₹0. */
  fromZero: boolean;
  anchors: Anchor[];
  cells: Cell[];
  /** The bank's latest message, standing in when there are no anchors. */
  sms: { balance: number; date: string } | null;
}

export interface BalanceBook {
  cutoff: string;
  accounts: Map<string, BookAccount>;
}

export interface BookMonth {
  opening: number;
  closing: number;
  expenses: number;
  credits: number;
  transfersOut: number;
  transfersIn: number;
  adjustments: number;
  /** closing − opening − what the transactions add up to. */
  unexplained: number;
  /** Worked out from the bank's message, not from a balance the user gave. */
  estimated: boolean;
}

export interface BalanceGap {
  checkpointId: string;
  accountId: string;
  accountType: string;
  date: string;
  time: string | null;
  confirmed: number;
  /** confirmed − what Arth expected: positive = more money than Arth saw. */
  gap: number;
  note: string | null;
}

const BANK_TYPES = new Set(["savings", "bank", "wallet"]);
export const isBankType = (type: string | null | undefined): boolean => BANK_TYPES.has(type ?? "");

/** "T…Z" and "datetime('now')" stamps are both UTC: bring them to one form to compare. */
const stamp = (col: string) => `REPLACE(SUBSTR(${col}, 1, 19), 'T', ' ')`;

/**
 * Whether a transaction came after balance `c`, confirmed on the same day. Its time decides. Without a
 * time ("00:00:00"), one already in Arth when the balance was confirmed was in it; one added later
 * wasn't, unless the user said so (in_confirmed_balance).
 */
const cameAfter = (time: string, created: string, included: string) => `(c.as_of_time IS NULL OR (
        ${included} = 0 AND CASE WHEN ${time} <> '00:00:00' THEN ${time} > c.as_of_time ELSE ${stamp(created)} > ${stamp("c.created_at")} END))`;

/**
 * When Arth could first have known of a transaction: its bank message's arrival, not the later scan
 * that read it, so one already in the account when the balance was confirmed isn't taken off again.
 */
const seenAt = (id: string, created: string) =>
  `COALESCE((SELECT datetime(MIN(p.sms_date) / 1000, 'unixepoch') FROM pending_sms p WHERE p.expense_id = ${id}), ${created})`;

/** How many of the account's anchors come before a transaction. */
const segOf = (account: string, date: string, time: string, created: string, included: string) => `(
  (SELECT COUNT(*) FROM balance_checkpoints c
    WHERE c.account_id = ${account} AND c.deleted_at IS NULL
      AND (c.as_of_date < ${date} OR (c.as_of_date = ${date} AND ${cameAfter(time, created, included)})))
  + (SELECT COUNT(*) FROM account_month_balances m
      WHERE m.account_id = ${account} AND m.is_manual_override = 1 AND m.month <= SUBSTR(${date}, 1, 7)))`;

async function loadBook(cutoff: string): Promise<BalanceBook> {
  const db = getDatabase();
  const [accounts, anchors, cells] = await Promise.all([
    db.getAllAsync<{ id: string; account_type: string; last_known_balance: number | null; last_balance_date: string | null }>(
      `SELECT id, account_type, last_known_balance, last_balance_date FROM financial_accounts WHERE account_type <> 'credit_card';`,
    ),
    db.getAllAsync<{ id: string; account_id: string; d: string; t: string | null; balance: number; source: AnchorSource; note: string | null; created_at: string }>(
      `SELECT id, account_id, as_of_date AS d, as_of_time AS t, balance, source, note, ${stamp("created_at")} AS created_at
         FROM balance_checkpoints WHERE deleted_at IS NULL
       UNION ALL
       SELECT id, account_id, month || '-01', NULL, opening_balance, 'month_opening', NULL, ${stamp("updated_at")}
         FROM account_month_balances WHERE is_manual_override = 1;`,
    ),
    db.getAllAsync<{
      account_id: string; m: string; seg: number; late: number; after_sms: number;
      expenses: number; credits: number; t_out: number; t_in: number; adj: number;
    }>(
      `SELECT x.account_id, SUBSTR(x.date, 1, 7) AS m, x.seg, x.date > ? AS late,
              x.date > SUBSTR(COALESCE(fa.last_balance_date, ''), 1, 10) AS after_sms,
              SUM(x.expenses) AS expenses, SUM(x.credits) AS credits, SUM(x.t_out) AS t_out, SUM(x.t_in) AS t_in, SUM(x.adj) AS adj
         FROM (
           SELECT e.account_id, SUBSTR(e.date, 1, 10) AS date,
                  CASE WHEN e.nature = 'realized' THEN COALESCE(e.split_original_amount, e.amount) ELSE 0 END AS expenses,
                  CASE WHEN e.nature = 'credit' THEN e.amount ELSE 0 END AS credits, 0 AS t_out, 0 AS t_in,
                  CASE WHEN e.nature <> 'ledger_adjustment' THEN 0
                       WHEN INSTR(COALESCE(e.description, ''), ' -]') > 0 THEN -e.amount ELSE e.amount END AS adj,
                  ${segOf("e.account_id", "SUBSTR(e.date, 1, 10)", "COALESCE(e.transaction_time, '00:00:00')", seenAt("e.id", "e.created_at"), "COALESCE(e.in_confirmed_balance, 0)")} AS seg
             FROM expenses e
            WHERE e.account_id IS NOT NULL AND e.deleted_at IS NULL AND e.status = 'approved'
              AND e.nature IN ('realized', 'credit', 'ledger_adjustment')
              AND (e.nature = 'ledger_adjustment' OR COALESCE(e.reclassified_as_transfer, 0) = 0)
           UNION ALL
           SELECT t.from_account_id, SUBSTR(t.date, 1, 10), 0, 0, t.amount, 0, 0,
                  ${segOf("t.from_account_id", "SUBSTR(t.date, 1, 10)", "COALESCE(l.transaction_time, '00:00:00')", seenAt("l.id", "COALESCE(l.created_at, t.created_at)"), "COALESCE(t.in_confirmed_balance, l.in_confirmed_balance, 0)")}
             FROM account_transfers t LEFT JOIN expenses l ON l.id = t.linked_expense_id WHERE t.deleted_at IS NULL
           UNION ALL
           SELECT t.to_account_id, SUBSTR(t.date, 1, 10), 0, 0, 0, t.amount, 0,
                  ${segOf("t.to_account_id", "SUBSTR(t.date, 1, 10)", "COALESCE(l.transaction_time, '00:00:00')", seenAt("l.id", "COALESCE(l.created_at, t.created_at)"), "COALESCE(t.in_confirmed_balance, l.in_confirmed_balance, 0)")}
             FROM account_transfers t LEFT JOIN expenses l ON l.id = t.linked_expense_id WHERE t.deleted_at IS NULL
         ) x
         JOIN financial_accounts fa ON fa.id = x.account_id AND fa.account_type <> 'credit_card'
        GROUP BY x.account_id, m, x.seg, late, after_sms;`,
      cutoff,
    ),
  ]);

  const book = new Map<string, BookAccount>();
  for (const a of accounts) {
    const bank = isBankType(a.account_type);
    book.set(a.id, {
      id: a.id,
      type: a.account_type,
      fromZero: !bank,
      anchors: [],
      cells: [],
      sms: bank && a.last_known_balance != null && a.last_balance_date ? { balance: a.last_known_balance, date: a.last_balance_date.slice(0, 10) } : null,
    });
  }
  for (const r of anchors) {
    book.get(r.account_id)?.anchors.push({ id: r.id, date: r.d, time: r.t, balance: r.balance, source: r.source, note: r.note, createdAt: r.created_at });
  }
  const order = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
  for (const a of book.values()) {
    a.anchors.sort((x, y) => order(x.date, y.date) || order(x.time ?? "", y.time ?? "") || order(x.createdAt, y.createdAt));
  }
  for (const c of cells) {
    book.get(c.account_id)?.cells.push({
      month: c.m, seg: c.seg, late: !!c.late, afterSms: !!c.after_sms,
      expenses: c.expenses, credits: c.credits, transfersOut: c.t_out, transfersIn: c.t_in, adjustments: c.adj,
    });
  }
  return { cutoff, accounts: book };
}

/** The book, remembered until anything is saved or the day changes. `cutoff`: the day "so far" ends on. */
const bookFor = cachedByVersion("balanceBook", loadBook);
export const getBalanceBook = (cutoff: string = todayIso()): Promise<BalanceBook> => bookFor(cutoff);

const netOf = (c: Cell) => -c.expenses + c.credits - c.transfersOut + c.transfersIn + c.adjustments;

/**
 * The balance after `seg` anchors and the transactions `counts` says are in by then.
 * Null when there's nothing to work it out from.
 */
function balanceAt(a: BookAccount, seg: number, counts: (c: Cell) => boolean): number | null {
  const sum = (pred: (c: Cell) => boolean) => a.cells.reduce((s, c) => (pred(c) ? s + netOf(c) : s), 0);
  if (seg > 0) return round2(a.anchors[seg - 1].balance + sum((c) => c.seg === seg && counts(c)));
  if (a.fromZero) return round2(sum((c) => c.seg === 0 && counts(c)));
  // Before the first anchor: take off what moved between then and it.
  if (a.anchors.length > 0) return round2(a.anchors[0].balance - sum((c) => c.seg === 0 && !counts(c)));
  if (a.sms) return round2(a.sms.balance + sum((c) => c.afterSms && counts(c)) - sum((c) => !c.afterSms && !counts(c)));
  return null;
}

const anchorsUpTo = (a: BookAccount, pred: (x: Anchor) => boolean) => a.anchors.reduce((n, x) => (pred(x) ? n + 1 : n), 0);

/** The balance at the end of the month, everything dated in it included. */
export function closingOf(a: BookAccount, month: string): number | null {
  return balanceAt(a, anchorsUpTo(a, (x) => x.date.slice(0, 7) <= month), (c) => c.month <= month);
}

/** The balance at the start of the 1st. A balance typed for that moment is what it opens at. */
export function openingOf(a: BookAccount, month: string): number | null {
  const first = `${month}-01`;
  return balanceAt(a, anchorsUpTo(a, (x) => x.date < first || (x.date === first && x.time == null)), (c) => c.month < month);
}

/** The balance at the end of the book's cut-off day. */
export function balanceAtCutoff(book: BalanceBook, a: BookAccount): number | null {
  return balanceAt(a, anchorsUpTo(a, (x) => x.date <= book.cutoff), (c) => !c.late);
}

export function monthOf(a: BookAccount, month: string): BookMonth | null {
  const opening = openingOf(a, month);
  const closing = closingOf(a, month);
  if (opening == null || closing == null) return null;
  const flows = flowsOf(a, month);
  const listed = opening - flows.expenses + flows.credits - flows.transfersOut + flows.transfersIn + flows.adjustments;
  return { opening, closing, ...flows, unexplained: round2(closing - listed), estimated: isEstimated(a) };
}

/** What moved in the month, whether or not the balance is known. */
export function flowsOf(a: BookAccount, month: string): Pick<BookMonth, "expenses" | "credits" | "transfersOut" | "transfersIn" | "adjustments"> {
  const out = { expenses: 0, credits: 0, transfersOut: 0, transfersIn: 0, adjustments: 0 };
  for (const c of a.cells) {
    if (c.month !== month) continue;
    out.expenses += c.expenses;
    out.credits += c.credits;
    out.transfersOut += c.transfersOut;
    out.transfersIn += c.transfersIn;
    out.adjustments += c.adjustments;
  }
  return out;
}

export const isEstimated = (a: BookAccount): boolean => a.anchors.length === 0 && !a.fromZero && a.sms != null;

/** The first month Arth knows anything about the account: history doesn't go further back. */
export function firstMonthOf(a: BookAccount): string | null {
  const months = a.cells.map((c) => c.month);
  if (a.anchors.length > 0) months.push(a.anchors[0].date.slice(0, 7));
  else if (a.sms) months.push(a.sms.date.slice(0, 7));
  return months.sort()[0] ?? null;
}

/**
 * The part of each confirmed balance Arth's transactions don't explain. Only balances the user
 * confirmed, and only with an earlier one to count from: without it there was nothing to expect.
 */
export function gapsOf(a: BookAccount): BalanceGap[] {
  const out: BalanceGap[] = [];
  a.anchors.forEach((x, i) => {
    if (x.source !== "confirmed") return;
    const expected = i > 0 || a.fromZero ? balanceAt(a, i, (c) => c.seg === i) : null;
    if (expected == null) return;
    const gap = round2(x.balance - expected);
    if (Math.abs(gap) < 0.01) return;
    out.push({ checkpointId: x.id, accountId: a.id, accountType: a.type, date: x.date, time: x.time, confirmed: x.balance, gap, note: x.note });
  });
  return out;
}

/** Bank and wallet gaps between two dates, both included, newest first. */
export async function getUnexplainedGaps(startDate: string, endDate: string, accountIds?: string[]): Promise<BalanceGap[]> {
  const book = await getBalanceBook();
  // Before the start date the transactions are hidden, so every balance there would look unexplained.
  const hiddenBefore = settingsStorage.getString(START_DATE_KEY) ?? "";
  const only = accountIds ? new Set(accountIds) : null;
  return [...book.accounts.values()]
    .filter((a) => isBankType(a.type) && (!only || only.has(a.id)))
    .flatMap(gapsOf)
    .filter((g) => g.date >= startDate && g.date <= endDate && g.date >= hiddenBefore)
    .sort((x, y) => (x.date < y.date ? 1 : x.date > y.date ? -1 : 0));
}

/** The transactions of that day that came after a confirmed balance: where its line goes in a list. */
export async function getIdsAfterCheckpoint(checkpointId: string): Promise<Set<string>> {
  const rows = await getDatabase().getAllAsync<{ id: string }>(
    `SELECT e.id FROM balance_checkpoints c
       JOIN expenses e ON e.account_id = c.account_id AND SUBSTR(e.date, 1, 10) = c.as_of_date AND e.deleted_at IS NULL
      WHERE c.id = ? AND ${cameAfter("COALESCE(e.transaction_time, '00:00:00')", seenAt("e.id", "e.created_at"), "COALESCE(e.in_confirmed_balance, 0)")}
     UNION
     SELECT t.id FROM balance_checkpoints c
       JOIN account_transfers t ON c.account_id IN (t.from_account_id, t.to_account_id) AND SUBSTR(t.date, 1, 10) = c.as_of_date AND t.deleted_at IS NULL
       LEFT JOIN expenses l ON l.id = t.linked_expense_id
      WHERE c.id = ? AND ${cameAfter("COALESCE(l.transaction_time, '00:00:00')", seenAt("l.id", "COALESCE(l.created_at, t.created_at)"), "COALESCE(t.in_confirmed_balance, l.in_confirmed_balance, 0)")};`,
    checkpointId,
    checkpointId,
  );
  return new Set(rows.map((r) => r.id));
}

/** Balances given for an account between two dates, newest first, whatever they explain. */
export async function getCheckpoints(accountId: string, startDate: string, endDate: string): Promise<Anchor[]> {
  const a = (await getBalanceBook()).accounts.get(accountId);
  return (a?.anchors ?? []).filter((x) => x.source !== "month_opening" && x.date >= startDate && x.date <= endDate).reverse();
}
