import { DatabaseSync } from "node:sqlite";

/** Paying someone back over UPI, on the REAL schema with foreign keys on. Made-up people and amounts. */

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
import { cleanupData } from "../../services/data-cleanup";
import { createExpense, deleteExpense, permanentlyDeleteExpense, permanentlyDeleteExpenses } from "../../services/expense-crud";
import { splitNewExpense } from "../../services/expense-splits";
import { createEntry, createPerson, deleteEntry, getPaybackSpend, getPerson, getPersonBalance, recordPaidBack } from "../../services/hisaab";
import { deleteAllSmsRecords } from "../../services/sms/sms-parser";
import { createExpenseFromSms } from "../../services/sms/sms-to-expense";
import { buildUpiLink, confirmUpiPayment, getMyUpiIds, getPendingUpiPayment, parseUpiAmount, startUpiPayment } from "../../services/upi-pay";
import { todayIso } from "../../utils/local-date";

const USER = "default_user";
const run = (sql: string, ...p: unknown[]) => mockDb.prepare(sql).run(...(p as never[]));
const spends = () =>
  mockDb.prepare("SELECT id, amount, status, source, account_id AS account, raw_source_text AS raw, description FROM expenses WHERE nature = 'realized' AND deleted_at IS NULL").all() as {
    id: string; amount: number; status: string; source: string; account: string | null; raw: string | null; description: string | null;
  }[];

let smsNo = 0;
interface Sms { to?: string; at?: number; parsed?: Record<string, unknown>; body?: string }
/** The bank's message about a debit, through the real pipeline. */
async function bankSms(amount: number, { to = "asha@okbank", at = Date.now(), parsed = {}, body }: Sms = {}) {
  const id = `sms-${++smsNo}`;
  const text = body ?? `Sample message ${smsNo}: Rs ${amount} debited from A/c XX0001 to ${to}. Help care@sample.com`;
  run("INSERT INTO pending_sms (id, user_id, sms_id, address, body, sms_date) VALUES (?, ?, ?, 'AA-SAMPLE', ?, ?)", id, USER, id, text, at);
  const result = await createExpenseFromSms(
    USER,
    id,
    { amount, bank: "Sample Bank", cardLast4: "0001", merchant: to, type: "upi_debit", date: todayIso(), paymentMode: "upi", accountType: "savings", ...parsed } as never,
    text,
    at,
  );
  expect(result.error).toBeNull();
  return result;
}
const pay = (over: Record<string, unknown> = {}) =>
  startUpiPayment({ personId: person, upiId: "asha@okbank", amount: 750, accountId: null, ...over });

let person: string;
beforeEach(async () => {
  mockKv.clear();
  mockDb = new DatabaseSync(":memory:");
  await runMigrations(mockAdapter as never);
  mockDb.exec("PRAGMA foreign_keys = ON");
  run("INSERT OR IGNORE INTO users (id, name) VALUES (?, 'Sample')", USER);
  run("INSERT INTO financial_accounts (id, user_id, account_identifier, bank_name, account_type, upi_ids) VALUES ('bank', ?, '0001', 'Sample Bank', 'savings', '[\"me@okbank\"]')", USER);
  run("INSERT INTO financial_accounts (id, user_id, account_identifier, bank_name, account_type) VALUES ('other', ?, '0002', 'Other Bank', 'savings')", USER);
  person = await createPerson({ owner_user_id: USER, name: "Asha Rao", upi_id: "asha@okbank" });
  await createEntry({ hisaab_person_id: person, amount: 750, date: "2026-01-01", type: "credit" });
});

describe("the UPI link", () => {
  it("fills in who, how much and why, the way UPI apps read it", () => {
    expect(buildUpiLink({ upiId: " Asha@OKBank ", name: "Asha & Rao", amount: 750.5, note: "Hisaab" })).toBe(
      "upi://pay?pa=asha@okbank&pn=Asha%20Rao&am=750.50&cu=INR&tn=Hisaab",
    );
  });
  it("refuses a wrong UPI ID or amount", () => {
    expect(() => buildUpiLink({ upiId: "asha", name: "Asha", amount: 1 })).toThrow();
    expect(() => buildUpiLink({ upiId: "asha@okbank", name: "Asha", amount: 0 })).toThrow();
  });
});

describe("recording it", () => {
  it("keeps the person's UPI ID and the payment under way until it's answered", async () => {
    expect((await getPerson(person))?.upi_id).toBe("asha@okbank");
    pay();
    expect(getPendingUpiPayment(person)?.amount).toBe(750);
    expect(getPendingUpiPayment("someone else")).toBeNull();
    expect(spends()).toHaveLength(0);
  });

  it("answer first, SMS after: one transaction, filled in from the SMS", async () => {
    await confirmUpiPayment(pay());
    expect(getPendingUpiPayment(person)).toBeNull();
    expect(await getPersonBalance(person)).toBe(0);
    await bankSms(750);
    expect(spends()).toEqual([expect.objectContaining({ amount: 750, status: "approved", account: "bank", raw: expect.stringContaining("750") })]);
    expect(await getPersonBalance(person)).toBe(0);
    // A second payment of the same amount is its own.
    await bankSms(750);
    expect(spends()).toHaveLength(2);
  });

  it("SMS first, answer after: uses the SMS's transaction", async () => {
    const pending = pay();
    const { expenseId } = await bankSms(750);
    const result = await confirmUpiPayment(pending);
    expect(result).toEqual({ expenseId, fromSms: true });
    expect(spends()).toEqual([expect.objectContaining({ status: "approved", source: "sms_auto", description: "Paid back Asha Rao" })]);
    expect(await getPersonBalance(person)).toBe(0);
  });

  it("leaves other messages alone: another amount, another account, or sent before", async () => {
    await confirmUpiPayment(pay({ accountId: "other" }));
    await bankSms(749);
    await bankSms(750);
    await bankSms(750, { at: Date.now() - 3600000 });
    expect(spends()).toHaveLength(4);
    expect(spends().filter((s) => s.source === "manual" && s.raw === null)).toHaveLength(1);
  });

  it("doesn't take a purchase from before the payment, even when its SMS is read only now", async () => {
    const pending = pay();
    await bankSms(750, { at: Date.now() - 3 * 3600000 });
    expect((await confirmUpiPayment(pending))?.fromSms).toBe(false);
    expect(spends()).toHaveLength(2);
  });

  it.each<[string, Sms]>([
    ["another UPI ID", { to: "shop@okbank" }],
    ["a card purchase", { parsed: { type: "debit", paymentMode: "credit_card", accountType: "credit_card", cardLast4: "9999" }, body: "Rs 750 spent on card XX9999 at SAMPLE SHOP" }],
    ["a UPI ID with no space after the full stop", { body: "Rs 750 debited from A/c XX0001 to shop@okbank.Not you? Call us" }],
    ["an auto-debit from the same account", { parsed: { type: "debit", paymentMode: "auto_debit" }, body: "Rs 750 debited from A/c XX0001 towards NACH SAMPLE FUND" }],
  ])("never takes %s of the same amount, in either order", async (_what, shop) => {
    // With the account picked, which is the weakest case: same account, same amount, same minute.
    await confirmUpiPayment(pay({ accountId: "bank" }));
    await bankSms(750, shop);
    expect(spends()).toHaveLength(2);
    expect(spends().filter((x) => x.raw === null)).toHaveLength(1);

    const second = pay({ accountId: "bank" });
    await bankSms(750, shop);
    expect((await confirmUpiPayment(second))?.fromSms).toBe(false);
    expect(spends()).toHaveLength(4);
  });

  it("a message naming nobody we know only counts right after the payment", async () => {
    const shop = { body: "Acct XX0001 debited for Rs 750; SAMPLE SHOP credited. UPI:000" };
    await confirmUpiPayment(pay());
    await bankSms(750, { ...shop, at: Date.now() + 3600000 });
    expect(spends()).toHaveLength(2);
    // Asha's own message, later still, finds her payment.
    await bankSms(750, { body: "Acct XX0001 debited for Rs 750; ASHA RAO credited. UPI:001", at: Date.now() + 2 * 3600000 });
    expect(spends()).toHaveLength(2);
    expect(spends().every((x) => x.raw !== null)).toBe(true);
  });

  it("two people paid the same: the message goes to the one it names", async () => {
    const bina = await createPerson({ owner_user_id: USER, name: "Bina Sen", upi_id: "bina@okbank" });
    const asha = await confirmUpiPayment(pay());
    await confirmUpiPayment(pay({ personId: bina, upiId: "bina@okbank" }));
    await bankSms(750, { body: "Acct XX0001 debited for Rs 750; ASHA RAO credited. UPI:001" });
    expect(spends().filter((x) => x.raw !== null).map((x) => x.id)).toEqual([asha?.expenseId]);
  });

  it("stops matching once the bank's message would be hours late", async () => {
    await confirmUpiPayment(pay());
    await bankSms(750, { at: Date.now() + 40 * 3600000 });
    expect(spends()).toHaveLength(2);
  });

  it("records once however often it's confirmed", async () => {
    const pending = pay();
    const both = await Promise.all([confirmUpiPayment(pending), confirmUpiPayment(pending)]);
    expect(both.filter(Boolean)).toHaveLength(1);
    expect(await confirmUpiPayment(pending)).toBeNull();
    expect(spends()).toHaveLength(1);
    expect(await getPersonBalance(person)).toBe(0);
  });

  it("the SMS and the answer at the same moment make one transaction", async () => {
    for (const smsFirst of [true, false]) {
      const before = spends().length;
      const pending = pay();
      await Promise.all(smsFirst ? [bankSms(750), confirmUpiPayment(pending)] : [confirmUpiPayment(pending), bankSms(750)]);
      expect(spends()).toHaveLength(before + 1);
    }
  });

  it("finds a wallet by its name when the SMS has no digits", async () => {
    run("INSERT INTO financial_accounts (id, user_id, account_identifier, bank_name, account_label, account_type) VALUES ('wallet', ?, 'w', 'Sample Wallet', 'My Wallet', 'wallet')", USER);
    await confirmUpiPayment(pay());
    await bankSms(750, { parsed: { cardLast4: null, accountNickname: "My Wallet", bank: "Sample Wallet", accountType: "wallet" } });
    expect(spends()).toEqual([expect.objectContaining({ account: "wallet" })]);
  });
});

describe("undoing a paid-back entry", () => {
  const entryOf = (expenseId: string) =>
    (mockDb.prepare("SELECT id FROM hisaab_entries WHERE linked_expense_id = ?").get(expenseId) as { id: string } | undefined)?.id;

  it.each([
    ["one at a time", (id: string) => permanentlyDeleteExpense(id)],
    ["in bulk", (id: string) => permanentlyDeleteExpenses([id])],
    ["by clearing all expenses", async () => {
      const r = await cleanupData(USER, "all", ["expenses"]);
      expect(r.errors).toEqual([]);
    }],
  ])("the spend deleted for good (%s): they're still owed", async (_how, purge) => {
    const { expenseId } = await recordPaidBack(person, 750, todayIso());
    expect(await getPersonBalance(person)).toBe(0);
    await deleteExpense(expenseId);
    expect(await getPersonBalance(person)).toBe(-750);
    await purge(expenseId);
    expect(await getPersonBalance(person)).toBe(-750);
    expect(mockDb.prepare("SELECT COUNT(*) AS n FROM expenses").get()).toEqual({ n: 0 });
  });

  it("the entry deleted: its spend goes to the recycle bin", async () => {
    const { entryId, expenseId } = await recordPaidBack(person, 750, todayIso());
    await deleteEntry(entryId);
    expect(spends()).toHaveLength(0);
    expect(mockDb.prepare("SELECT deleted_at IS NOT NULL AS binned FROM expenses WHERE id = ?").get(expenseId)).toEqual({ binned: 1 });
    expect(await getPersonBalance(person)).toBe(-750);
  });

  it("the entry deleted after the bank's SMS confirmed it: the spend stays", async () => {
    const paid = await confirmUpiPayment(pay());
    await bankSms(750);
    await deleteEntry(entryOf(paid!.expenseId)!);
    expect(spends()).toHaveLength(1);
    expect(await getPersonBalance(person)).toBe(-750);
  });

  it("the entry deleted after a statement line was matched to it: the spend stays", async () => {
    const { entryId, expenseId } = await recordPaidBack(person, 750, todayIso());
    mockDb.exec("PRAGMA foreign_keys = OFF"); // no need for a whole statement session here
    run("INSERT INTO reconciliation_sessions (id, account_id, stmt_start_date, stmt_end_date, created_at) VALUES ('s', 'a', ?, ?, '')", todayIso(), todayIso());
    run("INSERT INTO reconciliation_items (id, session_id, stmt_date, stmt_amount, stmt_direction, matched_expense_id, status, created_at) VALUES ('r', 's', ?, 750, 'debit', ?, 'matched', '')", todayIso(), expenseId);
    mockDb.exec("PRAGMA foreign_keys = ON");
    expect(await getPaybackSpend(entryId)).toEqual({ expenseId, bankConfirmed: true });
  });

  it("a payback since turned into a transfer is left alone", async () => {
    const { entryId, expenseId } = await recordPaidBack(person, 750, todayIso());
    mockDb.prepare("UPDATE expenses SET reclassified_as_transfer = 1 WHERE id = ?").run(expenseId);
    expect(await getPaybackSpend(entryId)).toBeNull();
  });

  it("its message erased to be read again: they stay paid back", async () => {
    await confirmUpiPayment(pay());
    await bankSms(750);
    await deleteAllSmsRecords(USER);
    expect(spends()).toHaveLength(0);
    expect(await getPersonBalance(person)).toBe(0);
  });

  it("clearing all expenses takes a group split's entries with it", async () => {
    const id = await createExpense({ user_id: USER, amount: 400, date: todayIso(), merchant_name: "Sample Cafe" });
    const entry = await createEntry({ hisaab_person_id: person, amount: 200, date: todayIso(), type: "debit", linked_expense_id: id });
    run("INSERT INTO expense_splits (id, expense_id, hisaab_person_id, amount, hisaab_entry_id) VALUES ('x', ?, ?, 200, ?)", id, person, entry);
    expect(await getPersonBalance(person)).toBe(-550);
    expect((await cleanupData(USER, "all", ["expenses"])).errors).toEqual([]);
    expect(await getPersonBalance(person)).toBe(-750);
  });

  it("a split's entry isn't a payback: its spend stays", async () => {
    const split = await splitNewExpense(
      { user_id: USER, amount: 400, date: todayIso(), merchant_name: "Sample Cafe" },
      400,
      { paidBy: "me", splitMode: "equal", personId: person },
    );
    expect(split).toBeTruthy();
    const entry = mockDb.prepare("SELECT id FROM hisaab_entries WHERE type = 'debit'").get() as { id: string };
    expect(await getPaybackSpend(entry.id)).toBeNull();
  });
});

it("reads an amount typed with commas", () => {
  expect(parseUpiAmount("1,500.50")).toBe(1500.5);
  expect(parseUpiAmount("12abc")).toBe(0);
  expect(parseUpiAmount("")).toBe(0);
});

it("offers the UPI IDs saved on your accounts to be paid into", async () => {
  expect(await getMyUpiIds(USER)).toEqual(["me@okbank"]);
});
