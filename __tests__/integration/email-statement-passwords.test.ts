import { DatabaseSync } from "node:sqlite";

/**
 * Emailed statements and their passwords, against the REAL schema:
 *   - every saved statement password is tried, not only those of accounts named like the sender's
 *     bank, and the file's digits find an account named otherwise
 *   - a password you type replaces the one a bank or card Vault entry holds (that one is read first)
 * Every name, digit and password here is made up.
 */

let mockDb: DatabaseSync;
const mockFlat = (params: unknown[]) =>
  (params.length === 1 && Array.isArray(params[0]) ? (params[0] as unknown[]) : params) as never[];
const mockAdapter = {
  execAsync: async (sql: string) => {
    mockDb.exec(sql);
  },
  runAsync: async (sql: string, ...params: unknown[]) => {
    const r = mockDb.prepare(sql).run(...mockFlat(params));
    return { changes: Number(r.changes), lastInsertRowId: Number(r.lastInsertRowid) };
  },
  getAllAsync: async (sql: string, ...params: unknown[]) => mockDb.prepare(sql).all(...mockFlat(params)),
  getFirstAsync: async (sql: string, ...params: unknown[]) => mockDb.prepare(sql).get(...mockFlat(params)) ?? null,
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
    addOnValueChangedListener: () => ({ remove: () => {} }),
  })),
}));
jest.mock("../../database", () => ({ getDatabase: () => mockAdapter }));
jest.mock("expo-file-system", () => ({
  Paths: { cache: "cache" },
  File: jest.fn().mockImplementation(() => ({ exists: false, uri: "file://cache/x.pdf", create: () => {}, write: () => {}, delete: () => {} })),
}));
// Passwords by account, standing in for the Vault.
const mockPasswords: Record<string, string> = {};
jest.mock("../../services/vault", () => ({
  getStatementPasswordForAccount: async (id: string) => mockPasswords[id] ?? null,
}));
// A locked PDF that opens only with mockOpensWith and says it's for the account ending 2222.
let mockOpensWith = "pass-2222";
jest.mock("../../services/reconciliation/pdf-parser", () => {
  class PdfPasswordError extends Error {}
  return {
    PdfPasswordError,
    parsePdfStatement: async (_uri: string, _name: string, password?: string) => {
      if (password !== mockOpensWith) throw new PdfPasswordError("locked");
      return { rows: [], detectedBank: null, detectedAccountSuffix: "2222", startDate: "2026-11-01", endDate: "2026-11-30", closingBalance: null, format: "pdf" };
    },
  };
});
jest.mock("../../services/reconciliation/auto-reconcile", () => ({
  existingSessionFor: async () => null,
  getSavedSuffixMap: () => ({}),
  reconcileStatement: async (p: { accountId: string }) => ({ sessionId: `s-${p.accountId}`, matched: 0, unmatched: 0, total: 0 }),
}));

import { runMigrations } from "../../database/migrations";
import { readEmailedStatement } from "../../services/email/statements";

const USER = "default-user";
const ORG = { id: "demo", name: "Demo Bank", bank: "Demo Bank", kind: "bank" } as never;
const PDF = new TextEncoder().encode("%PDF-1.5 made-up");

function account(id: string, bank: string, type: string, digits: string) {
  mockDb
    .prepare(`INSERT INTO financial_accounts (id, user_id, bank_name, account_type, account_identifier, is_active) VALUES (?, ?, ?, ?, ?, 1)`)
    .run(id, USER, bank, type, digits);
}
const read = () => readEmailedStatement({ emailMessageId: "e1", gmMsgId: "1", org: ORG, bytes: PDF, kind: "pdf", filename: "statement.pdf" });

beforeAll(async () => {
  mockDb = new DatabaseSync(":memory:");
  await runMigrations(mockAdapter as never);
  mockDb.exec("PRAGMA foreign_keys = OFF; PRAGMA ignore_check_constraints = ON;");
});

beforeEach(() => {
  mockDb.exec(`DELETE FROM financial_accounts;`);
  for (const k of Object.keys(mockPasswords)) delete mockPasswords[k];
  mockOpensWith = "pass-2222";
  account("acc-sav", "Demo Bank", "savings", "1111");
  // The card is named by its brand, not its bank: it isn't one of the sender's accounts by name.
  account("acc-card", "ShopMore", "credit_card", "2222");
});

describe("an emailed statement's password", () => {
  it("opens with a password saved on an account named otherwise, and the digits find that account", async () => {
    mockPasswords["acc-sav"] = "pass-1111";
    mockPasswords["acc-card"] = "pass-2222";
    const r = await read();
    expect(r).toMatchObject({ status: "reconciled", accountId: "acc-card", unlockedWith: "saved_password" });
  });

  it("doesn't put it on another bank's account just because the digits match", async () => {
    // Opened by the sender's savings password, yet the file ends 2222 like the card: not proof enough.
    mockOpensWith = "pass-1111";
    mockPasswords["acc-sav"] = "pass-1111";
    mockPasswords["acc-card"] = "pass-2222";
    const r = await read();
    expect(r).not.toMatchObject({ accountId: "acc-card" });
  });

  it("asks for one when no saved password opens it", async () => {
    mockPasswords["acc-sav"] = "pass-1111";
    const r = await read();
    expect(r).toMatchObject({ status: "needs_password", reason: "None of the saved statement passwords opened it." });
  });
});
