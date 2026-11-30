import { DatabaseSync } from "node:sqlite";

/**
 * The head's corrections to a member's expense, applied on the member's phone
 * (services/household/edits.ts). Real schema, made-up data.
 */
let mockDb: DatabaseSync;
const flat = (p: unknown[]) => (p.length === 1 && Array.isArray(p[0]) ? (p[0] as unknown[]) : p);
const mockAdapter = {
  execAsync: async (sql: string) => { mockDb.exec(sql); },
  runAsync: async (sql: string, ...p: unknown[]) => {
    const r = mockDb.prepare(sql).run(...(flat(p) as never[]));
    return { changes: Number(r.changes), lastInsertRowId: Number(r.lastInsertRowid) };
  },
  getAllAsync: async (sql: string, ...p: unknown[]) => mockDb.prepare(sql).all(...(flat(p) as never[])),
  getFirstAsync: async (sql: string, ...p: unknown[]) => mockDb.prepare(sql).get(...(flat(p) as never[])) ?? null,
  withTransactionAsync: async (fn: () => Promise<void>) => { await fn(); },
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
    addOnValueChangedListener: () => ({ remove: () => {} }),
  })),
}));
jest.mock("../../database", () => ({ getDatabase: () => mockAdapter }));
jest.mock("../../services/household/sync", () => ({ requestSync: jest.fn() }));

import { runMigrations } from "../../database/migrations";
import { applyIncomingEdits, cleanChanges, undoHouseholdEdit } from "../../services/household/edits";

const U = "default-user";
const HH = "hh1";
const HEAD = "m-head";
const ME = "m-me";
const OTHER = "m-other";

function insert(table: string, row: Record<string, unknown>) {
  const keys = Object.keys(row);
  mockDb.prepare(`INSERT INTO ${table} (${keys.join(",")}) VALUES (${keys.map(() => "?").join(",")})`).run(...(Object.values(row) as never[]));
}

let n = 0;
function editItem(by: string, changes: unknown, at: number, extra: Record<string, unknown> = {}) {
  insert("household_items", {
    household_id: HH, id: `edit_ok:${++n}`, member_id: by, kind: "edit_ok",
    payload_json: JSON.stringify({ target: ME, itemId: "tx1", changes, at, ...extra }),
  });
}
const expense = () => mockDb.prepare("SELECT category_id, merchant_name, description, payment_mode_id FROM expenses WHERE id = 'e1'").get() as Record<string, string | null>;

beforeEach(async () => {
  mockDb = new DatabaseSync(":memory:");
  await runMigrations(mockAdapter as never);
  mockKv.clear();
  n = 0;
  mockDb.exec("PRAGMA foreign_keys = OFF");
  insert("users", { id: U, name: "Me" });
  insert("categories", { id: "c-shop", user_id: U, name: "Shopping" });
  insert("categories", { id: "c-groc", user_id: U, name: "Groceries" });
  insert("payment_modes", { id: "pm-upi", user_id: U, name: "UPI", type: "upi" });
  insert("payment_modes", { id: "pm-hdfc", user_id: U, name: "HDFC Credit Card", type: "credit_card" });
  insert("expenses", { id: "e1", user_id: U, amount: 1284, date: "2026-11-16", category_id: "c-shop", payment_mode_id: "pm-upi", merchant_name: "FRESH MART", description: null, status: "approved", nature: "realized", source: "sms_auto", currency: "INR" });
  insert("households", { id: HH, name: "Home", my_member_id: ME, role: "member", relay_url: "https://example.test", status: "active" });
  insert("household_members", { household_id: HH, id: HEAD, name: "Arjun", box_public: "x", sign_public: "x", role: "creator" });
  insert("household_members", { household_id: HH, id: ME, name: "Meera", box_public: "x", sign_public: "x", role: "member" });
  insert("household_members", { household_id: HH, id: OTHER, name: "Kabir", box_public: "x", sign_public: "x", role: "member" });
  insert("household_items", { household_id: HH, id: "tx1", member_id: ME, kind: "tx", local_ref: "e1" });
});

describe("the head's changes on the owner's phone", () => {
  it("applies category, merchant, note and payment mode once, and can be undone", async () => {
    editItem(HEAD, { category: "Groceries", merchant: "Fresh Mart", note: "Weekly vegetables", paymentMode: "hdfc credit card" }, 1);
    expect(await applyIncomingEdits()).toBe(1);
    expect(expense()).toEqual({ category_id: "c-groc", merchant_name: "Fresh Mart", description: "Weekly vegetables", payment_mode_id: "pm-hdfc" });
    expect(await applyIncomingEdits()).toBe(0); // already applied
    const history = mockDb.prepare("SELECT field_name FROM expense_edit_history WHERE expense_id = 'e1' ORDER BY field_name").all() as { field_name: string }[];
    expect(history.map((h) => h.field_name)).toEqual(["category_id", "description", "merchant_name", "payment_mode_id"]);
    // A head's correction must not teach a merchant alias for future SMS.
    expect((mockDb.prepare("SELECT COUNT(*) AS n FROM merchant_aliases").get() as { n: number }).n).toBe(0);

    const ev = mockDb.prepare("SELECT id FROM household_events WHERE type = 'edited'").get() as { id: string };
    expect(await undoHouseholdEdit(ev.id)).toBe(true);
    expect(await undoHouseholdEdit(ev.id)).toBe(false); // nothing left to undo
    expect(expense()).toEqual({ category_id: "c-shop", merchant_name: "FRESH MART", description: null, payment_mode_id: "pm-upi" });
  });

  it("a new category brings its needs/wants setting, as on the Edit form", async () => {
    mockDb.exec("UPDATE categories SET is_unavoidable = 0 WHERE id = 'c-shop'; UPDATE categories SET is_unavoidable = 1 WHERE id = 'c-groc'; UPDATE expenses SET is_right_spend = 0 WHERE id = 'e1'");
    editItem(HEAD, { category: "Groceries" }, 1);
    await applyIncomingEdits();
    expect((mockDb.prepare("SELECT is_right_spend FROM expenses WHERE id = 'e1'").get() as { is_right_spend: number }).is_right_spend).toBe(1);
  });

  it("undoing an older change leaves a later change to the same field", async () => {
    editItem(HEAD, { note: "A" }, 1);
    await applyIncomingEdits();
    editItem(HEAD, { note: "B" }, 2);
    await applyIncomingEdits();
    const first = (mockDb.prepare("SELECT id, payload_json FROM household_events WHERE type = 'edited'").all() as { id: string; payload_json: string }[]).find((e) => JSON.parse(e.payload_json).after.description === "A")!;
    await undoHouseholdEdit(first.id);
    expect(expense().description).toBe("B");
  });

  it("ignores a change written by anyone but the head", async () => {
    editItem(OTHER, { merchant: "Hacked" }, 1);
    expect(await applyIncomingEdits()).toBe(0);
    expect(expense().merchant_name).toBe("FRESH MART");
  });

  it("only takes a category or payment mode that matches exactly; never a guess", async () => {
    editItem(HEAD, { category: "Grocery", paymentMode: "SBI Credit Card" }, 1);
    await applyIncomingEdits();
    expect(expense()).toMatchObject({ category_id: "c-shop", payment_mode_id: "pm-upi" });
  });

  it("applies in the order the head made them, and a malformed one never blocks the rest", async () => {
    editItem(HEAD, { merchant: { not: "text" }, note: 42 }, 1);
    editItem(HEAD, { merchant: "Second" }, 3);
    editItem(HEAD, { merchant: "First" }, 2);
    await applyIncomingEdits();
    expect(expense().merchant_name).toBe("Second");
  });

  it("cleans what arrives: text only, trimmed and capped", () => {
    expect(cleanChanges({ merchant: "  Fresh Mart  ", note: 5, category: "x".repeat(200), paymentMode: null })).toEqual({ merchant: "Fresh Mart", category: "x".repeat(60), paymentMode: null });
  });
});
