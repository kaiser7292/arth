import { daysBetween, formatDisplayDate, parseSqliteUtc, toIsoDate } from "@/utils/date";

/** The day on this phone a database timestamp falls on: deleted_at is kept in UTC. */
export function localDayOf(ts: string | null | undefined): string | null {
  const d = parseSqliteUtc(ts);
  return d ? toIsoDate(d) : null;
}

/** "Deleted today", "Deleted yesterday", "Deleted 12 days ago", then the date once it's over a month. */
export function agoLabel(verb: string, ts: string | null | undefined, now: Date = new Date()): string | undefined {
  const day = localDayOf(ts);
  if (!day) return undefined;
  const days = daysBetween(day, toIsoDate(now));
  if (days <= 0) return `${verb} today`;
  if (days === 1) return `${verb} yesterday`;
  return days <= 30 ? `${verb} ${days} days ago` : `${verb} ${formatDisplayDate(day)}`;
}
