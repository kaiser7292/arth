/**
 * Dates and periods as people say them (docs/SPEED_AND_VOICE_PROPOSAL.md §2.2 B4 and §2.3).
 *
 * One day, for a voice entry: today, yesterday, kal, parso, day before yesterday, "last Friday",
 * "on the 5th", "5th November", "November 5", "2 days ago", "do din pehle". A day that hasn't
 * come yet this month ("the 25th" on the 10th) means last month's: you can't have spent then.
 *
 * A period, for a question: "by day 15", "till the 15th", "last week", "this month", "last month",
 * "in October", "this year", "this financial year", "last 3 months", "today", "yesterday".
 * Pure: `now` is passed in, so tests pin it.
 */

const MONTH_NAMES = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const MONTH_RE = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const DAY_RE = "(sun|mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?)(?:day)?";
const SHORT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const pad = (n: number) => String(n).padStart(2, "0");
export const iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const at = (y: number, m: number, d: number) => new Date(y, m, d, 12);
const lastDay = (y: number, m: number) => new Date(y, m + 1, 0).getDate();
const monthIndex = (word: string) => MONTH_NAMES.findIndex((n) => n.startsWith(word.toLowerCase().slice(0, 3)));
const dayIndex = (word: string) => DAYS.findIndex((n) => n.startsWith(word.toLowerCase().slice(0, 3)));
const ordinal = (n: number) => (n % 10 === 1 && n !== 11 ? "st" : n % 10 === 2 && n !== 12 ? "nd" : n % 10 === 3 && n !== 13 ? "rd" : "th");

export interface SpokenDate {
  dateIso: string;
  /** The words that said it, so they can be taken out of the sentence. */
  match: string;
}

function addDays(now: Date, n: number): Date {
  return at(now.getFullYear(), now.getMonth(), now.getDate() + n);
}

/** A day of the month said without a month: this month's, or last month's if it hasn't come yet. */
function dayOfMonth(now: Date, day: number): Date | null {
  if (day < 1 || day > 31) return null;
  let y = now.getFullYear();
  let m = now.getMonth();
  if (day > now.getDate()) {
    m -= 1;
    if (m < 0) {
      m = 11;
      y -= 1;
    }
  }
  return at(y, m, Math.min(day, lastDay(y, m)));
}

/** A day and month: this year's, or last year's if it's still to come. */
function dayAndMonth(now: Date, day: number, month: number): Date | null {
  if (month < 0 || day < 1 || day > 31) return null;
  let y = now.getFullYear();
  // Compared at noon, as the dates are made: today's own date before noon stays this year.
  if (at(y, month, day) > at(now.getFullYear(), now.getMonth(), now.getDate())) y -= 1;
  return at(y, month, Math.min(day, lastDay(y, month)));
}

/** The one day a voice entry was for, or undefined (today). */
export function readSpokenDate(text: string, now: Date = new Date()): SpokenDate | undefined {
  const t = text.toLowerCase();
  const rules: [RegExp, (m: RegExpMatchArray) => Date | null][] = [
    [/\b(day before yesterday|parso|parson)\b/, () => addDays(now, -2)],
    [/\b(yesterday|kal)\b/, () => addDays(now, -1)],
    [/\b(today|aaj)\b/, () => addDays(now, 0)],
    [/\b(\d{1,2}|a|one|two|three|four|five|six|ek|do|teen|char)\s+(days?|din)\s+(ago|back|pehle|before)\b/, (m) => {
      const words: Record<string, number> = { a: 1, one: 1, ek: 1, two: 2, do: 2, three: 3, teen: 3, four: 4, char: 4, five: 5, six: 6 };
      const n = /^\d+$/.test(m[1]) ? parseInt(m[1], 10) : words[m[1]];
      return n > 0 && n < 60 ? addDays(now, -n) : null;
    }],
    [/\blast week\b/, () => addDays(now, -7)],
    [new RegExp(`\\b(?:last|on|this past)\\s+${DAY_RE}\\b`), (m) => {
      const want = dayIndex(m[1]);
      if (want < 0) return null;
      let back = (now.getDay() - want + 7) % 7;
      if (back === 0) back = 7;
      return addDays(now, -back);
    }],
    [new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH_RE}\\b`), (m) => dayAndMonth(now, parseInt(m[1], 10), monthIndex(m[2]))],
    [new RegExp(`\\b${MONTH_RE}\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b`), (m) => dayAndMonth(now, parseInt(m[2], 10), monthIndex(m[1]))],
    // "on the 5th", "the 5th", "on the 5": not "the 2 tickets" or "the 24 seven store".
    [/\b(?:on\s+the\s+(\d{1,2})(?:st|nd|rd|th)?|the\s+(\d{1,2})(?:st|nd|rd|th))\b/, (m) => dayOfMonth(now, parseInt(m[1] ?? m[2], 10))],
    [/\b(?:on\s+)?(\d{1,2})(?:st|nd|rd|th)\b/, (m) => dayOfMonth(now, parseInt(m[1], 10))],
  ];
  for (const [re, make] of rules) {
    const m = t.match(re);
    if (!m) continue;
    const d = make(m);
    if (!d) continue;
    // Never a day still to come.
    if (d > at(now.getFullYear(), now.getMonth(), now.getDate())) continue;
    return { dateIso: iso(d), match: text.substr(m.index ?? 0, m[0].length) };
  }
  return undefined;
}

/** "5th Nov" style, for saying a date back. */
export function shortDay(dateIso: string): string {
  const [, m, d] = dateIso.split("-").map(Number);
  return `${d}${ordinal(d)} ${SHORT_MONTHS[m - 1]}`;
}
