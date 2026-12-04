import type { SQLiteDatabase } from "expo-sqlite";
import { IN_RECYCLE_BIN } from "@/utils/start-date-marker";

/**
 * "I paid them back" is a spend plus the Hisaab entry linked to it (recordPaidBack). While the spend
 * is in the recycle bin the entry doesn't count; deleting the spend for good used to only unlink the
 * entry, which made it count again. Call this before that unlinking: it removes those entries.
 *
 * Left alone: entries of a spend that isn't in the bin, entries that belong to a split (removed with
 * their split) and ones written from another household member's phone.
 */
export async function dropBinnedPaybackEntries(db: Pick<SQLiteDatabase, "runAsync">, condition: string, params: (string | number)[]): Promise<void> {
  await db.runAsync(
    `DELETE FROM hisaab_entries
     WHERE type = 'debit' AND household_ref IS NULL
       AND linked_expense_id IN (SELECT id FROM expenses WHERE (${condition}) AND ${IN_RECYCLE_BIN})
       AND id NOT IN (SELECT hisaab_entry_id FROM expense_splits WHERE hisaab_entry_id IS NOT NULL)
       AND id NOT IN (SELECT split_hisaab_entry_id FROM expenses WHERE split_hisaab_entry_id IS NOT NULL);`,
    ...params,
  );
}
