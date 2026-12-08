import type { SQLiteDatabase } from "expo-sqlite";

/**
 * Cascade paths for bank emails (docs/EMAIL_IMAP_PROPOSAL.md 13.4). Kept free of other imports so
 * the delete paths in expense-crud, account-credit and data-cleanup can call it without cycles.
 *
 * The email row itself stays (with its status), so the email is never read again and can't bring
 * a deleted transaction back. Only its links to the deleted rows are cleared.
 */

/** Expenses chosen by `idsSql` (a SELECT of ids) are being hard-deleted. */
export async function forgetExpensesInEmail(db: SQLiteDatabase, idsSql: string, params: (string | number)[]): Promise<void> {
  try {
    await db.runAsync(`UPDATE email_messages SET matched_expense_id = NULL WHERE matched_expense_id IN (${idsSql});`, ...params);
    await db.runAsync(`UPDATE email_messages SET created_expense_id = NULL WHERE created_expense_id IN (${idsSql});`, ...params);
    await db.runAsync(`DELETE FROM email_suggestions WHERE target_kind = 'expense' AND target_id IN (${idsSql});`, ...params);
  } catch {
    // Tables appear with migration 104; a test database built without it has nothing to clear.
  }
}

/** An account is being hard-deleted. */
export async function forgetAccountInEmail(db: SQLiteDatabase, accountId: string): Promise<void> {
  try {
    await db.runAsync(`DELETE FROM email_suggestions WHERE target_kind = 'account' AND target_id = ?;`, accountId);
    await db.runAsync(`UPDATE email_messages SET account_id = NULL WHERE account_id = ?;`, accountId);
  } catch {
    // See above.
  }
}

/** Everything about bank emails (a full wipe, or Disconnect with "also forget"). */
export async function forgetAllEmail(db: SQLiteDatabase): Promise<void> {
  try {
    await db.runAsync(`DELETE FROM email_suggestions;`);
    await db.runAsync(`DELETE FROM email_messages;`);
    await db.runAsync(`UPDATE reconciliation_sessions SET email_message_id = NULL WHERE email_message_id IS NOT NULL;`);
  } catch {
    // See above.
  }
}
