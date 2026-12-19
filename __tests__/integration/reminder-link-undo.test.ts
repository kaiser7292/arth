import { DatabaseSync } from "node:sqlite";

/**
 * Undo on a payment linked to a reminder puts back what the link changed: the category and
 * description it copied and the split it applied, unless the user has changed them since.
 */
let mockDb: DatabaseSync;
let mockNextId = 0;
const flat = (params: unknown[]) => (params.length === 1 && Array.isArray(params[0]) ? (params[0] as unknown[]) : params);
const mockAdapter = {
  execAsync: async (sql: string) => {
    mockDb.exec(sql);
  },
  runAsync: async (sql: string, ...params: unknown[]) => {
    const r = mockDb.prepare(sql).run(...(flat(params) as never[]));
    return { changes: Number(r.changes), lastInsertRowId: Number(r.lastInsertRowid) };
  },
  getAllAsync: async (sql: string, ...params: unknown[]) => mockDb.prepare(sql).all(...(flat(params) as never[])),
  getFirstAsync: async (sql: string, ...params: unknown[]) => mockDb.prepare(sql).get(...(flat(params) as never[])) ?? null,
  withTransactionAsync: async (fn: () => Promise<void>) => fn(),
};

jest.mock("react-native-mmkv", () => ({
  MMKV: jest.fn().mockImplementation(() => ({
    getBoolean: () => undefined,
    getNumber: () => undefined,
    getString: () => undefined,
    set: () => {},
    delete: () => {},
    getAllKeys: () => [],
    contains: () => false,
  })),
}));
jest.mock("../../database", () => ({ getDatabase: () => mockAdapter }));
jest.mock("../../utils/uuid", () => ({ generateUUID: () => `gen-${++mockNextId}` }));

import { runMigrations } from "../../database/migrations";
import { seedDefaultUser } from "../../database/seed";
import { DEFAULT_USER_ID } from "../../constants/app";
import { createCategory } from "../../services/category";
import { splitExistingExpense } from "../../services/expense-splits";
import { fulfillReminder, unfulfillReminder } from "../../services/recurring-rules";

const U = DEFAULT_USER_ID;
let rent: string;
let misc: string;
let food: string;

type Row = { category_id: string | null; description: string | null; amount: number; split_hisaab_entry_id: string | null; fulfills_rule_id: string | null; status: string };
const row = (id: string) =>
  mockDb.prepare("SELECT category_id, description, amount, split_hisaab_entry_id, fulfills_rule_id, status FROM expenses WHERE id = ?").get(id) as Row;
const hisaabCount = () => (mockDb.prepare("SELECT COUNT(*) AS n FROM hisaab_entries").get() as { n: number }).n;

function addExpense(id: string, amount: number, categoryId: string | null, description: string | null, status = "approved") {
  mockDb
    .prepare(
      `INSERT INTO expenses (id, user_id, amount, currency, description, merchant_name, category_id, date, transaction_time, source, status, nature)
       VALUES (?, ?, ?, 'INR', ?, 'Landlord', ?, '2099-11-01', '10:00:00', 'manual', ?, 'realized')`,
    )
    .run(id, U, amount, description, categoryId, status);
}

beforeEach(async () => {
  mockNextId = 0;
  mockDb = new DatabaseSync(":memory:");
  await runMigrations(mockAdapter as never);
  await seedDefaultUser(mockAdapter as never);
  rent = await createCategory({ user_id: U, name: "Rent" });
  misc = await createCategory({ user_id: U, name: "Misc" });
  food = await createCategory({ user_id: U, name: "Food" });
  mockDb.prepare("INSERT INTO hisaab_persons (id, owner_user_id, name) VALUES ('p1', ?, 'Riya')").run(U);
  // The reminder's own payment: Rent, a note, half of it Riya's.
  addExpense("src", 20000, rent, "Flat rent");
  await splitExistingExpense("src", { personId: "p1", paidBy: "me", splitMode: "percentage", percentage: 50 });
  mockDb
    .prepare(
      `INSERT INTO recurring_expense_rules (id, user_id, source_expense_id, frequency, start_date, next_due_date, amount, is_active)
       VALUES ('r', ?, 'src', 'monthly', '2099-11-01', '2099-12-01', 20000, 1)`,
    )
    .run(U);
});

it("linking copies the reminder's category, note and split; Undo puts all of it back", async () => {
  addExpense("pay", 20000, misc, null, "pending_review");
  const entriesBefore = hisaabCount();
  await fulfillReminder("r", "pay");
  const linked = row("pay");
  expect(linked).toMatchObject({ category_id: rent, description: "Flat rent", fulfills_rule_id: "r", status: "approved" });
  expect(linked.split_hisaab_entry_id).not.toBeNull();
  expect(linked.amount).toBe(10000);
  expect(hisaabCount()).toBe(entriesBefore + 1);

  await unfulfillReminder("pay", { revert: true });
  expect(row("pay")).toMatchObject({
    category_id: misc,
    description: null,
    amount: 20000,
    split_hisaab_entry_id: null,
    fulfills_rule_id: null,
    status: "approved",
  });
  expect(hisaabCount()).toBe(entriesBefore);
  const due = mockDb.prepare("SELECT next_due_date AS d FROM recurring_expense_rules WHERE id = 'r'").get() as { d: string };
  expect(due.d).toBe("2099-12-01");
});

it("keeps what the user changed after linking", async () => {
  addExpense("pay", 20000, misc, null);
  await fulfillReminder("r", "pay");
  mockDb.prepare("UPDATE expenses SET category_id = ? WHERE id = 'pay'").run(food);
  await unfulfillReminder("pay", { revert: true });
  expect(row("pay")).toMatchObject({ category_id: food, description: null, amount: 20000, split_hisaab_entry_id: null });
});

it("a split the payment already had is left alone", async () => {
  addExpense("pay", 20000, misc, null);
  await splitExistingExpense("pay", { personId: "p1", paidBy: "me", splitMode: "percentage", percentage: 75 });
  const own = row("pay").split_hisaab_entry_id;
  await fulfillReminder("r", "pay");
  await unfulfillReminder("pay", { revert: true });
  expect(row("pay").split_hisaab_entry_id).toBe(own);
});

it("dropping the link because the payment changed keeps everything", async () => {
  addExpense("pay", 20000, misc, null);
  await fulfillReminder("r", "pay");
  await unfulfillReminder("pay");
  expect(row("pay")).toMatchObject({ category_id: rent, description: "Flat rent", amount: 10000, fulfills_rule_id: null });
});
