import type { SQLiteDatabase } from "expo-sqlite";
import type { RecurringFrequency } from "@/services/recurring-detector";
import { addCycle, cycleDay, MONTHS_PER_CYCLE } from "@/utils/recurrence";

/** How cycles were stepped before Dec 2026: 31 Oct + 1 month spilled over to 1 Dec. Repair only. */
function spillingCycle(iso: string, months: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1 + months, d)).toISOString().slice(0, 10);
}

/**
 * The date a slid reminder should be due on, or null when `due` is not something the old stepping
 * produced. Replays the old steps from the start date beside the right ones, so a date that merely
 * looks slid (wrong month for a quarterly reminder, say) is left alone.
 */
export function unslidDueDate(startDate: string, due: string, frequency: RecurringFrequency): string | null {
  const months = MONTHS_PER_CYCLE[frequency];
  // This runs in a migration: one malformed date must not stop the app from starting.
  const isDate = /^\d{4}-\d{2}-\d{2}$/;
  if (!isDate.test(startDate) || !isDate.test(due)) return null;
  if (!months || Number(startDate.slice(8)) < 29 || Number(due.slice(8)) > 3) return null;
  let slid = startDate;
  let right = startDate;
  for (let i = 0; slid < due && i < 1000; i++) {
    slid = spillingCycle(slid, months);
    right = addCycle(right, frequency, null, null, cycleDay(startDate));
  }
  return slid === due && right !== due ? right : null;
}

/**
 * Moves active reminders that slid to the 1st-3rd back to their month-end date (owner approved,
 * Dec 2026). Only reminders started on the 29th-31st. A cycle already paid is never reopened.
 * Runs in migration 100 and after every restore, because an older backup brings slid dates back.
 * Returns how many were moved.
 */
export async function repairSlidReminderDates(db: SQLiteDatabase): Promise<number> {
  const rules = await db.getAllAsync<{
    id: string;
    start_date: string;
    next_due_date: string;
    frequency: RecurringFrequency;
    last_paid_cycle: string | null;
  }>(
    `SELECT r.id, r.start_date, r.next_due_date, r.frequency,
            (SELECT MAX(f.cycle_due_date) FROM reminder_fulfillments f WHERE f.rule_id = r.id) AS last_paid_cycle
     FROM recurring_expense_rules r
     WHERE r.is_active = 1
       AND r.next_due_date IS NOT NULL
       AND r.frequency IN ('monthly', 'quarterly', 'yearly');`,
  );
  let moved = 0;
  for (const r of rules) {
    const date = unslidDueDate(r.start_date, r.next_due_date, r.frequency);
    if (!date || (r.last_paid_cycle && r.last_paid_cycle >= date)) continue;
    await db.runAsync(
      `UPDATE recurring_expense_rules SET next_due_date = ?, updated_at = datetime('now') WHERE id = ?;`,
      date,
      r.id,
    );
    moved++;
  }
  return moved;
}
