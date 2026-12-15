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
): Promise<ArthPoolEntry[]> {
  const db = getDatabase();

  // Widen the date window by 7 days each side for the pool (matcher will apply
  // the final ±3 / ±7 day tolerance windows)
  const poolStart = new Date(new Date(startDate).getTime() - 7 * 86_400_000)
    .toISOString()
    .slice(0, 10);
  const poolEnd = new Date(new Date(endDate).getTime() + 7 * 86_400_000)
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
   * Matching with nobody watching (a statement that arrived by email).
   * A row matches only when exactly one Arth entry fits within the 7-day
   * window and it is within 3 days. Otherwise the row is left unmatched for
   * the owner to choose, rather than saving a guess (closest date, or a
   * 4-7 day "suggested" match) as if it were settled.
   */
  unattended?: boolean;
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
  const results: MatchResult[] = [];

  for (let i = 0; i < stmtRows.length; i++) {
    const s = stmtRows[i];

    // Candidates: same direction + within amount tolerance
    const candidates = pool.filter((a) => {
      if (usedPoolIds.has(a.id)) return false;
      if (a.direction !== s.direction) return false;
      return Math.abs(a.amount - s.amount) <= AMOUNT_TOLERANCE;
    });

    if (candidates.length === 0) {
      results.push({ stmtRow: s, stmtIndex: i, matched: null, confidence: null, amountDiff: null, dateDiff: null });
      continue;
    }

    // Rank by date proximity
    const ranked = candidates
      .map((a) => ({ entry: a, days: daysBetween(a.date, s.date) }))
      .sort((x, y) => x.days - y.days);

    if (options.unattended) {
      const fits = ranked.filter((r) => r.days <= SUGGEST_DAY_TOLERANCE);
      if (fits.length !== 1 || fits[0].days > AUTO_DAY_TOLERANCE) {
        results.push({ stmtRow: s, stmtIndex: i, matched: null, confidence: null, amountDiff: null, dateDiff: null });
        continue;
      }
    }

    const best = ranked[0];

    let confidence: MatchConfidence | null = null;
    if (best.days <= AUTO_DAY_TOLERANCE) {
      confidence = "auto";
    } else if (best.days <= SUGGEST_DAY_TOLERANCE) {
      confidence = "suggested";
    }

    if (confidence) {
      usedPoolIds.add(best.entry.id);
      results.push({
        stmtRow: s,
        stmtIndex: i,
        matched: best.entry,
        confidence,
        amountDiff: Math.abs(best.entry.amount - s.amount),
        dateDiff: best.days,
      });
    } else {
      results.push({ stmtRow: s, stmtIndex: i, matched: null, confidence: null, amountDiff: null, dateDiff: null });
    }
  }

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
