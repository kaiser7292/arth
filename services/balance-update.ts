import { getDatabase } from "@/database";
import { adjustAccountAvailable, getComputedBalances, getEstimatedAccountIds } from "@/services/account-balance";
import { balanceAtCutoff, getBalanceBook } from "@/services/balance-book";
import { confirmBalance, getCarriedBalances } from "@/services/balance-checkpoints";
import { getActiveAccounts } from "@/services/financial-account";
import { bumpDataVersion } from "@/services/settings";
import { settingsStorage } from "@/services/storage";
import { todayIso } from "@/utils/date";

/**
 * Update balances: the user types what's really in each bank account and wallet, and what's owed
 * on each card.
 *  - Bank or wallet: the figure is kept as true from that moment (services/balance-checkpoints.ts).
 *    What Arth's transactions don't explain is worked out from it and counts in money in and out,
 *    never in a budget.
 *  - Card: a ledger ADJUSTMENT entry ("[Balance Adjustment ±]") makes up the gap, counted the same.
 * When the user wants a money-out difference counted in the budget, it's also recorded as a plain
 * uncategorised spend, which then explains it.
 *
 * Cards sharing one limit (same bank) are one line: what's owed across them.
 *
 * Also the Home nudge: shown when no money has moved for 3 days or more, until dismissed for that
 * quiet spell (the next transaction starts a new one).
 */

export interface BalanceLine {
  /** First account of the line; the adjustment is written there. */
  accountId: string;
  accountIds: string[];
  name: string;
  kind: "balance" | "card_due";
  /** Arth's figure now: balance, or what's owed. 0 when not known. */
  current: number;
  /** False for a bank or wallet Arth has no balance for: nothing given, none in its messages. */
  known: boolean;
  /** Taken from the bank's latest message, as the user hasn't given one. */
  estimated: boolean;
  /** The figure was kept from before checkpoints, and a fresh count gives another one. */
  carried: { checkpointId: string; recalculated: number } | null;
  /** Cards: the limit, when set. */
  limit: number | null;
  /**
   * The latest figure the bank's own SMS gave, when there is one: the balance, with what has moved
   * since added, or (cards) what's owed, worked out as limit − available. Update balances starts the box at this.
   */
  sms: { value: number; date: string | null } | null;
}

const QUIET_DAYS = 3;
const DISMISSED_KEY = "balance_nudge_dismissed_for";

const round2 = (n: number) => Math.round(n * 100) / 100;

async function balanceOn(accountId: string, day: string): Promise<number | null> {
  const book = await getBalanceBook(day);
  const account = book.accounts.get(accountId);
  return account ? balanceAtCutoff(book, account) : null;
}

export async function getBalanceLines(userId: string): Promise<BalanceLine[]> {
  const carried = new Map((await getCarriedBalances()).map((c) => [c.accountId, c]));
  const accounts = (await getActiveAccounts(userId)).filter(
    // A pension or deposit only while its old figure waits to be checked.
    (a) => ["savings", "bank", "wallet", "credit_card"].includes(a.account_type as string) || carried.has(a.id),
  );
  if (accounts.length === 0) return [];
  const computed = await getComputedBalances(accounts.map((a) => a.id));
  const estimated = await getEstimatedAccountIds();
  const book = await getBalanceBook();
  const name = (a: (typeof accounts)[number]) => `${a.account_label || a.bank_name}${a.account_identifier ? ` ··${a.account_identifier}` : ""}`;

  const lines: BalanceLine[] = [];
  for (const a of accounts.filter((x) => x.account_type !== "credit_card")) {
    const current = computed[a.id];
    const old = carried.get(a.id);
    const booked = book.accounts.get(a.id);
    // A message from before (or on) the day the user last gave a balance has nothing to add to it.
    const given = [...(booked?.anchors ?? [])].reverse().find((x) => x.source !== "carried" && x.source !== "kept");
    const smsDay = (a.last_balance_date ?? "").slice(0, 10);
    const newer = !given || smsDay > given.date || (given.time == null && smsDay === given.date);
    let sms: BalanceLine["sms"] = null;
    if (a.last_known_balance != null && newer) {
      // True on the message's day: bring it up to now with what has moved since, as saving it says "now".
      const then = smsDay ? await balanceOn(a.id, smsDay) : null;
      const since = then != null && current != null ? current - then : 0;
      sms = { value: round2(a.last_known_balance + since), date: a.last_balance_date };
    }
    lines.push({
      accountId: a.id,
      accountIds: [a.id],
      name: name(a),
      kind: "balance",
      current: round2(current ?? 0),
      known: current != null,
      estimated: estimated.has(a.id),
      carried: old ? { checkpointId: old.checkpointId, recalculated: old.recalculated } : null,
      limit: null,
      sms,
    });
  }
  // Cards: one line per bank, as cards from one bank share a limit.
  const byBank = new Map<string, typeof accounts>();
  for (const a of accounts.filter((x) => x.account_type === "credit_card")) {
    byBank.set(a.bank_name, [...(byBank.get(a.bank_name) ?? []), a]);
  }
  for (const cards of byBank.values()) {
    const owed = cards.reduce((s, c) => s + (computed[c.id] ?? 0), 0);
    const limit = Math.max(0, ...cards.map((c) => c.credit_limit ?? 0)) || null;
    // Differences are written on the card that carries the limit.
    const holder = [...cards].sort((x, y) => (y.credit_limit ?? 0) - (x.credit_limit ?? 0))[0];
    // A card's SMS reports what's left to spend; with a limit that gives what's owed. Cards
    // sharing a limit report the shared figure, so the freshest one stands for the line.
    const reported = cards
      .filter((c) => c.last_known_balance != null)
      .sort((x, y) => ((y.last_balance_date ?? "") > (x.last_balance_date ?? "") ? 1 : -1))[0];
    const sms =
      limit && reported?.last_known_balance != null
        ? { value: round2(Math.max(0, limit - reported.last_known_balance)), date: reported.last_balance_date }
        : null;
    lines.push({
      accountId: holder.id,
      accountIds: cards.map((c) => c.id),
      name: cards.length === 1 ? `${name(cards[0])} card` : `${cards[0].bank_name} cards (${cards.map((c) => `··${c.account_identifier}`).join(", ")})`,
      kind: "card_due",
      current: round2(owed),
      known: true,
      estimated: false,
      carried: null,
      limit,
      sms,
    });
  }
  return lines;
}

/** Merchant name on the spend recorded when a balance difference is counted in the budget. */
export const BALANCE_DIFFERENCE_MERCHANT = "Balance adjustment";

/**
 * Brings an account to `value` (a balance, or for cards what's owed):
 *   - a bank or wallet: confirmed as true now;
 *   - a card: a ledger ADJUSTMENT entry for the gap, dated today. Nothing under ₹1.
 * A money-out gap with countInBudget is a plain uncategorised spend, so the budget counts it too.
 * Money out = less in a bank account or wallet, more owed on a card.
 * Returns whether anything was recorded.
 */
export async function recordBalanceDifference(
  userId: string,
  target: Pick<BalanceLine, "accountId" | "kind" | "current" | "limit"> & { known?: boolean },
  value: number,
  note?: string,
  options: { countInBudget?: boolean } = {},
): Promise<boolean> {
  const delta = value - target.current;
  if (!Number.isFinite(delta)) return false;
  const isMoneyOut = target.kind === "balance" ? delta < 0 : delta > 0;
  const spend = !!options.countInBudget && isMoneyOut && target.known !== false && Math.abs(delta) >= 1;
  if (target.kind === "card_due" && Math.abs(delta) < 1) return false;
  if (spend) {
    const { createExpense } = await import("@/services/expense-crud");
    await createExpense({
      user_id: userId,
      amount: round2(Math.abs(delta)),
      date: todayIso(),
      nature: "realized",
      account_id: target.accountId,
      merchant_name: BALANCE_DIFFERENCE_MERCHANT,
      description: note?.trim() || "Spending Arth missed, matched to the bank",
    });
    if (target.kind === "card_due") return true;
  }
  if (target.kind === "balance") {
    await confirmBalance({ accountId: target.accountId, userId, balance: value, note });
    return true;
  }
  // Cards: adjustAccountAvailable takes what's left to spend; owed = limit − available.
  await adjustAccountAvailable({ accountId: target.accountId, userId, actualAvailable: (target.limit ?? 0) - value, description: note?.trim() || "Updated balance" });
  return true;
}

/**
 * Saves the lines whose figure differs from Arth's by ₹1 or more, and the ones the user said are
 * right as they are (`confirmed`). Returns how many were recorded.
 */
export async function saveBalanceUpdates(
  userId: string,
  updates: { line: BalanceLine; value: number; note?: string; countInBudget?: boolean; confirmed?: boolean }[],
): Promise<number> {
  let changed = 0;
  for (const { line, value, note, countInBudget, confirmed } of updates) {
    if (!Number.isFinite(value)) continue;
    const same = line.known && Math.abs(value - line.current) < 1;
    if (same && !(confirmed && line.kind === "balance")) continue;
    if (await recordBalanceDifference(userId, line, value, note, { countInBudget })) changed++;
  }
  return changed;
}

/**
 * A balance the account's own SMS reported is its true figure (a pension's EPFO "TOTAL BALANCE"):
 * add one adjustment so Arth's balance matches it. An adjustment, not money in or out: PF growth
 * isn't spendable income, and counting it would distort money in and the savings rate. Only when that SMS holds the account's newest
 * balance (an older one read later doesn't overwrite it), so a history scan can't roll it back.
 * Returns the adjustment made (0 when it already matched or the SMS wasn't the newest).
 */
export async function matchBalanceFromSms(userId: string, accountId: string, balance: number, note: string): Promise<number> {
  const acct = await getDatabase().getFirstAsync<{ account_type: string; last_known_balance: number | null }>(
    "SELECT account_type, last_known_balance FROM financial_accounts WHERE id = ?;",
    accountId,
  );
  if (!acct || acct.account_type === "credit_card" || acct.account_type === "loan") return 0;
  if (acct.last_known_balance == null || Math.abs(acct.last_known_balance - balance) >= 0.5) return 0;
  return adjustAccountAvailable({ accountId, userId, actualAvailable: balance, description: note });
}

/** The latest day any money moved (an approved transaction, adjustment or transfer) or a balance was confirmed. */
export async function getLastMovementDate(userId: string): Promise<string | null> {
  const row = await getDatabase().getFirstAsync<{ d: string | null }>(
    `SELECT MAX(d) AS d FROM (
       SELECT MAX(date) AS d FROM expenses
        WHERE user_id = ? AND deleted_at IS NULL AND status = 'approved' AND nature IN ('realized', 'credit', 'ledger_adjustment')
       UNION ALL
       SELECT MAX(date) AS d FROM account_transfers WHERE user_id = ? AND deleted_at IS NULL
       UNION ALL
       SELECT MAX(as_of_date) AS d FROM balance_checkpoints WHERE user_id = ? AND deleted_at IS NULL AND source = 'confirmed'
     );`,
    userId,
    userId,
    userId,
  );
  return row?.d ? row.d.slice(0, 10) : null;
}

function daysBetween(from: string, to: string): number {
  return Math.round((new Date(`${to}T00:00:00Z`).getTime() - new Date(`${from}T00:00:00Z`).getTime()) / 86400000);
}

/** Days since money last moved, when the Home nudge should show; null when it shouldn't. */
export async function getBalanceNudge(userId: string, today: string = todayIso()): Promise<{ quietDays: number } | null> {
  const last = await getLastMovementDate(userId);
  if (!last) return null;
  const quietDays = daysBetween(last, today);
  if (quietDays < QUIET_DAYS) return null;
  if (settingsStorage.getString(DISMISSED_KEY) === last) return null;
  const hasAccounts = (await getActiveAccounts(userId)).some((a) => ["savings", "bank", "wallet", "credit_card"].includes(a.account_type as string));
  return hasAccounts ? { quietDays } : null;
}

/** Hide the nudge for this quiet spell; it comes back after the next movement goes quiet again. */
export async function dismissBalanceNudge(userId: string): Promise<void> {
  const last = await getLastMovementDate(userId);
  if (!last) return;
  settingsStorage.set(DISMISSED_KEY, last);
  // Safe to spend asks the same question.
  bumpDataVersion();
}
