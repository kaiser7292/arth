import type { SQLiteDatabase } from "expo-sqlite";
import type { Migration } from "./index";

/**
 * Migration 101 - hisaab_persons.upi_id: where this person receives UPI payments ("name@okicici",
 * lowercase), so "Pay by UPI" in their ledger can fill it in (services/upi-pay.ts).
 *
 * Idempotent through PRAGMA table_info.
 */
export const migration: Migration = {
  version: 101,
  name: "hisaab_upi_id",
  up: async (db: SQLiteDatabase) => {
    const cols = await db.getAllAsync<{ name: string }>(`PRAGMA table_info(hisaab_persons);`);
    if (!cols.some((c) => c.name === "upi_id")) {
      await db.execAsync(`ALTER TABLE hisaab_persons ADD COLUMN upi_id TEXT;`);
    }
  },
};

export default migration;
