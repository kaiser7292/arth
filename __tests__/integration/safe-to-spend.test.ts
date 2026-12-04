import { DatabaseSync } from "node:sqlite";

/** Safe to spend, on the REAL schema (every migration run). Made-up names and amounts; today is 18 Nov 2026. */

let mockDb: DatabaseSync;
const mockAdapter = {
  execAsync: async (sql: string) => { mockDb.exec(sql); },
  runAsync: async (sql: string, ...params: unknown[]) => {
    const r = mockDb.prepare(sql).run(...(params as never[]));
    return { changes: Number(r.changes), lastInsertRowId: Number(r.lastInsertRowid) };
  },
  getAllAsync: async (sql: string, ...params: unknown[]) => mockDb.prepare(sql).all(...(params as never[])),
  getFirstAsync: async (sql: string, ...params: unknown[]) => mockDb.prepare(sql).get(...(params as never[])) ?? null,
  withTransactionAsync: async (fn: () => Promise<void>) => {
    mockDb.exec("BEGIN");
    try { await fn(); mockDb.exec("COMMIT"); } catch (e) { mockDb.exec("ROLLBACK"); throw e; }
  },
};

const mockKv = new Map<string, unknown>();
jest.mock("react-native-mmkv", () => ({
  MMKV: jest.fn().mockImplementation(() => ({
    getBoolean: (k: string) => mockKv.get(k) as boolean | undefined,
    getNumber: (k: string) => mockKv.get(k) as number | undefined,
    getString: (k: string) => mockKv.get(k) as string | undefined,
    set: (k: string, v: unknown) => void mockKv.set(k, v),
    delete: (k: string) => void mockKv.delete(k),
    contains: (k: string) => mockKv.has(k),
    getAllKeys: () => [...mockKv.keys()],
  })),
}));
jest.mock("../../database", () => ({ getDatabase: () => mockAdapter, initDatabase: async () => mockAdapter }));

import { runMigrations } from "../../database/migrations";
import { fulfillReminder } from "../../services/recurring-rules";
import { createSalaryProfile } from "../../services/salary-profile";
import {
  addSafeSuggestion,
  dismissSafeSuggestion,
  getSafeToSpend,
  markSafeToSpendSeen,
  safeLine,
  safeTotals,
  setSafeBillOn,
  setSafeKeep,
  type SafeToSpend,
} from "../../services/safe-to-spend";

const U = "default_user";
const run = (sql: string, ...p: unknown[]) => mockDb.prepare(sql).run(...(p as never[]));
const day = (iso: string) => iso.slice(5);

let n = 0;
function spend(date: string, amount: number, merchant: string | null = null, extra: { account?: string; nature?: string; status?: string; creditKind?: string } = {}) {
  const id = `e${++n}`;
  run(
    `INSERT INTO expenses (id, user_id, amount, date, merchant_name, account_id, nature, status, credit_kind) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, U, amount, date, merchant, extra.account ?? null, extra.nature ?? "realized", extra.status ?? "approved", extra.creditKind ?? null,
  );
  return id;
}
function reminder(next: string, amount: number, merchant: string, frequency = "monthly", sourceDate = "2026-01-02") {
  const source = spend(sourceDate, amount, merchant);
  run(
    `INSERT INTO recurring_expense_rules (id, user_id, source_expense_id, frequency, start_date, next_due_date, amount) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    `r-${source}`, U, source, frequency, next, next, amount,
  );
  return source;
}
function due(date: string, amount: number, merchant: string, type = "expense", account: string | null = null) {
  const id = `e${++n}`;
  run(
    `INSERT INTO expenses (id, user_id, amount, date, due_date, nature, forecast_type, merchant_name, account_id, status) VALUES (?, ?, ?, '2026-11-15', ?, 'forecast', ?, ?, ?, 'approved')`,
    id, U, amount, date, type, merchant, account,
  );
  return id;
}
function account(id: string, type: string, balance: number, min = 0) {
  run(
    `INSERT INTO financial_accounts (id, user_id, account_identifier, bank_name, account_type, min_balance) VALUES (?, ?, ?, 'Sample Bank', ?, ?)`,
    id, U, id.padStart(4, "0"), type, min,
  );
  run(`INSERT INTO account_month_balances (id, account_id, month, opening_balance, is_manual_override) VALUES (?, ?, '2026-11', ?, 1)`, `b-${id}`, id, balance);
}
const salary = () =>
  createSalaryProfile({ financial_year: "2026", user_id: U, input_mode: "direct", computed_monthly_in_hand: 90000, salary_credit_day: 30, status: "complete" } as never);
const paidSalary = (date: string) => spend(date, 90000, "Employer", { nature: "credit", creditKind: "salary" });
const get = async () => (await getSafeToSpend(U)) as SafeToSpend;
const names = (d: SafeToSpend) => d.bills.map((b) => `${b.name} ${b.date}`);

const at = (iso: string) => jest.setSystemTime(new Date(`${iso}T10:00:00`));

beforeEach(async () => {
  jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate", "setTimeout", "setInterval", "clearTimeout", "clearInterval", "queueMicrotask", "performance"] as never });
  at("2026-11-18");
  n = 0;
  mockKv.clear();
  mockDb = new DatabaseSync(":memory:");
  await runMigrations(mockAdapter as never);
  run("INSERT OR IGNORE INTO users (id, name) VALUES (?, 'Test')", U);
});
afterEach(() => jest.useRealTimers());

describe("the sum", () => {
  it("is bank and wallets, less card dues, bills and what's kept aside, over the days to pay day", async () => {
    await salary();
    paidSalary("2026-10-30");
    account("1", "savings", 79250, 10000);
    account("2", "wallet", 3150);
    account("3", "credit_card", 21640);
    reminder("2026-11-20", 10000, "Index fund");
    reminder("2026-11-22", 1850, "Electricity");
    due("2026-11-25", 13525, "Car loan");
    reminder("2026-11-30", 8000, "Rent"); // pay day's own: it can go out before the salary comes in
    reminder("2026-12-01", 500, "Newspaper"); // the new salary pays it

    const d = await get();
    expect(d).toMatchObject({ kind: "salary", date: "2026-11-30", days: 12, inBank: 82400, owedOnCards: 21640, keep: 10000 });
    expect(names(d)).toEqual(["Index fund 2026-11-20", "Electricity 2026-11-22", "Car loan 2026-11-25", "Rent 2026-11-30"]);
    expect(safeTotals(d)).toEqual({ bills: 33375, left: 17385, perDay: 1448 });
  });

  it("is nothing without a bank or wallet", async () => {
    account("3", "credit_card", 500);
    expect(await getSafeToSpend(U)).toBeNull();
  });

  it("runs to the end of the month with no salary to expect", async () => {
    account("1", "savings", 13000);
    expect(await get()).toMatchObject({ kind: "month", date: "2026-11-30", days: 13 });
    expect(safeTotals(await get()).perDay).toBe(1000);
  });

  it("keeps back no more than an account holds", async () => {
    account("1", "savings", 2000, 10000);
    account("2", "savings", 30000);
    expect((await get()).keep).toBe(2000);
  });
});

describe("the bills", () => {
  beforeEach(() => account("1", "savings", 50000));

  it("counts a payment known twice once, but two equal payments twice", async () => {
    due("2026-11-25", 5000, "Fund A");
    reminder("2026-11-24", 5000, "My SIP");
    reminder("2026-11-25", 5000, "Other SIP");
    const d = await get();
    expect(d.bills).toHaveLength(2);
    expect(safeTotals(d).bills).toBe(10000);
  });

  it("leaves out a card bill and a reminder for it: what's owed on cards is already off", async () => {
    account("3", "credit_card", 8000);
    due("2026-11-25", 8000, "Sample card", "repayment", "3");
    reminder("2026-11-24", 8000, "Pay the card");
    const d = await get();
    expect(d.bills).toEqual([]);
    expect(d.owedOnCards).toBe(8000);
  });

  it("lists every cycle of a weekly reminder", async () => {
    reminder("2026-11-19", 300, "Cleaner", "weekly");
    expect(names(await get())).toEqual(["Cleaner 2026-11-19", "Cleaner 2026-11-26"]);
  });

  it("leaves out one already paid a little early", async () => {
    reminder("2026-11-20", 1850, "Electricity");
    spend("2026-11-17", 1920, "Electricity Board", { account: "1" });
    expect((await get()).bills).toEqual([]);
  });

  it("still counts one a few days overdue, not one long past", async () => {
    reminder("2026-11-14", 700, "Newspaper");
    reminder("2026-10-25", 900, "Gym");
    const d = await get();
    expect(names(d)).toEqual(["Newspaper 2026-11-14", "Gym 2026-11-25"]);
    expect(d.bills.map((b) => b.overdue)).toEqual([true, false]);
  });

  it("an unticked bill stays off for that cycle only", async () => {
    reminder("2026-11-19", 300, "Cleaner", "weekly");
    setSafeBillOn((await get()).bills[0].key, false);
    const d = await get();
    expect(d.bills.map((b) => b.on)).toEqual([false, true]);
    expect(safeTotals(d).bills).toBe(300);
    setSafeBillOn(d.bills[0].key, true);
    expect(safeTotals(await get()).bills).toBe(600);
  });

  it("is named as on the Reminders screen", async () => {
    const id = reminder("2026-11-20", 900, "Sample Pay app");
    run("UPDATE expenses SET description = 'Workshop power' WHERE id = ?", id);
    expect(names(await get())).toEqual(["Workshop power 2026-11-20"]);
  });

  it("a reminder for money coming in isn't a bill", async () => {
    const id = reminder("2026-11-20", 5000, "Tenant");
    run("UPDATE expenses SET nature = 'credit' WHERE id = ?", id);
    expect((await get()).bills).toEqual([]);
  });
});

describe("keeping money aside", () => {
  it("follows the minimum balances until an amount is picked, and again after", async () => {
    account("1", "savings", 50000, 5000);
    expect((await get()).keep).toBe(5000);
    setSafeKeep(0);
    expect(await get()).toMatchObject({ keep: 0, minimumKeep: 5000 });
    setSafeKeep(null);
    expect((await get()).keep).toBe(5000);
  });
});

describe("a payment that looks monthly", () => {
  beforeEach(() => {
    account("1", "savings", 50000);
    for (const m of ["07", "08", "09", "10"]) spend(`2026-${m}-26`, 1180, "Sample Broadband", { account: "1" });
  });

  it("is asked about, and adding it makes a reminder that counts", async () => {
    const s = (await get()).suggestion!;
    expect(s).toMatchObject({ name: "Sample Broadband", amount: 1180, date: "2026-11-26", times: 4 });
    await addSafeSuggestion(U, s);
    const d = await get();
    expect(d.suggestion).toBeNull();
    expect(names(d)).toEqual(["Sample Broadband 2026-11-26"]);
  });

  it("isn't asked about again after No", async () => {
    dismissSafeSuggestion((await get()).suggestion!.merchant);
    expect((await get()).suggestion).toBeNull();
  });

  it("isn't asked about when it has a reminder, or this month's is paid", async () => {
    spend("2026-11-12", 1180, "Sample Broadband", { account: "1" });
    expect((await get()).suggestion).toBeNull();
    run("DELETE FROM expenses WHERE date = '2026-11-12'");
    reminder("2026-12-26", 1180, "Sample Broadband");
    expect((await get()).suggestion).toBeNull();
  });

  it("a shop visited often isn't a bill", async () => {
    run("DELETE FROM expenses");
    for (const m of ["08", "09", "10"]) for (const d of ["05", "26"]) spend(`2026-${m}-${d}`, 500, "Sample Grocer");
    expect((await get()).suggestion).toBeNull();
  });
});

describe("already paid", () => {
  beforeEach(() => account("1", "savings", 50000));

  it("a payment the bank announced is gone once paid, even if nothing closed it", async () => {
    due("2026-11-17", 13525, "Sample Finance");
    expect(names(await get())).toEqual(["Sample Finance 2026-11-17"]);
    spend("2026-11-17", 13525, "SAMPLE FINANCE LTD");
    expect(names(await get())).toEqual([]);
  });

  const match = (forecast: string, payment: string) => run("UPDATE expenses SET matched_forecast_id = ? WHERE id = ?", forecast, payment);

  it("is told by the match when the payment has no name, never against the name", async () => {
    const id = due("2026-11-17", 5000, "Index fund");
    match(id, spend("2026-11-14", 5000, "Some person"));
    expect((await get()).bills).toHaveLength(1);
    match(id, spend("2026-11-17", 5000));
    expect((await get()).bills).toHaveLength(0);
  });

  it("two equal payments close both, though both were matched to the first", async () => {
    const first = due("2026-11-17", 5000, "Index fund");
    due("2026-11-17", 5000, "Index fund");
    match(first, spend("2026-11-17", 5000, "Index fund"));
    match(first, spend("2026-11-17", 5000, "Index fund"));
    expect((await get()).bills).toHaveLength(0);
  });

  it("marking one of two equal ones paid leaves the other", async () => {
    const first = due("2026-11-17", 5000, "Index fund");
    due("2026-11-17", 5000, "Index fund");
    match(first, spend("2026-11-17", 5000, "Index fund"));
    run("UPDATE expenses SET status = 'rejected' WHERE id = ?", first);
    expect((await get()).bills).toHaveLength(1);
  });

  it("a paid one doesn't hide someone else's reminder for as much", async () => {
    due("2026-11-17", 5000, "Index fund");
    spend("2026-11-17", 5000, "Index fund");
    reminder("2026-11-19", 5000, "Gold scheme");
    expect(names(await get())).toEqual(["Gold scheme 2026-11-19"]);
  });

  it("one payment closes one of two equal ones, and someone else's payment closes none", async () => {
    due("2026-11-17", 5000, "Index fund");
    due("2026-11-17", 5000, "Index fund");
    spend("2026-11-17", 5000, "Grocery shop");
    expect((await get()).bills).toHaveLength(2);
    spend("2026-11-17", 5000, "Index fund");
    expect((await get()).bills).toHaveLength(1);
  });

  it("one payment pays one reminder, the closest amount, when several go to one name", async () => {
    reminder("2026-11-18", 860, "Sample Pay app");
    reminder("2026-11-21", 820, "Sample Pay app");
    spend("2026-11-18", 865, "Sample Pay app");
    expect(names(await get())).toEqual(["Sample Pay app 2026-11-21"]);
    spend("2026-11-18", 815, "Sample Pay app");
    expect(names(await get())).toEqual([]);
  });

  it("a payment already linked to its reminder, or that set one, pays no other", async () => {
    const power = `r-${reminder("2026-12-18", 820, "Sample Pay app")}`;
    reminder("2026-12-17", 820, "Sample Pay app", "monthly", "2026-11-17");
    reminder("2026-11-21", 820, "Sample Pay app");
    run("UPDATE expenses SET fulfills_rule_id = ? WHERE id = ?", power, spend("2026-11-18", 820, "Sample Pay app"));
    expect(names(await get())).toEqual(["Sample Pay app 2026-11-21"]);
  });

  it("linked to a reminder that was a month behind, it still pays this month's", async () => {
    const rule = `r-${reminder("2026-10-17", 18000, "Rent")}`;
    await fulfillReminder(rule, spend("2026-11-17", 18000, "Rent"));
    expect(mockDb.prepare("SELECT next_due_date AS d FROM recurring_expense_rules WHERE id = ?").get(rule)).toEqual({ d: "2026-11-17" });
    expect(names(await get())).toEqual([]);
  });

  it("linked in time, it doesn't pay the next one too", async () => {
    const rule = `r-${reminder("2026-11-17", 300, "Cleaner", "weekly")}`;
    await fulfillReminder(rule, spend("2026-11-17", 300, "Cleaner"));
    expect(names(await get())).toEqual(["Cleaner 2026-11-24"]);
  });

  it("one announced payment, paid, leaves the second of two equal reminders", async () => {
    due("2026-11-17", 5000, "Index fund");
    reminder("2026-11-17", 5000, "Index fund");
    reminder("2026-11-17", 5000, "Index fund");
    spend("2026-11-17", 5000, "Index fund");
    expect((await get()).bills).toHaveLength(1);
  });

  it("a reminder paid by money moved to another account is paid", async () => {
    reminder("2026-11-17", 10000, "Index fund");
    run("UPDATE expenses SET reclassified_as_transfer = 1 WHERE id = ?", spend("2026-11-17", 10000, "Index fund"));
    expect(names(await get())).toEqual([]);
  });
});

describe("owed on cards", () => {
  beforeEach(() => account("1", "savings", 50000));

  it("carries over on the first open of a new month, before anything started it", async () => {
    account("3", "credit_card", 0);
    spend("2026-11-10", 21640, "Shop", { account: "3" });
    at("2026-12-01");
    expect((await get()).owedOnCards).toBe(21640);
  });

  it("one payment for two cards of a bank counts for both", async () => {
    account("3", "credit_card", 10000);
    account("4", "credit_card", -10000);
    expect((await get()).owedOnCards).toBe(0);
  });
});

describe("salary", () => {
  beforeEach(async () => {
    await salary();
    account("1", "savings", 9600);
  });

  it("late: there's no date to count to, so it's the total", async () => {
    paidSalary("2026-09-30");
    at("2026-11-03");
    run("INSERT INTO account_month_balances (id, account_id, month, opening_balance, is_manual_override) VALUES ('x', '1', '2026-10', 9600, 1)");
    const d = await get();
    expect(d).toMatchObject({ kind: "late", date: "2026-10-30", days: null });
    expect(safeLine({ ...d, seen: true, stale: false }, day)).toMatchObject({ label: "Salary is late, to last until then", amount: 9600, aDay: false });
  });

  it("never seen by Arth isn't late, just next month's", async () => {
    at("2026-11-03");
    expect(await get()).toMatchObject({ kind: "salary", date: "2026-11-30" });
  });

  it("once it's in, the count starts again to the next one", async () => {
    paidSalary("2026-10-30");
    paidSalary("2026-11-30");
    at("2026-12-01");
    expect(await get()).toMatchObject({ kind: "salary", date: "2026-12-30", days: 29 });
  });

  it("paid the month after: early April still waits for March's", async () => {
    run("UPDATE salary_profiles SET salary_credit_day = 7, salary_month_offset = -1");
    spend("2027-03-07", 90000, "Employer", { nature: "credit", creditKind: "salary" });
    at("2027-04-02");
    expect(await get()).toMatchObject({ kind: "salary", date: "2027-04-07", days: 5 });
  });
});

describe("the line on Home", () => {
  const base: SafeToSpend = {
    kind: "salary", date: "2026-11-30", days: 12, inBank: 24000, owedOnCards: 0, bills: [], keep: 0, minimumKeep: 0,
    suggestion: null, budgetPerDay: null, usualDay: 0, waitingForReview: 0, stale: false, seen: true,
  };
  const bill = { key: "k", name: "Rent", date: "2026-11-20", amount: 30000, overdue: false, on: true };

  it.each([
    ["an ordinary day", {}, { label: "Safe to spend until 11-30", amount: 2000, aDay: true, tone: "success" }],
    ["tight", { usualDay: 5000 }, { amount: 2000, tone: "warning" }],
    ["short", { bills: [bill] }, { label: "Short before salary, 11-30", amount: 6000, aDay: false, tone: "danger" }],
    ["the last days, as a total", { days: 2 }, { amount: 24000, aDay: false }],
    ["no salary", { kind: "month" }, { label: "Safe to spend this month" }],
    ["old balances", { stale: true }, { ask: "balances" }],
    ["first time", { seen: false, bills: [bill] }, { ask: "bills", value: "Check your 1 bill" }],
  ] as [string, Partial<SafeToSpend>, object][])("%s", (_name, change, expected) => {
    expect(safeLine({ ...base, ...change }, day)).toMatchObject(expected);
  });

  it("shows a figure once the bills have been looked at", async () => {
    account("1", "savings", 13000);
    spend("2026-11-17", 1, null);
    expect((await get()).seen).toBe(false);
    markSafeToSpendSeen();
    expect(await get()).toMatchObject({ seen: true, stale: false });
  });
});

describe("the rest", () => {
  it("gives the budget's own daily figure, and counts what's waiting for review", async () => {
    account("1", "savings", 50000);
    run("INSERT INTO categories (id, user_id, name) VALUES ('food-x', ?, 'Sample food')", U);
    run("INSERT INTO budgets (id, user_id, category_id, month, amount) VALUES ('bud', ?, 'food-x', '2026-11', 15000)", U);
    spend("2026-11-10", 2000, "Sample Cafe", { account: "1" });
    spend("2026-11-17", 400, "Sample Cafe", { account: "1", status: "pending_review" });
    expect(await get()).toMatchObject({ budgetPerDay: 1000, waitingForReview: 1 });
  });
});
