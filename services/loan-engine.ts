/**
 * Loan engine (v17.0.0) — pure amortization + prepayment math, no DB.
 *
 * Reducing-balance only in v1 (flat/simple deferred). Handles the
 * broken-period-interest case from the Axis PDF: disbursed Apr 5, first EMI
 * Apr 10 → installment 1 has only 5 days of simple interest, rest behaves
 * like a standard monthly reducing-balance schedule.
 */

import { generateUUID } from "@/utils/uuid";
import { daysBetween, parseSqliteUtc, toIsoDate } from "@/utils/date";

// ─── Types ────────────────────────────────────────────────

export type RoundMode = "rupee" | "paise";

export interface LoanParams {
  principal_disbursed: number;
  interest_rate_pa: number;          // e.g. 11.49 (percent)
  tenure_months: number;
  emi_amount: number;                // stored as-is; engine derives if 0
  disbursement_date: string;         // YYYY-MM-DD
  emi_start_date: string;            // YYYY-MM-DD
  emi_day_of_month: number;          // 1..31
  interest_method?: "reducing" | "flat" | "simple";
  /** v17.5.2 — 'rupee' matches Indian bank statements; 'paise' for non-INR. Default 'rupee'. */
  round_mode?: RoundMode;
}

export interface ScheduleEntry {
  id: string;
  installment_num: number;
  due_date: string;                  // YYYY-MM-DD
  opening_principal: number;
  emi_amount: number;
  principal_component: number;
  interest_component: number;
  closing_principal: number;
  status: "scheduled" | "paid" | "overdue" | "prepaid" | "skipped";
}

export interface Prepayment {
  prepayment_date: string;
  amount: number;                    // gross
  prepayment_charge: number;
  gst_on_charge: number;
  kind: "part_payment" | "foreclosure";
  strategy?: "reduce_tenure" | "reduce_emi";
  /** When it was recorded: puts it before or after a correction dated the same day. */
  created_at?: string;
}

/**
 * Manual correction at a point in time. When present,
 * `computeOutstandingAt` seeds from the latest correction on-or-before
 * asOfDate instead of walking the full paid chain from origin.
 */
export interface Correction {
  effective_date: string;            // YYYY-MM-DD
  outstanding_principal: number;
  created_at?: string;
}

export interface PrepaymentImpact {
  charge: number;
  gst: number;
  netApplied: number;                // amount - charge - gst, goes against principal
  newTenure: number | null;          // only for reduce_tenure
  newEMI: number | null;             // only for reduce_emi
  interestSavedTotal: number;
  monthsSaved: number;
}

export interface ForeclosureQuote {
  principalOutstanding: number;
  interestAccruedToDate: number;
  prepaymentCharge: number;
  gst: number;
  totalToPay: number;
  interestSavedVsTerm: number;
  monthsSaved: number;
}

export interface LoanTerms {
  prepayment_charge_pct_early: number;
  prepayment_charge_pct_late: number;
  prepayment_charge_threshold_emis: number | null;
  foreclosure_waiver_months: number | null;
  foreclosure_waiver_min_amount: number | null;
  gst_pct: number;
  principal_sanctioned: number;
  disbursement_date: string;
  tenure_months: number;
}

// ─── Helpers ───────────────────────────────────────────────

interface LoanEvent {
  kind: "prepayment" | "correction";
  date: string;
  created_at?: string;
  /** A prepayment that closed the loan. */
  foreclosure?: boolean;
}

/**
 * Where an event falls within its day. Only one entered on that very day has a time that means
 * anything. Otherwise prepayments go first and corrections last: the bank's balance for a day is
 * taken to include that day's prepayments, even ones entered or linked later. Closing the loan is
 * always the last thing that day.
 */
function timeOfDay(e: LoanEvent): string {
  if (e.foreclosure) return "~~";
  const at = parseSqliteUtc(e.created_at);
  if (at && toIsoDate(at) === e.date) return at.toISOString();
  return e.kind === "prepayment" ? "" : "~";
}

/** Which came first, for replaying a loan's history. A tie puts the prepayment first. */
export function compareLoanEvents(a: LoanEvent, b: LoanEvent): number {
  if (a.date !== b.date) return a.date < b.date ? -1 : 1;
  const x = timeOfDay(a);
  const y = timeOfDay(b);
  if (x !== y) return x < y ? -1 : 1;
  return a.kind === b.kind ? 0 : a.kind === "prepayment" ? -1 : 1;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Rounder that honors the loan's rounding mode. 'rupee' → nearest ₹1 (Indian bank convention); 'paise' → ₹0.01 (two-decimal). */
export function roundBy(n: number, mode: RoundMode | undefined): number {
  return mode === "paise" ? round2(n) : Math.round(n);
}

/** EMI formula: P × r × (1+r)^n / ((1+r)^n − 1). Returns 0 for degenerate inputs. */
export function computeEMI(
  principal: number,
  annualRatePct: number,
  tenureMonths: number,
): number {
  if (principal <= 0 || tenureMonths <= 0) return 0;
  const r = annualRatePct / 12 / 100;
  if (r === 0) return round2(principal / tenureMonths);
  const pow = Math.pow(1 + r, tenureMonths);
  return round2((principal * r * pow) / (pow - 1));
}

/** Add N calendar months to a YYYY-MM-DD string, preserving day-of-month when possible. */
function addMonths(ymd: string, n: number, targetDayOfMonth: number): string {
  const [ys, ms] = ymd.split("-");
  const y = parseInt(ys, 10);
  const m = parseInt(ms, 10) - 1;
  const d = new Date(y, m + n, 1);
  const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  const day = Math.min(targetDayOfMonth, last);
  const yy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(day).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}


// ─── Schedule generation ──────────────────────────────────

/**
 * Generate the full amortization schedule.
 *
 * Handles broken-period interest: if the gap from disbursement to first EMI is
 * not exactly a calendar month, installment 1 charges simple interest for that
 * gap, and the principal component absorbs the difference against the standard
 * EMI. This matches the Axis PDF (1,944 interest on installment 1 instead of
 * the ~9,524 that monthly interest would compute).
 */
export function generateSchedule(params: LoanParams): ScheduleEntry[] {
  const {
    principal_disbursed,
    interest_rate_pa,
    tenure_months,
    emi_start_date,
    emi_day_of_month,
    disbursement_date,
  } = params;

  const roundMode: RoundMode = params.round_mode ?? "rupee";
  const r = (n: number) => roundBy(n, roundMode);

  const emi = params.emi_amount > 0
    ? r(params.emi_amount)
    : r(computeEMI(principal_disbursed, interest_rate_pa, tenure_months));

  const monthlyRate = interest_rate_pa / 12 / 100;
  const dailyRate = interest_rate_pa / 365 / 100;

  const schedule: ScheduleEntry[] = [];
  let opening = r(principal_disbursed);

  for (let i = 1; i <= tenure_months; i++) {
    const dueDate =
      i === 1
        ? emi_start_date
        : addMonths(emi_start_date, i - 1, emi_day_of_month);

    // Broken-period for installment 1 if disbursement-to-EMI-start isn't ~30 days
    let interest: number;
    if (i === 1) {
      const gapDays = daysBetween(disbursement_date, emi_start_date);
      if (gapDays > 0 && gapDays < 28) {
        interest = r(opening * dailyRate * gapDays);
      } else {
        interest = r(opening * monthlyRate);
      }
    } else {
      interest = r(opening * monthlyRate);
    }

    // Last installment (the EMI may clear the loan before its full term): only what's left
    let principalComp: number;
    let thisEmi: number;
    if (i === tenure_months || r(emi - interest) >= opening) {
      principalComp = r(opening);
      thisEmi = r(principalComp + interest);
    } else {
      principalComp = r(emi - interest);
      thisEmi = emi;
    }
    const closing = r(Math.max(opening - principalComp, 0));

    schedule.push({
      id: generateUUID(),
      installment_num: i,
      due_date: dueDate,
      opening_principal: r(opening),
      emi_amount: thisEmi,
      principal_component: principalComp,
      interest_component: interest,
      closing_principal: closing,
      status: "scheduled",
    });

    opening = closing;
    if (opening <= 0) break;
  }

  return schedule;
}

// ─── Outstanding calculation ──────────────────────────────

/**
 * Outstanding principal as of a given date.
 *
 * Precedence, in order:
 *   1. Latest manual correction on-or-before asOfDate → seed outstanding
 *      from correction.outstanding_principal, then walk paid/prepaid
 *      installments and prepayments AFTER the correction date only.
 *   2. No applicable correction → walk the schedule from origin
 *      (legacy v17.0.0 behavior).
 *
 * Corrections are authoritative because they reflect the bank's actual
 * ledger at a point in time. Paid installments + prepayments dated before
 * the correction are already baked into `correction.outstanding_principal`.
 */
export function computeOutstandingAt(
  schedule: ScheduleEntry[],
  prepayments: Prepayment[],
  asOfDate: string,
  principalDisbursed: number,
  corrections: Correction[] = [],
): number {
  const sorted = [...schedule].sort(
    (a, b) => a.installment_num - b.installment_num,
  );

  // Pick the latest correction on-or-before asOfDate (if any).
  const correction = corrections
    .filter((c) => c.effective_date <= asOfDate)
    .map((c) => ({ ...c, kind: "correction" as const, date: c.effective_date }))
    .sort(compareLoanEvents)
    .pop();

  let outstanding = correction ? correction.outstanding_principal : principalDisbursed;
  let lastPaidDue = "";
  for (const entry of sorted) {
    if (entry.due_date > asOfDate) break;
    // Entries at or before the correction date are already in it.
    if (correction && entry.due_date <= correction.date) continue;
    if (entry.status === "paid" || entry.status === "prepaid") {
      outstanding = entry.closing_principal;
      lastPaidDue = entry.due_date;
    }
  }

  // Prepayments since then, net of charge + GST. One made before the last paid EMI fell due is
  // already in that EMI's closing balance (applyPrepayment rebuilt it), and one made before the
  // correction is in the bank's figure: neither comes off again.
  for (const p of prepayments) {
    if (p.prepayment_date > asOfDate) continue;
    if (correction && compareLoanEvents({ kind: "prepayment", date: p.prepayment_date, created_at: p.created_at, foreclosure: p.kind === "foreclosure" }, correction) < 0) continue;
    if (p.kind === "foreclosure") return 0;
    if (p.prepayment_date < lastPaidDue) continue;
    // Charge + GST above the amount itself must not raise the balance.
    outstanding = Math.max(outstanding - Math.max(p.amount - p.prepayment_charge - p.gst_on_charge, 0), 0);
  }

  return round2(outstanding);
}

// ─── Prepayment charge calculation ────────────────────────

export function computePrepaymentCharge(
  loan: LoanTerms,
  amount: number,
  prepaymentDate: string,
  kind: "part_payment" | "foreclosure",
  installmentsPaid: number,
  principalOutstanding: number,
): { charge: number; gst: number } {
  const remainingEmis = loan.tenure_months - installmentsPaid;

  // Foreclosure waiver (per Axis PDF: 1y after disbursement + ≥₹10L + from own funds)
  if (kind === "foreclosure" && loan.foreclosure_waiver_months !== null) {
    const monthsSinceDisbursement = Math.floor(
      daysBetween(loan.disbursement_date, prepaymentDate) / 30,
    );
    const minAmountOk =
      loan.foreclosure_waiver_min_amount === null ||
      loan.principal_sanctioned >= loan.foreclosure_waiver_min_amount;
    if (
      monthsSinceDisbursement >= loan.foreclosure_waiver_months &&
      minAmountOk
    ) {
      return { charge: 0, gst: 0 };
    }
  }

  // Threshold-based rate pick
  let ratePct = loan.prepayment_charge_pct_late;
  if (
    loan.prepayment_charge_threshold_emis !== null &&
    remainingEmis <= loan.prepayment_charge_threshold_emis
  ) {
    ratePct = loan.prepayment_charge_pct_early;
  }

  // Charge base: principal outstanding for foreclosure; part-payment amount for part-payment
  const chargeBase = kind === "foreclosure" ? principalOutstanding : amount;
  const charge = round2((chargeBase * ratePct) / 100);
  const gst = round2((charge * loan.gst_pct) / 100);

  return { charge, gst };
}

// ─── Prepayment application (schedule regeneration) ────────

/**
 * Apply a prepayment to the schedule. Returns a new schedule.
 *
 * Instalments due on or before the prepayment date stay exactly as they are, marked paid or not:
 * the bank worked them out on the balance before it. The ones after are worked out again from the
 * balance the schedule had there, so earlier prepayments and corrections stay counted:
 *   - reduce_tenure: same EMI, ends sooner.
 *   - reduce_emi: same months, smaller EMI.
 *   - less than one EMI: neither; only the last instalment shrinks, as banks do it.
 * A foreclosure leaves only what was paid.
 */
export function applyPrepayment(
  schedule: ScheduleEntry[],
  loan: LoanParams,
  prepayment: Prepayment,
): ScheduleEntry[] {
  const roundMode: RoundMode = loan.round_mode ?? "rupee";
  const r = (n: number) => roundBy(n, roundMode);
  const sorted = [...schedule].sort((a, b) => a.installment_num - b.installment_num);
  if (prepayment.kind === "foreclosure") {
    return sorted.filter((e) => e.status === "paid" || e.status === "prepaid");
  }

  const kept = sorted.filter((e) => e.due_date <= prepayment.prepayment_date);
  const after = sorted.filter((e) => e.due_date > prepayment.prepayment_date);
  const next = after[0];
  if (!next) return sorted;

  // The EMI being paid at that point: an earlier prepayment or correction may have changed it.
  const currentEmi = next.emi_amount;
  // Charge + GST above the amount itself must not raise the balance.
  const net = Math.max(prepayment.amount - prepayment.prepayment_charge - prepayment.gst_on_charge, 0);
  let opening = Math.max(next.opening_principal - net, 0);

  const monthlyRate = loan.interest_rate_pa / 12 / 100;
  // The gross amount decides, as in the form: "exactly one EMI" may choose.
  const lowersEmi = prepayment.strategy === "reduce_emi" && prepayment.amount >= currentEmi;
  const emi = lowersEmi ? r(computeEMI(opening, loan.interest_rate_pa, after.length)) : currentEmi;

  const tail: ScheduleEntry[] = [];
  for (let i = 0; i < after.length && opening > 0.01; i++) {
    const num = next.installment_num + i;
    // The loan's very first instalment can cover a few days only: keep its own share of interest.
    const rate = num === 1 && next.opening_principal > 0 ? next.interest_component / next.opening_principal : monthlyRate;
    const interest = r(opening * rate);
    let principal = r(emi - interest);
    let thisEmi = emi;
    // The last instalment takes whatever is left.
    if (principal >= opening || i === after.length - 1) {
      principal = r(opening);
      thisEmi = r(principal + interest);
    }
    const closing = r(Math.max(opening - principal, 0));
    tail.push({
      id: generateUUID(),
      installment_num: num,
      due_date: after[i].due_date,
      opening_principal: r(opening),
      emi_amount: thisEmi,
      principal_component: principal,
      interest_component: interest,
      closing_principal: closing,
      status: after[i].status,
    });
    opening = closing;
  }

  return [...kept, ...tail];
}

// ─── Foreclosure quote ────────────────────────────────────

export function computeForeclosureQuote(
  loan: LoanParams & LoanTerms,
  schedule: ScheduleEntry[],
  prepayments: Prepayment[],
  asOf: string,
  corrections: Correction[] = [],
): ForeclosureQuote {
  const sorted = [...schedule].sort((a, b) => a.installment_num - b.installment_num);
  const paidInstallments = sorted.filter(
    (e) => e.status === "paid" || e.status === "prepaid",
  );
  const lastPaid = paidInstallments[paidInstallments.length - 1];
  const installmentsPaid = lastPaid?.installment_num ?? 0;

  const principalOutstanding = computeOutstandingAt(
    schedule,
    prepayments,
    asOf,
    loan.principal_disbursed,
    corrections,
  );

  // Accrued interest from last paid EMI's due date to asOf
  const fromDate = lastPaid?.due_date ?? loan.disbursement_date;
  const days = Math.max(daysBetween(fromDate, asOf), 0);
  const dailyRate = loan.interest_rate_pa / 365 / 100;
  const interestAccruedToDate = round2(principalOutstanding * dailyRate * days);

  const { charge, gst } = computePrepaymentCharge(
    loan,
    principalOutstanding,
    asOf,
    "foreclosure",
    installmentsPaid,
    principalOutstanding,
  );

  const totalToPay = round2(
    principalOutstanding + interestAccruedToDate + charge + gst,
  );

  // Interest that would've been paid if running to term
  const interestRemaining = sorted
    .filter((e) => e.status === "scheduled" && e.due_date > asOf)
    .reduce((s, e) => s + e.interest_component, 0);

  return {
    principalOutstanding,
    interestAccruedToDate,
    prepaymentCharge: charge,
    gst,
    totalToPay,
    interestSavedVsTerm: round2(interestRemaining - interestAccruedToDate - charge - gst),
    monthsSaved: sorted.filter(
      (e) => e.status === "scheduled" && e.due_date > asOf,
    ).length,
  };
}

// ─── What-if: prepayment impact ───────────────────────────

export function computePrepaymentImpact(
  loan: LoanParams & LoanTerms,
  schedule: ScheduleEntry[],
  prepayments: Prepayment[],
  amount: number,
  prepaymentDate: string,
  strategy: "reduce_tenure" | "reduce_emi",
  corrections: Correction[] = [],
): PrepaymentImpact {
  const sorted = [...schedule].sort((a, b) => a.installment_num - b.installment_num);
  const paidInstallments = sorted.filter(
    (e) => e.status === "paid" || e.status === "prepaid",
  );
  const installmentsPaid = paidInstallments[paidInstallments.length - 1]?.installment_num ?? 0;

  const principalOutstanding = computeOutstandingAt(
    schedule,
    prepayments,
    prepaymentDate,
    loan.principal_disbursed,
    corrections,
  );

  const { charge, gst } = computePrepaymentCharge(
    loan,
    amount,
    prepaymentDate,
    "part_payment",
    installmentsPaid,
    principalOutstanding,
  );

  const netApplied = round2(amount - charge - gst);

  // Interest-to-term before prepay
  const interestBefore = sorted
    .filter((e) => e.status === "scheduled" && e.due_date > prepaymentDate)
    .reduce((s, e) => s + e.interest_component, 0);

  // Simulate new schedule after prepay
  const fakePrepay: Prepayment = {
    prepayment_date: prepaymentDate,
    amount,
    prepayment_charge: charge,
    gst_on_charge: gst,
    kind: "part_payment",
    strategy,
  };
  const newSchedule = applyPrepayment(schedule, loan, fakePrepay);
  const interestAfter = newSchedule
    .filter((e) => e.status === "scheduled" && e.due_date > prepaymentDate)
    .reduce((s, e) => s + e.interest_component, 0);

  const interestSavedTotal = round2(interestBefore - interestAfter);
  const originalRemainingCount = sorted.filter(
    (e) => e.status === "scheduled" && e.due_date > prepaymentDate,
  ).length;
  const newRemainingCount = newSchedule.filter(
    (e) => e.status === "scheduled" && e.due_date > prepaymentDate,
  ).length;
  const monthsSaved = Math.max(originalRemainingCount - newRemainingCount, 0);

  let newTenure: number | null = null;
  let newEMI: number | null = null;
  if (strategy === "reduce_tenure") {
    newTenure = newSchedule.length;
  } else {
    const tail = newSchedule.filter(
      (e) => e.due_date > prepaymentDate && e.status === "scheduled",
    );
    // v17.5.13 — fallback to current-schedule EMI, not sanctioned, so a
    // no-op reduce_emi (prepayment == current EMI) still shows the right
    // post-prepay number in the preview.
    const currentSchedEmi =
      sorted.find(
        (e) =>
          (e.status === "scheduled" || e.status === "overdue") &&
          e.due_date > prepaymentDate,
      )?.emi_amount ?? loan.emi_amount;
    newEMI = tail[0]?.emi_amount ?? currentSchedEmi;
  }

  return {
    charge,
    gst,
    netApplied,
    newTenure,
    newEMI,
    interestSavedTotal,
    monthsSaved,
  };
}
