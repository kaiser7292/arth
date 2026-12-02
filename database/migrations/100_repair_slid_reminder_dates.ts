import type { SQLiteDatabase } from "expo-sqlite";
import { repairSlidReminderDates } from "@/database/reminder-date-repair";
import type { Migration } from "./index";

/**
 * Migration 100 - data only, no schema change. Reminders started on the 29th-31st slid to the 1st
 * when a short month came up (31 Oct -> 1 Dec); this moves active ones back to their month-end
 * date. Safe to re-run: a corrected date no longer matches. Restore runs it again
 * (services/backup.ts), since an older backup brings the slid dates back.
 */
export const migration: Migration = {
  version: 100,
  name: "repair_slid_reminder_dates",
  up: async (db: SQLiteDatabase) => {
    await repairSlidReminderDates(db);
  },
};

export default migration;
