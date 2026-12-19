import { getDatabase } from "@/database";
import { DEFAULT_USER_ID } from "@/constants/app";
import { myMerchantNames } from "@/services/merchant-alias";
import { statementShares } from "@/utils/statement-view";
import { paymentTo } from "./payments";
import { getBalances, type Balance } from "./settle";
import { getActiveHousehold, getItems, getMembers } from "./store";
import type { Household, HouseholdItem, HouseholdMember } from "./types";

/**
 * The Together statement (Together rework): one list of the household's shared transactions, from
 * everyone, with what each means between me and the payer - "you owe ₹1,150", "owes you ₹930".
 */

export interface StatementRow {
  id: string;
  member: HouseholdMember;
  date: string;
  merchant: string | null;
  category: string | null;
  /** The icon and colour of the category on the phone of whoever added it. */
  look: { icon: string; color: string } | null;
  paid: number;
  /** From my side. */
  relation: { kind: "you_owe" | "owes_you" | "shared" | "personal" | "settle"; amount: number; with?: string };
  split: string | null;
  /** Who owes the payer what on a shared bill. */
  shares: { name: string; amount: number }[];
  /** My own transaction: its expense, to open it. */
  expenseId: string | null;
  /** Who added (shared) it: the one whose phone holds it, and whose expense an edit changes. */
  owner?: HouseholdMember;
  /** Shared with it, unless its owner turned that off (What you share). */
  note?: string | null;
  paymentMode?: string | null;
  /** The head changed it ("edited"), or someone asked to and the head hasn't answered ("waiting"). */
  editState?: "edited" | "waiting" | null;
}

export interface Statement {
  household: Household;
  members: HouseholdMember[];
  month: string;
  rows: StatementRow[];
  together: number;
  byMember: { member: HouseholdMember; paid: number }[];
  balances: Balance[];
}

const extraOf = (
  i: HouseholdItem,
): { icon?: string; color?: string; owes?: Record<string, number>; split?: string; shared?: number; payer?: string; payee?: string; amount?: number; paidBy?: string; note?: string | null; paymentMode?: string | null; target?: string; itemId?: string; request?: string } => {
  try {
    return i.payload_json ? JSON.parse(i.payload_json) : {};
  } catch {
    return {};
  }
};

export async function getStatement(month: string): Promise<Statement | null> {
  const h = await getActiveHousehold();
  if (!h) return null;
  const everyone = await getMembers(h.id, true);
  const byId = new Map(everyone.map((m) => [m.id, m]));
  const all = await getItems(h.id);
  const items = all.filter((i) => i.month === month);
  const me = h.my_member_id;
  const memberNames = new Map(everyone.map((m) => [m.id, m.name]));
  // Each phone shows everyone's merchants under its own names for them (Settings → Merchants).
  const myMerchant = await myMerchantNames(DEFAULT_USER_ID);
  // Edits (services/household/edits.ts): which transactions the head changed, which have a change waiting.
  const head = everyone.find((m) => m.role === "creator" && !m.removed_at);
  const answered = new Set(all.filter((i) => head && i.member_id === head.id && (i.kind === "edit_ok" || i.kind === "edit_no")).map((i) => extraOf(i).request).filter(Boolean));
  const edited = new Set(all.filter((i) => head && i.kind === "edit_ok" && i.member_id === head.id).map((i) => extraOf(i).itemId));
  const waiting = new Set(all.filter((i) => i.kind === "edit" && !answered.has(i.id)).map((i) => extraOf(i).itemId));
  // On my own expenses, what this phone applied and I haven't undone (an Undo leaves the head's item in place).
  const myEdited = new Set(
    (await getDatabase().getAllAsync<{ payload_json: string | null }>("SELECT payload_json FROM household_events WHERE household_id = ? AND type = 'edited';", h.id))
      .map((r) => { try { return JSON.parse(r.payload_json ?? "{}") as { expenseId?: string; undone?: boolean; failed?: boolean; after?: object }; } catch { return {}; } })
      .filter((p) => p.expenseId && !p.undone && !p.failed && Object.keys(p.after ?? {}).length > 0)
      .map((p) => p.expenseId as string),
  );

  const rows: StatementRow[] = [];
  const paidBy = new Map<string, number>();
  for (const i of items) {
    const member = byId.get(i.member_id);
    if (!member) continue;
    const x = extraOf(i);
    const paidTo = paymentTo(i, memberNames);
    if (paidTo) {
      // Money sent to a member: a settle-up, whatever the sender's phone filed it as.
      const payer = (x.paidBy && byId.get(x.paidBy)) || member;
      rows.push({
        id: i.id,
        member: payer,
        date: (i.date ?? "").slice(0, 10),
        merchant: `Settle-up to ${paidTo === me ? "you" : (byId.get(paidTo)?.name ?? "them")}`,
        category: null,
        look: null,
        paid: i.paid ?? 0,
        relation: { kind: "settle", amount: i.paid ?? 0 },
        split: null,
        shares: [],
        expenseId: i.member_id === me ? i.local_ref : null,
        owner: member,
        note: typeof x.note === "string" ? x.note : null,
        paymentMode: typeof x.paymentMode === "string" ? x.paymentMode : null,
        editState: waiting.has(i.id) ? "waiting" : (i.member_id === me ? !!i.local_ref && myEdited.has(i.local_ref) : edited.has(i.id)) ? "edited" : null,
      });
    } else if (i.kind === "tx") {
      const paid = i.paid ?? 0;
      // Usually the sender paid. paidBy: their split says another member did ("used Sourav's card").
      const payer = (x.paidBy && byId.get(x.paidBy)) || member;
      let relation: StatementRow["relation"];
      if (!x.shared) relation = { kind: "personal", amount: 0 };
      else if (payer.id !== member.id) {
        const owed = x.owes?.[member.id] ?? 0;
        relation =
          payer.id === me
            ? { kind: "owes_you", amount: owed, with: member.name }
            : member.id === me
              ? { kind: "you_owe", amount: owed, with: payer.name }
              : { kind: "shared", amount: 0 };
      }
      else if (i.member_id === me) {
        const owed = Object.entries(x.owes ?? {});
        const sum = owed.reduce((s, [, v]) => s + v, 0);
        relation =
          sum > 0
            ? { kind: "owes_you", amount: sum, with: owed.length === 1 ? byId.get(owed[0][0])?.name : `${owed.length} people` }
            : { kind: "shared", amount: 0 };
      } else {
        const mine = x.owes?.[me] ?? 0;
        relation = mine > 0 ? { kind: "you_owe", amount: mine, with: member.name } : { kind: "shared", amount: 0 };
      }
      if (x.shared) paidBy.set(payer.id, (paidBy.get(payer.id) ?? 0) + paid);
      rows.push({
        id: i.id,
        member: payer,
        date: (i.date ?? "").slice(0, 10),
        merchant: myMerchant(i.merchant),
        category: i.category_name,
        look: typeof x.icon === "string" && typeof x.color === "string" && /^#[0-9a-f]{6}$/i.test(x.color) ? { icon: x.icon, color: x.color } : null,
        paid,
        relation,
        split: (x.split as string) ?? null,
        shares: x.shared ? statementShares(x.owes, (id) => byId.get(id)?.name, me) : [],
        expenseId: i.member_id === me ? i.local_ref : null,
        owner: member,
        note: typeof x.note === "string" ? x.note : null,
        paymentMode: typeof x.paymentMode === "string" ? x.paymentMode : null,
        editState: waiting.has(i.id) ? "waiting" : (i.member_id === me ? !!i.local_ref && myEdited.has(i.local_ref) : edited.has(i.id)) ? "edited" : null,
      });
    } else if (i.kind === "settle") {
      const payer = byId.get(x.payer ?? "");
      const payee = byId.get(x.payee ?? "");
      if (!payer || !payee) continue;
      rows.push({
        id: i.id,
        member: payer,
        date: (i.date ?? "").slice(0, 10),
        merchant: `Settle-up to ${payee.id === me ? "you" : payee.name}`,
        category: null,
        look: null,
        paid: x.amount ?? i.paid ?? 0,
        relation: { kind: "settle", amount: x.amount ?? 0 },
        split: null,
        shares: [],
        expenseId: null,
      });
    }
  }
  rows.sort((a, b) => (a.date === b.date ? a.id.localeCompare(b.id) : b.date.localeCompare(a.date)));
  const members = everyone.filter((m) => !m.removed_at);
  return {
    household: h,
    members,
    month,
    rows,
    together: [...paidBy.values()].reduce((s, v) => s + v, 0),
    byMember: members.map((m) => ({ member: m, paid: paidBy.get(m.id) ?? 0 })),
    balances: await getBalances(h),
  };
}
