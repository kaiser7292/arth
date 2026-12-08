import { DatabaseSync } from "node:sqlite";

/**
 * Bank and wallet balances against the REAL schema, foreign keys on. A balance the user confirmed is a
 * fixed point: nothing dated before it, added or edited at any time, moves it or anything after it.
 * Every screen's figure comes from the same calculation, and reading one never writes. Made-up values.
 */

let mockDb: DatabaseSync;
const mockFlat = (params: unknown[]) => (params.length === 1 && Array.isArray(params[0]) ? (params[0] as unknown[]) : params) as never[];
const mockAdapter = {
  execAsync: async (sql: string) => { mockDb.exec(sql); },
  runAsync: async (sql: string, ...params: unknown[]) => {
    const r = mockDb.prepare(sql).run(...mockFlat(params));
    return { changes: Number(r.changes), lastInsertRowId: Number(r.lastInsertRowid) };
  },
  getAllAsync: async (sql: string, ...params: unknown[]) => mockDb.prepare(sql).all(...mockFlat(params)),
  getFirstAsync: async (sql: string, ...params: unknown[]) => mockDb.prepare(sql).get(...mockFlat(params)) ?? null,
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
    addOnValueChangedListener: () => ({ remove: () => {} }),
  })),
}));
jest.mock("../../database", () => ({ getDatabase: () => mockAdapter, initDatabase: async () => mockAdapter }));

import { carryOverOldBalances } from "../../database/carry-over-balances";
import { runMigrations } from "../../database/migrations";
import {
  adjustAccountAvailable,
  adjustOpeningBalance,
  clearAccountLedger,
  deleteOpeningAdjustment,
  getComputedBalanceComponents,
  getComputedBalances,
  getMonthBalanceSummary,
  hasOpeningAdjustment,
} from "../../services/account-balance";
import { mergeAccounts } from "../../services/account-duplicates";
import { restoreFromData } from "../../services/backup";
import { getIdsAfterCheckpoint, getUnexplainedGaps } from "../../services/balance-book";
import {
  confirmBalance,
  confirmBalanceOn,
  confirmedBalanceToAskAbout,
  getCarriedBalances,
  keepCarried,
  markInConfirmedBalance,
  removeCheckpoint,
} from "../../services/balance-checkpoints";
import { batchBalanceSheetClosings } from "../../services/balance-sheet";
import { getBalanceLines, saveBalanceUpdates } from "../../services/balance-update";
import { getCashFlow } from "../../services/cash-flow";
import { getBalanceGaps } from "../../services/corrections/health";
import { hardDeleteAccount } from "../../services/financial-account";
import { getMonthAccounts, getMyMonth } from "../../services/my-month";
import { getMyMonthGroups } from "../../services/my-month-rows";
import { computeNetWorthHistory } from "../../services/net-worth-history";
import { getProjection } from "../../services/projections";
import { createScenario, getScenarioOverview } from "../../services/simulator";
import { updateExpense } from "../../services/expense-crud";
import { realizeForecast, resolveMatchRealize } from "../../services/expense-forecasts";
import { recordPaidBack } from "../../services/hisaab";
import { migration as migration102 } from "../../database/migrations/102_balance_checkpoints";
import { clearStartDate, saveStartBalance, setStartDate } from "../../services/start-date";
import { parseBalance } from "../../utils/expense-validation";
import { bulkInsertItems, createSession, getSession } from "../../services/reconciliation/reconciliation-crud";
import { confirmStatementBalance, getStatementBalanceOffer } from "../../services/reconciliation/statement-balance";

const USER = "default_user";
const MONTH = "2026-12";

/** The phone's clock: local time. */
const at = (iso: string) => jest.setSystemTime(new Date(iso));

function insert(table: string, values: Record<string, unknown>) {
  const cols = mockDb.prepare(`PRAGMA table_info(${table})`).all() as { name: string; type: string; notnull: number; dflt_value: unknown }[];
  const row: Record<string, unknown> = { ...values };
  for (const c of cols) {
    if (c.name in row || !c.notnull || c.dflt_value != null) continue;
    row[c.name] = /INT|REAL|NUM/i.test(c.type) ? 0 : `x-${table}-${c.name}`;
  }
  const names = Object.keys(row);
  mockDb.prepare(`INSERT INTO ${table} (${names.join(",")}) VALUES (${names.map(() => "?").join(",")})`).run(...(Object.values(row) as never[]));
}

let n = 0;
/** A transaction saved right now (by the clock above). Negative = money out. */
function tx(amount: number, date: string, over: Record<string, unknown> = {}): string {
  const id = `tx${++n}`;
  insert("expenses", {
    id, user_id: USER, amount: Math.abs(amount), date, nature: amount < 0 ? "realized" : "credit", status: "approved",
    source: "manual", account_id: "bank", created_at: new Date().toISOString(), ...over,
  });
  return id;
}
function transfer(from: string, to: string, amount: number, date: string): string {
  const id = `tr${++n}`;
  insert("account_transfers", { id, user_id: USER, from_account_id: from, to_account_id: to, amount, date, source: "manual", created_at: new Date().toISOString() });
  return id;
}
const account = (id: string, type = "savings", over: Record<string, unknown> = {}) =>
  insert("financial_accounts", { id, user_id: USER, bank_name: `Bank ${id}`, account_type: type, account_identifier: `x${id}`, is_active: 1, ...over });
const typedOpening = (id: string, month: string, balance: number, override = 1) =>
  insert("account_month_balances", { id: `o-${id}-${month}`, account_id: id, month, opening_balance: balance, is_manual_override: override, updated_at: "2026-01-01 00:00:00" });

const balance = async (id = "bank", month = MONTH) => (await getMonthBalanceSummary(id, month))?.closing_balance ?? null;
const confirm = (value: number, over: { accountId?: string; note?: string } = {}) =>
  confirmBalance({ accountId: "bank", userId: USER, balance: value, ...over });
const gaps = async () => (await getUnexplainedGaps("2000-01-01", "2099-12-31")).map((g) => [g.accountId, g.date, g.gap]);

beforeAll(() => {
  jest.useFakeTimers({
    doNotFake: ["nextTick", "setImmediate", "clearImmediate", "setTimeout", "clearTimeout", "setInterval", "clearInterval", "queueMicrotask", "performance", "hrtime"],
  });
});
afterAll(() => jest.useRealTimers());
beforeEach(async () => {
  at("2026-12-03T14:00:00");
  mockKv.clear();
  mockDb = new DatabaseSync(":memory:");
  await runMigrations(mockAdapter as never);
  mockDb.exec("PRAGMA foreign_keys = ON;");
  mockDb.exec(`INSERT OR IGNORE INTO users (id, name) VALUES ('${USER}', 'Test')`);
  account("bank");
  account("wallet", "wallet");
});

describe("the two failures this replaced", () => {
  it("a late transaction in an old month reaches every later month", async () => {
    typedOpening("bank", "2026-09", 10000);
    tx(-1000, "2026-09-10");
    for (const m of ["2026-09", "2026-10", "2026-11", "2026-12"]) await balance("bank", m); // opened on screen
    tx(-500, "2026-09-20"); // found late
    expect(await balance("bank", "2026-09")).toBe(8500);
    expect(await balance("bank", "2026-10")).toBe(8500);
    expect(await balance()).toBe(8500);
  });

  it("months nobody opened don't break the chain", async () => {
    typedOpening("bank", "2026-05", 10000);
    tx(-1000, "2026-11-10");
    expect(await balance()).toBe(9000);
    expect(await balance("bank", "2026-08")).toBe(10000);
  });

  it("looking at a balance writes nothing", async () => {
    typedOpening("bank", "2026-05", 10000);
    const count = () => mockDb.prepare("SELECT (SELECT COUNT(*) FROM account_month_balances) + (SELECT COUNT(*) FROM balance_checkpoints) AS n").get();
    const before = count();
    for (const m of ["2026-06", "2026-07", "2026-12", "2027-02"]) await balance("bank", m);
    await getComputedBalances(["bank", "wallet"]);
    await computeNetWorthHistory(USER, "2026-12-03");
    expect(count()).toEqual(before);
  });
});

describe("a confirmed balance", () => {
  beforeEach(async () => {
    typedOpening("bank", "2026-10", 10000);
    tx(-1000, "2026-10-05");
    at("2026-11-10T18:00:00");
    expect(await confirm(8200)).toBe(-800);
    at("2026-12-03T14:00:00");
  });

  it("counts forward from it, and posts no transaction", async () => {
    tx(-200, "2026-11-20");
    expect(await balance("bank", "2026-11")).toBe(8000);
    expect(await balance()).toBe(8000);
    expect(mockDb.prepare("SELECT COUNT(*) AS n FROM expenses WHERE nature = 'ledger_adjustment'").get()).toEqual({ n: 0 });
  });

  it("holds when an older transaction is added, edited or deleted; only the difference moves", async () => {
    expect(await gaps()).toEqual([["bank", "2026-11-10", -800]]);
    const late = tx(-500, "2026-10-20");
    expect(await balance()).toBe(8200);
    expect(await gaps()).toEqual([["bank", "2026-11-10", -300]]);
    mockDb.prepare("UPDATE expenses SET amount = 800 WHERE id = ?").run(late);
    expect(await balance()).toBe(8200);
    expect(await gaps()).toEqual([]);
    mockDb.prepare("UPDATE expenses SET deleted_at = '2026-12-03' WHERE id = ?").run(late);
    expect(await balance()).toBe(8200);
    expect(await gaps()).toEqual([["bank", "2026-11-10", -800]]);
  });

  it("months before it use the balance before it", async () => {
    expect(await balance("bank", "2026-10")).toBe(9000);
    expect((await getMonthBalanceSummary("bank", "2026-11"))!.opening_balance).toBe(9000);
  });

  it("the latest one wins, and removing it goes back to the one before", async () => {
    await confirm(7000);
    expect(await balance()).toBe(7000);
    const last = mockDb.prepare("SELECT id FROM balance_checkpoints WHERE balance = 7000").get() as { id: string };
    await removeCheckpoint(last.id);
    expect(await balance()).toBe(8200);
  });

  it("holds with a transfer either side of it", async () => {
    typedOpening("wallet", "2026-10", 0);
    transfer("bank", "wallet", 300, "2026-10-25"); // before: explains part of the gap
    transfer("bank", "wallet", 100, "2026-11-25"); // after
    expect(await balance()).toBe(8100);
    expect(await balance("wallet")).toBe(400);
    expect(await gaps()).toEqual([["bank", "2026-11-10", -500]]);
  });
});

describe("a balance that differs from the bank's message", () => {
  it.each([
    ["the message's own figure, brought up to now", false],
    ["Arth's figure, said to be right", true],
  ])("is settled in Update balances with %s", async (_name, keepOurs) => {
    typedOpening("bank", "2026-10", 10000);
    mockDb.prepare("UPDATE financial_accounts SET last_known_balance = 9600, last_balance_date = '2026-11-25' WHERE id = 'bank'").run();
    tx(-100, "2026-11-28");
    expect((await getBalanceGaps(USER, "2026-12-03")).map((g) => g.gap)).toEqual([-400]);
    const line = (await getBalanceLines(USER)).find((l) => l.accountId === "bank")!;
    expect(line.sms?.value).toBe(9500);
    const value = keepOurs ? line.current : line.sms!.value;
    expect(await saveBalanceUpdates(USER, [{ line, value, confirmed: keepOurs }])).toBe(1);
    expect(await getBalanceGaps(USER, "2026-12-03")).toEqual([]);
    expect(await balance()).toBe(keepOurs ? 9900 : 9500);
  });
});

describe("transactions on the day it was confirmed", () => {
  beforeEach(() => typedOpening("bank", "2026-12", 1000));

  it("go by their time", async () => {
    await confirm(900);
    at("2026-12-03T20:00:00");
    const before = tx(-40, "2026-12-03", { transaction_time: "13:59:00" });
    const after = tx(-30, "2026-12-03", { transaction_time: "15:00:00" });
    expect(await balance()).toBe(870);
    const id = (mockDb.prepare("SELECT id FROM balance_checkpoints").get() as { id: string }).id;
    const later = await getIdsAfterCheckpoint(id);
    expect([later.has(before), later.has(after)]).toEqual([false, true]);
  });

  it("without a time: already in Arth counts as included, added later is asked about", async () => {
    at("2026-12-03T13:00:00");
    tx(-100, "2026-12-03");
    at("2026-12-03T14:00:00");
    await confirm(900);
    expect(await balance()).toBe(900);

    at("2026-12-03T16:00:00");
    const later = tx(-60, "2026-12-03");
    const moved = transfer("bank", "wallet", 20, "2026-12-03");
    expect(await balance()).toBe(820);
    expect(await confirmedBalanceToAskAbout("bank", "2026-12-03")).toEqual({ balance: 900, time: "14:00:00", name: "Bank bank" });
    expect(await confirmedBalanceToAskAbout("bank", "2026-12-02")).toBeNull();
    expect(await confirmedBalanceToAskAbout("wallet", "2026-12-03")).toBeNull();
    await markInConfirmedBalance({ expenses: [later], transfers: [moved] });
    expect(await balance()).toBe(900);
  });
});

describe("what the review caught", () => {
  it("a bank message that came before the balance was confirmed is in it, though read later", async () => {
    typedOpening("bank", MONTH, 10000);
    await confirm(9500); // 14:00, after the spend
    at("2026-12-03T16:00:00");
    const read = tx(-500, "2026-12-03", { source: "sms_auto" });
    insert("pending_sms", { id: "p1", user_id: USER, sms_id: "s1", address: "BANK", body: "x", sms_date: new Date("2026-12-03T10:00:00").getTime(), status: "processed", expense_id: read });
    expect(await balance()).toBe(9500);
    const next = tx(-40, "2026-12-03", { source: "sms_auto" });
    insert("pending_sms", { id: "p2", user_id: USER, sms_id: "s2", address: "BANK", body: "y", sms_date: new Date("2026-12-03T15:00:00").getTime(), status: "processed", expense_id: next });
    expect(await balance()).toBe(9460);
  });

  it("Update balances brings an older message's balance up to now", async () => {
    mockDb.prepare("UPDATE financial_accounts SET last_known_balance = 5000, last_balance_date = '2026-11-25' WHERE id = 'bank'").run();
    tx(-300, "2026-12-01");
    const line = (await getBalanceLines(USER)).find((l) => l.accountId === "bank")!;
    expect([line.current, line.sms?.value]).toEqual([4700, 4700]);
  });

  it("a start date leaves a balance the user gave for that day alone", async () => {
    typedOpening("bank", "2026-08", 10000);
    typedOpening("bank", "2026-11", 7000);
    await setStartDate(USER, "2026-11-01");
    expect(await balance()).toBe(7000);
    await saveStartBalance("bank", "2026-11-01", 6500);
    await setStartDate(USER, "2026-11-01");
    expect(await balance()).toBe(6500);
  });

  it("a pension's old figure can be checked too", async () => {
    account("pf", "pension");
    typedOpening("pf", "2026-05", 100000);
    typedOpening("pf", "2026-11", 100000, 0);
    typedOpening("pf", "2026-12", 100000, 0);
    tx(5000, "2026-09-10", { account_id: "pf" });
    await carryOverOldBalances(mockAdapter as never, "2026-12-03");
    const line = (await getBalanceLines(USER)).find((l) => l.accountId === "pf")!;
    expect(line).toMatchObject({ current: 100000, carried: { recalculated: 105000 } });
    await removeCheckpoint(line.carried!.checkpointId);
    expect(await balance("pf")).toBe(105000);
    expect((await getBalanceLines(USER)).some((l) => l.accountId === "pf")).toBe(false);
  });

  it("moving a transaction to another day forgets that it was already included", async () => {
    await confirm(900);
    at("2026-12-03T16:00:00");
    const id = tx(-60, "2026-12-03");
    await markInConfirmedBalance({ expenses: [id] });
    await updateExpense(id, { date: "2026-12-03", amount: 60 });
    expect(await balance()).toBe(900);
    await updateExpense(id, { date: "2026-12-04" });
    expect(mockDb.prepare("SELECT in_confirmed_balance AS f FROM expenses WHERE id = ?").get(id)).toEqual({ f: null });
    expect(await balance()).toBe(840);
  });

  it("a balance can be 0 or below", () => {
    expect(["0", "-250.5", "1,200", "", "abc"].map(parseBalance)).toEqual([0, -250.5, 1200, null, null]);
  });
});

describe("payments that arrive another way", () => {
  beforeEach(() => typedOpening("bank", "2026-12", 1000));
  /** A bill reminder the bank sent days ago, at 8:30. */
  const bill = () => {
    at("2026-11-28T08:30:00");
    const id = tx(-200, "2026-12-03", { nature: "forecast", due_date: "2026-12-03", transaction_time: "08:30:00" });
    at("2026-12-03T09:00:00");
    return id;
  };

  it.each([["14:00:00"], ["00:00:00"]])("a bill matched to a payment after the balance takes the payment's time (%s)", async (time) => {
    const id = bill();
    await confirm(900);
    at("2026-12-03T14:01:00");
    const paid = tx(-200, "2026-12-03", { status: "pending_review", matched_forecast_id: id, transaction_time: time });
    await resolveMatchRealize(id, paid, "2026-12-03");
    expect(await balance()).toBe(700);
  });

  it("a bill counted as paid today happened now, unless the user says the balance had it", async () => {
    const id = bill();
    await confirm(900);
    at("2026-12-03T14:00:00");
    expect(await realizeForecast(id, "2026-12-03")).toBe("bank");
    expect(await balance()).toBe(700);
    await markInConfirmedBalance({ expenses: [id] });
    expect(await balance()).toBe(900);
  });

  it("a UPI payment made before the balance but recorded after it isn't taken off twice", async () => {
    insert("hisaab_persons", { id: "asha", owner_user_id: USER, name: "Asha" });
    await confirm(900); // at 14:00
    at("2026-12-03T14:20:00");
    await recordPaidBack("asha", 100, "2026-12-03", undefined, "bank", "13:50:00");
    expect(await balance()).toBe(900);
  });
});

describe("an upgrade that was cut short", () => {
  it("leaves nothing behind, so the next start carries the old balances over", async () => {
    mockDb.exec("DROP TABLE balance_checkpoints;");
    typedOpening("bank", "2026-09", 10000);
    typedOpening("bank", "2026-12", 9000, 0);
    tx(-1500, "2026-09-10");
    const broken = { ...(mockAdapter as Record<string, unknown>), runAsync: async () => { throw new Error("killed"); } };
    await expect(migration102.up(broken as never)).rejects.toThrow("killed");
    await migration102.up(mockAdapter as never);
    expect(await getCarriedBalances()).toHaveLength(1);
    expect(await balance()).toBe(9000);
  });
});

describe("with no balance given", () => {
  it("uses the bank's message as an estimate, and without one the balance isn't known", async () => {
    tx(-1000, "2026-11-20");
    expect(await balance()).toBeNull();
    expect(await getComputedBalances(["bank"])).toEqual({ bank: null });
    mockDb.prepare("UPDATE financial_accounts SET last_known_balance = 5000, last_balance_date = '2026-11-25' WHERE id = 'bank'").run();
    tx(-300, "2026-12-01");
    expect(await getMonthBalanceSummary("bank", MONTH)).toMatchObject({ closing_balance: 4700, estimated: true });
    expect(await balance("bank", "2026-10")).toBe(6000);
    const line = (await getBalanceLines(USER)).find((l) => l.accountId === "bank")!;
    expect(line).toMatchObject({ known: true, estimated: true, current: 4700 });
    // A first balance has nothing to differ from.
    await confirm(4600);
    expect(await getMonthBalanceSummary("bank", MONTH)).toMatchObject({ closing_balance: 4600, estimated: false });
    expect(await gaps()).toEqual([]);
  });

  it("a later bank message doesn't change a balance the user gave", async () => {
    await confirm(4600);
    mockDb.prepare("UPDATE financial_accounts SET last_known_balance = 9999, last_balance_date = '2026-12-04' WHERE id = 'bank'").run();
    expect(await balance()).toBe(4600);
    expect((await getBalanceLines(USER)).find((l) => l.accountId === "bank")!.sms).toEqual({ value: 9999, date: "2026-12-04" });
  });
});

describe("every screen shows the same figure", () => {
  it("now and in past months, with late entries, gaps, transfers and skipped months", async () => {
    typedOpening("bank", "2026-07", 20000);
    typedOpening("bank", "2026-09", 99, 0); // a stale one Arth saved itself: ignored
    typedOpening("wallet", "2026-08", 500);
    tx(-1500, "2026-07-12");
    tx(30000, "2026-08-01");
    transfer("bank", "wallet", 2000, "2026-10-10");
    tx(-250, "2026-10-12", { account_id: "wallet" });
    at("2026-11-10T18:00:00");
    await confirm(45000, { note: "Cash taken out" });
    at("2026-12-03T14:00:00");
    tx(-400, "2026-09-09"); // late
    tx(-700, "2026-12-02");
    insert("expenses", { id: "adj", user_id: USER, amount: 120, date: "2026-12-01", nature: "ledger_adjustment", status: "approved", source: "manual", account_id: "wallet", description: "[Balance Adjustment -] lost note", created_at: new Date().toISOString() });

    const history = await computeNetWorthHistory(USER, "2026-12-03");
    for (const month of ["2026-08", "2026-09", "2026-10", "2026-11", "2026-12"]) {
      const want = { bank: await balance("bank", month), wallet: await balance("wallet", month) };
      const onMyMonth = Object.fromEntries((await getMonthAccounts(USER, month)).map((a) => [a.id, a.balance]));
      const sheet = await batchBalanceSheetClosings(
        [{ id: "bank", account_type: "savings", last_known_balance: null }, { id: "wallet", account_type: "wallet", last_known_balance: null }] as never,
        month, month === MONTH, new Set(),
      );
      const onSheet = { bank: sheet.get("bank")?.value, wallet: sheet.get("wallet")?.value };
      expect({ month, onMyMonth }).toEqual({ month, onMyMonth: want });
      expect({ month, onSheet }).toEqual({ month, onSheet: want });
      expect({ month, total: history.points.find((p) => p.month === month)!.liquidCash }).toEqual({ month, total: want.bank! + want.wallet! });
    }

    const want = { bank: 44300, wallet: 2130 };
    expect({ bank: await balance(), wallet: await balance("wallet") }).toEqual(want);
    expect(await getComputedBalances(["bank", "wallet"])).toEqual(want);
    const parts = await getComputedBalanceComponents(["bank", "wallet"]);
    for (const id of ["bank", "wallet"] as const) {
      const p = parts[id]!;
      expect(p.closing).toBe(want[id]);
      expect(p.opening - p.expenses + p.credits - p.transfersOut + p.transfersIn + p.adjustmentNet).toBeCloseTo(p.closing, 2);
    }
    expect(Object.fromEntries((await getBalanceLines(USER)).map((l) => [l.accountId, l.current]))).toEqual(want);
    expect((await getProjection(USER, new Set())).startBalance).toBe(46430);
    const scenario = await createScenario(USER, { name: "T", horizon_date: "2026-12-31" });
    expect((await getScenarioOverview(scenario, USER))!.simulation.netWorthStart).toBe(46430);
  });
});

describe("the unexplained difference", () => {
  it("counts in money out, never as spending, and its rows add up", async () => {
    typedOpening("bank", MONTH, 10000);
    tx(-1000, "2026-12-02");
    await confirm(8600, { note: "Cash" });
    const m = await getMyMonth(USER, MONTH);
    expect([m.adjustedOut, m.spent, m.leftOver]).toEqual([400, 1000, -1400]);
    const out = await getMyMonthGroups(USER, MONTH, "adjustedOut");
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ total: 400, rows: [{ kind: "gap", gap: { accountId: "bank", amount: 400, confirmed: 8600, note: "Cash" } }] });
    const flow = await getCashFlow(USER, MONTH, MONTH);
    expect(JSON.stringify(flow)).toContain("400");
    tx(-400, "2026-12-01"); // found: nothing left to explain
    expect((await getMyMonth(USER, MONTH)).adjustedOut).toBe(0);
  });
});

describe("opening balances and corrections", () => {
  it("Correct balance on a bank confirms it; a typed opening can be taken back", async () => {
    typedOpening("bank", "2026-10", 5000);
    await adjustAccountAvailable({ accountId: "bank", userId: USER, actualAvailable: 4800, description: "ATM" });
    expect(await balance()).toBe(4800);
    await adjustOpeningBalance({ accountId: "bank", userId: USER, month: "2026-11", desiredOpening: 4900 });
    expect(await balance("bank", "2026-11")).toBe(4900);
    expect(await hasOpeningAdjustment("bank", "2026-11")).toBe(true);
    await deleteOpeningAdjustment("bank", "2026-11");
    expect(await balance("bank", "2026-11")).toBe(5000);
    expect(await balance()).toBe(4800);
  });

  it("clearing the ledger forgets them", async () => {
    await confirm(4800);
    await clearAccountLedger("bank");
    expect(await balance()).toBeNull();
  });
});

describe("a start date", () => {
  it("keeps the balance it had on that day, with nothing unexplained", async () => {
    typedOpening("bank", "2026-08", 10000);
    tx(-3000, "2026-08-10");
    tx(-100, "2026-11-10");
    await setStartDate(USER, "2026-11-01");
    expect(await balance()).toBe(6900);
    expect(await gaps()).toEqual([]);
    await clearStartDate(USER);
    expect(await balance()).toBe(6900);
  });
});

describe("moving from the old saved openings", () => {
  const carry = () => carryOverOldBalances(mockAdapter as never, "2026-12-03");

  it("keeps the figure on screen, and offers the newly counted one", async () => {
    typedOpening("bank", "2026-09", 10000);
    typedOpening("bank", "2026-12", 9000, 0); // saved before a late ₹500 in September
    typedOpening("bank", "2026-11", 9000, 0);
    tx(-1500, "2026-09-10");
    expect(await carry()).toBe(1);
    expect(await balance()).toBe(9000);
    const [c] = await getCarriedBalances();
    expect(c).toMatchObject({ accountId: "bank", kept: 9000, recalculated: 8500 });
    expect((await getBalanceLines(USER)).find((l) => l.accountId === "bank")!.carried).toEqual({ checkpointId: c.checkpointId, recalculated: 8500 });

    await removeCheckpoint(c.checkpointId); // "Use ₹8,500"
    expect(await balance()).toBe(8500);
    expect(await getCarriedBalances()).toEqual([]);
  });

  it("keeping it, or giving the bank's figure, settles it", async () => {
    typedOpening("bank", "2026-09", 10000);
    typedOpening("bank", "2026-12", 9000, 0);
    tx(-1500, "2026-09-10");
    await carry();
    const [c] = await getCarriedBalances();
    await keepCarried(c.checkpointId);
    expect(await getCarriedBalances()).toEqual([]);
    expect(await balance()).toBe(9000);
  });

  it("does nothing where both agree, or the user typed this month's opening", async () => {
    typedOpening("bank", "2026-11", 10000);
    typedOpening("bank", "2026-12", 9000, 0);
    tx(-1000, "2026-11-10");
    typedOpening("wallet", "2026-12", 700);
    expect(await carry()).toBe(0);
  });
});

describe("backup, merging and deleting", () => {
  const dump = (skip: string[] = []) =>
    Object.fromEntries(
      (mockDb.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[])
        .filter((t) => !skip.includes(t.name))
        .map((t) => [t.name, mockDb.prepare(`SELECT * FROM "${t.name}"`).all() as unknown[]]),
    );

  it("a backup brings the confirmed balances back", async () => {
    typedOpening("bank", "2026-10", 10000);
    await confirm(8200);
    at("2026-12-03T16:00:00");
    await markInConfirmedBalance({ expenses: [tx(-50, "2026-12-03")], transfers: [transfer("bank", "wallet", 20, "2026-12-03")] });
    const data = dump();
    mockDb.exec("DELETE FROM balance_checkpoints;");
    await restoreFromData(data);
    expect(await balance()).toBe(8200);
    expect(await gaps()).toEqual([["bank", "2026-12-03", -1730]]);
  });

  it("a backup from before checkpoints keeps the figure it showed, and drops ones already here", async () => {
    typedOpening("bank", "2026-09", 10000);
    typedOpening("bank", "2026-12", 9000, 0);
    tx(-1500, "2026-09-10");
    const old = dump(["balance_checkpoints"]);
    await confirm(1);
    await restoreFromData(old);
    expect(await balance()).toBe(9000);
    expect(await getCarriedBalances()).toHaveLength(1);
  });

  it("merging two accounts keeps one's balances; deleting an account removes them", async () => {
    account("copy");
    await confirm(8200);
    await confirm(500, { accountId: "copy" });
    typedOpening("copy", "2026-12", 400);
    await mergeAccounts("bank", "copy");
    expect(await balance()).toBe(8200);
    mockDb.exec("UPDATE financial_accounts SET is_active = 0 WHERE id = 'bank';");
    expect(await hardDeleteAccount("bank")).toBe(true);
    expect(mockDb.prepare("SELECT COUNT(*) AS n FROM balance_checkpoints WHERE account_id IN ('bank', 'copy')").get()).toEqual({ n: 0 });
  });
});

describe("a balance from a statement (confirmBalanceOn)", () => {
  const onDay = (date: string, value: number) =>
    confirmBalanceOn({ accountId: "bank", userId: USER, date, balance: value, note: "From statement" });

  beforeEach(() => {
    typedOpening("bank", "2026-10", 10000);
    tx(-1000, "2026-11-10");
  });

  it("holds from the end of that day, and a later transaction counts on top", async () => {
    expect(await onDay("2026-11-30", 9000)).toBe(0);
    tx(-200, "2026-12-01");
    expect(await balance()).toBe(8800);
    const row = mockDb.prepare("SELECT as_of_date, as_of_time, source, note FROM balance_checkpoints WHERE deleted_at IS NULL").get();
    expect(row).toEqual({ as_of_date: "2026-11-30", as_of_time: "23:59:59", source: "confirmed", note: "From statement" });
  });

  it("returns the difference from what Arth had that day", async () => {
    expect(await onDay("2026-11-30", 8764)).toBe(-236);
  });

  it("a transaction found later for that day doesn't move it", async () => {
    await onDay("2026-11-30", 9000);
    tx(-300, "2026-11-20");
    expect(await balance()).toBe(9000);
  });

  it("is refused when a balance already exists for a later day", async () => {
    await confirm(9000); // typed today, 3 December
    await expect(onDay("2026-11-30", 9000)).rejects.toThrow(/already has a balance/);
    expect(mockDb.prepare("SELECT COUNT(*) AS n FROM balance_checkpoints WHERE deleted_at IS NULL").get()).toEqual({ n: 1 });
  });

  it("is refused for today or later, twice for the same day, and for a card", async () => {
    await expect(onDay("2026-12-31", 9000)).rejects.toThrow(/isn't over/);
    await expect(onDay("2026-12-03", 9000)).rejects.toThrow(/isn't over/);
    account("card", "credit_card");
    await expect(confirmBalanceOn({ accountId: "card", userId: USER, date: "2026-11-30", balance: 0 })).rejects.toThrow(/banks and wallets/);
    await onDay("2026-11-30", 9000);
    await expect(onDay("2026-11-30", 9100)).rejects.toThrow(/already has a balance/);
  });
});

describe("a statement's closing balance in reconciliation", () => {
  beforeEach(() => {
    typedOpening("bank", "2026-10", 10000);
    tx(-1000, "2026-11-10");
  });

  const session = async (closing: number, over: { origin?: "manual" | "share" | "email"; unmatched?: boolean; accountId?: string } = {}) => {
    const id = await createSession({
      account_id: over.accountId ?? "bank", stmt_start_date: "2026-11-01", stmt_end_date: "2026-11-30",
      stmt_closing_bal: closing, import_format: "pdf", origin: over.origin,
    });
    await bulkInsertItems(id, [{ stmt_date: "2026-11-10", stmt_amount: 1000, stmt_direction: "debit", stmt_narration: "DEMO", status: over.unmatched ? "unmatched" : "matched", sort_order: 0 }]);
    return (await getSession(id))!;
  };

  it("offers to confirm when it agrees and every row is matched, and saving it holds", async () => {
    const s = await session(9000);
    expect(await getStatementBalanceOffer(s)).toEqual({ kind: "confirm", date: "2026-11-30", balance: 9000 });
    await confirmStatementBalance(s, USER);
    expect(await getStatementBalanceOffer(s)).toEqual({ kind: "confirmed", date: "2026-11-30" });
    tx(-50, "2026-11-25"); // found later: the statement's balance holds
    expect(await balance()).toBe(9000);
  });

  it("offers nothing when the balances differ", async () => {
    expect(await getStatementBalanceOffer(await session(8764))).toBeNull();
  });

  it("waits while a row is unmatched, for an emailed statement, and after a newer balance", async () => {
    expect((await getStatementBalanceOffer(await session(9000, { unmatched: true })))?.kind).toBe("agrees");
    expect((await getStatementBalanceOffer(await session(9000, { origin: "email" })))?.kind).toBe("agrees");
    await confirm(9000);
    const later = await getStatementBalanceOffer(await session(9000));
    expect(later).toEqual({ kind: "agrees", reason: expect.stringMatching(/newer/) });
    await expect(confirmStatementBalance(await session(9000), USER)).rejects.toThrow();
  });

  it("never offers for a credit card", async () => {
    account("card", "credit_card");
    expect(await getStatementBalanceOffer(await session(0, { accountId: "card" }))).toBeNull();
  });
});
