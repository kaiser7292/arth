/**
 * "If you pay a lump sum now": what one payment would do to one loan (the Payoff plan report,
 * app/goals/loan-payoff.tsx). Finishing sooner against a lower EMI, side by side, after the bank's
 * prepayment charge. Pure: nothing here is saved.
 *
 * The loan left is the next instalment's opening balance, so earlier prepayments and corrections
 * are already in it. The rounding follows the loan engine, so the numbers match what
 * the prepayment form (app/loans/[id]/prepayment.tsx) shows.
 */

import { computeEMI, computePrepaymentCharge, roundBy, type LoanTerms, type RoundMode, type ScheduleEntry } from "@/services/loan-engine";
import { daysBetween } from "@/utils/date";

/** Where a loan stands today. */
export interface LoanPosition {
  outstanding: number;
  /** The EMI being paid now: a prepayment or correction may have changed the original one. */
  emi: number;
  ratePct: number;
  /** Instalments still to come, in order. */
  remaining: ScheduleEntry[];
  /** EMIs due before today that aren't marked paid; counted as paid, as a prepayment today would. */
  unmarked: number;
}

export interface LumpSumOption {
  emi: number;
  months: number;
  /** The last instalment's date. */
  endDate: string;
  /** Interest saved, less the charge and GST. Below zero when the charge costs more. */
  saved: number;
}

interface Base {
  loanId: string;
  loanName: string;
  amount: number;
  charge: number;
  gst: number;
  today: { outstanding: number; emi: number; months: number; endDate: string };
  /** False once the last EMI date has passed: a prepayment then has nothing to change. */
  canRecord: boolean;
}

export type LumpSumResult = Base &
  (
    | { kind: "options"; newOutstanding: number; sooner: LumpSumOption; /** Null when the EMI is already too small to clear the loan in the time left. */ lowerEmi: LumpSumOption | null }
    /** Less than one EMI: the bank just takes it off the loan, with no choice to make. */
    | { kind: "small"; newOutstanding: number; saved: number }
    /** Enough to close the loan. `charge` and `gst` are the closing ones. */
    | { kind: "clears"; closeCost: number; leftOver: number; saved: number }
    /** Covers the loan itself, but not the interest and charges for closing it. */
    | { kind: "almost"; closeCost: number; short: number }
  );

const isPaid = (e: ScheduleEntry) => e.status === "paid" || e.status === "prepaid";

/**
 * The loan as it stands, from its saved schedule: what comes after today, and after anything paid
 * ahead. When the last EMI date has passed, whatever isn't marked paid. Null when nothing is left.
 * Pure.
 */
export function loanPosition(schedule: ScheduleEntry[], ratePct: number, corrections: { effective_date: string }[], today: string): LoanPosition | null {
  const lastPaid = schedule.reduce((n, e) => (isPaid(e) ? Math.max(n, e.installment_num) : n), 0);
  // The bank's own balance already counts the EMIs before a correction.
  const corrected = corrections.reduce((d, c) => (c.effective_date <= today && c.effective_date > d ? c.effective_date : d), "");
  const unpaid = [...schedule]
    .sort((a, b) => a.installment_num - b.installment_num)
    .filter((e) => e.installment_num > lastPaid && e.status !== "skipped" && e.due_date > corrected);
  const ahead = unpaid.filter((e) => e.due_date > today);
  const remaining = ahead.length > 0 ? ahead : unpaid;
  const next = remaining[0];
  if (!next || next.opening_principal <= 0) return null;
  return {
    outstanding: next.opening_principal,
    emi: next.emi_amount,
    ratePct,
    remaining,
    unmarked: ahead.length > 0 ? unpaid.filter((e) => e.due_date < today).length : 0,
  };
}

/** Pay `opening` down with `emi` a month: how many instalments, and the interest in them. */
function payDown(opening: number, emi: number, p: LoanPosition, maxMonths: number, mode: RoundMode): { months: number; interest: number } {
  const monthly = p.ratePct / 12 / 100;
  // A loan's very first instalment can cover a few days only; its interest is scaled the same way.
  const first = p.remaining[0];
  const firstRate = first.installment_num === 1 ? first.interest_component / first.opening_principal : monthly;
  let left = opening;
  let months = 0;
  let interest = 0;
  while (left > 0.01 && months < maxMonths) {
    const i = roundBy(left * (months === 0 ? firstRate : monthly), mode);
    months++;
    interest += i;
    const principal = roundBy(emi - i, mode);
    // The last instalment takes whatever is left.
    if (principal >= left || months === maxMonths) break;
    left = roundBy(left - principal, mode);
  }
  return { months, interest };
}

/** What paying `amount` today does to one loan. Pure. */
export function lumpSumOnLoan(args: {
  loanId: string;
  loanName: string;
  amount: number;
  position: LoanPosition;
  terms: LoanTerms;
  schedule: ScheduleEntry[];
  corrections: { effective_date: string }[];
  today: string;
  roundMode?: RoundMode;
}): LumpSumResult {
  const { loanId, loanName, amount, position: p, terms, today } = args;
  const mode = args.roundMode ?? "rupee";
  const months = p.remaining.length;
  const interestNow = p.remaining.reduce((s, e) => s + e.interest_component, 0);
  const paid = args.schedule.filter(isPaid).sort((a, b) => a.installment_num - b.installment_num);
  const paidCount = paid[paid.length - 1]?.installment_num ?? 0;
  const base = {
    loanId,
    loanName,
    amount,
    today: { outstanding: p.outstanding, emi: p.emi, months, endDate: p.remaining[months - 1].due_date },
    canRecord: p.remaining[0].due_date > today,
  };

  // Closing it: the loan, the interest since it was last brought up to date, the closing charge and GST.
  const since = [...args.schedule.map((e) => e.due_date), ...args.corrections.map((c) => c.effective_date)]
    .filter((d): d is string => !!d && d <= today)
    .reduce((a, b) => (b > a ? b : a), terms.disbursement_date);
  const accrued = p.outstanding * (p.ratePct / 365 / 100) * Math.max(daysBetween(since, today), 0);
  const closing = computePrepaymentCharge(terms, p.outstanding, today, "foreclosure", paidCount, p.outstanding);
  const closeCost = roundBy(p.outstanding + accrued + closing.charge + closing.gst, mode);
  if (amount >= closeCost) {
    return { ...base, ...closing, kind: "clears", closeCost, leftOver: amount - closeCost, saved: roundBy(interestNow - accrued - closing.charge - closing.gst, mode) };
  }

  const { charge, gst } = computePrepaymentCharge(terms, amount, today, "part_payment", paidCount, p.outstanding);
  const newOutstanding = roundBy(p.outstanding - (amount - charge - gst), "paise");
  if (newOutstanding < 1) return { ...base, charge, gst, kind: "almost", closeCost, short: closeCost - amount };

  const option = (emi: number, r: { months: number; interest: number }): LumpSumOption => ({
    emi,
    months: r.months,
    endDate: p.remaining[r.months - 1].due_date,
    saved: interestNow - r.interest - charge - gst,
  });
  const sooner = option(p.emi, payDown(newOutstanding, p.emi, p, months, mode));
  if (amount < p.emi) return { ...base, charge, gst, kind: "small", newOutstanding, saved: sooner.saved };
  const lower = roundBy(computeEMI(newOutstanding, p.ratePct, months), mode);
  return {
    ...base,
    charge,
    gst,
    kind: "options",
    newOutstanding,
    sooner,
    lowerEmi: lower < p.emi ? option(lower, payDown(newOutstanding, lower, p, months, mode)) : null,
  };
}

/** The most this payment can save on the loan, for putting loans in order. Pure. */
export function bestSaving(r: LumpSumResult): number {
  if (r.kind === "options") return Math.max(r.sooner.saved, r.lowerEmi?.saved ?? -Infinity);
  return r.kind === "almost" ? -Infinity : r.saved;
}

/** "8 yr 6 mo", "11 mo". Pure. */
export function monthsText(n: number): string {
  const y = Math.floor(n / 12);
  const m = n % 12;
  return [y > 0 ? `${y} yr` : "", m > 0 || y === 0 ? `${m} mo` : ""].filter(Boolean).join(" ");
}
