import { DatabaseSync } from "node:sqlite";

/**
 * Merchant analytics adds spending up per merchant in the database (services/spending-insights.ts).
 * It must give what handing every transaction over and adding up in analyzeMerchants did: same
 * merchants, totals, counts, averages, latest dates and categories, in the same order.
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
import { effectiveAmountSql } from "../../services/expense-effective-amount";
import { getMerchantAnalytics } from "../../services/spending-insights";
import { analyzeMerchants, type ExpenseRecord } from "../../utils/spending-insights";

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

/** The way it used to be done: every transaction read, then analyzeMerchants. */
async function merchantsTheOldWay(startDate: string, endDate: string, limit: number) {
  const rows = mockDb.prepare(
    `SELECT id, ${effectiveAmountSql("expenses")} as amount, description, merchant_name, date, category_id, payment_mode_id
     FROM expenses
     WHERE user_id = ? AND status = 'approved' AND nature = 'realized' AND deleted_at IS NULL
       AND date >= ? AND date <= ?
       AND NOT EXISTS (SELECT 1 FROM expense_investment_links l WHERE l.expense_id = expenses.id) AND COALESCE(expenses.money_event, '') NOT IN ('fd_open', 'sip', 'investment', 'self_transfer') AND (expenses.reclassified_as_transfer IS NULL OR expenses.reclassified_as_transfer = 0)
       AND NOT EXISTS (SELECT 1 FROM expense_loan_links ll WHERE ll.expense_id = expenses.id)
     ORDER BY date DESC;`,
  ).all(USER, startDate, endDate) as { id: string; amount: number; description: string | null; merchant_name: string | null; date: string; category_id: string | null; payment_mode_id: string | null }[];
  const expenses: ExpenseRecord[] = rows.filter((r) => r.amount > 0).map((r) => ({
    id: r.id, amount: r.amount, description: r.description, merchantName: r.merchant_name, date: r.date, categoryId: r.category_id, paymentModeId: r.payment_mode_id,
  }));
  return analyzeMerchants(expenses, limit);
}

beforeEach(async () => {
  mockDb = new DatabaseSync(":memory:");
  await runMigrations(mockAdapter as never);
  mockKv.clear();
  seq = 0;
  insert("users", { id: USER });
  insert("financial_accounts", { id: "bank", user_id: USER, account_type: "savings", bank_name: "Bank", account_identifier: "1111" });
  for (const c of ["food", "travel", "home"]) insert("categories", { id: c, user_id: USER, name: c });
  insert("investment_buckets", { id: "b1", user_id: USER, name: "Index", annual_target: 60000 });

  // The same shop written several ways; the latest one decides the category.
  tx("2026-03-01", { amount: 250, merchant_name: "Corner Cafe", category_id: "food" });
  tx("2026-03-09", { amount: 180.5, merchant_name: "CORNER CAFE", category_id: "food" });
  tx("2026-03-20", { amount: 99.99, merchant_name: "  corner cafe ", category_id: "travel" });
  // A bigger shop over many days.
  for (let d = 1; d <= 28; d++) tx(`2026-03-${String(d).padStart(2, "0")}`, { amount: 120 + d, merchant_name: d % 2 ? "Grocer" : "grocer", category_id: d < 20 ? "food" : "home" });
  // No name, a blank name and a name that is only spaces.
  tx("2026-03-05", { amount: 40, merchant_name: null, category_id: "food" });
  tx("2026-03-06", { amount: 60, merchant_name: "", category_id: "home" });
  tx("2026-03-07", { amount: 70, merchant_name: "   ", category_id: "home" });
  // Fully refunded: counts for nothing; partly refunded: counts the rest.
  const shoes = tx("2026-03-10", { amount: 2000, merchant_name: "Shoe Shop", category_id: "travel" });
  tx("2026-03-12", { nature: "credit", amount: 2000, account_id: "bank", refund_of_expense_id: shoes });
  const bag = tx("2026-03-11", { amount: 1500, merchant_name: "Shoe Shop", category_id: "travel" });
  tx("2026-03-13", { nature: "credit", amount: 500, account_id: "bank", refund_of_expense_id: bag });
  // Not spending.
  const sip = tx("2026-03-14", { amount: 5000, merchant_name: "Fund House", money_event: "sip" });
  insert("expense_investment_links", { id: "l1", expense_id: sip, investment_bucket_id: "b1", contribution_amount: 5000 });
  tx("2026-03-15", { amount: 900, merchant_name: "Own Account", money_event: "self_transfer" });
  tx("2026-03-16", { amount: 700, merchant_name: "Grocer", reclassified_as_transfer: 1 });
  tx("2026-03-17", { amount: 300, merchant_name: "Grocer", status: "pending_review" });
  tx("2026-03-18", { amount: 300, merchant_name: "Grocer", deleted_at: "2026-03-19" });
  // Outside the range.
  tx("2026-02-28", { amount: 999, merchant_name: "Corner Cafe", category_id: "home" });
  tx("2026-04-01", { amount: 999, merchant_name: "Grocer", category_id: "travel" });
  // Many small shops, so the limit cuts.
  for (let i = 0; i < 30; i++) tx(`2026-03-${String(1 + (i % 28)).padStart(2, "0")}`, { amount: 10 + i, merchant_name: `Stall ${i}`, category_id: "food" });
});

describe("merchant analytics added up in the database", () => {
  it("gives the same merchants, figures and order as adding up every transaction", async () => {
    for (const limit of [5, 20, 1000]) {
      expect(await getMerchantAnalytics(USER, "2026-03-01", "2026-03-31", limit)).toEqual(await merchantsTheOldWay("2026-03-01", "2026-03-31", limit));
    }
  });

  it("merges names that differ in case and spaces, and the latest transaction sets the category", async () => {
    const all = await getMerchantAnalytics(USER, "2026-03-01", "2026-03-31", 1000);
    expect(all.find((m) => m.merchant === "corner cafe")).toMatchObject({ transactionCount: 3, totalSpent: 530.49, lastDate: "2026-03-20", categoryId: "travel" });
    expect(all.find((m) => m.merchant === "unknown")).toMatchObject({ transactionCount: 2, totalSpent: 100 });
    expect(all.find((m) => m.merchant === "shoe shop")).toMatchObject({ transactionCount: 1, totalSpent: 1000 });
    expect(all.find((m) => m.merchant === "fund house" || m.merchant === "own account")).toBeUndefined();
  });

  it("an empty range is an empty list", async () => {
    expect(await getMerchantAnalytics(USER, "2025-01-01", "2025-01-31", 20)).toEqual([]);
  });
});
