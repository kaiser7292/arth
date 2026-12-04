/**
 * Day-by-day statement for a demat (or other market-valued) account, month by month.
 *
 * For every day with a snapshot or a transfer:
 *   value      portfolio + idle cash that day: the snapshot, or the previous value ± money moved
 *   in / out   transfers into / out of the account that day (invested / withdrawn)
 *   gain       value − previous day's value − in + out   (what the market did, not your money);
 *              only on snapshot days — between snapshots nothing but the transfers is known
 *
 * A month's gain is its days' gains added up. Values come from the snapshot tables — the same
 * numbers the rest of the Demat screens show. Read-only.
 */

import { getDatabase } from "@/database";
import { addDays } from "@/utils/date";
import { todayIso } from "@/utils/local-date";

export interface DematDayEntry {
  id: string;
  direction: "in" | "out";
  amount: number;
  /** The other account's name. */
  counterparty: string;
}

export interface SnapshotValue {
  id: string;
  date: string;
  value: number;
}

export interface DematDay {
  date: string;
  value: number;
  /** Idle cash as of this day: that day's, or the last one before it. Null when never recorded. */
  cash: number | null;
  /** The rows saved for this very day, to edit or delete. */
  portfolioSnap: SnapshotValue | null;
  cashSnap: SnapshotValue | null;
  moneyIn: number;
  moneyOut: number;
  gain: number;
  /** Gain against what was at work that day (previous value + money in), or null with nothing at work. */
  gainPct: number | null;
  /** A snapshot was recorded this day (otherwise the value is carried from an earlier one). */
  hasSnapshot: boolean;
  /** The account's first-ever snapshot: its value is where tracking starts, not a gain. */
  isStart: boolean;
  /**
   * The day the gain is measured from, when that's more than a day before — after a gap of
   * skipped days the gain covers all of them. Null when it's just the previous day (or no gain).
   */
  gainSince: string | null;
  entries: DematDayEntry[];
}

export interface DematMonth {
  /** YYYY-MM */
  month: string;
  /** What the market made or lost over the month. */
  gain: number;
  /** Newest first. */
  days: DematDay[];
}

export interface DematTransferRow {
  id: string;
  date: string;
  amount: number;
  from_account_id: string;
  counterparty: string;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

function groupByDate<T extends { date: string }>(rows: readonly T[]): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const r of rows) {
    const list = map.get(r.date);
    if (list) list.push(r);
    else map.set(r.date, [r]);
  }
  return map;
}

/** Every month with activity, newest first. Pure: snapshots/transfers in, one pass over the days. */
export function buildDematMonths(
  accountId: string,
  portfolio: readonly SnapshotValue[],
  cash: readonly SnapshotValue[],
  transfers: readonly DematTransferRow[],
  today = todayIso(),
): DematMonth[] {
  const portfolioOn = new Map(portfolio.map((r) => [r.date, r]));
  const cashOn = new Map(cash.map((r) => [r.date, r]));
  const transfersOn = groupByDate(transfers);
  const dates = [...new Set([...portfolioOn.keys(), ...cashOn.keys(), ...transfersOn.keys()])]
    .filter((d) => d <= today)
    .sort();

  const months: DematMonth[] = [];
  let holdings = 0;
  let idle: number | null = null;
  let prev = 0;
  // The last snapshot: a gain covers everything since it, money-only days in between included.
  let prevDate: string | null = null;
  let tracking = false;
  for (const date of dates) {
    const entries: DematDayEntry[] = (transfersOn.get(date) ?? []).map((t) => ({
      id: t.id,
      direction: t.from_account_id === accountId ? "out" : "in",
      amount: t.amount,
      counterparty: t.counterparty,
    }));
    const moneyIn = round2(entries.filter((e) => e.direction === "in").reduce((s, e) => s + e.amount, 0));
    const moneyOut = round2(entries.filter((e) => e.direction === "out").reduce((s, e) => s + e.amount, 0));
    const portfolioSnap = portfolioOn.get(date) ?? null;
    const cashSnap = cashOn.get(date) ?? null;
    if (portfolioSnap) holdings = portfolioSnap.value;
    if (cashSnap) idle = cashSnap.value;
    const hasSnapshot = portfolioSnap != null || cashSnap != null;
    // The first snapshot ever is where tracking starts — compared against nothing, its whole
    // value would read as gain.
    const isStart = hasSnapshot && !tracking;
    // Without a snapshot that day, the money moved is all that changed — so a deposit isn't
    // later read as market gain when the next snapshot includes it.
    const value: number = hasSnapshot ? holdings + (idle ?? 0) : prev + moneyIn - moneyOut;
    const gain = hasSnapshot && !isStart ? round2(value - prev - moneyIn + moneyOut) : 0;
    const atWork = prev + moneyIn;
    const day: DematDay = {
      date,
      value: round2(value),
      cash: idle,
      portfolioSnap,
      cashSnap,
      moneyIn,
      moneyOut,
      gain,
      gainPct: atWork > 0 ? round2((gain / atWork) * 100) : null,
      hasSnapshot,
      isStart,
      gainSince: gain !== 0 && prevDate != null && prevDate < addDays(date, -1) ? prevDate : null,
      entries,
    };
    const month = date.slice(0, 7);
    let bucket = months[months.length - 1];
    if (bucket?.month !== month) {
      bucket = { month, gain: 0, days: [] };
      months.push(bucket);
    }
    bucket.days.push(day);
    bucket.gain = round2(bucket.gain + gain);
    prev = value;
    if (hasSnapshot) {
      tracking = true;
      prevDate = date;
    }
  }
  for (const m of months) m.days.reverse();
  return months.reverse();
}

/**
 * Idle cash as it stood on a day, and whether that day has a figure of its own. For a snapshot
 * added for a past day, whose cash isn't today's.
 */
export function cashAsOf(months: readonly DematMonth[], date: string): { value: number | null; savedThatDay: boolean } {
  for (const m of months) {
    const day = m.days.find((d) => d.date <= date);
    if (day) return { value: day.cash, savedThatDay: day.date === date && day.cashSnap != null };
  }
  return { value: null, savedThatDay: false };
}

export async function getDematStatement(accountId: string): Promise<DematMonth[]> {
  const db = getDatabase();
  const [portfolio, cash, transfers] = await Promise.all([
    db.getAllAsync<SnapshotValue>(
      `SELECT id, snapshot_date AS date, portfolio_value AS value FROM demat_portfolio_snapshots WHERE account_id = ?;`,
      accountId,
    ),
    db.getAllAsync<SnapshotValue>(
      `SELECT id, snapshot_date AS date, fund_value AS value FROM demat_fund_snapshots WHERE account_id = ?;`,
      accountId,
    ),
    db.getAllAsync<DematTransferRow>(
      `SELECT t.id, t.date, t.amount, t.from_account_id,
              COALESCE(fa.account_label, fa.bank_name, 'Another account') AS counterparty
         FROM account_transfers t
         LEFT JOIN financial_accounts fa
           ON fa.id = CASE WHEN t.from_account_id = ? THEN t.to_account_id ELSE t.from_account_id END
        WHERE (t.from_account_id = ? OR t.to_account_id = ?) AND t.deleted_at IS NULL;`,
      accountId,
      accountId,
      accountId,
    ),
  ]);
  return buildDematMonths(accountId, portfolio, cash, transfers);
}
