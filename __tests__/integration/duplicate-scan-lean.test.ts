import { DatabaseSync } from "node:sqlite";

/**
 * The duplicate scan compares only a few columns over six months of transactions, then reads
 * whole rows for the duplicates alone (services/duplicate-detection.ts). The cards still get the
 * whole transactions, and upcoming dues still show their due date.
 */
let mockDb: DatabaseSync;
const flat = (p: unknown[]) => (p.length === 1 && Array.isArray(p[0]) ? (p[0] as unknown[]) : p);
const mockQueries: string[] = [];
const mockAdapter = {
  execAsync: async (sql: string) => { mockDb.exec(sql); },
  runAsync: async (sql: string, ...p: unknown[]) => {
    const r = mockDb.prepare(sql).run(...(flat(p) as never[]));
    return { changes: Number(r.changes), lastInsertRowId: Number(r.lastInsertRowid) };
  },
  getAllAsync: async (sql: string, ...p: unknown[]) => {
    mockQueries.push(sql);
    return mockDb.prepare(sql).all(...(flat(p) as never[]));
  },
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
  })),
}));
jest.mock("../../database", () => ({ getDatabase: () => mockAdapter }));

import { runMigrations } from "../../database/migrations";
import { scanAllDuplicates } from "../../services/duplicate-detection";

const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const daysAgo = (n: number) => ymd(new Date(Date.now() - n * 86400000));

function tx(id: string, values: Record<string, unknown>) {
  const row = { id, user_id: "u", status: "approved", nature: "realized", source: "sms_auto", currency: "INR", ...values };
  const keys = Object.keys(row);
  mockDb.prepare(`INSERT INTO expenses (${keys.join(",")}) VALUES (${keys.map(() => "?").join(",")})`).run(...(Object.values(row) as never[]));
}

beforeEach(async () => {
  mockDb = new DatabaseSync(":memory:");
  await runMigrations(mockAdapter as never);
  mockKv.clear();
  mockDb.exec("INSERT INTO users (id, name) VALUES ('u', 'Me'); PRAGMA foreign_keys = OFF;");
  // The same card spend, read twice from two messages.
  tx("d1", { amount: 499, date: daysAgo(3), merchant_name: "Corner Cafe", raw_source_text: "Rs 499 spent on card 0000 at CORNER CAFE", payment_mode_id: "pm1" });
  tx("d2", { amount: 499, date: daysAgo(3), merchant_name: "CORNER CAFE", raw_source_text: "Spent Rs.499 at CORNER CAFE card 0000", payment_mode_id: "pm1" });
  // Two bills due on the same day.
  tx("f1", { amount: 1200, date: daysAgo(40), due_date: daysAgo(-5), nature: "forecast", merchant_name: "Power Co" });
  tx("f2", { amount: 1200, date: daysAgo(35), due_date: daysAgo(-5), nature: "forecast", merchant_name: "Power Co" });
  // Lots that aren't duplicates.
  for (let i = 0; i < 200; i++) tx(`n${i}`, { amount: 10 + i, date: daysAgo(i % 150), merchant_name: `Shop ${i}`, raw_source_text: "x".repeat(400) });
});

it("hands the cards whole transactions, and dues with their due date", async () => {
  const scan = await scanAllDuplicates("u");
  expect(scan.duplicateGroupCount).toBe(2);
  const spend = scan.groups.find((g) => g.expenses.some((e) => e.id === "d1"))!;
  expect(spend.expenses.map((e) => e.id).sort()).toEqual(["d1", "d2"]);
  expect(spend.expenses.every((e) => e.raw_source_text && e.payment_mode_id === "pm1")).toBe(true);
  const dues = scan.groups.find((g) => g.expenses.some((e) => e.id === "f1"))!;
  expect(dues.expenses.map((e) => e.date)).toEqual([daysAgo(-5), daysAgo(-5)]);
});

it("reads whole rows only for the duplicates", async () => {
  mockQueries.length = 0;
  await scanAllDuplicates("u");
  const wholeReads = mockQueries.filter((q) => /SELECT \* FROM expenses/.test(q));
  expect(wholeReads).toHaveLength(2);
  expect(wholeReads.every((q) => /WHERE id IN/.test(q))).toBe(true);
});
