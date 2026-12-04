import { getDatabase } from "@/database";
import { getBalanceNudge } from "@/services/balance-update";
import { getCurrentMonth } from "@/services/budget";
import { getExpenseTotal } from "@/services/expense";
import { createRule, merchantsMatch, type RecurringFrequency } from "@/services/recurring-rules";
import { getSalaryMonths } from "@/services/salary-periods";
import { bumpDataVersion, getFYStartMonth } from "@/services/settings";
import { computeBaselineBalances } from "@/services/simulator";
import { listEmiPrefill, listSalaryPrefill } from "@/services/simulator-prefill";
import { normalizeMerchant } from "@/services/smart-categorizer";
import { settingsStorage } from "@/services/storage";
import { cachedByVersion } from "@/services/version-cache";
import { getDaysRemaining, getMonthDateRange } from "@/utils/budget-helpers";
import { addDays, addMonthsClamped, daysBetween, todayIso } from "@/utils/date";
import { getCurrentFY } from "@/utils/fiscal-year";
import { addCycle, cycleDay } from "@/utils/recurrence";

/**
 * Safe to spend: what's in the bank and wallets, less what's owed on cards, the bills still to come
 * up to pay day and the money kept aside, shared over the days until then.
 *
 *   Owed on cards  everything spent, billed or not. So a card bill is never a "bill" here as well,
 *                  and neither is a reminder to pay one.
 *   Bills          loan EMIs, payments the bank said are coming, and reminders (every cycle).
 *                  The same payment known from two of them counts once.
 *   Keep aside     the accounts' minimum balances, until the user picks an amount.
 *
 * Salary and money others owe count only once they arrive. With no salary to expect, it runs to the
 * end of the month.
 */

/** A reminder or payment this many days past its date still counts, if nothing looks like it was paid. */
const OVERDUE_DAYS = 7;
/** A late salary is waited for this long; after that it's taken as not coming. */
const LATE_DAYS = 10;
/** While salary is late there's no date to count to: bills this many days ahead come off. */
const LATE_BILL_DAYS = 7;
/** Nothing has moved for this long: the balances are checked before a figure is shown. */
const STALE_DAYS = 7;
/** This close to the end, an amount "a day" says less than the amount. */
export const TOTAL_ONLY_DAYS = 3;
const HISTORY_DAYS = 200;

const KEEP_KEY = "safe_to_spend_keep";
const SKIPPED_KEY = "safe_to_spend_skipped";
const DISMISSED_KEY = "safe_to_spend_dismissed";
const SEEN_KEY = "safe_to_spend_seen";

export interface SafeBill {
  /** Which payment this is, cycle included: unticking one month leaves the next ticked. */
  key: string;
  name: string;
  date: string;
  amount: number;
  overdue: boolean;
  /** Unticked bills stay in the list and don't count. */
  on: boolean;
}

export interface SafeSuggestion {
  merchant: string;
  name: string;
  amount: number;
  /** When it's expected, going by the last payment. */
  date: string;
  times: number;
  lastExpenseId: string;
}

export interface SafeToSpend {
  /** What it counts to: the next salary, the end of the month, or a salary that's late. */
  kind: "salary" | "month" | "late";
  /** Pay day, the last day of the month, or the day the late salary was due. */
  date: string;
  /** Days to last, today included. Null while salary is late. */
  days: number | null;
  inBank: number;
  owedOnCards: number;
  bills: SafeBill[];
  keep: number;
  /** What the accounts' minimum balances come to; what's kept until the user picks. */
  minimumKeep: number;
  suggestion: SafeSuggestion | null;
  /** What keeps this month inside its budget. Null without one. */
  budgetPerDay: number | null;
  /** The middle of the last month's spending days, to tell when a day's money is tight. */
  usualDay: number;
  waitingForReview: number;
  stale: boolean;
  seen: boolean;
}

// ── The sum (pure) ──

export interface SafeTotals {
  bills: number;
  /** Below zero: the bills come to more than there is. */
  left: number;
  perDay: number | null;
}

export function safeTotals(d: Pick<SafeToSpend, "inBank" | "owedOnCards" | "bills" | "keep" | "days">): SafeTotals {
  const bills = d.bills.reduce((s, b) => s + (b.on ? b.amount : 0), 0);
  const left = Math.round((d.inBank - d.owedOnCards - bills - d.keep) * 100) / 100;
  return { bills, left, perDay: d.days == null ? null : Math.floor(Math.max(0, left) / Math.max(1, d.days)) };
}

export type SafeTone = "success" | "warning" | "danger" | "primary";
export type SafeLine =
  | { kind: "ask"; label: string; ask: "bills" | "balances"; value: string; tone: SafeTone }
  | { kind: "amount"; label: string; amount: number; aDay: boolean; tone: SafeTone };

/** The one line on Home. `day` formats a date ("30 Nov"). */
export function safeLine(d: SafeToSpend, day: (iso: string) => string): SafeLine {
  if (!d.seen) {
    const n = d.bills.length;
    return { kind: "ask", label: "Safe to spend", ask: "bills", value: n === 0 ? "Check your bills" : `Check your ${n} ${n === 1 ? "bill" : "bills"}`, tone: "primary" };
  }
  if (d.stale) return { kind: "ask", label: "Safe to spend", ask: "balances", value: "Check balances", tone: "primary" };
  const { left, perDay } = safeTotals(d);
  if (left < 0) {
    const label = d.kind === "salary" ? `Short before salary, ${day(d.date)}` : d.kind === "late" ? "Salary is late, and you're short" : "Short this month";
    return { kind: "amount", label, amount: -left, aDay: false, tone: "danger" };
  }
  if (perDay == null) return { kind: "amount", label: "Salary is late, to last until then", amount: left, aDay: false, tone: "warning" };
  const label = d.kind === "salary" ? `Safe to spend until ${day(d.date)}` : "Safe to spend this month";
  const tone: SafeTone = perDay < d.usualDay / 2 ? "warning" : "success";
  return d.days != null && d.days <= TOTAL_ONLY_DAYS
    ? { kind: "amount", label, amount: left, aDay: false, tone }
    : { kind: "amount", label, amount: perDay, aDay: true, tone };
}

// ── What the user chose ──

function readList(key: string): string[] {
  try {
    const list = JSON.parse(settingsStorage.getString(key) ?? "[]");
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/** Tick or untick one bill, for this cycle only. */
export function setSafeBillOn(key: string, on: boolean): void {
  // A key ends in its date: ones long past are dropped here, so the list can't grow for ever.
  const oldest = addDays(todayIso(), -2 * OVERDUE_DAYS);
  const rest = readList(SKIPPED_KEY).filter((k) => k !== key && k.slice(-10) >= oldest);
  settingsStorage.set(SKIPPED_KEY, JSON.stringify(on ? rest : [...rest, key]));
  bumpDataVersion();
}

/** How much to keep aside. Null follows the accounts' minimum balances. */
export function setSafeKeep(amount: number | null): void {
  if (amount == null) settingsStorage.delete(KEEP_KEY);
  else settingsStorage.set(KEEP_KEY, amount);
  bumpDataVersion();
}

/** The bills have been looked at once: Home shows the figure from now on. */
export function markSafeToSpendSeen(): void {
  if (settingsStorage.getBoolean(SEEN_KEY) === true) return;
  settingsStorage.set(SEEN_KEY, true);
  bumpDataVersion();
}

export function dismissSafeSuggestion(merchant: string): void {
  settingsStorage.set(DISMISSED_KEY, JSON.stringify([...new Set([...readList(DISMISSED_KEY), merchant])]));
  bumpDataVersion();
}

/** "Is this one coming too?" → yes: a monthly reminder, so it counts every month. */
export async function addSafeSuggestion(userId: string, s: SafeSuggestion): Promise<void> {
  await createRule(userId, { source_expense_id: s.lastExpenseId, frequency: "monthly", start_date: s.date });
}

// ── Finding the bills ──

interface Payment {
  id: string;
  date: string;
  amount: number;
  merchant: string | null;
  /** An EMI of a loan Arth has the schedule of: listed from there. */
  loan: number;
  /** Money moved to another of the user's accounts (an SIP into demat): pays a bill, but isn't spending. */
  moved: number;
  /** The announced payment this one was matched to. */
  matched: string | null;
  /** The reminder it's linked to, and the date it was ticked off for. */
  fulfills: string | null;
  cycle: string | null;
  /** The reminder that was set from this payment. */
  reminds: string | null;
}

interface FoundBill {
  key: string;
  name: string;
  date: string;
  amount: number;
  merchant: string | null;
  /** The payment that paid it. */
  paidBy?: string;
}

/** The same payment heard of twice: about the same amount, within 3 days. */
const isTwin = (a: { date: string; amount: number }, b: { date: string; amount: number }) =>
  Math.abs(a.amount - b.amount) <= Math.max(1, a.amount * 0.01) && Math.abs(daysBetween(a.date, b.date)) <= 3;

/** `items` without the ones already in `known`. One known payment hides one item, so two equal SIPs both stay. */
function withoutTwins(items: FoundBill[], known: FoundBill[], sameName = false): FoundBill[] {
  const free = [...known];
  return items.filter((i) => {
    const at = free.findIndex((k) => isTwin(i, k) && (!sameName || merchantsMatch(i.merchant, k.merchant)));
    if (at < 0) return true;
    free.splice(at, 1);
    return false;
  });
}

/** Payments that went out lately, oldest first, for telling what's paid and what comes every month. */
async function recentPayments(userId: string, from: string, today: string): Promise<Payment[]> {
  return getDatabase().getAllAsync<Payment>(
    `SELECT id, date, COALESCE(split_original_amount, amount) AS amount, merchant_name AS merchant,
            EXISTS (SELECT 1 FROM expense_loan_links l WHERE l.expense_id = expenses.id) AS loan,
            COALESCE(reclassified_as_transfer, 0) AS moved, matched_forecast_id AS matched,
            fulfills_rule_id AS fulfills,
            (SELECT f.cycle_due_date FROM reminder_fulfillments f WHERE f.expense_id = expenses.id LIMIT 1) AS cycle,
            (SELECT r.id FROM recurring_expense_rules r WHERE r.source_expense_id = expenses.id AND r.is_active = 1 LIMIT 1) AS reminds
       FROM expenses
      WHERE user_id = ? AND date >= ? AND date <= ? AND nature = 'realized' AND status = 'approved' AND deleted_at IS NULL
      ORDER BY date ASC, created_at ASC;`,
    userId,
    from,
    today,
  );
}

/**
 * Reminders' bills still to pay. One payment pays one: several bills can go to one name (a phone and an
 * electricity bill, both through the same app). `taken` are the payments that belong to a reminder.
 */
async function reminderBills(userId: string, today: string, end: string, payments: Payment[]): Promise<{ open: FoundBill[]; taken: Set<string> }> {
  const rules = await getDatabase().getAllAsync<{
    id: string;
    due: string;
    amount: number | null;
    merchant: string | null;
    description: string | null;
    frequency: RecurringFrequency;
    repeat_ordinal: number | null;
    repeat_weekday: number | null;
    start_date: string;
    end_date: string | null;
    source_date: string;
  }>(
    // A reminder to move money between your own accounts (a card bill above all) isn't a bill: what's
    // owed on cards is already off.
    `SELECT r.id, r.next_due_date AS due, COALESCE(r.amount, e.amount) AS amount, e.merchant_name AS merchant, e.description,
            r.frequency, r.repeat_ordinal, r.repeat_weekday, r.start_date, r.end_date, e.date AS source_date
       FROM recurring_expense_rules r
       JOIN expenses e ON e.id = r.source_expense_id
      WHERE r.user_id = ? AND r.is_active = 1 AND r.next_due_date IS NOT NULL AND r.next_due_date <= ?
        AND e.deleted_at IS NULL AND e.nature != 'credit'
        AND NOT EXISTS (
          SELECT 1 FROM account_transfers t JOIN financial_accounts a ON a.id = t.to_account_id
           WHERE t.linked_expense_id = e.id AND t.deleted_at IS NULL AND a.account_type IN ('savings', 'wallet', 'credit_card'));`,
    userId,
    end,
  );
  const out: (FoundBill & { rule: string; early: number })[] = [];
  for (const r of rules) {
    const amount = r.amount ?? 0;
    if (!(Number.isFinite(amount) && amount > 0)) continue;
    if (r.frequency === "nth_weekday" && (r.repeat_ordinal == null || r.repeat_weekday == null)) continue;
    const day = cycleDay(r.start_date, r.source_date);
    const early = r.frequency === "weekly" ? 2 : 5;
    for (let date = r.due, i = 0; date <= end && i < 1000; i++) {
      if (r.end_date && date > r.end_date) break;
      if (date >= addDays(today, -OVERDUE_DAYS)) {
        // Named as on the Reminders screen.
        out.push({ key: `reminder:${r.id}:${date}`, name: r.description || r.merchant || "Reminder", date, amount, merchant: r.merchant, rule: r.id, early });
      }
      const next = addCycle(date, r.frequency, r.repeat_ordinal, r.repeat_weekday, day);
      if (next <= date) break;
      date = next;
    }
  }

  // Paid a few days early, or never ticked off: a payment to the same name for about as much.
  // Linking ticks off the reminder's oldest open date: on one that was behind, the payment is really for a later one.
  const ownLater = (p: Payment, b: (typeof out)[number]) =>
    p.fulfills === b.rule && p.cycle != null && Math.abs(daysBetween(p.date, b.date)) < Math.abs(daysBetween(p.date, p.cycle));
  const pays = (p: Payment, b: (typeof out)[number]) =>
    (p.fulfills == null || ownLater(p, b)) &&
    (p.reminds == null || p.reminds === b.rule) &&
    ((p.date >= addDays(b.date, -b.early) && Math.abs(p.amount - b.amount) <= b.amount * 0.3 && merchantsMatch(p.merchant, b.merchant)) ||
      (p.loan > 0 && isTwin(p, b)));
  // The closest amount goes first, then the closest day.
  const pairs = out
    .flatMap((b) => payments.filter((p) => pays(p, b)).map((p) => ({ b, p, off: Math.abs(p.amount - b.amount), days: Math.abs(daysBetween(p.date, b.date)) })))
    .sort((x, y) => x.off - y.off || x.days - y.days);
  const taken = new Set(payments.filter((p) => p.fulfills != null || p.reminds != null).map((p) => p.id));
  const used = new Set<string>();
  const paid = new Set<string>();
  for (const { b, p } of pairs) {
    if (paid.has(b.key) || used.has(p.id)) continue;
    paid.add(b.key);
    used.add(p.id);
    taken.add(p.id);
  }
  return { open: out.filter((b) => !paid.has(b.key)), taken };
}

/**
 * Payments the bank said are coming, apart from those already paid: the debit is often approved without
 * closing what announced it. Paid ones and open card bills only serve to spot reminders for them.
 */
async function announced(userId: string, today: string, end: string, payments: Payment[]) {
  const rows = await getDatabase().getAllAsync<{ id: string; type: string | null; amount: number; due: string; merchant: string | null; description: string | null }>(
    `SELECT id, forecast_type AS type, amount, due_date AS due, merchant_name AS merchant, description FROM expenses
      WHERE user_id = ? AND nature = 'forecast' AND status != 'rejected' AND deleted_at IS NULL
        AND due_date >= ? AND due_date <= ? AND amount > 0;`,
    userId,
    addDays(today, -OVERDUE_DAYS),
    end,
  );
  const of = (card: boolean) =>
    rows
      .filter((r) => (r.type === "repayment") === card)
      .map((r): FoundBill => ({ key: `due:${r.id}:${r.due}`, name: r.merchant || r.description || "Payment due", date: r.due, amount: r.amount, merchant: r.merchant }));
  // A payment that already closed its announcement ("Mark paid") is used up, one for each.
  const listed = new Set(rows.map((r) => r.id));
  const closed = new Set<string>();
  const free = payments.filter((p) => {
    if (!p.matched || listed.has(p.matched) || closed.has(p.matched)) return true;
    closed.add(p.matched);
    return false;
  });
  const paid: FoundBill[] = [];
  // One payment closes one: two equal SIPs need two.
  const close = (bills: FoundBill[], pays: (p: Payment, b: FoundBill) => boolean) =>
    bills.filter((b) => {
      const at = free.findIndex((p) => pays(p, b));
      if (at < 0) return true;
      paid.push({ ...b, paidBy: free[at].id });
      free.splice(at, 1);
      return false;
    });
  // The match made when the message came in is a guess from amount and date: the name must not say otherwise.
  const linked = close(of(false), (p, b) => b.key.startsWith(`due:${p.matched}:`) && (!p.merchant || p.loan > 0 || merchantsMatch(p.merchant, b.merchant)));
  const open = close(
    linked,
    (p, b) =>
      p.date >= addDays(b.date, -5) &&
      Math.abs(p.amount - b.amount) <= Math.max(1, b.amount * 0.01) &&
      (p.loan > 0 || merchantsMatch(p.merchant, b.merchant)),
  );
  return { open, paid, cardBills: of(true) };
}

/**
 * A payment that looks monthly and has no reminder: once a month to the same name in at least three
 * of the last four months, around the same day and amount, and expected again before `end`. Only the
 * biggest is asked about; the next one comes up once it's answered.
 */
export function findMonthlyPayment(payments: Payment[], today: string, end: string, isKnown: (c: SafeSuggestion) => boolean): SafeSuggestion | null {
  const byName = new Map<string, Payment[]>();
  for (const p of payments) {
    const key = p.merchant && !p.loan && !p.moved ? normalizeMerchant(p.merchant) : "";
    if (key.length >= 3) byName.set(key, [...(byName.get(key) ?? []), p]);
  }
  const months = [1, 2, 3, 4].map((n) => addMonthsClamped(`${today.slice(0, 7)}-01`, -n).slice(0, 7));
  let best: SafeSuggestion | null = null;
  for (const [merchant, list] of byName) {
    const recent = list.filter((p) => p.date.slice(0, 7) >= months[3]);
    const paidIn = new Set(recent.map((p) => p.date.slice(0, 7)));
    // More than one in a month is a shop, not a bill.
    if (paidIn.size !== recent.length || months.filter((m) => paidIn.has(m)).length < 3) continue;
    const last = recent[recent.length - 1];
    const date = addMonthsClamped(last.date, 1);
    if (date < today || date > end) continue;
    const amounts = recent.map((p) => p.amount).sort((a, b) => a - b);
    const amount = amounts[Math.floor(amounts.length / 2)];
    if (amounts.some((a) => Math.abs(a - amount) > amount * 0.3)) continue;
    const gaps = recent.slice(1).map((p, i) => daysBetween(recent[i].date, p.date));
    if (gaps.some((g) => g % 30 > 6 && g % 30 < 24)) continue;
    const found = { merchant, name: last.merchant ?? merchant, amount, date, times: recent.length, lastExpenseId: last.id };
    if (!isKnown(found) && (!best || amount > best.amount)) best = found;
  }
  return best;
}

// ── Until when ──

async function until(userId: string, today: string): Promise<Pick<SafeToSpend, "kind" | "date" | "days"> & { lastBillDay: string }> {
  const fy = getCurrentFY(getFYStartMonth(), new Date(`${today}T12:00:00`));
  const now = new Date(`${today}T12:00:00`);
  const months = [...(await getSalaryMonths(userId, String(fy - 1), now)), ...(await getSalaryMonths(userId, String(fy), now))];
  // Late only means something for someone whose salary Arth has been seeing.
  const late = months.findIndex((m) => m.credited <= 0 && m.expected > 0 && m.dueDate < today && daysBetween(m.dueDate, today) <= LATE_DAYS);
  if (late >= 0 && months.slice(Math.max(0, late - 2), late).some((m) => m.credited > 0)) {
    return { kind: "late", date: months[late].dueDate, days: null, lastBillDay: addDays(today, LATE_BILL_DAYS) };
  }
  const horizon = addDays(today, 45);
  const next = [
    ...(await listSalaryPrefill(userId, today, horizon)).map((i) => i.date),
    // Last year's final salary, when it's paid in the new year's first month.
    ...months.filter((m) => m.credited <= 0 && m.expected > 0 && m.dueDate >= today && m.dueDate <= horizon).map((m) => m.dueDate),
  ].sort()[0];
  // Pay day's own bills count: they can go out before the salary comes in.
  if (next) return { kind: "salary", date: next, days: Math.max(1, daysBetween(today, next)), lastBillDay: next };
  const month = today.slice(0, 7);
  const { endDate } = getMonthDateRange(month);
  return { kind: "month", date: endDate, days: daysBetween(today, endDate) + 1, lastBillDay: endDate };
}

// ── All of it ──

async function budgetPerDay(userId: string): Promise<number | null> {
  const month = getCurrentMonth();
  const { startDate, endDate } = getMonthDateRange(month);
  // The same total as Home's budget: this month's budgets of categories still in use.
  const row = await getDatabase().getFirstAsync<{ total: number | null }>(
    `SELECT SUM(b.amount) AS total FROM budgets b JOIN categories c ON c.id = b.category_id AND c.is_active = 1
      WHERE b.user_id = ? AND b.month = ?;`,
    userId,
    month,
  );
  const total = row?.total ?? 0;
  if (total <= 0) return null;
  const spent = await getExpenseTotal(userId, startDate, endDate);
  return Math.max(0, Math.floor((total - spent) / Math.max(1, getDaysRemaining(month))));
}

function usualDay(payments: Payment[], today: string): number {
  const perDay = new Map<string, number>();
  for (const p of payments) {
    if (!p.moved && p.date >= addDays(today, -30) && p.date < today) perDay.set(p.date, (perDay.get(p.date) ?? 0) + p.amount);
  }
  const days = [...perDay.values()].sort((a, b) => a - b);
  // A handful of days says nothing about what's usual.
  return days.length >= 10 ? days[Math.floor(days.length / 2)] : 0;
}

async function load(userId: string): Promise<SafeToSpend | null> {
  const today = todayIso();
  const accounts = await computeBaselineBalances(userId);
  const cash = accounts.filter((a) => a.type !== "credit_card");
  // No bank or wallet with a known balance: there's nothing to share out.
  if (cash.length === 0) return null;

  const { lastBillDay, ...period } = await until(userId, today);
  const payments = await recentPayments(userId, addDays(today, -HISTORY_DAYS), today);
  const [emis, dues, turnedDown, reminded, waiting, nudge, perDay] = await Promise.all([
    listEmiPrefill(userId, today, lastBillDay),
    announced(userId, today, lastBillDay, payments),
    getDatabase().getAllAsync<{ merchant: string }>(
      `SELECT merchant_normalized AS merchant FROM recurring_transactions WHERE user_id = ? AND (is_active = 0 OR cancel_requested_at IS NOT NULL);`,
      userId,
    ),
    // Every reminder, whenever it's next due: what already has one isn't asked about.
    getDatabase().getAllAsync<{ merchant: string | null }>(
      `SELECT e.merchant_name AS merchant FROM recurring_expense_rules r JOIN expenses e ON e.id = r.source_expense_id
        WHERE r.user_id = ? AND r.is_active = 1;`,
      userId,
    ),
    getDatabase().getFirstAsync<{ n: number }>(
      `SELECT COUNT(*) AS n FROM expenses
        WHERE user_id = ? AND status = 'pending_review' AND nature = 'realized' AND deleted_at IS NULL
          AND COALESCE(reclassified_as_transfer, 0) = 0;`,
      userId,
    ),
    getBalanceNudge(userId, today),
    budgetPerDay(userId),
  ]);
  const reminders = await reminderBills(userId, today, lastBillDay, payments);

  const emiBills = emis.map((e): FoundBill => ({ key: `${e.key}:${e.date}`, name: e.description, date: e.date, amount: e.amount, merchant: null }));
  const dueBills = withoutTwins(dues.open, emiBills);
  // A reminder for an announced payment that's paid, when the payment itself had no name to tell by. One
  // already paid says nothing about another reminder for as much.
  const unpaidReminders = withoutTwins(reminders.open, dues.paid.filter((b) => !reminders.taken.has(b.paidBy!)), true);
  const found = [...emiBills, ...dueBills, ...withoutTwins(unpaidReminders, [...emiBills, ...dueBills, ...dues.cardBills])];
  const skipped = new Set(readList(SKIPPED_KEY));
  const bills = found
    .sort((a, b) => a.date.localeCompare(b.date) || b.amount - a.amount)
    .map((b): SafeBill => ({ key: b.key, name: b.name, date: b.date, amount: b.amount, overdue: b.date < today, on: !skipped.has(b.key) }));

  const no = new Set([...readList(DISMISSED_KEY), ...turnedDown.map((t) => t.merchant)]);
  const suggestion = findMonthlyPayment(
    payments,
    today,
    lastBillDay,
    (c) => no.has(c.merchant) || found.some((b) => isTwin(b, c)) || [...found, ...reminded].some((b) => merchantsMatch(b.merchant, c.name)),
  );

  // Cards of one bank share what's owed, as on the Credit cards screen: one payment for both may sit on
  // either. A bank paid ahead isn't money to spend.
  const owedPerBank = new Map<string, number>();
  for (const a of accounts) {
    if (a.type !== "credit_card") continue;
    const bank = a.bankName ?? a.id;
    owedPerBank.set(bank, (owedPerBank.get(bank) ?? 0) + a.balance);
  }

  // An account already under its minimum can't keep back more than it has.
  const minimumKeep = cash.reduce((s, a) => s + Math.min(a.minBalance ?? 0, Math.max(0, a.balance)), 0);
  return {
    ...period,
    inBank: cash.reduce((s, a) => s + a.balance, 0),
    owedOnCards: [...owedPerBank.values()].reduce((s, owed) => s + Math.max(0, owed), 0),
    bills,
    keep: settingsStorage.getNumber(KEEP_KEY) ?? minimumKeep,
    minimumKeep,
    suggestion,
    budgetPerDay: perDay,
    usualDay: usualDay(payments, today),
    waitingForReview: waiting?.n ?? 0,
    stale: (nudge?.quietDays ?? 0) >= STALE_DAYS,
    seen: settingsStorage.getBoolean(SEEN_KEY) === true,
  };
}

/** Null when no bank or wallet balance is known. Remembered until anything is saved or the day changes. */
export const getSafeToSpend = cachedByVersion("getSafeToSpend", load);
