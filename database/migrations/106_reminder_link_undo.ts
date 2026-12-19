import type { SQLiteDatabase } from "expo-sqlite";
import type { Migration } from "./index";

/**
 * Migration 106 - what linking a payment to a reminder changed, so Undo can put it back.
 *
 * reminder_fulfillments.undo_state: JSON written by fulfillReminder (services/recurring-rules.ts):
 * the category and description it replaced, and the split it applied. NULL for links made before
 * this, which Undo just unlinks as it always did.
 *
 * Idempotent through PRAGMA table_info.
 */
export const migration: Migration = {
  version: 106,
  name: "reminder_link_undo",
  up: async (db: SQLiteDatabase) => {
    const cols = await db.getAllAsync<{ name: string }>(`PRAGMA table_info(reminder_fulfillments);`);
    if (!cols.some((c) => c.name === "undo_state")) {
      await db.execAsync(`ALTER TABLE reminder_fulfillments ADD COLUMN undo_state TEXT;`);
    }
  },
};

export default migration;
