/**
 * Loan Accounts service (v17.0.0).
 *
 * Wraps DB ops for `loan_accounts` / `loan_schedule_entries` / `loan_prepayments`.
 * Amortization math lives in services/loan-engine.ts (pure, no DB).
 *
 * Creation flow:
 *   1. createManualAccount() creates a financial_accounts row (account_type='loan').
 *   2. createLoan() creates the loan_accounts sibling + generates schedule entries.
 *
 * Soft-delete via status='closed'; hard-delete deferred to v17.1.0+.
 */

import { getDatabase } from "@/database";
import { createManualAccount, closeAccount, reopenAccount } from "@/services/financial-account";
import {
    applyPrepayment,
    computeEMI,
    compareLoanEvents,
    computeOutstandingAt,
    generateSchedule,
    type Correction,
    type LoanParams,
    type LoanTerms,
    type Prepayment,
    type ScheduleEntry,
} from "@/services/loan-engine";
import { effectiveAmountSql } from "@/services/expense-effective-amount";
import { bumpDataVersion } from "@/services/settings";
import { logger } from "@/utils/logger";
import { generateUUID } from "@/utils/uuid";
import { todayIso } from "@/utils/local-date";

// ─── Types ────────────────────────────────────────────────

export type LoanType =
  | "personal"
  | "home"
  | "auto"
  | "education"
  | "business"
  | "gold"
  | "against_fd"
  | "other";

export type LoanStatus = "active" | "closed" | "foreclosed" | "written_off";
export type InterestType = "fixed" | "floating";
export type InterestMethod = "reducing" | "flat" | "simple";
export type RepaymentMode = "si" | "nach" | "pdc" | "manual";

export interface LoanAccount {
  id: string;
  financial_account_id: string;
  agreement_id: string | null;
  loan_type: LoanType;
  currency: string;
  principal_sanctioned: number;
  principal_disbursed: number;
  disbursement_date: string;
  emi_start_date: string;
  emi_day_of_month: number;
  interest_rate_pa: number;
  interest_type: InterestType;
  interest_method: InterestMethod;
  tenure_months: number;
  emi_amount: number;
  repayment_mode: RepaymentMode | null;
  processing_fee: number;
  stamp_duty: number;
  insurance_premium: number;
  prepayment_charge_pct_early: number;
  prepayment_charge_pct_late: number;
  prepayment_charge_threshold_emis: number | null;
  foreclosure_waiver_months: number | null;
  foreclosure_waiver_min_amount: number | null;
  penal_rate_pa: number;
  penal_rate_cap_pa: number;
  gst_pct: number;
  fx_rate: number | null;
  fx_rate_date: string | null;
  status: LoanStatus;
  closed_date: string | null;
  notes: string | null;
  /** v17.5.2 — rupee rounding matches Indian bank statements; paise for non-INR. */
  round_mode: "rupee" | "paise";
  /** Always 'generated' as of v1.2.0 — manual_csv was retired (migration 051). */
  schedule_source: "generated";
  /** v17.6.0 — last EMI-reminder SMS metadata (used for the loan detail banner). */
  last_sms_reminder_at: string | null;
  last_sms_reminder_due_date: string | null;
  last_sms_reminder_amount: number | null;
  created_at: string;
  updated_at: string;
}

export interface LoanScheduleEntry {
  id: string;
  loan_account_id: string;
  installment_num: number;
  due_date: string;
  opening_principal: number;
  emi_amount: number;
  principal_component: number;
  interest_component: number;
  closing_principal: number;
  status: "scheduled" | "paid" | "overdue" | "prepaid" | "skipped";
  linked_expense_id: string | null;
  paid_date: string | null;
  paid_amount: number | null;
}

export interface LoanPrepaymentRow {
  id: string;
  loan_account_id: string;
  prepayment_date: string;
  amount: number;
  prepayment_charge: number;
  gst_on_charge: number;
  kind: "part_payment" | "foreclosure";
  strategy: "reduce_tenure" | "reduce_emi" | null;
  linked_expense_id: string | null;
  notes: string | null;
  created_at: string;
}

export interface LoanCorrectionRow {
  id: string;
  loan_account_id: string;
  effective_date: string;
  outstanding_principal: number;
  emi_amount: number;
  tenure_remaining_months: number | null;
  /** v1.2.0 — optional rate override; null = rate didn't change */
  interest_rate_pa: number | null;
  reason: string | null;
  created_at: string;
  updated_at: string;
}

export interface CreateLoanInput {
  user_id: string;
  bank_name: string;
  /**
   * v17.6.0 — last-N digits of the bank account / loan agreement number as
   * shown in EMI SMS or NACH mandate. Stored on financial_accounts.account_identifier.
   * Enables dedup matching against SMS-auto-created loan accounts and hooks
   * up the EMI reminder SMS → loan linking path.
   */
  account_identifier?: string;
  agreement_id?: string;
  loan_type: LoanType;
  currency?: string;
  principal_sanctioned: number;
  principal_disbursed: number;
  disbursement_date: string;
  emi_start_date: string;
  emi_day_of_month: number;
  interest_rate_pa: number;
  interest_type: InterestType;
  interest_method?: InterestMethod;
  tenure_months: number;
  emi_amount?: number;
  repayment_mode?: RepaymentMode;
  processing_fee?: number;
  stamp_duty?: number;
  insurance_premium?: number;
  prepayment_charge_pct_early?: number;
  prepayment_charge_pct_late?: number;
  prepayment_charge_threshold_emis?: number;
  foreclosure_waiver_months?: number;
  foreclosure_waiver_min_amount?: number;
  penal_rate_pa?: number;
  penal_rate_cap_pa?: number;
  gst_pct?: number;
  notes?: string;
  account_label?: string;
}

// ─── Create ───────────────────────────────────────────────

export async function createLoan(input: CreateLoanInput): Promise<string> {
  const db = getDatabase();

  const emi =
    input.emi_amount && input.emi_amount > 0
      ? input.emi_amount
      : computeEMI(input.principal_disbursed, input.interest_rate_pa, input.tenure_months);

  // v17.6.0 — prefer user-entered bank account number over agreement_id for
  // financial_accounts.account_identifier. This is the field SMS matching uses.
  const acctIdDigits = (input.account_identifier ?? "").replace(/\D/g, "");
  const resolvedIdentifier =
    acctIdDigits.length > 0
      ? acctIdDigits
      : input.agreement_id ?? `loan-${Date.now().toString().slice(-6)}`;

  // v17.6.0 — dedup Tier 1: exact (bank_name, account_identifier) match on
  // another loan-type FA. If found, reuse that FA instead of creating a new
  // one — silently merges an SMS-auto-created loan card into the manually
  // added loan. Skip the placeholder identifier class (loan-<timestamp>).
  const placeholderRegex = /^loan-\d+$/;
  let financialAccountId: string | null = null;
  if (!placeholderRegex.test(resolvedIdentifier)) {
    const existing = await db.getFirstAsync<{ id: string }>(
      `SELECT id FROM financial_accounts
        WHERE user_id = ?
          AND is_active = 1
          AND account_type = 'loan'
          AND LOWER(TRIM(bank_name)) = LOWER(TRIM(?))
          AND account_identifier = ?
        ORDER BY created_at ASC
        LIMIT 1;`,
      input.user_id,
      input.bank_name,
      resolvedIdentifier,
    );
    // Only reuse when it's not already bound to another loan_accounts row —
    // otherwise we'd attach a second loan to a single FA.
    if (existing) {
      const alreadyBound = await db.getFirstAsync<{ id: string }>(
        "SELECT id FROM loan_accounts WHERE financial_account_id = ? LIMIT 1;",
        existing.id,
      );
      if (!alreadyBound) {
        financialAccountId = existing.id;
        // Refresh label to the user-chosen one, since the SMS-created FA
        // would've had an auto-generated label.
        if (input.account_label) {
          await db.runAsync(
            "UPDATE financial_accounts SET account_label = ?, updated_at = datetime('now') WHERE id = ?;",
            input.account_label,
            existing.id,
          );
        }
      }
    }
  }

  // No exact-match reuse → create the FA row fresh.
  if (!financialAccountId) {
    financialAccountId = await createManualAccount({
      userId: input.user_id,
      bankName: input.bank_name,
      accountType: "loan",
      accountIdentifier: resolvedIdentifier,
      accountLabel: input.account_label ?? `${input.bank_name} ${input.loan_type}`,
      initialBalance: input.principal_disbursed,
    });
  }

  // 2. Create the loan_accounts row
  const loanId = generateUUID();
  const now = new Date().toISOString();
  const currency = input.currency ?? "INR";
  const roundMode: "rupee" | "paise" = currency === "INR" ? "rupee" : "paise";
  await db.runAsync(
    `INSERT INTO loan_accounts (
      id, financial_account_id, agreement_id, loan_type, currency,
      principal_sanctioned, principal_disbursed, disbursement_date, emi_start_date, emi_day_of_month,
      interest_rate_pa, interest_type, interest_method, tenure_months, emi_amount,
      repayment_mode, processing_fee, stamp_duty, insurance_premium,
      prepayment_charge_pct_early, prepayment_charge_pct_late, prepayment_charge_threshold_emis,
      foreclosure_waiver_months, foreclosure_waiver_min_amount,
      penal_rate_pa, penal_rate_cap_pa, gst_pct, status, notes, round_mode, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
    loanId,
    financialAccountId,
    input.agreement_id ?? null,
    input.loan_type,
    currency,
    input.principal_sanctioned,
    input.principal_disbursed,
    input.disbursement_date,
    input.emi_start_date,
    input.emi_day_of_month,
    input.interest_rate_pa,
    input.interest_type,
    input.interest_method ?? "reducing",
    input.tenure_months,
    emi,
    input.repayment_mode ?? null,
    input.processing_fee ?? 0,
    input.stamp_duty ?? 0,
    input.insurance_premium ?? 0,
    input.prepayment_charge_pct_early ?? 0,
    input.prepayment_charge_pct_late ?? 0,
    input.prepayment_charge_threshold_emis ?? null,
    input.foreclosure_waiver_months ?? null,
    input.foreclosure_waiver_min_amount ?? null,
    input.penal_rate_pa ?? 0,
    input.penal_rate_cap_pa ?? 0,
    input.gst_pct ?? 18,
    "active",
    input.notes ?? null,
    roundMode,
    now,
    now,
  );

  // 3. Generate + insert the amortization schedule
  const params: LoanParams = {
    principal_disbursed: input.principal_disbursed,
    interest_rate_pa: input.interest_rate_pa,
    tenure_months: input.tenure_months,
    emi_amount: emi,
    disbursement_date: input.disbursement_date,
    emi_start_date: input.emi_start_date,
    emi_day_of_month: input.emi_day_of_month,
    interest_method: input.interest_method ?? "reducing",
    round_mode: roundMode,
  };
  const schedule = generateSchedule(params);
  await batchInsertScheduleEntries(db, loanId, schedule);

  bumpDataVersion();
  return loanId;
}

/**
 * Bulk-insert schedule entries in chunks of 50 to amortize fsync cost.
 * Caller owns transaction boundaries.
 */
async function batchInsertScheduleEntries(
  db: ReturnType<typeof getDatabase>,
  loanId: string,
  schedule: ScheduleEntry[],
): Promise<void> {
  const CHUNK = 50;
  for (let i = 0; i < schedule.length; i += CHUNK) {
    const chunk = schedule.slice(i, i + CHUNK);
    const placeholders = chunk
      .map(() => "(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .join(", ");
    const values: (string | number | null)[] = [];
    for (const entry of chunk) {
      values.push(
        entry.id,
        loanId,
        entry.installment_num,
        entry.due_date,
        entry.opening_principal,
        entry.emi_amount,
        entry.principal_component,
        entry.interest_component,
        entry.closing_principal,
        entry.status,
      );
    }
    await db.runAsync(
      `INSERT INTO loan_schedule_entries (
        id, loan_account_id, installment_num, due_date, opening_principal, emi_amount,
        principal_component, interest_component, closing_principal, status
      ) VALUES ${placeholders};`,
      ...values,
    );
  }
}

// ─── Read ─────────────────────────────────────────────────

export async function getLoanById(id: string): Promise<LoanAccount | null> {
  const db = getDatabase();
  return db.getFirstAsync<LoanAccount>(
    "SELECT * FROM loan_accounts WHERE id = ?;",
    id,
  );
}

export async function getLoanByFinancialAccountId(
  financialAccountId: string,
): Promise<LoanAccount | null> {
  const db = getDatabase();
  return db.getFirstAsync<LoanAccount>(
    "SELECT * FROM loan_accounts WHERE financial_account_id = ?;",
    financialAccountId,
  );
}

const LOAN_KIND: Record<string, string> = {
  personal: "Personal loan",
  home: "Home loan",
  auto: "Car loan",
  education: "Education loan",
  business: "Business loan",
  gold: "Gold loan",
  against_fd: "Loan against FD",
  other: "Loan",
};

export interface DebtServicingLoan {
  loanId: string;
  /** "HDFC Home loan" */
  name: string;
  /** EMIs and prepayments paid in the range (expenses linked to the loan). */
  paid: number;
  /** The part of `paid` that was a prepayment. */
  prepaid: number;
  /** EMIs due by the schedule. Prepayments and EMI or tenure changes rebuild the schedule, so this follows them. */
  due: number;
}

/**
 * Debt servicing for a date range (usually a month), for the Budget tab: what each loan took
 * (expenses linked to it, EMIs and prepayments) and what its schedule says is due. Rupee loans only,
 * like the Yearly Plan. Never counted against a category budget; shown as the budget's fixed part.
 */
export async function getDebtServicing(
  userId: string,
  startDate: string,
  endDate: string,
): Promise<{ paid: number; prepaid: number; due: number; loans: DebtServicingLoan[] }> {
  const db = getDatabase();
  const [paidRows, dueRows] = await Promise.all([
    db.getAllAsync<{ loan_id: string; total: number | null; prepaid: number | null }>(
      `SELECT ll.loan_account_id AS loan_id, SUM(${effectiveAmountSql("e")}) AS total,
              SUM(CASE WHEN ll.link_kind = 'prepayment' THEN ${effectiveAmountSql("e")} ELSE 0 END) AS prepaid
       FROM expenses e
       JOIN expense_loan_links ll ON ll.expense_id = e.id
       JOIN loan_accounts la ON la.id = ll.loan_account_id
       WHERE e.user_id = ? AND e.status = 'approved' AND e.nature = 'realized' AND e.deleted_at IS NULL
         AND (e.reclassified_as_transfer IS NULL OR e.reclassified_as_transfer = 0)
         AND COALESCE(la.currency, 'INR') = 'INR'
         AND e.date >= ? AND e.date <= ?
       GROUP BY ll.loan_account_id;`,
      userId,
      startDate,
      endDate,
    ),
    db.getAllAsync<{ loan_id: string; total: number | null }>(
      `SELECT se.loan_account_id AS loan_id, SUM(se.emi_amount) AS total
       FROM loan_schedule_entries se
       JOIN loan_accounts la ON la.id = se.loan_account_id
       JOIN financial_accounts fa ON fa.id = la.financial_account_id
       WHERE fa.user_id = ? AND COALESCE(la.currency, 'INR') = 'INR'
         AND (la.status = 'active' OR se.status = 'paid')
         AND se.due_date >= ? AND se.due_date <= ?
       GROUP BY se.loan_account_id;`,
      userId,
      startDate,
      endDate,
    ),
  ]);
  const ids = [...new Set([...paidRows, ...dueRows].map((r) => r.loan_id))];
  if (ids.length === 0) return { paid: 0, prepaid: 0, due: 0, loans: [] };
  const names = await db.getAllAsync<{ id: string; bank_name: string | null; account_label: string | null; loan_type: string }>(
    `SELECT la.id, fa.bank_name, fa.account_label, la.loan_type
     FROM loan_accounts la JOIN financial_accounts fa ON fa.id = la.financial_account_id
     WHERE la.id IN (${ids.map(() => "?").join(",")});`,
    ...ids,
  );
  const nameOf = new Map(
    names.map((n) => [
      n.id,
      n.account_label?.trim() || [n.bank_name, LOAN_KIND[n.loan_type] ?? "Loan"].filter(Boolean).join(" "),
    ]),
  );
  const paidBy = new Map(paidRows.map((r) => [r.loan_id, r.total ?? 0]));
  const prepaidBy = new Map(paidRows.map((r) => [r.loan_id, r.prepaid ?? 0]));
  const dueBy = new Map(dueRows.map((r) => [r.loan_id, r.total ?? 0]));
  const loans = ids
    .map((id) => ({ loanId: id, name: nameOf.get(id) ?? "Loan", paid: paidBy.get(id) ?? 0, prepaid: prepaidBy.get(id) ?? 0, due: dueBy.get(id) ?? 0 }))
    .sort((x, y) => Math.max(y.paid, y.due) - Math.max(x.paid, x.due));
  return {
    paid: loans.reduce((a, l) => a + l.paid, 0),
    prepaid: loans.reduce((a, l) => a + l.prepaid, 0),
    due: loans.reduce((a, l) => a + l.due, 0),
    loans,
  };
}

export async function listActiveLoans(userId: string): Promise<LoanAccount[]> {
  const db = getDatabase();
  return db.getAllAsync<LoanAccount>(
    `SELECT la.* FROM loan_accounts la
     JOIN financial_accounts fa ON fa.id = la.financial_account_id
     WHERE fa.user_id = ? AND la.status = 'active'
     ORDER BY la.created_at DESC;`,
    userId,
  );
}

export async function listAllLoans(userId: string): Promise<LoanAccount[]> {
  const db = getDatabase();
  return db.getAllAsync<LoanAccount>(
    `SELECT la.* FROM loan_accounts la
     JOIN financial_accounts fa ON fa.id = la.financial_account_id
     WHERE fa.user_id = ?
     ORDER BY la.created_at DESC;`,
    userId,
  );
}

/**
 * v17.5.2 — one-query list of all loans joined with their bank names.
 * Replaces the N+1 pattern on /goals/loans (listAllLoans + per-loan
 * SELECT bank_name).
 */
export async function listAllLoansWithBankName(
  userId: string,
): Promise<Array<LoanAccount & { bank_name: string }>> {
  const db = getDatabase();
  return db.getAllAsync<LoanAccount & { bank_name: string }>(
    `SELECT la.*, fa.bank_name FROM loan_accounts la
     JOIN financial_accounts fa ON fa.id = la.financial_account_id
     WHERE fa.user_id = ?
     ORDER BY la.created_at DESC;`,
    userId,
  );
}

export async function getSchedule(loanId: string): Promise<LoanScheduleEntry[]> {
  const db = getDatabase();
  return db.getAllAsync<LoanScheduleEntry>(
    "SELECT * FROM loan_schedule_entries WHERE loan_account_id = ? ORDER BY installment_num ASC;",
    loanId,
  );
}

export async function getPrepayments(loanId: string): Promise<LoanPrepaymentRow[]> {
  const db = getDatabase();
  return db.getAllAsync<LoanPrepaymentRow>(
    "SELECT * FROM loan_prepayments WHERE loan_account_id = ? ORDER BY prepayment_date ASC;",
    loanId,
  );
}

export async function getCorrections(loanId: string): Promise<LoanCorrectionRow[]> {
  const db = getDatabase();
  return db.getAllAsync<LoanCorrectionRow>(
    "SELECT * FROM loan_corrections WHERE loan_account_id = ? AND deleted_at IS NULL ORDER BY effective_date ASC;",
    loanId,
  );
}

/**
 * v17.5.9 — batched schedule-entry fetch for N loans in one query.
 * Replaces the per-loan `getSchedule` fan-out on the Yearly Plan screen.
 */
export async function getSchedulesByLoanIds(
  loanIds: readonly string[],
): Promise<Map<string, LoanScheduleEntry[]>> {
  const out = new Map<string, LoanScheduleEntry[]>();
  if (loanIds.length === 0) return out;
  const db = getDatabase();
  const placeholders = loanIds.map(() => "?").join(",");
  const rows = await db.getAllAsync<LoanScheduleEntry>(
    `SELECT * FROM loan_schedule_entries
     WHERE loan_account_id IN (${placeholders})
     ORDER BY loan_account_id ASC, installment_num ASC;`,
    ...loanIds,
  );
  for (const id of loanIds) out.set(id, []);
  for (const row of rows) {
    const bucket = out.get(row.loan_account_id);
    if (bucket) bucket.push(row);
  }
  return out;
}

/**
 * v17.5.9 — batched prepayment fetch for N loans in one query.
 */
export async function getPrepaymentsByLoanIds(
  loanIds: readonly string[],
): Promise<Map<string, LoanPrepaymentRow[]>> {
  const out = new Map<string, LoanPrepaymentRow[]>();
  if (loanIds.length === 0) return out;
  const db = getDatabase();
  const placeholders = loanIds.map(() => "?").join(",");
  const rows = await db.getAllAsync<LoanPrepaymentRow>(
    `SELECT * FROM loan_prepayments
     WHERE loan_account_id IN (${placeholders})
     ORDER BY loan_account_id ASC, prepayment_date ASC;`,
    ...loanIds,
  );
  for (const id of loanIds) out.set(id, []);
  for (const row of rows) {
    const bucket = out.get(row.loan_account_id);
    if (bucket) bucket.push(row);
  }
  return out;
}

/**
 * Live outstanding principal for a loan as of a given date.
 * Uses the engine's computeOutstandingAt. Returns 0 for unknown loan.
 */
export async function getLoanOutstandingAt(
  loanId: string,
  asOfDate: string,
): Promise<number> {
  const loan = await getLoanById(loanId);
  if (!loan) return 0;
  const [schedule, prepayments, corrections] = await Promise.all([
    getSchedule(loanId),
    getPrepayments(loanId),
    getCorrections(loanId),
  ]);
  return computeOutstandingAt(
    toScheduleEngineType(schedule),
    toPrepaymentEngineType(prepayments),
    asOfDate,
    loan.principal_disbursed,
    toCorrectionEngineType(corrections),
  );
}

/**
 * v17.5.2 — native-currency outstandings keyed by loan id. Used by list
 * screens that render native currency (no FX conversion). Batches the
 * schedule+prepayment reads via IN-clause queries.
 */
export async function getLoanOutstandingsByLoanId(
  userId: string,
  asOfDate: string,
): Promise<Map<string, number>> {
  const db = getDatabase();
  const loans = await db.getAllAsync<{
    id: string;
    principal_disbursed: number;
  }>(
    `SELECT la.id, la.principal_disbursed
     FROM loan_accounts la
     JOIN financial_accounts fa ON fa.id = la.financial_account_id
     WHERE fa.user_id = ?;`,
    userId,
  );
  if (loans.length === 0) return new Map();

  const ids = loans.map((l) => l.id);
  const placeholders = ids.map(() => "?").join(",");
  const [schedules, prepayments, corrections] = await Promise.all([
    db.getAllAsync<LoanScheduleEntry>(
      `SELECT * FROM loan_schedule_entries
       WHERE loan_account_id IN (${placeholders})
       ORDER BY loan_account_id ASC, installment_num ASC;`,
      ...ids,
    ),
    db.getAllAsync<LoanPrepaymentRow>(
      `SELECT * FROM loan_prepayments
       WHERE loan_account_id IN (${placeholders})
       ORDER BY loan_account_id ASC, prepayment_date ASC;`,
      ...ids,
    ),
    db.getAllAsync<LoanCorrectionRow>(
      `SELECT * FROM loan_corrections
       WHERE loan_account_id IN (${placeholders})
         AND deleted_at IS NULL
       ORDER BY loan_account_id ASC, effective_date ASC;`,
      ...ids,
    ),
  ]);

  const schedByLoan = new Map<string, LoanScheduleEntry[]>();
  for (const s of schedules) {
    const arr = schedByLoan.get(s.loan_account_id) ?? [];
    arr.push(s);
    schedByLoan.set(s.loan_account_id, arr);
  }
  const prepayByLoan = new Map<string, LoanPrepaymentRow[]>();
  for (const p of prepayments) {
    const arr = prepayByLoan.get(p.loan_account_id) ?? [];
    arr.push(p);
    prepayByLoan.set(p.loan_account_id, arr);
  }
  const correctionsByLoan = new Map<string, LoanCorrectionRow[]>();
  for (const c of corrections) {
    const arr = correctionsByLoan.get(c.loan_account_id) ?? [];
    arr.push(c);
    correctionsByLoan.set(c.loan_account_id, arr);
  }

  const map = new Map<string, number>();
  for (const loan of loans) {
    map.set(
      loan.id,
      computeOutstandingAt(
        toScheduleEngineType(schedByLoan.get(loan.id) ?? []),
        toPrepaymentEngineType(prepayByLoan.get(loan.id) ?? []),
        asOfDate,
        loan.principal_disbursed,
        toCorrectionEngineType(correctionsByLoan.get(loan.id) ?? []),
      ),
    );
  }
  return map;
}

/**
 * v17.5.5 — "Current" EMI per loan = the EMI on the next scheduled
 * installment (the one the user will pay next). Reflects post-prepayment
 * reductions. Falls back to the most recent installment on or before
 * asOfDate (useful for loans where user hasn't kept the schedule
 * up-to-date). Caller can default to `loan.emi_amount` for loans not in
 * the map.
 */
export async function getCurrentEMIsByLoanId(
  userId: string,
  asOfDate: string,
): Promise<Map<string, number>> {
  const db = getDatabase();
  const loans = await db.getAllAsync<{ id: string }>(
    `SELECT la.id FROM loan_accounts la
     JOIN financial_accounts fa ON fa.id = la.financial_account_id
     WHERE fa.user_id = ?;`,
    userId,
  );
  if (loans.length === 0) return new Map();
  const ids = loans.map((l) => l.id);
  const placeholders = ids.map(() => "?").join(",");
  const rows = await db.getAllAsync<{
    loan_account_id: string;
    emi_amount: number;
    due_date: string;
    status: string;
  }>(
    `SELECT loan_account_id, emi_amount, due_date, status
     FROM loan_schedule_entries
     WHERE loan_account_id IN (${placeholders})
     ORDER BY loan_account_id ASC, installment_num ASC;`,
    ...ids,
  );
  const byLoan = new Map<string, typeof rows>();
  for (const r of rows) {
    const arr = byLoan.get(r.loan_account_id) ?? [];
    arr.push(r);
    byLoan.set(r.loan_account_id, arr);
  }
  const map = new Map<string, number>();
  for (const [loanId, list] of byLoan) {
    // Prefer the next scheduled installment on or after asOfDate.
    const upcoming = list.find(
      (r) => r.status === "scheduled" && r.due_date >= asOfDate,
    );
    if (upcoming) {
      map.set(loanId, upcoming.emi_amount);
      continue;
    }
    // Fallback: last installment within asOfDate (captures closed loans too).
    const lastInRange = list
      .filter((r) => r.due_date <= asOfDate)
      .pop();
    if (lastInRange) {
      map.set(loanId, lastInRange.emi_amount);
    }
  }
  return map;
}

/**
 * Get all live loan outstandings as of a date, indexed by financial_account_id.
 * Used by balance-sheet to replace the last_known_balance scalar.
 */
export async function getLoanOutstandingsByFA(
  userId: string,
  asOfDate: string,
): Promise<Map<string, number>> {
  return (await getLoanOutstandingsByFAForDates(userId, [asOfDate])).get(asOfDate) ?? new Map();
}

/**
 * getLoanOutstandingsByFA for several dates from one read of the schedules - the net worth
 * history asks for every month-end, and reading them once per month made it slow.
 */
export async function getLoanOutstandingsByFAForDates(
  userId: string,
  asOfDates: string[],
): Promise<Map<string, Map<string, number>>> {
  const byDate = new Map<string, Map<string, number>>();
  const db = getDatabase();
  const rows = await db.getAllAsync<{
    financial_account_id: string;
    id: string;
    principal_disbursed: number;
    currency: string;
    fx_rate: number | null;
  }>(
    `SELECT la.id, la.financial_account_id, la.principal_disbursed, la.currency, la.fx_rate
     FROM loan_accounts la
     JOIN financial_accounts fa ON fa.id = la.financial_account_id
     WHERE fa.user_id = ?;`,
    userId,
  );
  if (rows.length === 0) return byDate;

  // v17.5.2 — batch schedule+prepayment reads via IN-clause (was N+1).
  const ids = rows.map((r) => r.id);
  const placeholders = ids.map(() => "?").join(",");
  const [schedules, prepayments, corrections] = await Promise.all([
    db.getAllAsync<LoanScheduleEntry>(
      `SELECT * FROM loan_schedule_entries
       WHERE loan_account_id IN (${placeholders})
       ORDER BY loan_account_id ASC, installment_num ASC;`,
      ...ids,
    ),
    db.getAllAsync<LoanPrepaymentRow>(
      `SELECT * FROM loan_prepayments
       WHERE loan_account_id IN (${placeholders})
       ORDER BY loan_account_id ASC, prepayment_date ASC;`,
      ...ids,
    ),
    db.getAllAsync<LoanCorrectionRow>(
      `SELECT * FROM loan_corrections
       WHERE loan_account_id IN (${placeholders})
         AND deleted_at IS NULL
       ORDER BY loan_account_id ASC, effective_date ASC;`,
      ...ids,
    ),
  ]);
  const schedByLoan = new Map<string, LoanScheduleEntry[]>();
  for (const s of schedules) {
    const arr = schedByLoan.get(s.loan_account_id) ?? [];
    arr.push(s);
    schedByLoan.set(s.loan_account_id, arr);
  }
  const prepayByLoan = new Map<string, LoanPrepaymentRow[]>();
  for (const p of prepayments) {
    const arr = prepayByLoan.get(p.loan_account_id) ?? [];
    arr.push(p);
    prepayByLoan.set(p.loan_account_id, arr);
  }
  const correctionsByLoan = new Map<string, LoanCorrectionRow[]>();
  for (const c of corrections) {
    const arr = correctionsByLoan.get(c.loan_account_id) ?? [];
    arr.push(c);
    correctionsByLoan.set(c.loan_account_id, arr);
  }

  for (const asOfDate of asOfDates) {
    const map = new Map<string, number>();
    for (const row of rows) {
      const outstanding = computeOutstandingAt(
        toScheduleEngineType(schedByLoan.get(row.id) ?? []),
        toPrepaymentEngineType(prepayByLoan.get(row.id) ?? []),
        asOfDate,
        row.principal_disbursed,
        toCorrectionEngineType(correctionsByLoan.get(row.id) ?? []),
      );
      // v17.3.0 — convert to INR if currency isn't INR and a fx_rate is set.
      // Balance Sheet is INR-total only; non-INR loans without a rate stay
      // visible on the account detail (native currency) but don't contribute
      // to the Balance Sheet total.
      const outstandingInr =
        row.currency === "INR"
          ? outstanding
          : row.fx_rate && row.fx_rate > 0
            ? outstanding * row.fx_rate
            : 0;
      map.set(row.financial_account_id, outstandingInr);
    }
    byDate.set(asOfDate, map);
  }
  return byDate;
}

export interface LoansSummary {
  activeCount: number;
  totalOutstandingINR: number;
  totalMonthlyEMI: number;
  nonInrCount: number;
  nextDue: { loanId: string; bankName: string; dueDate: string; amount: number; isOverdue: boolean } | null;
}

/**
 * Summary for Home card: next EMI due + total outstanding.
 * Returns null when no active loans.
 */
export async function getLoansSummary(
  userId: string,
): Promise<LoansSummary | null> {
  const loans = await listActiveLoans(userId);
  if (loans.length === 0) return null;

  const today = todayIso();
  const db = getDatabase();
  let totalOutstandingINR = 0;
  let totalMonthlyEMI = 0;
  let nonInrCount = 0;
  let nextDue: { loanId: string; bankName: string; dueDate: string; amount: number; isOverdue: boolean } | null = null;

  for (const loan of loans) {
    const outstanding = await getLoanOutstandingAt(loan.id, today);
    if (loan.currency === "INR") {
      totalOutstandingINR += outstanding;
    } else {
      nonInrCount++;
    }
    // No lower bound on due_date: a missed EMI (due_date < today) is still
    // the one actually owed and must not be skipped in favour of next month's.
    const nextScheduled = await db.getFirstAsync<{
      due_date: string;
      emi_amount: number;
    }>(
      `SELECT due_date, emi_amount FROM loan_schedule_entries
       WHERE loan_account_id = ? AND status = 'scheduled'
       ORDER BY due_date ASC LIMIT 1;`,
      loan.id,
    );
    if (nextScheduled) {
      if (loan.currency === "INR") {
        totalMonthlyEMI += nextScheduled.emi_amount;
      }
      if (!nextDue || nextScheduled.due_date < nextDue.dueDate) {
        const fa = await db.getFirstAsync<{ bank_name: string }>(
          "SELECT bank_name FROM financial_accounts WHERE id = ?;",
          loan.financial_account_id,
        );
        nextDue = {
          loanId: loan.id,
          bankName: fa?.bank_name ?? "Loan",
          dueDate: nextScheduled.due_date,
          amount: nextScheduled.emi_amount,
          isOverdue: nextScheduled.due_date < today,
        };
      }
    }
  }

  return {
    activeCount: loans.length,
    totalOutstandingINR,
    totalMonthlyEMI,
    nonInrCount,
    nextDue,
  };
}

// ─── Update / Delete (v17.0.0 — minimal) ──────────────────

/**
 * Closes a loan AND its linked financial_accounts row — without the second
 * half, the account keeps is_active=1/closed_at=NULL forever and stays
 * visible in every account picker (Smart Rules, transfers, etc.) even though
 * the loan itself is done. See recordPrepaymentInner's foreclosure branch
 * for the other path that reaches loan closure.
 */
export async function closeLoan(id: string, closedDate: string): Promise<void> {
  const db = getDatabase();
  const loan = await db.getFirstAsync<{ financial_account_id: string }>(
    "SELECT financial_account_id FROM loan_accounts WHERE id = ?;",
    id,
  );
  await db.runAsync(
    "UPDATE loan_accounts SET status = 'closed', closed_date = ?, updated_at = datetime('now') WHERE id = ?;",
    closedDate,
    id,
  );
  if (loan) await closeAccount(loan.financial_account_id);
  bumpDataVersion();
}

// ─── Backfill paid EMIs (v17.5.0) ──────────────────────────

/**
 * Mark the first N installments as already-paid. Used when user adds a loan
 * that's already mid-way through its tenure — avoids Artha thinking the full
 * principal is still owed.
 *
 * No-op for N=0. Clamps to the loan's tenure. Updates paid_date/paid_amount
 * from the schedule's due_date/emi_amount (no linked expense — these EMIs
 * happened before Artha tracked them).
 *
 * Idempotent: if the first N already show as paid, the UPDATE is a no-op.
 */
export async function backfillPaidInstallments(
  loanId: string,
  paidCount: number,
): Promise<void> {
  if (paidCount <= 0) return;
  const db = getDatabase();
  await db.runAsync(
    `UPDATE loan_schedule_entries
     SET status = 'paid', paid_date = due_date, paid_amount = emi_amount
     WHERE loan_account_id = ?
       AND installment_num <= ?
       AND status = 'scheduled';`,
    loanId,
    paidCount,
  );
  bumpDataVersion();
}

// ─── Update loan (v17.5.0) ─────────────────────────────────

/**
 * Update a loan's parameters. If amortization-affecting fields change
 * (principal_disbursed, interest_rate_pa, tenure_months, emi_amount,
 * disbursement_date, emi_start_date, emi_day_of_month, interest_method),
 * the full schedule is regenerated — existing paid/prepaid installments
 * are preserved (rebuilt with their paid status).
 */
export async function updateLoan(
  loanId: string,
  input: Partial<CreateLoanInput>,
): Promise<void> {
  const db = getDatabase();
  const existing = await getLoanById(loanId);
  if (!existing) throw new Error(`Loan ${loanId} not found`);

  const scheduleFields: (keyof CreateLoanInput)[] = [
    "principal_disbursed",
    "interest_rate_pa",
    "tenure_months",
    "emi_amount",
    "disbursement_date",
    "emi_start_date",
    "emi_day_of_month",
    "interest_method",
  ];
  const scheduleAffected = scheduleFields.some(
    (f) => input[f] !== undefined && input[f] !== (existing as unknown as Record<string, unknown>)[f],
  );

  // Dynamic UPDATE
  const updates: string[] = [];
  const values: (string | number | null)[] = [];
  const mapping: Array<[keyof CreateLoanInput, string]> = [
    ["bank_name", "bank_name"], // bank_name lives on financial_accounts, handled below
    ["agreement_id", "agreement_id"],
    ["loan_type", "loan_type"],
    ["currency", "currency"],
    ["principal_sanctioned", "principal_sanctioned"],
    ["principal_disbursed", "principal_disbursed"],
    ["disbursement_date", "disbursement_date"],
    ["emi_start_date", "emi_start_date"],
    ["emi_day_of_month", "emi_day_of_month"],
    ["interest_rate_pa", "interest_rate_pa"],
    ["interest_type", "interest_type"],
    ["interest_method", "interest_method"],
    ["tenure_months", "tenure_months"],
    ["emi_amount", "emi_amount"],
    ["repayment_mode", "repayment_mode"],
    ["processing_fee", "processing_fee"],
    ["stamp_duty", "stamp_duty"],
    ["insurance_premium", "insurance_premium"],
    ["prepayment_charge_pct_early", "prepayment_charge_pct_early"],
    ["prepayment_charge_pct_late", "prepayment_charge_pct_late"],
    ["prepayment_charge_threshold_emis", "prepayment_charge_threshold_emis"],
    ["foreclosure_waiver_months", "foreclosure_waiver_months"],
    ["foreclosure_waiver_min_amount", "foreclosure_waiver_min_amount"],
    ["penal_rate_pa", "penal_rate_pa"],
    ["penal_rate_cap_pa", "penal_rate_cap_pa"],
    ["gst_pct", "gst_pct"],
    ["notes", "notes"],
  ];
  for (const [inputKey, dbCol] of mapping) {
    if (inputKey === "bank_name") continue; // handled separately (FA column)
    // v17.6.0 — account_identifier + account_label also live on financial_accounts
    if (inputKey === "account_identifier" || inputKey === "account_label") continue;
    const v = input[inputKey];
    if (v !== undefined) {
      updates.push(`${dbCol} = ?`);
      values.push(v as string | number | null);
    }
  }

  if (updates.length > 0) {
    updates.push("updated_at = datetime('now')");
    values.push(loanId);
    await db.runAsync(
      `UPDATE loan_accounts SET ${updates.join(", ")} WHERE id = ?;`,
      ...values,
    );
  }

  // A correction sets the EMI and rate from its date on. One that only repeated the loan's old figure
  // follows the new one, or the edit would change nothing after it. EMIs are compared in whole rupees:
  // one Arth worked out is saved in paise, and the correction form rounds it.
  for (const f of ["emi_amount", "interest_rate_pa"] as const) {
    const v = input[f];
    if (v === undefined || v === existing[f]) continue;
    await db.runAsync(
      `UPDATE loan_corrections SET ${f} = ?, updated_at = datetime('now')
        WHERE loan_account_id = ? AND deleted_at IS NULL AND ${f === "emi_amount" ? "ROUND(emi_amount) = ROUND(?)" : `${f} = ?`};`,
      v, loanId, existing[f],
    );
  }

  // Mirror bank_name + account_label + account_identifier onto financial_accounts.
  // v17.6.0 — account_identifier now takes precedence over agreement_id for
  // the FA's identifier (SMS matching uses it). Only fall back to agreement_id
  // if account_identifier wasn't supplied this edit.
  if (
    input.bank_name !== undefined ||
    input.account_label !== undefined ||
    input.account_identifier !== undefined ||
    input.agreement_id !== undefined
  ) {
    const faUpdates: string[] = [];
    const faValues: (string | number | null)[] = [];
    if (input.bank_name !== undefined) {
      faUpdates.push("bank_name = ?");
      faValues.push(input.bank_name);
    }
    if (input.account_label !== undefined) {
      faUpdates.push("account_label = ?");
      faValues.push(input.account_label);
    }
    if (input.account_identifier !== undefined) {
      const acctIdDigits = input.account_identifier.replace(/\D/g, "");
      faUpdates.push("account_identifier = ?");
      faValues.push(
        acctIdDigits.length > 0
          ? acctIdDigits
          : input.agreement_id || `loan-${Date.now().toString().slice(-6)}`,
      );
    } else if (input.agreement_id !== undefined) {
      faUpdates.push("account_identifier = ?");
      faValues.push(input.agreement_id || `loan-${Date.now().toString().slice(-6)}`);
    }
    if (faUpdates.length > 0) {
      faUpdates.push("updated_at = datetime('now')");
      faValues.push(existing.financial_account_id);
      await db.runAsync(
        `UPDATE financial_accounts SET ${faUpdates.join(", ")} WHERE id = ?;`,
        ...faValues,
      );
    }
  }

  // Regenerate schedule if amortization-affecting fields changed
  if (scheduleAffected) {
    // The same instalments stay paid, and recorded prepayments and corrections are replayed.
    await rebuildLoanSchedule(loanId);
  }

  bumpDataVersion();
}

// ─── Hard delete loan (v17.5.0) ────────────────────────────

/**
 * Full delete of a loan: wipes loan_accounts row + cascades to schedule +
 * prepayments + expense_loan_links (all via FK CASCADE), and also deletes
 * the underlying financial_accounts row (so the loan disappears from
 * Account Master). Linked expenses stay intact — their loan-link row is
 * cascade-deleted but the expenses themselves are preserved.
 */
export async function deleteLoanFully(loanId: string): Promise<void> {
  const db = getDatabase();
  const loan = await getLoanById(loanId);
  if (!loan) return;

  await db.withTransactionAsync(async () => {
    // Clear any expense_loan_links that would block via FK (ON DELETE CASCADE
    // handles expense_id side, but let's be explicit about the loan side).
    await db.runAsync(
      "DELETE FROM expense_loan_links WHERE loan_account_id = ?;",
      loanId,
    );

    // Clear any investment_buckets linked_loan_account_id pointers (v17.3.0).
    await db.runAsync(
      "UPDATE investment_buckets SET linked_loan_account_id = NULL WHERE linked_loan_account_id = ?;",
      loanId,
    );

    // CASCADE drops schedule + prepayments via the loan_accounts row.
    await db.runAsync("DELETE FROM loan_accounts WHERE id = ?;", loanId);

    // Drop the financial_accounts shell too.
    await db.runAsync("DELETE FROM household_balance_accounts WHERE account_id = ?;", loan.financial_account_id);
    await db.runAsync(
      "DELETE FROM financial_accounts WHERE id = ?;",
      loan.financial_account_id,
    );
  });

  bumpDataVersion();
}

// ─── Prepayment (v17.1.0 entry point, helper exposed for v17.0.0 tests) ───

export async function recordPrepayment(
  loanId: string,
  params: {
    prepayment_date: string;
    amount: number;
    prepayment_charge: number;
    gst_on_charge: number;
    kind: "part_payment" | "foreclosure";
    strategy?: "reduce_tenure" | "reduce_emi";
    linked_expense_id?: string;
    notes?: string;
  },
): Promise<string> {
  const db = getDatabase();
  const loan = await getLoanById(loanId);
  if (!loan) throw new Error("Loan not found");

  const id = generateUUID();
  try {
    await recordPrepaymentInner(db, loan, id, params);
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    throw new Error(`Record prepayment — ${reason}`);
  }

  // v17.3.0 — recompute any debt-payoff buckets tracking this loan
  try {
    const { onLoanPrepayment } = await import("./yearly-plan");
    await onLoanPrepayment(loanId);
  } catch (e) {
    logger.warn("onLoanPrepayment bucket recompute failed (non-fatal)", e);
  }

  bumpDataVersion();
  return id;
}

async function recordPrepaymentInner(
  db: ReturnType<typeof getDatabase>,
  loan: LoanAccount,
  id: string,
  params: {
    prepayment_date: string;
    amount: number;
    prepayment_charge: number;
    gst_on_charge: number;
    kind: "part_payment" | "foreclosure";
    strategy?: "reduce_tenure" | "reduce_emi";
    linked_expense_id?: string;
    notes?: string;
  },
): Promise<void> {
  await db.runAsync(
    `INSERT INTO loan_prepayments (
      id, loan_account_id, prepayment_date, amount, prepayment_charge, gst_on_charge,
      kind, strategy, linked_expense_id, notes, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'));`,
    id,
    loan.id,
    params.prepayment_date,
    params.amount,
    params.prepayment_charge,
    params.gst_on_charge,
    params.kind,
    params.strategy ?? null,
    params.linked_expense_id ?? null,
    params.notes ?? null,
  );

  // Full schedule rebuild — replays every prepayment AND every manual
  // correction in date order so corrections and new prepayments can
  // coexist cleanly.
  await rebuildLoanSchedule(loan.id);

  // Foreclosure auto-closes the loan — and its linked financial_accounts row
  // (see closeLoan's docstring: without this the account stays is_active=1/
  // closed_at=NULL forever and keeps showing up in every account picker).
  if (params.kind === "foreclosure") {
    await db.runAsync(
      "UPDATE loan_accounts SET status = 'foreclosed', closed_date = ?, updated_at = datetime('now') WHERE id = ?;",
      params.prepayment_date,
      loan.id,
    );
    await closeAccount(loan.financial_account_id);
  }
}

// ─── Update / Delete prepayment (v17.5.1) ─────────────────

/**
 * Update an existing prepayment row, then fully rebuild the schedule from
 * scratch by replaying every remaining prepayment in date order.
 *
 * A fresh rebuild is used (instead of incremental patching like
 * `recordPrepayment`) because editing a prepayment can shift other
 * prepayments' remaining-EMI context, changing the strategy-driven
 * tail in ways that in-place updates can't represent cleanly.
 *
 * Only the prepayment row's params change; schedule-entry rows with
 * status 'paid' or 'prepaid' are preserved (re-stamped as paid on the
 * regenerated schedule's first N installments).
 */
export async function updatePrepayment(
  prepaymentId: string,
  params: {
    prepayment_date: string;
    amount: number;
    prepayment_charge: number;
    gst_on_charge: number;
    strategy?: "reduce_tenure" | "reduce_emi";
  },
): Promise<void> {
  const db = getDatabase();
  const existing = await db.getFirstAsync<LoanPrepaymentRow>(
    "SELECT * FROM loan_prepayments WHERE id = ?;",
    prepaymentId,
  );
  if (!existing) throw new Error("Prepayment not found");

  try {
    await db.runAsync(
      `UPDATE loan_prepayments
       SET prepayment_date = ?, amount = ?, prepayment_charge = ?, gst_on_charge = ?, strategy = ?
       WHERE id = ?;`,
      params.prepayment_date,
      params.amount,
      params.prepayment_charge,
      params.gst_on_charge,
      params.strategy ?? existing.strategy,
      prepaymentId,
    );
    await rebuildLoanSchedule(existing.loan_account_id);
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    throw new Error(`Update prepayment — ${reason}`);
  }

  try {
    const { onLoanPrepayment } = await import("./yearly-plan");
    await onLoanPrepayment(existing.loan_account_id);
  } catch (e) {
    logger.warn("onLoanPrepayment bucket recompute failed (non-fatal)", e);
  }

  bumpDataVersion();
}

/**
 * Delete a prepayment row and fully rebuild the schedule from scratch
 * (replaying remaining prepayments in date order).
 *
 * If the deleted prepayment was a foreclosure, the loan is reopened
 * (status 'active', closed_date cleared).
 */
export async function deletePrepayment(prepaymentId: string): Promise<void> {
  const db = getDatabase();
  const existing = await db.getFirstAsync<LoanPrepaymentRow>(
    "SELECT * FROM loan_prepayments WHERE id = ?;",
    prepaymentId,
  );
  if (!existing) return;

  try {
    // v17.5.7 — drop expense_loan_links pointing at this prepayment BEFORE
    // the prepayment itself. The FK has ON DELETE SET NULL (doesn't crash),
    // but that leaves zombie rows where the expense still shows a "linked
    // to prepayment" badge referencing a prepayment that no longer exists.
    // Explicitly delete them so the downstream expense-detail UI shows the
    // "Mark as loan payment" action again.
    await db.runAsync(
      "DELETE FROM expense_loan_links WHERE prepayment_id = ?;",
      prepaymentId,
    );
    await db.runAsync("DELETE FROM loan_prepayments WHERE id = ?;", prepaymentId);
    if (existing.kind === "foreclosure") {
      await db.runAsync(
        "UPDATE loan_accounts SET status = 'active', closed_date = NULL, updated_at = datetime('now') WHERE id = ?;",
        existing.loan_account_id,
      );
      // Mirror the reopen onto the linked account too — recordPrepaymentInner's
      // foreclosure branch closes it, so undoing the foreclosure must reverse that.
      const loanRow = await db.getFirstAsync<{ financial_account_id: string }>(
        "SELECT financial_account_id FROM loan_accounts WHERE id = ?;",
        existing.loan_account_id,
      );
      if (loanRow) await reopenAccount(loanRow.financial_account_id);
    }
    await rebuildLoanSchedule(existing.loan_account_id);
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    throw new Error(`Delete prepayment — ${reason}`);
  }

  try {
    const { onLoanPrepayment } = await import("./yearly-plan");
    await onLoanPrepayment(existing.loan_account_id);
  } catch (e) {
    logger.warn("onLoanPrepayment bucket recompute failed (non-fatal)", e);
  }

  bumpDataVersion();
}

/**
 * A loan's schedule worked out from its terms, with every prepayment and correction replayed in the
 * order they happened (compareLoanEvents). Instalments keep the row they have in `previous` (found
 * by number): its id, status and linked expense. One marked paid is never dropped: if the loan now
 * ends before it, it stays with nothing in it to pay off. Pure.
 */
export function replayLoanSchedule(
  loan: LoanAccount,
  previous: LoanScheduleEntry[],
  prepayments: LoanPrepaymentRow[],
  corrections: LoanCorrectionRow[],
): LoanScheduleEntry[] {
  const before = new Map(previous.map((e) => [e.installment_num, e]));
  const withStatus = (list: ScheduleEntry[]) => list.map((e) => ({ ...e, status: before.get(e.installment_num)?.status ?? ("scheduled" as const) }));
  let schedule = withStatus(generateSchedule(loanToParams(loan)));

  const events = [
    ...prepayments.map((p) => ({ kind: "prepayment" as const, date: p.prepayment_date, created_at: p.created_at, foreclosure: p.kind === "foreclosure", row: p })),
    ...corrections.map((c) => ({ kind: "correction" as const, date: c.effective_date, created_at: c.created_at, row: c })),
  ].sort(compareLoanEvents);

  let runningLoan = loan;
  for (const evt of events) {
    if (evt.kind === "prepayment") {
      schedule = withStatus(applyPrepayment(schedule, loanToParams(runningLoan), toPrepaymentEngineType([evt.row])[0]));
    } else {
      schedule = withStatus(applyCorrection(schedule, runningLoan, evt.row));
      // v1.2.0 — if correction carried a rate override, propagate it so
      // subsequent prepayments and corrections use the new rate.
      if (evt.row.interest_rate_pa != null) {
        runningLoan = { ...runningLoan, interest_rate_pa: evt.row.interest_rate_pa };
      }
    }
  }

  const rows: LoanScheduleEntry[] = schedule.map((e) => {
    const old = before.get(e.installment_num);
    // Only marked paid, with no expense behind it: the paid date and amount were the schedule's own, so they follow it.
    const assumed = old != null && !old.linked_expense_id && old.paid_date === old.due_date && old.paid_amount === old.emi_amount;
    return {
      ...e,
      id: old?.id ?? e.id,
      loan_account_id: loan.id,
      linked_expense_id: old?.linked_expense_id ?? null,
      paid_date: assumed ? e.due_date : (old?.paid_date ?? null),
      paid_amount: assumed ? e.emi_amount : (old?.paid_amount ?? null),
    };
  });
  const inSchedule = new Set(rows.map((e) => e.installment_num));
  const paidBeyond = previous
    .filter((e) => isPaidEntry(e) && !inSchedule.has(e.installment_num))
    .map((e) => ({ ...e, opening_principal: 0, principal_component: 0, interest_component: 0, closing_principal: 0 }));
  return [...rows, ...paidBeyond].sort((a, b) => a.installment_num - b.installment_num);
}

const isPaidEntry = (e: { status: string }) => e.status === "paid" || e.status === "prepaid";

/**
 * Work a loan's schedule out again (replayLoanSchedule) and save it. `repair` writes only when
 * something changed, and leaves the loan alone if an instalment marked paid would end up beyond
 * the loan's end. Returns whether it wrote.
 */
async function rebuildLoanSchedule(loanId: string, repair = false): Promise<boolean> {
  const db = getDatabase();
  const loan = await getLoanById(loanId);
  if (!loan) throw new Error("Loan not found");

  const [previous, prepayments, corrections] = await Promise.all([
    getSchedule(loanId),
    getPrepayments(loanId),
    getCorrections(loanId),
  ]);
  const before = new Map(previous.map((e) => [e.installment_num, e]));
  const rows = replayLoanSchedule(loan, previous, prepayments, corrections);
  const keptIds = new Set(rows.map((e) => e.id));
  const gone = previous.filter((e) => !keptIds.has(e.id));

  if (repair) {
    const same = (a: number, b: number) => Math.abs(a - b) < 0.005;
    const unchanged =
      gone.length === 0 &&
      rows.every((e) => {
        const old = before.get(e.installment_num);
        return (
          !!old &&
          old.due_date === e.due_date &&
          same(old.opening_principal, e.opening_principal) &&
          same(old.emi_amount, e.emi_amount) &&
          same(old.principal_component, e.principal_component) &&
          same(old.interest_component, e.interest_component) &&
          same(old.closing_principal, e.closing_principal)
        );
      });
    if (unchanged) return false;
    if (rows.some((e) => isPaidEntry(e) && e.opening_principal === 0 && (before.get(e.installment_num)?.opening_principal ?? 0) > 0)) {
      logger.warn("Loan schedule repair skipped: an instalment marked paid would be beyond the loan's end");
      return false;
    }
  }

  // Rows are updated in place, never deleted and put back: deleting one would cut the link from
  // the expense that paid it. Batched, to amortize fsync cost.
  const CHUNK = 50;
  await db.withTransactionAsync(async () => {
    for (let i = 0; i < gone.length; i += CHUNK) {
      const ids = gone.slice(i, i + CHUNK).map((e) => e.id);
      await db.runAsync(`DELETE FROM loan_schedule_entries WHERE id IN (${ids.map(() => "?").join(", ")});`, ...ids);
    }
    for (let i = 0; i < rows.length; i += CHUNK) {
      const chunk = rows.slice(i, i + CHUNK);
      await db.runAsync(
        `INSERT INTO loan_schedule_entries (
          id, loan_account_id, installment_num, due_date, opening_principal, emi_amount,
          principal_component, interest_component, closing_principal, status,
          linked_expense_id, paid_date, paid_amount
        ) VALUES ${chunk.map(() => "(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").join(", ")}
        ON CONFLICT(id) DO UPDATE SET
          due_date = excluded.due_date,
          opening_principal = excluded.opening_principal,
          emi_amount = excluded.emi_amount,
          principal_component = excluded.principal_component,
          interest_component = excluded.interest_component,
          closing_principal = excluded.closing_principal,
          paid_date = CASE WHEN linked_expense_id IS NULL THEN COALESCE(excluded.paid_date, paid_date) ELSE paid_date END,
          paid_amount = CASE WHEN linked_expense_id IS NULL THEN COALESCE(excluded.paid_amount, paid_amount) ELSE paid_amount END;`,
        ...chunk.flatMap((e) => [
          e.id,
          loanId,
          e.installment_num,
          e.due_date,
          e.opening_principal,
          e.emi_amount,
          e.principal_component,
          e.interest_component,
          e.closing_principal,
          e.status,
          e.linked_expense_id,
          e.paid_date,
          e.paid_amount,
        ]),
      );
    }
  });
  return true;
}

/**
 * Schedules saved before 5.5 could miss a prepayment or a correction (a second prepayment before
 * the next EMI, one soon after a correction, a loan edited after one). Works each loan that has any
 * out again and saves it only if it differs. Idempotent: runs at start-up and after a restore.
 * Loans whose only event is migration 051's correction keep the bank's own rows they were imported with.
 * Also cuts a last EMI saved at the full amount, when the loan ends before its term, to what's left.
 * Returns how many loans changed.
 */
export async function repairLoanSchedules(): Promise<number> {
  const db = getDatabase();
  const tooMuch = "closing_principal = 0 AND opening_principal > 0 AND principal_component > opening_principal";
  const lastEmis = await db.getAllAsync<{ id: string }>(
    `SELECT DISTINCT loan_account_id AS id FROM loan_schedule_entries WHERE ${tooMuch};`,
  );
  if (lastEmis.length > 0) {
    await db.runAsync(
      `UPDATE loan_schedule_entries
          SET emi_amount = ROUND(opening_principal + interest_component, 2), principal_component = opening_principal,
              paid_amount = CASE WHEN linked_expense_id IS NULL AND paid_amount = emi_amount
                                 THEN ROUND(opening_principal + interest_component, 2) ELSE paid_amount END
        WHERE ${tooMuch};`,
    );
  }
  const loans = await db.getAllAsync<{ id: string }>(
    `SELECT id FROM loan_accounts
      WHERE id IN (SELECT loan_account_id FROM loan_prepayments)
         OR id IN (SELECT loan_account_id FROM loan_corrections WHERE deleted_at IS NULL AND id NOT LIKE 'mig051-%');`,
  );
  const changedIds = new Set(lastEmis.map((l) => l.id));
  for (const { id } of loans) {
    try {
      if (!(await rebuildLoanSchedule(id, true))) continue;
      changedIds.add(id);
      const { onLoanPrepayment } = await import("./yearly-plan");
      await onLoanPrepayment(id);
    } catch (e) {
      logger.warn("Loan schedule repair failed for one loan (non-fatal)", e);
    }
  }
  if (changedIds.size > 0) bumpDataVersion();
  return changedIds.size;
}

/**
 * Apply a manual correction to a schedule: keep every installment whose
 * due_date is on or before the correction's effective_date as-is, then
 * regenerate the tail from (correction.outstanding, correction.emi,
 * correction.tenure_remaining ?? inferred-remaining).
 *
 * Interest math for the regenerated tail uses the loan's current interest
 * rate (user can't override rate via correction — rate changes are a
 * separate loan.updateLoan operation).
 */
function applyCorrection(
  schedule: ScheduleEntry[],
  loan: LoanAccount,
  correction: LoanCorrectionRow,
): ScheduleEntry[] {
  const sorted = [...schedule].sort((a, b) => a.installment_num - b.installment_num);
  const dueDates = new Map(sorted.map((e) => [e.installment_num, e.due_date]));
  const kept = sorted.filter((e) => e.due_date <= correction.effective_date);
  const lastKept = kept[kept.length - 1];
  const startNum = lastKept ? lastKept.installment_num + 1 : 1;

  // v1.2.0 — correction can carry a rate override (floating-rate repricing).
  // Falls back to the loan's current rate when correction.interest_rate_pa is null.
  const effectiveRate = correction.interest_rate_pa ?? loan.interest_rate_pa;
  const monthlyRate = effectiveRate / 12 / 100;
  const emi = correction.emi_amount;
  // If user-supplied remaining tenure is present, honor it; otherwise use
  // a conservative cap bounded by total tenure. Validation upstream already
  // guarantees EMI > monthly interest so the loop terminates naturally.
  const keptInstallments = kept.length;
  const maxIters =
    (correction.tenure_remaining_months ?? 0) > 0
      ? correction.tenure_remaining_months!
      : Math.max(loan.tenure_months - keptInstallments, 1) + 12; // safety cushion

  const tail: ScheduleEntry[] = [];
  let opening = correction.outstanding_principal;
  let num = startNum;
  let iters = 0;

  while (opening > 0.01 && iters < maxIters) {
    iters++;
    // Due-date follows the loan's emi cadence
    // The same dates as before; past the old end, the loan's monthly rhythm.
    const dueDate = dueDates.get(num) ?? addMonthsFromStart(loan.emi_start_date, num - 1, loan.emi_day_of_month);
    const interest = Math.round(opening * monthlyRate * 100) / 100;
    let principalComp = Math.round((emi - interest) * 100) / 100;
    let thisEmi = emi;

    if (principalComp >= opening || iters === maxIters) {
      principalComp = Math.round(opening * 100) / 100;
      thisEmi = Math.round((principalComp + interest) * 100) / 100;
    }

    const closing = Math.max(Math.round((opening - principalComp) * 100) / 100, 0);

    tail.push({
      id: generateUUID(),
      installment_num: num,
      due_date: dueDate,
      opening_principal: Math.round(opening * 100) / 100,
      emi_amount: thisEmi,
      principal_component: principalComp,
      interest_component: interest,
      closing_principal: closing,
      status: "scheduled",
    });

    opening = closing;
    num++;
  }

  return [...kept, ...tail];
}

/** Add N calendar months to a YYYY-MM-DD preserving day-of-month when possible. */
function addMonthsFromStart(ymd: string, n: number, targetDayOfMonth: number): string {
  const [ys, ms] = ymd.split("-");
  const y = parseInt(ys, 10);
  const m = parseInt(ms, 10) - 1;
  const d = new Date(y, m + n, 1);
  const lastDay = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  const day = Math.min(targetDayOfMonth, lastDay);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(day).padStart(2, "0");
  return `${d.getFullYear()}-${mm}-${dd}`;
}

// ─── Corrections CRUD (v17.5.1) ───────────────────────────

/**
 * Validate correction inputs against a loan. Throws if the values would
 * produce a non-terminating schedule or violate chronology.
 */
async function validateCorrection(
  loanId: string,
  params: {
    effective_date: string;
    outstanding_principal: number;
    emi_amount: number;
    tenure_remaining_months?: number;
  },
): Promise<void> {
  const loan = await getLoanById(loanId);
  if (!loan) throw new Error("Loan not found");

  if (params.outstanding_principal <= 0) {
    throw new Error("Outstanding principal must be greater than zero.");
  }
  if (params.emi_amount <= 0) {
    throw new Error("EMI amount must be greater than zero.");
  }
  if (params.effective_date < loan.disbursement_date) {
    throw new Error(
      `Correction date can't be before the loan was disbursed (${loan.disbursement_date}).`,
    );
  }
  // EMI must cover at least the interest-only charge or the loan never pays down.
  const monthlyInterest = (params.outstanding_principal * loan.interest_rate_pa) / 12 / 100;
  if (params.emi_amount <= monthlyInterest) {
    throw new Error(
      `EMI (${Math.round(params.emi_amount)}) must be greater than the monthly interest on the outstanding principal (${Math.round(monthlyInterest)}).`,
    );
  }
  if (params.tenure_remaining_months !== undefined) {
    if (params.tenure_remaining_months <= 0) {
      throw new Error("Remaining EMIs must be greater than zero.");
    }
    if (params.tenure_remaining_months > 600) {
      throw new Error("Remaining EMIs can't exceed 600 (50 years).");
    }
  }
}

export async function createCorrection(
  loanId: string,
  params: {
    effective_date: string;
    outstanding_principal: number;
    emi_amount: number;
    tenure_remaining_months?: number;
    interest_rate_pa?: number;
    reason?: string;
  },
): Promise<string> {
  await validateCorrection(loanId, params);
  const db = getDatabase();
  const id = generateUUID();
  try {
    await db.runAsync(
      `INSERT INTO loan_corrections (
        id, loan_account_id, effective_date, outstanding_principal, emi_amount,
        tenure_remaining_months, interest_rate_pa, reason
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?);`,
      id,
      loanId,
      params.effective_date,
      params.outstanding_principal,
      params.emi_amount,
      params.tenure_remaining_months ?? null,
      params.interest_rate_pa ?? null,
      params.reason ?? null,
    );
    await rebuildLoanSchedule(loanId);
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    throw new Error(`Apply correction — ${reason}`);
  }
  try {
    const { onLoanPrepayment } = await import("./yearly-plan");
    await onLoanPrepayment(loanId);
  } catch (e) {
    logger.warn("onLoanPrepayment bucket recompute failed (non-fatal)", e);
  }
  bumpDataVersion();
  return id;
}

export async function updateCorrection(
  correctionId: string,
  params: {
    effective_date: string;
    outstanding_principal: number;
    emi_amount: number;
    tenure_remaining_months?: number;
    interest_rate_pa?: number;
    reason?: string;
  },
): Promise<void> {
  const db = getDatabase();
  const existing = await db.getFirstAsync<LoanCorrectionRow>(
    "SELECT * FROM loan_corrections WHERE id = ?;",
    correctionId,
  );
  if (!existing) throw new Error("Correction not found");

  await validateCorrection(existing.loan_account_id, params);

  // A new balance or date is a new reading of the bank's figure: it counts as entered now, so it
  // includes any prepayment already made that day (compareLoanEvents).
  const newReading = params.effective_date !== existing.effective_date || params.outstanding_principal !== existing.outstanding_principal;
  try {
    await db.runAsync(
      `UPDATE loan_corrections
       SET ${newReading ? "created_at = datetime('now'), " : ""}effective_date = ?, outstanding_principal = ?, emi_amount = ?,
           tenure_remaining_months = ?, interest_rate_pa = ?, reason = ?, updated_at = datetime('now')
       WHERE id = ?;`,
      params.effective_date,
      params.outstanding_principal,
      params.emi_amount,
      params.tenure_remaining_months ?? null,
      params.interest_rate_pa ?? null,
      params.reason ?? null,
      correctionId,
    );
    await rebuildLoanSchedule(existing.loan_account_id);
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    throw new Error(`Update correction — ${reason}`);
  }
  try {
    const { onLoanPrepayment } = await import("./yearly-plan");
    await onLoanPrepayment(existing.loan_account_id);
  } catch (e) {
    logger.warn("onLoanPrepayment bucket recompute failed (non-fatal)", e);
  }
  bumpDataVersion();
}

export async function deleteCorrection(correctionId: string): Promise<void> {
  const db = getDatabase();
  const existing = await db.getFirstAsync<LoanCorrectionRow>(
    "SELECT * FROM loan_corrections WHERE id = ?;",
    correctionId,
  );
  if (!existing) return;

  try {
    await db.runAsync("DELETE FROM loan_corrections WHERE id = ?;", correctionId);
    await rebuildLoanSchedule(existing.loan_account_id);
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    throw new Error(`Delete correction — ${reason}`);
  }
  try {
    const { onLoanPrepayment } = await import("./yearly-plan");
    await onLoanPrepayment(existing.loan_account_id);
  } catch (e) {
    logger.warn("onLoanPrepayment bucket recompute failed (non-fatal)", e);
  }
  bumpDataVersion();
}

// ─── Manual link/unlink of past expenses to scheduled installments ────

/**
 * Link a past expense to a specific scheduled installment. Goes through
 * the canonical expense-loan-link service so the expense is properly
 * excluded from regular-spend calculations and the existing
 * "Mark as loan payment" UI on the expense screen reflects the link.
 *
 * If the expense exceeds the scheduled EMI by >1%, a part-prepayment row
 * is created for the excess.
 */
export async function linkExpenseToInstallment(
  scheduleId: string,
  expenseId: string,
): Promise<void> {
  const db = getDatabase();
  const installment = await db.getFirstAsync<LoanScheduleEntry>(
    `SELECT * FROM loan_schedule_entries WHERE id = ?;`,
    scheduleId,
  );
  if (!installment) throw new Error("Installment not found");
  const expense = await db.getFirstAsync<{
    amount: number;
    date: string;
    nature: string;
    deleted_at: string | null;
  }>(
    `SELECT amount, date, nature, deleted_at FROM expenses WHERE id = ?;`,
    expenseId,
  );
  if (!expense || expense.deleted_at || expense.nature !== "realized") {
    throw new Error("Expense not found or not eligible");
  }

  // Use the canonical expense-loan-link service. It handles:
  //   - inserting expense_loan_links (source of truth)
  //   - marking the schedule entry paid + linking
  //   - auto-creating a part-prepayment row for any excess over EMI
  const { linkExpenseAsEMI } = await import("./expense-loan-link");
  await linkExpenseAsEMI(expenseId, installment.loan_account_id, scheduleId);
  bumpDataVersion();
}

/**
 * Reverse a previous link — installment becomes scheduled again. Goes
 * through the canonical expense-loan-link service to also remove the
 * expense_loan_links row.
 */
export async function unlinkExpenseFromInstallment(scheduleId: string): Promise<void> {
  const db = getDatabase();
  const installment = await db.getFirstAsync<{ linked_expense_id: string | null }>(
    `SELECT linked_expense_id FROM loan_schedule_entries WHERE id = ?;`,
    scheduleId,
  );
  if (installment?.linked_expense_id) {
    const { unlinkExpenseFromLoan } = await import("./expense-loan-link");
    try {
      await unlinkExpenseFromLoan(installment.linked_expense_id);
      bumpDataVersion();
      return;
    } catch {
      // Fall through to direct unlink if the canonical path fails (e.g.
      // schedule_entry was paid via a different code path that didn't
      // create an expense_loan_links row — defensive).
    }
  }
  await db.runAsync(
    `UPDATE loan_schedule_entries
     SET status = 'scheduled', linked_expense_id = NULL, paid_date = NULL, paid_amount = NULL
     WHERE id = ?;`,
    scheduleId,
  );
  bumpDataVersion();
}

/**
 * Find candidate expenses for linking to an EMI installment. Returns
 * realized expenses NOT already linked to any loan installment, in a date
 * window around the due date. Sorted by closeness to the EMI amount.
 */
export async function getLinkableExpenses(
  userId: string,
  emiAmount: number,
  dueDate: string,
  daysWindow: number = 60,
): Promise<Array<{ id: string; date: string; amount: number; description: string | null; merchant: string | null }>> {
  const db = getDatabase();
  const lo = shiftDateLocal(dueDate, -daysWindow);
  const hi = shiftDateLocal(dueDate, daysWindow);
  return db.getAllAsync<{
    id: string;
    date: string;
    amount: number;
    description: string | null;
    merchant: string | null;
  }>(
    `SELECT e.id, e.date, e.amount, e.description, e.merchant_name as merchant
     FROM expenses e
     WHERE e.user_id = ?
       AND e.nature = 'realized'
       AND e.status = 'approved'
       AND e.deleted_at IS NULL
       AND e.date >= ? AND e.date <= ?
       AND NOT EXISTS (
         SELECT 1 FROM expense_loan_links ll WHERE ll.expense_id = e.id
       )
       AND NOT EXISTS (
         SELECT 1 FROM expense_investment_links il WHERE il.expense_id = e.id
       )
     ORDER BY ABS(e.amount - ?) ASC, e.date DESC
     LIMIT 100;`,
    userId,
    lo,
    hi,
    emiAmount,
  );
}

function shiftDateLocal(ymd: string, days: number): string {
  const [y, m, d] = ymd.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() + days);
  const yy = dt.getFullYear();
  const mm = String(dt.getMonth() + 1).padStart(2, "0");
  const dd = String(dt.getDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

// ─── Internal: DB-row → engine-type converters ────────────

function toScheduleEngineType(rows: LoanScheduleEntry[]): ScheduleEntry[] {
  return rows.map((r) => ({
    id: r.id,
    installment_num: r.installment_num,
    due_date: r.due_date,
    opening_principal: r.opening_principal,
    emi_amount: r.emi_amount,
    principal_component: r.principal_component,
    interest_component: r.interest_component,
    closing_principal: r.closing_principal,
    status: r.status,
  }));
}

function toPrepaymentEngineType(rows: LoanPrepaymentRow[]): Prepayment[] {
  return rows.map((r) => ({
    prepayment_date: r.prepayment_date,
    amount: r.amount,
    prepayment_charge: r.prepayment_charge,
    gst_on_charge: r.gst_on_charge,
    kind: r.kind,
    strategy: r.strategy ?? undefined,
    created_at: r.created_at,
  }));
}

function toCorrectionEngineType(rows: LoanCorrectionRow[]): Correction[] {
  return rows.map((r) => ({
    effective_date: r.effective_date,
    outstanding_principal: r.outstanding_principal,
    created_at: r.created_at,
  }));
}

export function loanToTerms(loan: LoanAccount): LoanTerms {
  return {
    prepayment_charge_pct_early: loan.prepayment_charge_pct_early,
    prepayment_charge_pct_late: loan.prepayment_charge_pct_late,
    prepayment_charge_threshold_emis: loan.prepayment_charge_threshold_emis,
    foreclosure_waiver_months: loan.foreclosure_waiver_months,
    foreclosure_waiver_min_amount: loan.foreclosure_waiver_min_amount,
    gst_pct: loan.gst_pct,
    principal_sanctioned: loan.principal_sanctioned,
    disbursement_date: loan.disbursement_date,
    tenure_months: loan.tenure_months,
  };
}

/** The rate a loan is on at a date: the latest correction that changed it, else the original. Pure. */
export function loanRateAt(
  loan: Pick<LoanAccount, "interest_rate_pa">,
  corrections: Pick<LoanCorrectionRow, "effective_date" | "interest_rate_pa">[],
  date: string,
): number {
  let from = "";
  let rate = loan.interest_rate_pa;
  for (const c of corrections) {
    if (c.interest_rate_pa == null || c.effective_date > date || c.effective_date < from) continue;
    from = c.effective_date;
    rate = c.interest_rate_pa;
  }
  return rate;
}

export function loanToParams(loan: LoanAccount): LoanParams {
  return {
    principal_disbursed: loan.principal_disbursed,
    interest_rate_pa: loan.interest_rate_pa,
    tenure_months: loan.tenure_months,
    emi_amount: loan.emi_amount,
    disbursement_date: loan.disbursement_date,
    emi_start_date: loan.emi_start_date,
    emi_day_of_month: loan.emi_day_of_month,
    interest_method: loan.interest_method,
    round_mode: loan.round_mode ?? "rupee",
  };
}


/**
 * Money paid towards INR loans between two dates (inclusive): EMIs marked paid / prepaid that
 * fell due in the range, plus prepayments made in it. Year over Year's "Loans repaid".
 */
export async function getLoanPaymentsBetween(userId: string, startDate: string, endDate: string): Promise<number> {
  const db = getDatabase();
  const [emis, prepays] = await Promise.all([
    db.getFirstAsync<{ total: number | null }>(
      `SELECT COALESCE(SUM(COALESCE(se.paid_amount, se.emi_amount)), 0) AS total
       FROM loan_schedule_entries se
       JOIN loan_accounts la ON la.id = se.loan_account_id
       JOIN financial_accounts fa ON fa.id = la.financial_account_id
       WHERE fa.user_id = ? AND la.currency = 'INR'
         AND se.status IN ('paid', 'prepaid')
         AND se.due_date >= ? AND se.due_date <= ?;`,
      userId, startDate, endDate,
    ),
    db.getFirstAsync<{ total: number | null }>(
      `SELECT COALESCE(SUM(p.amount), 0) AS total
       FROM loan_prepayments p
       JOIN loan_accounts la ON la.id = p.loan_account_id
       JOIN financial_accounts fa ON fa.id = la.financial_account_id
       WHERE fa.user_id = ? AND la.currency = 'INR'
         AND p.prepayment_date >= ? AND p.prepayment_date <= ?;`,
      userId, startDate, endDate,
    ),
  ]);
  return (emis?.total ?? 0) + (prepays?.total ?? 0);
}
