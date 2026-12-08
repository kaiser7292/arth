import type { SQLiteDatabase } from "expo-sqlite";
import type { Migration } from "./index";

/**
 * Migration 104 - reading bank emails over IMAP (docs/EMAIL_IMAP_PROPOSAL.md section 13).
 *
 * email_messages: one row per email Arth has looked at. gm_msgid is Gmail's 64-bit message id,
 * kept as TEXT because a JavaScript number can't hold it exactly. The next check starts from
 * MAX(uid) for the current uid_validity (no cursor setting), so a restored phone carries on.
 * No email text or attachment is kept, with one exception: alert_text holds a waiting alert's
 * paragraph until it is matched or sent to the review queue, then it is cleared.
 *
 * reader: for an alert, which reader read it ("pattern"); for a statement, how the file opened
 * ("saved_password" / "no_password"), which decides whether its balance may be confirmed (10.2).
 *
 * email_suggestions: one row per suggested detail (section 8). At most one pending row per
 * target and field.
 *
 * expenses.reference_no / payee_vpa / field_sources (section 8.1), and
 * reconciliation_sessions.email_message_id (section 10.1).
 *
 * Idempotent: IF NOT EXISTS and PRAGMA table_info.
 */
export const migration: Migration = {
  version: 104,
  name: "email_reading",
  up: async (db: SQLiteDatabase) => {
    await db.execAsync(`
      CREATE TABLE IF NOT EXISTS email_messages (
        id TEXT PRIMARY KEY NOT NULL,
        gm_msgid TEXT NOT NULL UNIQUE,
        message_id TEXT,
        uid INTEGER,
        uid_validity TEXT,
        sender TEXT,
        subject TEXT,
        received_at TEXT,
        kind TEXT NOT NULL DEFAULT 'other',
        bank TEXT,
        account_id TEXT,
        genuine TEXT NOT NULL DEFAULT 'fail',
        status TEXT NOT NULL DEFAULT 'ignored',
        reason TEXT,
        reader TEXT,
        amount REAL,
        direction TEXT,
        txn_date TEXT,
        txn_time TEXT,
        account_last4 TEXT,
        merchant TEXT,
        reference_no TEXT,
        payee_vpa TEXT,
        balance REAL,
        alert_text TEXT,
        attachment_part TEXT,
        attachment_name TEXT,
        matched_expense_id TEXT,
        matched_transfer_id TEXT,
        created_expense_id TEXT,
        joined_sms_id TEXT,
        recon_session_id TEXT,
        wait_until TEXT,
        first_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
        last_checked_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_email_messages_uid ON email_messages(uid_validity, uid);
      CREATE INDEX IF NOT EXISTS idx_email_messages_status ON email_messages(status);
      CREATE INDEX IF NOT EXISTS idx_email_messages_ref ON email_messages(reference_no);

      CREATE TABLE IF NOT EXISTS email_suggestions (
        id TEXT PRIMARY KEY NOT NULL,
        email_message_id TEXT NOT NULL,
        target_kind TEXT NOT NULL,
        target_id TEXT NOT NULL,
        field TEXT NOT NULL,
        old_value TEXT,
        new_value TEXT,
        status TEXT NOT NULL DEFAULT 'pending',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        answered_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_email_suggestions_target ON email_suggestions(target_kind, target_id, field);
      CREATE INDEX IF NOT EXISTS idx_email_suggestions_status ON email_suggestions(status);
    `);

    const expenseCols = await db.getAllAsync<{ name: string }>(`PRAGMA table_info(expenses);`);
    for (const col of ["reference_no", "payee_vpa", "field_sources"]) {
      if (!expenseCols.some((c) => c.name === col)) {
        await db.execAsync(`ALTER TABLE expenses ADD COLUMN ${col} TEXT;`);
      }
    }
    await db.execAsync(`CREATE INDEX IF NOT EXISTS idx_expenses_reference_no ON expenses(account_id, reference_no);`);

    // Belt and braces for a hand-made table without the column; runMigrations never re-runs 104 itself.
    const emailCols = await db.getAllAsync<{ name: string }>(`PRAGMA table_info(email_messages);`);
    if (!emailCols.some((c) => c.name === "joined_sms_id")) {
      await db.execAsync(`ALTER TABLE email_messages ADD COLUMN joined_sms_id TEXT;`);
    }

    const sessionCols = await db.getAllAsync<{ name: string }>(`PRAGMA table_info(reconciliation_sessions);`);
    if (!sessionCols.some((c) => c.name === "email_message_id")) {
      await db.execAsync(`ALTER TABLE reconciliation_sessions ADD COLUMN email_message_id TEXT;`);
    }
  },
};

export default migration;
