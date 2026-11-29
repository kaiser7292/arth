import { DatabaseSync } from "node:sqlite";

/**
 * Cash flow adds up a run of months in a dozen queries (services/cash-flow.ts). It must give exactly
 * what working each month out with My Month did, the way cash flow used to: this builds a year of
 * varied made-up data and compares every figure, month by month.
 */

let mockDb: DatabaseSync;
const flat = (params: unknown[]) => (params.length === 1 && Array.isArray(params[0]) ? (params[0] as unknown[]) : params);
const mockAdapter = {
  execAsync: async (sql: string) => { mockDb.exec(sql); },
  runAsync: async (sql: string, ...params: unknown[]) => {
    const r = mockDb.prepare(sql).run(...(flat(params) as never[]));
    return { changes: Number(r.changes), lastInsertRowId: Number(r.lastInsertRowid) };
  },
  getAllAsync: async (sql: string, ...params: unknown[]) => mockDb.prepare(sql).all(...(flat(params) as never[])),
  getFirstAsync: async (sql: string, ...params: unknown[]) => mockDb.prepare(sql).get(...(flat(params) as never[])) ?? null,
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
import { getCashFlow, monthsBetween, type CashFlow } from "../../services/cash-flow";
import { getMyMonth } from "../../services/my-month";
import { investmentReturns } from "../../services/reports/year-review";
import { createSalaryProfile } from "../../services/salary-profile";

const USER = "default_user";

function insert(table: string, values: Record<string, unknown>) {
  const cols = mockDb.prepare(`PRAGMA table_info(${table})`).all() as { name: string; type: string; notnull: number; dflt_value: unknown; pk: number }[];
  const row: Record<string, unknown> = { ...values };
  for (const c of cols) {
    if (c.notnull && c.dflt_value == null && !c.pk && !(c.name in row)) row[c.name] = c.type.toUpperCase().includes("INT") || c.type.toUpperCase() === "REAL" ? 0 : "x";
  }
  const keys = Object.keys(row);
  mockDb.exec("PRAGMA foreign_keys = OFF");
  mockDb.prepare(`INSERT INTO ${table} (${keys.join(",")}) VALUES (${keys.map(() => "?").join(",")})`).run(...(keys.map((k) => row[k]) as never[]));
  mockDb.exec("PRAGMA foreign_keys = ON");
}

let seq = 0;
function tx(date: string, values: Record<string, unknown>): string {
  const id = `e${++seq}`;
  insert("expenses", { id, user_id: USER, date, status: "approved", nature: "realized", source: "manual", currency: "INR", ...values });
  return id;
}

/** Cash flow worked out the old way: My Month for each month, one after another. */
async function cashFlowMonthByMonth(startMonth: string, endMonth: string): Promise<CashFlow> {
  const flow = {
    months: [] as CashFlow["months"], cameIn: 0, income: 0, otherIn: 0, repaid: 0, wentOut: 0, invested: 0, investedGross: 0,
    investedBack: 0, fromInvestments: 0, spent: 0, adjusted: 0, adjustedIn: 0, forOthers: 0, left: 0,
    categories: [] as CashFlow["categories"], waitingForReview: 0, incomeStillDue: false,
  };
  const categories = new Map<string, CashFlow["categories"][number]>();
  for (const month of monthsBetween(startMonth, endMonth)) {
    const d = await getMyMonth(USER, month);
    const back = await investmentReturns(USER, `${month}-01`, `${month}-31`);
    const netInvested = d.savedTotal - back;
    const cameIn = d.moneyIn + d.people.repaid + Math.max(0, -netInvested);
    const wentOut = Math.max(0, netInvested) + d.spent + d.people.billsShare + d.adjustedOut;
    flow.months.push({ month, cameIn, wentOut, left: cameIn - wentOut });
    flow.cameIn += cameIn;
    flow.income += d.salary;
    flow.otherIn += d.otherIncome;
    flow.repaid += d.people.repaid;
    flow.wentOut += wentOut;
    flow.invested += Math.max(0, netInvested);
    flow.investedGross += d.savedTotal;
    flow.investedBack += back;
    flow.fromInvestments += Math.max(0, -netInvested);
    flow.spent += d.spent;
    flow.adjusted += d.adjustedOut;
    flow.adjustedIn += d.adjustedIn;
    flow.forOthers += d.people.billsShare;
    flow.waitingForReview += d.waitingForReview;
    flow.incomeStillDue = d.salaryDue != null;
    for (const c of d.categories) {
      const key = c.categoryId ?? "none";
      const seen = categories.get(key);
      if (seen) seen.total += c.total;
      else categories.set(key, { ...c });
    }
  }
  flow.left = flow.cameIn - flow.wentOut;
  flow.categories = [...categories.values()].sort((a, b) => b.total - a.total);
  return flow;
}

const round = (v: unknown): unknown =>
  typeof v === "number" ? Math.round(v * 100) / 100 : Array.isArray(v) ? v.map(round) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, round(x)])) : v;

beforeEach(async () => {
  mockDb = new DatabaseSync(":memory:");
  await runMigrations(mockAdapter as never);
  mockKv.clear();
  seq = 0;
  insert("users", { id: USER });
  insert("financial_accounts", { id: "bank", user_id: USER, account_type: "savings", bank_name: "Bank", account_identifier: "1111" });
  insert("financial_accounts", { id: "wallet", user_id: USER, account_type: "wallet", bank_name: "Wallet", account_identifier: "4444" });
  insert("financial_accounts", { id: "card", user_id: USER, account_type: "credit_card", bank_name: "Bank", account_identifier: "2222" });
  insert("financial_accounts", { id: "demat", user_id: USER, account_type: "demat", bank_name: "Broker", account_identifier: "3333" });
  for (const c of ["food", "rent", "travel", "bills"]) insert("categories", { id: c, user_id: USER, name: c[0].toUpperCase() + c.slice(1) });
  insert("investment_buckets", { id: "b1", user_id: USER, name: "Index", annual_target: 60000 });
  insert("hisaab_persons", { id: "p1", name: "Friend" });
});

/** A year of made-up money: every kind of row cash flow and My Month treat differently. */
async function seedYear() {
  // The salary of each month arrives on the 30th of the month before (counted for the next month).
  await createSalaryProfile({ financial_year: "2026", user_id: USER, input_mode: "direct", computed_monthly_in_hand: 85000, salary_credit_day: 30, salary_month_offset: 1, status: "complete" } as never);
  const months = monthsBetween("2026-01", "2026-12");
  months.forEach((m, i) => {
    tx(`${m}-28`, { nature: "credit", credit_kind: "salary", amount: 85000 + i * 100, account_id: "bank" });
    tx(`${m}-05`, { nature: "credit", credit_kind: "interest", amount: 300 + i, account_id: "bank" });
    tx(`${m}-06`, { nature: "credit", credit_kind: "refund", amount: 200, account_id: "bank" }); // not money in
    tx(`${m}-07`, { nature: "credit", amount: 900, account_id: "card" }); // a card payment, not money in
    tx(`${m}-08`, { amount: 18000, category_id: "rent", account_id: "bank" });
    tx(`${m}-09`, { amount: 1234.56 + i, category_id: "food", account_id: "card" });
    tx(`${m}-10`, { amount: 0.004, category_id: "bills" }); // under half a paisa: My Month leaves it out
    if (i % 2 === 0) tx(`${m}-11`, { amount: 4000, category_id: null }); // uncategorised
    const shoes = tx(`${m}-12`, { amount: 2000, category_id: "travel" });
    tx(`${m}-13`, { nature: "credit", amount: 500, account_id: "bank", refund_of_expense_id: shoes });
    tx(`${m}-14`, { amount: 10000, money_event: "fd_open" });
    tx(`${m}-15`, { amount: 3000, money_event: "sip" });
    const linked = tx(`${m}-16`, { amount: 5000, money_event: "sip" });
    insert("expense_investment_links", { id: `l${i}`, expense_id: linked, investment_bucket_id: "b1", contribution_amount: 5000 });
    const partly = tx(`${m}-17`, { amount: 8000, category_id: "food" }); // part linked to a goal, the rest spent
    insert("expense_investment_links", { id: `lp${i}`, expense_id: partly, investment_bucket_id: "b1", contribution_amount: 3000 });
    insert("account_transfers", { id: `to${i}`, from_account_id: "bank", to_account_id: "demat", amount: 2000, date: `${m}-18`, user_id: USER });
    if (i % 3 === 0) insert("account_transfers", { id: `back${i}`, from_account_id: "demat", to_account_id: "bank", amount: 50000, date: `${m}-19`, user_id: USER });
    if (i % 4 === 1) tx(`${m}-20`, { nature: "credit", amount: 7000, account_id: "bank", money_event: "investment_withdrawal" });
    tx(`${m}-21`, { amount: 600, split_original_amount: 1200, category_id: "food", account_id: "bank" }); // a bill split with a friend
    tx(`${m}-21`, { amount: 400, split_original_amount: 1000, category_id: "food", household_ref: "hh:1" }); // household: not "for others"
    const repaid = tx(`${m}-22`, { nature: "credit", amount: 600, account_id: "bank" });
    insert("hisaab_entries", { id: `h${i}`, hisaab_person_id: "p1", amount: 600, date: `${m}-22`, type: "settlement", linked_expense_id: repaid });
    tx(`${m}-23`, { nature: "ledger_adjustment", amount: 150, account_id: "bank", description: "[Balance Adjustment +] Interest the SMS missed" });
    tx(`${m}-23`, { nature: "ledger_adjustment", amount: 80, account_id: "wallet", description: "[Balance Adjustment -] Cash spent" });
    tx(`${m}-24`, { nature: "ledger_adjustment", amount: 90, account_id: "card", description: "[Balance Adjustment +] Fee" });
    tx(`${m}-25`, { amount: 777, category_id: "food", status: "pending_review" });
    tx(`${m}-26`, { amount: 300, category_id: "food", deleted_at: "2026-12-01" });
    tx(`${m}-27`, { amount: 1500, category_id: "travel", reclassified_as_transfer: 1 });
    tx(`${m}-27`, { amount: 2500, money_event: "self_transfer" });
  });
}

describe("cash flow in one pass", () => {
  it("matches My Month worked out month by month, for a whole year", async () => {
    await seedYear();
    const batched = await getCashFlow(USER, "2026-01", "2026-12", "2026-12");
    const reference = await cashFlowMonthByMonth("2026-01", "2026-12");
    expect(round(batched)).toEqual(round(reference));
    // The data really exercises every line.
    expect(batched.repaid).toBeGreaterThan(0);
    expect(batched.forOthers).toBeGreaterThan(0);
    expect(batched.adjusted).toBeGreaterThan(0);
    expect(batched.adjustedIn).toBeGreaterThan(0);
    expect(batched.fromInvestments).toBeGreaterThan(0);
    expect(batched.waitingForReview).toBe(12);
    expect(batched.categories.map((c) => c.name)).toContain("Uncategorized");
  });

  it("matches for a short run, one month, and a run starting mid-year", async () => {
    await seedYear();
    for (const [a, b] of [["2026-06", "2026-11"], ["2026-03", "2026-03"], ["2025-12", "2026-02"]]) {
      expect(round(await getCashFlow(USER, a, b, "2026-12"))).toEqual(round(await cashFlowMonthByMonth(a, b)));
    }
  });

  it("an empty period is all zeros, and months that haven't happened are left out", async () => {
    expect((await getCashFlow(USER, "2026-05", "2026-04", "2026-12")).months).toEqual([]);
    await seedYear();
    const flow = await getCashFlow(USER, "2026-11", "2027-03", "2026-12");
    expect(flow.months.map((m) => m.month)).toEqual(["2026-11", "2026-12"]);
  });
});
