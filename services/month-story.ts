/**
 * A month as a story: the "Your month" card at the top of Insights and the full-screen month story
 * (app/insights/month-story.tsx).
 *
 * Code finds every fact here, from the Budget tab's spending rule (getSpendingRows): the pace
 * against the month before on the same day, the place you went most, the quiet days, the biggest
 * day, the category that rose or fell most, and a badge for the month. On phones with on-device
 * AI the headline can be reworded (services/ai/tasks/month-note.ts), checked number by number;
 * without it, the headline below is what shows.
 */

import { DEFAULT_USER_ID } from "@/constants/app";
import { getSpendingRows } from "@/services/analytics/spending-rows";
import { getBudgetVsActual } from "@/services/budget";
import { categoryNames, moneyIn, purchaseNote } from "@/services/reports/year-review";
import { getMonthDateRange } from "@/utils/budget-helpers";
import { toIsoDate } from "@/utils/date";
import { formatShortAmount } from "@/utils/format";
import { getDatabase } from "@/database";
import { rolledUpCategorySql } from "@/services/category-rollup";
import { cachedByVersion } from "@/services/version-cache";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export const monthLong = (ym: string) => MONTHS[Number(ym.slice(5, 7)) - 1] ?? ym;
export const ymOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
export function prevYm(ym: string): string {
  const [y, m] = ym.split("-").map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}

/** A change in one category against the month before, up to the same day. */
export interface CategoryChange {
  categoryId: string;
  name: string;
  now: number;
  before: number;
  /** Percent change, rounded. */
  pct: number;
}

export interface Persona {
  label: string;
  icon: string;
}

export interface MonthStory {
  month: string;
  prevMonth: string;
  /** True while the month is still running. */
  isCurrent: boolean;
  /** Days counted: today's date for the running month, else the month's length. */
  day: number;
  daysInMonth: number;
  spent: number;
  payments: number;
  /** The month before, up to the same day (its last day when it's shorter). */
  prevSameDay: number;
  prevTotal: number;
  /** Spending added up day by day: index 0 is day 1. */
  cumulative: number[];
  prevCumulative: number[];
  /** Days counted with no spending at all. */
  quietDays: number;
  /** The place with the most payments (2 or more). */
  topPlace: { name: string; count: number; amount: number } | null;
  /** The day with the most spending. */
  biggestDay: { date: string; amount: number; count: number } | null;
  /** The biggest single payment. `item` is what was bought, when its description says so (filled in by loadMonthStory). */
  biggestPayment: { id: string; name: string | null; amount: number; date: string; item?: string | null } | null;
  /** Up to five biggest categories this month, with their share of it. */
  categories: { categoryId: string; name: string; amount: number; share: number }[];
  /** Money that came in this month (income, not repayments); null until loadMonthStory adds it. */
  moneyIn?: number | null;
  /** Named payments of a quarter or more of the month that last month didn't have too, biggest first. */
  standouts: { name: string; amount: number; categoryId: string | null }[];
  topCategory: { categoryId: string; name: string; amount: number; share: number } | null;
  rise: CategoryChange | null;
  drop: CategoryChange | null;
  /** The category that moved most the same way as the month did, new ones included; null when unclear. */
  cause: { categoryId: string; name: string; now: number; before: number } | null;
  budgetsOver: number;
  persona: Persona;
}

interface Row {
  id: string;
  date: string;
  amount: number;
  category_id: string | null;
  merchant_name: string | null;
  raw_merchant_name: string | null;
}

/** One payment is worth a headline from this share of the month's spending. */
const STANDOUT_SHARE = 0.25;
const UNCATEGORISED = "Uncategorised";

/** A category change counts only when it moves at least this many rupees (and 20%). */
const MIN_CHANGE = 500;

const dayOf = (date: string) => Number(date.slice(8, 10));
const placeOf = (r: Row) => (r.merchant_name ?? r.raw_merchant_name ?? "").trim();

function cumulate(rows: Row[], days: number): number[] {
  const perDay = new Array<number>(days).fill(0);
  for (const r of rows) {
    const d = dayOf(r.date);
    if (d >= 1 && d <= days) perDay[d - 1] += r.amount;
  }
  let run = 0;
  return perDay.map((v) => (run += v));
}

function byCategory(rows: Row[], upToDay: number): Map<string, number> {
  const out = new Map<string, number>();
  for (const r of rows) {
    if (!r.category_id || dayOf(r.date) > upToDay) continue;
    out.set(r.category_id, (out.get(r.category_id) ?? 0) + r.amount);
  }
  return out;
}

const PERSONA_BY_WORD: [RegExp, Persona][] = [
  [/food|dining|restaurant|eat|grocer|swiggy|zomato|cafe/i, { label: "The foodie month", icon: "restaurant-outline" }],
  [/shop|cloth|fashion|gift|amazon|flipkart/i, { label: "The shopping month", icon: "bag-handle-outline" }],
  [/travel|trip|holiday|flight|hotel/i, { label: "The wanderer's month", icon: "airplane-outline" }],
  [/car|vehicle|fuel|petrol|transport|commute|cab|auto/i, { label: "The on-the-move month", icon: "car-sport-outline" }],
  [/health|medic|wellness|fitness|gym|pharma|doctor/i, { label: "The self-care month", icon: "fitness-outline" }],
  [/bill|utilit|rent|electric|recharge|internet/i, { label: "The bills month", icon: "receipt-outline" }],
  [/entertain|movie|fun|game|ott|subscription/i, { label: "The fun month", icon: "game-controller-outline" }],
  [/educat|school|course|book/i, { label: "The learning month", icon: "school-outline" }],
  [/home|house|furnish|repair/i, { label: "The homebody month", icon: "home-outline" }],
];

/** The month's badge, picked by code from what stands out most. Pure. */
export function pickPersona(s: Omit<MonthStory, "persona">): Persona {
  const pace = s.prevSameDay > 0 ? s.spent / s.prevSameDay : 1;
  if (s.quietDays >= Math.max(5, Math.round(s.day * 0.3)) && pace < 0.85) return { label: "The quiet month", icon: "leaf-outline" };
  // One payment that makes up much of the month explains it better than "you spent more".
  if (s.biggestPayment && s.spent > 0 && s.biggestPayment.amount >= s.spent * 0.4) return { label: "The big-ticket month", icon: "diamond-outline" };
  if (s.prevSameDay > 0 && pace >= 1.3) return { label: "The big-spend month", icon: "flame-outline" };
  if (s.topCategory && s.topCategory.share >= 0.3) {
    const hit = PERSONA_BY_WORD.find(([re]) => re.test(s.topCategory!.name));
    if (hit) return hit[1];
  }
  if (s.prevSameDay > 0 && pace <= 0.85) return { label: "The saver's month", icon: "trending-down-outline" };
  if (s.topPlace && s.topPlace.count >= 8) return { label: "The regular's month", icon: "storefront-outline" };
  return { label: "A steady month", icon: "pulse-outline" };
}

/**
 * The category behind the month's difference: the one that moved most in the same direction, by at
 * least half of it. Unlike rise and drop it counts categories that are new this month, and spending
 * with no category: when that's the biggest mover nothing is named, rather than the runner-up.
 */
function findCause(rows: Row[], prevRows: Row[], diff: number, names: Map<string, string>, isCurrent: boolean): MonthStory["cause"] {
  const moved = new Map<string, { now: number; before: number }>();
  const add = (r: Row, side: "now" | "before") => {
    const id = r.category_id ?? "";
    const c = moved.get(id) ?? { now: 0, before: 0 };
    c[side] += r.amount;
    moved.set(id, c);
  };
  rows.forEach((r) => add(r, "now"));
  prevRows.forEach((r) => add(r, "before"));
  const way = diff < 0 ? -1 : 1;
  const top = [...moved].sort(([, a], [, b]) => way * (b.now - b.before - (a.now - a.before)))[0];
  if (!top) return null;
  const [categoryId, c] = top;
  const name = names.get(categoryId);
  if (!name || way * (c.now - c.before) < Math.max(MIN_CHANGE, Math.abs(diff) / 2)) return null;
  // Nothing yet this month where last month was mostly one payment: likely a bill still to come, not a saving.
  if (isCurrent && c.now <= 0 && prevRows.some((r) => r.category_id === categoryId && r.amount >= c.before / 2)) return null;
  return { categoryId, name, ...c };
}

/** Everything in the story, from the rows. Pure: exported for tests. */
export function buildMonthStory(
  month: string,
  rows: Row[],
  prevRows: Row[],
  names: Map<string, string>,
  budgetsOver: number,
  today: Date = new Date(),
): MonthStory {
  const prevMonth = prevYm(month);
  const daysInMonth = Number(getMonthDateRange(month).endDate.slice(8, 10));
  const prevDays = Number(getMonthDateRange(prevMonth).endDate.slice(8, 10));
  const isCurrent = ymOf(today) === month;
  const day = isCurrent ? today.getDate() : daysInMonth;
  // The running month against the month before up to the same day; a finished month against all of it.
  const sameDay = isCurrent ? Math.min(day, prevDays) : prevDays;

  const counted = rows.filter((r) => dayOf(r.date) <= day);
  const cumulative = cumulate(counted, day);
  const prevCumulative = cumulate(prevRows, prevDays);
  const spent = cumulative[day - 1] ?? 0;

  const daysWithSpend = new Set(counted.filter((r) => r.amount > 0).map((r) => dayOf(r.date)));
  const quietDays = day - daysWithSpend.size;

  // Places, by number of payments; the amount breaks ties.
  const places = new Map<string, { name: string; count: number; amount: number }>();
  for (const r of counted) {
    const name = placeOf(r);
    if (!name) continue;
    const p = places.get(name.toLowerCase()) ?? { name, count: 0, amount: 0 };
    p.count += 1;
    p.amount += r.amount;
    places.set(name.toLowerCase(), p);
  }
  const topPlace = [...places.values()].sort((a, b) => b.count - a.count || b.amount - a.amount)[0] ?? null;

  const days = new Map<string, { date: string; amount: number; count: number }>();
  for (const r of counted) {
    const d = r.date.slice(0, 10);
    const cur = days.get(d) ?? { date: d, amount: 0, count: 0 };
    cur.amount += r.amount;
    cur.count += 1;
    days.set(d, cur);
  }
  const biggestDay = [...days.values()].sort((a, b) => b.amount - a.amount)[0] ?? null;
  const big = [...counted].sort((a, b) => b.amount - a.amount)[0];
  const biggestPayment = big ? { id: big.id, name: placeOf(big) || null, amount: big.amount, date: big.date.slice(0, 10) } : null;
  // Rent or an EMI is big every month, so it's no news: same place (or the same category when a
  // side has no name), within 10% of the amount.
  const comesMonthly = (p: Row) =>
    prevRows.some((r) => {
      const a = placeOf(p).toLowerCase();
      const b = placeOf(r).toLowerCase();
      const same = a && b ? a === b : !!p.category_id && r.category_id === p.category_id;
      return same && Math.abs(r.amount - p.amount) <= p.amount * 0.1;
    });
  const standouts = counted
    .filter((r) => r.amount > 0 && r.amount >= spent * STANDOUT_SHARE && placeOf(r) && !comesMonthly(r))
    .sort((a, b) => b.amount - a.amount)
    .map((r) => ({ name: placeOf(r), amount: r.amount, categoryId: r.category_id }));

  const nowCats = byCategory(counted, day);
  const prevCats = byCategory(prevRows, sameDay);
  const changes: CategoryChange[] = [];
  // Nothing spent yet: every category "falling 100%" isn't news.
  for (const id of counted.length === 0 ? [] : new Set([...nowCats.keys(), ...prevCats.keys()])) {
    const now = nowCats.get(id) ?? 0;
    const before = prevCats.get(id) ?? 0;
    if (before <= 0 || Math.abs(now - before) < MIN_CHANGE) continue;
    const pct = Math.round(((now - before) / before) * 100);
    if (Math.abs(pct) < 20) continue;
    changes.push({ categoryId: id, name: names.get(id) ?? UNCATEGORISED, now, before, pct });
  }
  const rise = changes.filter((c) => c.pct > 0).sort((a, b) => b.now - b.before - (a.now - a.before))[0] ?? null;
  const drop = changes.filter((c) => c.pct < 0).sort((a, b) => a.now - a.before - (b.now - b.before))[0] ?? null;

  const prevSameDay = prevCumulative[sameDay - 1] ?? 0;
  const cause = findCause(counted, prevRows.filter((r) => dayOf(r.date) <= sameDay), spent - prevSameDay, names, isCurrent);

  const sortedCats = [...nowCats.entries()].sort((a, b) => b[1] - a[1]);
  const categories = spent > 0 ? sortedCats.slice(0, 5).map(([id, amount]) => ({ categoryId: id, name: names.get(id) ?? UNCATEGORISED, amount, share: amount / spent })) : [];
  const top = sortedCats[0];
  const topCategory = top && spent > 0 ? { categoryId: top[0], name: names.get(top[0]) ?? UNCATEGORISED, amount: top[1], share: top[1] / spent } : null;

  const base = {
    month,
    prevMonth,
    isCurrent,
    day,
    daysInMonth,
    spent,
    payments: counted.length,
    prevSameDay,
    prevTotal: prevCumulative[prevDays - 1] ?? 0,
    cumulative,
    prevCumulative,
    quietDays,
    topPlace: topPlace && topPlace.count >= 2 ? topPlace : null,
    biggestDay,
    biggestPayment,
    standouts,
    topCategory,
    categories,
    rise,
    drop,
    cause,
    budgetsOver,
  };
  return { ...base, persona: pickPersona(base) };
}

async function loadMonthStoryUncached(month: string, today: Date = new Date()): Promise<MonthStory> {
  const prev = prevYm(month);
  const range = getMonthDateRange(month);
  const prevRange = getMonthDateRange(prev);
  const isCurrent = ymOf(today) === month;
  const end = isCurrent ? toIsoDate(today) : range.endDate;
  const [rows, prevRows, cats, parents, budgets] = await Promise.all([
    getSpendingRows(DEFAULT_USER_ID, range.startDate, end),
    getSpendingRows(DEFAULT_USER_ID, prevRange.startDate, prevRange.endDate),
    categoryNames(DEFAULT_USER_ID).catch(() => new Map<string, { name: string; color: string | null }>()),
    topCategories().catch(() => new Map<string, string>()),
    getBudgetVsActual(DEFAULT_USER_ID, month, month, range.startDate, end).catch(() => null),
  ]);
  const over = budgets ? budgets.rows.filter((r) => r.totalBudget > 0 && r.totalActual > r.totalBudget).length : 0;
  const names = new Map([...cats].map(([id, c]) => [id, c.name]));
  // Sub-categories count toward their parent, as on the Budget tab.
  const rollUp = (list: Row[]) => list.map((r) => (r.category_id && parents.has(r.category_id) ? { ...r, category_id: parents.get(r.category_id)! } : r));
  const story = buildMonthStory(month, rollUp(rows as Row[]), rollUp(prevRows as Row[]), names, over, today);
  // What the biggest payment was for, in the user's own words, and what came in: the story's extras.
  const [desc, came] = await Promise.all([
    story.biggestPayment
      ? getDatabase()
          .getFirstAsync<{ description: string | null }>(`SELECT description FROM expenses WHERE id = ?;`, story.biggestPayment.id)
          .catch(() => null)
      : Promise.resolve(null),
    moneyIn(DEFAULT_USER_ID, range.startDate, end).catch(() => null),
  ]);
  if (story.biggestPayment) story.biggestPayment.item = purchaseNote(desc?.description, story.biggestPayment.name);
  story.moneyIn = came;
  return story;
}

/** Each category's id on the Budget tab: its parent when it has an active one (category-rollup.ts). */
async function topCategories(): Promise<Map<string, string>> {
  const rows = await getDatabase().getAllAsync<{ id: string; top: string }>(
    `SELECT c.id, ${rolledUpCategorySql("c.id")} AS top FROM categories c WHERE c.user_id = ?;`,
    DEFAULT_USER_ID,
  );
  return new Map(rows.filter((r) => r.top && r.top !== r.id).map((r) => [r.id, r.top]));
}

const amt = (n: number) => formatShortAmount(Math.round(n));

/** Too close to the month before to call it more or less. */
const samePace = (s: MonthStory) => Math.abs(s.spent - s.prevSameDay) < Math.max(500, s.prevSameDay * 0.03);

/** The headline when there's no AI one: the pace, said plainly. Pure. */
export function plainHeadline(s: MonthStory): string {
  const prev = monthLong(s.prevMonth);
  if (s.payments === 0) return s.isCurrent ? `A clean slate: nothing spent in ${monthLong(s.month)} yet.` : `Nothing spent in ${monthLong(s.month)}.`;
  if (s.prevSameDay <= 0) return `${amt(s.spent)} across ${s.payments} payment${s.payments === 1 ? "" : "s"}${s.isCurrent ? " so far" : ""}.`;
  const diff = s.spent - s.prevSameDay;
  if (samePace(s)) return s.isCurrent ? `Right on ${prev}'s pace, almost to the rupee.` : `Almost exactly what you spent in ${prev}.`;
  if (s.isCurrent) return diff < 0 ? `You're ${amt(-diff)} under ${prev}'s pace.` : `You're ${amt(diff)} ahead of ${prev}'s pace.`;
  return diff < 0 ? `${amt(-diff)} less than ${prev}.` : `${amt(diff)} more than ${prev}.`;
}

/** Before this day a few payments decide everything, so only the pace is worth a headline. */
const HEADLINES_FROM_DAY = 7;

/**
 * The headlines the Insights card turns through: at most three, each about something different,
 * and only the first when nothing else is worth saying (owner, Dec 2026: few and good, never repetitive).
 *   1. the pace (`ai`, the phone's own wording of it, takes its place when there is one)
 *   2. why: the category behind at least half of that difference
 *   3. one payment that made up a quarter or more of the month, unless it comes every month or
 *      sits in the category just named
 * The most-visited place, no-spend days and biggest day are left to the tiles and the story. Pure.
 */
export function headlineSet(s: MonthStory, ai: string | null = null): string[] {
  const out = [ai ?? plainHeadline(s)];
  if (s.payments === 0 || (s.isCurrent && s.day < HEADLINES_FROM_DAY)) return out;

  const diff = s.spent - s.prevSameDay;
  const why = s.prevSameDay > 0 && !samePace(s) ? s.cause : null;
  if (why) {
    const than = s.isCurrent ? `by this day in ${monthLong(s.prevMonth)}` : `in ${monthLong(s.prevMonth)}`;
    out.push(`${why.name} made the difference: ${amt(Math.abs(why.now - why.before))} ${diff < 0 ? "less" : "more"} than ${than}.`);
  }

  const big = s.payments >= 3 ? s.standouts.find((p) => !why || p.categoryId !== why.categoryId) : undefined;
  if (big) {
    out.push(`One payment is ${Math.round((big.amount / s.spent) * 100)}% of your month${s.isCurrent ? " so far" : ""}: ${amt(big.amount)} to ${big.name}.`);
  }
  return out;
}

/**
 * The facts the AI headline may use, one per line, in the same wording and number format the card
 * shows, so the checker can match every number. Only the pace: the AI line stands in for the pace
 * headline, so it mustn't wander into what the other headlines and the tiles say. Pure.
 */
export function storyFacts(s: MonthStory): string[] {
  const m = monthLong(s.month);
  const prev = monthLong(s.prevMonth);
  const facts: string[] = [`Spent ${amt(s.spent)} in ${m}${s.isCurrent ? ` so far (day ${s.day} of ${s.daysInMonth})` : ""}`];
  if (s.prevSameDay > 0) {
    const diff = s.spent - s.prevSameDay;
    const by = s.isCurrent ? " by the same day" : "";
    facts.push(samePace(s) ? `That is about the same as ${prev}${by}` : `That is ${amt(Math.abs(diff))} ${diff < 0 ? "less" : "more"} than ${prev}${by}`);
  }
  return facts;
}

/** Up to three small tiles for the card, the most interesting first. Pure. */
export interface StoryTile {
  label: string;
  value: string;
  note: string;
  tone: "success" | "warning" | "muted";
}
export function storyTiles(s: MonthStory): StoryTile[] {
  const prev = monthLong(s.prevMonth).slice(0, 3);
  const out: StoryTile[] = [];
  if (s.topPlace) {
    const every = s.topPlace.count >= 3 ? Math.round(s.day / s.topPlace.count) : 0;
    out.push({ label: s.topPlace.name, value: `${s.topPlace.count} visits`, note: every >= 1 && every <= 7 ? (every === 1 ? "every day" : `every ${ordinal(every)} day`) : amt(s.topPlace.amount), tone: "muted" });
  }
  if (s.drop) out.push({ label: s.drop.name, value: `−${Math.abs(s.drop.pct)}%`, note: `vs ${prev}`, tone: "success" });
  if (s.quietDays > 0) out.push({ label: "No-spend days", value: String(s.quietDays), note: `of ${s.day}`, tone: "success" });
  if (s.rise) out.push({ label: s.rise.name, value: `+${s.rise.pct}%`, note: `vs ${prev}`, tone: "warning" });
  if (s.biggestDay) out.push({ label: "Biggest day", value: amt(s.biggestDay.amount), note: dayLabel(s.biggestDay.date), tone: "muted" });
  return out.slice(0, 3);
}

function ordinal(n: number): string {
  return n === 2 ? "2nd" : n === 3 ? "3rd" : `${n}th`;
}

/** "Sat 8 Nov". Pure. */
export function dayLabel(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  return `${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][dt.getDay()]} ${d} ${MONTHS[m - 1].slice(0, 3)}`;
}

/** loadMonthStory, remembered until anything is saved or the day changes (services/version-cache.ts). */
export const loadMonthStory = cachedByVersion("loadMonthStory", loadMonthStoryUncached);

/** Spending on each day of the month, from day 1; days still to come are null. Pure. */
export function perDayOf(s: MonthStory): (number | null)[] {
  return Array.from({ length: s.daysInMonth }, (_, i) => (i < s.cumulative.length ? s.cumulative[i] - (i > 0 ? s.cumulative[i - 1] : 0) : null));
}

/** Of what came in, the share kept; null when nothing came in. Pure. */
export function keptPct(s: MonthStory): number | null {
  return s.moneyIn && s.moneyIn > 0 ? Math.round(((s.moneyIn - s.spent) / s.moneyIn) * 100) : null;
}

/**
 * The lines on the month's share card, most telling first. With `hide`, no rupee amounts: counts,
 * percentages and names only. Pure.
 */
export function monthShareLines(s: MonthStory, hide: boolean, money: (n: number) => string): { label: string; value: string }[] {
  const out: { label: string; value: string }[] = [];
  const prev = monthLong(s.prevMonth).slice(0, 3);
  out.push(hide ? { label: "Payments", value: s.payments.toLocaleString("en-IN") } : { label: s.isCurrent ? "Spent so far" : "Spent", value: money(s.spent) });
  if (s.prevSameDay > 0) {
    const pct = Math.round(((s.spent - s.prevSameDay) / s.prevSameDay) * 100);
    out.push({ label: `Against ${prev}`, value: pct === 0 ? "Level" : `${pct > 0 ? "+" : "−"}${Math.abs(pct)}%` });
  }
  const kept = keptPct(s);
  if (kept != null) out.push({ label: "Kept of what came in", value: `${kept}%` });
  if (s.topCategory) out.push({ label: "Most went on", value: `${s.topCategory.name} · ${Math.round(s.topCategory.share * 100)}%` });
  if (s.topPlace) out.push({ label: "Kept going back to", value: `${s.topPlace.name} · ${s.topPlace.count}×` });
  if (s.quietDays > 0) out.push({ label: "No-spend days", value: `${s.quietDays} of ${s.day}` });
  return out.slice(0, 6);
}
