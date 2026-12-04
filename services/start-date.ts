/**
 * "Ignore transactions before this date", for history that is incomplete and would skew the figures.
 *
 * Older expenses, credits and transfers are hidden, not deleted: they carry START_DATE_HIDDEN in
 * deleted_at, which every query already skips, and clearing or moving the date brings them back.
 *
 * Left alone, because the money is still real and their totals read these rows: anything linked to a
 * loan or an investment, and anything on a demat, investment, pension or loan account. Hisaab entries
 * stay too, even when their expense is hidden (see hisaabExcludeDeletedLinkSql).
 *
 * Bank and wallet balances would now start from nothing on that date, so the Start date screen asks
 * for each one's balance on the day.
 */

import { getDatabase } from "@/database";
import { DEFAULT_USER_ID } from "@/constants/app";
import { balanceAtCutoff, getBalanceBook } from "@/services/balance-book";
import { confirmBalance, setBalanceAtStartOf } from "@/services/balance-checkpoints";
import { getActiveAccounts, type FinancialAccount } from "@/services/financial-account";
import { bumpDataVersion } from "@/services/settings";
import { settingsStorage } from "@/services/storage";
import { START_DATE_HIDDEN, START_DATE_KEY } from "@/utils/start-date-marker";
import { isoDate } from "@/utils/local-date";


const KEPT_ACCOUNTS = `(SELECT id FROM financial_accounts WHERE account_type IN ('demat', 'investment', 'pension', 'loan'))`;

/** The expenses the start date can hide. */
const EXPENSE_CAN_HIDE = `nature IN ('realized', 'credit', 'ledger_adjustment')
  AND (account_id IS NULL OR account_id NOT IN ${KEPT_ACCOUNTS})
  AND NOT EXISTS (SELECT 1 FROM expense_investment_links il WHERE il.expense_id = expenses.id)
  AND NOT EXISTS (SELECT 1 FROM expense_loan_links ll WHERE ll.expense_id = expenses.id)`;

/** The transfers the start date can hide. */
const TRANSFER_CAN_HIDE = `linked_contribution_id IS NULL
  AND from_account_id NOT IN ${KEPT_ACCOUNTS}
  AND to_account_id NOT IN ${KEPT_ACCOUNTS}`;

/** The date (YYYY-MM-DD) before which transactions are ignored, or null when everything counts. */
export function getStartDate(): string | null {
  return settingsStorage.getString(START_DATE_KEY) ?? null;
}

export function isBeforeStartDate(date: string | null | undefined): boolean {
  const start = getStartDate();
  return !!start && !!date && date < start;
}

/** Start of the day it begins, epoch ms, or 0 when everything counts. */
export function startDateMs(): number {
  const start = getStartDate();
  if (!start) return 0;
  const [y, m, d] = start.split("-").map(Number);
  return new Date(y, m - 1, d).getTime();
}

/** How many transactions a start date would ignore, including any it ignores already. */
export async function countIgnoredBefore(userId: string, date: string): Promise<number> {
  const db = getDatabase();
  const live = `(deleted_at IS NULL OR deleted_at = '${START_DATE_HIDDEN}')`;
  const expenses = await db.getFirstAsync<{ n: number }>(
    `SELECT COUNT(*) AS n FROM expenses WHERE user_id = ? AND date < ? AND ${live} AND status != 'rejected' AND ${EXPENSE_CAN_HIDE};`,
    userId,
    date,
  );
  const transfers = await db.getFirstAsync<{ n: number }>(
    `SELECT COUNT(*) AS n FROM account_transfers WHERE user_id = ? AND date < ? AND ${live} AND ${TRANSFER_CAN_HIDE};`,
    userId,
    date,
  );
  return (expenses?.n ?? 0) + (transfers?.n ?? 0);
}

/**
 * Hide what's before the date and bring back what isn't. Safe to run any time, so it also runs on
 * app start: that catches rows from a restored backup or a date edited to before the start date.
 */
export async function applyStartDate(userId: string): Promise<void> {
  const start = getStartDate();
  const db = getDatabase();
  await db.withTransactionAsync(async () => {
    for (const table of ["expenses", "account_transfers"]) {
      await db.runAsync(
        `UPDATE ${table} SET deleted_at = NULL WHERE user_id = ? AND deleted_at = ?${start ? " AND date >= ?" : ""};`,
        ...(start ? [userId, START_DATE_HIDDEN, start] : [userId, START_DATE_HIDDEN]),
      );
    }
    if (!start) return;
    await db.runAsync(
      `UPDATE expenses SET deleted_at = ? WHERE user_id = ? AND deleted_at IS NULL AND date < ? AND ${EXPENSE_CAN_HIDE};`,
      START_DATE_HIDDEN,
      userId,
      start,
    );
    await db.runAsync(
      `UPDATE account_transfers SET deleted_at = ? WHERE user_id = ? AND deleted_at IS NULL AND date < ? AND ${TRANSFER_CAN_HIDE};`,
      START_DATE_HIDDEN,
      userId,
      start,
    );
  });
}

/**
 * Each bank and wallet keeps the balance it had on the date, worked out while its older transactions
 * still count. Once they're hidden, adding up from an earlier balance would miss them. A balance the
 * user types for the date replaces it (saveStartBalance).
 */
export async function setStartDate(userId: string, date: string): Promise<void> {
  settingsStorage.delete(START_DATE_KEY);
  await applyStartDate(userId);
  bumpDataVersion();
  const book = await getBalanceBook(dayBefore(date));
  const held = (await getStartBalanceAccounts(userId)).flatMap((a) => {
    const account = book.accounts.get(a.id);
    // Only where an earlier balance is being counted from: otherwise it's counted back from a later one.
    // The user already said what it was at that moment: theirs stands.
    if (account?.anchors.some((x) => x.date === date && x.time == null && x.source !== "kept" && x.source !== "carried")) return [];
    if (!account || !account.anchors.some((x) => x.date < date)) return [];
    const balance = balanceAtCutoff(book, account);
    return balance == null ? [] : [{ accountId: a.id, balance }];
  });
  settingsStorage.set(START_DATE_KEY, date);
  await applyStartDate(userId);
  bumpDataVersion();
  for (const h of held) await setBalanceAtStartOf({ ...h, userId, date, source: "kept" });
}

function dayBefore(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  return isoDate(new Date(y, m - 1, d - 1));
}

/** Count everything again. Balances entered for the start date stay, since they were true on that day. */
export async function clearStartDate(userId: string): Promise<void> {
  settingsStorage.delete(START_DATE_KEY);
  await applyStartDate(userId);
  bumpDataVersion();
}

/** The accounts whose balance depends on hidden rows. Card balances reset each month anyway. */
export async function getStartBalanceAccounts(userId: string): Promise<FinancialAccount[]> {
  const accounts = await getActiveAccounts(userId);
  return accounts.filter((a) => (a.account_type as string) === "savings" || (a.account_type as string) === "bank" || a.account_type === "wallet");
}

/** What was in the account on the start date, before that day's transactions. */
export async function saveStartBalance(accountId: string, date: string, balance: number): Promise<void> {
  await setBalanceAtStartOf({ accountId, userId: DEFAULT_USER_ID, date, balance, source: "opening" });
}

/**
 * Onboarding: what's in the account right now. From here every transaction moves it on, and anything
 * found from before only fills in its history.
 */
export async function saveBalanceToday(accountId: string, balance: number): Promise<void> {
  await confirmBalance({ accountId, userId: DEFAULT_USER_ID, balance });
}
