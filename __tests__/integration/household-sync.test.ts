import { DatabaseSync } from "node:sqlite";

/**
 * Households end to end: two phones (each with its own database, keystore and settings) talk through
 * the real relay code (relay/src/worker.js over an in-memory D1). Covers start → invite → join →
 * approve → share → edit → change choices → remove, and that the relay only ever holds sealed bytes.
 */

// Each step runs migrations and several syncs on real SQLite: allow time on a slow machine.
jest.setTimeout(60000);

// ─── Phones ───

interface Phone {
  name: string;
  db: DatabaseSync;
  secure: Map<string, string>;
  mmkv: Map<string, unknown>;
}

const mockState: { phone: Phone | null } = { phone: null };
const current = () => {
  if (!mockState.phone) throw new Error("no phone selected");
  return mockState.phone;
};

function adapterFor(get: () => DatabaseSync) {
  return {
    execAsync: async (sql: string) => {
      get().exec(sql);
    },
    runAsync: async (sql: string, ...params: unknown[]) => {
      const flat = params.length === 1 && Array.isArray(params[0]) ? (params[0] as unknown[]) : params;
      const r = get().prepare(sql).run(...(flat as never[]));
      return { changes: Number(r.changes), lastInsertRowId: Number(r.lastInsertRowid) };
    },
    getAllAsync: async (sql: string, ...params: unknown[]) => {
      const flat = params.length === 1 && Array.isArray(params[0]) ? (params[0] as unknown[]) : params;
      return get().prepare(sql).all(...(flat as never[]));
    },
    getFirstAsync: async (sql: string, ...params: unknown[]) => {
      const flat = params.length === 1 && Array.isArray(params[0]) ? (params[0] as unknown[]) : params;
      return get().prepare(sql).get(...(flat as never[])) ?? null;
    },
    withTransactionAsync: async (fn: () => Promise<void>) => {
      const db = get();
      if (db.isTransaction) return fn();
      db.exec("BEGIN");
      try {
        await fn();
        db.exec("COMMIT");
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
  };
}

const mockAdapter = adapterFor(() => current().db);

jest.mock("../../database", () => ({
  getDatabase: () => mockAdapter,
}));

jest.mock("expo-secure-store", () => ({
  getItemAsync: async (k: string) => current().secure.get(k) ?? null,
  setItemAsync: async (k: string, v: string) => {
    current().secure.set(k, v);
  },
  deleteItemAsync: async (k: string) => {
    current().secure.delete(k);
  },
}));

jest.mock("react-native-mmkv", () => ({
  MMKV: jest.fn().mockImplementation(() => ({
    getBoolean: (k: string) => current().mmkv.get(k) as boolean | undefined,
    getNumber: (k: string) => current().mmkv.get(k) as number | undefined,
    getString: (k: string) => current().mmkv.get(k) as string | undefined,
    set: (k: string, v: unknown) => {
      current().mmkv.set(k, v);
    },
    delete: (k: string) => {
      current().mmkv.delete(k);
    },
    contains: (k: string) => current().mmkv.has(k),
    getAllKeys: () => [...current().mmkv.keys()],
    addOnValueChangedListener: () => ({ remove: () => {} }),
  })),
}));

jest.mock("expo-crypto", () => {
  const c = require("node:crypto");
  return {
    getRandomBytes: (n: number) => new Uint8Array(c.randomBytes(n)),
    CryptoDigestAlgorithm: { SHA256: "SHA-256" },
    digestStringAsync: async (_alg: string, text: string) => c.createHash("sha256").update(text).digest("hex"),
  };
});

import { runMigrations } from "../../database/migrations";
import { handle } from "../../relay/src/worker";
import {
  approveJoin,
  checkJoin,
  createInvite,
  getJoinRequests,
  leaveHousehold,
  parseInviteLink,
  removeMember,
  requestToJoin,
  setSharingChoices,
  startHousehold,
} from "../../services/household/household";
import { syncHousehold } from "../../services/household/sync";
import { getActiveHousehold, getHousehold, getItems, getMembers } from "../../services/household/store";
import { setRelayUrl } from "../../services/household/device";
import { getDataVersion } from "../../services/settings";

// ─── Relay (real worker over node:sqlite) ───

const relayDb = new DatabaseSync(":memory:");
relayDb.exec(require("node:fs").readFileSync(require("node:path").join(__dirname, "../../relay/schema.sql"), "utf8"));
const d1stmt = (sql: string, args: unknown[] = []) => ({
  bind: (...a: unknown[]) => d1stmt(sql, a),
  first: async () => relayDb.prepare(sql).get(...(args as never[])) ?? null,
  all: async () => ({ results: relayDb.prepare(sql).all(...(args as never[])) }),
  run: async () => ({ meta: { changes: Number(relayDb.prepare(sql).run(...(args as never[])).changes) } }),
});
const relayEnv = {
  DB: {
    prepare: (sql: string) => d1stmt(sql),
    batch: async (list: { run: () => Promise<unknown> }[]) => {
      for (const s of list) await s.run();
    },
  },
};
const RELAY = "https://relay.test";

beforeAll(() => {
  jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate", "queueMicrotask"] });
  global.fetch = (async (url: string, init: RequestInit) => {
    const { signal: _signal, ...rest } = init ?? {};
    return handle(new Request(url, rest), relayEnv);
  }) as typeof fetch;
});

afterAll(() => jest.useRealTimers());

// ─── Helpers ───

async function newPhone(name: string): Promise<Phone> {
  const phone: Phone = { name, db: new DatabaseSync(":memory:"), secure: new Map(), mmkv: new Map() };
  mockState.phone = phone;
  await runMigrations(mockAdapter as never);
  phone.db.prepare("INSERT INTO users (id, name) VALUES ('default-user', ?)").run(name);
  setRelayUrl(RELAY);
  return phone;
}

const on = (p: Phone) => {
  mockState.phone = p;
};

let n = 0;
function addCategory(p: Phone, name: string): string {
  const id = `cat-${name.toLowerCase().replace(/\W/g, "")}`;
  p.db.prepare("INSERT INTO categories (id, user_id, name, icon, color, is_active) VALUES (?, 'default-user', ?, 'x', '#000', 1)").run(id, name);
  return id;
}

function addSpend(p: Phone, categoryId: string, amount: number, merchant: string, date = today(), split?: number): string {
  const id = `exp-${++n}`;
  p.db
    .prepare(
      `INSERT INTO expenses (id, user_id, amount, date, category_id, status, nature, source, merchant_name, split_original_amount, created_at, updated_at)
       VALUES (?, 'default-user', ?, ?, ?, 'approved', 'realized', 'manual', ?, ?, datetime('now'), datetime('now'))`,
    )
    .run(id, amount, date, categoryId, merchant, split ?? null);
  return id;
}

function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

async function sync(p: Phone) {
  on(p);
  const r = await syncHousehold();
  if (r.error) throw new Error(`${p.name} sync failed: ${r.error}`);
  return r;
}

async function othersItems(p: Phone) {
  on(p);
  const h = (await getHousehold())!;
  return (await getItems(h.id)).filter((i) => i.member_id !== h.my_member_id);
}

// ─── The story ───

let sourav: Phone;
let aastha: Phone;

test("start, invite, join with matching codes, approve", async () => {
  sourav = await newPhone("Sourav");
  const souravGroceries = addCategory(sourav, "Grocery");
  const souravShopping = addCategory(sourav, "Shopping");
  addSpend(sourav, souravGroceries, 2300, "BigBasket");
  addSpend(sourav, souravShopping, 4800, "Myntra");
  const souravRent = addCategory(sourav, "Rent");
  addSpend(sourav, souravRent, 25000, "Landlord");

  const h = await startHousehold("Home", "Sourav");
  expect(h.role).toBe("creator");
  await sync(sourav);

  const invite = await createInvite();
  expect(invite.link).toMatch(/^https:\/\/souravbaid\.com\/join#/);
  // The secret is only in the fragment, which never reaches a server.
  expect(invite.link.split("#")[0]).not.toContain("s=");

  aastha = await newPhone("Aastha");
  addCategory(aastha, "Groceries");
  const link = parseInviteLink(invite.link)!;
  expect(link.householdName).toBe("Home");
  expect(link.inviterName).toBe("Sourav");
  const joinerCode = await requestToJoin(link, "Aastha");
  expect((await checkJoin()).status).toBe("waiting");

  on(sourav);
  const [req] = await getJoinRequests();
  expect(req.name).toBe("Aastha");
  expect(req.code).toBe(joinerCode);
  await approveJoin(req);

  on(aastha);
  expect((await checkJoin()).status).toBe("joined");
  const ah = (await getActiveHousehold())!;
  expect(ah.name).toBe("Home");
  expect((await getMembers(ah.id)).map((m) => m.name).sort()).toEqual(["Aastha", "Sourav"]);
});

test("someone joining gets each category's sharing rule, not all of them shared", async () => {
  const { getHouseholdCategories } = require("../../services/household/store");
  on(aastha);
  const list: { name: string; shared_default: number }[] = await getHouseholdCategories((await getActiveHousehold())!.id);
  const rule = (name: string) => list.find((c) => c.name === name)?.shared_default;
  expect(rule("Grocery & Supplies")).toBe(1);
  expect(rule("Food")).toBe(0);
});

test("a shared transaction shows the icon of whoever added it, on every phone", async () => {
  const { getStatement } = require("../../services/household/statement");
  const setLook = (icon: string, color: string) =>
    sourav.db.prepare("UPDATE categories SET icon = ?, color = ? WHERE name = 'Grocery'").run(icon, color);
  const seen = async () => {
    await sync(sourav);
    await sync(aastha);
    on(aastha);
    const s = await getStatement(today().slice(0, 7));
    return s.rows.find((r: { merchant: string | null }) => r.merchant === "BigBasket")?.look;
  };
  aastha.db.prepare("UPDATE categories SET icon = 'basket-outline', color = '#111111' WHERE name = 'Groceries'").run();

  setLook("cart-outline", "#10B981");
  expect(await seen()).toEqual({ icon: "cart-outline", color: "#10B981" });

  // Changing it on their phone changes it everywhere.
  setLook("nutrition-outline", "#65A30D");
  expect(await seen()).toEqual({ icon: "nutrition-outline", color: "#65A30D" });
});

describe("telling the open screens about a sync", () => {
  const version = (p: Phone) => {
    on(p);
    return getDataVersion();
  };
  const settle = async () => {
    for (let i = 0; i < 3; i++) {
      await sync(sourav);
      await sync(aastha);
    }
  };
  const setAmount = (amount: number) =>
    sourav.db.prepare("UPDATE expenses SET amount = ?, updated_at = datetime('now') WHERE merchant_name = 'BigBasket'").run(amount);
  const theirBigBasket = async () => (await othersItems(aastha)).find((i) => i.merchant === "BigBasket")?.paid;
  /** Every relay call after the pull fails, as when the connection drops. */
  const dropAfterPull = async (p: Phone) => {
    on(p);
    const real = global.fetch;
    global.fetch = (async (url: string, init: RequestInit) => {
      if ((init?.method ?? "GET") !== "GET" && !/\/log/.test(String(url))) throw new TypeError("Network request failed");
      return real(url, init);
    }) as typeof fetch;
    try {
      return await syncHousehold();
    } finally {
      global.fetch = real;
    }
  };

  test("my own edit counts as a change once; a sync with nothing new stays quiet", async () => {
    await settle();
    setAmount(2400);
    const before = version(sourav);
    expect((await sync(sourav)).changed).toBe(true);
    expect(version(sourav)).toBe(before + 1);

    expect((await sync(sourav)).changed).toBe(false);
    expect(version(sourav)).toBe(before + 1);
  });

  test("an item another member holds under the same id doesn't count as a change on every sync", async () => {
    await settle();
    on(sourav);
    const h = (await getActiveHousehold())!;
    const aasthaId = (await getMembers(h.id)).find((m) => m.name === "Aastha")!.id;
    // As with three people, two of them owing the third (net:<member>): the row is hers, so mine is never stored.
    const giveTo = (member: string, p = sourav) => {
      on(p);
      return p.db.prepare("UPDATE household_items SET member_id = ? WHERE id = ?").run(member, `net:${aasthaId}`).changes;
    };
    expect(giveTo(aasthaId)).toBe(1);
    const before = version(sourav);
    for (let i = 0; i < 3; i++) expect((await sync(sourav)).changed).toBe(false);
    expect(version(sourav)).toBe(before);

    // The phone it is re-sent to doesn't store it either, so stays quiet too.
    expect(giveTo("third-member", aastha)).toBe(1);
    const herBefore = version(aastha);
    expect((await sync(aastha)).changed).toBe(false);
    expect(version(aastha)).toBe(herBefore);

    giveTo(h.my_member_id);
    giveTo(h.my_member_id, aastha);
  });

  test("what arrived before the connection dropped is still shown, and so is the error clearing", async () => {
    await settle();
    setAmount(2300);
    await sync(sourav);
    const before = version(aastha);
    const r = await dropAfterPull(aastha);
    expect(r.error).toBe("offline");
    expect(await theirBigBasket()).toBe(2300);
    expect(version(aastha)).toBe(before + 1);

    // The next one works: nothing new came, but "Offline" must go from the screen.
    await sync(aastha);
    expect(version(aastha)).toBe(before + 2);
    await sync(aastha);
    expect(version(aastha)).toBe(before + 2);
  });
});

test("household spending is shown; bills split by hand are shared; each phone keeps its own Hisaab and budget in step", async () => {
  const { getMemberLinks } = require("../../services/household/shares");
  const { splitExistingExpense } = require("../../services/expense-splits");
  on(aastha);
  const groceries = aastha.db.prepare("SELECT id FROM categories WHERE name = 'Groceries'").get() as { id: string };
  const zepto = addSpend(aastha, groceries.id, 1100, "Zepto");

  for (let i = 0; i < 2; i++) {
    await sync(sourav);
    await sync(aastha);
  }

  // Arth never splits by itself (4.28.2): his grocery bill is only shown, not split.
  on(sourav);
  const bbRow = () => sourav.db.prepare("SELECT id, amount, split_original_amount FROM expenses WHERE merchant_name = 'BigBasket'").get() as { id: string; amount: number; split_original_amount: number | null };
  expect([bbRow().amount, bbRow().split_original_amount]).toEqual([2300, null]);

  // Each splits their bills by hand, the ordinary way.
  const sh = (await getActiveHousehold())!;
  const aasthaPerson = (await getMemberLinks(sh.id)).get((await getMembers(sh.id)).find((m) => m.name === "Aastha")!.id);
  const landlord = (sourav.db.prepare("SELECT id FROM expenses WHERE merchant_name = 'Landlord'").get() as { id: string }).id;
  for (const id of [bbRow().id, landlord]) await splitExistingExpense(id, { paidBy: "me", splitMode: "equal", personId: aasthaPerson }, { skipAutoApprove: true });
  on(aastha);
  const ah0 = (await getActiveHousehold())!;
  const souravPerson = (await getMemberLinks(ah0.id)).get((await getMembers(ah0.id)).find((m) => m.name === "Sourav")!.id);
  await splitExistingExpense(zepto, { paidBy: "me", splitMode: "equal", personId: souravPerson }, { skipAutoApprove: true });
  for (let i = 0; i < 2; i++) {
    await sync(sourav);
    await sync(aastha);
  }
  on(sourav);
  expect([bbRow().amount, bbRow().split_original_amount]).toEqual([1150, 2300]);

  // Aastha sees his split bills in full, with what she owes; nothing of the rest (Shopping isn't a
  // household category, and monthly totals of personal spending were dropped in 4.28.2).
  const fromSourav = await othersItems(aastha);
  const tx = fromSourav.filter((i) => i.kind === "tx").sort((x, y) => x.paid! - y.paid!);
  expect(tx.map((t) => [t.category_name, t.merchant, t.paid, t.my_share])).toEqual([
    ["Grocery & Supplies", "BigBasket", 2300, 1150],
    ["Rent & Utilities", "Landlord", 25000, 12500],
  ]);
  const aasthaId = (await getActiveHousehold())!.my_member_id;
  void aasthaId;
  on(aastha);
  const aasthaMe = (await getActiveHousehold())!.my_member_id;
  expect(tx.map((t) => JSON.parse(t.payload_json!).owes[aasthaMe])).toEqual([1150, 12500]);
  expect(fromSourav.filter((i) => i.kind === "total")).toEqual([]);

  // On Aastha's phone: her half of his bills is in her budget ("Paid by Sourav") and her Hisaab.
  const mine = aastha.db.prepare("SELECT amount, description, category_id FROM expenses WHERE household_ref IS NOT NULL ORDER BY amount").all() as { amount: number; description: string; category_id: string | null }[];
  expect(mine.map((m) => [m.amount, m.description])).toEqual([[1150, "Paid by Sourav"], [12500, "Paid by Sourav"]]);
  expect(mine[0].category_id).toBe(groceries.id);

  const { getBalances } = require("../../services/household/settle");
  // Sourav: she owes him 1150 + 12500 - 550 (her Zepto, split) = 13100. Both phones agree.
  on(sourav);
  const [sb] = await getBalances((await getActiveHousehold())!);
  expect(sb.amount).toBe(13100);
  on(aastha);
  const [ab] = await getBalances((await getActiveHousehold())!);
  expect(ab.amount).toBe(-13100);
  expect(ab.theirs).toBe(-13100);
});

test("each phone shows a shared bill's merchant under its own name for it", async () => {
  const { getStatement } = require("../../services/household/statement");
  // Aastha calls Sourav's landlord by name in her merchant list; Sourav doesn't.
  aastha.db
    .prepare("INSERT INTO merchant_aliases (id, user_id, sms_name, canonical_name, category_id) VALUES ('al-1', 'default-user', 'Landlord', 'Mr Sharma (rent)', NULL)")
    .run();
  const aliasesBefore = (aastha.db.prepare("SELECT COUNT(*) AS n FROM merchant_aliases").get() as { n: number }).n;
  await sync(sourav);
  await sync(aastha);

  on(aastha);
  // Her copy of his bill: her name for the merchant, his name kept as where it came from.
  expect(aastha.db.prepare("SELECT merchant_name, raw_merchant_name FROM expenses WHERE household_ref IS NOT NULL AND amount = 12500").get()).toEqual({
    merchant_name: "Mr Sharma (rent)",
    raw_merchant_name: "Landlord",
  });
  const merchants = (await getStatement(today().slice(0, 7))).rows.map((r: { merchant: string | null }) => r.merchant);
  expect(merchants).toContain("Mr Sharma (rent)");
  expect(merchants).not.toContain("Landlord");
  // Reading his names teaches her phone nothing: her merchant list stays hers.
  expect((aastha.db.prepare("SELECT COUNT(*) AS n FROM merchant_aliases").get() as { n: number }).n).toBe(aliasesBefore);

  // His phone still says Landlord.
  on(sourav);
  expect((await getStatement(today().slice(0, 7))).rows.map((r: { merchant: string | null }) => r.merchant)).toContain("Landlord");

  // She renames her copy: the next sync keeps her name, and the statement follows it.
  const { updateExpense } = require("../../services/expense-crud");
  on(aastha);
  const copy = aastha.db.prepare("SELECT id FROM expenses WHERE household_ref IS NOT NULL AND amount = 12500").get() as { id: string };
  await updateExpense(copy.id, { merchant_name: "Flat rent" });
  await sync(sourav);
  await sync(aastha);
  on(aastha);
  expect((aastha.db.prepare("SELECT merchant_name FROM expenses WHERE id = ?").get(copy.id) as { merchant_name: string }).merchant_name).toBe("Flat rent");
  expect((await getStatement(today().slice(0, 7))).rows.map((r: { merchant: string | null }) => r.merchant)).toContain("Flat rent");
});

test("settling up moves both Hisaabs to zero", async () => {
  const { recordSettleUp, getBalances } = require("../../services/household/settle");
  on(aastha);
  const souravMember = (await getMembers((await getActiveHousehold())!.id)).find((m) => m.name === "Sourav")!;
  await recordSettleUp({ memberId: souravMember.id, amount: 13100, date: today(), paidBy: "me" });
  await sync(aastha);
  await sync(sourav);
  await sync(aastha);
  on(sourav);
  expect((await getBalances((await getActiveHousehold())!))[0].amount).toBe(0);
  on(aastha);
  const [ab] = await getBalances((await getActiveHousehold())!);
  expect([ab.amount, ab.theirs]).toEqual([0, 0]);
});

test("everything already in Sourav's Hisaab with her reaches Aastha: settle-ups, opening balance", async () => {
  const { getBalances } = require("../../services/household/settle");
  const { getMemberLinks } = require("../../services/household/shares");
  on(sourav);
  const sh = (await getActiveHousehold())!;
  const aasthaId = (await getMembers(sh.id)).find((m) => m.name === "Aastha")!.id;
  const personId = (await getMemberLinks(sh.id)).get(aasthaId);
  // Recorded on Sourav's phone by hand, before or outside the household: she started owing 2,000
  // and later paid him back 5,000.
  sourav.db.prepare("UPDATE hisaab_persons SET initial_balance = 2000 WHERE id = ?").run(personId);
  sourav.db
    .prepare("INSERT INTO hisaab_entries (id, hisaab_person_id, amount, description, date, type, created_at) VALUES ('manual-settle', ?, 5000, 'GPay', '2026-09-10', 'settlement', datetime('now'))")
    .run(personId);
  await sync(sourav);
  await sync(aastha);
  await sync(sourav);
  await sync(aastha);

  on(sourav);
  const [sb] = await getBalances((await getActiveHousehold())!);
  on(aastha);
  const [ab] = await getBalances((await getActiveHousehold())!);
  expect(sb.amount).toBe(-3000); // he now owes her 3,000
  expect(ab.amount).toBe(3000);
  expect(ab.theirs).toBe(3000); // both phones agree
  const mirrored = aastha.db.prepare("SELECT type, amount, description FROM hisaab_entries WHERE household_ref IS NOT NULL AND description LIKE '%GPay%'").get();
  expect(mirrored).toEqual({ type: "debit", amount: 5000, description: "GPay" });

  // Back to square for the next steps.
  sourav.db.prepare("DELETE FROM hisaab_entries WHERE id = 'manual-settle'").run();
  sourav.db.prepare("UPDATE hisaab_persons SET initial_balance = 0 WHERE id = ?").run(personId);
  await sync(sourav);
  await sync(aastha);
  on(aastha);
  expect((await getBalances((await getActiveHousehold())!))[0].amount).toBe(0);
});

test("money Aastha sends Sourav is a settle-up, counted once when both put it down", async () => {
  const { getBalances } = require("../../services/household/settle");
  const { getMemberLinks } = require("../../services/household/shares");
  const { splitExistingExpense } = require("../../services/expense-splits");
  // She sends him 5,000 and puts it down as a transfer to him, on him in full.
  on(aastha);
  const ah = (await getActiveHousehold())!;
  const souravPerson = (await getMemberLinks(ah.id)).get((await getMembers(ah.id)).find((m) => m.name === "Sourav")!.id);
  const family = addCategory(aastha, "Family");
  const transfer = addSpend(aastha, family, 5000, "SOURAV  BAID");
  aastha.db.prepare("UPDATE expenses SET description = 'Bf' WHERE id = ?").run(transfer);
  await splitExistingExpense(transfer, { paidBy: "me", splitMode: "they_owe_full", personId: souravPerson }, { skipAutoApprove: true });
  await sync(aastha);
  await sync(sourav);

  // On his phone it's her paying him back: no "Paid by Aastha" spend in his budget.
  on(sourav);
  expect(sourav.db.prepare("SELECT COUNT(*) AS n FROM expenses WHERE household_ref IS NOT NULL AND merchant_name = 'SOURAV  BAID'").get()).toEqual({ n: 0 });
  expect(sourav.db.prepare("SELECT type, amount, description FROM hisaab_entries WHERE household_ref IS NOT NULL AND amount = 5000").all()).toEqual([
    { type: "settlement", amount: 5000, description: "Settle-up · Bf" },
  ]);
  expect((await getBalances((await getActiveHousehold())!))[0].amount).toBe(-5000);

  // He also marks the money coming in as her settlement. Still one payment, on both phones.
  const sh = (await getActiveHousehold())!;
  const aasthaPerson = (await getMemberLinks(sh.id)).get((await getMembers(sh.id)).find((m) => m.name === "Aastha")!.id);
  sourav.db
    .prepare("INSERT INTO hisaab_entries (id, hisaab_person_id, amount, description, date, type, created_at) VALUES ('his-settle', ?, 5000, 'Settlement from Aastha — Aastha', ?, 'settlement', datetime('now'))")
    .run(aasthaPerson, today());
  for (let i = 0; i < 2; i++) {
    await sync(sourav);
    await sync(aastha);
  }
  on(sourav);
  const [sb] = await getBalances((await getActiveHousehold())!);
  on(aastha);
  const [ab] = await getBalances((await getActiveHousehold())!);
  expect([sb.amount, ab.amount, ab.theirs]).toEqual([-5000, 5000, 5000]);
  expect(sourav.db.prepare("SELECT COUNT(*) AS n FROM hisaab_entries WHERE household_ref IS NOT NULL AND amount = 5000").get()).toEqual({ n: 0 });
  expect(aastha.db.prepare("SELECT COUNT(*) AS n FROM hisaab_entries WHERE household_ref IS NOT NULL AND amount = 5000").get()).toEqual({ n: 0 });

  // A settle-up only he put down reads as one on her phone, not in his words.
  sourav.db
    .prepare("INSERT INTO hisaab_entries (id, hisaab_person_id, amount, description, date, type, created_at) VALUES ('his-rent', ?, 700, 'Settlement from Aastha — rent', ?, 'settlement', datetime('now'))")
    .run(aasthaPerson, today());
  await sync(sourav);
  await sync(aastha);
  expect(aastha.db.prepare("SELECT type, description FROM hisaab_entries WHERE household_ref IS NOT NULL AND amount = 700").get()).toEqual({ type: "debit", description: "Settle-up · rent" });

  // Back to square.
  aastha.db.prepare("UPDATE expenses SET deleted_at = datetime('now') WHERE id = ?").run(transfer);
  sourav.db.prepare("DELETE FROM hisaab_entries WHERE id IN ('his-settle', 'his-rent')").run();
  for (let i = 0; i < 2; i++) {
    await sync(sourav);
    await sync(aastha);
  }
  on(aastha);
  expect((await getBalances((await getActiveHousehold())!))[0].amount).toBe(0);
});

test("a settle-up from her phone can be put in his account: tied to his bank's credit, or recorded in one he picks", async () => {
  const { getBalances, recordSettleUp } = require("../../services/household/settle");
  const { findAccountMatches, putInMyAccount, isMirroredPayment } = require("../../services/household/settle-to-account");
  const { getBalanceAsOfDate } = require("../../services/hisaab");
  on(aastha);
  const ah = (await getActiveHousehold())!;
  const souravMember = (await getMembers(ah.id)).find((m) => m.name === "Sourav")!;
  // She sends him 4,000 and 2,500, and records that he sent her 1,200.
  await recordSettleUp({ memberId: souravMember.id, amount: 4000, date: today(), paidBy: "me" });
  await recordSettleUp({ memberId: souravMember.id, amount: 2500, date: today(), paidBy: "me" });
  await recordSettleUp({ memberId: souravMember.id, amount: 1200, date: today(), paidBy: "them" });
  await sync(aastha);
  await sync(sourav);

  on(sourav);
  const copies = () =>
    sourav.db.prepare("SELECT * FROM hisaab_entries WHERE household_ref IS NOT NULL AND amount IN (4000, 2500, 1200) ORDER BY amount").all() as never[];
  expect(copies().map((e: { type: string; amount: number }) => [e.type, e.amount])).toEqual([
    ["debit", 1200],
    ["settlement", 2500],
    ["settlement", 4000],
  ]);
  expect(copies().every((e) => isMirroredPayment(e))).toBe(true);
  const aasthaPerson = (copies()[0] as { hisaab_person_id: string }).hisaab_person_id;
  const before = await getBalanceAsOfDate(aasthaPerson, "2099-12-31");
  const sh = (await getActiveHousehold())!;
  const balanceBefore = (await getBalances(sh))[0].amount;

  // His bank shows the 4,000 coming in and the 1,200 going out, plus an unrelated 4,000 credit two weeks back.
  sourav.db.prepare("INSERT INTO financial_accounts (id, user_id, account_identifier, bank_name, account_type) VALUES ('acc-sbi', 'default-user', '0101', 'SBI', 'savings')").run();
  const ins = sourav.db.prepare(
    `INSERT INTO expenses (id, user_id, account_id, amount, date, status, nature, source, merchant_name, created_at, updated_at)
     VALUES (?, 'default-user', 'acc-sbi', ?, ?, 'approved', ?, 'sms_auto', ?, datetime('now'), datetime('now'))`,
  );
  const twoWeeksAgo = new Date(Date.now() - 14 * 86400000).toISOString().slice(0, 10);
  ins.run("bank-in", 4000, today(), "credit", "AASTHA");
  ins.run("bank-old", 4000, twoWeeksAgo, "credit", "SALARY");
  // The bank names the money out by a made-up UPI id, not by her name.
  ins.run("bank-out", 1200, today(), "realized", "9000000001@okbank");

  const byAmount = (a: number) => copies().find((e: { amount: number }) => e.amount === a)! as never;
  const inMatches = await findAccountMatches(byAmount(4000));
  expect(inMatches.map((m: { expenseId: string }) => m.expenseId)).toEqual(["bank-in"]);
  expect(inMatches[0].accountLabel).toBe("SBI ••••0101");
  expect((await findAccountMatches(byAmount(1200))).map((m: { expenseId: string }) => m.expenseId)).toEqual(["bank-out"]);
  expect(await findAccountMatches(byAmount(2500))).toEqual([]);

  // 4,000: tied to the bank's credit. 1,200: tied to the bank's debit. 2,500: recorded in the account he picks.
  await putInMyAccount(byAmount(4000), { expenseId: "bank-in" });
  await putInMyAccount(byAmount(1200), { expenseId: "bank-out" });
  await putInMyAccount(byAmount(2500), { accountId: "acc-sbi" });

  // Her copies step aside at once; his own entries take their place, each in his account.
  expect(copies()).toEqual([]);
  const mine = sourav.db
    .prepare(
      `SELECT h.type, h.amount, h.settlement_source, x.account_id, x.nature FROM hisaab_entries h JOIN expenses x ON x.id = h.linked_expense_id
       WHERE h.household_ref IS NULL AND h.hisaab_person_id = ? AND h.amount IN (4000, 2500, 1200) ORDER BY h.amount`,
    )
    .all(aasthaPerson);
  expect(mine).toEqual([
    { type: "debit", amount: 1200, settlement_source: "linked", account_id: "acc-sbi", nature: "realized" },
    { type: "settlement", amount: 2500, settlement_source: "created", account_id: "acc-sbi", nature: "credit" },
    { type: "settlement", amount: 4000, settlement_source: "linked", account_id: "acc-sbi", nature: "credit" },
  ]);
  // Money he sent her to settle up is a transfer, not spending, as on Together's Settle up.
  expect(sourav.db.prepare("SELECT reclassified_as_transfer AS r FROM expenses WHERE id = 'bank-out'").get()).toEqual({ r: 1 });
  // The bank's credit isn't counted twice, and the old one stays untouched.
  expect(sourav.db.prepare("SELECT COUNT(*) AS n FROM expenses WHERE nature = 'credit' AND amount = 4000 AND deleted_at IS NULL").get()).toEqual({ n: 2 });
  // Same balance with her as before: one payment, counted once.
  expect(await getBalanceAsOfDate(aasthaPerson, "2099-12-31")).toBe(before);
  for (let i = 0; i < 2; i++) {
    await sync(sourav);
    await sync(aastha);
  }
  on(sourav);
  expect(copies()).toEqual([]);
  expect((await getBalances((await getActiveHousehold())!))[0].amount).toBe(balanceBefore);
  on(aastha);
  expect((await getBalances((await getActiveHousehold())!))[0].amount).toBe(-balanceBefore);
  // On her phone each payment is still there once: his tied entries don't come back as extra ones.
  expect(aastha.db.prepare("SELECT COUNT(*) AS n FROM hisaab_entries WHERE household_ref IS NOT NULL AND amount IN (4000, 2500, 1200)").get()).toEqual({ n: 0 });

  // Deleting his tied entries only unlinks: the bank's own transactions stay.
  on(sourav);
  const { deleteEntry } = require("../../services/hisaab");
  for (const row of sourav.db
    .prepare("SELECT id FROM hisaab_entries WHERE household_ref IS NULL AND hisaab_person_id = ? AND amount IN (4000, 2500, 1200)")
    .all(aasthaPerson) as { id: string }[])
    await deleteEntry(row.id);
  expect(sourav.db.prepare("SELECT id FROM expenses WHERE id IN ('bank-in', 'bank-out') AND deleted_at IS NULL ORDER BY id").all()).toEqual([
    { id: "bank-in" },
    { id: "bank-out" },
  ]);
  expect(sourav.db.prepare("SELECT reclassified_as_transfer AS r FROM expenses WHERE id = 'bank-out'").get()).toEqual({ r: 0 });
  // Her copies come back at once, ready to be put in an account again.
  expect(copies()).toHaveLength(3);
  await sync(sourav);
  expect(copies()).toHaveLength(3);

  // Back to square: he pays the 5,300 back (she records it), and his bank rows go.
  sourav.db.prepare("UPDATE expenses SET deleted_at = datetime('now') WHERE account_id = 'acc-sbi'").run();
  on(aastha);
  await recordSettleUp({ memberId: souravMember.id, amount: 5300, date: today(), paidBy: "them" });
  for (let i = 0; i < 2; i++) {
    await sync(aastha);
    await sync(sourav);
  }
  on(sourav);
  expect((await getBalances((await getActiveHousehold())!))[0].amount).toBe(0);
});

test("a bill put on Sourav's card is filed against his card transaction, and both Hisaabs agree", async () => {
  const { getMemberLinks, sharedInfoFor } = require("../../services/household/shares");
  const { splitExistingExpense, removeSplit } = require("../../services/expense-splits");
  const { getBalances } = require("../../services/household/settle");
  const { getStatement } = require("../../services/household/statement");
  const { getUnfiledPaidBills, fileToAccount } = require("../../services/household/paid-bills");

  // Aastha shops on Sourav's card: her Arth reads the SMS, and she records that Sourav paid and
  // she owes him all of it.
  on(aastha);
  const ah = (await getActiveHousehold())!;
  const souravId = (await getMembers(ah.id)).find((m) => m.name === "Sourav")!.id;
  const souravPerson = (await getMemberLinks(ah.id)).get(souravId);
  const shopping = addCategory(aastha, "Shopping & Gifts");
  const nykaa = addSpend(aastha, shopping, 3737, "RAZ*NYKAA");
  await splitExistingExpense(nykaa, { paidBy: souravPerson, splitMode: "i_owe_full", personId: souravPerson }, { skipAutoApprove: true });
  const info = (await sharedInfoFor(ah, [nykaa])).get(nykaa);
  expect(info).toEqual({ split: "custom", owes: { [ah.my_member_id]: 3737 }, paidBy: souravId });

  // The same purchase on Sourav's phone, from his card's SMS.
  on(sourav);
  const card = (sourav.db.prepare("SELECT id FROM categories WHERE name = 'Shopping'").get() as { id: string }).id;
  const his = addSpend(sourav, card, 3737, "RAZ*NYKAA");
  for (let i = 0; i < 2; i++) {
    await sync(aastha);
    await sync(sourav);
  }

  // Filed by itself: his card keeps the whole bill, his budget nothing, Aastha owes him 3,737.
  const e = sourav.db.prepare("SELECT amount, split_original_amount, split_hisaab_entry_id FROM expenses WHERE id = ?").get(his) as {
    amount: number;
    split_original_amount: number;
    split_hisaab_entry_id: string;
  };
  expect([e.amount, e.split_original_amount]).toEqual([0, 3737]);
  const entry = sourav.db.prepare("SELECT type, amount, description, linked_expense_id, household_ref FROM hisaab_entries WHERE id = ?").get(e.split_hisaab_entry_id) as {
    type: string;
    amount: number;
    description: string;
    linked_expense_id: string;
    household_ref: string | null;
  };
  expect([entry.type, entry.amount, entry.description, entry.linked_expense_id]).toEqual(["debit", 3737, "RAZ*NYKAA", his]);
  expect(entry.household_ref).not.toBeNull();
  // No "Paid by Aastha" expense: the spend is his.
  expect(sourav.db.prepare("SELECT COUNT(*) AS n FROM expenses WHERE household_ref IS NOT NULL AND merchant_name = 'RAZ*NYKAA'").get()).toEqual({ n: 0 });
  // His transaction doesn't go back out as a second copy of the bill.
  on(aastha);
  expect((await othersItems(aastha)).filter((i) => i.merchant === "RAZ*NYKAA")).toEqual([]);

  // Together shows it as Sourav's bill on both phones, and both Hisaabs agree.
  on(sourav);
  const sh = (await getActiveHousehold())!;
  const row = (await getStatement(today().slice(0, 7)))!.rows.find((r: { merchant: string }) => r.merchant === "RAZ*NYKAA");
  expect([row.member.name, row.relation.kind, row.relation.amount]).toEqual(["Sourav", "owes_you", 3737]);
  expect((await getBalances(sh))[0].amount).toBe(3737);
  on(aastha);
  const arow = (await getStatement(today().slice(0, 7)))!.rows.find((r: { merchant: string }) => r.merchant === "RAZ*NYKAA");
  expect([arow.member.name, arow.relation.kind]).toEqual(["Sourav", "you_owe"]);
  const [ab] = await getBalances(ah);
  expect([ab.amount, ab.theirs]).toEqual([-3737, -3737]);

  // She takes the split off: his transaction is his in full again.
  await removeSplit(nykaa);
  await sync(aastha);
  await sync(sourav);
  expect(sourav.db.prepare("SELECT amount, split_original_amount, split_hisaab_entry_id FROM expenses WHERE id = ?").get(his)).toEqual({
    amount: 3737,
    split_original_amount: null,
    split_hisaab_entry_id: null,
  });

  // A bill he has no transaction for yet waits in Together until he picks the account.
  on(aastha);
  const cab = addSpend(aastha, shopping, 640, "Uber");
  await splitExistingExpense(cab, { paidBy: souravPerson, splitMode: "i_owe_full", personId: souravPerson }, { skipAutoApprove: true });
  await sync(aastha);
  await sync(sourav);
  on(sourav);
  const [bill] = await getUnfiledPaidBills(sh);
  expect([bill.merchant, bill.bill, bill.owed, bill.from]).toEqual(["Uber", 640, 640, "Aastha"]);
  sourav.db
    .prepare("INSERT INTO financial_accounts (id, user_id, account_identifier, bank_name, account_type) VALUES ('acc-hdfc', 'default-user', '1234', 'HDFC', 'credit_card')")
    .run();
  const added = await fileToAccount(bill, "acc-hdfc");
  expect(sourav.db.prepare("SELECT account_id, amount, split_original_amount, merchant_name FROM expenses WHERE id = ?").get(added)).toEqual({
    account_id: "acc-hdfc",
    amount: 0,
    split_original_amount: 640,
    merchant_name: "Uber",
  });
  expect(await getUnfiledPaidBills(sh)).toEqual([]);

  // Back to square for the next steps: once she takes the bill away, his copy is unfiled.
  on(aastha);
  await removeSplit(cab);
  aastha.db.prepare("DELETE FROM expenses WHERE id IN (?, ?)").run(nykaa, cab);
  await sync(aastha);
  await sync(sourav);
  expect(sourav.db.prepare("SELECT amount, split_original_amount FROM expenses WHERE id = ?").get(added)).toEqual({ amount: 640, split_original_amount: null });
  sourav.db.prepare("DELETE FROM expenses WHERE id IN (?, ?)").run(his, added);
  await sync(sourav);
  await sync(aastha);
  on(sourav);
  expect((await getBalances(sh))[0].amount).toBe(0);
});

test("a bill Aastha recorded as Sourav's is counted once, however his own copy arrives", async () => {
  const { getMemberLinks } = require("../../services/household/shares");
  const { splitExistingExpense, removeSplit } = require("../../services/expense-splits");
  const { approveExpense } = require("../../services/expense-crud");
  const { getBalances } = require("../../services/household/settle");
  const pb = require("../../services/household/paid-bills");

  // Aastha records four bills Sourav paid, each split equally: she owes him half.
  on(aastha);
  const ah = (await getActiveHousehold())!;
  const souravId = (await getMembers(ah.id)).find((m) => m.name === "Sourav")!.id;
  const souravPerson = (await getMemberLinks(ah.id)).get(souravId);
  const shopping = "cat-shoppinggifts";
  const theirs = async (amount: number, merchant: string) => {
    on(aastha);
    const id = addSpend(aastha, shopping, amount, merchant);
    await splitExistingExpense(id, { paidBy: souravPerson, splitMode: "equal", personId: souravPerson }, { skipAutoApprove: true });
    return id;
  };
  const both = async () => {
    for (let i = 0; i < 2; i++) {
      await sync(aastha);
      await sync(sourav);
    }
  };
  const mine: string[] = [];
  const card = (sourav.db.prepare("SELECT id FROM categories WHERE name = 'Shopping'").get() as { id: string }).id;
  const bankSms = (amount: number, merchant: string) => {
    const id = `exp-${++n}`;
    sourav.db
      .prepare(
        `INSERT INTO expenses (id, user_id, amount, date, category_id, status, nature, source, merchant_name, raw_source_text, created_at, updated_at)
         VALUES (?, 'default-user', ?, ?, ?, 'pending_review', 'realized', 'sms_auto', ?, 'Rs spent on card XX1234', datetime('now'), datetime('now'))`,
      )
      .run(id, amount, today(), card, merchant);
    mine.push(id);
    return id;
  };
  const row = (id: string) =>
    sourav.db.prepare("SELECT amount, split_original_amount FROM expenses WHERE id = ?").get(id) as { amount: number; split_original_amount: number | null };
  const entriesFor = (id: string) =>
    sourav.db.prepare("SELECT household_ref IS NOT NULL AS theirs FROM hisaab_entries WHERE linked_expense_id = ?").all(id) as { theirs: number }[];
  const sentBack = async (merchant: string) => (await othersItems(aastha)).filter((i) => i.merchant === merchant);

  const ours = [await theirs(1000, "ZARA"), await theirs(800, "SWIGGY")];
  on(sourav);
  const sh = (await getActiveHousehold())!;
  const aasthaPerson = (await getMemberLinks(sh.id)).get(ah.my_member_id);
  const zara = bankSms(1000, "ZARA RETAIL");
  const swiggy = bankSms(800, "SWIGGY");
  await both();

  // 1. Split in Catch Up with Aastha: her entry becomes the split, not a second one.
  on(sourav);
  expect((await pb.billForExpense(zara))?.merchant).toBe("ZARA");
  const out = await splitExistingExpense(zara, { paidBy: "me", splitMode: "equal", personId: aasthaPerson }, { skipAutoApprove: true });
  expect(out.householdBill).toEqual({ from: "Aastha", owed: 500 });
  expect(row(zara)).toEqual({ amount: 500, split_original_amount: 1000 });
  expect(entriesFor(zara)).toEqual([{ theirs: 1 }]);
  await approveExpense(zara);
  expect(entriesFor(zara)).toEqual([{ theirs: 1 }]);

  // 2. Approved without a split: filed at once, before any sync.
  await approveExpense(swiggy);
  expect(row(swiggy)).toEqual({ amount: 400, split_original_amount: 800 });
  expect(entriesFor(swiggy)).toEqual([{ theirs: 1 }]);

  // Neither goes back to Aastha as a second copy of her bill.
  await both();
  expect(await sentBack("ZARA RETAIL")).toEqual([]);
  expect(await sentBack("SWIGGY")).toEqual([]);

  // 3. Added to the card from "Paid for them" first: the bank SMS fills that one in.
  ours.push(await theirs(640, "UBER"));
  await both();
  on(sourav);
  const uber = (await pb.getUnfiledPaidBills(sh)).find((b: { merchant: string }) => b.merchant === "UBER");
  const added = await pb.fileToAccount(uber, "acc-hdfc");
  mine.push(added);
  const sms = { userId: "default-user", type: "debit", amount: 640, date: today(), rawBody: "Rs 640 spent on card XX1234 at UBER", rawMerchant: "UBER", transactionTime: "10:15:00" };
  expect(await pb.claimSmsForPaidBill({ ...sms, accountId: "acc-other" })).toBeNull();
  expect(await pb.claimSmsForPaidBill({ ...sms, accountId: "acc-hdfc" })).toEqual({ expenseId: added, hasAccount: true });
  expect(sourav.db.prepare("SELECT raw_source_text, transaction_time FROM expenses WHERE id = ?").get(added)).toEqual({
    raw_source_text: sms.rawBody,
    transaction_time: "10:15:00",
  });
  expect(await pb.claimSmsForPaidBill({ ...sms, accountId: "acc-hdfc" })).toBeNull();

  // 4. Split by Sourav before Aastha recorded it (the old way): "Use Aastha's entry" puts it right.
  on(sourav);
  const croma = addSpend(sourav, card, 1200, "CROMA");
  mine.push(croma);
  await splitExistingExpense(croma, { paidBy: "me", splitMode: "equal", personId: aasthaPerson }, { skipAutoApprove: true });
  expect(entriesFor(croma)).toEqual([{ theirs: 0 }]);
  ours.push(await theirs(1200, "CROMA"));
  await both();
  on(sourav);
  const cromaBill = (await pb.getUnfiledPaidBills(sh)).find((b: { merchant: string }) => b.merchant === "CROMA");
  expect((await pb.splitCandidatesFor(cromaBill)).map((c: { id: string }) => c.id)).toEqual([croma]);
  expect(await pb.linkExpenseToBill(cromaBill, croma)).toBe(true);
  expect(entriesFor(croma)).toEqual([{ theirs: 1 }]);
  await both();
  expect(await sentBack("CROMA")).toEqual([]);

  // Each bill counted once: 500 + 400 + 320 + 600, the same on both phones.
  on(sourav);
  expect((await getBalances(sh))[0].amount).toBe(1820);
  on(aastha);
  expect((await getBalances(ah))[0].amount).toBe(-1820);

  // 5. Taking the split off his copy: her entry stays, his transaction is his in full, and syncing
  // doesn't file it again.
  on(sourav);
  await removeSplit(zara);
  expect(row(zara)).toEqual({ amount: 1000, split_original_amount: null });
  expect(sourav.db.prepare("SELECT COUNT(*) AS n FROM hisaab_entries WHERE household_ref IS NOT NULL AND merchant_name = 'ZARA'").get()).toEqual({ n: 1 });
  await both();
  expect(row(zara)).toEqual({ amount: 1000, split_original_amount: null });
  on(sourav);
  expect(await pb.billForExpense(zara)).toBeNull();

  // Back to square for the next steps.
  on(aastha);
  for (const id of ours) await removeSplit(id);
  aastha.db.prepare(`DELETE FROM expenses WHERE id IN (${ours.map(() => "?").join(",")})`).run(...ours);
  await both();
  sourav.db.prepare(`DELETE FROM expenses WHERE id IN (${mine.map(() => "?").join(",")})`).run(...mine);
  await both();
  on(sourav);
  expect((await getBalances(sh))[0].amount).toBe(0);
});

test("a budget starts once the other accepts it; goals add up each person's part", async () => {
  const plans = require("../../services/household/plans");
  const month = today().slice(0, 7);
  on(sourav);
  await plans.proposeBudget({ "Grocery & Supplies": 15000, "Rent & Utilities": 25000 }, "Let's eat out less");
  await sync(sourav);
  await sync(aastha);
  on(aastha);
  let st = await plans.getBudgetState((await getActiveHousehold())!, month);
  expect(st.active).toBeNull();
  expect(st.pending.by.name).toBe("Sourav");
  await plans.acceptBudget(st.pending.id);
  await sync(aastha);
  await sync(sourav);
  on(sourav);
  st = await plans.getBudgetState((await getActiveHousehold())!, month);
  expect(st.active.amounts).toEqual({ "Grocery & Supplies": 15000, "Rent & Utilities": 25000 });
  // Rent this month: 25,000 paid by Sourav, shared.
  expect(st.lines.find((l: { category: string }) => l.category === "Rent & Utilities")).toEqual({ category: "Rent & Utilities", budget: 25000, spent: 25000 });

  const goalId = await plans.createGoal("Goa trip", 150000, `${new Date().getFullYear() + 1}-01-31`);
  await plans.setMyGoalPart(goalId, { amount: 60000 });
  await sync(sourav);
  await sync(aastha);
  on(aastha);
  await plans.setMyGoalPart(goalId, { amount: 48000 });
  await sync(aastha);
  await sync(sourav);
  on(sourav);
  const [goal] = await plans.getGoals((await getActiveHousehold())!);
  expect([goal.name, goal.target, goal.total]).toEqual(["Goa trip", 150000, 108000]);
  expect(goal.parts.map((p: { member: { name: string }; amount: number }) => [p.member.name, p.amount]).sort()).toEqual([["Aastha", 48000], ["Sourav", 60000]]);
  expect(goal.perMonthNeeded).toBeGreaterThan(0);
});

test("a savings rate shared by 5.15.8 or earlier is removed from both phones", async () => {
  on(sourav);
  const h = (await getActiveHousehold())!;
  sourav.db.prepare("UPDATE households SET share_savings_rate = 1").run();
  const add = (p: Phone) =>
    p.db.prepare("INSERT INTO household_items (household_id, id, member_id, kind, month, payload_json, updated_at) VALUES (?, 'savings:2026-11', ?, 'savings', '2026-11', '{\"rate\":30}', datetime('now'))").run(h.id, h.my_member_id);
  add(sourav);
  add(aastha);
  await sync(sourav);
  await sync(aastha);
  for (const p of [sourav, aastha]) {
    on(p);
    expect((await getItems(h.id)).filter((i) => i.kind === "savings")).toEqual([]);
  }
});

test("the relay only ever holds sealed bytes", () => {
  const blobs = (relayDb.prepare("SELECT blob FROM log").all() as { blob: string }[]).map((r) => Buffer.from(r.blob, "base64").toString("latin1"));
  const everything = JSON.stringify(relayDb.prepare("SELECT * FROM households").all()) + blobs.join("");
  for (const secret of ["BigBasket", "Zepto", "Myntra", "Aastha", "Sourav", "Groceries", "2300", "Home"]) {
    expect(everything).not.toContain(secret);
  }
});

test("deleting an expense removes it from the other phone", async () => {
  on(sourav);
  sourav.db.prepare("UPDATE expenses SET deleted_at = datetime('now') WHERE merchant_name = 'Myntra'").run();
  await sync(sourav);
  await sync(aastha);
  expect((await othersItems(aastha)).filter((i) => i.kind === "total")).toEqual([]);
});

test("a split removed by hand stays removed; making one personal takes it back, on both phones", async () => {
  const { setShareChoice } = require("../../services/household/shares");
  const { removeSplit } = require("../../services/expense-splits");
  on(sourav);
  const bbId = (sourav.db.prepare("SELECT id FROM expenses WHERE merchant_name = 'BigBasket'").get() as { id: string }).id;
  await removeSplit(bbId);
  for (let i = 0; i < 2; i++) {
    await sync(sourav);
    await sync(aastha);
  }
  // Still unsplit after syncing (in 4.28 the household split it again straight away).
  const bb = () => sourav.db.prepare("SELECT amount, split_original_amount FROM expenses WHERE id = ?").get(bbId) as { amount: number; split_original_amount: number | null };
  expect([bb().amount, bb().split_original_amount]).toEqual([2300, null]);
  // Still shown (a household category), but she owes nothing for it, and her "Paid by" copy is gone.
  const bbItem = (await othersItems(aastha)).find((t) => t.merchant === "BigBasket")!;
  expect(JSON.parse(bbItem.payload_json!).owes).toEqual({});
  expect((aastha.db.prepare("SELECT amount FROM expenses WHERE household_ref IS NOT NULL").all() as { amount: number }[]).map((r) => r.amount)).toEqual([12500]);

  // Personal: gone from her phone. The switch never splits or unsplits anything.
  on(sourav);
  await setShareChoice((await getActiveHousehold())!, bbId, { shared: false, split: "equal", myPct: null });
  await sync(sourav);
  await sync(aastha);
  expect((await othersItems(aastha)).filter((i) => i.kind === "tx").map((t) => t.merchant)).toEqual(["Landlord"]);
  expect([bb().amount, bb().split_original_amount]).toEqual([2300, null]);
});

test("turning a choice off takes what it shared back", async () => {
  on(aastha);
  await setSharingChoices({ householdCategories: false, otherTotals: false, allTransactions: false, balances: false });
  const { setShareChoice } = require("../../services/household/shares");
  const { removeSplit } = require("../../services/expense-splits");
  const zepto = (aastha.db.prepare("SELECT id FROM expenses WHERE merchant_name = 'Zepto'").get() as { id: string }).id;
  await removeSplit(zepto);
  await setShareChoice((await getActiveHousehold())!, zepto, { shared: false, split: "equal", myPct: null });
  await sync(aastha);
  await sync(sourav);
  // Settle-ups stay: they're history between the two of them, not something one person "shares".
  expect((await othersItems(sourav)).filter((i) => i.kind === "tx" || i.kind === "total")).toEqual([]);
});

test("a removed member is told, loses everything, and can't read what comes next", async () => {
  on(sourav);
  const sh = (await getActiveHousehold())!;
  const aasthaId = (await getMembers(sh.id)).find((m) => m.name === "Aastha")!.id;
  await removeMember(aasthaId);
  expect((await getActiveHousehold())!.key_version).toBe(2);
  await sync(sourav);

  on(aastha);
  const before = getDataVersion();
  await syncHousehold();
  expect(getDataVersion()).toBeGreaterThan(before); // her open screens let go of the household
  const ah = (await getHousehold())!;
  expect(ah.status).toBe("removed");
  expect(await getItems(ah.id)).toEqual([]);
  expect([...aastha.secure.keys()].some((k) => k.startsWith("arth_household_") && !k.includes("invites"))).toBe(false);

  // Sourav carries on under the new key.
  on(sourav);
  addSpend(sourav, "cat-grocery", 900, "DMart");
  const r = await syncHousehold();
  expect(r.error).toBeUndefined();
});

test("leaving: the leaver's data goes from the relay and the other phone", async () => {
  // Fresh pair: Sourav invites Aastha again.
  on(aastha);
  const { forgetHousehold } = require("../../services/household/household");
  await forgetHousehold();

  on(sourav);
  const invite = await createInvite();
  on(aastha);
  await requestToJoin(parseInviteLink(invite.link)!, "Aastha");
  on(sourav);
  await approveJoin((await getJoinRequests())[0]);
  on(aastha);
  expect((await checkJoin()).status).toBe("joined");
  await setSharingChoices({ householdCategories: true, otherTotals: false, allTransactions: true, balances: false });
  await sync(aastha);
  await sync(sourav);
  expect((await othersItems(sourav)).filter((i) => i.kind === "tx").length).toBeGreaterThan(0);

  on(aastha);
  const aasthaMember = (await getActiveHousehold())!.my_member_id;
  await leaveHousehold();
  expect(await getHousehold()).toBeNull();
  const left = relayDb.prepare("SELECT seq FROM log WHERE member = ?").all(aasthaMember) as { seq: number }[];
  expect(left.length).toBe(1); // only the "left" op

  await sync(sourav);
  expect(await othersItems(sourav)).toEqual([]);
  // Their splits stay in Sourav's Hisaab (real money), just no longer tied to the household.
  const members = await getMembers((await getActiveHousehold())!.id);
  expect(members.map((m) => m.name)).toEqual(["Sourav"]);
});

test("restored on a new phone: it carries on as the same member, and the old phone stops", async () => {
  // A backup carries the database and the household keys, but not this phone's device id.
  const file = require("node:path").join(require("node:os").tmpdir(), `arth-household-${Date.now()}.db`);
  sourav.db.exec(`VACUUM INTO '${file.split(String.fromCharCode(92)).join("/")}'`);
  const newSourav: Phone = { name: "Sourav (new phone)", db: new DatabaseSync(file), secure: new Map(sourav.secure), mmkv: new Map() };
  on(newSourav);
  setRelayUrl(RELAY);

  // The old phone sent more after the backup was made (alone in the household now, so only with
  // "every transaction" does a spend go out).
  on(sourav);
  await setSharingChoices({ householdCategories: true, otherTotals: false, allTransactions: true, balances: false });
  addSpend(sourav, "cat-grocery", 450, "Blinkit");
  await sync(sourav);
  const headBefore = (relayDb.prepare("SELECT max_seq FROM heads WHERE member = ?").get((await getActiveHousehold())!.my_member_id) as { max_seq: number }).max_seq;

  on(newSourav);
  const r = await syncHousehold();
  expect(r.error).toBeUndefined();
  const nh = (await getActiveHousehold())!;
  expect(nh.next_seq).toBeGreaterThan(headBefore);

  on(sourav);
  const old = await syncHousehold();
  expect(old.status).toBe("moved");
  expect((await getHousehold())!.status).toBe("moved");
});
