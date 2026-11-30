import { DatabaseSync } from "node:sqlite";

/**
 * How long each report takes on a realistic amount of made-up data (3 years, ~11,000
 * transactions), on the real schema and a real SQLite engine. A phone is a few times slower
 * than this machine; compare reports against each other, and before against after a change.
 *
 * Skipped in normal runs. To run it (PowerShell):
 *   $env:ARTH_PERF="1"; npx jest __tests__/perf; Remove-Item Env:ARTH_PERF
 */
let mockDb: DatabaseSync;
/** Calls into the database and rows handed back: on a phone each costs a trip across to native code. */
const mockCount = { queries: 0, rows: 0, bytes: 0 };
const mockAdapter = {
  execAsync: async (sql: string) => {
    mockDb.exec(sql);
  },
  runAsync: async (sql: string, ...params: unknown[]) => {
    const flat = params.length === 1 && Array.isArray(params[0]) ? (params[0] as unknown[]) : params;
    const r = mockDb.prepare(sql).run(...(flat as never[]));
    return { changes: Number(r.changes), lastInsertRowId: Number(r.lastInsertRowid) };
  },
  getAllAsync: async (sql: string, ...params: unknown[]) => {
    const flat = params.length === 1 && Array.isArray(params[0]) ? (params[0] as unknown[]) : params;
    const rows = mockDb.prepare(sql).all(...(flat as never[]));
    mockCount.queries++;
    mockCount.rows += rows.length;
    mockCount.bytes += JSON.stringify(rows).length;
    return rows;
  },
  getFirstAsync: async (sql: string, ...params: unknown[]) => {
    const flat = params.length === 1 && Array.isArray(params[0]) ? (params[0] as unknown[]) : params;
    mockCount.queries++;
    mockCount.rows++;
    return mockDb.prepare(sql).get(...(flat as never[])) ?? null;
  },
  withTransactionAsync: async (fn: () => Promise<void>) => {
    mockDb.exec("BEGIN");
    try {
      await fn();
      mockDb.exec("COMMIT");
    } catch (e) {
      mockDb.exec("ROLLBACK");
      throw e;
    }
  },
  withExclusiveTransactionAsync: async (fn: (tx: unknown) => Promise<void>) => {
    mockDb.exec("BEGIN");
    try {
      await fn(mockAdapter);
      mockDb.exec("COMMIT");
    } catch (e) {
      mockDb.exec("ROLLBACK");
      throw e;
    }
  },
};

const mockStore = new Map<string, unknown>();
jest.mock("react-native-mmkv", () => ({
  MMKV: jest.fn().mockImplementation(() => ({
    getBoolean: (k: string) => (typeof mockStore.get(k) === "boolean" ? mockStore.get(k) : undefined),
    getNumber: (k: string) => (typeof mockStore.get(k) === "number" ? mockStore.get(k) : undefined),
    getString: (k: string) => (typeof mockStore.get(k) === "string" ? mockStore.get(k) : undefined),
    set: (k: string, v: unknown) => mockStore.set(k, v),
    delete: (k: string) => mockStore.delete(k),
    getAllKeys: () => [...mockStore.keys()],
    contains: (k: string) => mockStore.has(k),
    addOnValueChangedListener: () => ({ remove: () => {} }),
  })),
}));
jest.mock("../../database", () => ({ getDatabase: () => mockAdapter }));

import { runMigrations } from "../../database/migrations";

const U = "default_user";
const run = process.env.ARTH_PERF === "1" ? describe : describe.skip;

/** Deterministic made-up numbers, so runs compare. */
let seed = 42;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const pick = <T,>(a: T[]) => a[Math.floor(rnd() * a.length)];
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

async function seedData(today: Date) {
  mockDb.exec(`INSERT OR IGNORE INTO users (id, name) VALUES ('${U}', 'Me');`);
  const { seedDefaultCategories } = require("../../services/category");
  const { seedDefaultPaymentModes } = require("../../services/payment-mode");
  await seedDefaultCategories(U);
  await seedDefaultPaymentModes(U);
  const cats = (mockDb.prepare("SELECT id FROM categories WHERE user_id = ?").all(U) as { id: string }[]).map((r) => r.id);
  const pms = (mockDb.prepare("SELECT id FROM payment_modes WHERE user_id = ?").all(U) as { id: string }[]).map((r) => r.id);
  mockDb.exec(`
    INSERT INTO financial_accounts (id, user_id, account_identifier, bank_name, account_type, discovered_from_sms, created_at)
    VALUES ('sav1', '${U}', '0001', 'Sample Bank', 'savings', 0, '2023-01-01 00:00:00'),
           ('sav2', '${U}', '0002', 'Other Bank', 'savings', 0, '2023-01-01 00:00:00'),
           ('cc1', '${U}', '0003', 'Sample Bank', 'credit_card', 0, '2023-01-01 00:00:00'),
           ('cc2', '${U}', '0004', 'Other Bank', 'credit_card', 0, '2023-01-01 00:00:00'),
           ('w1', '${U}', '0005', 'Wallet', 'wallet', 0, '2023-01-01 00:00:00'),
           ('sav3', '${U}', '2604', 'Third Bank', 'savings', 0, '2023-01-01 00:00:00');
  `);
  const accts = ["sav1", "sav2", "cc1", "cc2", "w1", "sav3"];
  const merchants = Array.from({ length: 300 }, (_, i) => `MERCHANT ${i}`);
  const ins = mockDb.prepare(
    `INSERT INTO expenses (id, user_id, amount, date, category_id, payment_mode_id, account_id, merchant_name, nature, status, source, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  mockDb.exec("BEGIN");
  let n = 0;
  const start = new Date(today.getFullYear() - 3, today.getMonth(), 1);
  for (let d = new Date(start); d <= today; d.setDate(d.getDate() + 1)) {
    const day = ymd(d);
    const count = Math.floor(rnd() * 20);
    for (let i = 0; i < count; i++) {
      ins.run(`e${n++}`, U, Math.round(rnd() * 3000 + 20), day, pick(cats), pick(pms), pick(accts), pick(merchants),
        "realized", rnd() < 0.03 ? "pending_review" : "approved", rnd() < 0.7 ? "sms_auto" : "manual", `${day} 10:00:00`);
    }
    if (d.getDate() === 1) {
      ins.run(`s${n++}`, U, 150000, day, null, null, "sav1", "SALARY", "credit", "approved", "sms_auto", `${day} 09:00:00`);
      const m = day.slice(0, 7);
      for (const c of cats.slice(0, 12)) {
        mockDb.prepare("INSERT OR IGNORE INTO budgets (id, user_id, category_id, month, amount) VALUES (?, ?, ?, ?, ?)").run(`b${m}${c}`, U, c, m, 10000);
      }
    }
  }
  mockDb.exec("COMMIT");
  mockDb.exec("ANALYZE;");
  return n;
}

const timings: { name: string; ms: number; queries: number; rows: number; kb: number }[] = [];
async function time(name: string, fn: () => Promise<unknown>) {
  mockCount.queries = 0;
  mockCount.rows = 0;
  mockCount.bytes = 0;
  const t0 = performance.now();
  let label = name;
  try {
    await fn();
  } catch (e) {
    label = `${name} (FAILED: ${(e as Error).message.slice(0, 60)})`;
  }
  timings.push({ name: label, ms: Math.round(performance.now() - t0), queries: mockCount.queries, rows: mockCount.rows, kb: Math.round(mockCount.bytes / 1024) });
}

run("report speed on 3 years of made-up data", () => {
  jest.setTimeout(600_000);

  it("times every heavy report", async () => {
    const today = new Date();
    mockDb = new DatabaseSync(":memory:");
    await runMigrations(mockAdapter as never);
    const rows = await seedData(today);
    // A yearly plan and a salary, so Goals and Financial health do their full work.
    {
      const { getCurrentFY } = require("../../utils/fiscal-year");
      const { getFYStartMonth } = require("../../services/settings");
      const fy = String(getCurrentFY(getFYStartMonth()));
      const plan = await require("../../services/yearly-plan").createYearlyPlan({
        user_id: U, financial_year: fy, annual_salary_in_hand: 1800000, total_planned_expenses: 900000, total_planned_investments: 400000, savings_rate_target_pct: 30,
      });
      await require("../../services/yearly-plan").createInvestmentBucket({ yearly_plan_id: plan, financial_year: fy, user_id: U, name: "Index", annual_target: 400000 });
      await require("../../services/salary-profile").createSalaryProfile({ financial_year: fy, user_id: U, input_mode: "direct", computed_monthly_in_hand: 150000, salary_credit_day: 1, status: "complete" });
    }
    const month = ymd(today).slice(0, 7);
    const yearAgo = ymd(new Date(today.getFullYear() - 1, today.getMonth(), 1)).slice(0, 7);
    const monthStart = `${month}-01`;
    const todayIso = ymd(today);

    const s = (p: string) => require(`../../services/${p}`);
    await time("Home preload", () => s("home-preload").preloadHomeData());
    await time("Cash flow, 12 months", () => s("cash-flow").getCashFlow(U, yearAgo, month));
    await time("Insights", () => s("insight-engine").getInsights(U, month));
    await time("My month", () => s("my-month").getMyMonth(U, month));
    await time("Month story", () => s("month-story").loadMonthStory(month));
    await time("Financial cockpit (Goals)", () => s("financial-cockpit").getFinancialCockpit(U));
    await time("Budget vs actual", () => s("budget").getBudgetVsActual(U, month, month, monthStart, todayIso));
    await time("Balance sheet column", () => s("balance-sheet").getBalanceSheetColumn(U, todayIso, "Now", true, null));
    await time("Net worth history", () => s("net-worth-history").getNetWorthHistory(U));
    await time("Financial health report", () => s("reports/financial-health-report").generateFinancialHealthReport(U));
    await time("Financial health screen (both)", () => Promise.all([s("reports/financial-health-report").generateFinancialHealthReport(U), s("financial-cockpit").getFinancialCockpit(U, String(require("../../utils/fiscal-year").getCurrentFY(require("../../services/settings").getFYStartMonth())))]));
    await time("Compare (this vs last month)", () => s("comparison-insights").getThisVsLastMonthTotals(U));
    await time("Month-end forecast", () => s("forecast-engine").getMonthEndForecast(U, month));
    await time("Analytics forecast", () => s("analytics-forecast").getAnalyticsForecast(U, month));
    await time("Spending split", () => s("month-split").getMonthSplit(month, U));
    await time("Review queue", () => s("review-queue-snapshot").getReviewQueueSnapshot(U));
    await time("Duplicate scan (after a save)", () => s("duplicate-detection").scanAllDuplicates(U));
    await time("Merchant analytics, 12 months", () => s("spending-insights").getMerchantAnalytics(U, `${yearAgo}-01`, todayIso));
    await time("Regulars", () => s("regulars").loadRegulars());
    await time("Year review (last FY)", () => s("reports/year-review").getYearReview(U, today.getFullYear() - 1));
    await time("Transactions, first page", () => s("expense-queries").getExpensesPaginated(U, {}, 50, 0));

    // Home, as it reloads after a save (app/(tabs)/index.tsx loadData and its cards).
    const accts = (mockDb.prepare("SELECT id FROM financial_accounts").all() as { id: string }[]).map((r) => r.id);
    await time("Home: balances", () => s("account-balance").getComputedBalances(accts));
    await time("Home: auto-matches", () => s("reminder-matching").findAutoMatches(U));
    await time("Home: due reminders", () => s("expense").getDueRecurringReminders(U));
    await time("Home: loans summary", () => s("loan-accounts").getLoansSummary(U));
    await time("Home: hisaab summary", () => s("hisaab").getHisaabSummary(U));
    await time("Home: card totals", () => s("financial-account").getCcExpenseTotals(U, monthStart, todayIso));
    await time("Home: forecasts", () => s("expense-forecasts").getForecastExpenses(U));
    await time("Home: AI items", () => s("catch-up-ai").loadCatchUpAiItems());

    const width = Math.max(...timings.map((t) => t.name.length));
    const lines = [...timings].sort((a, b) => b.rows - a.rows).map((t) => `${t.name.padEnd(width)}  ${String(t.ms).padStart(5)} ms  ${String(t.queries).padStart(4)} queries  ${String(t.rows).padStart(7)} rows  ${String(t.kb).padStart(6)} KB`);
    // eslint-disable-next-line no-console
    console.log(`${rows} transactions\n${lines.join("\n")}`);
    expect(timings.length).toBeGreaterThan(0);
  });
});
