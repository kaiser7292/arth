import { DatabaseSync } from "node:sqlite";

/** The Payoff plan report (one-time payment, current EMI and rate), on the REAL schema. Made-up loans. */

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
import { createCorrection, createLoan, getCorrections, getSchedule, getLoanById, loanRateAt, loanToParams, loanToTerms, recordPrepayment } from "../../services/loan-accounts";
import { computePrepaymentImpact } from "../../services/loan-engine";
import { monthsText } from "../../services/reports/loan-lump-sum";
import { generateLoanPayoffReport } from "../../services/reports/loan-payoff-report";
import { addMonthsClamped } from "../../utils/date";
import { todayIso } from "../../utils/local-date";

const USER = "default_user";
const today = todayIso();
// Two EMIs already due, whatever day the test runs on.
const start = addMonthsClamped(`${today.slice(0, 7)}-01`, -1);

let loanNo = 0;
const loan = (over: Record<string, unknown> = {}) =>
  createLoan({
    user_id: USER, account_identifier: String(1000 + ++loanNo), bank_name: "Sample Bank", loan_type: "home", currency: "INR",
    principal_sanctioned: 2000000, principal_disbursed: 2000000,
    disbursement_date: addMonthsClamped(start, -1), emi_start_date: start, emi_day_of_month: 1,
    interest_rate_pa: 9, interest_type: "floating", tenure_months: 120, emi_amount: 25335,
    prepayment_charge_pct_early: 0, prepayment_charge_pct_late: 0, gst_pct: 18, ...over,
  } as never);
const pay = (id: string, ...nums: number[]) =>
  nums.forEach((n) => mockDb.prepare("UPDATE loan_schedule_entries SET status = 'paid' WHERE loan_account_id = ? AND installment_num = ?").run(id, n));
const report = async (oneTimeAmount: number, extraMonthlyAmount = 0) => (await generateLoanPayoffReport(USER, { oneTimeAmount, extraMonthlyAmount }))!;

beforeEach(async () => {
  mockKv.clear();
  mockDb = new DatabaseSync(":memory:");
  mockDb.exec("PRAGMA foreign_keys = ON;");
  await runMigrations(mockAdapter as never);
  mockDb.prepare("INSERT OR IGNORE INTO users (id, name) VALUES (?, 'Sample')").run(USER);
});

describe("one-time payment", () => {
  it("sets finishing sooner against a lower EMI, as the prepayment form works them out", async () => {
    const id = await loan({ prepayment_charge_pct_early: 2, prepayment_charge_pct_late: 2 });
    pay(id, 1, 2);
    const r = (await report(200000)).lumpSums[0];
    if (r.kind !== "options" || !r.lowerEmi) throw new Error(r.kind);
    expect(r.charge).toBe(4000);
    expect(r.gst).toBe(720);
    expect(r.newOutstanding).toBe(r.today.outstanding - 195280);
    expect(r.sooner.emi).toBe(25335);
    expect(r.sooner.months).toBeLessThan(r.today.months - 12);
    expect(r.lowerEmi.months).toBe(r.today.months);
    expect(r.lowerEmi.emi).toBeLessThan(25335);
    expect(r.sooner.saved).toBeGreaterThan(r.lowerEmi.saved);

    const l = (await getLoanById(id))!;
    const s = await getSchedule(id);
    const form = (strategy: "reduce_tenure" | "reduce_emi") => computePrepaymentImpact({ ...loanToParams(l), ...loanToTerms(l) }, s, [], 200000, today, strategy);
    expect(Math.abs(r.sooner.saved + 4720 - form("reduce_tenure").interestSavedTotal)).toBeLessThan(2);
    expect(r.today.months - r.sooner.months).toBe(form("reduce_tenure").monthsSaved);
    expect(r.lowerEmi.emi).toBe(form("reduce_emi").newEMI);
  });

  it("recording it leaves the loan the report promised", async () => {
    for (const strategy of ["reduce_tenure", "reduce_emi"] as const) {
      const id = await loan();
      pay(id, 1, 2);
      const r = (await report(200000)).lumpSums.find((x) => x.loanId === id)!;
      if (r.kind !== "options" || !r.lowerEmi) throw new Error(r.kind);
      expect(r.canRecord).toBe(true);
      const o = strategy === "reduce_tenure" ? r.sooner : r.lowerEmi;
      await recordPrepayment(id, { prepayment_date: today, amount: 200000, prepayment_charge: 0, gst_on_charge: 0, kind: "part_payment", strategy });
      const left = (await getSchedule(id)).filter((e) => e.status === "scheduled");
      expect(left[0]).toMatchObject({ opening_principal: r.newOutstanding, emi_amount: o.emi });
      expect(left).toHaveLength(o.months);
      expect(left[left.length - 1].due_date).toBe(o.endDate);
    }
  });

  it("offers no lower EMI when the EMI is already too small for the time left", async () => {
    const id = await loan();
    await createCorrection(id, { effective_date: today, outstanding_principal: 1980000, emi_amount: 25335, interest_rate_pa: 11, tenure_remaining_months: 118 } as never);
    const r = (await report(50000)).lumpSums[0];
    if (r.kind !== "options") throw new Error(r.kind);
    expect(r.lowerEmi).toBeNull();
  });

  it("says when it closes the loan, nearly does, or is less than one EMI", async () => {
    await loan({ principal_sanctioned: 100000, principal_disbursed: 100000, emi_start_date: addMonthsClamped(start, 2), tenure_months: 12, emi_amount: 8745, prepayment_charge_pct_early: 5, prepayment_charge_pct_late: 5 });
    const clears = (await report(150000)).lumpSums[0];
    if (clears.kind !== "clears") throw new Error(clears.kind);
    expect(clears.closeCost).toBeGreaterThan(105900);
    expect(clears.closeCost + clears.leftOver).toBe(150000);
    const almost = (await report(106300)).lumpSums[0];
    expect(almost.kind).toBe("almost");
    const small = (await report(5000)).lumpSums[0];
    expect(small.kind).toBe("small");
  });

  it("puts the loan it saves most on first, and leaves out loans in another currency", async () => {
    await loan({ bank_name: "Cheap Bank", interest_rate_pa: 7, emi_amount: 23222 });
    await loan({ bank_name: "Dear Bank", interest_rate_pa: 12, emi_amount: 28694 });
    await loan({ bank_name: "Far Bank", currency: "USD" });
    const r = await report(200000);
    expect(r.lumpSums.map((x) => x.loanName)).toEqual(["Dear Bank Home Loan", "Cheap Bank Home Loan"]);
    expect(r.lumpSumSkipped).toEqual(["Far Bank Home Loan"]);
  });

  it("is left out when there's none", async () => {
    await loan();
    expect((await report(0, 5000)).lumpSums).toEqual([]);
  });
});

describe("the loan as it stands now", () => {
  it("starts after the last paid EMI, even with one left unmarked before it", async () => {
    const id = await loan();
    pay(id, 1, 2, 4, 5);
    const s = await getSchedule(id);
    expect((await report(0, 5000)).loans[0]).toMatchObject({ outstanding: s[4].closing_principal, remainingMonths: 115 });
  });

  it("uses the EMI and balance after an earlier prepayment", async () => {
    const id = await loan();
    const before = (await report(0, 5000)).loans[0];
    await recordPrepayment(id, { prepayment_date: today, amount: 300000, prepayment_charge: 0, gst_on_charge: 0, kind: "part_payment", strategy: "reduce_emi" });
    const after = (await report(0, 5000)).loans[0];
    expect(after.outstanding).toBe(before.outstanding - 300000);
    expect(after.emiAmount).toBeLessThan(before.emiAmount);
  });

  it("uses the balance, EMI and rate of a correction", async () => {
    const id = await loan();
    await createCorrection(id, { effective_date: today, outstanding_principal: 1800000, emi_amount: 26000, interest_rate_pa: 10 } as never);
    const l = (await report(100000, 0)).loans[0];
    expect(l).toMatchObject({ outstanding: 1800000, emiAmount: 26000, interestRate: 10 });
    expect(loanRateAt({ interest_rate_pa: 9 }, await getCorrections(id), addMonthsClamped(today, -1))).toBe(9);
  });

  it("takes 0 extra a month as none", async () => {
    await loan();
    const r = await report(100000, 0);
    expect(Math.abs(r.avalanche.monthsSaved)).toBeLessThanOrEqual(1);
  });
});

it("writes months the short way", () => {
  expect([102, 12, 5, 0].map(monthsText)).toEqual(["8 yr 6 mo", "1 yr", "5 mo", "0 mo"]);
});
