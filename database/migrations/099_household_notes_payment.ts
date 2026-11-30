import type { SQLiteDatabase } from "expo-sqlite";
import type { Migration } from "./index";

/**
 * Migration 099 - households.share_notes_payment: whether this member's shared transactions carry
 * their note and payment mode, so the household can see them and the head can correct them
 * (owner, Nov 2026: on by default; the member can turn it off in What to share).
 *
 * Idempotent through PRAGMA table_info.
 */
export const migration: Migration = {
  version: 99,
  name: "household_notes_payment",
  up: async (db: SQLiteDatabase) => {
    const cols = await db.getAllAsync<{ name: string }>(`PRAGMA table_info(households);`);
    if (!cols.some((c) => c.name === "share_notes_payment")) {
      await db.execAsync(`ALTER TABLE households ADD COLUMN share_notes_payment INTEGER NOT NULL DEFAULT 1;`);
    }
  },
};

export default migration;
