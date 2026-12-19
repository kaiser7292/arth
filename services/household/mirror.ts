import { getDatabase } from "@/database";
import { DEFAULT_USER_ID } from "@/constants/app";
import { myMerchantNames } from "@/services/merchant-alias";
import { permanentlyDeleteExpense } from "@/services/expense-crud";
import { hisaabExcludeDeletedLinkSql } from "@/services/hisaab";
import { generateUUID } from "@/utils/uuid";
import { mayNameMember, paymentTo } from "./payments";
import { autoFilePaidBills, followOwed, paidByMe, unlinkEntry } from "./paid-bills";
import { getMemberLinks } from "./shares";
import { bestCategoryMatch, categoryWords, getCategoryMap, getHouseholdCategories, getItems, getMembers } from "./store";
import { getTheirCategoryMap } from "./their-categories";
import type { Household, HouseholdItem } from "./types";

/**
 * What this phone writes by itself from what the others shared, so both phones tell the same story
 * (Together rework):
 *
 *   their shared bill, my part   → Hisaab: "credit" on them (they paid for me), and an expense for my
 *                                  share ("Paid by Aastha"), so my budget counts what I consumed
 *   their settle-up to me        → Hisaab: "settlement" on them (they paid me back)
 *   their bill that I paid       → Hisaab: "debit" on them (they owe me), filed against my own
 *     (paidBy = me)                transaction or account by paid-bills.ts
 *
 * The mirror image of each happens on their phone from what I share (my split's "debit" entries,
 * my settle-up's "debit"). Every row written here carries household_ref "<household>:<item>" and is
 * owned by this function: it's updated when the item changes and removed when the item goes.
 */

const ref = (hh: string, itemId: string) => `${hh}:${itemId}`;
const round2 = (n: number) => Math.round(n * 100) / 100;

/** "Settlement from Aastha — rent" written on their phone → "Settle-up · rent" on mine. */
function settleUpWording(description: string | null | undefined): string | null {
  const m = description?.trim().match(/^Settlement (?:from|to) (.+?)(?: — (.+))?$/);
  if (!m) return null;
  const rest = m[2]?.trim();
  return rest && rest !== m[1].trim() ? `Settle-up · ${rest}` : "Settle-up";
}

const DAY_MS = 86_400_000;
/** How far apart two records of one payment can be dated. */
const SAME_PAYMENT_DAYS = 3;

interface Extra {
  owes?: Record<string, number>;
  payer?: string;
  payee?: string;
  amount?: number;
  split?: string;
  to?: string;
  type?: string;
  description?: string | null;
  merchant?: string | null;
  category?: string | null;
  paidBy?: string;
  time?: string | null;
  ownCategory?: string | null;
}

const extraOf = (i: HouseholdItem): Extra => {
  try {
    return i.payload_json ? (JSON.parse(i.payload_json) as Extra) : {};
  } catch {
    return {};
  }
};

/** Their category (a household category name, or their own) → one of mine. */
async function categoryResolver(h: Household, userId: string): Promise<(...names: (string | null | undefined)[]) => string | null> {
  const db = getDatabase();
  const hcats = await getHouseholdCategories(h.id);
  const map = await getCategoryMap(h.id);
  const mine = await db.getAllAsync<{ id: string; name: string }>(
    "SELECT id, name FROM categories WHERE user_id = ? AND is_active = 1 ORDER BY sort_order;",
    userId,
  );
  // Loose: same name, a word in common, or the same kind of spending.
  const byName = (name: string) => bestCategoryMatch(name, mine)?.id ?? null;
  const key = (s: string) => categoryWords(s).join("");
  const theirs = await getTheirCategoryMap(h.id);
  return (...names) => {
    // My own choice for their category comes first ("Pets" → my "Family").
    for (const name of names) {
      const chosen = name ? theirs.get(name.toLowerCase()) : undefined;
      if (chosen && mine.some((c) => c.id === chosen)) return chosen;
    }
    for (const name of names) {
      if (!name) continue;
      const hc = hcats.find((c) => key(c.name) === key(name));
      if (hc) {
        const local = [...map.entries()].find(([, v]) => v === hc.id)?.[0];
        if (local) return local;
      }
      const found = byName(name);
      if (found) return found;
    }
    return null;
  };
}

interface DesiredEntry {
  ref: string;
  personId: string;
  type: "credit" | "debit" | "settlement";
  amount: number;
  date: string;
  description: string;
  merchant: string | null;
  categoryName: string | null;
  /** The merchant as their phone named it (merchant is my name for it). */
  sentMerchant?: string | null;
  /** Money that changed hands between us (a settle-up), which either phone may have recorded too. */
  payment?: boolean;
}

interface DesiredExpense {
  ref: string;
  /** My share. */
  amount: number;
  /** The whole bill they paid: stored as the split's original amount, so Arth shows it as split. */
  bill: number;
  date: string;
  time: string;
  merchant: string | null;
  /** The merchant as their phone named it (merchant is my name for it). */
  sentMerchant: string | null;
  categoryName: string | null;
  ownCategory: string | null;
  description: string;
}

/** Brings the rows this phone keeps from the others' shared items in line with those items. */
export async function reconcileMirrors(h: Household, userId: string = DEFAULT_USER_ID): Promise<boolean> {
  const db = getDatabase();
  const links = await getMemberLinks(h.id);
  const names = new Map((await getMembers(h.id, true)).map((m) => [m.id, m.name]));
  const myName = names.get(h.my_member_id) ?? null;
  const items = (await getItems(h.id)).filter((i) => i.member_id !== h.my_member_id);
  // Their merchant, under my name for it: each phone shows a shared bill its own way.
  const myMerchant = await myMerchantNames(userId);

  const entries: DesiredEntry[] = [];
  const expenses: DesiredExpense[] = [];
  for (const i of items) {
    const personId = links.get(i.member_id);
    if (!personId) continue; // not linked to a Hisaab person yet
    const x = extraOf(i);
    const who = names.get(i.member_id) ?? "them";
    const date = (i.date ?? i.updated_at).slice(0, 10);
    const paid = paidByMe(h, i);
    if (paid) {
      // Their bill, but the money was mine: they owe me their part. No "Paid by" expense - the
      // spend is on my account already, or I'll say which (paid-bills.ts).
      const merchant = myMerchant(i.merchant);
      const what = merchant || i.category_name || "Shared";
      entries.push({ ref: ref(h.id, i.id), personId, type: "debit", amount: paid.owed, date, description: what, merchant, categoryName: i.category_name, sentMerchant: i.merchant });
    } else if (i.kind === "tx" && x.paidBy) {
      continue; // paid by a third member: between those two
    } else if (i.kind === "tx") {
      const mine = round2(x.owes?.[h.my_member_id] ?? 0);
      if (mine <= 0) continue;
      const note = typeof x.description === "string" && x.description.trim() ? x.description.trim() : null;
      if (paymentTo(i, names) === h.my_member_id) {
        // Money they sent me, put down as a bill on me in full: they paid me back. Not my spending.
        entries.push({
          ref: ref(h.id, i.id),
          personId,
          type: "settlement",
          amount: mine,
          date,
          description: note ? `Settle-up · ${note}` : "Settle-up",
          merchant: null,
          categoryName: null,
          payment: true,
        });
        continue;
      }
      const merchant = myMerchant(i.merchant);
      const what = merchant || i.category_name || "Shared";
      // The ledger is already theirs and shows the amount: the description is just what it was for.
      entries.push({ ref: ref(h.id, i.id), personId, type: "credit", amount: mine, date, description: what, merchant, categoryName: i.category_name, sentMerchant: i.merchant });
      const bill = round2(i.paid ?? mine);
      expenses.push({
        ref: ref(h.id, i.id),
        amount: mine,
        bill: Math.max(bill, mine),
        date,
        time: typeof x.time === "string" && /^\d{2}:\d{2}/.test(x.time) ? x.time : "00:00:00",
        merchant,
        sentMerchant: i.merchant,
        categoryName: i.category_name,
        ownCategory: typeof x.ownCategory === "string" ? x.ownCategory : null,
        description: note ? `${note} · paid by ${who}` : `Paid by ${who}`,
      });
    } else if (i.kind === "ledger" && x.to === h.my_member_id && (x.amount ?? 0) > 0) {
      // Their Hisaab with me, turned round: what they lent me I borrowed, and so on.
      //   their debit (they gave / I owe them)      → my credit
      //   their credit (I gave / they owe me)       → my debit
      //   their settlement (I paid them back)       → my debit
      const type = x.type === "debit" ? "credit" : "debit";
      const what =
        (x.type === "settlement" ? settleUpWording(x.description) : null) ||
        x.description?.trim() ||
        x.merchant?.trim() ||
        (x.type === "settlement" ? "Settle-up" : x.category?.trim() || "Entry");
      entries.push({
        ref: ref(h.id, i.id),
        personId,
        type,
        amount: round2(x.amount as number),
        date,
        description: what,
        merchant: myMerchant(x.merchant ?? null),
        categoryName: x.category ?? null,
        // A settle-up, or money they gave me by hand (no bill behind it).
        // "Settle-up…": one they put in their account from my copy; the bank's merchant may be a UPI id.
        payment:
          x.type === "settlement" ||
          (x.type === "debit" && (!x.merchant || mayNameMember(x.merchant, myName) || (x.description ?? "").startsWith("Settle-up"))),
      });
    } else if (i.kind === "settle" && (x.amount ?? 0) > 0) {
      const amount = round2(x.amount as number);
      if (x.payee === h.my_member_id && x.payer === i.member_id) {
        // They paid me back.
        entries.push({ ref: ref(h.id, i.id), personId, type: "settlement", amount, date, description: "Settle-up", merchant: null, categoryName: null, payment: true });
      } else if (x.payer === h.my_member_id && x.payee === i.member_id) {
        // They recorded that I paid them.
        entries.push({ ref: ref(h.id, i.id), personId, type: "debit", amount, date, description: "Settle-up", merchant: null, categoryName: null, payment: true });
      }
    }
  }

  // One payment, recorded on both phones (she put down the transfer, I put down the money coming
  // in): count mine and leave theirs out, or the Hisaab moves twice.
  const counted = await withoutPaymentsIRecorded(entries, links, names);

  let changed = false;
  const like = `${h.id}:%`;
  const resolve = await categoryResolver(h, userId);

  // Hisaab entries
  const haveEntries = await db.getAllAsync<{
    id: string;
    household_ref: string;
    hisaab_person_id: string;
    type: string;
    amount: number;
    date: string;
    description: string | null;
    merchant_name: string | null;
    category_id: string | null;
  }>(
    "SELECT id, household_ref, hisaab_person_id, type, amount, date, description, merchant_name, category_id FROM hisaab_entries WHERE household_ref LIKE ?;",
    like,
  );
  const entryByRef = new Map(haveEntries.map((e) => [e.household_ref, e]));
  for (const d of counted) {
    const have = entryByRef.get(d.ref);
    if (!have) {
      await db.runAsync(
        `INSERT INTO hisaab_entries (id, hisaab_person_id, amount, description, date, type, merchant_name, category_id, settlement_source, household_ref, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'created', ?, ?);`,
        generateUUID(),
        d.personId,
        d.amount,
        d.description,
        d.date,
        d.type,
        d.merchant,
        d.categoryName ? resolve(d.categoryName) : null,
        d.ref,
        new Date().toISOString(),
      );
      changed = true;
    } else if (
      have.amount !== d.amount ||
      have.date !== d.date ||
      have.type !== d.type ||
      have.hisaab_person_id !== d.personId ||
      have.description !== d.description ||
      have.merchant_name !== d.merchant ||
      (!have.category_id && !!d.categoryName && !!resolve(d.categoryName))
    ) {
      // The category is filled in when it had none; one you changed is left alone.
      await db.runAsync(
        `UPDATE hisaab_entries SET hisaab_person_id = ?, amount = ?, date = ?, type = ?, description = ?, merchant_name = ?,
           category_id = COALESCE(category_id, ?), updated_at = datetime('now') WHERE id = ?;`,
        d.personId,
        d.amount,
        d.date,
        d.type,
        d.description,
        d.merchant,
        d.categoryName ? resolve(d.categoryName) : null,
        have.id,
      );
      if (have.type !== d.type) await unlinkEntry(have.id);
      else if (have.amount !== d.amount) await followOwed(have.id, d.amount);
      changed = true;
    }
  }
  const wantEntry = new Set(counted.map((e) => e.ref));
  for (const e of haveEntries) {
    if (!wantEntry.has(e.household_ref)) {
      await unlinkEntry(e.id);
      await db.runAsync("DELETE FROM hisaab_entries WHERE id = ?;", e.id);
      changed = true;
    }
  }

  // My share of their bills, in my budget
  const haveExpenses = await db.getAllAsync<{
    id: string;
    household_ref: string;
    amount: number;
    split_original_amount: number | null;
    category_id: string | null;
    date: string;
    transaction_time: string | null;
    merchant_name: string | null;
    description: string | null;
  }>(
    "SELECT id, household_ref, amount, split_original_amount, category_id, date, transaction_time, merchant_name, description FROM expenses WHERE household_ref LIKE ?;",
    like,
  );
  const expenseByRef = new Map(haveExpenses.map((e) => [e.household_ref, e]));
  for (const d of expenses) {
    const have = expenseByRef.get(d.ref);
    if (!have) {
      await db.runAsync(
        `INSERT INTO expenses (id, user_id, amount, split_original_amount, split_pct, description, category_id, date, transaction_time,
           source, status, nature, merchant_name, raw_merchant_name, household_ref, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'manual', 'approved', 'realized', ?, ?, ?, datetime('now'), datetime('now'));`,
        generateUUID(),
        userId,
        d.amount,
        d.bill > d.amount ? d.bill : null,
        d.bill > d.amount ? Math.round((d.amount / d.bill) * 100) : null,
        d.description,
        resolve(d.categoryName, d.ownCategory),
        d.date,
        d.time,
        d.merchant,
        d.sentMerchant,
        d.ref,
      );
      changed = true;
    } else if (
      have.amount !== d.amount ||
      (have.split_original_amount ?? have.amount) !== d.bill ||
      have.date.slice(0, 10) !== d.date ||
      (have.transaction_time ?? "00:00:00") !== d.time ||
      have.merchant_name !== d.merchant ||
      have.description !== d.description
    ) {
      // The category is left as it is: you may have changed it.
      await db.runAsync(
        `UPDATE expenses SET amount = ?, split_original_amount = ?, split_pct = ?, date = ?, transaction_time = ?, merchant_name = ?,
           raw_merchant_name = ?, description = ?, updated_at = datetime('now') WHERE id = ?;`,
        d.amount,
        d.bill > d.amount ? d.bill : null,
        d.bill > d.amount ? Math.round((d.amount / d.bill) * 100) : null,
        d.date,
        d.time,
        d.merchant,
        d.sentMerchant,
        d.description,
        have.id,
      );
      changed = true;
    }
  }
  // Category: fill it in when it had none, and follow my choice for their category when I make one
  // ("map Pets to Family" re-files the bills that already came in). Otherwise leave yours alone.
  const chosen = await getTheirCategoryMap(h.id);
  for (const d of expenses) {
    const have = expenseByRef.get(d.ref);
    if (!have) continue;
    const explicit = [d.categoryName, d.ownCategory].some((n) => !!n && chosen.has(n.toLowerCase()));
    if (have.category_id && !explicit) continue;
    const want = resolve(d.categoryName, d.ownCategory);
    if (want && want !== have.category_id) {
      await db.runAsync("UPDATE expenses SET category_id = ?, updated_at = datetime('now') WHERE id = ?;", want, have.id);
      changed = true;
    }
  }

  const wantExpense = new Set(expenses.map((e) => e.ref));
  for (const e of haveExpenses) {
    if (!wantExpense.has(e.household_ref)) {
      await permanentlyDeleteExpense(e.id);
      changed = true;
    }
  }

  // Bills they say I paid: file each against my own transaction when it can only be one.
  if ((await autoFilePaidBills(h, userId)) > 0) changed = true;
  return changed;
}

/**
 * Leaves out a payment from their side that I recorded myself: my own entry with that person for
 * the same amount, moving the balance the same way, within a few days, and itself a payment (a
 * settle-up, an entry by hand, money coming in, or a transfer to them). Each of mine stands for one.
 */
async function withoutPaymentsIRecorded(
  entries: DesiredEntry[],
  links: Map<string, string>,
  names: Map<string, string>,
): Promise<DesiredEntry[]> {
  const payments = entries.filter((e) => e.payment);
  if (!payments.length) return entries;
  const personIds = [...new Set(payments.map((e) => e.personId))];
  const nameOf = new Map([...links].map(([memberId, personId]) => [personId, names.get(memberId) ?? null]));
  const own = await getDatabase().getAllAsync<{
    id: string;
    hisaab_person_id: string;
    type: string;
    amount: number;
    date: string;
    description: string | null;
    linked_expense_id: string | null;
    merchant_name: string | null;
    nature: string | null;
  }>(
    `SELECT e.id, e.hisaab_person_id, e.type, e.amount, e.date, e.description, e.linked_expense_id, x.merchant_name, x.nature
     FROM hisaab_entries e LEFT JOIN expenses x ON x.id = e.linked_expense_id
     WHERE e.household_ref IS NULL AND e.hisaab_person_id IN (${personIds.map(() => "?").join(",")})
       AND ${hisaabExcludeDeletedLinkSql("e")};`,
    ...personIds,
  );
  const lowers = (t: string) => t === "settlement" || t === "credit"; // what they owe me goes down
  // Not any entry by hand: a loan of the same amount that week is a different event.
  // "Settle-up…": one I put in my account from their copy (services/household/settle-to-account.ts).
  const isPayment = (o: (typeof own)[number]) =>
    o.type === "settlement" ||
    o.nature === "credit" ||
    (o.description ?? "").startsWith("Settle-up") ||
    mayNameMember(o.merchant_name, nameOf.get(o.hisaab_person_id));
  const day = (d: string) => Date.parse(`${d.slice(0, 10)}T00:00:00Z`);
  const used = new Set<string>();
  const drop = new Set<DesiredEntry>();
  for (const p of payments) {
    const match = own
      .filter(
        (o) =>
          !used.has(o.id) &&
          o.hisaab_person_id === p.personId &&
          Math.abs(o.amount - p.amount) < 0.005 &&
          lowers(o.type) === lowers(p.type) &&
          Math.abs(day(o.date) - day(p.date)) <= SAME_PAYMENT_DAYS * DAY_MS &&
          isPayment(o),
      )
      .sort((a, b) => Math.abs(day(a.date) - day(p.date)) - Math.abs(day(b.date) - day(p.date)))[0];
    if (match) {
      used.add(match.id);
      drop.add(p);
    }
  }
  return entries.filter((e) => !drop.has(e));
}
