import type { SQLiteDatabase } from "expo-sqlite";
import { todayIso } from "@/utils/local-date";
import { generateUUID } from "@/utils/uuid";

/**
 * Moving to balance checkpoints (migration 102, docs in services/balance-book.ts).
 *
 * Until 5.4 each month's opening balance was saved when a screen looked at it, and went stale when an
 * older transaction changed. Working everything out from the balances the user typed can therefore
 * give a different figure today. Neither is certain to be right: the old one may have been matched to
 * the bank since. So the figure on screen doesn't move by itself. Where the two differ by a rupee or
 * more, the old opening of this month is kept as a "carried" checkpoint, and Update balances asks
 * the user what the bank says (services/balance-checkpoints.ts).
 *
 * Runs inside migration 102 and after restoring a backup made before it. Its SQL is written out here,
 * not shared with the app's services, so a later change to them can't break an old upgrade.
 */

interface MonthRow { account_id: string; month: string; opening_balance: number; is_manual_override: number }

const prevMonthOf = (month: string): string => {
  const [y, m] = month.split("-").map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
};
const cents = (n: number) => Math.round(n * 100) / 100;

export async function carryOverOldBalances(db: SQLiteDatabase, today: string = todayIso()): Promise<number> {
  const accounts = await db.getAllAsync<{ id: string; user_id: string; account_type: string }>(
    `SELECT id, user_id, account_type FROM financial_accounts
      WHERE account_type IN ('savings', 'bank', 'wallet', 'pension', 'investment');`,
  );
  if (accounts.length === 0) return 0;
  const rows = await db.getAllAsync<MonthRow>(
    "SELECT account_id, month, opening_balance, is_manual_override FROM account_month_balances;",
  );
  const net = await db.getAllAsync<{ account_id: string; m: string; net: number }>(
    `SELECT account_id, m, SUM(v) AS net FROM (
       SELECT account_id, substr(date, 1, 7) AS m,
              CASE nature WHEN 'realized' THEN -COALESCE(split_original_amount, amount)
                          WHEN 'credit' THEN amount
                          ELSE CASE WHEN INSTR(COALESCE(description, ''), ' -]') > 0 THEN -amount ELSE amount END END AS v
         FROM expenses
        WHERE account_id IS NOT NULL AND deleted_at IS NULL AND status = 'approved'
          AND nature IN ('realized', 'credit', 'ledger_adjustment')
          AND (nature = 'ledger_adjustment' OR COALESCE(reclassified_as_transfer, 0) = 0)
       UNION ALL
       SELECT from_account_id, substr(date, 1, 7), -amount FROM account_transfers WHERE deleted_at IS NULL
       UNION ALL
       SELECT to_account_id, substr(date, 1, 7), amount FROM account_transfers WHERE deleted_at IS NULL
     ) GROUP BY account_id, m;`,
  );
  const corrected = new Map(
    (
      await db.getAllAsync<{ account_id: string; last: string }>(
        `SELECT account_id, MAX(date) AS last FROM expenses
          WHERE account_id IS NOT NULL AND deleted_at IS NULL AND status = 'approved'
            AND nature = 'ledger_adjustment' AND description LIKE '[Balance Adjustment%'
          GROUP BY account_id;`,
      )
    ).map((r) => [r.account_id, r.last]),
  );

  const month = today.slice(0, 7);
  const prev = prevMonthOf(month);
  let kept = 0;
  for (const a of accounts) {
    const own = new Map(rows.filter((r) => r.account_id === a.id).map((r) => [r.month, r]));
    const flows = net.filter((n) => n.account_id === a.id);
    const sum = (from: string | null, before: string) =>
      flows.reduce((s, f) => ((from == null || f.m >= from) && f.m < before ? s + f.net : s), 0);

    // What this month opened at until now, the way the ledger worked it out.
    const now = own.get(month);
    if (now?.is_manual_override === 1) continue; // typed by the user: nothing to carry
    const before = own.get(prev);
    let old: number | null = null;
    if (before) old = before.opening_balance + sum(prev, month);
    else if (now) old = now.opening_balance;
    else {
      // No saved month to go on: the screens added up from ₹0. That is only worth keeping where the
      // user corrected it to the bank's figure since.
      const last = [...own.keys()].filter((m) => m < month).sort().pop();
      const fixed = corrected.get(a.id);
      if (fixed && (!last || fixed.slice(0, 7) > last)) old = sum(null, month);
    }
    if (old == null) continue;

    const typed = [...own.values()].filter((r) => r.is_manual_override === 1 && r.month <= month).sort((x, y) => (x.month < y.month ? 1 : -1))[0];
    const fromZero = a.account_type === "pension" || a.account_type === "investment";
    const fresh = typed ? typed.opening_balance + sum(typed.month, month) : fromZero ? sum(null, month) : null;
    if (fresh != null && Math.abs(fresh - old) < 1) continue;

    const at = new Date().toISOString();
    await db.runAsync(
      `INSERT INTO balance_checkpoints (id, user_id, account_id, as_of_date, as_of_time, balance, source, created_at, updated_at)
       VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?);`,
      generateUUID(),
      a.user_id,
      a.id,
      `${month}-01`,
      cents(old),
      // With nothing else to compare it to there is no choice to offer.
      fresh == null ? "kept" : "carried",
      at,
      at,
    );
    kept++;
  }
  return kept;
}
