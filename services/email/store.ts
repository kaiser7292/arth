import { getDatabase } from "@/database";
import { bumpDataVersion } from "@/services/settings";
import { orgForDomain } from "./senders";
import { NOT_READ_STATEMENT, STATEMENT_KINDS } from "./classify";

/** Reads of email_messages for the screens (Scan history, Bank emails). */

export interface EmailMessageRow {
  id: string;
  gm_msgid: string;
  sender: string | null;
  subject: string | null;
  received_at: string | null;
  kind: string;
  bank: string | null;
  account_id: string | null;
  genuine: string;
  status: string;
  reason: string | null;
  reader: string | null;
  amount: number | null;
  direction: string | null;
  txn_date: string | null;
  txn_time: string | null;
  account_last4: string | null;
  merchant: string | null;
  reference_no: string | null;
  attachment_name: string | null;
  matched_expense_id: string | null;
  matched_transfer_id: string | null;
  created_expense_id: string | null;
  recon_session_id: string | null;
  wait_until: string | null;
}

const COLUMNS = `id, gm_msgid, sender, subject, received_at, kind, bank, account_id, genuine, status, reason, reader, amount, direction,
  txn_date, txn_time, account_last4, merchant, reference_no, attachment_name, matched_expense_id, matched_transfer_id,
  created_expense_id, recon_session_id, wait_until`;

export async function getEmailMessagesByIds(ids: string[]): Promise<Map<string, EmailMessageRow>> {
  const out = new Map<string, EmailMessageRow>();
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200);
    const rows = await getDatabase().getAllAsync<EmailMessageRow>(
      `SELECT ${COLUMNS} FROM email_messages WHERE id IN (${chunk.map(() => "?").join(",")});`,
      ...chunk,
    );
    for (const r of rows) out.set(r.id, r);
  }
  return out;
}

/** Counts for the Bank emails page: what still needs you. */
export async function getEmailAttention(): Promise<{ waiting: number; needsLook: number; needsPassword: number; statementsToFinish: number }> {
  const db = getDatabase();
  const by = await db.getAllAsync<{ status: string; n: number }>(`SELECT status, COUNT(*) AS n FROM email_messages GROUP BY status;`);
  const get = (s: string) => by.find((b) => b.status === s)?.n ?? 0;
  const open = await db.getFirstAsync<{ n: number }>(
    `SELECT COUNT(*) AS n FROM reconciliation_sessions WHERE origin = 'email' AND deleted_at IS NULL AND status = 'in_progress';`,
  );
  return { waiting: get("waiting"), needsLook: get("needs_look"), needsPassword: get("needs_password"), statementsToFinish: open?.n ?? 0 };
}

/** Emails needing you, newest first: a password, a choice, or a check. */
export async function getEmailsNeedingYou(limit = 50): Promise<EmailMessageRow[]> {
  return getDatabase().getAllAsync<EmailMessageRow>(
    `SELECT ${COLUMNS} FROM email_messages WHERE status IN ('needs_look', 'needs_password') ORDER BY received_at DESC LIMIT ?;`,
    limit,
  );
}

export async function getEmailCount(): Promise<number> {
  try {
    const r = await getDatabase().getFirstAsync<{ n: number }>(`SELECT COUNT(*) AS n FROM email_messages;`);
    return r?.n ?? 0;
  } catch {
    return 0;
  }
}

/** You chose Skip on a statement that needs you: it stays in Scan history, set aside. False if it no longer needed you. */
export async function skipStatement(id: string): Promise<boolean> {
  const r = await getDatabase().runAsync(
    `UPDATE email_messages SET status = 'ignored', reason = 'You skipped it.', last_checked_at = datetime('now') WHERE id = ? AND status IN ('needs_look', 'needs_password');`,
    id,
  );
  bumpDataVersion();
  return (r?.changes ?? 0) > 0;
}

/**
 * Statements waiting on you from senders whose statements Arth doesn't read (a broker's margin
 * statement, say), picked up before that rule: set aside, so they stop asking. Returns how many.
 */
export async function setAsideUnreadStatements(): Promise<number> {
  const db = getDatabase();
  const rows = await db.getAllAsync<{ id: string; sender: string | null }>(
    `SELECT id, sender FROM email_messages WHERE kind = 'statement' AND status IN ('needs_look', 'needs_password');`,
  );
  let n = 0;
  for (const r of rows) {
    const org = orgForDomain(r.sender?.split("@")[1] ?? null);
    if (!org || STATEMENT_KINDS.has(org.kind)) continue;
    await db.runAsync(`UPDATE email_messages SET status = 'ignored', reason = ? WHERE id = ?;`, NOT_READ_STATEMENT, r.id);
    n++;
  }
  return n;
}
