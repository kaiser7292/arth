import { getDatabase } from "@/database";
import { DEFAULT_USER_ID } from "@/constants/app";
import { createVaultEntry, getStatementPwdEntry, updateVaultEntry } from "@/services/vault";
import { orgForDomain } from "./senders";

/**
 * Statement passwords for emailed statements (docs/EMAIL_IMAP_PROPOSAL.md 10.3). Kept in the Vault
 * per account, as reconciliation already does; a new password replaces the old one.
 */

export async function saveStatementPassword(accountId: string, password: string, accountName: string): Promise<void> {
  const existing = await getStatementPwdEntry(accountId);
  if (existing) {
    await updateVaultEntry(existing.id, { password });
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

export interface AccountChoice {
  id: string;
  label: string;
  digits: string | null;
  type: string;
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
    .map((r) => ({ id: r.id, label: r.account_label || r.bank_name || "Account", digits: r.account_identifier, type: r.account_type, first: mine(r.bank_name) }))
    .sort((a, b) => Number(b.first) - Number(a.first))
    .map(({ first: _first, ...rest }) => rest);
}
