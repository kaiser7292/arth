/**
 * Compare's heat map (components/insights/CompareHeatMap.tsx): both periods side by side, one step
 * finer than the periods themselves (owner, Dec 2026):
 *
 *   a week    → its 7 days
 *   a month   → 4 blocks of days: 1–7, 8–14, 15–21, 22–end
 *   a quarter → its 3 months
 *   a year    → its 4 quarters, named by the financial year in Settings (April start: Oct–Dec is Q3)
 *
 * Each period is cut the same way from its own start, and slot k of one sits over slot k of the
 * other. Custom ranges pick the step by length. Everything here is pure: dates in, slots out.
 */

export type HeatGrain = "day" | "week" | "month" | "quarter" | "year";

export interface HeatPart {
  /** First and last day of this slot inside its own period (ISO, inclusive). */
  start: string;
  end: string;
  /** What the cell says above its amount: "Jul", "Q2"; empty where the column header says it. */
  name: string;
}

export interface HeatSlot {
  /** Above the column: "Mon", "1–7", "Q1"; empty when the cells name themselves (months). */
  header: string;
  prev: HeatPart | null;
  cur: HeatPart | null;
}

export interface HeatPlan {
  grain: HeatGrain;
  /** "Day by day", "Week by week", … */
  title: string;
  /** The periods' own names: "Nov" / "Dec", "Q2" / "Q3", "FY25-26" / "FY26-27",  "Dec W2", "7–13 Dec". */
  prevName: string;
  curName: string;
  slots: HeatSlot[];
}

const SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const parse = (s: string) => {
  const [y, m, d] = s.slice(0, 10).split("-").map(Number);
  return new Date(y, m - 1, d);
};
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const addDays = (s: string, n: number) => {
  const d = parse(s);
  return iso(new Date(d.getFullYear(), d.getMonth(), d.getDate() + n));
};
/** Days from start to end, both counted. */
export const daysBetween = (start: string, end: string) => Math.round((parse(end).getTime() - parse(start).getTime()) / 86_400_000) + 1;
const monthStart = (s: string, add: number) => {
  const d = parse(s);
  return iso(new Date(d.getFullYear(), d.getMonth() + add, 1));
};
const monthEnd = (s: string, add: number) => {
  const d = parse(s);
  return iso(new Date(d.getFullYear(), d.getMonth() + add + 1, 0));
};
const monthsTouched = (start: string, end: string) => {
  const a = parse(start);
  const b = parse(end);
  return (b.getFullYear() - a.getFullYear()) * 12 + b.getMonth() - a.getMonth() + 1;
};
const minIso = (a: string, b: string) => (a < b ? a : b);
const maxIso = (a: string, b: string) => (a > b ? a : b);

/** "Q3" for a month (1–12), counting from the financial year's first month. */
export function fiscalQuarter(month: number, fyStartMonth: number): string {
  return `Q${Math.floor((((month - fyStartMonth) % 12) + 12) % 12 / 3) + 1}`;
}

/** The step for two periods: the finest that still leaves at most 8 columns. */
export function heatGrain(r1Start: string, r1End: string, r2Start: string, r2End: string): HeatGrain {
  const days = Math.max(daysBetween(r1Start, r1End), daysBetween(r2Start, r2End));
  const months = Math.max(monthsTouched(r1Start, r1End), monthsTouched(r2Start, r2End));
  if (days <= 8) return "day";
  // Up to five blocks of days; past that a phone row gets too thin, so months take over.
  if (days <= 38) return "week";
  if (months <= 6) return "month";
  if (Math.ceil(months / 3) <= 8) return "quarter";
  return "year";
}

/** A day as "13 Dec". */
export const shortDate = (iso: string) => `${parse(iso).getDate()} ${SHORT[parse(iso).getMonth()]}`;

/** A period's own name, said the way the rest of Arth says it. */
export function periodName(start: string, end: string, fyStartMonth: number): string {
  const a = parse(start);
  const b = parse(end);
  const sameMonth = a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth();
  const fyShort = (y: number) => (fyStartMonth === 1 ? String(y) : `FY${String(y).slice(2)}-${String(y + 1).slice(2)}`);
  // A month (or the start of one): "Nov".
  if (a.getDate() === 1 && sameMonth) return SHORT[a.getMonth()];
  const months = monthsTouched(start, end);
  // A financial year, from its first day: "FY25-26".
  if (a.getDate() === 1 && a.getMonth() + 1 === fyStartMonth && months > 3 && months <= 12) return fyShort(a.getFullYear());
  // Whole financial years together: "FY23-25".
  if (a.getDate() === 1 && a.getMonth() + 1 === fyStartMonth && months > 12 && months % 12 === 0) {
    const y = a.getFullYear();
    return fyStartMonth === 1 ? `${y}–${y + months / 12 - 1}` : `FY${String(y).slice(2)}-${String(y + months / 12).slice(2)}`;
  }
  // A quarter of it: "Q3".
  if (a.getDate() === 1 && (a.getMonth() + 1 - fyStartMonth + 12) % 3 === 0 && months <= 3) return fiscalQuarter(a.getMonth() + 1, fyStartMonth);
  // A week, by the week of the month it starts in: "Dec W2" (days 8–14 start W2), "Nov W5".
  if (daysBetween(start, end) === 7) return `${SHORT[a.getMonth()]} W${Math.ceil(a.getDate() / 7)}`;
  // Anything else by its dates: "7–13 Dec", "29 Nov–5 Dec".
  if (sameMonth) return `${a.getDate()}–${b.getDate()} ${SHORT[b.getMonth()]}`;
  // Across a new year, the years too: "15 Nov 25–14 Jan 26".
  if (a.getFullYear() !== b.getFullYear()) {
    const yy = (d: Date) => String(d.getFullYear()).slice(2);
    return `${a.getDate()} ${SHORT[a.getMonth()]} ${yy(a)}–${b.getDate()} ${SHORT[b.getMonth()]} ${yy(b)}`;
  }
  return `${a.getDate()} ${SHORT[a.getMonth()]}–${b.getDate()} ${SHORT[b.getMonth()]}`;
}

const TITLES: Record<HeatGrain, string> = {
  day: "Day by day",
  week: "Week by week",
  month: "Month by month",
  quarter: "Quarter by quarter",
  year: "Year by year",
};

/** Cut one period into slots of the given step. Each slot keeps to the period's own days. */
function cut(start: string, end: string, grain: HeatGrain, blocks: number[][], fyStartMonth: number): HeatPart[] {
  if (grain === "day") {
    return Array.from({ length: daysBetween(start, end) }, (_, i) => ({ start: addDays(start, i), end: addDays(start, i), name: "" }));
  }
  if (grain === "week") {
    const len = daysBetween(start, end);
    return blocks.filter(([s]) => s < len).map(([s, e]) => ({ start: addDays(start, s), end: addDays(start, Math.min(e, len - 1)), name: "" }));
  }
  const step = grain === "month" ? 1 : grain === "quarter" ? 3 : 12;
  const n = Math.ceil(monthsTouched(start, end) / step);
  return Array.from({ length: n }, (_, k) => {
    const s = maxIso(start, monthStart(start, k * step));
    const e = minIso(end, monthEnd(start, k * step + step - 1));
    const m = parse(s).getMonth() + 1;
    const name = grain === "month" ? SHORT[m - 1] : grain === "quarter" ? fiscalQuarter(m, fyStartMonth) : s.slice(0, 4);
    return { start: s, end: e, name };
  });
}

/** Both periods, cut and paired slot by slot. */
export function heatPlan(r1Start: string, r1End: string, r2Start: string, r2End: string, fyStartMonth: number): HeatPlan {
  const grain = heatGrain(r1Start, r1End, r2Start, r2End);
  // Weeks are blocks of 7 days from each period's start; a short tail (3 days or fewer) joins the block before it.
  const longest = Math.max(daysBetween(r1Start, r1End), daysBetween(r2Start, r2End));
  const blocks: number[][] = [];
  for (let s = 0; s < longest; s += 7) blocks.push([s, s + 6]);
  if (blocks.length > 1 && longest - blocks[blocks.length - 1][0] <= 3) {
    blocks.pop();
    blocks[blocks.length - 1][1] = longest - 1;
  }
  // No blocks when both periods end before they start: no columns, rather than an error.
  if (blocks.length > 0) blocks[blocks.length - 1][1] = longest - 1;
  const prev = cut(r1Start, r1End, grain, blocks, fyStartMonth);
  const cur = cut(r2Start, r2End, grain, blocks, fyStartMonth);
  const sameLength = daysBetween(r1Start, r1End) === daysBetween(r2Start, r2End);
  // Day numbers over week columns ("8–14") only mean something when both periods start on the 1st.
  const fromFirst = parse(r1Start).getDate() === 1 && parse(r2Start).getDate() === 1;
  const n = Math.max(prev.length, cur.length);
  const slots: HeatSlot[] = Array.from({ length: n }, (_, k) => {
    const p = prev[k] ?? null;
    const c = cur[k] ?? null;
    const any = (c ?? p)!;
    let header = "";
    if (grain === "day") header = WEEKDAYS[parse(any.start).getDay()];
    else if (grain === "week") {
      const [s, e] = blocks[k];
      header = !fromFirst ? `W${k + 1}` : k === blocks.length - 1 && !sameLength ? `${s + 1}–end` : `${s + 1}–${e + 1}`;
    } else if (grain === "quarter" && p && c && p.name === c.name) header = c.name;
    return { header, prev: p, cur: c };
  });
  // Quarters with the same name in both rows (a year against a year) say it once, above the column.
  if (grain === "quarter" && slots.every((s) => s.header)) for (const s of slots) [s.prev, s.cur] = [s.prev && { ...s.prev, name: "" }, s.cur && { ...s.cur, name: "" }];
  return {
    grain,
    title: TITLES[grain],
    prevName: periodName(r1Start, r1End, fyStartMonth),
    curName: periodName(r2Start, r2End, fyStartMonth),
    slots,
  };
}

/** Where a slot stands on `today`: all in the past, partly (still running), or still to come. */
export function slotState(part: HeatPart, today: string): "done" | "so_far" | "to_come" {
  if (part.start > today) return "to_come";
  if (part.end > today) return "so_far";
  return "done";
}

/** Rows added up into the slots of one period. */
export function sumInto<T extends { date: string; amount: number }>(parts: (HeatPart | null)[], rows: T[]): { total: number; rows: T[] }[] {
  return parts.map((p) => {
    if (!p) return { total: 0, rows: [] };
    const inside = rows.filter((r) => r.date.slice(0, 10) >= p.start && r.date.slice(0, 10) <= p.end);
    return { total: inside.reduce((s, r) => s + r.amount, 0), rows: inside };
  });
}
