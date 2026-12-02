import { DatabaseSync } from "node:sqlite";

/** The recycle bin's bulk actions against the real schema: they touch what's listed and nothing else. */

let mockDb: DatabaseSync;
const mockAdapter = {
  execAsync: async (sql: string) => { mockDb.exec(sql); },
  runAsync: async (sql: string, ...params: unknown[]) => {
    const flat = params.length === 1 && Array.isArray(params[0]) ? (params[0] as unknown[]) : params;
    const r = mockDb.prepare(sql).run(...(flat as never[]));
    return { changes: Number(r.changes), lastInsertRowId: Number(r.lastInsertRowid) };
  },
  getAllAsync: async (sql: string, ...params: unknown[]) => {
    const flat = params.length === 1 && Array.isArray(params[0]) ? (params[0] as unknown[]) : params;
    return mockDb.prepare(sql).all(...(flat as never[]));
  },
  getFirstAsync: async (sql: string, ...params: unknown[]) => {
    const flat = params.length === 1 && Array.isArray(params[0]) ? (params[0] as unknown[]) : params;
    return mockDb.prepare(sql).get(...(flat as never[])) ?? null;
  },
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
jest.mock("../../database", () => ({
  getDatabase: () => mockAdapter,
  initDatabase: async () => mockAdapter,
}));

import { runMigrations } from "../../database/migrations";
import {
  getDeletedExpenses,
  getRejectedExpenses,
  permanentlyDeleteExpense,
  permanentlyDeleteExpenses,
  rejectExpense,
  rejectExpenses,
  restoreExpenses,
} from "../../services/expense-crud";
import { deleteSplitExpense } from "../../services/expense-splits";
import { hardDeleteAccount } from "../../services/financial-account";
import { deleteAllSmsRecords, deleteSmsRecord } from "../../services/sms/sms-parser";
import { getOtherBinItems, removeBinItem } from "../../services/recycle-bin";

const USER = "default_user";
const GONE = "2026-10-01 10:00:00";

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

const tx = (id: string, values: Record<string, unknown> = {}) =>
  insert("expenses", { id, user_id: USER, date: "2026-09-15", amount: 100, status: "approved", nature: "realized", source: "manual", currency: "INR", ...values });
const ids = (rows: { id: string }[]) => rows.map((r) => r.id).sort();
const exists = (id: string) => mockDb.prepare("SELECT 1 FROM expenses WHERE id = ?").get(id) != null;
const deletedAt = (id: string) => (mockDb.prepare("SELECT deleted_at FROM expenses WHERE id = ?").get(id) as { deleted_at: string | null }).deleted_at;

beforeEach(async () => {
  mockKv.clear();
  mockDb = new DatabaseSync(":memory:");
  await runMigrations(mockAdapter as never);
  // A missing owner would hide a foreign-key failure: deleting its rows lowers SQLite's count.
  insert("users", { id: USER, name: "Sample" });
});

describe("recycle bin", () => {
  it("lists deleted debits and credits together", async () => {
    tx("out", { deleted_at: GONE });
    tx("in", { deleted_at: GONE, nature: "credit" });
    tx("live");
    expect(ids(await getDeletedExpenses(USER))).toEqual(["in", "out"]);
  });

  it("lists rejected credits, and never a paid bill", async () => {
    tx("out", { status: "rejected" });
    tx("in", { status: "rejected", nature: "credit" });
    tx("paidBill", { status: "rejected", nature: "forecast" });
    expect(ids(await getRejectedExpenses(USER))).toEqual(["in", "out"]);
  });

  it("restores only the ones asked for", async () => {
    tx("a", { deleted_at: GONE });
    tx("b", { deleted_at: GONE, nature: "credit" });
    expect(await restoreExpenses(["a"])).toBe(1);
    expect(deletedAt("a")).toBeNull();
    expect(deletedAt("b")).toBe(GONE);
  });

  it("marks a loan EMI paid again when several are restored at once", async () => {
    tx("emi", { deleted_at: GONE });
    tx("other", { deleted_at: GONE });
    insert("loan_schedule_entries", { id: "s1", loan_account_id: "loan", status: "scheduled" });
    insert("expense_loan_links", { id: "l1", expense_id: "emi", loan_account_id: "loan", link_kind: "emi", schedule_entry_id: "s1" });
    await restoreExpenses(["emi", "other"]);
    expect(mockDb.prepare("SELECT status, linked_expense_id AS e FROM loan_schedule_entries WHERE id = 's1'").get()).toEqual({ status: "paid", e: "emi" });
  });

  it("deletes forever only what's asked for, and never a live transaction", async () => {
    tx("a", { deleted_at: GONE });
    tx("b", { deleted_at: GONE, nature: "credit" });
    tx("live");
    expect(await permanentlyDeleteExpenses(["a", "live"])).toBe(1);
    expect([exists("a"), exists("b"), exists("live")]).toEqual([false, true, true]);
  });

  it("deletes a transaction a statement line was matched to, along with the rest", async () => {
    tx("matched", { deleted_at: GONE });
    tx("plain", { deleted_at: GONE });
    insert("reconciliation_sessions", { id: "r1" });
    insert("reconciliation_items", { id: "i1", session_id: "r1", matched_expense_id: "matched" });
    expect(await permanentlyDeleteExpenses(["matched", "plain"])).toBe(2);
    expect(mockDb.prepare("SELECT matched_expense_id AS e FROM reconciliation_items").get()).toEqual({ e: null });
  });

  describe("split with several people", () => {
    const split = (id: string, values: Record<string, unknown> = {}) => {
      tx(id, values);
      for (const p of ["p1", "p2"]) {
        insert("hisaab_entries", { id: `${id}-${p}`, hisaab_person_id: p, amount: 30, type: "debit", linked_expense_id: id });
        insert("expense_splits", { id: `${id}-s-${p}`, expense_id: id, hisaab_person_id: p, hisaab_entry_id: `${id}-${p}` });
      }
    };
    const left = () =>
      (mockDb.prepare("SELECT (SELECT COUNT(*) FROM hisaab_entries) + (SELECT COUNT(*) FROM expense_splits) AS n").get() as { n: number }).n;
    beforeEach(() => {
      for (const p of ["p1", "p2"]) insert("hisaab_persons", { id: p, owner_user_id: USER, name: p });
    });

    it("is deleted forever along with the rest, or on its own", async () => {
      split("s", { deleted_at: GONE });
      split("alone", { deleted_at: GONE });
      tx("plain", { deleted_at: GONE });
      expect(await permanentlyDeleteExpenses(["s", "plain"])).toBe(2);
      await permanentlyDeleteExpense("alone");
      expect([exists("s"), exists("alone"), left()]).toEqual([false, false, 0]);
    });

    it("can be rejected, one or several, and deleted", async () => {
      split("a", { status: "pending_review" });
      split("b", { status: "pending_review" });
      split("c");
      await rejectExpense("a");
      await rejectExpenses(["b"]);
      await deleteSplitExpense("c");
      expect(ids(await getRejectedExpenses(USER))).toEqual(["a", "b"]);
      expect(left()).toBe(0);
    });

    it("goes with its scanned message, and so does one matched to a statement line", async () => {
      split("s", { source: "sms_auto" });
      tx("t", { source: "sms_auto" });
      tx("typed");
      insert("reconciliation_sessions", { id: "r1" });
      insert("reconciliation_items", { id: "i1", session_id: "r1", matched_expense_id: "t" });
      const sms = (id: string, expense_id: string | null) =>
        insert("pending_sms", { id, user_id: USER, sms_id: id, address: "AX-SAMPLE", body: "Sample", sms_date: 1, status: "processed", expense_id });
      sms("m1", "s");
      sms("m2", "t");
      sms("m3", null);
      await deleteSmsRecord("m1");
      expect([exists("s"), exists("t"), left()]).toEqual([false, true, 0]);
      expect(await deleteAllSmsRecords(USER)).toBe(2);
      expect([exists("t"), exists("typed")]).toEqual([false, true]);
      expect(mockDb.prepare("SELECT COUNT(*) AS n FROM pending_sms").get()).toEqual({ n: 0 });
    });
  });

  it("leaves an account alone that came back while the question was on screen", async () => {
    insert("financial_accounts", { id: "acc", user_id: USER, account_identifier: "0000", bank_name: "Sample", account_type: "savings", is_active: 1 });
    tx("a", { account_id: "acc" });
    expect(await hardDeleteAccount("acc")).toBe(false);
    expect(mockDb.prepare("SELECT account_id AS a FROM expenses WHERE id = 'a'").get()).toEqual({ a: "acc" });
    mockDb.exec("UPDATE financial_accounts SET is_active = 0");
    expect(await hardDeleteAccount("acc")).toBe(true);
  });

  it("keeps a category a deleted transaction still uses, without an error", async () => {
    insert("categories", { id: "c1", user_id: USER, name: "Old hobby", is_active: 0 });
    tx("a", { deleted_at: GONE, category_id: "c1" });
    const [item] = await getOtherBinItems(USER);
    expect(await removeBinItem(item)).toBe(false);
    await permanentlyDeleteExpenses(["a"]);
    expect(await removeBinItem(item)).toBe(true);
  });

  it("handles more than one statement's worth", async () => {
    const many = Array.from({ length: 620 }, (_, i) => `m${i}`);
    for (const id of many) tx(id, { deleted_at: GONE });
    expect(await restoreExpenses(many)).toBe(620);
    expect(await getDeletedExpenses(USER)).toEqual([]);
  });

  it("puts everything else in one list, messages last and with nothing to restore", async () => {
    insert("categories", { id: "c1", user_id: USER, name: "Old hobby", is_active: 0 });
    insert("pending_sms", { id: "m1", user_id: USER, sms_id: "1", address: "AX-SAMPLE", body: "Sample", sms_date: 1, status: "ignored" });
    const list = await getOtherBinItems(USER);
    expect(list[0]).toMatchObject({ type: "category", title: "Old hobby" });
    expect(list[list.length - 1]).toMatchObject({ type: "message", hasTransaction: false });
    expect(list[list.length - 1].restore).toBeUndefined();
    await list[0].restore!();
    expect((await getOtherBinItems(USER)).some((i) => i.type === "category")).toBe(false);
  });
});
