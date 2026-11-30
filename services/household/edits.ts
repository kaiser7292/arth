import { DEFAULT_USER_ID } from "@/constants/app";
import { getDatabase } from "@/database";
import { getCategories } from "@/services/category";
import { FOLLOW_CATEGORY_SQL } from "@/services/expense-defaults";
import { recordEdits } from "@/services/expense-edit-history";
import { getPaymentModes } from "@/services/payment-mode";
import { bumpDataVersion } from "@/services/settings";
import { logger } from "@/utils/logger";
import { generateUUID } from "@/utils/uuid";
import { addEvent, enqueue, getActiveHousehold, getCategoryMap, getHouseholdCategories, getItems, getMembers, upsertItem } from "./store";
import { requestSync } from "./sync";
import type { Household, HouseholdItem, SharedItem } from "./types";

/**
 * Correcting a household member's expense (owner, Nov 2026).
 *
 * Each phone only ever writes its own records (docs/HOUSEHOLD_PHASE1_DESIGN.md §3.1), so nobody
 * changes someone else's expense directly. Instead, signed shared items ask the owner's phone to:
 *
 *   edit     a member (not the head) asks for a change to someone else's expense. Waits for the head.
 *   edit_ok  the head's change: made directly, or approving an "edit". The owner's phone applies it
 *            to its own expense, as if the owner had made it, and the corrected expense is shared again.
 *   edit_no  the head declined an "edit".
 *
 * Only edit_ok items written by the household's creator (the head) are ever applied. Items are
 * stored under the member whose signature was checked (apply.ts), so that can't be forged. What can
 * change: category, merchant, note (the expense's description) and payment mode. A category or
 * payment mode is only applied when it matches one on the owner's phone exactly (or the household
 * category it maps to); otherwise that field is left as it was. The owner's phone keeps what each
 * field was, so the change can be undone from the activity list.
 */

export interface EditChanges {
  category?: string | null;
  merchant?: string | null;
  note?: string | null;
  paymentMode?: string | null;
}

interface EditExtra {
  target: string;
  itemId: string;
  changes: EditChanges;
  /** When the change was made (ms), so changes apply in the order they were made. */
  at?: number;
  /** edit_ok approving a request: the request's id. edit_no: the request it answers. */
  request?: string;
  /** Shown with a request: what the expense was when it was asked (merchant, amount, date). */
  label?: string;
}

const MAX_LEN: Record<keyof EditChanges, number> = { category: 60, merchant: 80, note: 300, paymentMode: 60 };

const extraOf = <T,>(i: { payload_json: string | null }): T => {
  try {
    return (i.payload_json ? JSON.parse(i.payload_json) : {}) as T;
  } catch {
    return {} as T;
  }
};

export const isHead = (h: Household) => h.role === "creator";

/** Saves one of my items here and queues it for the others. */
async function shareOwnItem(h: Household, item: SharedItem): Promise<void> {
  const db = getDatabase();
  await db.withTransactionAsync(async () => {
    await upsertItem(h.id, h.my_member_id, item, null);
    await enqueue(h.id, [{ kind: "items.upsert", items: [item] }]);
  });
  bumpDataVersion();
  requestSync(500);
}

/**
 * Only text, trimmed and capped, for the four fields. Used on what this phone sends and again on
 * what it receives: a request comes from another phone and is not trusted to be well formed.
 */
export function cleanChanges(c: unknown): EditChanges {
  const out: EditChanges = {};
  if (!c || typeof c !== "object") return out;
  for (const k of ["category", "merchant", "note", "paymentMode"] as const) {
    const v = (c as Record<string, unknown>)[k];
    if (v === null) out[k] = null;
    else if (typeof v === "string") out[k] = v.trim().slice(0, MAX_LEN[k]) || null;
  }
  return out;
}

/**
 * Change another member's expense (the head: applied on their phone) or ask the head to (anyone
 * else). `itemId` is the shared transaction's id, `target` the member who added it.
 */
export async function editHouseholdExpense(target: string, itemId: string, changes: EditChanges, label?: string): Promise<"applied" | "requested"> {
  const h = await getActiveHousehold();
  if (!h) throw new Error("You're not in a household");
  const c = cleanChanges(changes);
  if (Object.keys(c).length === 0) throw new Error("Nothing changed");
  const extra: EditExtra = { target, itemId, changes: c, at: Date.now(), label: label?.slice(0, 120) };
  if (isHead(h)) {
    await shareOwnItem(h, { id: `edit_ok:${generateUUID()}`, kind: "edit_ok", extra: { ...extra } });
    if (target === h.my_member_id) await applyIncomingEdits();
    return "applied";
  }
  await shareOwnItem(h, { id: `edit:${generateUUID()}`, kind: "edit", extra: { ...extra } });
  return "requested";
}

export interface EditRequest {
  id: string;
  from: string;
  fromName: string;
  target: string;
  targetName: string;
  itemId: string;
  label: string | null;
  changes: EditChanges;
  at: string;
}

/** Requests waiting for the head: made by others, not yet approved or declined. */
export async function getEditRequests(): Promise<EditRequest[]> {
  const h = await getActiveHousehold();
  if (!h || !isHead(h)) return [];
  const [items, members] = await Promise.all([getItems(h.id), getMembers(h.id)]);
  const txs = new Map(items.filter((i) => i.kind === "tx").map((i) => [i.id, i]));
  const answered = new Set(
    items
      .filter((i) => i.member_id === h.my_member_id && (i.kind === "edit_ok" || i.kind === "edit_no"))
      .map((i) => extraOf<EditExtra>(i).request)
      .filter(Boolean),
  );
  const name = (id: string) => (id === h.my_member_id ? "You" : (members.find((m) => m.id === id)?.name ?? "Someone"));
  return items
    .filter((i) => i.kind === "edit" && i.member_id !== h.my_member_id && !answered.has(i.id))
    .map((i) => {
      const x = extraOf<EditExtra>(i);
      return {
        id: i.id,
        from: i.member_id,
        fromName: name(i.member_id),
        target: String(x.target ?? ""),
        targetName: name(String(x.target ?? "")),
        itemId: String(x.itemId ?? ""),
        label: labelOf(txs.get(String(x.itemId ?? ""))),
        changes: cleanChanges(x.changes),
        at: i.updated_at,
        exists: txs.get(String(x.itemId ?? ""))?.member_id === x.target,
      };
    })
    .filter((r) => r.exists && r.target && r.itemId && Object.keys(r.changes).length > 0)
    .map(({ exists: _, ...r }) => r)
    .sort((a, b) => a.at.localeCompare(b.at));
}

export async function approveEditRequest(r: EditRequest): Promise<void> {
  const h = await getActiveHousehold();
  if (!h || !isHead(h)) throw new Error("Only the head of the household can approve changes");
  const extra: EditExtra = { target: r.target, itemId: r.itemId, changes: cleanChanges(r.changes), at: Date.now(), request: r.id, label: r.label ?? undefined };
  await shareOwnItem(h, { id: `edit_ok:${generateUUID()}`, kind: "edit_ok", extra: { ...extra } });
  if (r.target === h.my_member_id) await applyIncomingEdits();
}

export async function declineEditRequest(r: EditRequest): Promise<void> {
  const h = await getActiveHousehold();
  if (!h || !isHead(h)) throw new Error("Only the head of the household can decline changes");
  const extra: EditExtra = { target: r.target, itemId: r.itemId, changes: {}, at: Date.now(), request: r.id };
  await shareOwnItem(h, { id: `edit_no:${generateUUID()}`, kind: "edit_no", extra: { ...extra } });
}

type ExpenseFields = { category_id: string | null; merchant_name: string | null; description: string | null; payment_mode_id: string | null };

interface EditedEvent {
  editId: string;
  expenseId: string;
  by: string;
  label: string | null;
  before: Partial<ExpenseFields>;
  after: Partial<ExpenseFields>;
  /** The change couldn't be read or applied: remembered so it isn't retried for ever. */
  failed?: boolean;
  undone?: boolean;
}

/** The owner's category for a name: the one mapped to that household category, else the same name. Never a guess. */
async function localCategoryFor(h: Household, name: string): Promise<string | null> {
  const [hcats, map, mine] = await Promise.all([getHouseholdCategories(h.id), getCategoryMap(h.id), getCategories(DEFAULT_USER_ID)]);
  const key = name.trim().toLowerCase();
  const hcat = hcats.find((c) => c.name.toLowerCase() === key);
  if (hcat) {
    for (const [localId, hid] of map) if (hid === hcat.id && mine.some((c) => c.id === localId)) return localId;
  }
  return mine.find((c) => c.name.toLowerCase() === key)?.id ?? null;
}

/** The owner's payment mode with exactly that name. Never a guess: "SBI Credit Card" is not "HDFC Credit Card". */
async function localPaymentModeFor(name: string): Promise<string | null> {
  const key = name.trim().toLowerCase();
  return (await getPaymentModes(DEFAULT_USER_ID)).find((m) => m.name.toLowerCase() === key)?.id ?? null;
}

/**
 * Writes the fields straight to the expense and its edit history. Not through updateExpense: that
 * also teaches merchant names from SMS, and one correction by the head shouldn't change how every
 * future message from that merchant is named on this phone.
 */
async function writeFields(expenseId: string, before: ExpenseFields, patch: Partial<ExpenseFields>): Promise<void> {
  const keys = Object.keys(patch) as (keyof ExpenseFields)[];
  if (keys.length === 0) return;
  const db = getDatabase();
  // A new category also brings its needs/wants setting, as in updateExpense (FOLLOW_CATEGORY_SQL).
  const follow = patch.category_id ? `, ${FOLLOW_CATEGORY_SQL}` : "";
  await db.runAsync(
    `UPDATE expenses SET ${keys.map((k) => `${k} = ?`).join(", ")}${follow}, updated_at = datetime('now') WHERE id = ?;`,
    ...keys.map((k) => patch[k] ?? null),
    ...(patch.category_id ? [patch.category_id] : []),
    expenseId,
  );
  await recordEdits(expenseId, Object.fromEntries(keys.map((k) => [k, { old: before[k] ?? null, new: patch[k] ?? null }])));
}

let applying: Promise<number> | null = null;

/**
 * On the owner's phone: apply the head's changes to my expenses that haven't been applied yet.
 * Idempotent: each change is applied once (remembered in the activity list), whatever the order or
 * how often it arrives; one that can't be applied is remembered as failed and never blocks the rest.
 * Returns how many expenses changed. One run at a time.
 */
export function applyIncomingEdits(): Promise<number> {
  if (!applying) {
    applying = applyIncomingEditsNow().finally(() => {
      applying = null;
    });
  }
  return applying;
}

async function applyIncomingEditsNow(): Promise<number> {
  const h = await getActiveHousehold();
  if (!h) return 0;
  const db = getDatabase();
  const [items, members, done] = await Promise.all([
    getItems(h.id),
    getMembers(h.id),
    db.getAllAsync<{ payload_json: string | null }>("SELECT payload_json FROM household_events WHERE household_id = ? AND type = 'edited';", h.id),
  ]);
  const head = members.find((m) => m.role === "creator" && !m.removed_at);
  if (!head) return 0;
  const applied = new Set(done.map((e) => extraOf<EditedEvent>(e).editId));
  const mine = new Map(items.filter((i) => i.member_id === h.my_member_id && i.kind === "tx" && i.local_ref).map((i) => [i.id, i.local_ref as string]));
  // In the order the head made them, so a later correction of the same field wins.
  const edits = items
    .filter((i) => i.kind === "edit_ok" && i.member_id === head.id && !applied.has(i.id))
    .map((i) => ({ i, x: extraOf<EditExtra>(i) }))
    .filter(({ x }) => x.target === h.my_member_id)
    .sort((a, b) => (Number(a.x.at) || 0) - (Number(b.x.at) || 0) || a.i.updated_at.localeCompare(b.i.updated_at));
  let changed = 0;
  for (const { i: e, x } of edits) {
    const expenseId = mine.get(String(x.itemId ?? ""));
    if (!expenseId) continue; // not shared from here any more, or not arrived yet
    try {
      const before = await db.getFirstAsync<ExpenseFields>(
        "SELECT category_id, merchant_name, description, payment_mode_id FROM expenses WHERE id = ? AND deleted_at IS NULL;",
        expenseId,
      );
      if (!before) continue;
      const c = cleanChanges(x.changes);
      const patch: Partial<ExpenseFields> = {};
      if (c.merchant !== undefined) patch.merchant_name = c.merchant;
      if (c.note !== undefined) patch.description = c.note;
      if (c.category) {
        const id = await localCategoryFor(h, c.category);
        if (id) patch.category_id = id;
      }
      if (c.paymentMode) {
        const id = await localPaymentModeFor(c.paymentMode);
        if (id) patch.payment_mode_id = id;
      }
      const prev: Partial<ExpenseFields> = {};
      for (const k of Object.keys(patch) as (keyof ExpenseFields)[]) prev[k] = before[k];
      if (Object.keys(patch).length > 0) {
        await writeFields(expenseId, before, patch);
        changed++;
      }
      await addEvent(h.id, head.id, "edited", { editId: e.id, expenseId, by: head.id, label: typeof x.label === "string" ? x.label : null, before: prev, after: patch } satisfies EditedEvent);
    } catch (err) {
      logger.warn("Household: a change from the head couldn't be applied (skipped):", err);
      await addEvent(h.id, head.id, "edited", { editId: e.id, expenseId, by: head.id, label: null, before: {}, after: {}, failed: true } satisfies EditedEvent).catch(() => {});
    }
  }
  if (changed > 0) {
    bumpDataVersion();
    requestSync(2000); // share the corrected expenses
  }
  return changed;
}

/** Put an expense back the way it was before the head's change (from the activity list). */
/** True when it was put back; false when there was nothing to undo (already undone, or the expense is gone). */
export async function undoHouseholdEdit(eventId: string): Promise<boolean> {
  const h = await getActiveHousehold();
  if (!h) return false;
  const db = getDatabase();
  const ev = await db.getFirstAsync<{ payload_json: string | null }>("SELECT payload_json FROM household_events WHERE id = ? AND type = 'edited';", eventId);
  if (!ev?.payload_json) return false;
  const p = JSON.parse(ev.payload_json) as EditedEvent;
  if (p.undone || p.failed || Object.keys(p.before ?? {}).length === 0) return false;
  const now = await db.getFirstAsync<ExpenseFields>(
    "SELECT category_id, merchant_name, description, payment_mode_id FROM expenses WHERE id = ? AND deleted_at IS NULL;",
    p.expenseId,
  );
  if (!now) return false;
  // Only fields still as this change left them: a later change to the same field stays.
  const back: Partial<ExpenseFields> = {};
  for (const k of Object.keys(p.before) as (keyof ExpenseFields)[]) if ((now[k] ?? null) === (p.after?.[k] ?? null)) back[k] = p.before[k];
  await writeFields(p.expenseId, now, back);
  await db.runAsync("UPDATE household_events SET payload_json = ? WHERE id = ?;", JSON.stringify({ ...p, undone: true }), eventId);
  bumpDataVersion();
  requestSync(2000);
  return true;
}

export interface EditForm {
  isHead: boolean;
  headName: string;
  ownerId: string;
  ownerName: string;
  label: string;
  current: { category: string | null; merchant: string | null; note: string | null; paymentMode: string | null };
  /** The household's categories, then the owner's own names seen on what they share. */
  categories: string[];
  /** The owner's payment modes, as seen on what they share. */
  paymentModes: string[];
  /** The owner shares notes and payment mode. When they don't, the page hides those, so a change can't overwrite a note nobody can see. */
  notesShared: boolean;
}

/** "Swiggy · ₹450 · 2026-11-20", from the shared item itself (never from what a request says). */
function labelOf(item: HouseholdItem | undefined): string | null {
  if (!item) return null;
  const amount = item.paid != null ? `₹${Math.round(item.paid).toLocaleString("en-IN")}` : "";
  return [item.merchant ?? item.category_name ?? "Shared", amount, item.date?.slice(0, 10)].filter(Boolean).join(" · ");
}

/** What the edit page shows for one shared transaction. Null when it isn't (or is no longer) shared. */
export async function getEditForm(itemId: string): Promise<EditForm | null> {
  const h = await getActiveHousehold();
  if (!h) return null;
  const [items, members, hcats] = await Promise.all([getItems(h.id), getMembers(h.id), getHouseholdCategories(h.id)]);
  const item = items.find((i) => i.id === itemId && i.kind === "tx");
  if (!item) return null;
  const owner = members.find((m) => m.id === item.member_id);
  const head = members.find((m) => m.role === "creator" && !m.removed_at);
  const x = extraOf<{ note?: unknown; paymentMode?: unknown; ownCategory?: unknown }>(item);
  const theirs = items.filter((i) => i.member_id === item.member_id && i.kind === "tx").map((i) => extraOf<{ ownCategory?: unknown; paymentMode?: unknown }>(i));
  const uniq = (xs: unknown[]) => [...new Set(xs.filter((v): v is string => typeof v === "string" && v.trim() !== ""))];
  return {
    isHead: isHead(h),
    headName: head ? (head.id === h.my_member_id ? "You" : head.name) : "the head",
    ownerId: item.member_id,
    ownerName: owner ? (owner.id === h.my_member_id ? "You" : owner.name) : "Someone",
    label: labelOf(item) ?? "Shared",
    current: {
      category: item.category_name,
      merchant: item.merchant,
      note: typeof x.note === "string" ? x.note : null,
      paymentMode: typeof x.paymentMode === "string" ? x.paymentMode : null,
    },
    categories: uniq([...hcats.map((c) => c.name), ...theirs.map((t) => t.ownCategory)]),
    paymentModes: uniq(theirs.map((t) => t.paymentMode)),
    notesShared: "note" in x,
  };
}

export interface ChangeToMyExpense {
  eventId: string;
  byName: string;
  label: string | null;
  /** What changed, in words: "Category, Note". */
  fields: string;
  at: string;
  undone: boolean;
}

const FIELD_WORDS: Record<keyof ExpenseFields, string> = { category_id: "Category", merchant_name: "Merchant", description: "Note", payment_mode_id: "Payment mode" };

/** The head's recent changes to my expenses, newest first (for the activity list, with Undo). */
export async function getChangesToMyExpenses(limit = 10): Promise<ChangeToMyExpense[]> {
  const h = await getActiveHousehold();
  if (!h) return [];
  const db = getDatabase();
  const [rows, members] = await Promise.all([
    db.getAllAsync<{ id: string; member_id: string | null; payload_json: string | null; at: string }>(
      "SELECT id, member_id, payload_json, at FROM household_events WHERE household_id = ? AND type = 'edited' ORDER BY at DESC LIMIT ?;",
      h.id,
      limit * 2,
    ),
    getMembers(h.id, true),
  ]);
  return rows
    .map((r) => ({ r, p: extraOf<EditedEvent>(r) }))
    .filter(({ p }) => !p.failed && Object.keys(p.after ?? {}).length > 0)
    .slice(0, limit)
    .map(({ r, p }) => ({
      eventId: r.id,
      byName: r.member_id === h.my_member_id ? "You" : members.find((m) => m.id === r.member_id)?.name ?? "The head",
      label: p.label,
      fields: (Object.keys(p.after) as (keyof ExpenseFields)[]).map((k) => FIELD_WORDS[k]).join(", "),
      at: r.at,
      undone: !!p.undone,
    }));
}
