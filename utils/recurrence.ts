/**
 * Pure date math for relative-frequency recurrence (weekly | monthly | quarterly |
 * yearly | last_day_of_month | nth_weekday). Extracted from services/recurring-rules.ts
 * so other engines (the simulator) can reuse the same tested cycle math instead of
 * carrying a second copy.
 */
import { addMonthsClamped, todayIso } from "@/utils/date";
import type { RecurringFrequency } from "@/services/recurring-detector";

/** Returns the Nth occurrence of `weekday` in the given UTC month (0-indexed). ordinal -1 = last. */
export function nthWeekdayOfMonth(year: number, month: number, ordinal: number, weekday: number): string {
  if (ordinal === -1) {
    const last = new Date(Date.UTC(year, month + 1, 0));
    while (last.getUTCDay() !== weekday) last.setUTCDate(last.getUTCDate() - 1);
    return last.toISOString().slice(0, 10);
  }
  const first = new Date(Date.UTC(year, month, 1));
  let diff = weekday - first.getUTCDay();
  if (diff < 0) diff += 7;
  first.setUTCDate(first.getUTCDate() + diff + (ordinal - 1) * 7);
  if (first.getUTCMonth() !== month) {
    // Requested ordinal doesn't exist this month (e.g. 5th Monday) — use last.
    return nthWeekdayOfMonth(year, month, -1, weekday);
  }
  return first.toISOString().slice(0, 10);
}

/** Months in one cycle, for the frequencies that repeat on a day of the month. */
export const MONTHS_PER_CYCLE: Partial<Record<RecurringFrequency, number>> = { monthly: 1, quarterly: 3, yearly: 12 };

const dayOf = (iso: string) => Number(iso.slice(8, 10));

function isMonthEnd(iso: string): boolean {
  const [y, m, d] = iso.split("-").map(Number);
  return d === new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/**
 * The day of the month a reminder belongs on. Usually its start date's day. But the reminder sheet
 * suggests a start one cycle after the expense, so a 31 Jan expense starts on 28 Feb: there the
 * expense's own day (31) is the real one.
 */
export function cycleDay(startDate: string, sourceDate?: string | null): number {
  const day = dayOf(startDate);
  return sourceDate && isMonthEnd(startDate) ? Math.max(day, dayOf(sourceDate)) : day;
}

/**
 * Add one cycle of `frequency` to `iso` (YYYY-MM-DD).
 *
 * Month-based cycles never spill into the next month: 31 Oct → 30 Nov. `preferredDay` (see
 * cycleDay) brings the day back once a month is long enough: 30 Nov → 31 Dec. It only applies from
 * a month's last day, so a date moved by hand to the 15th stays on the 15th. (A date moved by hand
 * near a month's end becomes the reminder's new start: see updateRule.)
 */
export function addCycle(
  iso: string,
  frequency: RecurringFrequency,
  repeatOrdinal?: number | null,
  repeatWeekday?: number | null,
  preferredDay?: number | null,
): string {
  const months = MONTHS_PER_CYCLE[frequency];
  if (months) {
    const next = addMonthsClamped(iso, months);
    if (!preferredDay || preferredDay <= dayOf(iso) || !isMonthEnd(iso)) return next;
    const [ny, nm] = next.split("-").map(Number);
    const day = Math.min(preferredDay, new Date(Date.UTC(ny, nm, 0)).getUTCDate());
    return `${next.slice(0, 8)}${String(day).padStart(2, "0")}`;
  }
  const [y, m, d] = iso.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  if (frequency === "weekly") date.setUTCDate(date.getUTCDate() + 7);
  else if (frequency === "last_day_of_month") {
    // Last day of the month following the current date's month.
    date.setUTCMonth(date.getUTCMonth() + 2, 0);
  } else if (frequency === "nth_weekday" && repeatOrdinal != null && repeatWeekday != null) {
    const nextMonth = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1));
    return nthWeekdayOfMonth(nextMonth.getUTCFullYear(), nextMonth.getUTCMonth(), repeatOrdinal, repeatWeekday);
  }
  return date.toISOString().slice(0, 10);
}

/**
 * Compute the first due date on/after today for a given start date and frequency.
 * If start_date is today or in the future, use it as-is. If start_date is in the
 * past, project forward to the first future cycle.
 */
export function firstNextDue(
  startDate: string,
  frequency: RecurringFrequency,
  repeatOrdinal?: number | null,
  repeatWeekday?: number | null,
  preferredDay: number = cycleDay(startDate),
): string {
  const today = todayIso();
  let due = startDate;
  while (due < today) due = addCycle(due, frequency, repeatOrdinal, repeatWeekday, preferredDay);
  return due;
}

// ── In words ──

export const FREQ_LABEL: Record<RecurringFrequency, string> = {
  weekly: "Weekly",
  monthly: "Monthly",
  quarterly: "Quarterly",
  yearly: "Yearly",
  last_day_of_month: "Last day of month",
  nth_weekday: "Nth weekday",
};

export const ORDINAL_OPTS: { value: number; label: string }[] = [
  { value: 1, label: "1st" },
  { value: 2, label: "2nd" },
  { value: 3, label: "3rd" },
  { value: 4, label: "4th" },
  { value: -1, label: "Last" },
];
export const WEEKDAY_OPTS: { value: number; label: string }[] = [
  { value: 1, label: "Mon" },
  { value: 2, label: "Tue" },
  { value: 3, label: "Wed" },
  { value: 4, label: "Thu" },
  { value: 5, label: "Fri" },
  { value: 6, label: "Sat" },
  { value: 0, label: "Sun" },
];

/** How often a reminder repeats, in words: "Monthly", "Last day of month", "2nd Tue monthly". */
export function ruleFrequencyLabel(frequency: RecurringFrequency, repeatOrdinal?: number | null, repeatWeekday?: number | null): string {
  if (frequency === "nth_weekday" && repeatOrdinal != null && repeatWeekday != null) {
    const ord = ORDINAL_OPTS.find((o) => o.value === repeatOrdinal)?.label ?? `${repeatOrdinal}th`;
    const day = WEEKDAY_OPTS.find((w) => w.value === repeatWeekday)?.label ?? "";
    return `${ord} ${day} monthly`;
  }
  return FREQ_LABEL[frequency];
}
