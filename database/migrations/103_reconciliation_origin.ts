import type { SQLiteDatabase } from "expo-sqlite";
import type { Migration } from "./index";

/**
 * Migration 103 - reconciliation_sessions.origin: how the statement reached Arth.
 * 'manual' (picked in the import screen, and every session before this), 'share' (a PDF shared to
 * Arth) or 'email' (read from the bank-email inbox, docs/EMAIL_IMAP_PROPOSAL.md 10.1).
 *
 * Idempotent through PRAGMA table_info.
 */
export const migration: Migration = {
  version: 103,
  name: "reconciliation_origin",
  up: async (db: SQLiteDatabase) => {
    const cols = await db.getAllAsync<{ name: string }>(`PRAGMA table_info(reconciliation_sessions);`);
    if (!cols.some((c) => c.name === "origin")) {
      await db.execAsync(`ALTER TABLE reconciliation_sessions ADD COLUMN origin TEXT NOT NULL DEFAULT 'manual';`);
    }
  },
};

export default migration;
