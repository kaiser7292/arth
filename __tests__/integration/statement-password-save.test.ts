import { DatabaseSync } from "node:sqlite";

/**
 * Saving a statement password you typed for an emailed statement, against the REAL schema and Vault
 * (encryption stubbed): it replaces the password a bank or card entry holds, since that one is read
 * first, and otherwise gets its own entry. Every password here is made up.
 */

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
const mockSecure = new Map<string, string>();
jest.mock("expo-secure-store", () => ({
  setItemAsync: async (k: string, v: string) => void mockSecure.set(k, v),
  getItemAsync: async (k: string) => mockSecure.get(k) ?? null,
  deleteItemAsync: async (k: string) => void mockSecure.delete(k),
}));
jest.mock("react-native-aes-crypto", () => ({
  __esModule: true,
  default: {
    randomKey: async () => "k",
    encrypt: async (pt: string) => `enc:${pt}`,
    decrypt: async (ct: string) => ct.slice(4),
  },
}));
jest.mock("../../database", () => ({
  getDatabase: () => mockAdapter,
  initDatabase: async () => mockAdapter,
}));


import { runMigrations } from "../../database/migrations";
import { createVaultEntry, getStatementPasswordForAccount } from "../../services/vault";
import { saveStatementPassword } from "../../services/email/passwords";

beforeAll(async () => {
  mockDb = new DatabaseSync(":memory:");
  await runMigrations(mockAdapter as never);
  mockDb.exec("PRAGMA foreign_keys = OFF;");
});

beforeEach(() => {
  mockDb.exec(`DELETE FROM vault_entries;`);
});

describe("saveStatementPassword", () => {
  it("replaces the statement password a card entry holds", async () => {
    await createVaultEntry({ title: "Demo card", category: "card", login_method: "password", linked_account_id: "acc-card", username: "demo-user", notes: "made-up note", custom_fields_data: { statement_password: "old-pass", note: "kept" } });
    expect(await getStatementPasswordForAccount("acc-card")).toBe("old-pass");
    await saveStatementPassword("acc-card", "new-pass", "Demo card");
    expect(await getStatementPasswordForAccount("acc-card")).toBe("new-pass");
    // The rest of the entry is untouched: its login, note and account link.
    expect(mockDb.prepare(`SELECT username, notes, linked_account_id FROM vault_entries`).get()).toEqual({ username: "demo-user", notes: "made-up note", linked_account_id: "acc-card" });
    // No second entry that would never be read.
    expect((mockDb.prepare(`SELECT COUNT(*) AS n FROM vault_entries`).get() as { n: number }).n).toBe(1);
  });

  it("makes its own entry when no entry holds one, and replaces it next time", async () => {
    await saveStatementPassword("acc-sav", "first-pass", "Demo savings");
    await saveStatementPassword("acc-sav", "second-pass", "Demo savings");
    expect(await getStatementPasswordForAccount("acc-sav")).toBe("second-pass");
    // Replacing it kept its account link (it used to be blanked, so the password was never found).
    expect((mockDb.prepare(`SELECT linked_account_id FROM vault_entries`).get() as { linked_account_id: string }).linked_account_id).toBe("acc-sav");
  });
});
