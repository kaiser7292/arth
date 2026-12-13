import { DatabaseSync } from "node:sqlite";

/**
 * Alert emails against the REAL schema (migrations up to 104):
 *   - matching: reference first, then exact amount within a day; one alert, one transaction;
 *     rejected or deleted ones count as already handled; card siblings on one limit searched together
 *   - suggestions: only empty or shortened details, never one you edited; stale check; undo
 *   - an SMS arriving after the email joins the email's transaction
 * All digits, amounts and references are made up.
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

import { runMigrations } from "../../database/migrations";
import type { AlertReading } from "../../services/email/alerts/read-alert";
import { matchAlert } from "../../services/email/alert-match";
import { findEmailTransactionForSms, joinSmsToEmail } from "../../services/email/sms-join";
import { setAsideUnreadStatements, skipStatement } from "../../services/email/store";
import { acceptSuggestions, betterMerchant, getPendingSuggestionCount, getPendingSuggestions, suggestFromAlert, undoSuggestion } from "../../services/email/suggestions";
import type { ParsedSMS } from "../../services/sms/bank-patterns";
import * as ignore from "../../services/account-ignore";

const USER = "default-user";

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
const expense = (id: string, over: Record<string, unknown>) =>
  insert("expenses", { id, user_id: USER, account_id: "acc-sav", amount: 100, date: "2026-12-05", nature: "realized", status: "approved", source: "sms_auto", ...over });
const one = <T,>(sql: string, ...params: unknown[]) => mockDb.prepare(sql).get(...(params as never[])) as T;

function reading(over: Partial<AlertReading> = {}): AlertReading {
  return {
    parsed: { bank: "Demo Bank", type: "debit", amount: over.amount ?? 500 } as never,
    amount: 500,
    direction: "debit",
    accountLast4: "1111",
    date: "2026-12-05",
    time: "10:15",
    merchant: null,
    referenceNo: null,
    payeeVpa: null,
    balance: null,
    paragraph: "Rs 500.00 debited from a/c XX1111",
    reader: "pattern",
    ...over,
  };
}

beforeAll(async () => {
  mockDb = new DatabaseSync(":memory:");
  await runMigrations(mockAdapter as never);
  mockDb.exec("PRAGMA foreign_keys = OFF; PRAGMA ignore_check_constraints = ON;");
});

beforeEach(() => {
  mockDb.exec(`DELETE FROM expenses; DELETE FROM financial_accounts; DELETE FROM account_transfers;
    DELETE FROM email_messages; DELETE FROM email_suggestions; DELETE FROM pending_sms; DELETE FROM expense_edit_history;
    DELETE FROM merchant_aliases; DELETE FROM merchant_corrections;`);
  insert("financial_accounts", { id: "acc-sav", user_id: USER, bank_name: "Demo Bank", account_type: "savings", account_identifier: "001100221111", is_active: 1 });
  insert("financial_accounts", { id: "acc-cc1", user_id: USER, bank_name: "Demo Bank", account_type: "credit_card", account_identifier: "2222", is_active: 1 });
  insert("financial_accounts", { id: "acc-cc2", user_id: USER, bank_name: "Demo Bank", account_type: "credit_card", account_identifier: "3333", is_active: 1 });
});

describe("matchAlert", () => {
  it("matches by reference before amount", async () => {
    expense("e-a", { amount: 500 });
    expense("e-b", { amount: 500, reference_no: "REF0000000001" });
    expect(await matchAlert(reading({ referenceNo: "REF0000000001" }))).toMatchObject({ kind: "matched", expenseId: "e-b", by: "reference" });
  });

  it("finds a reference inside an SMS's text", async () => {
    expense("e-a", { amount: 499, raw_source_text: "Rs 499 debited UPI Ref 600000000077" });
    expect(await matchAlert(reading({ referenceNo: "600000000077" }))).toMatchObject({ kind: "matched", expenseId: "e-a" });
  });

  it("matches one exact amount within a day, and asks when there are two", async () => {
    expense("e-a", { amount: 500, date: "2026-12-06" });
    expense("e-far", { amount: 500, date: "2026-12-08" });
    expense("e-near", { amount: 500.5, date: "2026-12-05" });
    expect(await matchAlert(reading())).toMatchObject({ kind: "matched", expenseId: "e-a", by: "amount", handled: false });
    expense("e-b", { amount: 500, date: "2026-12-04" });
    const m = await matchAlert(reading());
    expect(m.kind).toBe("ambiguous");
    if (m.kind === "ambiguous") expect(m.candidates.map((c) => c.id).sort()).toEqual(["e-a", "e-b"]);
  });

  it("matches a split expense on its full amount", async () => {
    expense("e-split", { amount: 250, split_original_amount: 500 });
    expect(await matchAlert(reading())).toMatchObject({ kind: "matched", expenseId: "e-split" });
  });

  it("never gives one transaction to two emails", async () => {
    expense("e-a", { amount: 500 });
    insert("email_messages", { id: "m-1", gm_msgid: "1000000000000000001", matched_expense_id: "e-a" });
    expect(await matchAlert(reading(), { emailId: "m-2" })).toMatchObject({ kind: "none", accountId: "acc-sav" });
    expect(await matchAlert(reading(), { emailId: "m-1" })).toMatchObject({ kind: "matched", expenseId: "e-a" });
  });

  it("counts a rejected or deleted transaction as already handled", async () => {
    expense("e-rej", { amount: 500, status: "rejected" });
    expect(await matchAlert(reading())).toMatchObject({ kind: "matched", expenseId: "e-rej", handled: true });
    expense("e-live", { amount: 500 });
    expect(await matchAlert(reading())).toMatchObject({ kind: "matched", expenseId: "e-live", handled: false });
  });

  it("matches a transfer, not also the expense it came from", async () => {
    expense("e-t", { amount: 500 });
    insert("account_transfers", { id: "t-1", user_id: USER, from_account_id: "acc-sav", to_account_id: "acc-cc1", amount: 500, date: "2026-12-05", linked_expense_id: "e-t" });
    expect(await matchAlert(reading())).toMatchObject({ kind: "matched", transferId: "t-1", expenseId: null });
  });

  it("matches 3 and 4 digits either way, like SMS does, and only within the same bank", async () => {
    insert("financial_accounts", { id: "acc-short", user_id: USER, bank_name: "Demo Bank", account_type: "savings", account_identifier: "304", is_active: 1 });
    insert("financial_accounts", { id: "acc-other", user_id: USER, bank_name: "Other Bank", account_type: "savings", account_identifier: "5555", is_active: 1 });
    expense("e-short", { account_id: "acc-short", amount: 500 });
    expect(await matchAlert(reading({ accountLast4: "9304" }))).toMatchObject({ kind: "matched", expenseId: "e-short", accountId: "acc-short" });
    expect(await matchAlert(reading({ accountLast4: "5555" }))).toEqual({ kind: "no_account" });
  });

  it("treats an Unknown bank as no bank, and accepts the email sender's bank", async () => {
    expense("e-a", { amount: 500 });
    const unknown = reading();
    unknown.parsed = { ...unknown.parsed, bank: "Unknown" } as never;
    expect(await matchAlert(unknown)).toMatchObject({ kind: "matched", expenseId: "e-a" });
    const other = reading();
    other.parsed = { ...other.parsed, bank: "Some Other Bank" } as never;
    expect(await matchAlert(other)).toEqual({ kind: "no_account" });
    insert("email_messages", { id: "m-s", gm_msgid: "1000000000000000009", bank: "Demo Bank" });
    expect(await matchAlert(other, { emailId: "m-s" })).toMatchObject({ kind: "matched", expenseId: "e-a" });
  });

  it("prefers the kind of account the alert names", async () => {
    insert("financial_accounts", { id: "acc-card1111", user_id: USER, bank_name: "Demo Bank Card", account_type: "credit_card", account_identifier: "1111", is_active: 1 });
    expense("e-sav", { amount: 500 });
    expense("e-card", { account_id: "acc-card1111", amount: 500 });
    const card = reading();
    card.parsed = { ...card.parsed, accountType: "credit_card" } as never;
    expect(await matchAlert(card)).toMatchObject({ kind: "matched", expenseId: "e-card", accountId: "acc-card1111" });
    const sav = reading();
    sav.parsed = { ...sav.parsed, accountType: "savings" } as never;
    expect(await matchAlert(sav)).toMatchObject({ kind: "matched", expenseId: "e-sav", accountId: "acc-sav" });
  });

  it("ignores an ignored account by the sender's bank too", async () => {
    const spy = jest.spyOn(ignore, "isIgnoredAccount").mockImplementation((bank, digits) => bank === "Demo Bank" && digits === "1111");
    try {
      const unknown = reading();
      unknown.parsed = { ...unknown.parsed, bank: "Unknown" } as never;
      insert("email_messages", { id: "m-s", gm_msgid: "1000000000000000009", bank: "Demo Bank" });
      expect(await matchAlert(unknown, { emailId: "m-s" })).toMatchObject({ kind: "ignored" });
    } finally {
      spy.mockRestore();
    }
  });

  it("searches every card on the shared limit", async () => {
    expense("e-cc", { account_id: "acc-cc2", amount: 500 });
    expect(await matchAlert(reading({ accountLast4: "2222" }))).toMatchObject({ kind: "matched", expenseId: "e-cc", accountId: "acc-cc1" });
  });

  it("says when no account has the digits", async () => {
    expect(await matchAlert(reading({ accountLast4: "9999" }))).toEqual({ kind: "no_account" });
  });
});

describe("suggestions", () => {
  it("knows a shortened merchant name", () => {
    expect(betterMerchant("SWIGGY BLR", "Swiggy Instamart Bangalore")).toBe(true);
    expect(betterMerchant("DEMO", "Demo Superstore")).toBe(true);
    expect(betterMerchant(null, "Anything")).toBe(true);
    expect(betterMerchant("Corner shop", "Something else entirely")).toBe(false);
    expect(betterMerchant("Demo Superstore", "Demo")).toBe(false);
    expect(betterMerchant("ABC 123", "Abc Traders 456")).toBe(false);
  });

  it("offers only missing or shortened details and applies them", async () => {
    expense("e-a", { merchant_name: "DEMOMART BLR" });
    insert("email_messages", { id: "m-1", gm_msgid: "1000000000000000001" });
    const made = await suggestFromAlert("m-1", "e-a", reading({ merchant: "Demomart Retail Bengaluru", referenceNo: "REF1", payeeVpa: "shop@demo" }));
    expect(made).toBe(4);
    const fields = (await getPendingSuggestions()).map((s) => s.field).sort();
    expect(fields).toEqual(["merchant_name", "payee_vpa", "reference_no", "transaction_time"]);
    // Asked again: nothing new.
    expect(await suggestFromAlert("m-1", "e-a", reading({ referenceNo: "REF1", payeeVpa: "shop@demo" }))).toBe(0);

    const ids = (await getPendingSuggestions()).map((s) => s.id);
    expect(await acceptSuggestions(ids)).toBe(4);
    const e = one<{ transaction_time: string; reference_no: string; field_sources: string }>(`SELECT transaction_time, reference_no, field_sources FROM expenses WHERE id = 'e-a'`);
    expect(e.transaction_time).toBe("10:15:00");
    expect(e.reference_no).toBe("REF1");
    expect(JSON.parse(e.field_sources)).toMatchObject({ reference_no: "email", transaction_time: "email" });
  });

  it("improves a shortened merchant name", async () => {
    expense("e-a", { merchant_name: "DEMO BLR" });
    insert("email_messages", { id: "m-1", gm_msgid: "1000000000000000001" });
    await suggestFromAlert("m-1", "e-a", reading({ time: null, merchant: "Demo Superstore Bengaluru" }));
    expect((await getPendingSuggestions()).map((s) => [s.field, s.old_value, s.new_value])).toEqual([["merchant_name", "DEMO BLR", "Demo Superstore Bengaluru"]]);
    expect(await acceptSuggestions((await getPendingSuggestions()).map((s) => s.id))).toBe(1);
    expect(one<{ merchant_name: string; raw_merchant_name: string }>(`SELECT merchant_name, raw_merchant_name FROM expenses WHERE id = 'e-a'`)).toEqual({ merchant_name: "Demo Superstore Bengaluru", raw_merchant_name: "DEMO BLR" });
  });

  it("names the email's merchant through your aliases, and categorises by the new name", async () => {
    mockDb.exec(`DELETE FROM merchant_aliases; DELETE FROM merchant_corrections;`);
    insert("merchant_aliases", { id: "al-1", user_id: USER, sms_name: "DEMO SUPERSTORE BENGALURU", canonical_name: "Demo Mart" });
    const { normalizeMerchant } = await import("../../services/smart-categorizer");
    insert("merchant_corrections", { id: "mc-1", user_id: USER, merchant_keyword: normalizeMerchant("Demo Mart"), category_id: "cat-groceries", correction_count: 5 });
    expense("e-a", { merchant_name: "DEMO BLR", category_id: null });
    insert("email_messages", { id: "m-1", gm_msgid: "1000000000000000001" });
    await suggestFromAlert("m-1", "e-a", reading({ time: null, merchant: "Demo Superstore Bengaluru" }));
    expect((await getPendingSuggestions()).map((s) => [s.field, s.new_value])).toEqual([["merchant_name", "Demo Mart"]]);
    expect(await acceptSuggestions((await getPendingSuggestions()).map((s) => s.id))).toBe(1);
    expect(one<{ merchant_name: string; category_id: string }>(`SELECT merchant_name, category_id FROM expenses WHERE id = 'e-a'`)).toEqual({ merchant_name: "Demo Mart", category_id: "cat-groceries" });
    // Undo takes the category back with the name.
    const [accepted] = mockDb.prepare(`SELECT id FROM email_suggestions WHERE status = 'accepted'`).all() as { id: string }[];
    expect(await undoSuggestion(accepted.id)).toBe(true);
    expect(one<{ merchant_name: string; category_id: string | null }>(`SELECT merchant_name, category_id FROM expenses WHERE id = 'e-a'`)).toEqual({ merchant_name: "DEMO BLR", category_id: null });
    // A category you changed since (here without any history) stays.
    expense("e-b", { merchant_name: "DEMO BLR", category_id: null });
    await suggestFromAlert("m-1", "e-b", reading({ time: null, merchant: "Demo Superstore Bengaluru" }));
    await acceptSuggestions((await getPendingSuggestions()).map((s) => s.id));
    mockDb.exec(`UPDATE expenses SET category_id = 'cat-travel' WHERE id = 'e-b'`);
    const b = mockDb.prepare(`SELECT id FROM email_suggestions WHERE status = 'accepted' AND target_id = 'e-b'`).get() as { id: string };
    expect(await undoSuggestion(b.id)).toBe(true);
    expect(one<{ category_id: string }>(`SELECT category_id FROM expenses WHERE id = 'e-b'`).category_id).toBe("cat-travel");
  });

  it("leaves money received without a spending category, and hides details for a rejected one", async () => {
    mockDb.exec(`DELETE FROM merchant_aliases; DELETE FROM merchant_corrections;`);
    const { normalizeMerchant } = await import("../../services/smart-categorizer");
    insert("merchant_corrections", { id: "mc-1", user_id: USER, merchant_keyword: normalizeMerchant("Demo Superstore Bengaluru"), category_id: "cat-groceries", correction_count: 5 });
    expense("e-c", { merchant_name: "DEMO BLR", nature: "credit", category_id: null });
    insert("email_messages", { id: "m-1", gm_msgid: "1000000000000000001" });
    await suggestFromAlert("m-1", "e-c", reading({ time: null, merchant: "Demo Superstore Bengaluru" }));
    expect(await acceptSuggestions((await getPendingSuggestions()).map((s) => s.id))).toBe(1);
    expect(one<{ category_id: string | null }>(`SELECT category_id FROM expenses WHERE id = 'e-c'`).category_id).toBeNull();

    expense("e-r", { merchant_name: "DEMO BLR" });
    await suggestFromAlert("m-1", "e-r", reading({ referenceNo: "REF9" }));
    expect(await getPendingSuggestionCount()).toBe(1);
    mockDb.exec(`UPDATE expenses SET status = 'rejected' WHERE id = 'e-r'`);
    expect(await getPendingSuggestionCount()).toBe(0);
    expect(await getPendingSuggestions()).toEqual([]);
  });

  it("keeps a name you gave through an alias, and suggests nothing when the alias already matches", async () => {
    mockDb.exec(`DELETE FROM merchant_aliases;`);
    insert("merchant_aliases", { id: "al-1", user_id: USER, sms_name: "DEMO BLR", canonical_name: "Demo" });
    expense("e-a", { merchant_name: "Demo" });
    insert("email_messages", { id: "m-1", gm_msgid: "1000000000000000001" });
    // "Demo" is your chosen name: the email's longer spelling doesn't replace it.
    expect(await suggestFromAlert("m-1", "e-a", reading({ time: null, merchant: "Demo Superstore Bengaluru" }))).toBe(0);
    insert("merchant_aliases", { id: "al-2", user_id: USER, sms_name: "DEMO SUPERSTORE BLR", canonical_name: "Demo" });
    expect(await suggestFromAlert("m-1", "e-a", reading({ time: null, merchant: "DEMO SUPERSTORE BLR" }))).toBe(0);
  });

  it("never applies to a transaction you rejected or deleted", async () => {
    expense("e-a", {});
    insert("email_messages", { id: "m-1", gm_msgid: "1000000000000000001" });
    await suggestFromAlert("m-1", "e-a", reading({ referenceNo: "REF1" }));
    mockDb.exec(`UPDATE expenses SET status = 'rejected' WHERE id = 'e-a'`);
    expect(await acceptSuggestions((await getPendingSuggestions()).map((s) => s.id))).toBe(0);
    expect(one<{ reference_no: string | null }>(`SELECT reference_no FROM expenses WHERE id = 'e-a'`).reference_no).toBeNull();
  });

  it("never suggests over a detail you edited", async () => {
    expense("e-a", { merchant_name: "Corner shop" });
    insert("expense_edit_history", { id: "h-1", expense_id: "e-a", field_name: "transaction_time", old_value: null, new_value: null });
    insert("email_messages", { id: "m-1", gm_msgid: "1000000000000000001" });
    expect(await suggestFromAlert("m-1", "e-a", reading({ merchant: "Something else entirely" }))).toBe(0);
  });

  it("marks a suggestion stale when the detail changed meanwhile, and undo puts it back", async () => {
    expense("e-a", {});
    insert("email_messages", { id: "m-1", gm_msgid: "1000000000000000001" });
    await suggestFromAlert("m-1", "e-a", reading({ referenceNo: "REF1" }));
    const pending = await getPendingSuggestions();
    const time = pending.find((s) => s.field === "transaction_time")!;
    const ref = pending.find((s) => s.field === "reference_no")!;
    mockDb.exec(`UPDATE expenses SET transaction_time = '09:00:00' WHERE id = 'e-a'`);
    expect(await acceptSuggestions([time.id, ref.id])).toBe(1);
    expect(one<{ status: string }>(`SELECT status FROM email_suggestions WHERE id = ?`, time.id).status).toBe("stale");

    expect(await undoSuggestion(ref.id)).toBe(true);
    const e = one<{ reference_no: string | null; field_sources: string }>(`SELECT reference_no, field_sources FROM expenses WHERE id = 'e-a'`);
    expect(e.reference_no).toBeNull();
    expect(JSON.parse(e.field_sources).reference_no).toBe("you");
    // Not offered again.
    expect(await suggestFromAlert("m-1", "e-a", reading({ time: null, referenceNo: "REF1" }))).toBe(0);
  });
});

describe("an SMS after the email", () => {
  const sms = (over: Partial<ParsedSMS> = {}) => ({ bank: "Demo Bank", type: "debit", amount: 500, cardLast4: "1111", date: "2026-12-05", ...over }) as ParsedSMS;

  it("joins the transaction the email added", async () => {
    expense("e-mail", { source: "email_auto", amount: 500 });
    expect((await findEmailTransactionForSms(sms(), null))?.id).toBe("e-mail");
  });

  it("does nothing when no transaction came from email", async () => {
    expense("e-sms", { amount: 500 });
    expect(await findEmailTransactionForSms(sms(), null)).toBeNull();
  });

  it("joins once, and not when the amount or direction differ", async () => {
    expense("e-mail", { source: "email_auto", amount: 500 });
    expect(await findEmailTransactionForSms(sms({ amount: 501 }), null)).toBeNull();
    expect(await findEmailTransactionForSms(sms({ type: "credit" }), null)).toBeNull();
    insert("pending_sms", { id: "p-1", sms_id: "sms-77", user_id: USER, expense_id: "e-mail", status: "processed" });
    expect(await findEmailTransactionForSms(sms(), null)).toBeNull();
  });

  it("joins a card payment the email added as a transfer, once", async () => {
    insert("account_transfers", { id: "t-pay", user_id: USER, from_account_id: "acc-sav", to_account_id: "acc-cc1", amount: 5000, date: "2026-12-05" });
    insert("email_messages", { id: "m-pay", gm_msgid: "1000000000000000010", status: "missing_added", direction: "credit", account_id: "acc-cc1", txn_date: "2026-12-05", matched_transfer_id: "t-pay" });
    const pay = sms({ type: "payment_received", amount: 5000, cardLast4: "2222" });
    const join = await findEmailTransactionForSms(pay, null);
    expect(join).toEqual({ kind: "transfer", id: "t-pay", emailId: "m-pay", accountId: "acc-cc1" });
    expect(await findEmailTransactionForSms({ ...pay, amount: 4000 }, null)).toBeNull();
    // The phone runs with foreign keys on: the SMS row must not point at a transfer.
    insert("pending_sms", { id: "p-2", sms_id: "sms-78", user_id: USER, status: "pending" });
    mockDb.exec("PRAGMA foreign_keys = ON;");
    try {
      await joinSmsToEmail("p-2", join!);
    } finally {
      mockDb.exec("PRAGMA foreign_keys = OFF;");
    }
    expect(one<{ status: string; expense_id: string | null }>(`SELECT status, expense_id FROM pending_sms WHERE id = 'p-2'`)).toEqual({ status: "processed", expense_id: null });
    expect(one<{ joined_sms_id: string }>(`SELECT joined_sms_id FROM email_messages WHERE id = 'm-pay'`).joined_sms_id).toBe("p-2");
    expect(await findEmailTransactionForSms(pay, null)).toBeNull();
    // The SMS record deleted (Clear unrecognised, a cleanup): the same SMS read again joins again.
    mockDb.exec("DELETE FROM pending_sms WHERE id = 'p-2'");
    expect((await findEmailTransactionForSms(pay, null))?.id).toBe("t-pay");
  });

  it("joins by reference number", async () => {
    expense("e-mail", { source: "email_auto", amount: 500, reference_no: "600000000088" });
    expense("e-mail2", { source: "email_auto", amount: 500 });
    expect((await findEmailTransactionForSms(sms({ upiRef: "600000000088" }), null))?.id).toBe("e-mail");
  });
});

describe("statements waiting on you", () => {
  it("sets aside a broker's statement, keeps a bank's, and Skip sets one aside", async () => {
    insert("email_messages", { id: "m-broker", gm_msgid: "2000000000000000001", sender: "reports@zerodha.com", kind: "statement", status: "needs_look" });
    insert("email_messages", { id: "m-bank", gm_msgid: "2000000000000000002", sender: "estatement@hdfcbank.net", kind: "statement", status: "needs_password" });
    expect(await setAsideUnreadStatements()).toBe(1);
    const status = (id: string) => one<{ status: string; reason: string | null }>(`SELECT status, reason FROM email_messages WHERE id = ?`, id);
    expect(status("m-broker").status).toBe("ignored");
    expect(status("m-bank").status).toBe("needs_password");

    expect(await skipStatement("m-bank")).toBe(true);
    expect(status("m-bank")).toEqual({ status: "ignored", reason: "You skipped it." });
    // Skip touches only an email that still needs you.
    mockDb.exec(`UPDATE email_messages SET status = 'reconciled', reason = NULL WHERE id = 'm-bank'`);
    expect(await skipStatement("m-bank")).toBe(false);
    expect(status("m-bank").status).toBe("reconciled");
  });
});

describe("statements Arth couldn't read", () => {
  it("stay in Needs you until tried again or skipped; an unreadable alert doesn't", async () => {
    const { getEmailAttention, getEmailsNeedingYou } = require("../../services/email/store");
    insert("email_messages", { id: "m-stmt", gm_msgid: "2000000000000000003", sender: "estatement@hdfcbank.net", kind: "statement", status: "couldnt_read", reason: "Could not find any transactions in this PDF.", received_at: new Date().toISOString() });
    // Months old: past being useful, so not in Needs you.
    insert("email_messages", { id: "m-old", gm_msgid: "2000000000000000009", sender: "estatement@hdfcbank.net", kind: "statement", status: "couldnt_read", reason: "Could not find any transactions in this PDF.", received_at: "2026-01-05T04:00:00.000Z" });
    insert("email_messages", { id: "m-alert", gm_msgid: "2000000000000000004", sender: "alerts@hdfcbank.net", kind: "alert", status: "couldnt_read" });
    expect((await getEmailsNeedingYou()).map((e: { id: string }) => e.id)).toEqual(["m-stmt"]);
    expect((await getEmailAttention()).unreadStatements).toBe(1);
    expect(await skipStatement("m-stmt")).toBe(true);
    expect(await getEmailsNeedingYou()).toEqual([]);
    expect(await skipStatement("m-alert")).toBe(false);
  });

  it("leaves out a file that crashed Arth or isn't a statement: trying again can't help", async () => {
    const { getEmailsNeedingYou, READ_REFUSED } = require("../../services/email/store");
    insert("email_messages", { id: "m-crash", gm_msgid: "2000000000000000005", sender: "estatement@hdfcbank.net", kind: "statement", status: "couldnt_read", reason: READ_REFUSED.crashed });
    insert("email_messages", { id: "m-fake", gm_msgid: "2000000000000000006", sender: "estatement@hdfcbank.net", kind: "statement", status: "couldnt_read", reason: READ_REFUSED.notPdf });
    insert("email_messages", { id: "m-none", gm_msgid: "2000000000000000007", sender: "estatement@hdfcbank.net", kind: "statement", status: "couldnt_read", received_at: new Date().toISOString() });
    expect((await getEmailsNeedingYou()).map((e: { id: string }) => e.id)).toEqual(["m-none"]);
  });
});

describe("which account a statement's page ticks", () => {
  const { preselectedAccount } = require("../../services/email/passwords");
  const choice = (id: string, ofSender: boolean) => ({ id, label: id, digits: null, type: "savings", ofSender });
  it("ticks the linked account, or the sender's only one", () => {
    expect(preselectedAccount([choice("a", true), choice("b", false)], null)).toBe("a");
    expect(preselectedAccount([choice("a", true), choice("b", true)], "b")).toBe("b");
  });
  it("ticks none when the sender has two accounts (a savings account and a card)", () => {
    expect(preselectedAccount([choice("sav", true), choice("card", true), choice("other", false)], null)).toBeNull();
    expect(preselectedAccount([choice("sav", true), choice("card", true)], "gone")).toBeNull();
  });
});

describe("the statement password hint", () => {
  const { statementPasswordHint } = require("../../services/email/passwords");
  it("gives the bank's usual rule for the kind of account", () => {
    expect(statementPasswordHint("Axis Bank", "credit_card")).toMatch(/first 4 letters/);
    expect(statementPasswordHint("SBI", "savings")).toMatch(/last 5 digits of your registered mobile/);
    expect(statementPasswordHint("HDFC Bank", "savings")).toMatch(/Customer ID/);
  });
  it("gives nothing rather than a guess", () => {
    expect(statementPasswordHint("SBI Card", "credit_card")).toBeNull();
    expect(statementPasswordHint("SBI Card", "savings")).toBeNull();
    expect(statementPasswordHint("Demo Bank", "savings")).toBeNull();
    expect(statementPasswordHint(null, "savings")).toBeNull();
    // No account chosen: HDFC savings and cards differ, so nothing; Axis uses one rule for both.
    expect(statementPasswordHint("HDFC Bank", null)).toBeNull();
    expect(statementPasswordHint("Axis Bank", null)).toMatch(/first 4 letters/);
    expect(statementPasswordHint("HDFC Bank", "wallet")).toBeNull();
  });
});
