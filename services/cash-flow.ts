import { getDatabase } from "@/database";
import { getCurrentMonth } from "@/services/budget";
import { getCategories } from "@/services/category";
import { effectiveAmountSql } from "@/services/expense-effective-amount";
import { MONEY_IN_FROM } from "@/services/money-in-sql";
import {
  BALANCE_ADJUSTMENTS_FROM,
  LINKED_PART,
  OTHERS_SHARE_WHERE,
  SPENT_WHERE,
  SPOTTED_WHERE,
  WAITING_WHERE,
  getBalanceGapsBetween,
  isAdjustmentMoneyIn,
} from "@/services/my-month";
import {
  INVESTMENT_LINKS_FROM,
  IS_SETTLEMENT,
  TRANSFERS_FROM_INVESTMENTS_FROM,
  TRANSFERS_TO_INVESTMENTS_FROM,
  UNSORTED_WITHDRAWALS_FROM,
} from "@/services/reports/year-review";
import { getMonthSalaryState, getSalaryForMonths } from "@/services/salary-periods";
import { cachedByVersion } from "@/services/version-cache";
import { getMonthDateRange } from "@/utils/budget-helpers";

/**
 * Money in and out over any run of months: My Month's sum, month by month and added up, so a month
 * reads the same here as it does on My Month. Investing counts as going out, because the money has
 * left your accounts; "Where it went" shows it apart from spending. Money taken back out of an
 * investment is netted against what went in, so redeeming and reinvesting the same money counts
 * once; when more came back than went in, the difference shows under "Where it came from".
 */
export interface CashFlowMonth {
  month: string;
  cameIn: number;
  wentOut: number;
  left: number;
}

export interface CashFlow {
  /** Oldest first. */
  months: CashFlowMonth[];
  cameIn: number;
  income: number;
  otherIn: number;
  repaid: number;
  wentOut: number;
  /** Put into investments, less what came back out (never below 0). */
  invested: number;
  /** Put into investments before netting. */
  investedGross: number;
  /** Taken out of investments into a bank or wallet. */
  investedBack: number;
  /** More came out of investments than went in: counted as money in. */
  fromInvestments: number;
  spent: number;
  /** Balance adjustments: money out, and money in (also inside cameIn), kept out of budgets. */
  adjusted: number;
  adjustedIn: number;
  forOthers: number;
  left: number;
  categories: { categoryId: string | null; name: string; total: number }[];
  waitingForReview: number;
  /** The latest month's income hasn't come yet, so being short so far says little. */
  incomeStillDue: boolean;
}

/** Every YYYY-MM from start to end, both included. Empty when they're the wrong way round. */
export function monthsBetween(startMonth: string, endMonth: string): string[] {
  const out: string[] = [];
  let [y, m] = startMonth.split("-").map(Number);
  const [ey, em] = endMonth.split("-").map(Number);
  while (y < ey || (y === ey && m <= em)) {
    out.push(`${y}-${String(m).padStart(2, "0")}`);
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return out;
}

/** The month of a date column, for adding a period up month by month in one query. */
const MONTH_OF = (col: string) => `substr(${col}, 1, 7)`;

/** One month's figures, as My Month works them out (services/my-month.ts), for the cash-flow sums. */
interface MonthFigures {
  allIn: number;
  repaid: number;
  linked: number;
  toInvestments: number;
  fd: number;
  sip: number;
  categories: Map<string, { categoryId: string | null; total: number }>;
  waiting: number;
  billsShare: number;
  adjustedIn: number;
  adjustedOut: number;
  back: number;
}

/**
 * Every month's My Month figures for a run of months, a dozen queries in all: each of My Month's
 * sums once over the whole run, added up by month. Month by month it was some 18 queries a month,
 * one after another, so a year of cash flow took over 200 trips to the database.
 * __tests__/integration/cash-flow-batched.test.ts checks every figure against getMyMonth.
 */
async function monthFigures(userId: string, months: string[]): Promise<Map<string, MonthFigures>> {
  const db = getDatabase();
  // The run's first and last days the way My Month reads a month (getMonthDateRange).
  const startDate = getMonthDateRange(months[0]).startDate;
  const endDate = getMonthDateRange(months[months.length - 1]).endDate;
  const amount = effectiveAmountSql("expenses");
  const range = [userId, startDate, endDate] as const;
  type Sum = { m: string; total: number | null };

  const [allIn, repaid, links, toInv, spent, spotted, waiting, others, adjusted, fromInv, unsorted] = await Promise.all([
    db.getAllAsync<Sum>(`SELECT ${MONTH_OF("e.date")} AS m, SUM(e.amount) AS total ${MONEY_IN_FROM} AND NOT ${IS_SETTLEMENT} GROUP BY m;`, ...range),
    db.getAllAsync<Sum>(`SELECT ${MONTH_OF("e.date")} AS m, SUM(e.amount) AS total ${MONEY_IN_FROM} AND ${IS_SETTLEMENT} GROUP BY m;`, ...range),
    db.getAllAsync<Sum>(`SELECT ${MONTH_OF("e.date")} AS m, SUM(COALESCE(l.contribution_amount, e.amount)) AS total ${INVESTMENT_LINKS_FROM} GROUP BY m;`, ...range),
    db.getAllAsync<Sum>(`SELECT ${MONTH_OF("t.date")} AS m, SUM(t.amount) AS total ${TRANSFERS_TO_INVESTMENTS_FROM} GROUP BY m;`, ...range),
    db.getAllAsync<{ m: string; category_id: string | null; total: number }>(
      `SELECT ${MONTH_OF("date")} AS m, category_id, SUM(MAX(0, ${amount} - ${LINKED_PART})) AS total FROM expenses
       WHERE user_id = ? AND date >= ? AND date <= ? AND ${SPENT_WHERE}
       GROUP BY m, category_id;`,
      ...range,
    ),
    db.getAllAsync<{ m: string; money_event: string; total: number | null }>(
      `SELECT ${MONTH_OF("date")} AS m, money_event, SUM(${amount}) AS total FROM expenses
       WHERE user_id = ? AND date >= ? AND date <= ? AND ${SPOTTED_WHERE}
       GROUP BY m, money_event;`,
      ...range,
    ),
    db.getAllAsync<{ m: string; n: number }>(
      `SELECT ${MONTH_OF("date")} AS m, COUNT(*) AS n FROM expenses
       WHERE user_id = ? AND date >= ? AND date <= ? AND ${WAITING_WHERE} GROUP BY m;`,
      ...range,
    ),
    db.getAllAsync<Sum>(
      `SELECT ${MONTH_OF("date")} AS m, SUM(split_original_amount - amount) AS total FROM expenses
       WHERE user_id = ? AND date >= ? AND date <= ? AND ${OTHERS_SHARE_WHERE} GROUP BY m;`,
      ...range,
    ),
    db.getAllAsync<{ m: string; amount: number; description: string | null; account_type: string }>(
      `SELECT ${MONTH_OF("e.date")} AS m, e.amount, e.description, fa.account_type ${BALANCE_ADJUSTMENTS_FROM};`,
      ...range,
    ),
    db.getAllAsync<Sum>(`SELECT ${MONTH_OF("t.date")} AS m, SUM(t.amount) AS total ${TRANSFERS_FROM_INVESTMENTS_FROM} GROUP BY m;`, ...range),
    db.getAllAsync<Sum>(`SELECT ${MONTH_OF("e.date")} AS m, SUM(e.amount) AS total ${UNSORTED_WITHDRAWALS_FROM} GROUP BY m;`, ...range),
  ]);

  const out = new Map<string, MonthFigures>();
  for (const m of months) {
    out.set(m, {
      allIn: 0, repaid: 0, linked: 0, toInvestments: 0, fd: 0, sip: 0, categories: new Map(),
      waiting: 0, billsShare: 0, adjustedIn: 0, adjustedOut: 0, back: 0,
    });
  }
  const add = (rows: Sum[], field: "allIn" | "repaid" | "linked" | "toInvestments" | "billsShare" | "back") => {
    for (const r of rows) {
      const f = out.get(r.m);
      if (f) f[field] += r.total ?? 0;
    }
  };
  add(allIn, "allIn");
  add(repaid, "repaid");
  add(links, "linked");
  add(toInv, "toInvestments");
  add(others, "billsShare");
  add(fromInv, "back");
  add(unsorted, "back");
  for (const r of spent) {
    const f = out.get(r.m);
    // My Month leaves out a category whose month comes to under half a paisa.
    if (f && r.total >= 0.005) f.categories.set(r.category_id ?? "none", { categoryId: r.category_id, total: r.total });
  }
  for (const r of spotted) {
    const f = out.get(r.m);
    if (!f) continue;
    if (r.money_event === "fd_open") f.fd += r.total ?? 0;
    if (r.money_event === "sip") f.sip += r.total ?? 0;
  }
  for (const r of waiting) {
    const f = out.get(r.m);
    if (f) f.waiting += r.n;
  }
  for (const a of adjusted) {
    const f = out.get(a.m);
    if (!f) continue;
    if (isAdjustmentMoneyIn(a.description, a.account_type)) f.adjustedIn += a.amount;
    else f.adjustedOut += a.amount;
  }
  for (const g of await getBalanceGapsBetween(startDate, endDate)) {
    const f = out.get(g.date.slice(0, 7));
    if (!f) continue;
    if (g.gap > 0) f.adjustedIn += g.gap;
    else f.adjustedOut -= g.gap;
  }
  return out;
}

async function getCashFlowUncached(
  userId: string,
  startMonth: string,
  endMonth: string,
  currentMonth: string = getCurrentMonth(),
): Promise<CashFlow> {
  // Months that haven't happened have nothing to show.
  const lastMonth = endMonth > currentMonth ? currentMonth : endMonth;
  const flow: CashFlow = {
    months: [],
    cameIn: 0,
    income: 0,
    otherIn: 0,
    repaid: 0,
    wentOut: 0,
    invested: 0,
    investedGross: 0,
    investedBack: 0,
    fromInvestments: 0,
    spent: 0,
    adjusted: 0,
    adjustedIn: 0,
    forOthers: 0,
    left: 0,
    categories: [],
    waitingForReview: 0,
    incomeStillDue: false,
  };
  const months = monthsBetween(startMonth, lastMonth);
  if (months.length === 0) return flow;

  const [figures, salaries, categoryList, lastSalaryState] = await Promise.all([
    monthFigures(userId, months),
    getSalaryForMonths(userId, months),
    getCategories(userId),
    // Only the latest month's salary decides whether income is still due.
    getMonthSalaryState(userId, months[months.length - 1]).catch(() => null),
  ]);
  const names = new Map(categoryList.map((c) => [c.id, c.name]));
  const categories = new Map<string, CashFlow["categories"][number]>();

  for (const month of months) {
    const f = figures.get(month)!;
    const salary = salaries.get(month) ?? { counted: 0, arrived: 0 };
    // The same sums as My Month (services/my-month.ts getMyMonth).
    const otherIncome = Math.max(0, f.allIn - salary.arrived);
    const moneyIn = otherIncome + salary.counted + f.adjustedIn;
    const savedTotal = [f.fd, f.sip, f.linked, f.toInvestments].filter((a) => a > 0).reduce((s, a) => s + a, 0);
    let spent = 0;
    for (const c of f.categories.values()) spent += c.total;

    const netInvested = savedTotal - f.back;
    const cameIn = moneyIn + f.repaid + Math.max(0, -netInvested);
    const wentOut = Math.max(0, netInvested) + spent + f.billsShare + f.adjustedOut;
    flow.months.push({ month, cameIn, wentOut, left: cameIn - wentOut });
    flow.cameIn += cameIn;
    flow.income += salary.counted;
    flow.otherIn += otherIncome;
    flow.repaid += f.repaid;
    flow.wentOut += wentOut;
    flow.invested += Math.max(0, netInvested);
    flow.investedGross += savedTotal;
    flow.investedBack += f.back;
    flow.fromInvestments += Math.max(0, -netInvested);
    flow.spent += spent;
    flow.adjusted += f.adjustedOut;
    flow.adjustedIn += f.adjustedIn;
    flow.forOthers += f.billsShare;
    flow.waitingForReview += f.waiting;
    for (const [key, c] of f.categories) {
      const seen = categories.get(key);
      if (seen) seen.total += c.total;
      else categories.set(key, { categoryId: c.categoryId, name: c.categoryId ? (names.get(c.categoryId) ?? "Other") : "Uncategorized", total: c.total });
    }
  }
  flow.incomeStillDue = lastSalaryState?.state === "due";
  flow.left = flow.cameIn - flow.wentOut;
  flow.categories = [...categories.values()].sort((a, b) => b.total - a.total);
  return flow;
}

/** getCashFlow, remembered until anything is saved or the day changes (services/version-cache.ts). */
export const getCashFlow = cachedByVersion("getCashFlow", getCashFlowUncached);
