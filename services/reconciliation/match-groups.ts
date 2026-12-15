import { getDatabase } from "@/database";
import type { MatchConfidence } from "./reconciliation-crud";

/**
 * Statement lines matched as a group (migration 105): one or more lines with one or more Arth entries
 * whose totals agree. Totals compare signed, money in + and money out −, so a purchase and its
 * refunds net correctly. One line to one entry stays on reconciliation_items.matched_*.
 */

/** The most a group's two sides may differ by: the same ₹1 the automatic matcher allows. */
export const GROUP_TOLERANCE = 1.0;

export type EntryRef = { kind: "expense" | "transfer"; id: string };

export interface GroupEntry {
  id: string;
  group_id: string;
  kind: "expense" | "transfer";
  ref_id: string;
  description: string | null;
  date: string | null;
  /** Signed for this account: money in +, money out −. Null when the entry is gone. */
  signed: number | null;
  category: string | null;
  account: string | null;
  deleted: boolean;
}

function genId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** A statement line's amount, signed. */
export function signedLine(amount: number, direction: "debit" | "credit"): number {
  return direction === "credit" ? amount : -amount;
}

/** Arth entries signed for this account, as the matcher sees them (split_original_amount first). */
export async function signedEntries(accountId: string, refs: EntryRef[]): Promise<Map<string, { signed: number; date: string; description: string }>> {
  const db = getDatabase();
  const out = new Map<string, { signed: number; date: string; description: string }>();
  for (const r of refs) {
    if (r.kind === "expense") {
      const e = await db.getFirstAsync<{ amount: number; split_original_amount: number | null; nature: string; date: string; d: string | null }>(
        `SELECT amount, split_original_amount, nature, date, COALESCE(merchant_name, description) AS d
           FROM expenses WHERE id = ? AND deleted_at IS NULL;`,
        r.id,
      );
      if (!e) continue;
      const amt = e.split_original_amount && e.split_original_amount > 0 ? e.split_original_amount : e.amount;
      out.set(`expense:${r.id}`, { signed: e.nature === "credit" ? amt : -amt, date: e.date, description: e.d ?? "" });
    } else {
      const t = await db.getFirstAsync<{ amount: number; from_account_id: string; date: string; description: string | null }>(
        `SELECT amount, from_account_id, date, description FROM account_transfers WHERE id = ? AND deleted_at IS NULL;`,
        r.id,
      );
      if (!t) continue;
      out.set(`transfer:${r.id}`, { signed: t.from_account_id === accountId ? -t.amount : t.amount, date: t.date, description: t.description ?? "" });
    }
  }
  return out;
}

export class GroupMismatchError extends Error {
  constructor(public readonly lineTotal: number, public readonly entryTotal: number) {
    super(`The two sides are ₹${Math.abs(round2(lineTotal - entryTotal))} apart`);
  }
}

/**
 * Match statement lines with Arth entries. One line and one entry is an ordinary match; anything else
 * becomes a group. Totals must agree within ₹1 (GroupMismatchError otherwise). Extra rows for the
 * entries are removed, as pairing a Missing line with an Extra one does. Returns the group id, or null
 * for a one-to-one match.
 */
export async function matchLinesToEntries(params: {
  sessionId: string;
  lineIds: string[];
  entries: EntryRef[];
  confidence?: MatchConfidence;
}): Promise<string | null> {
  const { sessionId, lineIds, entries } = params;
  const confidence = params.confidence ?? "manual";
  if (lineIds.length === 0 || entries.length === 0) throw new Error("Pick at least one line and one entry");
  const db = getDatabase();
  const session = await db.getFirstAsync<{ account_id: string }>(`SELECT account_id FROM reconciliation_sessions WHERE id = ?;`, sessionId);
  if (!session) throw new Error("Reconciliation not found");

  const marks = lineIds.map(() => "?").join(",");
  const lines = await db.getAllAsync<{ id: string; stmt_amount: number; stmt_direction: "debit" | "credit" }>(
    `SELECT id, stmt_amount, stmt_direction FROM reconciliation_items
      WHERE session_id = ? AND id IN (${marks}) AND deleted_at IS NULL AND status = 'unmatched';`,
    sessionId,
    ...lineIds,
  );
  if (lines.length !== lineIds.length) throw new Error("Some of those lines are already matched");

  const signed = await signedEntries(session.account_id, entries);
  if (signed.size !== entries.length) throw new Error("Some of those entries no longer exist");
  const lineTotal = round2(lines.reduce((s, l) => s + signedLine(l.stmt_amount, l.stmt_direction), 0));
  const entryTotal = round2([...signed.values()].reduce((s, e) => s + e.signed, 0));
  if (Math.abs(lineTotal - entryTotal) > GROUP_TOLERANCE) throw new GroupMismatchError(lineTotal, entryTotal);

  const now = new Date().toISOString();
  const groupId = lines.length === 1 && entries.length === 1 ? null : genId("rg");
  await db.withTransactionAsync(async () => {
    if (groupId == null) {
      const e = entries[0];
      await db.runAsync(
        `UPDATE reconciliation_items SET matched_expense_id = ?, matched_transfer_id = ?, match_confidence = ?, status = 'matched', match_group_id = NULL WHERE id = ?;`,
        e.kind === "expense" ? e.id : null,
        e.kind === "transfer" ? e.id : null,
        confidence,
        lines[0].id,
      );
    } else {
      for (const l of lines) {
        await db.runAsync(
          `UPDATE reconciliation_items SET match_group_id = ?, match_confidence = ?, status = 'matched', matched_expense_id = NULL, matched_transfer_id = NULL WHERE id = ?;`,
          groupId,
          confidence,
          l.id,
        );
      }
      for (const e of entries) {
        await db.runAsync(
          `INSERT INTO reconciliation_group_entries (id, session_id, group_id, expense_id, transfer_id, created_at) VALUES (?, ?, ?, ?, ?, ?);`,
          genId("rge"),
          sessionId,
          groupId,
          e.kind === "expense" ? e.id : null,
          e.kind === "transfer" ? e.id : null,
          now,
        );
      }
    }
    // The entries are on the statement after all: they're no longer Extra.
    for (const e of entries) {
      await db.runAsync(
        `UPDATE reconciliation_items SET deleted_at = ?
          WHERE session_id = ? AND status = 'added' AND deleted_at IS NULL
            AND ${e.kind === "expense" ? "matched_expense_id" : "matched_transfer_id"} = ?;`,
        now,
        sessionId,
        e.id,
      );
    }
  });
  await refreshMatchedCount(sessionId);
  return groupId;
}

/**
 * Undo a group: its lines go back to Missing, and its entries dated in the statement's days go back to
 * Extra, as they were before the match.
 */
export async function unlinkGroup(groupId: string): Promise<void> {
  const db = getDatabase();
  const any = await db.getFirstAsync<{ session_id: string }>(
    `SELECT session_id FROM reconciliation_items WHERE match_group_id = ? AND deleted_at IS NULL LIMIT 1;`,
    groupId,
  );
  if (!any) return;
  const session = await db.getFirstAsync<{ id: string; account_id: string; stmt_start_date: string; stmt_end_date: string }>(
    `SELECT id, account_id, stmt_start_date, stmt_end_date FROM reconciliation_sessions WHERE id = ?;`,
    any.session_id,
  );
  if (!session) return;
  const rows = await db.getAllAsync<{ expense_id: string | null; transfer_id: string | null }>(
    `SELECT expense_id, transfer_id FROM reconciliation_group_entries WHERE group_id = ? AND deleted_at IS NULL;`,
    groupId,
  );
  const refs: EntryRef[] = rows.map((r) => (r.expense_id ? { kind: "expense", id: r.expense_id } : { kind: "transfer", id: r.transfer_id! }));
  const signed = await signedEntries(session.account_id, refs);
  const maxSort = await db.getFirstAsync<{ m: number | null }>(`SELECT MAX(sort_order) AS m FROM reconciliation_items WHERE session_id = ?;`, session.id);
  let sort = (maxSort?.m ?? 0) + 1;
  const now = new Date().toISOString();
  await db.withTransactionAsync(async () => {
    await db.runAsync(
      `UPDATE reconciliation_items SET status = 'unmatched', match_group_id = NULL, match_confidence = NULL WHERE match_group_id = ?;`,
      groupId,
    );
    await db.runAsync(`UPDATE reconciliation_group_entries SET deleted_at = ? WHERE group_id = ? AND deleted_at IS NULL;`, now, groupId);
    for (const r of refs) {
      const e = signed.get(`${r.kind}:${r.id}`);
      if (!e) continue;
      if (session.stmt_start_date && e.date < session.stmt_start_date) continue;
      if (session.stmt_end_date && e.date > session.stmt_end_date) continue;
      await db.runAsync(
        `INSERT INTO reconciliation_items (id, session_id, stmt_date, stmt_amount, stmt_direction, stmt_narration,
           matched_expense_id, matched_transfer_id, status, sort_order, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'added', ?, ?);`,
        genId("ri"),
        session.id,
        e.date,
        Math.abs(e.signed),
        e.signed >= 0 ? "credit" : "debit",
        e.description,
        r.kind === "expense" ? r.id : null,
        r.kind === "transfer" ? r.id : null,
        sort++,
        now,
      );
    }
  });
  await refreshMatchedCount(session.id);
}

/** The Arth side of every group in a session, with what the Matched tab shows. */
export async function getGroupEntries(sessionId: string): Promise<GroupEntry[]> {
  const db = getDatabase();
  const session = await db.getFirstAsync<{ account_id: string }>(`SELECT account_id FROM reconciliation_sessions WHERE id = ?;`, sessionId);
  type Row = {
    id: string; group_id: string; expense_id: string | null; transfer_id: string | null;
    e_desc: string | null; e_date: string | null; e_amount: number | null; e_split: number | null; e_nature: string | null; e_cat: string | null;
    e_label: string | null; e_bank: string | null; e_ident: string | null;
    t_desc: string | null; t_date: string | null; t_amount: number | null; t_from: string | null;
    f_label: string | null; f_bank: string | null; to_label: string | null; to_bank: string | null;
  };
  const rows = await db.getAllAsync<Row>(
    `SELECT g.id, g.group_id, g.expense_id, g.transfer_id,
            COALESCE(e.merchant_name, e.description) AS e_desc, e.date AS e_date, e.amount AS e_amount,
            e.split_original_amount AS e_split, e.nature AS e_nature, c.name AS e_cat,
            fa.account_label AS e_label, fa.bank_name AS e_bank, fa.account_identifier AS e_ident,
            t.description AS t_desc, t.date AS t_date, t.amount AS t_amount, t.from_account_id AS t_from,
            ff.account_label AS f_label, ff.bank_name AS f_bank, ft.account_label AS to_label, ft.bank_name AS to_bank
       FROM reconciliation_group_entries g
       LEFT JOIN expenses e ON e.id = g.expense_id AND e.deleted_at IS NULL
       LEFT JOIN categories c ON c.id = e.category_id
       LEFT JOIN financial_accounts fa ON fa.id = e.account_id
       LEFT JOIN account_transfers t ON t.id = g.transfer_id AND t.deleted_at IS NULL
       LEFT JOIN financial_accounts ff ON ff.id = t.from_account_id
       LEFT JOIN financial_accounts ft ON ft.id = t.to_account_id
      WHERE g.session_id = ? AND g.deleted_at IS NULL
      ORDER BY g.created_at ASC, g.id ASC;`,
    sessionId,
  );
  return rows.map((r) => {
    if (r.expense_id) {
      const amt = r.e_amount == null ? null : r.e_split && r.e_split > 0 ? r.e_split : r.e_amount;
      return {
        id: r.id, group_id: r.group_id, kind: "expense" as const, ref_id: r.expense_id,
        description: r.e_desc, date: r.e_date,
        signed: amt == null ? null : r.e_nature === "credit" ? amt : -amt,
        category: r.e_cat,
        account: r.e_label || (r.e_bank && r.e_ident ? `${r.e_bank} ···${r.e_ident.slice(-4)}` : r.e_bank) || null,
        deleted: r.e_amount == null,
      };
    }
    const from = r.f_label || r.f_bank;
    const to = r.to_label || r.to_bank;
    return {
      id: r.id, group_id: r.group_id, kind: "transfer" as const, ref_id: r.transfer_id!,
      description: r.t_desc, date: r.t_date,
      signed: r.t_amount == null ? null : r.t_from === session?.account_id ? -r.t_amount : r.t_amount,
      category: null,
      account: from && to ? `${from} → ${to}` : from || to || null,
      deleted: r.t_amount == null,
    };
  });
}

/**
 * For the delete paths: break every group holding one of these expenses (permanently deleted), so a
 * group that no longer adds up never stays matched. `idsSql` selects expense ids.
 */
export async function breakGroupsForExpenses(idsSql: string, ...params: unknown[]): Promise<void> {
  const db = getDatabase();
  const groups = `SELECT group_id FROM reconciliation_group_entries WHERE deleted_at IS NULL AND expense_id IN (${idsSql})`;
  const sessions = await db.getAllAsync<{ session_id: string }>(
    `SELECT DISTINCT session_id FROM reconciliation_group_entries WHERE deleted_at IS NULL AND expense_id IN (${idsSql});`,
    ...(params as never[]),
  );
  await db.runAsync(
    `UPDATE reconciliation_items SET status = 'unmatched', match_group_id = NULL, match_confidence = NULL WHERE match_group_id IN (${groups});`,
    ...(params as never[]),
  );
  await db.runAsync(
    `UPDATE reconciliation_group_entries SET deleted_at = ? WHERE deleted_at IS NULL AND group_id IN (${groups});`,
    new Date().toISOString(),
    ...(params as never[]),
  );
  for (const s of sessions) await refreshMatchedCount(s.session_id);
}

/** matched_count kept in step: matched statement lines (groups count each line). */
export async function refreshMatchedCount(sessionId: string): Promise<void> {
  const db = getDatabase();
  await db.runAsync(
    `UPDATE reconciliation_sessions SET matched_count =
       (SELECT COUNT(*) FROM reconciliation_items WHERE session_id = ? AND status = 'matched' AND deleted_at IS NULL)
     WHERE id = ?;`,
    sessionId,
    sessionId,
  );
}
