import type { SQLiteDatabase } from "expo-sqlite";
import type { Migration } from "./index";
import { carryOverOldBalances } from "../carry-over-balances";

/**
 * Migration 102 - balance_checkpoints: balances the user confirmed, with the moment they were true.
 * Every bank and wallet balance is worked out from the latest one before it (services/balance-book.ts).
 *
 * as_of_time NULL = the start of that day, before any of its transactions.
 * source: confirmed (matched to the bank), opening (balance on a start date), carried (kept from
 * before this migration, waiting for the user to check it), kept (carried or kept, nothing to check).
 *
 * in_confirmed_balance = 1 on expenses and account_transfers: added after a balance was confirmed, on the same day, and the
 * user said that balance already included it.
 *
 * Idempotent: IF NOT EXISTS and PRAGMA table_info.
 */
export const migration: Migration = {
  version: 102,
  name: "balance_checkpoints",
  // All or nothing: the old balances are carried over only by the run that makes the table, so one cut
  // short has to leave no table behind.
  up: async (db: SQLiteDatabase) => db.withTransactionAsync(async () => {
    const had = await db.getFirstAsync<{ n: number }>(
      "SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'balance_checkpoints';",
    );
    await db.execAsync(`
      CREATE TABLE IF NOT EXISTS balance_checkpoints (
        id TEXT PRIMARY KEY NOT NULL,
        user_id TEXT NOT NULL,
        account_id TEXT NOT NULL REFERENCES financial_accounts(id),
        as_of_date TEXT NOT NULL,
        as_of_time TEXT,
        balance REAL NOT NULL,
        source TEXT NOT NULL DEFAULT 'confirmed',
        note TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        deleted_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_balance_checkpoints_account ON balance_checkpoints(account_id, as_of_date);
    `);
    for (const table of ["expenses", "account_transfers"]) {
      const cols = await db.getAllAsync<{ name: string }>(`PRAGMA table_info(${table});`);
      if (!cols.some((c) => c.name === "in_confirmed_balance")) {
        await db.execAsync(`ALTER TABLE ${table} ADD COLUMN in_confirmed_balance INTEGER;`);
      }
    }
    if (!had?.n) await carryOverOldBalances(db);
  }),
};

export default migration;
