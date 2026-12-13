import { getDatabase } from "@/database";
import { DEFAULT_USER_ID } from "@/constants/app";
import { createVaultEntry, decryptCustomFields, getStatementPwdEntry, getVaultEntriesForAccount, updateVaultEntry, type VaultEntry } from "@/services/vault";
import { orgForDomain } from "./senders";

/**
 * Statement passwords for emailed statements (docs/EMAIL_IMAP_PROPOSAL.md 10.3). Kept in the Vault
 * per account, as reconciliation already does; a new password replaces the old one.
 */

/**
 * updateVaultEntry blanks the text fields it isn't given, the account link among them: an entry
 * updated with just its password lost its account, so that password was never found again. Pass
 * everything back.
 */
function kept(entry: VaultEntry) {
  return {
    username: entry.username ?? undefined,
    email: entry.email ?? undefined,
    phone: entry.phone ?? undefined,
    url: entry.url ?? undefined,
    notes: entry.notes ?? undefined,
    renewal_date: entry.renewal_date ?? undefined,
    linked_account_id: entry.linked_account_id ?? undefined,
  };
}

export async function saveStatementPassword(accountId: string, password: string, accountName: string): Promise<void> {
  // A bank or card entry that already holds a statement password is read first
  // (getStatementPasswordForAccount): replace it there, or the new one is never tried.
  for (const entry of await getVaultEntriesForAccount(accountId)) {
    if ((entry.category !== "banking" && entry.category !== "card") || !entry.custom_fields) continue;
    const fields = await decryptCustomFields(entry.custom_fields);
    if (fields.statement_password) {
      await updateVaultEntry(entry.id, { ...kept(entry), custom_fields_data: { ...fields, statement_password: password } });
      return;
    }
  }
  const existing = await getStatementPwdEntry(accountId);
  if (existing) {
    await updateVaultEntry(existing.id, { ...kept(existing), password });
    return;
  }
  await createVaultEntry({
    title: `${accountName} Statement Password`,
    category: "statement_pwd",
    login_method: "password",
    password,
    linked_account_id: accountId,
  });
}

/**
 * How a bank usually sets its statement password, to show under the box. Only rules checked
 * against real statements or published by the bank; anything else shows nothing rather than a guess.
 */
const PASSWORD_RULES: { bank: RegExp; savings?: string; card?: string }[] = [
  {
    bank: /^axis/i,
    savings: "Axis usually uses the first 4 letters of your name in capitals, then your birth day and month (DDMM).",
    card: "Axis usually uses the first 4 letters of your name in capitals, then your birth day and month (DDMM).",
  },
  { bank: /^(sbi(?! card)|state bank)/i, savings: "SBI usually uses the last 5 digits of your registered mobile, then your date of birth (DDMMYY)." },
  { bank: /^hdfc/i, savings: "HDFC usually uses your Customer ID.", card: "HDFC usually uses the first 4 letters of your name in capitals, then your birth day and month (DDMM)." },
  { bank: /^icici/i, savings: "ICICI usually uses the first 4 letters of your name in small letters, then your birth day and month (DDMM)." },
];

/** The sender bank's usual statement password rule for this kind of account, if known. */
export function statementPasswordHint(bank: string | null, accountType: string | null): string | null {
  if (!bank) return null;
  const rule = PASSWORD_RULES.find((r) => r.bank.test(bank.trim()));
  if (!rule) return null;
  // No account chosen yet: only a rule that's the same for savings and cards.
  if (accountType == null) return rule.savings && rule.savings === rule.card ? rule.savings : null;
  if (accountType === "credit_card") return rule.card ?? null;
  return accountType === "savings" || accountType === "bank" ? (rule.savings ?? null) : null;
}

export interface AccountChoice {
  id: string;
  label: string;
  digits: string | null;
  type: string;
  /** At the bank that sent the email. */
  ofSender: boolean;
}

/** Accounts a statement from this sender could belong to: the sender's bank first, then the rest. */
export async function accountChoicesForSender(sender: string | null): Promise<AccountChoice[]> {
  const rows = await getDatabase().getAllAsync<{ id: string; bank_name: string | null; account_label: string | null; account_identifier: string | null; account_type: string }>(
    `SELECT id, bank_name, account_label, account_identifier, account_type FROM financial_accounts
      WHERE user_id = ? AND is_active = 1 AND closed_at IS NULL AND account_type IN ('savings', 'bank', 'credit_card', 'wallet')
      ORDER BY bank_name;`,
    DEFAULT_USER_ID,
  );
  const org = orgForDomain(sender?.split("@")[1] ?? null);
  const key = org ? org.bank.split(/\s+/)[0].toLowerCase() : null;
  const mine = (b: string | null) => (key && b ? b.toLowerCase().includes(key) : false);
  return rows
    .map((r) => ({ id: r.id, label: r.account_label || r.bank_name || "Account", digits: r.account_identifier, type: r.account_type, ofSender: mine(r.bank_name) }))
    .sort((a, b) => Number(b.ofSender) - Number(a.ofSender));
}

/**
 * The account to tick before you choose: the one Arth already linked, or the sender's only account.
 * With two or more at that bank (a savings account and a card) none is ticked: guessing put one
 * account's password on the other, and matched a card statement against the savings ledger.
 */
export function preselectedAccount(choices: AccountChoice[], linked: string | null): string | null {
  if (linked && choices.some((c) => c.id === linked)) return linked;
  const ofSender = choices.filter((c) => c.ofSender);
  return ofSender.length === 1 ? ofSender[0].id : null;
}
