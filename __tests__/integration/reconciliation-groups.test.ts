import { DatabaseSync } from "node:sqlite";

/**
 * Statement reconciliation against the REAL schema, foreign keys on: lines matched as a group
 * (many-to-many, migration 105), what's under way for an account and period, and carrying the owner's
 * work from one statement to another. Made-up values.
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

import { runMigrations } from "../../database/migrations";
import { permanentlyDeleteExpense } from "../../services/expense-crud";
import { getPaybackSpend } from "../../services/hisaab";
import { matchAgain } from "../../services/reconciliation/auto-reconcile";
import { acceptCombo, dismissCombo, sessionCombos } from "../../services/reconciliation/combo-suggestions";
import {
  GroupMismatchError,
  getGroupEntries,
  matchLinesToEntries,
  unlinkGroup,
} from "../../services/reconciliation/match-groups";
import {
  bulkInsertItems,
  carryOverWork,
  createSession,
  getItems,
  getItemsEnriched,
  getOpenSessions,
  getReconStateFor,
  getSession,
  reopenSession,
  updateItem,
  updateSession,
} from "../../services/reconciliation/reconciliation-crud";

const USER = "default_user";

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
/** Negative = money out. */
function tx(amount: number, date: string, over: Record<string, unknown> = {}): string {
  const id = `tx${++n}`;
  insert("expenses", {
    id, user_id: USER, amount: Math.abs(amount), date, nature: amount < 0 ? "realized" : "credit", status: "approved",
    source: "manual", account_id: "bank", created_at: "2026-11-01T00:00:00Z", ...over,
  });
  return id;
}
function transfer(from: string, to: string, amount: number, date: string): string {
  const id = `tr${++n}`;
  insert("account_transfers", { id, user_id: USER, from_account_id: from, to_account_id: to, amount, date, source: "manual", created_at: "2026-11-01T00:00:00Z" });
  return id;
}
const account = (id: string, type = "savings") =>
  insert("financial_accounts", { id, user_id: USER, bank_name: `Bank ${id}`, account_type: type, account_identifier: `x${id}`, is_active: 1 });

type Line = { date: string; amount: number; narration: string };
/** A session with Missing lines (negative = debit) and Extra rows for the given entries. */
async function session(lines: Line[], extras: { id: string; kind?: "expense" | "transfer"; date: string; amount: number; desc: string }[] = [], dates = ["2026-10-01", "2026-10-31"]) {
  const id = await createSession({ account_id: "bank", stmt_start_date: dates[0], stmt_end_date: dates[1], import_format: "pdf" });
  await bulkInsertItems(id, lines.map((l, i) => ({
    stmt_date: l.date, stmt_amount: Math.abs(l.amount), stmt_direction: l.amount < 0 ? "debit" as const : "credit" as const,
    stmt_narration: l.narration, status: "unmatched" as const, sort_order: i,
  })));
  if (extras.length) {
    await bulkInsertItems(id, extras.map((e, i) => ({
      stmt_date: e.date, stmt_amount: Math.abs(e.amount), stmt_direction: e.amount < 0 ? "debit" as const : "credit" as const,
      stmt_narration: e.desc,
      matched_expense_id: e.kind === "transfer" ? undefined : e.id,
      matched_transfer_id: e.kind === "transfer" ? e.id : undefined,
      status: "added" as const, sort_order: 100 + i,
    })));
  }
  await updateSession(id, { total_stmt_count: lines.length, matched_count: 0 });
  const items = await getItems(id);
  return { id, lines: items.filter((i) => i.status === "unmatched"), extras: items.filter((i) => i.status === "added") };
}

beforeEach(async () => {
  mockKv.clear();
  mockDb = new DatabaseSync(":memory:");
  await runMigrations(mockAdapter as never);
  mockDb.exec("PRAGMA foreign_keys = ON;");
  mockDb.exec(`INSERT OR IGNORE INTO users (id, name) VALUES ('${USER}', 'Test')`);
  account("bank");
  account("landlord");
});

describe("matching statement lines as a group", () => {
  it("matches two lines to one transfer, and the transfer is no longer Extra", async () => {
    const rent = transfer("bank", "landlord", 150000, "2026-10-12");
    const s = await session(
      [{ date: "2026-10-12", amount: -100000, narration: "NEFT-DEMO" }, { date: "2026-10-12", amount: -50000, narration: "NEFT-DEMO" }],
      [{ id: rent, kind: "transfer", date: "2026-10-12", amount: -150000, desc: "Rent" }],
    );
    const groupId = await matchLinesToEntries({ sessionId: s.id, lineIds: s.lines.map((l) => l.id), entries: [{ kind: "transfer", id: rent }] });
    expect(groupId).toBeTruthy();

    const items = await getItems(s.id);
    expect(items.filter((i) => i.status === "matched").map((i) => i.match_group_id)).toEqual([groupId, groupId]);
    expect(items.filter((i) => i.status === "added")).toHaveLength(0);
    const entries = await getGroupEntries(s.id);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ kind: "transfer", ref_id: rent, signed: -150000 });
    expect((await getSession(s.id))!.matched_count).toBe(2);
  });

  it("matches one line to two expenses and a refund in two parts", async () => {
    const a = tx(-3000, "2026-10-22");
    const b = tx(-2000, "2026-10-22");
    const refund = tx(1200, "2026-10-24");
    const s = await session([
      { date: "2026-10-22", amount: -5000, narration: "UPI-DEMOMART" },
      { date: "2026-10-25", amount: 700, narration: "REV-UPI-DEMO" },
      { date: "2026-10-27", amount: 500, narration: "REV-UPI-DEMO" },
    ]);
    await matchLinesToEntries({ sessionId: s.id, lineIds: [s.lines[0].id], entries: [{ kind: "expense", id: a }, { kind: "expense", id: b }] });
    await matchLinesToEntries({ sessionId: s.id, lineIds: [s.lines[1].id, s.lines[2].id], entries: [{ kind: "expense", id: refund }] });
    expect((await getItems(s.id)).every((i) => i.status === "matched")).toBe(true);
    expect(await getGroupEntries(s.id)).toHaveLength(3);
  });

  it("refuses totals more than ₹1 apart, and keeps one-to-one on the old columns", async () => {
    const a = tx(-3000, "2026-10-22");
    const b = tx(-2500, "2026-10-22");
    const s = await session([{ date: "2026-10-22", amount: -5000, narration: "UPI-DEMOMART" }]);
    await expect(matchLinesToEntries({ sessionId: s.id, lineIds: [s.lines[0].id], entries: [{ kind: "expense", id: a }, { kind: "expense", id: b }] }))
      .rejects.toBeInstanceOf(GroupMismatchError);
    expect((await getItems(s.id))[0].status).toBe("unmatched");

    const c = tx(-5000.5, "2026-10-22");
    expect(await matchLinesToEntries({ sessionId: s.id, lineIds: [s.lines[0].id], entries: [{ kind: "expense", id: c }] })).toBeNull();
    expect((await getItems(s.id))[0]).toMatchObject({ status: "matched", matched_expense_id: c, match_group_id: null });
  });

  it("undoing a group puts lines back to Missing and entries back to Extra", async () => {
    const a = tx(-3000, "2026-10-22");
    const b = tx(-2000, "2026-10-22");
    const s = await session([{ date: "2026-10-22", amount: -5000, narration: "UPI-DEMOMART" }],
      [{ id: a, date: "2026-10-22", amount: -3000, desc: "A" }, { id: b, date: "2026-10-22", amount: -2000, desc: "B" }]);
    const g = await matchLinesToEntries({ sessionId: s.id, lineIds: [s.lines[0].id], entries: [{ kind: "expense", id: a }, { kind: "expense", id: b }] });
    await unlinkGroup(g!);
    const items = await getItems(s.id);
    expect(items.find((i) => i.id === s.lines[0].id)).toMatchObject({ status: "unmatched", match_group_id: null });
    expect(items.filter((i) => i.status === "added").map((i) => i.matched_expense_id).sort()).toEqual([a, b].sort());
    expect(await getGroupEntries(s.id)).toHaveLength(0);
  });

  it("deleting an entry for good breaks its group, and Hisaab sees a grouped entry as bank-confirmed", async () => {
    const a = tx(-3000, "2026-10-22");
    const b = tx(-2000, "2026-10-22");
    const s = await session([{ date: "2026-10-22", amount: -5000, narration: "UPI-DEMOMART" }]);
    await matchLinesToEntries({ sessionId: s.id, lineIds: [s.lines[0].id], entries: [{ kind: "expense", id: a }, { kind: "expense", id: b }] });

    insert("hisaab_persons", { id: "p1", owner_user_id: USER, name: "Demo", created_at: "2026-10-01" });
    insert("hisaab_entries", { id: "h1", hisaab_person_id: "p1", type: "debit", amount: 3000, date: "2026-10-22", description: "Paid back", linked_expense_id: a, created_at: "2026-10-22" });
    expect(await getPaybackSpend("h1")).toEqual({ expenseId: a, bankConfirmed: true });
    mockDb.exec("DELETE FROM hisaab_entries; DELETE FROM hisaab_persons;");

    mockDb.prepare("UPDATE expenses SET deleted_at = '2026-11-01' WHERE id = ?").run(b);
    await permanentlyDeleteExpense(b);
    expect((await getItems(s.id))[0]).toMatchObject({ status: "unmatched", match_group_id: null });
    expect(await getGroupEntries(s.id)).toHaveLength(0);
    expect((await getSession(s.id))!.matched_count).toBe(0);
  });
});

describe("suggested combinations", () => {
  it("suggests the one pair of Extra entries that adds up, accepts it, and remembers Not it", async () => {
    const a = tx(-3000, "2026-10-22", { merchant_name: "Demomart" });
    const b = tx(-2000, "2026-10-22", { merchant_name: "Demomart" });
    const c = tx(-900, "2026-10-23");
    const s = await session([{ date: "2026-10-22", amount: -5000, narration: "UPI-DEMOMART" }],
      [{ id: a, date: "2026-10-22", amount: -3000, desc: "A" }, { id: b, date: "2026-10-22", amount: -2000, desc: "B" }, { id: c, date: "2026-10-23", amount: -900, desc: "C" }]);
    const items = await getItemsEnriched(s.id);
    const combos = sessionCombos(items, new Map());
    expect(combos).toHaveLength(1);
    expect(combos[0].lineIds).toEqual([s.lines[0].id]);

    dismissCombo(combos[0]);
    expect(sessionCombos(items, new Map())).toHaveLength(0);
    mockKv.clear();

    await acceptCombo(s.id, combos[0], items);
    expect((await getItems(s.id)).find((i) => i.id === s.lines[0].id)).toMatchObject({ status: "matched", match_confidence: "suggested" });
  });
});

describe("a reconciliation under way", () => {
  it("shows for the months it covers, and what's done for the rest", async () => {
    const s = await session([{ date: "2026-10-05", amount: -100, narration: "DEMO" }]);
    expect(await getReconStateFor("bank", "2026-10-01", "2026-10-31")).toMatchObject({ kind: "open", session: { id: s.id, left: 1 } });
    expect(await getReconStateFor("bank", "2026-11-01", "2026-11-30")).toEqual({ kind: "none" });
    expect((await getOpenSessions("bank")).map((x) => x.id)).toEqual([s.id]);

    await updateSession(s.id, { status: "completed", completed_at: "2026-11-02" });
    expect(await getReconStateFor("bank", "2026-10-01", "2026-10-31")).toMatchObject({ kind: "done" });

    const half = await createSession({ account_id: "bank", stmt_start_date: "2026-11-01", stmt_end_date: "2026-11-15" });
    await updateSession(half, { status: "completed" });
    expect(await getReconStateFor("bank", "2026-11-01", "2026-11-30")).toMatchObject({ kind: "partly", to: "2026-11-15" });
  });

  it("joins card cycles end to end: a month is done only when nothing in it is missing", async () => {
    const cycle = async (from: string, to: string) => {
      const id = await createSession({ account_id: "bank", stmt_start_date: from, stmt_end_date: to });
      await updateSession(id, { status: "completed" });
    };
    await cycle("2026-11-15", "2026-12-14");
    expect(await getReconStateFor("bank", "2026-11-01", "2026-11-30")).toEqual({ kind: "none" });
    await cycle("2026-10-15", "2026-11-14");
    expect(await getReconStateFor("bank", "2026-11-01", "2026-11-30")).toMatchObject({ kind: "done" });
    expect(await getReconStateFor("bank", "2026-12-01", "2026-12-31")).toMatchObject({ kind: "partly", to: "2026-12-14" });
  });

  it("can't be reopened while another one covers its days", async () => {
    const done = await session([{ date: "2026-10-05", amount: -100, narration: "DEMO" }]);
    await updateSession(done.id, { status: "completed" });
    await session([{ date: "2026-10-05", amount: -100, narration: "DEMO" }], [], ["2026-10-01", "2026-11-20"]);
    expect(await reopenSession(done.id)).toBe(false);
  });

  it("carries matches, groups and exclusions to the next statement, never claiming an entry twice", async () => {
    const rent = transfer("bank", "landlord", 150000, "2026-10-12");
    const one = tx(-640, "2026-10-14");
    const lines: Line[] = [
      { date: "2026-10-12", amount: -100000, narration: "NEFT-DEMO" },
      { date: "2026-10-12", amount: -50000, narration: "NEFT-DEMO" },
      { date: "2026-10-14", amount: -640, narration: "UPI-DEMOFOOD" },
      { date: "2026-10-20", amount: -25, narration: "SMS CHARGES" },
    ];
    const old = await session(lines);
    await matchLinesToEntries({ sessionId: old.id, lineIds: [old.lines[0].id, old.lines[1].id], entries: [{ kind: "transfer", id: rent }] });
    await updateItem(old.lines[2].id, { matched_expense_id: one, match_confidence: "manual", status: "matched" });
    await updateItem(old.lines[3].id, { status: "excluded", exclude_reason: "bank_charge" });

    const fresh = await session([...lines, { date: "2026-11-02", amount: -300, narration: "UPI-NEW" }],
      [{ id: one, date: "2026-10-14", amount: -640, desc: "Dinner" }], ["2026-10-01", "2026-11-20"]);
    expect(await carryOverWork(old.id, fresh.id)).toBe(4);

    const items = await getItems(fresh.id);
    expect(items.filter((i) => i.match_group_id)).toHaveLength(2);
    expect(items.find((i) => i.stmt_narration === "UPI-DEMOFOOD")).toMatchObject({ status: "matched", matched_expense_id: one });
    expect(items.find((i) => i.stmt_narration === "SMS CHARGES")).toMatchObject({ status: "excluded", exclude_reason: "bank_charge" });
    expect(items.find((i) => i.stmt_narration === "UPI-NEW")!.status).toBe("unmatched");
    expect(items.filter((i) => i.status === "added")).toHaveLength(0);
  });

  it("carries a line the owner brought back, even when the rules set it aside in the new statement", async () => {
    const line = { date: "2026-10-18", amount: 163.25, narration: "5% FOOD CLUB CB" };
    const old = await session([line]);
    await updateItem(old.lines[0].id, { status: "unmatched", exclude_reason: "kept" });
    const fresh = await session([line], [], ["2026-10-01", "2026-11-20"]);
    // As an import with "Set aside cashback" on leaves it.
    await updateItem(fresh.lines[0].id, { status: "excluded", exclude_reason: "cashback" });
    expect(await carryOverWork(old.id, fresh.id)).toBe(1);
    expect((await getItems(fresh.id))[0]).toMatchObject({ status: "unmatched", exclude_reason: "kept" });
  });

  it("carries the owner's match onto a line the rules set aside in the new statement", async () => {
    const cb = tx(163.25, "2026-10-18", { merchant_name: "Cashback" });
    const line = { date: "2026-10-18", amount: 163.25, narration: "5% FOOD CLUB CB" };
    const old = await session([line]);
    await updateItem(old.lines[0].id, { matched_expense_id: cb, match_confidence: "manual", status: "matched" });
    const fresh = await session([line], [], ["2026-10-01", "2026-11-20"]);
    await updateItem(fresh.lines[0].id, { status: "excluded", exclude_reason: "cashback" });
    expect(await carryOverWork(old.id, fresh.id)).toBe(1);
    expect((await getItems(fresh.id))[0]).toMatchObject({ status: "matched", matched_expense_id: cb, exclude_reason: null });
  });
});

describe("backup", () => {
  it("restores group entries and the lines' group", async () => {
    const { restoreFromData } = await import("../../services/backup");
    const a = tx(-3000, "2026-10-22");
    const b = tx(-2000, "2026-10-22");
    const s = await session([{ date: "2026-10-22", amount: -5000, narration: "UPI-DEMOMART" }]);
    const g = await matchLinesToEntries({ sessionId: s.id, lineIds: [s.lines[0].id], entries: [{ kind: "expense", id: a }, { kind: "expense", id: b }] });
    const dump = (t: string) => mockDb.prepare(`SELECT * FROM ${t}`).all();
    const data = {
      financial_accounts: dump("financial_accounts"),
      account_transfers: dump("account_transfers"),
      expenses: dump("expenses"),
      reconciliation_sessions: dump("reconciliation_sessions"),
      reconciliation_items: dump("reconciliation_items"),
      reconciliation_group_entries: dump("reconciliation_group_entries"),
    };
    mockDb.exec("DELETE FROM reconciliation_group_entries; UPDATE reconciliation_items SET match_group_id = NULL;");
    await restoreFromData(data as never);
    expect((await getItems(s.id))[0].match_group_id).toBe(g);
    expect(await getGroupEntries(s.id)).toHaveLength(2);
  });
});

describe("match again", () => {
  it("matches Missing lines to Extra entries and to entries logged since, and lists new ones as Extra", async () => {
    const a = tx(-291, "2026-10-17", { merchant_name: "Food" });
    const b = tx(-291, "2026-10-20", { merchant_name: "Food" });
    const later = tx(-439, "2026-10-17", { merchant_name: "Food" });
    const unrelated = tx(-80, "2026-10-22", { merchant_name: "Tea" });
    const kept = tx(-50, "2026-10-05", { merchant_name: "Excluded" });
    const s = await session(
      [
        { date: "2026-10-17", amount: -291, narration: "FOOD" },
        { date: "2026-10-20", amount: -291, narration: "FOOD" },
        { date: "2026-10-17", amount: -439, narration: "FOOD" },
        { date: "2026-10-25", amount: -999, narration: "NOT IN ARTH" },
      ],
      [
        { id: a, date: "2026-10-17", amount: -291, desc: "Food" },
        { id: b, date: "2026-10-20", amount: -291, desc: "Food" },
        { id: kept, date: "2026-10-05", amount: -50, desc: "Excluded" },
      ],
    );
    // The owner excluded one Extra entry: it stays as it is.
    const keptItem = s.extras.find((e) => e.matched_expense_id === kept)!;
    await updateItem(keptItem.id, { status: "excluded", exclude_reason: "other" });

    const r = await matchAgain(s.id);
    expect(r).toEqual({ matched: 3, excluded: 0, newExtra: 1 });

    const items = await getItems(s.id);
    const byLine = (amount: number, date: string) => items.find((i) => i.status === "matched" && i.stmt_amount === amount && i.stmt_date === date);
    expect(byLine(291, "2026-10-17")?.matched_expense_id).toBe(a);
    expect(byLine(291, "2026-10-20")?.matched_expense_id).toBe(b);
    expect(byLine(439, "2026-10-17")?.matched_expense_id).toBe(later);
    expect(items.filter((i) => i.status === "unmatched").map((i) => i.stmt_amount)).toEqual([999]);
    expect(items.filter((i) => i.status === "added").map((i) => i.matched_expense_id)).toEqual([unrelated]);
    expect(items.find((i) => i.id === keptItem.id)?.status).toBe("excluded");
    expect((await getSession(s.id))?.matched_count).toBe(3);

    // Again: nothing more to do, nothing listed twice.
    expect(await matchAgain(s.id)).toEqual({ matched: 0, excluded: 0, newExtra: 0 });
  });

  it("sets aside the kinds of line the owner chose, and uses their windows", async () => {
    mockKv.set("recon_match_rules", JSON.stringify({ skipCashback: true, suggestDays: 15 }));
    const late = tx(-700, "2026-10-21", { merchant_name: "Late post" });
    const s = await session(
      [
        { date: "2026-10-18", amount: 163.25, narration: "5% FOOD CLUB CB" },
        { date: "2026-10-09", amount: -700, narration: "SHOP" },
      ],
      [{ id: late, date: "2026-10-21", amount: -700, desc: "Late post" }],
    );
    expect(await matchAgain(s.id)).toEqual({ matched: 1, excluded: 1, newExtra: 0 });
    const items = await getItems(s.id);
    expect(items.find((i) => i.stmt_narration === "5% FOOD CLUB CB")).toMatchObject({ status: "excluded", exclude_reason: "cashback" });
    expect(items.find((i) => i.stmt_narration === "SHOP")).toMatchObject({ status: "matched", match_confidence: "suggested", matched_expense_id: late });
  });

  it("leaves a line the owner brought back from Excluded where they put it", async () => {
    mockKv.set("recon_match_rules", JSON.stringify({ skipCashback: true }));
    const s = await session([{ date: "2026-10-18", amount: 163.25, narration: "5% FOOD CLUB CB" }], []);
    expect((await matchAgain(s.id)).excluded).toBe(1);
    const line = (await getItems(s.id))[0];
    // What Undo on the Excluded tab does.
    await updateItem(line.id, { status: "unmatched", exclude_reason: "kept" });
    expect(await matchAgain(s.id)).toEqual({ matched: 0, excluded: 0, newExtra: 0 });
    expect((await getItems(s.id))[0]).toMatchObject({ status: "unmatched", exclude_reason: "kept" });
  });
});
