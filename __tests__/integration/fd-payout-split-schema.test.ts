import { DatabaseSync } from "node:sqlite";

/**
 * The FD payout split against the REAL schema with foreign keys on. 5.2.9 and 5.3.0 stamped the
 * schedule entry with a transfer that didn't exist yet: the database refused, the error was only
 * logged, and no FD was ever split. fd-payout-split.test.ts builds its own tables without foreign
 * keys, so it couldn't see that. Made-up amounts.
 */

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
import { deleteTransfer } from "../../services/account-transfer";
import { finaliseFDMaturityForExpenses, repairFDPayoutSplits } from "../../services/investment-accounts";

const USER = "default_user";

/** An FD of 1,00,000 whose payout credit is approved; `entry` is how far the schedule had got. */
function seed(payout: number, entry: "scheduled" | "materialised") {
  const run = (sql: string, ...p: unknown[]) => mockDb.prepare(sql).run(...(p as never[]));
  run("INSERT OR IGNORE INTO users (id, name) VALUES (?, 'Sample')", USER);
  for (const [id, type] of [["fd", "investment"], ["bank", "savings"]]) {
    run("INSERT INTO financial_accounts (id, user_id, account_identifier, bank_name, account_type) VALUES (?, ?, ?, 'Sample Bank', ?)", id, USER, `no-${id}`, type);
  }
  run(
    `INSERT INTO investment_products (id, financial_account_id, instrument, valuation, principal, start_date, source_account_id, status)
     VALUES ('p', 'fd', 'fd', 'contract', 100000, '2025-01-01', 'bank', ?)`,
    entry === "materialised" ? "matured" : "active",
  );
  run(
    `INSERT INTO expenses (id, user_id, amount, date, nature, source, status, account_id)
     VALUES ('credit', ?, ?, '2026-01-01', 'credit', 'sms_auto', 'approved', 'bank')`,
    USER,
    payout,
  );
  run(
    `INSERT INTO investment_schedule_entries (id, product_id, event_num, event_date, kind, principal_component, interest_component, status, linked_expense_id)
     VALUES ('e', 'p', 1, '2026-01-01', 'maturity', 100000, 7000, ?, 'credit')`,
    entry,
  );
}

const credit = () =>
  mockDb.prepare("SELECT amount, credit_kind AS kind, COALESCE(reclassified_as_transfer, 0) AS moved FROM expenses WHERE id = 'credit'").get();
const transfers = () =>
  mockDb.prepare("SELECT id, from_account_id AS f, to_account_id AS t, amount FROM account_transfers WHERE deleted_at IS NULL").all() as { id: string; f: string; t: string; amount: number }[];
const stamped = () => (mockDb.prepare("SELECT linked_transfer_id AS t FROM investment_schedule_entries WHERE id = 'e'").get() as { t: string | null }).t;

beforeEach(async () => {
  mockKv.clear();
  mockDb = new DatabaseSync(":memory:");
  await runMigrations(mockAdapter as never);
  mockDb.exec("PRAGMA foreign_keys = ON");
});

describe("FD payout split on the real schema", () => {
  it("splits a payout as it's approved", async () => {
    seed(107000, "scheduled");
    await finaliseFDMaturityForExpenses(["credit"]);
    expect(transfers()).toEqual([{ id: stamped(), f: "fd", t: "bank", amount: 100000 }]);
    expect(credit()).toEqual({ amount: 7000, kind: "interest", moved: 0 });
  });

  it("moves the whole payout when there's no interest in it", async () => {
    seed(98000, "scheduled");
    await finaliseFDMaturityForExpenses(["credit"]);
    expect(transfers()).toEqual([{ id: stamped(), f: "fd", t: "bank", amount: 98000 }]);
    expect(credit()).toMatchObject({ moved: 1 });
  });

  it("corrects an FD that already matured, once, and leaves an undone one alone", async () => {
    seed(107000, "materialised");
    expect(await Promise.all([repairFDPayoutSplits(USER), repairFDPayoutSplits(USER)])).toEqual(expect.arrayContaining([0, 1]));
    expect(transfers()).toHaveLength(1);
    expect(credit()).toMatchObject({ amount: 7000 });
    await deleteTransfer(transfers()[0].id);
    expect(credit()).toMatchObject({ amount: 107000 });
    expect(await repairFDPayoutSplits(USER)).toBe(0);
  });
});
