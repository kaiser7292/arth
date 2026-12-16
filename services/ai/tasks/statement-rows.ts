/**
 * What a statement row Arth couldn't match looks like (docs/EMAIL_IMAP_PROPOSAL.md §8.2): who was
 * paid and whether it's a bank charge, interest, cashback, refund or a move between your own
 * accounts. Only a hint on the reconciliation screen, and a prefill when the person taps Add:
 * nothing is saved or excluded by itself.
 *
 * Code reads first (readNarration). The model is asked only about rows code can't read, and its
 * answer is kept only when the payee is written in the row and the kind has its word in the row.
 */

import { getDatabase } from "@/database";
import { DEFAULT_USER_ID } from "@/constants/app";
import { generateUUID } from "@/utils/uuid";
import { aiSuggestions, failAiJob, finishAiJob, queuedAiJobs } from "../jobs";
import { isAiJobOn } from "../ai-reading";
import { askNano, extractJsonObject } from "../nano";

export type StmtRowKind = "charge" | "interest" | "cashback" | "refund" | "own_transfer";
export type StmtDirection = "debit" | "credit";

export interface StmtRowHint {
  kind: StmtRowKind | null;
  payee: string | null;
  /** UPI, NEFT, Card… when the row says so. */
  method: string | null;
  by: "rules" | "ai";
}

export const STMT_ROW_KIND_LABELS: Record<StmtRowKind, string> = {
  charge: "Bank charge",
  interest: "Interest",
  cashback: "Cashback",
  refund: "Refund",
  own_transfer: "Your own transfer",
};

const METHODS: [RegExp, string][] = [
  [/\bUPI\b/, "UPI"],
  [/\bNEFT\b/, "NEFT"],
  [/\bIMPS\b/, "IMPS"],
  [/\bRTGS\b/, "RTGS"],
  [/\b(NACH|ACH|ECS)\b/, "Autopay"],
  [/\b(ATM|ATW|NWD)\b|CASH WDL|CASH WITHDRAWAL/, "ATM"],
  [/\b(POS|PCD|VPS)\b/, "Card"],
];
const TRANSFER_METHODS = new Set(["UPI", "NEFT", "IMPS", "RTGS"]);

/** The word each kind needs in the row, and the direction it can have. */
const KIND_WORDS: Record<StmtRowKind, { rx: RegExp; dir: StmtDirection | null }> = {
  own_transfer: { rx: /\b(TO SELF|SELF TRF|SELF TRANSFER|OWN A\/?C|OWN ACCOUNT)\b/, dir: null },
  charge: { rx: /\b(CHG|CHGS|CHRG|CHRGS|CHARGES?|FEES?|GST|IGST|CGST|SGST|SURCHARGE|AMC|PENALTY|PENAL)\b/, dir: "debit" },
  interest: { rx: /\b(INT|INTEREST)\b/, dir: "credit" },
  cashback: { rx: /CASH ?BACK|\bREWARDS?\b|\bCB\b/, dir: "credit" },
  refund: { rx: /\b(REFUND|RFND|REV|REVERSAL|REVERSED|RVSL)\b/, dir: "credit" },
};
const KIND_ORDER: StmtRowKind[] = ["own_transfer", "refund", "cashback", "interest", "charge"];

/** Words that are never a payee on their own. */
const STOP = new Set([
  "UPI", "NEFT", "IMPS", "RTGS", "NACH", "ACH", "ECS", "DR", "CR", "P2A", "P2M", "P2P", "NA", "NOTE", "PAY", "PAYMENT",
  "PAID", "SENT", "RECEIVED", "TRANSFER", "TRF", "TO", "FROM", "BY", "FOR", "MOB", "MOBILE", "INB", "IB", "NET", "BANKING",
  "REF", "REFNO", "TXN", "TRANSACTION", "ONLINE", "THE", "OF", "AND", "A", "C", "AC", "INR", "RS", "COLLECT", "REQUEST",
]);

function words(s: string): string[] {
  return s.toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean);
}

function titleCase(s: string): string {
  return s === s.toUpperCase() ? s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase()) : s;
}

/** A piece between separators that reads as a name. */
function nameLike(piece: string): boolean {
  const p = piece.trim();
  if (p.length < 3 || p.includes("@")) return false;
  if (/^[A-Z]{4}0[A-Z0-9]{6}$/i.test(p)) return false; // IFSC
  if (/X{3,}/i.test(p)) return false; // masked number
  if (/BANK/i.test(p)) return false;
  const letters = (p.match(/[A-Za-z]/g) ?? []).length;
  const digits = (p.match(/[0-9]/g) ?? []).length;
  if (letters < 3 || digits > 2) return false;
  return words(p).some((w) => !STOP.has(w) && /[A-Z]/.test(w));
}

/** Pure: what code can tell from a row. Null when it can tell nothing. */
export function readNarration(narration: string | null | undefined, direction: StmtDirection): StmtRowHint | null {
  const raw = (narration ?? "").replace(/\s+/g, " ").trim();
  if (!raw) return null;
  const up = raw.toUpperCase();
  const method = METHODS.find(([rx]) => rx.test(up))?.[1] ?? null;
  const viaTransfer = method != null && TRANSFER_METHODS.has(method);

  let kind: StmtRowKind | null = null;
  for (const k of KIND_ORDER) {
    const { rx, dir } = KIND_WORDS[k];
    if (dir && dir !== direction) continue;
    // "FEE" or "INT" inside a UPI or NEFT row is usually a note to a person or shop, not the bank's.
    if (viaTransfer && k !== "own_transfer" && k !== "refund") continue;
    if (rx.test(up)) {
      kind = k;
      break;
    }
  }

  let payee: string | null = null;
  if (viaTransfer) {
    const pieces = raw.split(/[/\-:|]+/);
    const named = pieces.find(nameLike);
    if (named) payee = titleCase(named.replace(/\s+/g, " ").trim()).slice(0, 40);
    else {
      // No name written: a UPI ID's name part, when it isn't a phone number.
      const vpa = raw.match(/([A-Za-z0-9._]+)@[A-Za-z]+/);
      const local = vpa?.[1] ?? "";
      if ((local.match(/[A-Za-z]/g) ?? []).length >= 3 && (local.match(/[0-9]/g) ?? []).length < 4) payee = local.toLowerCase();
    }
  }
  if (kind === "charge" || kind === "interest") payee = null;

  if (!kind && !payee) return null;
  return { kind, payee, method, by: "rules" };
}

// ─── The model ───────────────────────────────────────────────────────────────

export const ROWS_PER_PROMPT = 8;

export interface StmtRowInput {
  narration: string;
  direction: StmtDirection;
}

export function buildStatementRowsPrompt(rows: StmtRowInput[]): string {
  return [
    "You read Indian bank statement lines. Reply with one JSON object and nothing else.",
    "For each numbered line, give who the money went to or came from, copied exactly as written in the line,",
    'and what it was: "charge" (a bank fee or GST), "interest", "cashback", "refund", "own_transfer" (between the',
    'person\'s own accounts), or "payment" for anything else. If you can\'t tell who, use "".',
    "",
    'Example: {"1":{"payee":"Sharma Stores","kind":"payment"},"2":{"payee":"","kind":"charge"}}',
    "",
    ...rows.map((r, i) => `${i + 1}. (${r.direction === "debit" ? "money out" : "money in"}) ${r.narration.replace(/\s+/g, " ").trim().slice(0, 140)}`),
    "",
    "JSON:",
  ].join("\n");
}

function squash(s: string): string {
  return s.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

/** Read and check the answer. Pure. Index (0-based) -> hint, only for lines with a usable answer. */
export function checkStatementRowsAnswer(answer: string, rows: StmtRowInput[]): Map<number, StmtRowHint> {
  const out = new Map<number, StmtRowHint>();
  const obj = extractJsonObject(answer);
  if (!obj) return out;
  rows.forEach((row, i) => {
    const v = obj[String(i + 1)] as unknown;
    if (!v || typeof v !== "object") return;
    const { payee: p, kind: k } = v as { payee?: unknown; kind?: unknown };
    const up = row.narration.toUpperCase();

    let kind: StmtRowKind | null = null;
    if (typeof k === "string" && k in KIND_WORDS) {
      const rule = KIND_WORDS[k as StmtRowKind];
      // The kind's own word must be in the line, and the money must go the right way.
      if ((!rule.dir || rule.dir === row.direction) && rule.rx.test(up)) kind = k as StmtRowKind;
    }

    let payee: string | null = null;
    if (typeof p === "string" && kind !== "charge" && kind !== "interest") {
      const clean = p.replace(/\s+/g, " ").trim();
      const sq = squash(clean);
      const digits = (sq.match(/[0-9]/g) ?? []).length;
      // Written in the line (not made up), and a name rather than a number.
      if (sq.length >= 3 && digits <= 2 && squash(row.narration).includes(sq) && nameLike(clean)) {
        payee = titleCase(clean).slice(0, 40);
      }
    }

    if (kind || payee) {
      out.set(i, { kind, payee, method: METHODS.find(([rx]) => rx.test(up))?.[1] ?? null, by: "ai" });
    }
  });
  return out;
}

// ─── Queue and run ───────────────────────────────────────────────────────────

interface UnmatchedRow {
  id: string;
  stmt_narration: string | null;
  stmt_direction: StmtDirection;
}

/**
 * For a session's rows Arth couldn't match: save what code can read, and queue the rest for the
 * model when that job is on. Rows already read or asked about are left alone.
 */
export function queueStatementRowHints(sessionId: string): Promise<void> {
  // One pass at a time: the screen calls this on every reload, and passes mustn't overlap.
  const run = (queueing ?? Promise.resolve()).catch(() => undefined).then(() => queueRows(sessionId));
  const tracked: Promise<void> = run.finally(() => {
    if (queueing === tracked) queueing = null;
  });
  queueing = tracked;
  return tracked;
}

let queueing: Promise<void> | null = null;

/** Rows per INSERT: one statement writes many, so a big statement takes a few writes, not hundreds. */
const ROWS_PER_INSERT = 100;

async function queueRows(sessionId: string): Promise<void> {
  const db = getDatabase();
  const rows = await db.getAllAsync<UnmatchedRow>(
    `SELECT i.id, i.stmt_narration, i.stmt_direction FROM reconciliation_items i
      WHERE i.session_id = ? AND i.status = 'unmatched' AND i.deleted_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM ai_jobs j WHERE j.kind = 'stmt_row' AND j.ref_id = i.id);`,
    sessionId,
  );
  if (rows.length === 0) return;
  const aiOn = isAiJobOn("statement_rows");
  // Read by code: saved answered. Not readable: waiting for the model, when that job is on.
  // No transaction (it would take in whatever else the screen writes meanwhile); INSERT OR
  // IGNORE keeps any job that appeared since the read above.
  const jobs: [string, "done" | "queued", string | null][] = [];
  for (const r of rows) {
    const hint = readNarration(r.stmt_narration, r.stmt_direction);
    if (hint) jobs.push([r.id, "done", JSON.stringify(hint)]);
    else if (aiOn && r.stmt_narration?.trim()) jobs.push([r.id, "queued", null]);
  }
  for (let i = 0; i < jobs.length; i += ROWS_PER_INSERT) {
    const part = jobs.slice(i, i + ROWS_PER_INSERT);
    await db.runAsync(
      `INSERT OR IGNORE INTO ai_jobs (id, user_id, kind, ref_id, status, result, done_at)
       VALUES ${part.map(() => "(?, ?, 'stmt_row', ?, ?, ?, CASE WHEN ? = 'done' THEN datetime('now') END)").join(", ")};`,
      ...part.flatMap(([refId, status, result]) => [generateUUID(), DEFAULT_USER_ID, refId, status, result, status]),
    );
  }
}

/** Hints to show for these rows. */
export function statementRowHints(itemIds: string[]): Promise<Map<string, StmtRowHint>> {
  return aiSuggestions<StmtRowHint>("stmt_row", itemIds);
}

/** The runner's handler: asks the model about waiting rows, a few at a time. */
export async function runStatementRowJobs(h: { shouldStop: () => boolean; untilActive: () => Promise<void> }): Promise<number> {
  if (!isAiJobOn("statement_rows")) return 0;
  const jobs = await queuedAiJobs("stmt_row", 32);
  if (jobs.length === 0) return 0;
  const db = getDatabase();

  // Still unmatched and still there? Otherwise there's nothing to ask.
  const live: { job: (typeof jobs)[number]; row: StmtRowInput }[] = [];
  for (const job of jobs) {
    const r = await db.getFirstAsync<UnmatchedRow>(
      `SELECT id, stmt_narration, stmt_direction FROM reconciliation_items WHERE id = ? AND status = 'unmatched' AND deleted_at IS NULL;`,
      job.ref_id,
    );
    if (!r || !r.stmt_narration?.trim()) await finishAiJob(job.id, null);
    else live.push({ job, row: { narration: r.stmt_narration, direction: r.stmt_direction } });
  }

  let made = 0;
  for (let i = 0; i < live.length; i += ROWS_PER_PROMPT) {
    if (h.shouldStop()) break;
    await h.untilActive();
    const batch = live.slice(i, i + ROWS_PER_PROMPT);
    try {
      const answer = await askNano(buildStatementRowsPrompt(batch.map((b) => b.row)), { maxOutputTokens: 240, timeoutMs: 20000 });
      const hints = checkStatementRowsAnswer(answer.text, batch.map((b) => b.row));
      for (let j = 0; j < batch.length; j++) {
        const hint = hints.get(j) ?? null;
        await finishAiJob(batch[j].job.id, hint);
        if (hint) made++;
      }
    } catch {
      for (const b of batch) await failAiJob(b.job);
      break;
    }
  }
  return made;
}
