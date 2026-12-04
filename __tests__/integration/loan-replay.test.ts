import { DatabaseSync } from "node:sqlite";

/** Loan balances and schedules after prepayments and corrections, on the REAL schema. Made-up loans. */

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
import { createCorrection, createLoan, deletePrepayment, updateCorrection, getLoanById, getLoanOutstandingAt, getSchedule, recordPrepayment, repairLoanSchedules, replayLoanSchedule, updateLoan } from "../../services/loan-accounts";
import { generateSchedule } from "../../services/loan-engine";
import { linkExpenseAsEMI } from "../../services/expense-loan-link";

const USER = "default_user";
const run = (sql: string, ...p: unknown[]) => mockDb.prepare(sql).run(...(p as never[]));
const TERMS = { principal_disbursed: 2000000, interest_rate_pa: 9, tenure_months: 120, emi_amount: 25335, disbursement_date: "2025-12-05", emi_start_date: "2026-01-05", emi_day_of_month: 5 };
const newLoan = () => createLoan({ user_id: USER, account_identifier: "1001", bank_name: "Sample Bank", loan_type: "home", currency: "INR", principal_sanctioned: 2000000, interest_type: "floating", ...TERMS } as never);
const pay = (id: string, upTo: number) => run("UPDATE loan_schedule_entries SET status = 'paid', paid_date = due_date WHERE loan_account_id = ? AND installment_num <= ?", id, upTo);
const prepay = (id: string, date: string, amount: number, strategy: "reduce_tenure" | "reduce_emi" = "reduce_emi") =>
  recordPrepayment(id, { prepayment_date: date, amount, prepayment_charge: 0, gst_on_charge: 0, kind: "part_payment", strategy });
const correct = (id: string, date: string, outstanding: number) => createCorrection(id, { effective_date: date, outstanding_principal: outstanding, emi_amount: 25335 });
const row = async (id: string, n: number) => (await getSchedule(id)).find((e) => e.installment_num === n)!;

beforeEach(async () => {
  mockKv.clear();
  mockDb = new DatabaseSync(":memory:");
  await runMigrations(mockAdapter as never);
  mockDb.exec("PRAGMA foreign_keys = ON;");
  run("INSERT OR IGNORE INTO users (id, name) VALUES (?, 'Sample')", USER);
});

describe("the balance", () => {
  it("takes a prepayment off once, however many EMIs are paid after it", async () => {
    const id = await newLoan();
    pay(id, 3);
    const third = (await row(id, 3)).closing_principal;
    await prepay(id, "2026-03-20", 300000);
    expect(await getLoanOutstandingAt(id, "2026-03-19")).toBe(third);
    expect(await getLoanOutstandingAt(id, "2026-03-20")).toBe(third - 300000);
    pay(id, 6);
    expect(await getLoanOutstandingAt(id, "2026-06-30")).toBe((await row(id, 7)).opening_principal);
    // Looking back is unchanged.
    expect(await getLoanOutstandingAt(id, "2026-03-31")).toBe(third - 300000);
  });

  it("is the same whether an EMI due before the prepayment is marked paid before or after it", async () => {
    const id = await newLoan();
    pay(id, 2);
    await prepay(id, "2026-03-20", 300000);
    pay(id, 3);
    expect(await getLoanOutstandingAt(id, "2026-03-31")).toBe((await row(id, 4)).opening_principal);
  });

  it("is zero once foreclosed", async () => {
    const id = await newLoan();
    pay(id, 3);
    await recordPrepayment(id, { prepayment_date: "2026-03-20", amount: 1900000, prepayment_charge: 0, gst_on_charge: 0, kind: "foreclosure" });
    expect(await getLoanOutstandingAt(id, "2026-04-30")).toBe(0);
    expect(await getSchedule(id)).toHaveLength(3);
    // An EMI marked paid ahead doesn't bring the debt back.
    run("INSERT INTO loan_schedule_entries (id, loan_account_id, installment_num, due_date, opening_principal, emi_amount, principal_component, interest_component, closing_principal, status) VALUES ('ahead', ?, 4, '2026-04-05', 1900000, 25335, 11000, 14335, 1889000, 'paid')", id);
    expect(await getLoanOutstandingAt(id, "2026-04-30")).toBe(0);
  });
});

describe("the schedule", () => {
  it("counts two prepayments made before the same EMI", async () => {
    const id = await newLoan();
    pay(id, 3);
    const third = (await row(id, 3)).closing_principal;
    await prepay(id, "2026-03-10", 100000);
    await prepay(id, "2026-03-20", 100000);
    expect((await row(id, 4)).opening_principal).toBe(third - 200000);
  });

  it("keeps the months of past lower-EMI prepayments", async () => {
    const id = await newLoan();
    pay(id, 12);
    await prepay(id, "2026-03-20", 100000);
    await prepay(id, "2026-08-20", 100000);
    const s = await getSchedule(id);
    expect(s).toHaveLength(120);
    expect(s[119].closing_principal).toBe(0);
    // The last EMI only takes the rounding left over.
    expect(Math.abs(s[119].emi_amount - s[118].emi_amount)).toBeLessThan(150);
    for (let i = 1; i < s.length; i++) {
      const prepaid = s[i].installment_num === 4 || s[i].installment_num === 9 ? 100000 : 0;
      expect(s[i].opening_principal).toBe(s[i - 1].closing_principal - prepaid);
    }
  });

  it("takes a prepayment off the corrected balance, on the same day or later", async () => {
    const id = await newLoan();
    pay(id, 3);
    await correct(id, "2026-03-15", 1800000);
    run("UPDATE loan_corrections SET created_at = '2026-03-15 08:00:00'");
    await prepay(id, "2026-03-15", 200000);
    // Entered long after that day: the bank's figure is taken to include it.
    expect((await row(id, 4)).opening_principal).toBe(1800000);
    expect(await getLoanOutstandingAt(id, "2026-03-15")).toBe(1800000);
    // Entered that day, after the correction: it comes off. The start-up repair replays the same way.
    run("UPDATE loan_prepayments SET created_at = '2026-03-15 09:00:00'");
    expect(await repairLoanSchedules()).toBe(1);
    expect((await row(id, 4)).opening_principal).toBe(1600000);
    expect(await getLoanOutstandingAt(id, "2026-03-15")).toBe(1600000);
    await prepay(id, "2026-03-16", 100000);
    expect((await row(id, 4)).opening_principal).toBe(1500000);
    expect(await getLoanOutstandingAt(id, "2026-03-31")).toBe(1500000);
  });

  it("takes a balance corrected after a prepayment, the same day, as including it", async () => {
    const id = await newLoan();
    pay(id, 3);
    await prepay(id, "2026-03-15", 200000);
    run("UPDATE loan_prepayments SET created_at = '2026-03-15 08:00:00'");
    await correct(id, "2026-03-15", 1700000);
    expect((await row(id, 4)).opening_principal).toBe(1700000);
    expect(await getLoanOutstandingAt(id, "2026-03-15")).toBe(1700000);
  });

  it("keeps paid EMIs after a correction through a foreclosure and back", async () => {
    const id = await newLoan();
    pay(id, 3);
    await correct(id, "2026-03-15", 1800000);
    pay(id, 5);
    const before = await getSchedule(id);
    const f = await recordPrepayment(id, { prepayment_date: "2026-05-20", amount: 1900000, prepayment_charge: 0, gst_on_charge: 0, kind: "foreclosure" });
    expect((await getSchedule(id)).map((e) => e.id)).toEqual(before.slice(0, 5).map((e) => e.id));
    await deletePrepayment(f);
    const strip = (s: typeof before) => s.map(({ id: _, ...e }) => e);
    expect(strip(await getSchedule(id))).toEqual(strip(before));
  });

  it("keeps paid EMIs when a forgotten prepayment ends the loan before them", async () => {
    const id = await newLoan();
    pay(id, 91);
    await prepay(id, "2026-03-20", 900000, "reduce_tenure");
    const s = await getSchedule(id);
    expect(s.filter((e) => e.status === "paid")).toHaveLength(91);
    expect(s[90]).toMatchObject({ closing_principal: 0, emi_amount: 25335 });
    expect(await getLoanOutstandingAt(id, "2034-01-01")).toBe(0);
  });

  it("keeps a first EMI's own date, so the prepayment before it comes off once", async () => {
    const id = await createLoan({ user_id: USER, account_identifier: "1002", bank_name: "Sample Bank", loan_type: "home", currency: "INR", principal_sanctioned: 2000000, interest_type: "floating", ...TERMS, emi_start_date: "2026-01-10" } as never);
    await prepay(id, "2026-01-07", 100000);
    expect((await row(id, 1)).due_date).toBe("2026-01-10");
    pay(id, 1);
    expect(await getLoanOutstandingAt(id, "2026-01-31")).toBe((await row(id, 2)).opening_principal);
  });

  it("previews an edit on the loan without that prepayment", async () => {
    const id = await newLoan();
    pay(id, 3);
    const before = await getSchedule(id);
    await prepay(id, "2026-03-20", 300000);
    const base = replayLoanSchedule((await getLoanById(id))!, await getSchedule(id), [], []);
    expect(base[3]).toMatchObject({ opening_principal: before[3].opening_principal, emi_amount: before[3].emi_amount });
  });

  it("ends with only what's left when the EMI clears the loan early, and repairs saved ones", async () => {
    const id = await createLoan({ user_id: USER, account_identifier: "1003", bank_name: "Sample Bank", loan_type: "home", currency: "INR", principal_sanctioned: 2000000, interest_type: "floating", ...TERMS, emi_amount: 30000 } as never);
    const last = (await getSchedule(id)).at(-1)!;
    expect(last.installment_num).toBeLessThan(120);
    expect(last.principal_component).toBe(last.opening_principal);
    expect(last.emi_amount).toBe(last.opening_principal + last.interest_component);
    run("UPDATE loan_schedule_entries SET emi_amount = 30000, principal_component = 30000 - interest_component, status = 'paid', paid_amount = 30000 WHERE id = ?", last.id);
    expect(await repairLoanSchedules()).toBe(1);
    expect((await getSchedule(id)).at(-1)).toEqual({ ...last, status: "paid", paid_amount: last.emi_amount });
    expect(await repairLoanSchedules()).toBe(0);
  });

  it("takes an edited correction as including that day's prepayment", async () => {
    const id = await newLoan();
    pay(id, 3);
    const c = await correct(id, "2026-03-15", 1800000);
    await prepay(id, "2026-03-15", 200000);
    run("UPDATE loan_corrections SET created_at = '2026-03-15 08:00:00'");
    run("UPDATE loan_prepayments SET created_at = '2026-03-15 09:00:00'");
    await updateCorrection(c, { effective_date: "2026-03-15", outstanding_principal: 1800000, emi_amount: 25335, reason: "note" });
    expect(await getLoanOutstandingAt(id, "2026-03-15")).toBe(1600000);
    await updateCorrection(c, { effective_date: "2026-03-15", outstanding_principal: 1600000, emi_amount: 25335 });
    expect(await getLoanOutstandingAt(id, "2026-03-15")).toBe(1600000);
    expect((await row(id, 4)).opening_principal).toBe(1600000);
  });

  it("moves paid dates and amounts with an edited loan, unless they were the owner's own", async () => {
    const id = await newLoan();
    run("UPDATE loan_schedule_entries SET status = 'paid', paid_date = due_date, paid_amount = emi_amount WHERE installment_num <= 2");
    run("UPDATE loan_schedule_entries SET paid_date = '2026-02-07' WHERE installment_num = 2");
    await updateLoan(id, { emi_amount: 30000 } as never);
    expect(await row(id, 1)).toMatchObject({ emi_amount: 30000, paid_amount: 30000, paid_date: "2026-01-05" });
    expect(await row(id, 2)).toMatchObject({ emi_amount: 30000, paid_amount: 25335, paid_date: "2026-02-07" });
  });

  it("carries a new EMI past a correction that repeated the old one, not past one that set its own", async () => {
    const id = await newLoan();
    pay(id, 3);
    const c = await correct(id, "2026-03-15", 1800000);
    run("UPDATE loan_accounts SET emi_amount = 25334.77"); // worked out by Arth; the correction form rounds it
    await updateLoan(id, { emi_amount: 30000 } as never);
    expect((await row(id, 4)).emi_amount).toBe(30000);
    await updateCorrection(c, { effective_date: "2026-03-15", outstanding_principal: 1800000, emi_amount: 28000 });
    await updateLoan(id, { emi_amount: 31000 } as never);
    expect((await row(id, 4)).emi_amount).toBe(28000);
  });

  it("closes the loan when a foreclosure is entered late with a correction on its date", async () => {
    const id = await newLoan();
    pay(id, 3);
    await correct(id, "2026-03-20", 1800000);
    await recordPrepayment(id, { prepayment_date: "2026-03-20", amount: 1800000, prepayment_charge: 0, gst_on_charge: 0, kind: "foreclosure" });
    expect(await getLoanOutstandingAt(id, "2026-03-20")).toBe(0);
    expect(await getSchedule(id)).toHaveLength(3);
  });

  it("goes back exactly when a prepayment is deleted", async () => {
    const id = await newLoan();
    pay(id, 3);
    const before = await getSchedule(id);
    const p = await prepay(id, "2026-03-20", 300000, "reduce_tenure");
    expect((await getSchedule(id)).length).toBeLessThan(120);
    await deletePrepayment(p);
    const strip = (s: typeof before) => s.map(({ id: _, ...e }) => e);
    expect(strip(await getSchedule(id))).toEqual(strip(before));
  });

  it("keeps prepayments when the loan is edited", async () => {
    const id = await newLoan();
    pay(id, 3);
    await prepay(id, "2026-03-20", 300000);
    const before = await row(id, 4);
    await updateLoan(id, { interest_rate_pa: 9.1 });
    expect((await row(id, 4)).opening_principal).toBe((await row(id, 3)).closing_principal - 300000);
    expect((await row(id, 4)).id).toBe(before.id);
    expect((await getSchedule(id)).filter((e) => e.status === "paid")).toHaveLength(3);
  });

  it("keeps the expense that paid an EMI linked to it", async () => {
    const id = await newLoan();
    run("INSERT INTO expenses (id, user_id, amount, date, nature, status, source) VALUES ('e1', ?, 25335, '2026-01-05', 'realized', 'approved', 'manual')", USER);
    const first = await row(id, 1);
    await linkExpenseAsEMI("e1", id, first.id);
    await prepay(id, "2026-01-20", 100000);
    expect(await row(id, 1)).toMatchObject({ id: first.id, status: "paid", linked_expense_id: "e1", paid_amount: 25335 });
    expect(mockDb.prepare("SELECT schedule_entry_id AS s FROM expense_loan_links WHERE expense_id = 'e1'").get()).toEqual({ s: first.id });
  });
});

describe("repairing loans saved before the fix", () => {
  it("puts a missed prepayment back once, then leaves the loan alone", async () => {
    const id = await newLoan();
    pay(id, 3);
    await prepay(id, "2026-03-20", 300000);
    const right = await getSchedule(id);
    // What an edited loan used to be left with: the schedule as if nothing was prepaid.
    for (const e of generateSchedule({ ...TERMS, round_mode: "rupee" })) {
      run("UPDATE loan_schedule_entries SET opening_principal = ?, emi_amount = ?, principal_component = ?, interest_component = ?, closing_principal = ? WHERE loan_account_id = ? AND installment_num = ?",
        e.opening_principal, e.emi_amount, e.principal_component, e.interest_component, e.closing_principal, id, e.installment_num);
    }
    expect(await repairLoanSchedules()).toBe(1);
    expect(await getSchedule(id)).toEqual(right);
    expect(await repairLoanSchedules()).toBe(0);
  });

  it("doesn't drop an EMI marked paid", async () => {
    const id = await newLoan();
    pay(id, 3);
    await prepay(id, "2026-03-20", 300000, "reduce_tenure");
    const n = (await getSchedule(id)).length;
    run(`INSERT INTO loan_schedule_entries (id, loan_account_id, installment_num, due_date, opening_principal, emi_amount, principal_component, interest_component, closing_principal, status)
         VALUES ('extra', ?, ?, '2036-01-05', 1, 1, 1, 0, 0, 'paid')`, id, n + 1);
    expect(await repairLoanSchedules()).toBe(0);
    expect(await getSchedule(id)).toHaveLength(n + 1);
  });

  it("leaves loans with nothing to replay", async () => {
    await newLoan();
    expect(await repairLoanSchedules()).toBe(0);
  });
});
