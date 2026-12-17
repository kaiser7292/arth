import { getDatabase } from "@/database";
import { matchLinesToEntries, refreshMatchedCount } from "./match-groups";

// ─── Types ────────────────────────────────────────────────────────────────────

export type ReconStatus = "in_progress" | "completed" | "abandoned";
export type ReconItemStatus = "matched" | "unmatched" | "excluded" | "added";
export type MatchConfidence = "auto" | "suggested" | "manual";
export type StmtDirection = "debit" | "credit";
/**
 * Why a line is set aside. "kept" is the one exception: the owner brought the line back from
 * Excluded, so it stays unmatched and Match again never sets it aside again by the owner's rules.
 */
export type ExcludeReason = "cashback" | "bank_charge" | "reward_fee" | "refund" | "interest" | "pre_arth" | "other" | "kept";
export type ImportFormat = "pdf" | "xls" | "xlsx";

export type ReconOrigin = "manual" | "share" | "email";

export interface ReconciliationSession {
  id: string;
  account_id: string;
  stmt_start_date: string;
  stmt_end_date: string;
  stmt_closing_bal: number | null;
  arth_closing_bal: number | null;
  total_stmt_count: number | null;
  matched_count: number | null;
  status: ReconStatus;
  import_format: ImportFormat | null;
  import_filename: string | null;
  pre_arth_cutoff: string | null;
  /** How the statement reached Arth (migration 103). */
  origin: ReconOrigin;
  /** The bank email it came from, for origin 'email' (migration 104). */
  email_message_id?: string | null;
  created_at: string;
  completed_at: string | null;
  deleted_at: string | null;
}

export interface ReconciliationItem {
  id: string;
  session_id: string;
  stmt_date: string;
  stmt_amount: number;
  stmt_direction: StmtDirection;
  stmt_narration: string | null;
  matched_expense_id: string | null;
  matched_transfer_id: string | null;
  match_confidence: MatchConfidence | null;
  status: ReconItemStatus;
  exclude_reason: ExcludeReason | null;
  sort_order: number | null;
  /** Lines matched together with several entries share it (migration 105). */
  match_group_id?: string | null;
  created_at: string;
  deleted_at: string | null;
}

// ─── Sessions ─────────────────────────────────────────────────────────────────

function genId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

export async function createSession(input: {
  account_id: string;
  stmt_start_date: string;
  stmt_end_date: string;
  stmt_closing_bal?: number;
  import_format?: ImportFormat;
  import_filename?: string;
  origin?: ReconOrigin;
}): Promise<string> {
  const db = getDatabase();
  const id = genId("rs");
  const now = new Date().toISOString();
  await db.runAsync(
    `INSERT INTO reconciliation_sessions
     (id, account_id, stmt_start_date, stmt_end_date, stmt_closing_bal,
      import_format, import_filename, origin, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'in_progress', ?)`,
    [id, input.account_id, input.stmt_start_date, input.stmt_end_date,
     input.stmt_closing_bal ?? null, input.import_format ?? null,
     input.import_filename ?? null, input.origin ?? "manual", now],
  );
  return id;
}

export async function getSessions(accountId?: string): Promise<ReconciliationSession[]> {
  const db = getDatabase();
  if (accountId) {
    return db.getAllAsync<ReconciliationSession>(
      `SELECT * FROM reconciliation_sessions
       WHERE deleted_at IS NULL AND account_id = ?
       ORDER BY created_at DESC`,
      [accountId],
    );
  }
  return db.getAllAsync<ReconciliationSession>(
    `SELECT * FROM reconciliation_sessions
     WHERE deleted_at IS NULL
     ORDER BY created_at DESC`,
  );
}

export async function getSession(id: string): Promise<ReconciliationSession | null> {
  const db = getDatabase();
  return db.getFirstAsync<ReconciliationSession>(
    `SELECT * FROM reconciliation_sessions WHERE id = ? AND deleted_at IS NULL`,
    [id],
  );
}

export async function updateSession(id: string, patch: Partial<{
  stmt_closing_bal: number;
  arth_closing_bal: number;
  total_stmt_count: number;
  matched_count: number;
  status: ReconStatus;
  completed_at: string;
  pre_arth_cutoff: string | null;
}>): Promise<void> {
  const db = getDatabase();
  const sets: string[] = [];
  const vals: (string | number | null)[] = [];

  const map: [string, string | number | null | undefined][] = [
    ["stmt_closing_bal", patch.stmt_closing_bal],
    ["arth_closing_bal", patch.arth_closing_bal],
    ["total_stmt_count", patch.total_stmt_count],
    ["matched_count", patch.matched_count],
    ["status", patch.status],
    ["completed_at", patch.completed_at],
    ["pre_arth_cutoff", "pre_arth_cutoff" in patch ? patch.pre_arth_cutoff : undefined],
  ];

  for (const [col, val] of map) {
    if (val !== undefined) {
      sets.push(`${col} = ?`);
      vals.push(val as string | number | null);
    }
  }
  if (sets.length === 0) return;
  vals.push(id);
  await db.runAsync(
    `UPDATE reconciliation_sessions SET ${sets.join(", ")} WHERE id = ?`,
    vals,
  );
}

export async function deleteSession(id: string): Promise<void> {
  const db = getDatabase();
  const now = new Date().toISOString();
  await db.runAsync(
    `UPDATE reconciliation_sessions SET deleted_at = ? WHERE id = ?`,
    [now, id],
  );
}

// ─── Items ────────────────────────────────────────────────────────────────────

export async function bulkInsertItems(
  sessionId: string,
  items: {
    stmt_date: string;
    stmt_amount: number;
    stmt_direction: StmtDirection;
    stmt_narration?: string;
    matched_expense_id?: string;
    matched_transfer_id?: string;
    match_confidence?: MatchConfidence;
    status: ReconItemStatus;
    exclude_reason?: ExcludeReason;
    sort_order?: number;
  }[],
): Promise<void> {
  const db = getDatabase();
  const now = new Date().toISOString();
  await db.withTransactionAsync(async () => {
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const id = genId("ri");
      await db.runAsync(
        `INSERT INTO reconciliation_items
         (id, session_id, stmt_date, stmt_amount, stmt_direction, stmt_narration,
          matched_expense_id, matched_transfer_id, match_confidence, status,
          exclude_reason, sort_order, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id, sessionId, item.stmt_date, item.stmt_amount, item.stmt_direction,
          item.stmt_narration ?? null, item.matched_expense_id ?? null,
          item.matched_transfer_id ?? null, item.match_confidence ?? null,
          item.status, item.exclude_reason ?? null, item.sort_order ?? i, now,
        ],
      );
    }
  });
}

export async function getItems(sessionId: string): Promise<ReconciliationItem[]> {
  const db = getDatabase();
  return db.getAllAsync<ReconciliationItem>(
    `SELECT * FROM reconciliation_items
     WHERE session_id = ? AND deleted_at IS NULL
     ORDER BY sort_order ASC, stmt_date ASC`,
    [sessionId],
  );
}

export interface ReconciliationItemEnriched extends ReconciliationItem {
  arth_description: string | null;
  arth_account: string | null;
  arth_category: string | null;
  arth_date: string | null;
  arth_amount: number | null;
}

export async function getItemsEnriched(sessionId: string): Promise<ReconciliationItemEnriched[]> {
  const db = getDatabase();
  type Row = ReconciliationItem & {
    exp_desc: string | null;
    exp_acct_label: string | null; exp_bank: string | null; exp_acct_id: string | null;
    exp_cat: string | null; exp_date: string | null; exp_amount: number | null;
    tr_desc: string | null;
    tr_from_label: string | null; tr_from_bank: string | null; tr_from_id: string | null;
    tr_to_label: string | null; tr_to_bank: string | null; tr_to_id: string | null;
    tr_date: string | null; tr_amount: number | null;
  };
  const rows = await db.getAllAsync<Row>(
    `SELECT ri.*,
       COALESCE(e.merchant_name, e.description) AS exp_desc,
       fa.account_label AS exp_acct_label, fa.bank_name AS exp_bank, fa.account_identifier AS exp_acct_id,
       c.name AS exp_cat, e.date AS exp_date,
       COALESCE(e.split_original_amount, e.amount) AS exp_amount,
       t.description AS tr_desc,
       ff.account_label AS tr_from_label, ff.bank_name AS tr_from_bank, ff.account_identifier AS tr_from_id,
       ft.account_label AS tr_to_label, ft.bank_name AS tr_to_bank, ft.account_identifier AS tr_to_id,
       t.date AS tr_date, t.amount AS tr_amount
     FROM reconciliation_items ri
     LEFT JOIN expenses e ON e.id = ri.matched_expense_id AND e.deleted_at IS NULL
     LEFT JOIN financial_accounts fa ON fa.id = e.account_id
     LEFT JOIN categories c ON c.id = e.category_id
     LEFT JOIN account_transfers t ON t.id = ri.matched_transfer_id AND t.deleted_at IS NULL
     LEFT JOIN financial_accounts ff ON ff.id = t.from_account_id
     LEFT JOIN financial_accounts ft ON ft.id = t.to_account_id
     WHERE ri.session_id = ? AND ri.deleted_at IS NULL
     ORDER BY ri.sort_order ASC, ri.stmt_date ASC`,
    [sessionId],
  );
  return rows.map((row) => {
    const {
      exp_desc, exp_acct_label, exp_bank, exp_acct_id, exp_cat, exp_date, exp_amount,
      tr_desc, tr_from_label, tr_from_bank, tr_from_id,
      tr_to_label, tr_to_bank, tr_to_id, tr_date, tr_amount,
      ...base
    } = row;
    let arth_description: string | null = null;
    let arth_account: string | null = null;
    let arth_category: string | null = null;
    let arth_date: string | null = null;
    let arth_amount: number | null = null;
    if (base.matched_transfer_id) {
      arth_description = tr_desc ?? null;
      const from = tr_from_label || (tr_from_bank && tr_from_id ? `${tr_from_bank} ···${tr_from_id.slice(-4)}` : tr_from_bank) || null;
      const to = tr_to_label || (tr_to_bank && tr_to_id ? `${tr_to_bank} ···${tr_to_id.slice(-4)}` : tr_to_bank) || null;
      arth_account = from && to ? `${from} → ${to}` : from ?? to ?? null;
      arth_date = tr_date ?? null;
      arth_amount = tr_amount ?? null;
    } else if (base.matched_expense_id) {
      arth_description = exp_desc ?? null;
      arth_account = exp_acct_label || (exp_bank && exp_acct_id ? `${exp_bank} ···${exp_acct_id.slice(-4)}` : exp_bank) || null;
      arth_category = exp_cat ?? null;
      arth_date = exp_date ?? null;
      arth_amount = exp_amount ?? null;
    }
    return { ...base, arth_description, arth_account, arth_category, arth_date, arth_amount };
  });
}

export async function updateItem(
  id: string,
  patch: Partial<{
    matched_expense_id: string | null;
    matched_transfer_id: string | null;
    match_confidence: MatchConfidence | null;
    status: ReconItemStatus;
    exclude_reason: ExcludeReason | null;
  }>,
): Promise<void> {
  const db = getDatabase();
  const sets: string[] = [];
  const vals: (string | null)[] = [];

  const map: [string, string | null | undefined][] = [
    ["matched_expense_id", patch.matched_expense_id],
    ["matched_transfer_id", patch.matched_transfer_id],
    ["match_confidence", "match_confidence" in patch ? patch.match_confidence : undefined],
    ["status", "status" in patch ? patch.status : undefined],
    ["exclude_reason", "exclude_reason" in patch ? patch.exclude_reason : undefined],
  ];

  for (const [col, val] of map) {
    if (val !== undefined) {
      sets.push(`${col} = ?`);
      vals.push(val);
    }
  }
  if (sets.length === 0) return;
  vals.push(id);
  await db.runAsync(
    `UPDATE reconciliation_items SET ${sets.join(", ")} WHERE id = ?`,
    vals,
  );
}

// Mark unmatched AND extra (added) items with stmt_date < cutoffDate as pre_arth excluded
export async function bulkMarkPreArth(sessionId: string, cutoffDate: string): Promise<number> {
  const db = getDatabase();
  const result = await db.runAsync(
    `UPDATE reconciliation_items
     SET status = 'excluded', exclude_reason = 'pre_arth'
     WHERE session_id = ? AND status IN ('unmatched', 'added') AND stmt_date < ? AND deleted_at IS NULL`,
    [sessionId, cutoffDate],
  );
  return result.changes;
}

// Revert all pre_arth-excluded items back to their original status:
// items with a matched_expense_id or matched_transfer_id were 'added' (Extra),
// others were 'unmatched' (Missing)
export async function undoPreArthItems(sessionId: string): Promise<void> {
  const db = getDatabase();
  await db.runAsync(
    `UPDATE reconciliation_items
     SET status = CASE
       WHEN matched_expense_id IS NOT NULL OR matched_transfer_id IS NOT NULL THEN 'added'
       ELSE 'unmatched'
     END,
     exclude_reason = NULL
     WHERE session_id = ? AND exclude_reason = 'pre_arth' AND deleted_at IS NULL`,
    [sessionId],
  );
}

// Soft-delete a single item (used to clean up Extra placeholders after cross-linking)
export async function deleteItem(id: string): Promise<void> {
  const db = getDatabase();
  await db.runAsync(
    "UPDATE reconciliation_items SET deleted_at = ? WHERE id = ?",
    [new Date().toISOString(), id],
  );
}

// Check if a session already exists for this account + period (duplicate detection)
export async function findExistingSession(
  accountId: string,
  startDate: string,
  endDate: string,
): Promise<ReconciliationSession | null> {
  const db = getDatabase();
  return db.getFirstAsync<ReconciliationSession>(
    `SELECT * FROM reconciliation_sessions
     WHERE account_id = ? AND stmt_start_date = ? AND stmt_end_date = ?
       AND deleted_at IS NULL
     ORDER BY created_at DESC LIMIT 1`,
    [accountId, startDate, endDate],
  );
}

// ─── Under way ────────────────────────────────────────────────────────────────

/** A reconciliation with how many statement lines are still missing. */
export interface SessionWithLeft extends ReconciliationSession {
  left: number;
}

async function withLeft(sessions: ReconciliationSession[]): Promise<SessionWithLeft[]> {
  if (sessions.length === 0) return [];
  const db = getDatabase();
  const marks = sessions.map(() => "?").join(",");
  const rows = await db.getAllAsync<{ session_id: string; n: number }>(
    `SELECT session_id, COUNT(*) AS n FROM reconciliation_items
      WHERE session_id IN (${marks}) AND status = 'unmatched' AND deleted_at IS NULL
      GROUP BY session_id`,
    sessions.map((s) => s.id),
  );
  const left = new Map(rows.map((r) => [r.session_id, r.n]));
  return sessions.map((s) => ({ ...s, left: left.get(s.id) ?? 0 }));
}

/** Every reconciliation, each with its missing-line count (the Reconcile statements list). */
export async function getSessionsWithLeft(accountId?: string): Promise<SessionWithLeft[]> {
  return withLeft(await getSessions(accountId));
}

/** Unfinished reconciliations of an account, newest first. */
export async function getOpenSessions(accountId: string): Promise<SessionWithLeft[]> {
  const db = getDatabase();
  const rows = await db.getAllAsync<ReconciliationSession>(
    `SELECT * FROM reconciliation_sessions
      WHERE account_id = ? AND status = 'in_progress' AND deleted_at IS NULL
      ORDER BY created_at DESC`,
    [accountId],
  );
  return withLeft(rows);
}

/** Reconciliations of an account whose statement days overlap [start, end], newest first. */
export async function getSessionsOverlapping(accountId: string, start: string, end: string): Promise<SessionWithLeft[]> {
  const db = getDatabase();
  const rows = await db.getAllAsync<ReconciliationSession>(
    `SELECT * FROM reconciliation_sessions
      WHERE account_id = ? AND deleted_at IS NULL
        AND stmt_start_date <> '' AND stmt_end_date <> ''
        AND stmt_start_date <= ? AND stmt_end_date >= ?
      ORDER BY created_at DESC`,
    [accountId, end, start],
  );
  return withLeft(rows);
}

export type MonthReconState =
  | { kind: "open"; session: SessionWithLeft }
  | { kind: "done"; session: ReconciliationSession }
  | { kind: "partly"; session: ReconciliationSession; to: string }
  | { kind: "none" };

/**
 * What the account ledger's Reconcile button shows for a period: an unfinished reconciliation first,
 * else a finished one covering all of it, else one covering part of it, else none.
 */
export async function getReconStateFor(accountId: string, start: string, end: string): Promise<MonthReconState> {
  const all = await getSessionsOverlapping(accountId, start, end);
  const open = all.find((s) => s.status === "in_progress");
  if (open) return { kind: "open", session: open };
  const done = all.filter((s) => s.status === "completed").sort((a, b) => a.stmt_start_date.localeCompare(b.stmt_start_date));
  const whole = done.find((s) => s.stmt_start_date <= start && s.stmt_end_date >= end);
  if (whole) return { kind: "done", session: whole };
  // Finished statements joined end to end from the period's first day (card cycles run mid-month).
  let covered: string | null = null;
  let last: ReconciliationSession | null = null;
  for (const s of done) {
    const from = covered == null ? start : nextDay(covered);
    if (s.stmt_start_date > from) break;
    if (covered == null || s.stmt_end_date > covered) {
      covered = s.stmt_end_date;
      last = s;
    }
  }
  if (covered != null && last) {
    if (covered >= end) return { kind: "done", session: last };
    return { kind: "partly", session: last, to: covered };
  }
  return { kind: "none" };
}

function nextDay(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + 1));
  return t.toISOString().slice(0, 10);
}

/** A finished reconciliation back to under way, unless another unfinished one covers its days. */
export async function reopenSession(id: string): Promise<boolean> {
  const s = await getSession(id);
  if (!s) return false;
  const others = (await getSessionsOverlapping(s.account_id, s.stmt_start_date, s.stmt_end_date))
    .filter((o) => o.id !== id && o.status === "in_progress");
  if (others.length > 0) return false;
  const db = getDatabase();
  await db.runAsync(`UPDATE reconciliation_sessions SET status = 'in_progress', completed_at = NULL WHERE id = ?`, [id]);
  return true;
}

// ─── Carrying work across ─────────────────────────────────────────────────────

const lineKey = (i: { stmt_date: string; stmt_amount: number; stmt_direction: string; stmt_narration: string | null }) =>
  `${i.stmt_date}|${Math.round(i.stmt_amount * 100)}|${i.stmt_direction}|${(i.stmt_narration ?? "").trim().toLowerCase()}`;

/** A statement line rather than an Extra placeholder (an excluded line with an Arth id was Extra). */
const isStatementLine = (i: ReconciliationItem) =>
  i.status !== "added" && !(i.status === "excluded" && (i.matched_expense_id || i.matched_transfer_id));

/**
 * Bring the owner's work from one reconciliation to another for the lines both statements have (same
 * date, amount, direction and description): matches, groups and exclusions. Only fills lines the new
 * one left Missing, and never claims an Arth entry the new one already uses. Returns lines carried.
 */
export async function carryOverWork(fromSessionId: string, toSessionId: string): Promise<number> {
  const db = getDatabase();
  const oldItems = (await getItems(fromSessionId)).filter(isStatementLine);
  const newItems = await getItems(toSessionId);

  const free = new Map<string, ReconciliationItem[]>();
  for (const i of newItems) {
    if (i.status !== "unmatched") continue;
    const k = lineKey(i);
    free.set(k, [...(free.get(k) ?? []), i]);
  }
  const take = (old: ReconciliationItem): ReconciliationItem | null => {
    const list = free.get(lineKey(old));
    return list && list.length > 0 ? list.shift()! : null;
  };
  // Lines the owner's rules set aside on import: a line the owner had brought back ("kept") goes
  // back to Missing in the new statement too.
  const ruleSkipped = new Map<string, ReconciliationItem[]>();
  for (const i of newItems) {
    if (i.status !== "excluded" || !i.exclude_reason || !["cashback", "bank_charge", "interest"].includes(i.exclude_reason)) continue;
    const k = lineKey(i);
    ruleSkipped.set(k, [...(ruleSkipped.get(k) ?? []), i]);
  }
  /** For the owner's own work (a match, a kept line): a line the rules set aside counts as free. */
  const takeForOwner = (old: ReconciliationItem): ReconciliationItem | null => {
    const list = ruleSkipped.get(lineKey(old));
    return list && list.length > 0 ? list.shift()! : take(old);
  };

  const used = new Set<string>();
  for (const i of newItems) {
    if (i.status === "matched") {
      if (i.matched_expense_id) used.add(`expense:${i.matched_expense_id}`);
      if (i.matched_transfer_id) used.add(`transfer:${i.matched_transfer_id}`);
    }
  }
  const groupRows = await db.getAllAsync<{ session_id: string; group_id: string; expense_id: string | null; transfer_id: string | null }>(
    `SELECT session_id, group_id, expense_id, transfer_id FROM reconciliation_group_entries
      WHERE session_id IN (?, ?) AND deleted_at IS NULL`,
    [fromSessionId, toSessionId],
  );
  for (const g of groupRows) {
    if (g.session_id === toSessionId) used.add(g.expense_id ? `expense:${g.expense_id}` : `transfer:${g.transfer_id}`);
  }

  let carried = 0;
  const now = new Date().toISOString();

  // One-to-one matches and exclusions.
  for (const old of oldItems) {
    if (old.match_group_id) continue;
    if (old.status === "matched" && (old.matched_expense_id || old.matched_transfer_id)) {
      const ref = old.matched_expense_id ? `expense:${old.matched_expense_id}` : `transfer:${old.matched_transfer_id}`;
      if (used.has(ref)) continue;
      const target = takeForOwner(old);
      if (!target) continue;
      await updateItem(target.id, {
        matched_expense_id: old.matched_expense_id,
        matched_transfer_id: old.matched_transfer_id,
        match_confidence: old.match_confidence ?? "manual",
        status: "matched",
        exclude_reason: null,
      });
      used.add(ref);
      carried++;
    } else if (old.status === "excluded") {
      const target = take(old);
      if (!target) continue;
      await updateItem(target.id, { status: "excluded", exclude_reason: old.exclude_reason });
      carried++;
    } else if (old.status === "unmatched" && old.exclude_reason === "kept") {
      const target = takeForOwner(old);
      if (!target) continue;
      await updateItem(target.id, { status: "unmatched", exclude_reason: "kept" });
      carried++;
    }
  }

  // Groups: only when every line of the group is in the new statement too.
  const oldGroups = new Map<string, ReconciliationItem[]>();
  for (const old of oldItems) {
    if (old.match_group_id && old.status === "matched") {
      oldGroups.set(old.match_group_id, [...(oldGroups.get(old.match_group_id) ?? []), old]);
    }
  }
  for (const [groupId, lines] of oldGroups) {
    const entries = groupRows
      .filter((g) => g.session_id === fromSessionId && g.group_id === groupId)
      .map((g) => (g.expense_id ? { kind: "expense" as const, id: g.expense_id } : { kind: "transfer" as const, id: g.transfer_id! }));
    if (entries.length === 0 || entries.some((e) => used.has(`${e.kind}:${e.id}`))) continue;
    const targets: ReconciliationItem[] = [];
    for (const l of lines) {
      const t = takeForOwner(l);
      if (t) targets.push(t);
    }
    const putBack = () => {
      for (const t of targets) {
        const pool = t.status === "excluded" ? ruleSkipped : free;
        pool.set(lineKey(t), [t, ...(pool.get(lineKey(t)) ?? [])]);
      }
    };
    if (targets.length !== lines.length) {
      putBack();
      continue;
    }
    // A group matches only Missing lines: lines the rules set aside go back to Missing first.
    const setAside = targets.filter((t) => t.status === "excluded");
    for (const t of setAside) await updateItem(t.id, { status: "unmatched", exclude_reason: null });
    try {
      await matchLinesToEntries({ sessionId: toSessionId, lineIds: targets.map((t) => t.id), entries, confidence: lines[0].match_confidence ?? "manual" });
      for (const e of entries) used.add(`${e.kind}:${e.id}`);
      carried += targets.length;
    } catch {
      // An entry changed since: leave these lines for the owner, as the import left them.
      for (const t of setAside) await updateItem(t.id, { status: "excluded", exclude_reason: t.exclude_reason });
      putBack();
    }
  }

  // Entries now matched are no longer Extra.
  for (const i of newItems) {
    if (i.status !== "added") continue;
    const ref = i.matched_expense_id ? `expense:${i.matched_expense_id}` : `transfer:${i.matched_transfer_id}`;
    if (used.has(ref)) await db.runAsync(`UPDATE reconciliation_items SET deleted_at = ? WHERE id = ?`, [now, i.id]);
  }
  await refreshMatchedCount(toSessionId);
  return carried;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "1–31 Oct", "15 Sep – 14 Oct", "1 Dec 2025 – 31 Jan 2026": a statement's days, short. */
export function formatStmtRange(start: string, end: string): string {
  const p = (iso: string) => {
    const [y, m, d] = iso.split("-").map(Number);
    return { y, m: MONTHS[(m ?? 1) - 1] ?? "", d };
  };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end)) return [start, end].filter(Boolean).join(" – ");
  const a = p(start);
  const b = p(end);
  if (a.y !== b.y) return `${a.d} ${a.m} ${a.y} – ${b.d} ${b.m} ${b.y}`;
  if (a.m === b.m) return `${a.d}–${b.d} ${b.m}`;
  return `${a.d} ${a.m} – ${b.d} ${b.m}`;
}

/** "15 Nov": one day, short. */
export function formatStmtDay(iso: string): string {
  const [, m, d] = iso.split("-").map(Number);
  return `${d} ${MONTHS[(m ?? 1) - 1] ?? ""}`;
}
