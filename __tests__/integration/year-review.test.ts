import { DatabaseSync } from "node:sqlite";

/**
 * buildYearReview against a real SQLite engine, plus the sharing rule: with
 * "Hide amounts" on, no shared line carries a money figure.
 */
let mockSqlite: DatabaseSync;

const mockAdapter = {
  runAsync: async (sql: string, ...params: unknown[]) => {
    mockSqlite.prepare(sql).run(...(params as never[]));
    return { changes: 0, lastInsertRowId: 0 };
  },
  getAllAsync: async (sql: string, ...params: unknown[]) =>
    mockSqlite.prepare(sql).all(...(params as never[])) as never[],
  getFirstAsync: async (sql: string, ...params: unknown[]) =>
    (mockSqlite.prepare(sql).get(...(params as never[])) ?? null) as never,
  withTransactionAsync: async (cb: () => Promise<void>) => cb(),
};

jest.mock("../../database", () => ({ getDatabase: () => mockAdapter }));
jest.mock("../../services/settings", () => ({
  getFYStartMonth: () => 4,
  getDataVersion: () => 0,
  bumpDataVersion: jest.fn(),
}));
jest.mock("../../services/storage", () => ({ settingsStorage: { getNumber: jest.fn(), set: jest.fn() } }));
jest.mock("../../services/financial-cockpit", () => ({ getFinancialCockpit: async () => null }));
jest.mock("../../services/net-worth-history", () => ({
  prevMonth: (m: string) => {
    const [y, mo] = m.split("-").map(Number);
    return mo === 1 ? `${y - 1}-12` : `${y}-${String(mo - 1).padStart(2, "0")}`;
  },
  getNetWorthHistory: async () => ({
    points: [
      { month: "2025-03", netWorth: 500000, loans: 200000, hisaab: 0 },
      { month: "2025-09", netWorth: 560000, loans: 180000, hisaab: 0 },
      { month: "2026-03", netWorth: 650000, loans: 150000, hisaab: 2000 },
    ],
  }),
}));

import { buildShareLines, buildYearReview, getReadyReviewFY, purchaseNote } from "../../services/reports/year-review";

function seed() {
  mockSqlite = new DatabaseSync(":memory:");
  mockSqlite.exec(`
    CREATE TABLE financial_accounts (id TEXT PRIMARY KEY, user_id TEXT, account_type TEXT);
    CREATE TABLE categories (id TEXT PRIMARY KEY, user_id TEXT, name TEXT, color TEXT);
    CREATE TABLE expenses (
      id TEXT PRIMARY KEY, user_id TEXT, account_id TEXT, amount REAL, category_id TEXT,
      merchant_name TEXT, raw_merchant_name TEXT, source TEXT DEFAULT 'manual',
      nature TEXT, status TEXT DEFAULT 'approved', deleted_at TEXT, reclassified_as_transfer INTEGER,
      refund_of_expense_id TEXT, credit_kind TEXT, money_event TEXT, date TEXT, created_at TEXT,
      split_original_amount REAL, description TEXT, transaction_time TEXT, payment_mode_id TEXT, raw_source_text TEXT
    );
    CREATE TABLE investment_buckets (id TEXT, user_id TEXT, name TEXT, annual_target REAL, current_contributed REAL, is_active INTEGER DEFAULT 1, financial_year TEXT, sort_order INTEGER DEFAULT 0);
    CREATE TABLE life_milestones (id TEXT, user_id TEXT, name TEXT, target_amount REAL, current_saved REAL, target_date TEXT, monthly_contribution_planned REAL, is_completed INTEGER DEFAULT 0, completed_date TEXT, sort_order INTEGER DEFAULT 0, start_financial_year TEXT, duration_years INTEGER, duration_months INTEGER);
    CREATE TABLE payment_modes (id TEXT PRIMARY KEY, user_id TEXT, name TEXT, type TEXT);
    CREATE TABLE reconciliation_sessions (id TEXT, account_id TEXT, status TEXT, created_at TEXT, completed_at TEXT, deleted_at TEXT);
    CREATE TABLE expense_investment_links (id TEXT, expense_id TEXT, contribution_amount REAL);
    CREATE TABLE expense_loan_links (id TEXT, expense_id TEXT);
    CREATE TABLE account_transfers (id TEXT, from_account_id TEXT, to_account_id TEXT, amount REAL, date TEXT, deleted_at TEXT);
    CREATE TABLE investment_products (id TEXT, financial_account_id TEXT, valuation TEXT, start_date TEXT);
    CREATE TABLE hisaab_persons (id TEXT, owner_user_id TEXT);
    CREATE TABLE hisaab_entries (id TEXT, hisaab_person_id TEXT, type TEXT, amount REAL, date TEXT, linked_expense_id TEXT);

    INSERT INTO financial_accounts VALUES ('s1', 'u1', 'savings'), ('d1', 'u1', 'demat'), ('cc', 'u1', 'credit_card');
    INSERT INTO categories VALUES ('food', 'u1', 'Food', '#F97316'), ('rent', 'u1', 'Rent', '#6366F1');

    -- FY 2025-26 spending
    INSERT INTO expenses (id, user_id, account_id, amount, category_id, merchant_name, source, nature, date) VALUES
      ('e1', 'u1', 's1', 30000, 'rent', 'Landlord', 'manual', 'realized', '2025-04-05'),
      ('e2', 'u1', 's1', 30000, 'rent', 'Landlord', 'manual', 'realized', '2025-05-05'),
      ('e3', 'u1', 's1', 500, 'food', 'Swiggy', 'sms_auto', 'realized', '2025-05-10'),
      ('e4', 'u1', 's1', 700, 'food', 'Swiggy', 'sms_auto', 'realized', '2025-06-11'),
      ('e5', 'u1', 's1', 400, 'food', 'Swiggy', 'sms_auto', 'realized', '2025-06-20');
    -- refund on e4: not counted as money in, and reduces the spend
    INSERT INTO expenses (id, user_id, account_id, amount, nature, refund_of_expense_id, date) VALUES
      ('r1', 'u1', 's1', 200, 'credit', 'e4', '2025-06-12');
    -- salary in, card payment credit (ignored)
    INSERT INTO expenses (id, user_id, account_id, amount, nature, date) VALUES
      ('c1', 'u1', 's1', 100000, 'credit', '2025-04-30'),
      ('c2', 'u1', 'cc', 9999, 'credit', '2025-05-30');
    -- previous FY: food only
    INSERT INTO expenses (id, user_id, account_id, amount, category_id, merchant_name, nature, date) VALUES
      ('p1', 'u1', 's1', 1000, 'food', 'Zomato', 'realized', '2024-06-01');

    INSERT INTO payment_modes VALUES ('pm-upi', 'u1', 'UPI', 'upi');
    UPDATE expenses SET payment_mode_id = 'pm-upi', transaction_time = '21:15:00' WHERE id IN ('e3', 'e4');
    UPDATE expenses SET raw_source_text = 'Rs 400 debited via UPI', transaction_time = '00:00:00' WHERE id = 'e5';
    INSERT INTO reconciliation_sessions VALUES ('rs1', 's1', 'completed', '2025-07-02 10:00:00', '2025-07-02 10:20:00', NULL),
      ('rs2', 's1', 'in_progress', '2025-08-02 10:00:00', NULL, NULL);

    INSERT INTO account_transfers VALUES ('t1', 's1', 'd1', 10000, '2025-07-01', NULL);
    INSERT INTO hisaab_persons VALUES ('h1', 'u1');
    INSERT INTO hisaab_entries VALUES ('he1', 'h1', 'settlement', 1500, '2025-08-01', NULL);
  `);
}

describe("buildYearReview", () => {
  it("sums the year from spending, money in, net worth and Hisaab", async () => {
    seed();
    const r = await buildYearReview("u1", 2025, "2026-05-01");

    expect(r.fyLabel).toContain("2025");
    expect(r.isComplete).toBe(true);
    expect(r.totals.spent).toBe(61400); // 61600 − 200 refund
    expect(r.totals.txCount).toBe(5);
    expect(r.totals.smsCount).toBe(3);
    expect(r.totals.moneyIn).toBe(100000); // refund and card-payment credits left out

    expect(r.savings?.source).toBe("flows");
    expect(r.savings?.ratePct).toBeCloseTo(38.6, 1);
    expect(r.savings).toMatchObject({ income: 100000, saved: 38600 });

    expect(r.categories[0].name).toBe("Rent");
    expect(r.merchants.byVisits[0]).toMatchObject({ name: "Swiggy", count: 3 });
    expect(r.biggestMonth?.month).toBe("2025-05");
    expect(r.months).toHaveLength(12);

    expect(r.netWorth).toMatchObject({ start: 500000, end: 650000, change: 150000 });
    expect(r.debt).toMatchObject({ reduced: 50000 });
    expect(r.invested).toMatchObject({ amount: 10000 });
    expect(r.hisaab).toMatchObject({ peopleSettled: 1, settledAmount: 1500, netAtEnd: 2000 });
    expect(r.vsLastYear?.spentPrev).toBe(1000);
  });

  it("with Hide amounts on, no shared line contains a money figure", async () => {
    seed();
    const r = await buildYearReview("u1", 2025, "2026-05-01");
    const fmt = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;

    const shown = buildShareLines(r, false, fmt);
    expect(shown.some((l) => l.value.includes("₹"))).toBe(true);

    const hidden = buildShareLines(r, true, fmt);
    expect(hidden.length).toBeGreaterThan(3);
    for (const line of hidden) expect(line.value).not.toContain("₹");
    // Specific money figures never leak in another form either.
    const joined = hidden.map((l) => l.value).join(" ");
    for (const n of ["61,400", "61400", "150,000", "1,50,000", "50,000", "10,000"]) expect(joined).not.toContain(n);
  });
});

describe("the story's day, hour and payment pictures", () => {
  it("counts days, weekdays, the biggest purchase, no-spend runs and how it was paid", async () => {
    seed();
    const r = await buildYearReview("u1", 2025, "2026-05-01");
    expect(r.daily.map((d) => d.date)).toEqual(["2025-04-05", "2025-05-05", "2025-05-10", "2025-06-11", "2025-06-20"]);
    expect(r.daily[3].amount).toBe(500); // refund taken off
    expect(r.biggestPurchase).toMatchObject({ amount: 30000, name: "Landlord", item: null, date: "2025-04-05" });
    // 365 days in FY 2025-26, 5 with spending; the longest gap runs from 21 Jun to 31 Mar.
    expect(r.noSpend.days).toBe(360);
    expect(r.noSpend.longest).toBe(284);
    // e3, e4 by UPI mode, e5 by the SMS saying UPI; the rent has no mode.
    expect(r.paySplit).toEqual({ upi: 1400, card: 0, other: 60000 });
    expect(r.weekdays.reduce((a, b) => a + b, 0)).toBe(61400);
    // Only 2 transactions carry a real time: too few for an hour.
    expect(r.hours).toBeNull();
    expect(r.work).toEqual({ smsCount: 3, statements: 1, minutesSaved: 17 });
  });

  it("finds your hour once enough transactions carry a time", async () => {
    seed();
    for (let i = 0; i < 25; i++) {
      mockSqlite.exec(`INSERT INTO expenses (id, user_id, account_id, amount, nature, date, transaction_time) VALUES ('t${i}', 'u1', 's1', 100, 'realized', '2025-09-0${(i % 9) + 1}', '${i < 20 ? "21" : "08"}:30:00');`);
    }
    const r = await buildYearReview("u1", 2025, "2026-05-01");
    expect(r.hours?.indexOf(Math.max(...(r.hours ?? [])))).toBe(21);
    expect(buildShareLines(r, true, String).find((l) => l.label === "Your hour")?.value).toBe("9 pm");
  });

  it("reviews a calendar year from January to December", async () => {
    seed();
    const r = await buildYearReview("u1", 2025, "2025-12-17", true);
    expect(r.calendar).toBe(true);
    expect(r.fyLabel).toBe("2025");
    expect(r.startDate).toBe("2025-01-01");
    expect(r.endDate).toBe("2025-12-17");
    expect(r.isComplete).toBe(false);
    expect(r.totals.spent).toBe(61400);
    expect(r.months).toHaveLength(12);
  });
});

describe("goals and milestones", () => {
  it("marks goals and milestones met, missed or still running", async () => {
    seed();
    mockSqlite.exec(`
      INSERT INTO investment_buckets (id, user_id, name, annual_target, current_contributed, financial_year) VALUES
        ('b1', 'u1', 'Emergency fund', 100000, 120000, '2025-26'),
        ('b2', 'u1', 'Equity', 200000, 50000, '2025'),
        ('b3', 'u1', 'Next year', 50000, 0, '2026-27');
      INSERT INTO life_milestones (id, user_id, name, target_amount, current_saved, target_date, is_completed, completed_date) VALUES
        ('m1', 'u1', 'Goa trip', 80000, 80000, '2026-06-01', 1, '2025-12-20'),
        ('m2', 'u1', 'Laptop', 150000, 90000, '2025-09-30', 0, NULL),
        ('m3', 'u1', 'House', 5000000, 100000, '2030-01-01', 0, NULL);
    `);
    const r = await buildYearReview("u1", 2025, "2026-05-01");
    expect(r.goals.map((g) => [g.name, g.status])).toEqual([
      ["Emergency fund", "met"],
      ["Equity", "missed"],
      ["Goa trip", "met"],
      ["Laptop", "missed"],
    ]);
    expect(buildShareLines(r, true, String).find((l) => l.label === "Goals met")?.value).toBe("2 of 4");

    // The same FY while it runs: a goal short of its target is still going.
    const running = await buildYearReview("u1", 2025, "2025-11-01");
    expect(running.goals.find((g) => g.name === "Equity")?.status).toBe("going");
  });
});

describe("purchaseNote", () => {
  it("keeps the user's own words about what was bought", () => {
    seed();
    expect(purchaseNote("New phone", "Croma")).toBe("New phone");
    expect(purchaseNote("  Diwali   gifts ", null)).toBe("Diwali gifts");
  });

  it("leaves out the merchant again, Arth's SMS line and bank narrations", () => {
    expect(purchaseNote("Croma", "Croma")).toBeNull();
    expect(purchaseNote("Croma via HDFC (UPI Payment)", "Croma")).toBeNull();
    expect(purchaseNote("Swiggy via ICICI", "Bundl Technologies")).toBeNull();
    expect(purchaseNote("UPI/452100991/CROMA/okaxis", "Croma")).toBeNull();
    expect(purchaseNote("NEFT-HDFC-RENT", null)).toBeNull();
    expect(purchaseNote("CC bill payment", null)).toBeNull();
    expect(purchaseNote("", "Croma")).toBeNull();
    expect(purchaseNote(null, "Croma")).toBeNull();
  });

  it("names the purchase on the biggest spend when its description says it", async () => {
    seed();
    mockSqlite.exec(`UPDATE expenses SET description = 'Deposit for the new flat' WHERE id = 'e1';`);
    const r = await buildYearReview("u1", 2025, "2026-05-01");
    expect(r.biggestPurchase).toMatchObject({ item: "Deposit for the new flat", name: "Landlord" });
  });
});

describe("getReadyReviewFY", () => {
  it("offers last FY during the first 30 days of a new FY only", () => {
    expect(getReadyReviewFY(new Date(2026, 3, 1))).toBe(2025);
    expect(getReadyReviewFY(new Date(2026, 3, 30))).toBe(2025);
    expect(getReadyReviewFY(new Date(2026, 4, 1))).toBeNull();
    expect(getReadyReviewFY(new Date(2026, 2, 31))).toBeNull();
  });
});
