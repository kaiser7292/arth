import { DatabaseSync } from "node:sqlite";

/**
 * The Groww check end to end, on the REAL schema: what is saved by itself, what waits for a tap, and what never changes.
 * All names and figures are made up.
 */
let mockDb: DatabaseSync;
const mockStore = new Map<string, unknown>();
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
jest.mock("../../database", () => ({ getDatabase: () => mockAdapter }));
jest.mock("react-native-mmkv", () => ({
  MMKV: jest.fn().mockImplementation(() => ({
    getBoolean: (k: string) => mockStore.get(k), getNumber: (k: string) => mockStore.get(k), getString: (k: string) => mockStore.get(k),
    set: (k: string, v: unknown) => { mockStore.set(k, v); }, delete: (k: string) => { mockStore.delete(k); }, getAllKeys: () => [...mockStore.keys()], contains: (k: string) => mockStore.has(k),
  })),
}));

let mockSyncing: string[] = [];
jest.mock("../../services/broker-sync", () => ({ ...jest.requireActual("../../services/broker-sync"), getConnectedBrokers: async () => mockSyncing }));
let mockStatus = "ready";
let mockReply: (request: string) => Promise<string | null>;
jest.mock("../../modules/arth-viveka", () => ({ askHoldings: (r: string) => mockReply(r), openViveka: jest.fn(), vivekaStatus: () => mockStatus }));
jest.mock("expo-crypto", () => ({ randomUUID: () => require("node:crypto").randomUUID() }));

import { runMigrations } from "../../database/migrations";
import { getAllLinkedAccounts } from "../../services/broker-link";
import { findLinkedAccountByKiteUserId, getDematAccountsForPicker } from "../../services/kite-connect";
import { getLastSyncRun, syncAllBrokers } from "../../services/broker-sync";
import { getSyncAccounts } from "../../services/investment-sync-review";
import { getHoldingsForAccount } from "../../services/demat-holdings";
import { applyCheck, checkUnderWay, checkWithViveka, getCachedGrowwHoldings, dismissSeen, growwFills, lastCheck, markSeen, linkGroww, stopViveka } from "../../services/viveka-link";

const U = "default-user";
const share = (k: Record<string, unknown> = {}) => ({ symbol: "AAA", name: "Aaa Ltd", qty: 50, avg: 50, price: 81, prev: 80, price_date: "2026-07-01", ...k });
const says = (k: Record<string, unknown> = {}) => {
  mockReply = async (request) => JSON.stringify({ version: 1, broker: "groww", request, file_to: "2026-06-30", added_buys: 0, added_sells: 0, holdings: [share()], cash: { amount: 820, date: "2026-07-01", estimate: false }, ...k });
};
const values = () => ({
  shares: mockDb.prepare("SELECT portfolio_value v, source FROM demat_portfolio_snapshots WHERE account_id='g' ORDER BY snapshot_date").all().map((r) => ({ ...r })),
  cash: mockDb.prepare("SELECT fund_value v, source FROM demat_fund_snapshots WHERE account_id='g' ORDER BY snapshot_date").all().map((r) => ({ ...r })),
});

beforeEach(async () => {
  mockStore.clear();
  mockDb = new DatabaseSync(":memory:");
  await runMigrations(mockAdapter as never);
  mockDb.exec(`
    INSERT OR IGNORE INTO users (id, name) VALUES ('${U}', 'Me');
    INSERT INTO financial_accounts (id, user_id, account_identifier, bank_name, account_label, account_type)
      VALUES ('g', '${U}', 'G1', 'Groww', 'Groww', 'demat'), ('z', '${U}', 'Z1', 'Zerodha', 'Zerodha', 'demat');
    INSERT INTO demat_portfolio_snapshots (id, account_id, snapshot_date, portfolio_value) VALUES ('p', 'g', '2026-01-01', 4000);
    INSERT INTO demat_fund_snapshots (id, account_id, snapshot_date, fund_value) VALUES ('f', 'g', '2026-01-01', 700);
  `);
  stopViveka();
  mockSyncing = ["kite"];
  mockStatus = "ready";
  await linkGroww("g");
  says();
});

it("waits for a tap the first time, then saves matching checks by itself", async () => {
  const before = values();
  const first = await checkWithViveka("g");
  expect([first.first, first.saved, first.differences.map((d) => d.kind)]).toEqual([true, false, ["total", "cash"]]);
  expect(values()).toEqual(before);
  expect(getCachedGrowwHoldings()).toBeNull();

  expect((await applyCheck(first)).saved).toBe(true);
  expect([values().shares.at(-1), values().cash.at(-1)]).toEqual([{ v: 4050, source: "broker" }, { v: 820, source: "broker" }]);
  const shown = getHoldingsForAccount("g")[0];
  expect([shown.broker, shown.brokerLabel, shown.rows.length, shown.invested]).toEqual(["groww", "Groww", 1, 2500]);

  says({ holdings: [share({ price: 90 })] });
  expect((await checkWithViveka("g")).saved).toBe(true);
  expect(values().shares.at(-1)!.v).toBe(4500);
  expect(values().shares).toHaveLength(2); // one row a day
});

it("changes nothing while a difference is unanswered, or when Viveka fails", async () => {
  await applyCheck(await checkWithViveka("g"));
  const before = [values(), getCachedGrowwHoldings()];
  says({ holdings: [share({ qty: 10 })] });
  const r = await checkWithViveka("g");
  expect([r.saved, r.differences.length]).toEqual([false, 1]);
  says({ holdings: [] });
  expect((await checkWithViveka("g")).saved).toBe(false);
  mockReply = async () => JSON.stringify({ error: "busy" });
  expect((await checkWithViveka("g")).error).toBe("busy");
  mockReply = async () => { throw new Error("gone"); };
  expect((await checkWithViveka("g")).error).toBe("no_answer");
  expect([values(), getCachedGrowwHoldings()]).toEqual(before);
});

it("keeps Arth's own cash when Viveka doesn't know it, and saves no value without every price", async () => {
  const cash = values().cash;
  says({ cash: null });
  await applyCheck(await checkWithViveka("g"));
  expect([values().shares.at(-1)!.v, values().cash]).toEqual([4050, cash]);

  const shares = values().shares;
  says({ holdings: [share(), share({ symbol: "BBB", price: null, price_date: null })] });
  await applyCheck(await checkWithViveka("g"));
  expect([values().shares, values().cash.at(-1)!.v, getCachedGrowwHoldings()!.length]).toEqual([shares, 820, 2]);
  const shown = getHoldingsForAccount("g")[0];
  expect([shown.rows.length, shown.invested]).toEqual([2, null]); // no false loss from the share without a price
});

it("keeps the answer when the screen is rebuilt behind the app lock", async () => {
  let send!: (v: string) => void;
  const good = mockReply;
  mockReply = (r) => new Promise((done) => { send = () => void good(r).then(done); });
  const going = checkWithViveka("g");
  expect(checkUnderWay()).toBe(going);
  expect(checkWithViveka("g")).toBe(going); // a second tap doesn't ask twice
  send("");
  await new Promise((r) => setTimeout(r, 0));
  const r = await going;
  expect(checkUnderWay()).toBeNull();
  expect(lastCheck("g")).toBe(r);
  expect(lastCheck("z")).toBeNull();

  const now = Date.now();
  const later = jest.spyOn(Date, "now").mockReturnValue(now + 3 * 60_000);
  expect(lastCheck("g")).toBeNull(); // later on, Check asks again
  later.mockRestore();
  mockReply = async () => JSON.stringify({ error: "busy" });
  await checkWithViveka("g");
  expect(lastCheck("g")?.error).toBe("busy"); // a rebuilt screen says so, rather than asking in a loop
});

it("won't fill an account another broker fills, or save after the link moved or stopped", async () => {
  mockStore.set("kite_linked_account_id", "z");
  await expect(linkGroww("z")).rejects.toThrow("Zerodha already fills");
  expect([growwFills("g"), growwFills("z")]).toEqual([true, false]);
  const r = await checkWithViveka("g");
  stopViveka();
  const before = values();
  await expect(applyCheck(r)).rejects.toThrow("Check again");
  expect(values()).toEqual(before);
  expect(before).toEqual(expect.objectContaining({ shares: [expect.objectContaining({ v: 4000 })] }));
});

it("can take the account of a broker that is no longer connected", async () => {
  mockStore.set("kite_linked_account_id", "z");
  mockSyncing = [];
  await linkGroww("z");
  expect(growwFills("z")).toBe(true);
  // Reconnected later, it asks for an account instead of writing into Groww's.
  expect(getAllLinkedAccounts()).toEqual([{ broker: "groww", accountId: "z" }]);
  expect(await findLinkedAccountByKiteUserId("Z1")).toBeNull();
});

it("never saves into a closed account, or offers one", async () => {
  await applyCheck(await checkWithViveka("g"));
  const open = await checkWithViveka("g");
  mockDb.exec("UPDATE financial_accounts SET closed_at = '2026-07-02' WHERE id = 'g'"); // is_active stays 1
  const before = values();
  says({ holdings: [share({ price: 95 })] });
  await expect(checkWithViveka("g")).rejects.toThrow("closed or deleted");
  await expect(applyCheck(open)).rejects.toThrow("closed or deleted");
  expect(values()).toEqual(before);
  expect((await getDematAccountsForPicker()).map((a) => a.id)).toEqual(["z"]);
});

it("a new tap on Check drops an answer you saw, but not one you never did", async () => {
  const r = await checkWithViveka("g");
  dismissSeen();
  expect(lastCheck("g")).toBe(r);
  markSeen(r);
  dismissSeen();
  expect(lastCheck("g")).toBeNull();
});

describe("Sync", () => {
  const growwAsked = async () => (await getSyncAccounts(U)).find((a) => a.id === "g")!.broker === null;

  it("brings in Groww by itself when it matches, and never asks for its value", async () => {
    await applyCheck(await checkWithViveka("g"));
    markSeen(lastCheck("g")!);
    says({ holdings: [share({ price: 90 })] });
    expect(await syncAllBrokers()).toEqual([{ broker: "groww", status: "saved", portfolio: 4500, fund: 820 }]);
    expect(values().shares.at(-1)!.v).toBe(4500);
    expect(await growwAsked()).toBe(false);
    expect((await getLastSyncRun())!.brokers).toEqual(["groww"]);
  });

  it("says what differs and saves nothing until Update Arth", async () => {
    await applyCheck(await checkWithViveka("g"));
    markSeen(lastCheck("g")!);
    const before = values();
    says({ holdings: [share({ qty: 10 })] });
    expect(await syncAllBrokers()).toEqual([{ broker: "groww", status: "differs", count: 1 }]);
    expect(values()).toEqual(before);
    expect(lastCheck("g")!.differences).toHaveLength(1); // "See" shows this answer without asking again
  });

  it("uses an answer the app lock hid instead of opening Viveka twice", async () => {
    await applyCheck(await checkWithViveka("g"));
    markSeen(lastCheck("g")!);
    const asks = jest.fn(mockReply);
    mockReply = asks;
    await syncAllBrokers();
    await syncAllBrokers(); // the screen was rebuilt before showing it
    expect(asks).toHaveBeenCalledTimes(1);
    markSeen(lastCheck("g")!);
    await syncAllBrokers(); // Sync again
    expect(asks).toHaveBeenCalledTimes(2);
  });

  it("doesn't open Viveka once the screen is left, or when Groww isn't linked", async () => {
    const asks = jest.fn(mockReply);
    mockReply = asks;
    expect(await syncAllBrokers(() => false)).toEqual([]);
    stopViveka();
    expect(await syncAllBrokers()).toEqual([]);
    expect(asks).not.toHaveBeenCalled();
    expect(await growwAsked()).toBe(true);
  });

  it("asks for the value again without Viveka, and says why when it fails", async () => {
    mockStatus = "none";
    expect(await syncAllBrokers()).toEqual([]);
    expect(await growwAsked()).toBe(true);
    mockStatus = "old";
    expect((await syncAllBrokers())[0]).toMatchObject({ status: "failed", message: expect.stringContaining("Update Viveka") });
    mockStatus = "ready";
    mockReply = async () => JSON.stringify({ error: "busy" });
    expect((await syncAllBrokers())[0]).toMatchObject({ status: "failed", message: expect.stringContaining("busy") });
    mockDb.exec("UPDATE financial_accounts SET closed_at = '2026-07-02' WHERE id = 'g'");
    expect(await syncAllBrokers()).toEqual([{ broker: "groww", status: "needs_account" }]);
  });

  it("a share without a price isn't called synced", async () => {
    says({ holdings: [share(), share({ symbol: "BBB", price: null, price_date: null })] });
    await applyCheck(await checkWithViveka("g"));
    markSeen(lastCheck("g")!);
    expect((await syncAllBrokers())[0]).toMatchObject({ status: "failed", message: expect.stringContaining("no price") });
  });
});
