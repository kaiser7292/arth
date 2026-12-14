import { getDatabase } from "@/database";
import { DEFAULT_USER_ID } from "@/constants/app";
import { linkCreditAsSettlement, linkDebitAsPayment, recordPaidBack, recordSettlement, type HisaabEntry } from "@/services/hisaab";
import { bumpDataVersion } from "@/services/settings";
import { logger } from "@/utils/logger";

/**
 * "Put it in my account": a settle-up copied from a household member's phone has no account on mine,
 * and can't be edited, because it's theirs. Recording it on my side (tied to the money in my bank, or
 * to an account I pick) gives me my own entry for the same payment; the next mirror pass sees it and
 * leaves their copy out (mirror.ts withoutPaymentsIRecorded), so the payment is counted once and sits
 * in my account balance.
 */

/** How far apart the bank's date and their copy's date can be, as in mirror.ts. */
const WINDOW_DAYS = 3;

type EntryLike = Pick<HisaabEntry, "household_ref" | "type" | "description">;

/** A copy of a payment from their phone: a settle-up either way, not a shared bill. */
export function isMirroredPayment(e: EntryLike): boolean {
  return !!e.household_ref && (e.type === "settlement" || (e.description ?? "").startsWith("Settle-up"));
}

/** Money that came to me (they paid me) or went from me (I paid them). */
export function moneyDirection(e: Pick<HisaabEntry, "type">): "in" | "out" {
  return e.type === "debit" ? "out" : "in";
}

/** What they wrote with it, without the "Settle-up · " in front. */
function noteOf(e: Pick<HisaabEntry, "description">): string | null {
  const m = /^Settle-up(?: · (.+))?$/.exec((e.description ?? "").trim());
  if (m) return m[1]?.trim() || null;
  return e.description?.trim() || null;
}

export interface AccountMatch {
  expenseId: string;
  accountId: string;
  accountLabel: string;
  date: string;
  /** What the bank called it. */
  title: string;
}

const shiftDays = (iso: string, days: number) => {
  const d = new Date(`${iso.slice(0, 10)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

/**
 * Money in my accounts that is probably this payment: same amount, the right way round, within a few
 * days, in an account, and not tied to Hisaab or a split already. Nearest date first.
 */
export async function findAccountMatches(
  entry: Pick<HisaabEntry, "type" | "amount" | "date">,
  userId: string = DEFAULT_USER_ID,
): Promise<AccountMatch[]> {
  const nature = moneyDirection(entry) === "in" ? "credit" : "realized";
  const rows = await getDatabase().getAllAsync<{
    id: string;
    account_id: string;
    date: string;
    description: string | null;
    merchant_name: string | null;
    account_label: string | null;
    bank_name: string | null;
    account_identifier: string | null;
  }>(
    `SELECT x.id, x.account_id, x.date, x.description, x.merchant_name, fa.account_label, fa.bank_name, fa.account_identifier
     FROM expenses x JOIN financial_accounts fa ON fa.id = x.account_id
     WHERE x.user_id = ? AND x.nature = ? AND x.deleted_at IS NULL AND x.status <> 'rejected'
       AND ABS(x.amount - ?) < 0.005
       AND substr(x.date, 1, 10) BETWEEN ? AND ?
       AND x.household_ref IS NULL
       AND COALESCE(x.reclassified_as_transfer, 0) = 0
       AND x.split_person_id IS NULL AND x.split_hisaab_entry_id IS NULL
       AND NOT EXISTS (SELECT 1 FROM expense_splits s WHERE s.expense_id = x.id)
       AND NOT EXISTS (SELECT 1 FROM hisaab_entries h WHERE h.linked_expense_id = x.id)
       AND NOT EXISTS (SELECT 1 FROM expense_investment_links l WHERE l.expense_id = x.id)
       AND NOT EXISTS (SELECT 1 FROM expense_loan_links ll WHERE ll.expense_id = x.id)
       AND COALESCE(x.money_event, '') NOT IN ('fd_open', 'sip', 'investment', 'self_transfer', 'investment_withdrawal')
       AND COALESCE(fa.is_active, 1) = 1;`,
    userId,
    nature,
    entry.amount,
    shiftDays(entry.date, -WINDOW_DAYS),
    shiftDays(entry.date, WINDOW_DAYS),
  );
  const day = (d: string) => Date.parse(`${d.slice(0, 10)}T00:00:00Z`);
  return rows
    .sort((a, b) => Math.abs(day(a.date) - day(entry.date)) - Math.abs(day(b.date) - day(entry.date)))
    .slice(0, 3)
    .map((r) => ({
      expenseId: r.id,
      accountId: r.account_id,
      accountLabel: r.account_label || `${r.bank_name ?? "Account"} ••••${r.account_identifier ?? ""}`,
      date: r.date.slice(0, 10),
      title: r.merchant_name?.trim() || r.description?.trim() || (nature === "credit" ? "Money in" : "Money out"),
    }));
}

/**
 * Records their copy on my side: tied to a transaction already in my account (`expenseId`), or as
 * new money in or out of the account I pick (`accountId`). Their copy then drops out on the mirror
 * pass run here.
 */
export async function putInMyAccount(
  entry: Pick<HisaabEntry, "hisaab_person_id" | "type" | "amount" | "date" | "description" | "household_ref">,
  choice: { expenseId: string } | { accountId: string },
): Promise<void> {
  if (!isMirroredPayment(entry)) throw new Error("Only a settle-up from their phone can be put in your account.");
  const note = noteOf(entry);
  const personId = entry.hisaab_person_id;
  if (moneyDirection(entry) === "in") {
    if ("expenseId" in choice) await linkCreditAsSettlement(choice.expenseId, personId);
    else await recordSettlement(personId, entry.amount, entry.date, note ?? undefined, choice.accountId);
  } else {
    const description = note ? `Settle-up · ${note}` : "Settle-up";
    // Settling up with a household member isn't spending, as on Together's Settle up
    // (services/household/settle.ts). It also keeps the payment from going out to them again as a bill.
    if ("expenseId" in choice) {
      await linkDebitAsPayment(choice.expenseId, personId, description, true);
    } else {
      const { expenseId } = await recordPaidBack(personId, entry.amount, entry.date, description, choice.accountId);
      await getDatabase().runAsync(
        "UPDATE expenses SET reclassified_as_transfer = 1, money_event = NULL, updated_at = datetime('now') WHERE id = ?;",
        expenseId,
      );
    }
  }
  // Their copy steps aside now rather than at the next sync.
  try {
    const { getHousehold } = await import("./store");
    const { reconcileMirrors } = await import("./mirror");
    const h = await getHousehold();
    if (h) await reconcileMirrors(h);
  } catch (e) {
    logger.warn("Household: refreshing their copies after putting a settle-up in my account failed:", e);
  }
  bumpDataVersion();
}
