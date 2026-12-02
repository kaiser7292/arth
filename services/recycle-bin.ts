import type Ionicons from "@expo/vector-icons/Ionicons";
import { getInactiveCategories, hardDeleteCategory, restoreCategory } from "@/services/category";
import { getInactiveAccounts, hardDeleteAccount, restoreAccount } from "@/services/financial-account";
import { getInactivePersons, hardDeletePerson, restorePerson } from "@/services/hisaab";
import { getInactivePaymentModes, hardDeletePaymentMode, restorePaymentMode } from "@/services/payment-mode";
import { getDismissedRecurring, hardDeleteRecurring, restoreRecurring } from "@/services/recurring-detector";
import { hardDeleteRule, listDeletedRules, restoreRule } from "@/services/smart-rules";
import { deleteSmsRecord, getAllSmsRecords } from "@/services/sms";
import { getDeletedUserTemplates, hardDeleteUserTemplate, restoreUserTemplate } from "@/services/sms/user-sms-templates";
import { getDeletedVaultEntries, hardDeleteVaultEntry, restoreVaultEntry } from "@/services/vault";
import { formatAmount } from "@/utils/format";

/** Everything in the recycle bin that isn't a transaction, as one list (its "Other" tab). */

export type BinType = "category" | "payment_mode" | "account" | "person" | "pattern" | "vault" | "rule" | "template" | "message";

/** Messages are scan records, not things you deleted, so they're listed last. */
export const BIN_TYPE_LABELS: Record<BinType, string> = {
  category: "Categories",
  payment_mode: "Payment modes",
  account: "Accounts",
  person: "Hisaab people",
  pattern: "Dismissed patterns",
  vault: "Vault entries",
  rule: "Smart rules",
  template: "Message templates",
  message: "Scanned messages",
};

export interface BinItem {
  /** Unique across types. */
  key: string;
  id: string;
  type: BinType;
  title: string;
  subtitle: string | null;
  icon: keyof typeof Ionicons.glyphMap;
  deletedAt: string | null;
  /** Messages only: what became of it, and when it came. */
  status?: string;
  receivedAt?: number;
  /** A message a transaction was made from: deleting it deletes that too. */
  hasTransaction?: boolean;
  /** What else goes when this is deleted forever. */
  goesWithIt?: string;
  /** Messages have nothing to restore. */
  restore?: () => Promise<void>;
  /** False when it's still in use and was left alone. */
  remove: () => Promise<boolean>;
}

const ACCOUNT_TYPES: Record<string, string> = {
  savings: "Savings",
  credit_card: "Credit card",
  loan: "Loan",
  wallet: "Wallet",
  demat: "Demat",
  pension: "Pension",
};
const VAULT_TYPES: Record<string, string> = {
  banking: "Banking or card",
  demat: "Demat or trading",
  subscription: "Subscription",
  social: "Social or app",
  statement_pwd: "Statement password",
};

const gone = (fn: () => Promise<void>) => async () => {
  await fn();
  return true;
};
const sentence = (s: string) => (s ? s[0].toUpperCase() + s.slice(1).replace(/_/g, " ") : s);

/**
 * Delete one forever. False when something still uses it, whether its own check says so or the
 * database does (a deleted transaction, a transfer). Any other failure is thrown.
 */
export async function removeBinItem(item: BinItem): Promise<boolean> {
  try {
    return await item.remove();
  } catch (e) {
    // The raw text: getErrorMessage rewords it for people.
    if (/FOREIGN KEY/i.test(String(e))) return false;
    throw e;
  }
}

export async function getOtherBinItems(userId: string): Promise<BinItem[]> {
  const [categories, modes, accounts, people, patterns, vault, rules, templates, messages] = await Promise.all([
    getInactiveCategories(userId),
    getInactivePaymentModes(userId),
    getInactiveAccounts(userId),
    getInactivePersons(userId),
    getDismissedRecurring(userId),
    getDeletedVaultEntries(),
    listDeletedRules(),
    getDeletedUserTemplates(),
    getAllSmsRecords(userId),
  ]);
  return [
    ...categories.map((c): BinItem => ({
      key: `category-${c.id}`,
      id: c.id,
      type: "category",
      title: c.name,
      subtitle: c.is_unavoidable ? "Unavoidable" : "Discretionary",
      icon: (c.icon as keyof typeof Ionicons.glyphMap) || "pricetag-outline",
      deletedAt: null,
      goesWithIt: "Its budgets go too.",
      restore: () => restoreCategory(c.id),
      remove: () => hardDeleteCategory(c.id),
    })),
    ...modes.map((m): BinItem => ({
      key: `payment_mode-${m.id}`,
      id: m.id,
      type: "payment_mode",
      title: m.name,
      subtitle: sentence(m.type),
      icon: "card-outline",
      deletedAt: null,
      restore: () => restorePaymentMode(m.id),
      remove: () => hardDeletePaymentMode(m.id),
    })),
    ...accounts.map((a): BinItem => ({
      key: `account-${a.id}`,
      id: a.id,
      type: "account",
      title: a.account_label || `${a.bank_name} ••${a.account_identifier}`,
      subtitle: ACCOUNT_TYPES[a.account_type] ?? sentence(a.account_type),
      icon: "business-outline",
      deletedAt: null,
      goesWithIt: "Its balances go too. Its transactions stay, without an account.",
      restore: () => restoreAccount(a.id),
      remove: () => hardDeleteAccount(a.id),
    })),
    ...people.map((p): BinItem => ({
      key: `person-${p.id}`,
      id: p.id,
      type: "person",
      title: p.name,
      subtitle: p.phone ?? p.email ?? null,
      icon: "person-outline",
      deletedAt: null,
      goesWithIt: "All their Hisaab entries go too.",
      restore: () => restorePerson(p.id),
      remove: () => hardDeletePerson(p.id),
    })),
    ...patterns.map((r): BinItem => ({
      key: `pattern-${r.id}`,
      id: r.id,
      type: "pattern",
      title: r.merchant_normalized,
      subtitle: `${formatAmount(r.amount)} · ${sentence(r.frequency)} · seen ${r.occurrence_count} ${r.occurrence_count === 1 ? "time" : "times"}`,
      icon: "repeat-outline",
      deletedAt: null,
      restore: () => restoreRecurring(r.id),
      remove: gone(() => hardDeleteRecurring(r.id)),
    })),
    // Its title and kind only: usernames and passwords never reach this list.
    ...vault.map((v): BinItem => ({
      key: `vault-${v.id}`,
      id: v.id,
      type: "vault",
      title: v.title,
      subtitle: VAULT_TYPES[v.category] ?? sentence(v.category),
      icon: "lock-closed-outline",
      deletedAt: v.deleted_at,
      goesWithIt: "The saved details are erased.",
      restore: () => restoreVaultEntry(v.id),
      remove: gone(() => hardDeleteVaultEntry(v.id)),
    })),
    ...rules.map((r): BinItem => ({
      key: `rule-${r.id}`,
      id: r.id,
      type: "rule",
      title: r.name,
      subtitle: `Used ${r.apply_count} ${r.apply_count === 1 ? "time" : "times"} · ${r.conditions.length} ${r.conditions.length === 1 ? "condition" : "conditions"}`,
      icon: "flash-outline",
      deletedAt: r.deleted_at,
      restore: () => restoreRule(r.id),
      remove: gone(() => hardDeleteRule(r.id)),
    })),
    ...templates.map((t): BinItem => ({
      key: `template-${t.id}`,
      id: t.id,
      type: "template",
      title: t.bank_name,
      subtitle: sentence(t.tx_type),
      icon: "code-slash-outline",
      deletedAt: null,
      restore: () => restoreUserTemplate(t.id),
      remove: gone(() => hardDeleteUserTemplate(t.id)),
    })),
    ...messages.map((m): BinItem => ({
      key: `message-${m.id}`,
      id: m.id,
      type: "message",
      title: m.address,
      subtitle: m.body,
      icon: "chatbox-outline",
      deletedAt: null,
      status: sentence(m.status),
      receivedAt: m.sms_date,
      hasTransaction: m.expense_id != null,
      remove: gone(() => deleteSmsRecord(m.id)),
    })),
  ];
}
