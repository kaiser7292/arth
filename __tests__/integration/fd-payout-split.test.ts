import { DatabaseSync } from "node:sqlite";

/**
 * An FD's payout: the principal comes back as a transfer from the FD, only the interest is
 * income (splitFDPayout, repairFDPayoutSplits). Real SQLite, so the amounts, flags and the
 * undo path are checked for real. Made-up amounts.
 */
let mockSqlite: DatabaseSync;
let mockNextId = 0;

const mockAdapter = {
  runAsync: async (sql: string, ...params: unknown[]) => {
    mockSqlite.prepare(sql).run(...(params as never[]));
    return { changes: 0, lastInsertRowId: 0 };
  },
  getAllAsync: async (sql: string, ...params: unknown[]) => mockSqlite.prepare(sql).all(...(params as never[])) as never[],
  getFirstAsync: async (sql: string, ...params: unknown[]) =>
    (mockSqlite.prepare(sql).get(...(params as never[])) ?? null) as never,
  withTransactionAsync: async (fn: () => Promise<void>) => fn(),
};

jest.mock("../../database", () => ({ getDatabase: () => mockAdapter }));
jest.mock("../../services/settings", () => ({ bumpDataVersion: jest.fn() }));
jest.mock("../../utils/uuid", () => ({ generateUUID: () => `gen-${++mockNextId}` }));
jest.mock("../../services/demat-transfer", () => ({ reverseDematTransferSideEffectsInTxn: jest.fn() }));

import { deleteTransfer } from "../../services/account-transfer";
import {
  finaliseFDMaturityForExpenses,
  materialiseMaturedInvestments,
  repairFDPayoutSplits,
} from "../../services/investment-accounts";
import { MONEY_IN_FROM } from "../../services/money-in-sql";

function seed(principal: number, interest: number) {
  mockNextId = 0;
  mockSqlite = new DatabaseSync(":memory:");
  mockSqlite.exec(`
    CREATE TABLE financial_accounts (
      id TEXT PRIMARY KEY, user_id TEXT, is_active INTEGER DEFAULT 1, bank_name TEXT, account_label TEXT,
      closed_at TEXT, closed_note TEXT, updated_at TEXT, account_type TEXT
    );
    CREATE TABLE investment_products (
      id TEXT PRIMARY KEY, financial_account_id TEXT, source_account_id TEXT, status TEXT,
      updated_at TEXT, maturity_amount_override REAL, investment_bucket_id TEXT, instrument TEXT DEFAULT 'fd',
      valuation TEXT DEFAULT 'contract', principal REAL, interest_rate_pa REAL, interest_method TEXT,
      compounding_freq TEXT, start_date TEXT, maturity_date TEXT, renewal_mode TEXT NOT NULL DEFAULT 'none'
    );
    CREATE TABLE investment_schedule_entries (
      id TEXT PRIMARY KEY, product_id TEXT, event_num INTEGER, event_date TEXT, kind TEXT,
      principal_component REAL, interest_component REAL, status TEXT DEFAULT 'scheduled',
      linked_expense_id TEXT, linked_transfer_id TEXT
    );
    CREATE TABLE account_transfers (
      id TEXT PRIMARY KEY, user_id TEXT, from_account_id TEXT, to_account_id TEXT,
      amount REAL, description TEXT, date TEXT, linked_forecast_id TEXT, linked_expense_id TEXT,
      source TEXT, raw_source_text TEXT, source_sms_address TEXT, created_at TEXT, updated_at TEXT, deleted_at TEXT
    );
    CREATE TABLE expenses (
      id TEXT PRIMARY KEY, user_id TEXT, amount REAL, currency TEXT, description TEXT,
      account_id TEXT, date TEXT, nature TEXT, source TEXT, status TEXT, created_at TEXT, updated_at TEXT,
      deleted_at TEXT, credit_kind TEXT, linked_transfer_id TEXT, reclassified_as_transfer INTEGER DEFAULT 0,
      money_event TEXT, refund_of_expense_id TEXT
    );
    INSERT INTO financial_accounts (id, user_id, bank_name, account_label, account_type) VALUES ('fd-fa', 'u1', 'HDFC', 'HDFC FD', 'investment');
    INSERT INTO financial_accounts (id, user_id, bank_name, account_type) VALUES ('savings-fa', 'u1', 'HDFC', 'savings');
    INSERT INTO investment_products (id, financial_account_id, source_account_id, status)
      VALUES ('prod-1', 'fd-fa', 'savings-fa', 'active');
  `);
  mockSqlite
    .prepare(
      `INSERT INTO investment_schedule_entries (id, product_id, event_num, event_date, kind, principal_component, interest_component, status)
       VALUES ('se-1', 'prod-1', 1, '2020-01-01', 'maturity', ?, ?, 'scheduled');`,
    )
    .run(principal, interest);
}

const credit = (id: string, amount: number, status = "approved") =>
  mockSqlite
    .prepare(
      `INSERT INTO expenses (id, user_id, amount, account_id, date, nature, source, status)
       VALUES (?, 'u1', ?, 'savings-fa', '2020-01-01', 'credit', 'sms_auto', ?);`,
    )
    .run(id, amount, status);
const row = (id: string) =>
  mockSqlite.prepare("SELECT amount, credit_kind, linked_transfer_id, reclassified_as_transfer FROM expenses WHERE id = ?").get(id) as {
    amount: number;
    credit_kind: string | null;
    linked_transfer_id: string | null;
    reclassified_as_transfer: number;
  };
const transfers = () =>
  mockSqlite.prepare("SELECT id, from_account_id, to_account_id, amount FROM account_transfers WHERE deleted_at IS NULL").all() as {
    id: string;
    from_account_id: string;
    to_account_id: string;
    amount: number;
  }[];
const entryTransfer = () =>
  (mockSqlite.prepare("SELECT linked_transfer_id FROM investment_schedule_entries WHERE id = 'se-1'").get() as {
    linked_transfer_id: string | null;
  }).linked_transfer_id;
const moneyIn = () =>
  (mockSqlite.prepare(`SELECT COALESCE(SUM(e.amount), 0) AS total ${MONEY_IN_FROM}`).get("u1", "2020-01-01", "2020-01-31") as {
    total: number;
  }).total;
/** Savings balance change: credits that count plus transfers in. */
const savingsIn = () =>
  (mockSqlite
    .prepare("SELECT COALESCE(SUM(amount), 0) AS t FROM expenses WHERE account_id = 'savings-fa' AND deleted_at IS NULL AND (reclassified_as_transfer IS NULL OR reclassified_as_transfer = 0)")
    .get() as { t: number }).t +
  (mockSqlite.prepare("SELECT COALESCE(SUM(amount), 0) AS t FROM account_transfers WHERE to_account_id = 'savings-fa' AND deleted_at IS NULL").get() as {
    t: number;
  }).t;

describe("FD payout: principal is a transfer, interest is income", () => {
  it("one credit of principal + interest: 1L moves back as a transfer, 7,000 stays as interest", async () => {
    seed(100000, 7000);
    credit("payout", 107000);
    await materialiseMaturedInvestments("u1");

    expect(transfers()).toEqual([expect.objectContaining({ from_account_id: "fd-fa", to_account_id: "savings-fa", amount: 100000 })]);
    expect(row("payout")).toMatchObject({ amount: 7000, credit_kind: "interest", reclassified_as_transfer: 0 });
    expect(row("payout").linked_transfer_id).toBe(transfers()[0].id);
    expect(entryTransfer()).toBe(transfers()[0].id);
    expect(moneyIn()).toBe(7000);
    expect(savingsIn()).toBe(107000); // the bank's balance still rises by the full payout
  });

  it("Arth's own queued payout, approved by the user: split the same way", async () => {
    seed(100000, 7000);
    await materialiseMaturedInvestments("u1");
    const placeholder = (mockSqlite.prepare("SELECT linked_expense_id FROM investment_schedule_entries").get() as { linked_expense_id: string })
      .linked_expense_id;
    mockSqlite.prepare("UPDATE expenses SET status = 'approved' WHERE id = ?").run(placeholder);
    await finaliseFDMaturityForExpenses([placeholder]);
    expect(row(placeholder)).toMatchObject({ amount: 7000, credit_kind: "interest" });
    expect(moneyIn()).toBe(7000);
  });

  it("paid in two credits: the principal credit becomes the transfer, the other is interest", async () => {
    seed(100000, 7000);
    credit("principal", 100000);
    credit("interest", 7000);
    await materialiseMaturedInvestments("u1");

    expect(row("principal")).toMatchObject({ reclassified_as_transfer: 1 });
    expect(row("interest")).toMatchObject({ amount: 7000, credit_kind: "interest" });
    expect(transfers()).toEqual([expect.objectContaining({ amount: 100000 })]);
    expect(moneyIn()).toBe(7000);
    expect(savingsIn()).toBe(107000);
  });

  it("closed early for less than the principal: the whole payout is the transfer, no income", async () => {
    seed(100000, 7000);
    credit("payout", 98000);
    mockSqlite.exec("UPDATE investment_schedule_entries SET linked_expense_id = 'payout'");
    await finaliseFDMaturityForExpenses(["payout"]);

    expect(transfers()).toEqual([expect.objectContaining({ amount: 98000 })]);
    expect(row("payout").reclassified_as_transfer).toBe(1);
    expect(moneyIn()).toBe(0);
  });

  it("deleting the transfer puts the full payout back on the credit", async () => {
    seed(100000, 7000);
    credit("payout", 107000);
    await materialiseMaturedInvestments("u1");
    await deleteTransfer(transfers()[0].id);

    expect(row("payout")).toMatchObject({ amount: 107000, credit_kind: null, linked_transfer_id: null });
    expect(transfers()).toHaveLength(0);
  });
});

describe("repairFDPayoutSplits (FDs that matured before the fix)", () => {
  const maturedBefore = () => {
    seed(100000, 7000);
    credit("payout", 107000);
    mockSqlite.exec(`
      UPDATE investment_schedule_entries SET status = 'materialised', linked_expense_id = 'payout';
      UPDATE investment_products SET status = 'matured';
    `);
  };

  it("splits an old payout once", async () => {
    maturedBefore();
    expect(moneyIn()).toBe(107000);
    expect(await repairFDPayoutSplits("u1")).toBe(1);
    expect(moneyIn()).toBe(7000);
    expect(await repairFDPayoutSplits("u1")).toBe(0);
    expect(transfers()).toHaveLength(1);
  });

  it("never redoes a split the user undid", async () => {
    maturedBefore();
    await repairFDPayoutSplits("u1");
    await deleteTransfer(transfers()[0].id);
    expect(await repairFDPayoutSplits("u1")).toBe(0);
    expect(row("payout").amount).toBe(107000);
  });

  it("leaves a renewal's interest credit alone (a later term exists)", async () => {
    maturedBefore();
    mockSqlite.exec("UPDATE expenses SET amount = 7000 WHERE id = 'payout'");
    mockSqlite.exec(`
      INSERT INTO investment_schedule_entries (id, product_id, event_num, event_date, kind, principal_component, interest_component, status)
      VALUES ('se-2', 'prod-1', 2, '2021-01-01', 'maturity', 100000, 7000, 'scheduled');
    `);
    expect(await repairFDPayoutSplits("u1")).toBe(0);
    expect(row("payout").amount).toBe(7000);
  });
});

describe("splitFDPayout runs once", () => {
  it("two runs on the same FD make one transfer", async () => {
    seed(100000, 7000);
    credit("payout", 107000);
    mockSqlite.exec(`
      UPDATE investment_schedule_entries SET status = 'materialised', linked_expense_id = 'payout';
      UPDATE investment_products SET status = 'matured';
    `);
    const [a, b] = await Promise.all([repairFDPayoutSplits("u1"), repairFDPayoutSplits("u1")]);
    expect(a + b).toBe(1);
    expect(transfers()).toHaveLength(1);
    expect(row("payout").amount).toBe(7000);
  });
});
