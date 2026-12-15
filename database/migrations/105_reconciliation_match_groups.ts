import type { SQLiteDatabase } from "expo-sqlite";
import type { Migration } from "./index";

/**
 * Migration 105 - statement lines matched as a group (many-to-many).
 *
 * A match group is one or more statement lines plus one or more Arth entries whose totals agree.
 * One line to one entry still uses reconciliation_items.matched_expense_id / matched_transfer_id;
 * only 1:N, N:1 and N:N matches use a group.
 *
 * reconciliation_items.match_group_id: the statement lines of a group share it (status 'matched',
 * matched_* left NULL).
 * reconciliation_group_entries: the Arth side of a group, one row per expense or transfer. No FKs
 * (ids are free-form, like ai_jobs), so restore order and deletes can't trip on them; the delete
 * paths break a group whose entry is permanently deleted (services/reconciliation/match-groups.ts).
 *
 * Also an index for "is a reconciliation under way for this account".
 *
 * Idempotent through PRAGMA table_info and IF NOT EXISTS.
 */
export const migration: Migration = {
  version: 105,
  name: "reconciliation_match_groups",
  up: async (db: SQLiteDatabase) => {
    const cols = await db.getAllAsync<{ name: string }>(`PRAGMA table_info(reconciliation_items);`);
    if (!cols.some((c) => c.name === "match_group_id")) {
      await db.execAsync(`ALTER TABLE reconciliation_items ADD COLUMN match_group_id TEXT;`);
    }
    await db.execAsync(`
      CREATE TABLE IF NOT EXISTS reconciliation_group_entries (
        id           TEXT PRIMARY KEY,
        session_id   TEXT NOT NULL,
        group_id     TEXT NOT NULL,
        expense_id   TEXT,
        transfer_id  TEXT,
        created_at   TEXT NOT NULL,
        deleted_at   TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_recon_group_entries_group ON reconciliation_group_entries(group_id);
      CREATE INDEX IF NOT EXISTS idx_recon_group_entries_expense ON reconciliation_group_entries(expense_id);
      CREATE INDEX IF NOT EXISTS idx_recon_group_entries_transfer ON reconciliation_group_entries(transfer_id);
      CREATE INDEX IF NOT EXISTS idx_recon_items_group ON reconciliation_items(match_group_id);
      CREATE INDEX IF NOT EXISTS idx_recon_sessions_account_status ON reconciliation_sessions(account_id, status);
    `);
  },
};

export default migration;
