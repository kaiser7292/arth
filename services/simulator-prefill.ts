import { getDatabase } from "@/database";
import { getSalaryMonths, shiftMonth, type SalaryMonth } from "@/services/salary-periods";
import { getFYStartMonth } from "@/services/settings";
import { getCurrentFY } from "@/utils/fiscal-year";

/**
 * Planned money the simulator can fill in beyond reminders and card bills: loan EMIs and the
 * expected salary (Dec 2026 redesign, docs/PROJECTIONS_REDESIGN_PROPOSAL.md).
 *
 * Each item carries a stable `key` that becomes the entry's seed_source_id, prefixed by kind
 * ("emi:", "salary:"), so filling in again never adds the same row twice. They are stored with
 * source 'seeded_forecast': simulation_entries.source has a CHECK constraint, and widening it
 * would mean rebuilding the table. The prefix is what tells the screen which tag to show.
 */
export interface PrefillItem {
  key: string;
  direction: "in" | "out";
  amount: number;
  date: string;
  accountId: string | null;
  description: string;
}

export const EMI_PREFIX = "emi:";
export const SALARY_PREFIX = "salary:";

/** Unpaid EMIs of active loans falling due in [today, horizon]. */
export async function listEmiPrefill(userId: string, today: string, horizon: string): Promise<PrefillItem[]> {
  const rows = await getDatabase().getAllAsync<{ id: string; due_date: string; emi_amount: number; name: string | null }>(
    `SELECT s.id, s.due_date, s.emi_amount,
            COALESCE(fa.account_label, fa.bank_name) AS name
     FROM loan_schedule_entries s
     INNER JOIN loan_accounts l ON l.id = s.loan_account_id
     INNER JOIN financial_accounts fa ON fa.id = l.financial_account_id
     WHERE fa.user_id = ?
       AND l.status = 'active'
       AND s.status IN ('scheduled', 'overdue')
       AND s.linked_expense_id IS NULL
       AND s.due_date >= ? AND s.due_date <= ?
     ORDER BY s.due_date;`,
    userId,
    today,
    horizon,
  );
  return rows
    .filter((r) => r.emi_amount > 0)
    .map((r) => ({
      key: `${EMI_PREFIX}${r.id}`,
      direction: "out" as const,
      amount: r.emi_amount,
      date: r.due_date,
      accountId: null,
      description: r.name ? `EMI · ${r.name}` : "Loan EMI",
    }));
}

/**
 * The salary the Income Calculator expects, for each month whose pay day falls in [today, horizon]
 * and hasn't arrived yet. Lands in the account the last salary came into, when there is one.
 */
export async function listSalaryPrefill(userId: string, today: string, horizon: string): Promise<PrefillItem[]> {
  const startMonth = getFYStartMonth();
  const toDate = (iso: string) => new Date(`${iso}T12:00:00`);
  const firstFY = getCurrentFY(startMonth, toDate(today));
  const lastFY = getCurrentFY(startMonth, toDate(horizon));
  const now = toDate(today);

  const items: PrefillItem[] = [];
  const add = (month: string, dueDate: string, amount: number, description: string) => {
    if (!(amount > 0) || dueDate < today || dueDate > horizon) return;
    items.push({ key: `${SALARY_PREFIX}${month}`, direction: "in", amount: Math.round(amount), date: dueDate, accountId: null, description });
  };
  let lastKnown: SalaryMonth | null = null;
  for (let fy = firstFY; fy <= lastFY; fy++) {
    const months = await getSalaryMonths(userId, String(fy), now);
    if (months.length === 0 && lastKnown) {
      // Next year's Income Calculator isn't set up yet (it usually isn't until April). Without
      // this, salary stopped at the end of the FY while EMIs carried on, and the plan showed a
      // fall that won't happen. Assume the last known month repeats.
      const payDay = Number(lastKnown.dueDate.slice(8));
      for (let i = 1; i <= 12; i++) {
        const month = shiftMonth(lastKnown.month, i);
        const creditMonth = shiftMonth(lastKnown.dueDate.slice(0, 7), i);
        const [y, m] = creditMonth.split("-").map(Number);
        const day = Math.min(payDay, new Date(y, m, 0).getDate());
        const due = `${creditMonth}-${String(day).padStart(2, "0")}`;
        if (due > horizon) break;
        add(month, due, lastKnown.expected, "Salary (same as this year)");
      }
      continue;
    }
    for (const m of months) {
      if (m.expected > 0) lastKnown = m;
      if (m.status !== "upcoming") continue;
      add(m.month, m.dueDate, m.expected, "Salary");
    }
  }
  if (items.length === 0) return items;

  const last = await getDatabase().getFirstAsync<{ account_id: string | null }>(
    `SELECT account_id FROM expenses
     WHERE user_id = ? AND nature = 'credit' AND credit_kind = 'salary'
       AND deleted_at IS NULL AND account_id IS NOT NULL
     ORDER BY date DESC LIMIT 1;`,
    userId,
  );
  for (const i of items) i.accountId = last?.account_id ?? null;
  return items;
}

/** Which tag a planned entry shows: where it came from. */
export type EntryOrigin = "reminder" | "card_bill" | "emi" | "salary" | "you";

export function entryOrigin(e: { source: string; seed_source_id: string | null }): EntryOrigin {
  if (e.source === "seeded_reminder") return "reminder";
  if (e.source === "seeded_forecast") {
    if (e.seed_source_id?.startsWith(EMI_PREFIX)) return "emi";
    if (e.seed_source_id?.startsWith(SALARY_PREFIX)) return "salary";
    return "card_bill";
  }
  return "you";
}
