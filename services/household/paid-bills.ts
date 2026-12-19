import { getDatabase } from "@/database";
import { DEFAULT_USER_ID } from "@/constants/app";
import { bumpDataVersion } from "@/services/settings";
import { myMerchantNames } from "@/services/merchant-alias";
import { settingsStorage } from "@/services/storage";
import { generateUUID } from "@/utils/uuid";
import { getMemberLinks } from "./shares";
import { bestCategoryMatch, getActiveHousehold, getItems, getMembers } from "./store";
import type { Household, HouseholdItem } from "./types";

/**
 * Bills someone else in the household recorded as paid by me ("Aastha used my card at Nykaa, she
 * owes me ₹3,737"). Their phone sends the bill with paidBy = me; mirror.ts writes my Hisaab entry
 * (she owes me). This module ties that entry to the money that actually left my account:
 *
 *   matched    my own transaction for the same amount around the same date (usually the bank SMS)
 *              becomes a split with her: the account keeps the whole bill, my budget only my share
 *   added      no transaction yet: I pick the account and Arth adds it, split the same way
 *   skipped    paid in a way I don't track: it stays a Hisaab entry
 *
 * The link is the entry's linked_expense_id plus the expense's split fields, so it travels through
 * backup like any split. When the bill changes on their side the split follows; when it goes away
 * the split is taken off again and the transaction is mine in full.
 */

const SKIPPED_KEY = "household_paid_bills_skipped";
const AUTO_DAYS = 3;
const PICK_DAYS = 10;

const round2 = (n: number) => Math.round(n * 100) / 100;

export interface PaidBill {
  ref: string;
  entryId: string;
  linkedExpenseId: string | null;
  memberId: string;
  personId: string;
  from: string;
  bill: number;
  owed: number;
  date: string;
  time: string | null;
  merchant: string | null;
  category: string | null;
  ownCategory: string | null;
  note: string | null;
}

export interface PaidBillCandidate {
  id: string;
  amount: number;
  date: string;
  merchant: string | null;
  description: string | null;
  account: string | null;
}

interface Extra {
  owes?: Record<string, number>;
  paidBy?: string;
  description?: string | null;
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

/** The bill an item describes, when another member says I paid it. */
export function paidByMe(
  h: Household,
  i: HouseholdItem,
): { owed: number; extra: Extra } | null {
  if (i.kind !== "tx" || i.member_id === h.my_member_id) return null;
  const x = extraOf(i);
  if (x.paidBy !== h.my_member_id) return null;
  const owed = round2(x.owes?.[i.member_id] ?? 0);
  return owed > 0 ? { owed, extra: x } : null;
}

function skipped(): Set<string> {
  try {
    return new Set(
      JSON.parse(settingsStorage.getString(SKIPPED_KEY) ?? "[]") as string[],
    );
  } catch {
    return new Set();
  }
}

/** Every bill others say I paid, with the Hisaab entry mirror.ts wrote for it. */
export async function getPaidBills(h: Household): Promise<PaidBill[]> {
  const links = await getMemberLinks(h.id);
  const names = new Map(
    (await getMembers(h.id, true)).map((m) => [m.id, m.name]),
  );
  const entries = await getDatabase().getAllAsync<{
    id: string;
    household_ref: string;
    linked_expense_id: string | null;
  }>(
    "SELECT id, household_ref, linked_expense_id FROM hisaab_entries WHERE household_ref LIKE ?;",
    `${h.id}:%`,
  );
  const entryByRef = new Map(entries.map((e) => [e.household_ref, e]));
  // Their merchant under my name for it, as on my other screens.
  const myMerchant = await myMerchantNames(DEFAULT_USER_ID);
  const out: PaidBill[] = [];
  for (const i of await getItems(h.id)) {
    const p = paidByMe(h, i);
    if (!p) continue;
    const ref = `${h.id}:${i.id}`;
    const entry = entryByRef.get(ref);
    const personId = links.get(i.member_id);
    if (!entry || !personId) continue;
    out.push({
      ref,
      entryId: entry.id,
      linkedExpenseId: entry.linked_expense_id,
      memberId: i.member_id,
      personId,
      from: names.get(i.member_id) ?? "Someone",
      bill: round2(Math.max(i.paid ?? p.owed, p.owed)),
      owed: p.owed,
      date: (i.date ?? i.updated_at).slice(0, 10),
      time: typeof p.extra.time === "string" ? p.extra.time : null,
      merchant: myMerchant(i.merchant),
      category: i.category_name,
      ownCategory:
        typeof p.extra.ownCategory === "string" ? p.extra.ownCategory : null,
      note:
        typeof p.extra.description === "string" && p.extra.description.trim()
          ? p.extra.description.trim()
          : null,
    });
  }
  return out.sort((a, b) => b.date.localeCompare(a.date));
}

/** Bills still waiting for me to say where the money came from. */
export async function getUnfiledPaidBills(h: Household): Promise<PaidBill[]> {
  const skip = skipped();
  return (await getPaidBills(h)).filter(
    (b) => !b.linkedExpenseId && !skip.has(b.ref),
  );
}

/** My transactions that could be this bill: the same amount, unsplit, near the date. */
export async function candidatesFor(
  bill: PaidBill,
  days: number = PICK_DAYS,
  userId: string = DEFAULT_USER_ID,
): Promise<PaidBillCandidate[]> {
  return getDatabase().getAllAsync<PaidBillCandidate>(
    `SELECT e.id, e.amount, e.date, e.merchant_name AS merchant, e.description,
            COALESCE(a.account_label, a.bank_name || ' ' || a.account_identifier) AS account
     FROM expenses e
     LEFT JOIN financial_accounts a ON a.id = e.account_id
     WHERE e.user_id = ? AND e.status = 'approved' AND e.nature = 'realized' AND e.deleted_at IS NULL
       AND e.household_ref IS NULL
       AND e.split_original_amount IS NULL AND e.split_hisaab_entry_id IS NULL
       AND NOT EXISTS (SELECT 1 FROM expense_splits s WHERE s.expense_id = e.id)
       AND NOT EXISTS (SELECT 1 FROM hisaab_entries he WHERE he.linked_expense_id = e.id)
       AND ABS(e.amount - ?) < 0.5
       AND date(e.date) BETWEEN date(?, ?) AND date(?, ?)
     ORDER BY ABS(julianday(date(e.date)) - julianday(?)), e.date DESC
     LIMIT 20;`,
    userId,
    bill.bill,
    bill.date,
    `-${days} days`,
    bill.date,
    `+${days} days`,
    bill.date,
  );
}

const words = (s: string | null | undefined) =>
  new Set(
    (s ?? "")
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 4),
  );

/**
 * The one transaction this bill must be, or null when it's not clear: the only candidate within a
 * few days, or among several, the only one whose merchant shares a word with the bill's.
 */
function clearMatch(
  bill: PaidBill,
  candidates: PaidBillCandidate[],
): PaidBillCandidate | null {
  if (candidates.length === 1) return candidates[0];
  if (candidates.length === 0 || !bill.merchant) return null;
  const want = words(bill.merchant);
  const named = candidates.filter((c) =>
    [...words(c.merchant)].some((w) => want.has(w)),
  );
  return named.length === 1 ? named[0] : null;
}

/** Split my transaction with the member: the bill stays whole on the account, I keep my share. */
async function linkExpense(bill: PaidBill, expenseId: string): Promise<void> {
  const db = getDatabase();
  const e = await db.getFirstAsync<{
    amount: number;
    split_original_amount: number | null;
    category_id: string | null;
  }>(
    "SELECT amount, split_original_amount, category_id FROM expenses WHERE id = ?;",
    expenseId,
  );
  if (!e) return;
  const whole = e.split_original_amount ?? e.amount;
  const owed = Math.min(bill.owed, whole);
  const mine = round2(whole - owed);
  await db.withTransactionAsync(async () => {
    await db.runAsync(
      `UPDATE expenses SET amount = ?, split_original_amount = ?, split_person_id = ?, split_pct = ?, split_hisaab_entry_id = ?,
         split_mode = 'exact', split_exact_amount = ?, updated_at = datetime('now') WHERE id = ?;`,
      mine,
      whole,
      bill.personId,
      whole > 0 ? Math.round((mine / whole) * 100) : 0,
      bill.entryId,
      owed,
      expenseId,
    );
    await db.runAsync(
      "UPDATE hisaab_entries SET linked_expense_id = ?, category_id = COALESCE(category_id, ?), updated_at = datetime('now') WHERE id = ?;",
      expenseId,
      e.category_id,
      bill.entryId,
    );
  });
}

/** I paid it with this transaction. */
export async function fileWithExpense(
  bill: PaidBill,
  expenseId: string,
): Promise<void> {
  await linkExpense(bill, expenseId);
  bumpDataVersion();
}

/** I paid it from this account, and there's no transaction for it yet: add one. */
export async function fileToAccount(
  bill: PaidBill,
  accountId: string,
  userId: string = DEFAULT_USER_ID,
): Promise<string> {
  const db = getDatabase();
  const mine = await db.getAllAsync<{ id: string; name: string }>(
    "SELECT id, name FROM categories WHERE user_id = ? AND is_active = 1 ORDER BY sort_order;",
    userId,
  );
  const category =
    (bill.category ? bestCategoryMatch(bill.category, mine)?.id : undefined) ??
    (bill.ownCategory
      ? bestCategoryMatch(bill.ownCategory, mine)?.id
      : undefined) ??
    null;
  const id = generateUUID();
  await db.runAsync(
    `INSERT INTO expenses (id, user_id, account_id, amount, description, category_id, date, transaction_time,
       source, status, nature, merchant_name, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'manual', 'approved', 'realized', ?, datetime('now'), datetime('now'));`,
    id,
    userId,
    accountId,
    bill.bill,
    bill.note ?? `Paid for ${bill.from}`,
    category,
    bill.date,
    bill.time && /^\d{2}:\d{2}/.test(bill.time) ? bill.time : "00:00:00",
    bill.merchant,
  );
  await linkExpense(bill, id);
  bumpDataVersion();
  return id;
}

/** Paid in a way I don't track (cash I don't log, someone else's card): keep it in Hisaab only. */
export function skipPaidBill(bill: PaidBill): void {
  const s = skipped();
  s.add(bill.ref);
  settingsStorage.set(SKIPPED_KEY, JSON.stringify([...s]));
  bumpDataVersion();
}

/** The entry is going away (they deleted or changed the bill): my transaction is mine in full again. */
export async function unlinkEntry(entryId: string): Promise<void> {
  const db = getDatabase();
  await db.runAsync(
    `UPDATE expenses SET amount = split_original_amount, split_original_amount = NULL, split_person_id = NULL, split_pct = NULL,
       split_hisaab_entry_id = NULL, split_mode = NULL, split_exact_amount = NULL, updated_at = datetime('now')
     WHERE split_hisaab_entry_id = ? AND split_original_amount IS NOT NULL;`,
    entryId,
  );
  await db.runAsync(
    "UPDATE hisaab_entries SET linked_expense_id = NULL WHERE id = ?;",
    entryId,
  );
}

/** What they say I'm owed changed: the split on my transaction follows. */
export async function followOwed(entryId: string, owed: number): Promise<void> {
  const db = getDatabase();
  const e = await db.getFirstAsync<{
    id: string;
    split_original_amount: number;
  }>(
    "SELECT id, split_original_amount FROM expenses WHERE split_hisaab_entry_id = ? AND split_original_amount IS NOT NULL;",
    entryId,
  );
  if (!e) return;
  const whole = e.split_original_amount;
  const o = Math.min(owed, whole);
  const mine = round2(whole - o);
  await db.runAsync(
    "UPDATE expenses SET amount = ?, split_exact_amount = ?, split_pct = ?, updated_at = datetime('now') WHERE id = ?;",
    mine,
    o,
    whole > 0 ? Math.round((mine / whole) * 100) : 0,
    e.id,
  );
}

/** Files every bill that can only be one of my transactions. Returns how many it filed. */
export async function autoFilePaidBills(
  h: Household,
  userId: string = DEFAULT_USER_ID,
): Promise<number> {
  let n = 0;
  for (const bill of await getUnfiledPaidBills(h)) {
    const match = clearMatch(
      bill,
      await candidatesFor(bill, AUTO_DAYS, userId),
    );
    if (!match) continue;
    await linkExpense(bill, match.id);
    n++;
  }
  return n;
}

// ─── The same bill, met from my side ─────────────────────────────────────────────────────────
// Without these, a bill Aastha recorded as paid by me could be counted twice on my phone: once
// from her (the Hisaab entry mirror.ts writes) and once from me, when I split my own bank
// transaction with her in Catch Up, or add the bill to an account and then approve the bank SMS.

const DAY_MS = 24 * 60 * 60 * 1000;
const daysApart = (a: string, b: string) =>
  Math.abs(
    Date.UTC(+a.slice(0, 4), +a.slice(5, 7) - 1, +a.slice(8, 10)) -
      Date.UTC(+b.slice(0, 4), +b.slice(5, 7) - 1, +b.slice(8, 10)),
  ) / DAY_MS;

function forget(ref: string): void {
  const s = skipped();
  if (!s.delete(ref)) return;
  settingsStorage.set(SKIPPED_KEY, JSON.stringify([...s]));
}

/** Leave this bill as a Hisaab entry only: syncing won't file it against a transaction again. */
export function skipBillRef(ref: string): void {
  const s = skipped();
  if (s.has(ref)) return;
  s.add(ref);
  settingsStorage.set(SKIPPED_KEY, JSON.stringify([...s]));
}

interface ExpenseSide {
  id: string;
  whole: number;
  date: string;
  merchant: string | null;
  description: string | null;
  account: string | null;
  nature: string;
  household_ref: string | null;
  split_person_id: string | null;
  split_hisaab_entry_id: string | null;
  multi: number;
}

async function expenseSide(expenseId: string): Promise<ExpenseSide | null> {
  return getDatabase().getFirstAsync<ExpenseSide>(
    `SELECT e.id, COALESCE(e.split_original_amount, e.amount) AS whole, e.date, e.merchant_name AS merchant, e.description,
            COALESCE(a.account_label, a.bank_name || ' ' || a.account_identifier) AS account,
            e.nature, e.household_ref, e.split_person_id, e.split_hisaab_entry_id,
            EXISTS (SELECT 1 FROM expense_splits s WHERE s.expense_id = e.id) AS multi
     FROM expenses e
     LEFT JOIN financial_accounts a ON a.id = e.account_id
     WHERE e.id = ? AND e.deleted_at IS NULL;`,
    expenseId,
  );
}

/** The household entry this transaction is already filed against, if any. */
async function householdEntryOf(
  e: Pick<ExpenseSide, "split_hisaab_entry_id">,
): Promise<{ id: string; ref: string; personId: string } | null> {
  if (!e.split_hisaab_entry_id) return null;
  const row = await getDatabase().getFirstAsync<{ id: string; household_ref: string | null; hisaab_person_id: string }>(
    "SELECT id, household_ref, hisaab_person_id FROM hisaab_entries WHERE id = ?;",
    e.split_hisaab_entry_id,
  );
  return row?.household_ref ? { id: row.id, ref: row.household_ref, personId: row.hisaab_person_id } : null;
}

/**
 * The one bill another member says I paid that this transaction must be, or null when it isn't
 * clear. The same rule syncing files by (clearMatch): same amount, within a few days, and no other
 * transaction of mine that could be it just as well. Works for a pending transaction too.
 */
export async function billForExpense(
  expenseId: string,
  opts: { personId?: string } = {},
): Promise<PaidBill | null> {
  const h = await getActiveHousehold();
  if (!h) return null;
  const e = await expenseSide(expenseId);
  if (!e || e.nature !== "realized" || e.household_ref || e.multi) return null;
  if (await householdEntryOf(e)) return null;
  const person = opts.personId ?? e.split_person_id;
  const bills = (await getUnfiledPaidBills(h)).filter(
    (b) =>
      Math.abs(b.bill - e.whole) < 0.5 &&
      daysApart(b.date, e.date.slice(0, 10)) <= AUTO_DAYS &&
      (!person || b.personId === person),
  );
  let bill: PaidBill | null = bills.length === 1 ? bills[0] : null;
  if (!bill && bills.length > 1 && e.merchant) {
    const want = words(e.merchant);
    const named = bills.filter((b) => [...words(b.merchant)].some((w) => want.has(w)));
    bill = named.length === 1 ? named[0] : null;
  }
  if (!bill) return null;
  const me: PaidBillCandidate = {
    id: e.id,
    amount: e.whole,
    date: e.date,
    merchant: e.merchant,
    description: e.description,
    account: e.account,
  };
  const others = (await candidatesFor(bill, AUTO_DAYS)).filter((c) => c.id !== e.id);
  return clearMatch(bill, [me, ...others])?.id === e.id ? bill : null;
}

/**
 * File the bill against this transaction. A split I made myself with the same person goes first,
 * with its Hisaab entry: her entry takes its place. Returns false when the transaction is split
 * with someone else, or several people, and is left as it is.
 */
export async function linkExpenseToBill(bill: PaidBill, expenseId: string): Promise<boolean> {
  const e = await expenseSide(expenseId);
  if (!e || e.multi) return false;
  const filed = await householdEntryOf(e);
  if (filed) return filed.id === bill.entryId;
  if (e.split_hisaab_entry_id) {
    if (e.split_person_id !== bill.personId) return false;
    const db = getDatabase();
    await db.withTransactionAsync(async () => {
      await db.runAsync(
        `UPDATE expenses SET amount = split_original_amount, split_original_amount = NULL, split_person_id = NULL, split_pct = NULL,
           split_hisaab_entry_id = NULL, split_mode = NULL, split_exact_amount = NULL, updated_at = datetime('now')
         WHERE id = ? AND split_original_amount IS NOT NULL;`,
        expenseId,
      );
      await db.runAsync("DELETE FROM hisaab_entries WHERE id = ? AND household_ref IS NULL;", e.split_hisaab_entry_id);
    });
  }
  await linkExpense(bill, expenseId);
  forget(bill.ref);
  bumpDataVersion();
  return true;
}

/**
 * Splitting a transaction with someone in the household. When they already recorded it as paid by
 * me, their entry is the split: it's filed here instead of a second entry being made. Their amount
 * stands, because it's already on both phones. Returns what was filed, or null to split as usual.
 * A transaction already filed against their entry stays filed when the split is with them again;
 * split with someone else, it's let go and the bill stays in Hisaab only.
 */
export async function splitWithHouseholdBill(
  expenseId: string,
  split: { personId: string; paidBy: string },
): Promise<{ from: string; owed: number } | null> {
  const e = await expenseSide(expenseId);
  if (!e) return null;
  const filed = await householdEntryOf(e);
  if (filed) {
    if (split.paidBy === "me" && filed.personId === split.personId) {
      const bill = await getDatabase().getFirstAsync<{ amount: number }>(
        "SELECT amount FROM hisaab_entries WHERE id = ?;",
        filed.id,
      );
      const name = await getDatabase().getFirstAsync<{ name: string }>(
        "SELECT name FROM hisaab_persons WHERE id = ?;",
        filed.personId,
      );
      return { from: name?.name ?? "They", owed: round2(bill?.amount ?? 0) };
    }
    await releaseEntry(filed.id);
    return null;
  }
  if (split.paidBy !== "me") return null;
  const bill = await billForExpense(expenseId, { personId: split.personId });
  if (!bill || !(await linkExpenseToBill(bill, expenseId))) return null;
  return { from: bill.from, owed: bill.owed };
}

/**
 * My transaction is no longer filed against this household entry (split taken off, rejected or
 * deleted): it's mine in full again, the entry stays (it's theirs), and syncing leaves it alone.
 */
export async function releaseEntry(entryId: string): Promise<void> {
  const entry = await getDatabase().getFirstAsync<{ household_ref: string | null }>(
    "SELECT household_ref FROM hisaab_entries WHERE id = ?;",
    entryId,
  );
  if (!entry?.household_ref) return;
  await unlinkEntry(entryId);
  skipBillRef(entry.household_ref);
  bumpDataVersion();
}

/**
 * Just approved: file each unsplit transaction that can only be one bill, without waiting for the
 * next sync. One I split myself is left for "Use their entry", so a split I chose isn't swapped
 * behind my back. Returns how many it filed.
 */
export async function fileApprovedToBills(expenseIds: string[]): Promise<number> {
  if (expenseIds.length === 0 || !(await getActiveHousehold())) return 0;
  let n = 0;
  for (const id of expenseIds) {
    const e = await expenseSide(id);
    if (!e || e.split_hisaab_entry_id) continue;
    const bill = await billForExpense(id);
    if (bill && (await linkExpenseToBill(bill, id))) n++;
  }
  return n;
}

/**
 * My transactions this bill could be that I already split with the same person myself. Each counts
 * the bill twice in my Hisaab; "Use their entry" puts it right.
 */
export async function splitCandidatesFor(
  bill: PaidBill,
  days: number = PICK_DAYS,
  userId: string = DEFAULT_USER_ID,
): Promise<PaidBillCandidate[]> {
  return getDatabase().getAllAsync<PaidBillCandidate>(
    `SELECT e.id, COALESCE(e.split_original_amount, e.amount) AS amount, e.date, e.merchant_name AS merchant, e.description,
            COALESCE(a.account_label, a.bank_name || ' ' || a.account_identifier) AS account
     FROM expenses e
     JOIN hisaab_entries he ON he.id = e.split_hisaab_entry_id AND he.household_ref IS NULL
     LEFT JOIN financial_accounts a ON a.id = e.account_id
     WHERE e.user_id = ? AND e.status = 'approved' AND e.nature = 'realized' AND e.deleted_at IS NULL
       AND e.household_ref IS NULL AND e.split_person_id = ?
       AND NOT EXISTS (SELECT 1 FROM expense_splits s WHERE s.expense_id = e.id)
       AND ABS(COALESCE(e.split_original_amount, e.amount) - ?) < 0.5
       AND date(e.date) BETWEEN date(?, ?) AND date(?, ?)
     ORDER BY ABS(julianday(date(e.date)) - julianday(?)), e.date DESC
     LIMIT 20;`,
    userId,
    bill.personId,
    bill.bill,
    bill.date,
    `-${days} days`,
    bill.date,
    `+${days} days`,
    bill.date,
  );
}

/**
 * The bank's message about a bill I added to an account from "Paid for them": it fills that
 * transaction in instead of arriving as a second one. Same amount, within a few days, the same
 * account (or none set), and no message on it yet. Only when exactly one fits.
 */
export async function claimSmsForPaidBill(sms: {
  userId: string;
  type: string;
  amount: number;
  accountId: string | null;
  date: string;
  rawBody: string;
  rawMerchant: string | null;
  transactionTime: string;
}): Promise<{ expenseId: string; hasAccount: boolean } | null> {
  if (sms.type !== "upi_debit" && sms.type !== "debit") return null;
  const db = getDatabase();
  const rows = await db.getAllAsync<{ id: string; account_id: string | null }>(
    `SELECT e.id, e.account_id FROM expenses e
     WHERE e.user_id = ? AND e.deleted_at IS NULL AND e.nature = 'realized' AND e.source = 'manual'
       AND e.raw_source_text IS NULL AND e.household_ref IS NULL
       AND EXISTS (SELECT 1 FROM hisaab_entries he WHERE he.linked_expense_id = e.id AND he.household_ref IS NOT NULL)
       AND ABS(COALESCE(e.split_original_amount, e.amount) - ?) < 0.5
       AND date(e.date) BETWEEN date(?, ?) AND date(?, ?)
       AND (e.account_id IS NULL OR ? IS NULL OR e.account_id = ?)
     LIMIT 2;`,
    sms.userId,
    sms.amount,
    sms.date,
    `-${AUTO_DAYS} days`,
    sms.date,
    `+${AUTO_DAYS} days`,
    sms.accountId,
    sms.accountId,
  );
  if (rows.length !== 1) return null;
  const row = rows[0];
  await db.runAsync(
    `UPDATE expenses SET account_id = COALESCE(account_id, ?), raw_source_text = ?, raw_merchant_name = COALESCE(raw_merchant_name, ?),
       transaction_time = COALESCE(NULLIF(?, '00:00:00'), transaction_time), updated_at = datetime('now') WHERE id = ?;`,
    sms.accountId,
    sms.rawBody,
    sms.rawMerchant,
    sms.transactionTime,
    row.id,
  );
  return { expenseId: row.id, hasAccount: !!(row.account_id ?? sms.accountId) };
}
