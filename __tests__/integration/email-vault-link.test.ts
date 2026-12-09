import { DatabaseSync } from "node:sqlite";

/** "Save in Vault" for the Bank emails app password, on the real schema. Made-up address and password. */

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
jest.mock("../../database", () => ({ getDatabase: () => mockAdapter }));

import { runMigrations } from "../../database/migrations";
import {
  getVaultedAppPassword,
  hasVaultCopy,
  removeAppPasswordFromVault,
  saveAppPasswordToVault,
} from "../../services/email/vault-link";
import { updateVaultEntry } from "../../services/vault";

const ADDRESS = "demo.bank.inbox@example.com";
const rows = () => mockDb.prepare(`SELECT id, title, email, notes, password_enc, deleted_at FROM vault_entries`).all() as Record<string, string | null>[];

beforeAll(async () => {
  mockDb = new DatabaseSync(":memory:");
  await runMigrations(mockAdapter as never);
});

beforeEach(() => {
  mockDb.exec("DELETE FROM vault_entries");
  mockKv.clear();
});

describe("Save in Vault", () => {
  it("saves an encrypted copy under Email, and reads it back for the same address only", async () => {
    await saveAppPasswordToVault(" Demo.Bank.Inbox@example.com ", "abcd efgh ijkl mnop");
    const [row] = rows();
    expect(row).toMatchObject({ email: ADDRESS, title: "Bank emails inbox (Arth)" });
    expect(row.password_enc).not.toBe("abcdefghijklmnop");
    expect(await getVaultedAppPassword(ADDRESS)).toBe("abcdefghijklmnop");
    expect(await getVaultedAppPassword("someone.else@example.com")).toBeNull();
    expect(await hasVaultCopy(ADDRESS)).toBe(true);
  });

  it("updates the same entry with a new password and keeps your own edits", async () => {
    await saveAppPasswordToVault(ADDRESS, "aaaabbbbccccdddd");
    const id = rows()[0].id!;
    await updateVaultEntry(id, { title: "My bank inbox", notes: "my note", email: ADDRESS });
    await saveAppPasswordToVault(ADDRESS, "eeeeffffgggghhhh");
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({ id, title: "My bank inbox", notes: "my note" });
    expect(await getVaultedAppPassword(ADDRESS)).toBe("eeeeffffgggghhhh");
  });

  it("finds the entry after a restore, when this phone never saved its id", async () => {
    await saveAppPasswordToVault(ADDRESS, "aaaabbbbccccdddd");
    mockKv.clear();
    expect(await getVaultedAppPassword(ADDRESS)).toBe("aaaabbbbccccdddd");
    await saveAppPasswordToVault(ADDRESS, "eeeeffffgggghhhh");
    expect(rows()).toHaveLength(1);
  });

  it("never touches another inbox's entry", async () => {
    await saveAppPasswordToVault(ADDRESS, "aaaabbbbccccdddd");
    const other = "second.inbox@example.com";
    expect(await getVaultedAppPassword(other)).toBeNull();
    expect(await removeAppPasswordFromVault(other)).toBe(false);
    expect(rows()).toHaveLength(1);
    await saveAppPasswordToVault(other, "eeeeffffgggghhhh");
    expect(rows()).toHaveLength(2);
    expect(await getVaultedAppPassword(ADDRESS)).toBe("aaaabbbbccccdddd");
  });

  it("deletes the copy for good on removal, so later backups don't hold it", async () => {
    await saveAppPasswordToVault(ADDRESS, "aaaabbbbccccdddd");
    expect(await removeAppPasswordFromVault(ADDRESS)).toBe(true);
    expect(rows()).toHaveLength(0);
    expect(await getVaultedAppPassword(ADDRESS)).toBeNull();
    expect(await removeAppPasswordFromVault(ADDRESS)).toBe(false);
  });
});
