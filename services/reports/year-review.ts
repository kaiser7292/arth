/**
 * Year in Review — one financial year, summed up for a swipeable story
 * (app/insights/year-review.tsx) and a shareable summary.
 *
 * Built only from existing data: spending uses the Budget tab's rule
 * (getSpendingRows), savings rate comes from the yearly plan when there is
 * one (getSavingsSnapshot), net worth / debt / Hisaab at year end come from
 * services/net-worth-history.ts. docs/NET_WORTH_AND_YEAR_REVIEW_PROPOSAL.md, Part B.
 */

import { getDatabase } from "@/database";
import { getSpendingRows, SPENDING_WHERE } from "@/services/analytics/spending-rows";
import { effectiveAmountSql } from "@/services/expense-effective-amount";
import { MONEY_IN_FROM } from "@/services/money-in-sql";
import { getSavingsSnapshot } from "@/services/savings-tracker";
import { getMilestoneEffectiveDueDate, type LifeMilestone } from "@/services/life-milestone";
import { getNetWorthHistory, prevMonth, type NetWorthPoint } from "@/services/net-worth-history";
import { bumpDataVersion, getDataVersion, getFYStartMonth } from "@/services/settings";
import { settingsStorage } from "@/services/storage";
import { formatLocalDate, getCurrentFY, getFYLabel, getFYRange } from "@/utils/fiscal-year";

export interface YearReviewCategory {
  id: string | null;
  name: string;
  color: string;
  amount: number;
  /** Share of total spending, 0–100. */
  pct: number;
}

export interface YearReviewMerchant {
  name: string;
  amount: number;
  count: number;
}

export interface YearReviewChange {
  name: string;
  prev: number;
  curr: number;
  /** null when last year was 0. */
  changePct: number | null;
}

/** How a year's spending was paid. Amounts; "other" is cash, wallets, bank transfers and unknown. */
export interface YearReviewPaySplit {
  upi: number;
  card: number;
  other: number;
}

/** A yearly goal (investment bucket) or a life milestone, and how the year left it. */
export interface YearReviewGoal {
  name: string;
  kind: "goal" | "milestone";
  target: number;
  done: number;
  /** met: reached (or completed) · missed: its year or due date passed short · going: still running. */
  status: "met" | "missed" | "going";
  /** A milestone's completion or due date. */
  date: string | null;
}

export interface YearReview {
  /** The FY's starting year, or the calendar year when `calendar`. */
  fyYear: number;
  /** Jan–Dec instead of the financial year. */
  calendar: boolean;
  fyLabel: string;
  startDate: string;
  /** FY end, or today for the FY in progress. */
  endDate: string;
  isComplete: boolean;
  totals: {
    spent: number;
    moneyIn: number;
    txCount: number;
    /** How many of txCount Arth picked up from SMS on its own. */
    smsCount: number;
  };
  savings: {
    ratePct: number;
    targetPct: number | null;
    saved: number;
    /** What came in: the plan's income received, or money in for "flows". */
    income: number;
    prevRatePct: number | null;
    /** "plan" = from the yearly plan's income; "flows" = money in − spent. */
    source: "plan" | "flows";
  } | null;
  netWorth: { start: number; end: number; change: number; points: { month: string; netWorth: number }[] } | null;
  categories: YearReviewCategory[];
  merchants: { bySpend: YearReviewMerchant[]; byVisits: YearReviewMerchant[] };
  months: { month: string; total: number }[];
  biggestMonth: { month: string; total: number } | null;
  quietestMonth: { month: string; total: number } | null;
  debt: { start: number; end: number; reduced: number } | null;
  invested: { amount: number; fdsOpened: number } | null;
  hisaab: { peopleSettled: number; settledAmount: number; netAtEnd: number } | null;
  vsLastYear: { spentPrev: number; spentChangePct: number | null; changes: YearReviewChange[] } | null;
  /** Spending per day that had any, oldest first: the cover's 365 lines. */
  daily: { date: string; amount: number }[];
  /** Spending by hour of day (0–23), from transactions that carry a time; null when too few do. */
  hours: number[] | null;
  /** Spending by weekday, Sunday first. */
  weekdays: number[];
  /** Share of spending on Saturdays and Sundays, 0–100. */
  weekendPct: number;
  /** `item` is what was bought, when the description says so in the user's own words; `name` is the merchant. */
  biggestPurchase: { amount: number; name: string; item: string | null; date: string } | null;
  /** Days in the year so far with no spending at all, and the longest run of them. */
  noSpend: { days: number; longest: number };
  paySplit: YearReviewPaySplit | null;
  /** Yearly goals and life milestones that were due, reached or running in the period; empty when none. */
  goals: YearReviewGoal[];
  /** What Arth did on its own: transactions read from SMS, statements reconciled, the time that saved. */
  work: { smsCount: number; statements: number; minutesSaved: number };
}

const OTHER_COLOR = "#94A3B8";
const round2 = (n: number) => Math.round(n * 100) / 100;

function fyDates(fyYear: number, today: string, calendar = false) {
  const startMonth = getFYStartMonth();
  const range = getFYRange(fyYear, startMonth);
  const startDate = calendar ? `${fyYear}-01-01` : formatLocalDate(range.start);
  const fyEnd = calendar ? `${fyYear}-12-31` : formatLocalDate(range.end);
  const isComplete = fyEnd < today;
  return { startMonth, startDate, endDate: isComplete ? fyEnd : today, isComplete, fyEnd };
}

/** FYs that have any spending, newest first, always including the current one. */
export async function getReviewableFYs(userId: string): Promise<number[]> {
  const db = getDatabase();
  const startMonth = getFYStartMonth();
  const current = getCurrentFY(startMonth);
  const row = await db.getFirstAsync<{ first: string | null }>(
    `SELECT MIN(date) AS first FROM expenses WHERE user_id = ? AND deleted_at IS NULL AND status = 'approved';`,
    userId,
  );
  const firstFY = row?.first ? getCurrentFY(startMonth, new Date(row.first + "T00:00:00")) : current;
  const out: number[] = [];
  for (let fy = current; fy >= firstFY && out.length < 25; fy--) out.push(fy);
  return out;
}

/** Calendar years that have any spending, newest first, always including this one. */
export async function getReviewableYears(userId: string, today: Date = new Date()): Promise<number[]> {
  const row = await getDatabase().getFirstAsync<{ first: string | null }>(
    `SELECT MIN(date) AS first FROM expenses WHERE user_id = ? AND deleted_at IS NULL AND status = 'approved';`,
    userId,
  );
  const current = today.getFullYear();
  const first = row?.first ? Number(row.first.slice(0, 4)) : current;
  const out: number[] = [];
  for (let y = current; y >= first && out.length < 25; y--) out.push(y);
  return out;
}

/**
 * Which review the story opens on when nothing asks for one: the calendar year in December and
 * early January (year-end, when people look back), otherwise the last full financial year.
 */
export function defaultReviewPeriod(today: Date = new Date()): { year: number; calendar: boolean } {
  const m = today.getMonth();
  if (m === 11) return { year: today.getFullYear(), calendar: true };
  if (m === 0 && today.getDate() <= 20) return { year: today.getFullYear() - 1, calendar: true };
  return { year: getCurrentFY(getFYStartMonth(), today) - 1, calendar: false };
}

/** Which FY the April "your year is ready" card is about, or null outside its window (first 30 days of an FY). */
export function getReadyReviewFY(today: Date = new Date()): number | null {
  const startMonth = getFYStartMonth();
  const current = getCurrentFY(startMonth, today);
  const start = getFYRange(current, startMonth).start;
  const days = Math.floor((today.getTime() - start.getTime()) / 86_400_000);
  return days >= 0 && days < 30 ? current - 1 : null;
}

export async function categoryNames(userId: string): Promise<Map<string, { name: string; color: string | null }>> {
  const db = getDatabase();
  const rows = await db.getAllAsync<{ id: string; name: string; color: string | null }>(
    `SELECT id, name, color FROM categories WHERE user_id = ?;`,
    userId,
  );
  return new Map(rows.map((r) => [r.id, { name: r.name, color: r.color }]));
}

/** A credit that settles money someone owed you (Hisaab): a repayment, not income. */
export const IS_SETTLEMENT = `EXISTS (SELECT 1 FROM hisaab_entries h WHERE h.linked_expense_id = e.id AND h.type = 'settlement')`;

/** Income: credits that are real money in (see MONEY_IN_FROM), leaving out someone repaying you. */
export async function moneyIn(userId: string, startDate: string, endDate: string): Promise<number> {
  const row = await getDatabase().getFirstAsync<{ total: number | null }>(
    `SELECT COALESCE(SUM(e.amount), 0) AS total ${MONEY_IN_FROM}
       AND NOT ${IS_SETTLEMENT};`,
    userId, startDate, endDate,
  );
  return row?.total ?? 0;
}

/** Someone repaying you: credits linked to a Hisaab settlement, which moneyIn leaves out. */
export async function repaymentsIn(userId: string, startDate: string, endDate: string): Promise<number> {
  const row = await getDatabase().getFirstAsync<{ total: number | null }>(
    `SELECT COALESCE(SUM(e.amount), 0) AS total ${MONEY_IN_FROM}
       AND ${IS_SETTLEMENT};`,
    userId, startDate, endDate,
  );
  return row?.total ?? 0;
}

/** Money moved from a bank/wallet into a demat or investment account (FDs included). `t` is the transfer. */
export const TRANSFERS_TO_INVESTMENTS_FROM = `FROM account_transfers t
       JOIN financial_accounts dst ON dst.id = t.to_account_id
       JOIN financial_accounts src ON src.id = t.from_account_id
       WHERE dst.user_id = ? AND t.deleted_at IS NULL AND t.date >= ? AND t.date <= ?
         AND dst.account_type IN ('demat', 'investment', 'pension')
         AND src.account_type NOT IN ('demat', 'investment', 'pension')`;

/** Debits linked to goals; takes user id, start date, end date. Sum COALESCE(l.contribution_amount, e.amount). */
export const INVESTMENT_LINKS_FROM = `FROM expense_investment_links l
       JOIN expenses e ON e.id = l.expense_id
       WHERE e.user_id = ? AND e.deleted_at IS NULL AND e.status = 'approved'
         AND e.date >= ? AND e.date <= ?`;

/** Money moved out of an investment account into a bank or wallet; takes user id, start date, end date. */
export const TRANSFERS_FROM_INVESTMENTS_FROM = `FROM account_transfers t
       JOIN financial_accounts src ON src.id = t.from_account_id
       JOIN financial_accounts dst ON dst.id = t.to_account_id
       WHERE src.user_id = ? AND t.deleted_at IS NULL AND t.date >= ? AND t.date <= ?
         AND src.account_type IN ('demat', 'investment', 'pension')
         AND dst.account_type NOT IN ('demat', 'investment', 'pension')`;

/** A redemption flagged from its SMS that the user hasn't sorted yet; takes user id, start date, end date. */
export const UNSORTED_WITHDRAWALS_FROM = `FROM expenses e
       WHERE e.user_id = ? AND e.date >= ? AND e.date <= ?
         AND e.nature = 'credit' AND e.status = 'approved' AND e.deleted_at IS NULL
         AND e.money_event = 'investment_withdrawal'`;

export async function invested(userId: string, startDate: string, endDate: string): Promise<{ amount: number; linked: number; transfers: number; fdsOpened: number }> {
  const db = getDatabase();
  const [links, transfers, fds] = await Promise.all([
    db.getFirstAsync<{ total: number | null }>(
      `SELECT COALESCE(SUM(COALESCE(l.contribution_amount, e.amount)), 0) AS total ${INVESTMENT_LINKS_FROM};`,
      userId, startDate, endDate,
    ),
    db.getFirstAsync<{ total: number | null }>(
      `SELECT COALESCE(SUM(t.amount), 0) AS total ${TRANSFERS_TO_INVESTMENTS_FROM};`,
      userId, startDate, endDate,
    ),
    db.getFirstAsync<{ n: number }>(
      `SELECT COUNT(*) AS n FROM investment_products p
       JOIN financial_accounts fa ON fa.id = p.financial_account_id
       WHERE fa.user_id = ? AND p.valuation = 'contract'
         AND p.start_date >= ? AND p.start_date <= ?;`,
      userId, startDate, endDate,
    ),
  ]);
  return {
    amount: (links?.total ?? 0) + (transfers?.total ?? 0),
    linked: links?.total ?? 0,
    transfers: transfers?.total ?? 0,
    fdsOpened: fds?.n ?? 0,
  };
}

/**
 * Money that came back out of investments into a bank or wallet: withdrawals recorded against the
 * investment (a transfer investment → bank) plus redemption credits not sorted yet. Put against
 * `invested` so redeeming and putting the same money back in doesn't read as investing twice.
 */
export async function investmentReturns(userId: string, startDate: string, endDate: string): Promise<number> {
  const db = getDatabase();
  const [transfers, unsorted] = await Promise.all([
    db.getFirstAsync<{ total: number | null }>(
      `SELECT COALESCE(SUM(t.amount), 0) AS total ${TRANSFERS_FROM_INVESTMENTS_FROM};`,
      userId, startDate, endDate,
    ),
    db.getFirstAsync<{ total: number | null }>(
      `SELECT COALESCE(SUM(e.amount), 0) AS total ${UNSORTED_WITHDRAWALS_FROM};`,
      userId, startDate, endDate,
    ),
  ]);
  return (transfers?.total ?? 0) + (unsorted?.total ?? 0);
}

async function hisaabSettlements(userId: string, startDate: string, endDate: string) {
  const db = getDatabase();
  const row = await db.getFirstAsync<{ people: number; total: number | null }>(
    `SELECT COUNT(DISTINCT e.hisaab_person_id) AS people, COALESCE(SUM(e.amount), 0) AS total
     FROM hisaab_entries e
     JOIN hisaab_persons p ON p.id = e.hisaab_person_id
     WHERE p.owner_user_id = ? AND e.type = 'settlement' AND e.date >= ? AND e.date <= ?;`,
    userId, startDate, endDate,
  );
  return { peopleSettled: row?.people ?? 0, settledAmount: row?.total ?? 0 };
}

export interface SpendSummary {
  total: number;
  count: number;
  smsCount: number;
  byCategory: Map<string, number>;
  /** Expense ids per category, so a category can open its transactions. */
  idsByCategory: Map<string, string[]>;
  byMerchant: Map<string, { name: string; amount: number; count: number }>;
  byMonth: Map<string, number>;
}

export async function summariseSpending(userId: string, startDate: string, endDate: string): Promise<SpendSummary> {
  const rows = await getSpendingRows(userId, startDate, endDate);
  const s: SpendSummary = { total: 0, count: 0, smsCount: 0, byCategory: new Map(), idsByCategory: new Map(), byMerchant: new Map(), byMonth: new Map() };
  for (const r of rows) {
    const amt = r.amount;
    s.total += amt;
    s.count += 1;
    if (r.source === "sms_auto") s.smsCount += 1;
    const cat = r.category_id ?? "";
    s.byCategory.set(cat, (s.byCategory.get(cat) ?? 0) + amt);
    const ids = s.idsByCategory.get(cat);
    if (ids) ids.push(r.id);
    else s.idsByCategory.set(cat, [r.id]);
    const m = r.date.slice(0, 7);
    s.byMonth.set(m, (s.byMonth.get(m) ?? 0) + amt);
    const name = (r.merchant_name ?? r.raw_merchant_name ?? "").trim();
    if (name) {
      const key = name.toLowerCase();
      const cur = s.byMerchant.get(key) ?? { name, amount: 0, count: 0 };
      cur.amount += amt;
      cur.count += 1;
      s.byMerchant.set(key, cur);
    }
  }
  return s;
}

interface StoryRow {
  date: string;
  time: string | null;
  amount: number;
  mode: string | null;
  account_type: string | null;
  upi_hint: number;
  name: string | null;
  description: string | null;
}

/**
 * What a payment's description says was bought, or null when it says nothing of the kind: empty,
 * just the merchant again, the "Merchant via Bank (UPI Payment)" line Arth writes for an SMS, or a
 * bank narration ("UPI/4521/..."). Only the user's own words ("New phone", "Diwali gifts") pass.
 */
export function purchaseNote(description: string | null | undefined, merchant: string | null | undefined): string | null {
  const d = (description ?? "").trim().replace(/\s+/g, " ");
  if (!d || d.length > 60) return null;
  const m = (merchant ?? "").trim().toLowerCase();
  const low = d.toLowerCase();
  if (m && (low === m || low.startsWith(`${m} via `) || low.startsWith(`${m} (`))) return null;
  if (/ via [a-z]/i.test(d) || /\((upi|nach|standing|upcoming|emi|amount due|refund|card|atm|neft|imps)[^)]*\)/i.test(d)) return null;
  if (/^(upi|neft|imps|rtgs|pos|atm|ach|nach|ecom|bil|mmt|ib|to|by)\b[\s/:-]/i.test(d)) return null;
  if (/\d{5,}/.test(d) || (d.match(/\//g) ?? []).length >= 2) return null;
  if (/^(cc bill payment|credit card bill payment|payment|purchase|debit|transfer|expense)$/i.test(d)) return null;
  return d;
}

/** One pass over the year's spending for the story's day, hour, weekday and payment pictures. */
async function storyRows(userId: string, startDate: string, endDate: string): Promise<StoryRow[]> {
  return getDatabase().getAllAsync<StoryRow>(
    `SELECT date, transaction_time AS time, ${effectiveAmountSql("expenses")} AS amount,
        (SELECT pm.type FROM payment_modes pm WHERE pm.id = expenses.payment_mode_id) AS mode,
        (SELECT fa.account_type FROM financial_accounts fa WHERE fa.id = expenses.account_id) AS account_type,
        CASE WHEN raw_source_text LIKE '%UPI%' THEN 1 ELSE 0 END AS upi_hint,
        COALESCE(merchant_name, raw_merchant_name) AS name, description
      FROM expenses
      WHERE user_id = ? AND date >= ? AND date <= ? AND ${SPENDING_WHERE};`,
    userId,
    startDate,
    endDate,
  );
}

/** Minutes Arth saves you: about half a minute per transaction it typed in, a quarter hour per statement it checked. */
export const MINUTES_PER_SMS = 0.5;
export const MINUTES_PER_STATEMENT = 15;

function addDays(date: string, n: number): string {
  const [y, m, d] = date.split("-").map(Number);
  return formatLocalDate(new Date(y, m - 1, d + n));
}

export function summariseStory(rows: StoryRow[], startDate: string, endDate: string) {
  const byDay = new Map<string, number>();
  const hours = new Array<number>(24).fill(0);
  const weekdays = new Array<number>(7).fill(0);
  const pay: YearReviewPaySplit = { upi: 0, card: 0, other: 0 };
  let timed = 0;
  let total = 0;
  let biggest: YearReview["biggestPurchase"] = null;
  for (const r of rows) {
    const amt = r.amount;
    if (!(amt > 0)) continue;
    total += amt;
    byDay.set(r.date, (byDay.get(r.date) ?? 0) + amt);
    const [y, m, d] = r.date.split("-").map(Number);
    weekdays[new Date(y, m - 1, d).getDay()] += amt;
    // "00:00:00" is what an SMS without a time is saved with: not a real midnight purchase.
    if (r.time && r.time !== "00:00:00") {
      const h = Number(r.time.slice(0, 2));
      if (h >= 0 && h < 24) {
        hours[h] += amt;
        timed += 1;
      }
    }
    const mode = r.mode === "upi" || (!r.mode && r.upi_hint) ? "upi" : r.mode === "credit_card" || r.mode === "debit_card" || (!r.mode && r.account_type === "credit_card") ? "card" : "other";
    pay[mode] += amt;
    if (!biggest || amt > biggest.amount) biggest = { amount: round2(amt), name: (r.name ?? "").trim(), item: purchaseNote(r.description, r.name), date: r.date };
  }
  const daily = [...byDay.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([date, amount]) => ({ date, amount: round2(amount) }));

  // No-spend days: every day from the start to the end (today for a year in progress) with nothing spent.
  let days = 0;
  let longest = 0;
  let run = 0;
  if (daily.length > 0) {
    for (let d = startDate; d <= endDate; d = addDays(d, 1)) {
      if (byDay.has(d)) run = 0;
      else {
        days += 1;
        run += 1;
        if (run > longest) longest = run;
      }
    }
  }
  const weekendPct = total > 0 ? round2(((weekdays[0] + weekdays[6]) / total) * 100) : 0;
  const known = pay.upi + pay.card;
  return {
    daily,
    hours: timed >= 20 ? hours.map(round2) : null,
    weekdays: weekdays.map(round2),
    weekendPct,
    biggestPurchase: biggest,
    noSpend: { days, longest },
    paySplit: known > 0 ? { upi: round2(pay.upi), card: round2(pay.card), other: round2(pay.other) } : null,
  };
}

async function statementsReconciled(userId: string, startDate: string, endDate: string): Promise<number> {
  const row = await getDatabase().getFirstAsync<{ n: number }>(
    `SELECT COUNT(*) AS n FROM reconciliation_sessions s
      JOIN financial_accounts fa ON fa.id = s.account_id
      WHERE fa.user_id = ? AND s.status = 'completed' AND s.deleted_at IS NULL
        AND substr(COALESCE(s.completed_at, s.created_at), 1, 10) BETWEEN ? AND ?;`,
    userId, startDate, endDate,
  );
  return row?.n ?? 0;
}

/**
 * Yearly goals of the FY the period ends in, and life milestones reached or due in the period.
 * A goal is met once its contributions reach the target, missed if its FY ended short. A milestone
 * is met when marked done (or fully saved) in the period, missed when its due date passed short.
 */
async function goalsForYear(userId: string, startDate: string, endDate: string, fyYear: number, fyComplete: boolean): Promise<YearReviewGoal[]> {
  const db = getDatabase();
  const fy = String(fyYear);
  const [buckets, milestones] = await Promise.all([
    db.getAllAsync<{ name: string; annual_target: number; current_contributed: number }>(
      `SELECT name, annual_target, current_contributed FROM investment_buckets
        WHERE user_id = ? AND is_active = 1 AND (financial_year = ? OR financial_year LIKE ?) AND annual_target > 0
        ORDER BY sort_order ASC;`,
      userId, fy, `${fy}-%`,
    ),
    db.getAllAsync<LifeMilestone>(`SELECT * FROM life_milestones WHERE user_id = ? ORDER BY sort_order ASC;`, userId),
  ]);
  const out: YearReviewGoal[] = [];
  for (const b of buckets) {
    const done = round2(b.current_contributed ?? 0);
    out.push({
      name: b.name,
      kind: "goal",
      target: round2(b.annual_target),
      done,
      status: done >= b.annual_target ? "met" : fyComplete ? "missed" : "going",
      date: null,
    });
  }
  for (const m of milestones) {
    const due = getMilestoneEffectiveDueDate(m);
    const saved = round2(m.current_saved ?? 0);
    const reached = m.target_amount > 0 && saved >= m.target_amount;
    const doneOn = m.is_completed ? m.completed_date?.slice(0, 10) ?? null : null;
    let status: YearReviewGoal["status"] | null = null;
    let date: string | null = due;
    if (doneOn && doneOn >= startDate && doneOn <= endDate) {
      status = "met";
      date = doneOn;
    } else if (!m.is_completed && due && due >= startDate && due <= endDate) {
      status = reached ? "met" : due < endDate ? "missed" : "going";
    }
    if (status) out.push({ name: m.name, kind: "milestone", target: round2(m.target_amount), done: saved, status, date });
  }
  return out;
}

function pointAt(points: NetWorthPoint[], month: string): NetWorthPoint | undefined {
  // The latest point at or before `month`.
  let found: NetWorthPoint | undefined;
  for (const p of points) {
    if (p.month <= month) found = p;
    else break;
  }
  return found;
}

export async function buildYearReview(
  userId: string,
  fyYear: number,
  today: string = formatLocalDate(new Date()),
  calendar = false,
): Promise<YearReview> {
  const { startMonth, startDate, endDate, isComplete } = fyDates(fyYear, today, calendar);
  const prev = fyDates(fyYear - 1, today, calendar);

  // A calendar year's goals are the financial year it ends in.
  const goalFY = calendar ? getCurrentFY(startMonth, new Date(endDate + "T00:00:00")) : fyYear;
  const goalFYDone = calendar ? fyDates(goalFY, today).isComplete : isComplete;
  const [story, statements, goals] = await Promise.all([
    storyRows(userId, startDate, endDate).then((rows) => summariseStory(rows, startDate, endDate)),
    statementsReconciled(userId, startDate, endDate).catch(() => 0),
    goalsForYear(userId, startDate, endDate, goalFY, goalFYDone).catch(() => [] as YearReviewGoal[]),
  ]);
  const [spend, prevSpend, cats, inTotal, inv, settle, history] = await Promise.all([
    summariseSpending(userId, startDate, endDate),
    summariseSpending(userId, prev.startDate, prev.endDate),
    categoryNames(userId),
    moneyIn(userId, startDate, endDate),
    invested(userId, startDate, endDate),
    hisaabSettlements(userId, startDate, endDate),
    getNetWorthHistory(userId).catch(() => ({ points: [] as NetWorthPoint[] })),
  ]);

  // ── Savings rate ──
  let savings: YearReview["savings"] = null;
  try {
    // The yearly plan's savings figures, read directly. (This used to run the whole Goals cockpit
    // - plan, forecasts, pattern learning - twice, which could leave Year in Review loading for
    // minutes on a phone with a lot of history.)
    // The plan is per financial year, so a calendar year uses money in vs spent.
    const [snap, prevSnap] = calendar ? [null, null] : await Promise.all([getSavingsSnapshot(userId, fyYear), getSavingsSnapshot(userId, fyYear - 1)]);
    if (snap && snap.incomeReceived > 0) {
      savings = {
        ratePct: round2(snap.actualSavingsRatePct),
        targetPct: snap.targetSavingsRatePct > 0 ? snap.targetSavingsRatePct : null,
        saved: snap.actualSaved,
        income: round2(snap.incomeReceived),
        prevRatePct: prevSnap && prevSnap.incomeReceived > 0 ? round2(prevSnap.actualSavingsRatePct) : null,
        source: "plan",
      };
    }
  } catch {
    // No yearly plan for this FY - fall back to money in vs spent below.
  }
  if (!savings && inTotal > 0) {
    const prevIn = await moneyIn(userId, prev.startDate, prev.endDate);
    savings = {
      ratePct: round2(((inTotal - spend.total) / inTotal) * 100),
      targetPct: null,
      saved: round2(inTotal - spend.total),
      income: round2(inTotal),
      prevRatePct: prevIn > 0 ? round2(((prevIn - prevSpend.total) / prevIn) * 100) : null,
      source: "flows",
    };
  }

  // ── Categories (top 5 + the rest) ──
  const catList = [...spend.byCategory.entries()]
    .map(([id, amount]) => {
      const c = id ? cats.get(id) : undefined;
      return { id: id || null, name: c?.name ?? "Uncategorised", color: c?.color ?? OTHER_COLOR, amount };
    })
    .sort((a, b) => b.amount - a.amount);
  const top = catList.slice(0, 5);
  const rest = catList.slice(5).reduce((s, c) => s + c.amount, 0);
  if (rest > 0) top.push({ id: null, name: "Everything else", color: OTHER_COLOR, amount: rest });
  const categories = top.map((c) => ({
    ...c,
    amount: round2(c.amount),
    pct: spend.total > 0 ? round2((c.amount / spend.total) * 100) : 0,
  }));

  // ── Merchants ──
  const merchantList = [...spend.byMerchant.values()].map((m) => ({ ...m, amount: round2(m.amount) }));
  const bySpend = [...merchantList].sort((a, b) => b.amount - a.amount).slice(0, 5);
  const byVisits = [...merchantList].filter((m) => m.count >= 2).sort((a, b) => b.count - a.count).slice(0, 3);

  // ── Months ──
  const months: { month: string; total: number }[] = [];
  for (let m = startDate.slice(0, 7); m <= endDate.slice(0, 7); ) {
    months.push({ month: m, total: round2(spend.byMonth.get(m) ?? 0) });
    const [y, mo] = m.split("-").map(Number);
    m = mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, "0")}`;
  }
  // The month in progress isn't a fair "quietest" - leave it out.
  const fullMonths = months.filter((m) => m.total > 0 && (isComplete || m.month < today.slice(0, 7)));
  const biggestMonth = fullMonths.length ? fullMonths.reduce((a, b) => (b.total > a.total ? b : a)) : null;
  const quietestMonth = fullMonths.length >= 2 ? fullMonths.reduce((a, b) => (b.total < a.total ? b : a)) : null;

  // ── Net worth, debt, Hisaab at year end ──
  const points = history.points;
  const baseMonth = prevMonth(startDate.slice(0, 7));
  const endPoint = pointAt(points, endDate.slice(0, 7));
  const basePoint = pointAt(points, baseMonth) ?? points.find((p) => p.month >= startDate.slice(0, 7));
  let netWorth: YearReview["netWorth"] = null;
  let debt: YearReview["debt"] = null;
  if (endPoint && basePoint && endPoint !== basePoint) {
    netWorth = {
      start: basePoint.netWorth,
      end: endPoint.netWorth,
      change: round2(endPoint.netWorth - basePoint.netWorth),
      points: points
        .filter((p) => p.month >= basePoint.month && p.month <= endPoint.month)
        .map((p) => ({ month: p.month, netWorth: p.netWorth })),
    };
    if (basePoint.loans > 0 || endPoint.loans > 0) {
      debt = { start: basePoint.loans, end: endPoint.loans, reduced: round2(basePoint.loans - endPoint.loans) };
    }
  }
  const hisaab =
    settle.peopleSettled > 0 || (endPoint && endPoint.hisaab !== 0)
      ? { ...settle, settledAmount: round2(settle.settledAmount), netAtEnd: endPoint?.hisaab ?? 0 }
      : null;

  // ── vs last year (same share of the year, so a part-year isn't compared with a full one) ──
  let vsLastYear: YearReview["vsLastYear"] = null;
  if (prevSpend.total > 0) {
    let prevComparable = prevSpend;
    if (!isComplete) {
      const [y, m, d] = endDate.split("-").map(Number);
      const sameDayLastYear = formatLocalDate(new Date(y - 1, m - 1, d));
      prevComparable = await summariseSpending(userId, prev.startDate, sameDayLastYear);
    }
    const ids = new Set([...spend.byCategory.keys(), ...prevComparable.byCategory.keys()]);
    const changes: YearReviewChange[] = [];
    for (const id of ids) {
      const curr = spend.byCategory.get(id) ?? 0;
      const before = prevComparable.byCategory.get(id) ?? 0;
      changes.push({
        name: id ? cats.get(id)?.name ?? "Uncategorised" : "Uncategorised",
        prev: round2(before),
        curr: round2(curr),
        changePct: before > 0 ? round2(((curr - before) / before) * 100) : null,
      });
    }
    changes.sort((a, b) => Math.abs(b.curr - b.prev) - Math.abs(a.curr - a.prev));
    vsLastYear = {
      spentPrev: round2(prevComparable.total),
      spentChangePct: prevComparable.total > 0 ? round2(((spend.total - prevComparable.total) / prevComparable.total) * 100) : null,
      changes: changes.slice(0, 3),
    };
  }

  return {
    fyYear,
    calendar,
    fyLabel: calendar ? String(fyYear) : getFYLabel(fyYear, startMonth),
    startDate,
    endDate,
    isComplete,
    totals: {
      spent: round2(spend.total),
      moneyIn: round2(inTotal),
      txCount: spend.count,
      smsCount: spend.smsCount,
    },
    savings,
    netWorth,
    categories,
    merchants: { bySpend, byVisits },
    months,
    biggestMonth,
    quietestMonth,
    debt,
    invested: inv.amount > 0 || inv.fdsOpened > 0 ? { amount: round2(inv.amount), fdsOpened: inv.fdsOpened } : null,
    hisaab,
    vsLastYear,
    ...story,
    goals,
    work: {
      smsCount: spend.smsCount,
      statements,
      minutesSaved: Math.round(spend.smsCount * MINUTES_PER_SMS + statements * MINUTES_PER_STATEMENT),
    },
  };
}

// ── Cache: rebuilt only after a write (data version) or a new day ──

const reviewCache = new Map<string, Promise<YearReview>>();
let reviewCacheVersion = -1;

export function getYearReview(userId: string, fyYear: number, calendar = false): Promise<YearReview> {
  const version = getDataVersion();
  if (version !== reviewCacheVersion) {
    reviewCache.clear();
    reviewCacheVersion = version;
  }
  const today = formatLocalDate(new Date());
  const key = `${userId}|${calendar ? "cy" : "fy"}${fyYear}|${today}`;
  const hit = reviewCache.get(key);
  if (hit) return hit;
  const value = buildYearReview(userId, fyYear, today, calendar);
  reviewCache.set(key, value);
  value.catch(() => reviewCache.delete(key));
  return value;
}

// ── Sharing ──

export interface ShareLine {
  label: string;
  value: string;
}

const SHORT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const monthName = (m: string) => {
  const [y, mo] = m.split("-").map(Number);
  return `${SHORT_MONTHS[mo - 1]} ${y}`;
};
/** "9 am", "12 pm", "11 pm". */
export const hourLabel = (h: number) => `${h % 12 === 0 ? 12 : h % 12} ${h < 12 ? "am" : "pm"}`;
/** The hour with the most spending, or null. */
export const topHour = (hours: number[] | null) => (hours && hours.some((v) => v > 0) ? hours.indexOf(Math.max(...hours)) : null);
const pct = (n: number) => `${n > 0 ? "+" : ""}${Math.round(n)}%`;

/**
 * The headline lines for the shared image and PDF. With `hideAmounts` no line
 * carries a money figure - only percentages, counts, names and months - so a
 * shared review never gives away what you earn, spend or own.
 */
export function buildShareLines(
  r: YearReview,
  hideAmounts: boolean,
  fmt: (n: number) => string,
): ShareLine[] {
  const lines: ShareLine[] = [];
  lines.push(
    hideAmounts
      ? { label: "Transactions tracked", value: String(r.totals.txCount) }
      : { label: "Spent", value: fmt(r.totals.spent) },
  );
  if (r.savings) {
    lines.push({
      label: r.savings.source === "plan" ? "Savings rate" : "Kept of money in",
      value: `${Math.round(r.savings.ratePct)}%`,
    });
  }
  if (r.netWorth) {
    if (!hideAmounts) lines.push({ label: "Net worth change", value: `${r.netWorth.change >= 0 ? "+" : ""}${fmt(r.netWorth.change)}` });
    else if (r.netWorth.start > 0) lines.push({ label: "Net worth", value: pct((r.netWorth.change / r.netWorth.start) * 100) });
  }
  const topCat = r.categories.find((c) => c.id !== null || c.name !== "Everything else");
  if (topCat) {
    lines.push({
      label: "Top category",
      value: hideAmounts ? `${topCat.name} · ${Math.round(topCat.pct)}%` : `${topCat.name} · ${fmt(topCat.amount)}`,
    });
  }
  const fav = r.merchants.byVisits[0];
  if (fav) lines.push({ label: "Most visited", value: `${fav.name} · ${fav.count} times` });
  if (r.biggestMonth) {
    lines.push({
      label: "Biggest month",
      value: hideAmounts ? monthName(r.biggestMonth.month) : `${monthName(r.biggestMonth.month)} · ${fmt(r.biggestMonth.total)}`,
    });
  }
  if (r.debt && r.debt.reduced !== 0) {
    if (!hideAmounts) lines.push({ label: r.debt.reduced > 0 ? "Debt paid down" : "New debt", value: fmt(Math.abs(r.debt.reduced)) });
    else if (r.debt.start > 0) lines.push({ label: "Debt", value: pct((-r.debt.reduced / r.debt.start) * 100) });
  }
  if (r.invested) {
    if (!hideAmounts && r.invested.amount > 0) lines.push({ label: "Invested", value: fmt(r.invested.amount) });
    else if (r.invested.fdsOpened > 0) lines.push({ label: "FDs opened", value: String(r.invested.fdsOpened) });
  }
  const goalsMet = r.goals.filter((g) => g.status === "met").length;
  const goalsEnded = r.goals.filter((g) => g.status !== "going").length;
  if (goalsEnded > 0) lines.push({ label: "Goals met", value: `${goalsMet} of ${goalsEnded}` });
  const hour = topHour(r.hours);
  if (hour != null) lines.push({ label: "Your hour", value: hourLabel(hour) });
  if (r.noSpend.days > 0) lines.push({ label: "No-spend days", value: String(r.noSpend.days) });
  if (r.vsLastYear?.spentChangePct != null) {
    lines.push({ label: "Spending vs last year", value: pct(r.vsLastYear.spentChangePct) });
  }
  return lines;
}

// ── "Your year is ready" card on Home ──

const REVIEW_CARD_DISMISSED_KEY = "year_review_card_dismissed_fy";

/** The FY the Home card should offer, or null when it's outside its window or was dismissed. */
export function getHomeReviewCardFY(today: Date = new Date()): number | null {
  const fy = getReadyReviewFY(today);
  if (fy == null) return null;
  return settingsStorage.getNumber(REVIEW_CARD_DISMISSED_KEY) === fy ? null : fy;
}

export function dismissHomeReviewCard(fy: number): void {
  settingsStorage.set(REVIEW_CARD_DISMISSED_KEY, fy);
  bumpDataVersion();
}
