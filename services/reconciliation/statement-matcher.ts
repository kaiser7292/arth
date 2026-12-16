import { getDatabase } from "@/database";
import type { StmtDirection, MatchConfidence } from "./reconciliation-crud";

// ─── Types ────────────────────────────────────────────────────────────────────

export interface StatementRow {
  date: string;       // ISO: "2026-04-15"
  amount: number;     // Always positive
  direction: StmtDirection;
  narration: string;
}

export interface ArthPoolEntry {
  id: string;
  kind: "expense" | "transfer";
  date: string;
  amount: number;       // match amount (split_original_amount if set, else amount)
  direction: StmtDirection;
  description: string;
  status?: string;      // 'approved' | 'pending_review' | 'rejected'
  is_pending?: boolean;
}

export interface MatchResult {
  stmtRow: StatementRow;
  stmtIndex: number;
  matched: ArthPoolEntry | null;
  confidence: MatchConfidence | null;
  amountDiff: number | null;
  dateDiff: number | null;  // days
}

// ─── Date helpers ─────────────────────────────────────────────────────────────

function daysBetween(a: string, b: string): number {
  return Math.abs(
    (new Date(a).getTime() - new Date(b).getTime()) / 86_400_000,
  );
}

// ─── Pool builder ─────────────────────────────────────────────────────────────

export async function buildArthPool(
  accountId: string,
  startDate: string,
  endDate: string,
  /** Days to look either side of the statement: the suggestion window. */
  windowDays: number = SUGGEST_DAY_TOLERANCE,
): Promise<ArthPoolEntry[]> {
  const db = getDatabase();

  // Widen the date window either side for the pool (the matcher applies the
  // final sure / suggested day windows)
  const poolStart = new Date(new Date(startDate).getTime() - windowDays * 86_400_000)
    .toISOString()
    .slice(0, 10);
  const poolEnd = new Date(new Date(endDate).getTime() + windowDays * 86_400_000)
    .toISOString()
    .slice(0, 10);

  // Expenses (realized + credits + ledger_adjustments, not rejected)
  const expenses = await db.getAllAsync<{
    id: string;
    date: string;
    amount: number;
    split_original_amount: number | null;
    nature: string;
    description: string | null;
    merchant_name: string | null;
    status: string;
  }>(
    `SELECT id, date, amount, split_original_amount, nature, description,
            merchant_name, status
     FROM expenses
     WHERE account_id = ?
       AND date BETWEEN ? AND ?
       AND deleted_at IS NULL
       AND status != 'rejected'
       AND nature IN ('realized', 'credit', 'ledger_adjustment')`,
    [accountId, poolStart, poolEnd],
  );

  const expenseEntries: ArthPoolEntry[] = expenses.map((e) => {
    const matchAmount =
      e.split_original_amount && e.split_original_amount > 0
        ? e.split_original_amount
        : e.amount;
    const direction: StmtDirection =
      e.nature === "credit" ? "credit" : "debit";
    return {
      id: e.id,
      kind: "expense",
      date: e.date,
      amount: matchAmount,
      direction,
      description: e.merchant_name || e.description || "",
      status: e.status,
      is_pending: e.status === "pending_review",
    };
  });

  // Transfers (from_account = debit for this account, to_account = credit)
  const transfers = await db.getAllAsync<{
    id: string;
    date: string;
    amount: number;
    description: string | null;
    from_account_id: string;
    to_account_id: string;
  }>(
    `SELECT id, date, amount, description, from_account_id, to_account_id
     FROM account_transfers
     WHERE (from_account_id = ? OR to_account_id = ?)
       AND date BETWEEN ? AND ?
       AND deleted_at IS NULL`,
    [accountId, accountId, poolStart, poolEnd],
  );

  const transferEntries: ArthPoolEntry[] = transfers.map((t) => ({
    id: t.id,
    kind: "transfer",
    date: t.date,
    amount: t.amount,
    direction: t.from_account_id === accountId ? "debit" : "credit",
    description: t.description || "",
  }));

  return [...expenseEntries, ...transferEntries];
}

// ─── Core matcher ─────────────────────────────────────────────────────────────

const AMOUNT_TOLERANCE = 1.0;   // ₹1
const AUTO_DAY_TOLERANCE = 3;   // days
const SUGGEST_DAY_TOLERANCE = 7;

export interface MatchOptions {
  /**
   * Matching with nobody watching (a statement that arrived by email). Only clear pairs are saved: a
   * line and an entry within the sure window (3 days unless the owner changed it) that are each other's closest. A row with two equally close
   * entries, or only a 4-7 day one, is left for the owner rather than saved as a guess.
   */
  unattended?: boolean;
  /** Most a line and an entry may differ by, in rupees. Default ₹1. */
  amountTolerance?: number;
  /** Days apart for a sure match. Default 3. */
  autoDays?: number;
  /** Days apart for a suggestion. Default 7. */
  suggestDays?: number;
}

interface Cand {
  entry: ArthPoolEntry;
  days: number;
  diff: number;
}

/** Closer date first, then the closer amount. */
const byCloseness = (x: { days: number; diff: number }, y: { days: number; diff: number }) => x.days - y.days || x.diff - y.diff;

const sameCloseness = (x: { days: number; diff: number }, y: { days: number; diff: number }) =>
  x.days === y.days && Math.abs(x.diff - y.diff) < 0.005;

/**
 * The one closest of `ranked` (sorted), or null when two differ yet are as close as each other. Two
 * that look the same (same date and amount: a repeated order, or an entry logged twice) are
 * interchangeable, so the first is taken.
 */
function soleClosest<T extends { days: number; diff: number }>(ranked: T[], same: (a: T, b: T) => boolean): T | null {
  if (ranked.length === 0) return null;
  const [first, second] = ranked;
  if (!second || !sameCloseness(first, second)) return first;
  return same(first, second) ? first : null;
}

export function matchStatementRows(
  stmtRows: StatementRow[],
  pool: ArthPoolEntry[],
  strictStartDate?: string,
  strictEndDate?: string,
  options: MatchOptions = {},
): {
  results: MatchResult[];
  extraInArth: ArthPoolEntry[];
} {
  const usedPoolIds = new Set<string>();
  const chosen = new Map<number, Cand>();
  const tolerance = options.amountTolerance ?? AMOUNT_TOLERANCE;
  const autoDays = options.autoDays ?? AUTO_DAY_TOLERANCE;
  const suggestDays = Math.max(autoDays, options.suggestDays ?? SUGGEST_DAY_TOLERANCE);

  // Each row's possible entries: same direction, within the amount allowed, within the suggestion window.
  const cands: Cand[][] = stmtRows.map((s) =>
    pool
      .filter((a) => a.direction === s.direction && Math.abs(a.amount - s.amount) <= tolerance + 0.001)
      .map((a) => ({ entry: a, days: daysBetween(a.date, s.date), diff: Math.abs(a.amount - s.amount) }))
      .filter((c) => c.days <= suggestDays)
      .sort(byCloseness),
  );
  const sameEntry = (a: Cand, b: Cand) => a.entry.date === b.entry.date && Math.abs(a.entry.amount - b.entry.amount) < 0.005;
  // Who else wants each entry: entry id → rows it could go with.
  const wantedBy = new Map<string, { i: number; days: number; diff: number }[]>();
  cands.forEach((list, i) => {
    for (const c of list) wantedBy.set(c.entry.id, [...(wantedBy.get(c.entry.id) ?? []), { i, days: c.days, diff: c.diff }]);
  });
  const sameRow = (a: { i: number }, b: { i: number }) =>
    stmtRows[a.i].date === stmtRows[b.i].date && Math.abs(stmtRows[a.i].amount - stmtRows[b.i].amount) < 0.005;

  // 1. Pairs that pick each other: the row's closest entry, whose closest open row is this one.
  //    Repeated until nothing changes, since each pair can leave another pair clear. Swiggy at ₹291 on
  //    17 Nov and again on 20 Nov: each line goes with its own day's entry, not "two fit, skip both".
  for (let changed = true; changed; ) {
    changed = false;
    for (let i = 0; i < stmtRows.length; i++) {
      if (chosen.has(i)) continue;
      const open = cands[i].filter((c) => !usedPoolIds.has(c.entry.id) && c.days <= autoDays);
      const best = soleClosest(open, sameEntry);
      if (!best) continue;
      const rivals = (wantedBy.get(best.entry.id) ?? []).filter((r) => !chosen.has(r.i)).sort(byCloseness);
      const back = soleClosest(rivals, sameRow);
      if (back?.i !== i) continue;
      chosen.set(i, best);
      usedPoolIds.add(best.entry.id);
      changed = true;
    }
  }

  // 2. With the owner watching: the rest take their closest free entry, as a suggestion past 3 days.
  if (!options.unattended) {
    for (let i = 0; i < stmtRows.length; i++) {
      if (chosen.has(i)) continue;
      const best = cands[i].find((c) => !usedPoolIds.has(c.entry.id));
      if (!best) continue;
      chosen.set(i, best);
      usedPoolIds.add(best.entry.id);
    }
  }

  const results: MatchResult[] = stmtRows.map((s, i) => {
    const c = chosen.get(i);
    if (!c) return { stmtRow: s, stmtIndex: i, matched: null, confidence: null, amountDiff: null, dateDiff: null };
    return {
      stmtRow: s,
      stmtIndex: i,
      matched: c.entry,
      confidence: c.days <= autoDays ? "auto" : "suggested",
      amountDiff: c.diff,
      dateDiff: c.days,
    };
  });

  // "Extra in Arth" = unmatched pool entries strictly within the statement
  // date range. The pool is fetched with a ±7-day buffer for swipe/posting-date
  // tolerance during matching, but we must not flag pre- or post-period Arth
  // entries as extra — they legitimately belong to adjacent statement periods.
  const extraInArth = pool.filter((a) => {
    if (usedPoolIds.has(a.id)) return false;
    if (strictStartDate && a.date < strictStartDate) return false;
    if (strictEndDate && a.date > strictEndDate) return false;
    return true;
  });

  return { results, extraInArth };
}

// ─── Cashback pair detector ───────────────────────────────────────────────────


// ─── Combinations (many-to-many suggestions) ─────────────────────────────────

export interface ComboSide {
  id: string;
  date: string;
  /** Signed: money in +, money out −. */
  signed: number;
  /** The Arth entry's name, or the line's narration. */
  text?: string | null;
  /** The payee the device AI (or the rules) read from a statement line, if any. */
  payee?: string | null;
}

export interface ComboSuggestion {
  lineIds: string[];
  entryIds: string[];
}

const COMBO_MAX = 3;
const COMBO_CANDIDATES = 20;
const COMBO_DAYS = 7;

function subsetsAdding(target: number, pool: ComboSide[], cap: number): ComboSide[][] {
  const out: ComboSide[][] = [];
  const n = pool.length;
  for (let a = 0; a < n; a++) {
    for (let b = a + 1; b < n; b++) {
      const two = pool[a].signed + pool[b].signed;
      if (Math.abs(two - target) <= AMOUNT_TOLERANCE) out.push([pool[a], pool[b]]);
      if (cap < 3) continue;
      for (let c = b + 1; c < n; c++) {
        if (Math.abs(two + pool[c].signed - target) <= AMOUNT_TOLERANCE) out.push([pool[a], pool[b], pool[c]]);
      }
      if (out.length > 8) return out; // ambiguous: no need to look further
    }
  }
  return out;
}

const mentions = (text: string | null | undefined, payee: string) => {
  const t = (text ?? "").toLowerCase();
  const p = payee.toLowerCase();
  return t.length > 0 && (t.includes(p) || p.includes(t));
};

/**
 * Lines and entries left over after one-to-one matching that add up as a group: one line to 2-3
 * entries, or one entry to 2-3 lines, same direction, within a week, totals within ₹1. Suggested only
 * when exactly one combination fits; where several do, the payee read from the line (device AI)
 * picks the one whose entries all name it, if only one does. Never more than one suggestion per line
 * or entry. `dismissed` holds keys from comboKey the owner said "Not it" to.
 */
export function suggestCombos(lines: ComboSide[], entries: ComboSide[], dismissed: Set<string> = new Set()): ComboSuggestion[] {
  const usedLines = new Set<string>();
  const usedEntries = new Set<string>();
  const out: ComboSuggestion[] = [];

  const near = (one: ComboSide, pool: ComboSide[], used: Set<string>) =>
    pool
      .filter((p) => !used.has(p.id) && Math.sign(p.signed) === Math.sign(one.signed) && daysBetween(p.date, one.date) <= COMBO_DAYS)
      .sort((x, y) => daysBetween(x.date, one.date) - daysBetween(y.date, one.date))
      .slice(0, COMBO_CANDIDATES);

  const pick = (fits: ComboSide[][], payee: string | null | undefined): ComboSide[] | null => {
    if (fits.length === 1) return fits[0];
    if (!payee || fits.length === 0) return null;
    const named = fits.filter((f) => f.every((s) => mentions(s.text, payee)));
    return named.length === 1 ? named[0] : null;
  };

  // One line, several entries.
  for (const line of [...lines].sort((a, b) => a.date.localeCompare(b.date))) {
    if (usedLines.has(line.id)) continue;
    const chosen = pick(subsetsAdding(line.signed, near(line, entries, usedEntries), COMBO_MAX), line.payee);
    if (!chosen) continue;
    const s = { lineIds: [line.id], entryIds: chosen.map((c) => c.id) };
    if (dismissed.has(comboKey(s))) continue;
    usedLines.add(line.id);
    chosen.forEach((c) => usedEntries.add(c.id));
    out.push(s);
  }

  // One entry, several lines.
  for (const entry of [...entries].sort((a, b) => a.date.localeCompare(b.date))) {
    if (usedEntries.has(entry.id)) continue;
    const pool = near(entry, lines, usedLines);
    const fits = subsetsAdding(entry.signed, pool, COMBO_MAX);
    const payees = [...new Set(pool.map((l) => l.payee).filter(Boolean))] as string[];
    let chosen = fits.length === 1 ? fits[0] : null;
    if (!chosen && fits.length > 1 && entry.text) {
      // The lines' payee (device AI) has to name this entry.
      const named = fits.filter((f) => f.every((l) => l.payee && mentions(entry.text, l.payee)));
      if (named.length === 1 && payees.length > 0) chosen = named[0];
    }
    if (!chosen) continue;
    const s = { lineIds: chosen.map((c) => c.id), entryIds: [entry.id] };
    if (dismissed.has(comboKey(s))) continue;
    usedEntries.add(entry.id);
    chosen.forEach((c) => usedLines.add(c.id));
    out.push(s);
  }
  return out;
}

/** A suggestion's identity, for remembering "Not it". */
export function comboKey(s: ComboSuggestion): string {
  return `${[...s.lineIds].sort().join(",")}|${[...s.entryIds].sort().join(",")}`;
}
