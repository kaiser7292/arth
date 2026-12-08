import { getDatabase } from "@/database";
import { bumpDataVersion } from "@/services/settings";
import { generateUUID } from "@/utils/uuid";
import type { AlertReading } from "./alerts/read-alert";

/**
 * Details from email (docs/EMAIL_IMAP_PROPOSAL.md section 8). Arth asks every time: a suggestion is
 * saved only when you accept it.
 *
 *  - Amount, direction and date are never suggested.
 *  - A detail you typed or changed is never suggested over: expenses.field_sources says "you", or
 *    the edit history shows you changed that field.
 *  - A suggestion is applied only if the detail still holds the value it was made against;
 *    otherwise it's marked out of date ("stale") and dropped.
 *  - At most one open suggestion per transaction and detail; a skipped one doesn't come back.
 *  - Undo restores the old value and records it as yours.
 */

export type SuggestField = "transaction_time" | "merchant_name" | "reference_no" | "payee_vpa";

export const FIELD_LABELS: Record<SuggestField, string> = {
  transaction_time: "Time",
  merchant_name: "Merchant",
  reference_no: "Reference number",
  payee_vpa: "Payee's UPI ID",
};

const FIELDS: SuggestField[] = ["transaction_time", "merchant_name", "reference_no", "payee_vpa"];

export type FieldSource = "sms" | "email" | "ai" | "statement" | "you";

export interface EmailSuggestion {
  id: string;
  email_message_id: string;
  target_kind: "expense" | "account";
  target_id: string;
  field: SuggestField;
  old_value: string | null;
  new_value: string;
  status: "pending" | "accepted" | "skipped" | "undone" | "stale";
  created_at: string;
  answered_at: string | null;
}

interface ExpenseDetails {
  id: string;
  transaction_time: string | null;
  merchant_name: string | null;
  reference_no: string | null;
  payee_vpa: string | null;
  field_sources: string | null;
  status: string;
}

export function parseFieldSources(raw: string | null): Record<string, FieldSource> {
  if (!raw) return {};
  try {
    const v = JSON.parse(raw);
    return v && typeof v === "object" ? (v as Record<string, FieldSource>) : {};
  } catch {
    return {};
  }
}

const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * The email's merchant is better only when Arth has none, or when Arth still has the SMS's
 * shortened name and the email's clearly contains it ("SWIGGY BLR" → "Swiggy Instamart Bangalore"
 * contains "swiggy" … every word of the short one, in order).
 */
export function betterMerchant(current: string | null, fromEmail: string | null): boolean {
  if (!fromEmail || !fromEmail.trim()) return false;
  if (!current || !current.trim()) return true;
  const cur = squash(current);
  const next = squash(fromEmail);
  if (next.length <= cur.length || cur.length < 3) return false;
  if (next.includes(cur)) return true;
  // Word by word, in order: each a prefix of one of the email's words, or its abbreviation
  // ("BLR" for "Bangalore": same first letter, the rest of its letters in order).
  const words = current.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const target = fromEmail.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const shortFor = (w: string, t: string) => {
    if (t.startsWith(w)) return true;
    if (w.length < 2 || t[0] !== w[0] || /\d/.test(w)) return false;
    let k = 1;
    for (let i = 1; i < t.length && k < w.length; i++) if (t[i] === w[k]) k++;
    return k === w.length;
  };
  let j = 0;
  for (const w of words) {
    while (j < target.length && !shortFor(w, target[j])) j++;
    if (j >= target.length) return false;
    j++;
  }
  return true;
}

async function editedByYou(expenseId: string): Promise<Set<string>> {
  try {
    const rows = await getDatabase().getAllAsync<{ field_name: string }>(
      `SELECT DISTINCT field_name FROM expense_edit_history WHERE expense_id = ? AND (undone IS NULL OR undone = 0);`,
      expenseId,
    );
    return new Set(rows.map((r) => r.field_name));
  } catch {
    return new Set();
  }
}

/** The details the alert has that the transaction should get, if you agree. */
export function proposedDetails(e: ExpenseDetails, reading: AlertReading, yours: Set<string>): { field: SuggestField; old: string | null; value: string }[] {
  const sources = parseFieldSources(e.field_sources);
  const out: { field: SuggestField; old: string | null; value: string }[] = [];
  const mine = (f: string) => sources[f] === "you" || yours.has(f);
  // "00:00:00" is how Arth stores "no time" (expense-crud, balance-book).
  const noTime = !e.transaction_time || /^00:00(:00)?$/.test(e.transaction_time);
  const t = reading.time ? /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(reading.time) : null;
  const fullTime = t ? `${t[1].padStart(2, "0")}:${t[2]}:${t[3] ?? "00"}` : null;
  if (noTime && fullTime && fullTime !== "00:00:00" && !mine("transaction_time")) {
    out.push({ field: "transaction_time", old: e.transaction_time, value: fullTime });
  }
  if (reading.merchant && !mine("merchant_name") && betterMerchant(e.merchant_name, reading.merchant)) {
    out.push({ field: "merchant_name", old: e.merchant_name, value: reading.merchant.trim() });
  }
  if (!e.reference_no && reading.referenceNo && !mine("reference_no")) out.push({ field: "reference_no", old: null, value: reading.referenceNo });
  if (!e.payee_vpa && reading.payeeVpa && !mine("payee_vpa")) out.push({ field: "payee_vpa", old: null, value: reading.payeeVpa });
  return out;
}

/** Creates suggestions for a matched transaction. Returns how many are new. */
export async function suggestFromAlert(emailMessageId: string, expenseId: string, reading: AlertReading): Promise<number> {
  const db = getDatabase();
  const e = await db.getFirstAsync<ExpenseDetails>(
    `SELECT id, transaction_time, merchant_name, reference_no, payee_vpa, field_sources, status FROM expenses WHERE id = ? AND deleted_at IS NULL;`,
    expenseId,
  );
  if (!e || e.status === "rejected") return 0;
  const proposals = proposedDetails(e, reading, await editedByYou(expenseId));
  let made = 0;
  for (const p of proposals) {
    const seen = await db.getFirstAsync<{ n: number }>(
      `SELECT COUNT(*) AS n FROM email_suggestions
        WHERE target_kind = 'expense' AND target_id = ? AND field = ?
          AND (status = 'pending' OR (status IN ('skipped', 'undone') AND new_value = ?));`,
      expenseId,
      p.field,
      p.value,
    );
    if (seen?.n) continue;
    await db.runAsync(
      `INSERT INTO email_suggestions (id, email_message_id, target_kind, target_id, field, old_value, new_value, status)
       VALUES (?, ?, 'expense', ?, ?, ?, ?, 'pending');`,
      generateUUID(),
      emailMessageId,
      expenseId,
      p.field,
      p.old,
      p.value,
    );
    made++;
  }
  return made;
}

export async function getPendingSuggestions(): Promise<EmailSuggestion[]> {
  return getDatabase().getAllAsync<EmailSuggestion>(
    `SELECT s.* FROM email_suggestions s
       JOIN expenses e ON e.id = s.target_id AND s.target_kind = 'expense'
      WHERE s.status = 'pending' AND e.deleted_at IS NULL
      ORDER BY s.created_at DESC;`,
  );
}

export async function getPendingSuggestionCount(): Promise<number> {
  try {
    const r = await getDatabase().getFirstAsync<{ n: number }>(
      `SELECT COUNT(DISTINCT s.target_id) AS n FROM email_suggestions s
         JOIN expenses e ON e.id = s.target_id AND s.target_kind = 'expense'
        WHERE s.status = 'pending' AND e.deleted_at IS NULL;`,
    );
    return r?.n ?? 0;
  } catch {
    return 0;
  }
}

export async function getSuggestionsForExpense(expenseId: string): Promise<EmailSuggestion[]> {
  return getDatabase().getAllAsync<EmailSuggestion>(
    `SELECT * FROM email_suggestions WHERE target_kind = 'expense' AND target_id = ? AND status IN ('pending', 'accepted') ORDER BY created_at;`,
    expenseId,
  );
}

function sameValue(a: string | null, b: string | null): boolean {
  return (a ?? "") === (b ?? "");
}

/**
 * Accepts the given suggestions. Each is applied only if its detail still holds the old value;
 * otherwise it's marked stale. Returns how many were applied.
 */
export async function acceptSuggestions(ids: string[]): Promise<number> {
  const db = getDatabase();
  let applied = 0;
  await db.withTransactionAsync(async () => {
    for (const id of ids) {
      const s = await db.getFirstAsync<EmailSuggestion>(`SELECT * FROM email_suggestions WHERE id = ? AND status = 'pending';`, id);
      if (!s || s.target_kind !== "expense" || !FIELDS.includes(s.field)) continue;
      const e = await db.getFirstAsync<ExpenseDetails>(
        `SELECT id, transaction_time, merchant_name, reference_no, payee_vpa, field_sources, status FROM expenses WHERE id = ?;`,
        s.target_id,
      );
      const current = e ? (e[s.field] as string | null) : null;
      if (!e || !sameValue(current, s.old_value)) {
        await db.runAsync(`UPDATE email_suggestions SET status = 'stale', answered_at = datetime('now') WHERE id = ?;`, id);
        continue;
      }
      const sources = parseFieldSources(e.field_sources);
      sources[s.field] = "email";
      // The original (SMS) name is kept as the raw name, so merchant learning still sees it.
      const extra = s.field === "merchant_name" ? ", raw_merchant_name = COALESCE(raw_merchant_name, ?)" : "";
      await db.runAsync(
        `UPDATE expenses SET ${s.field} = ?, field_sources = ?, updated_at = datetime('now')${extra} WHERE id = ?;`,
        ...(extra ? [s.new_value, JSON.stringify(sources), s.old_value, s.target_id] : [s.new_value, JSON.stringify(sources), s.target_id]),
      );
      await db.runAsync(`UPDATE email_suggestions SET status = 'accepted', answered_at = datetime('now') WHERE id = ?;`, id);
      applied++;
    }
  });
  if (applied) bumpDataVersion();
  return applied;
}

export async function skipSuggestions(ids: string[]): Promise<void> {
  const db = getDatabase();
  for (const id of ids) {
    await db.runAsync(`UPDATE email_suggestions SET status = 'skipped', answered_at = datetime('now') WHERE id = ? AND status = 'pending';`, id);
  }
  bumpDataVersion();
}

/** Puts the old value back and records the detail as yours, so it isn't suggested again. */
export async function undoSuggestion(id: string): Promise<boolean> {
  const db = getDatabase();
  const s = await db.getFirstAsync<EmailSuggestion>(`SELECT * FROM email_suggestions WHERE id = ? AND status = 'accepted';`, id);
  if (!s || !FIELDS.includes(s.field)) return false;
  const e = await db.getFirstAsync<ExpenseDetails>(
    `SELECT id, transaction_time, merchant_name, reference_no, payee_vpa, field_sources, status FROM expenses WHERE id = ?;`,
    s.target_id,
  );
  if (!e) return false;
  const sources = parseFieldSources(e.field_sources);
  sources[s.field] = "you";
  await db.runAsync(`UPDATE expenses SET ${s.field} = ?, field_sources = ?, updated_at = datetime('now') WHERE id = ?;`, s.old_value, JSON.stringify(sources), s.target_id);
  await db.runAsync(`UPDATE email_suggestions SET status = 'undone', answered_at = datetime('now') WHERE id = ?;`, id);
  bumpDataVersion();
  return true;
}
