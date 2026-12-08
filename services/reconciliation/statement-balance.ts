import { getDatabase } from "@/database";
import { balanceAtCutoff, getBalanceBook } from "@/services/balance-book";
import { confirmBalanceOn, usesCheckpoints } from "@/services/balance-checkpoints";
import { todayIso } from "@/utils/local-date";
import { round2 } from "@/utils/math";
import type { ReconciliationSession } from "./reconciliation-crud";

/**
 * Whether a statement's closing balance may become a confirmed balance (docs/EMAIL_IMAP_PROPOSAL.md, 10.2).
 * A confirmed balance freezes everything dated before it, so it's offered only when:
 *  1. Arth's balance at the statement's last day equals the statement's closing balance;
 *  2. no statement row is still unmatched (adding one later would be locked out of the balance);
 *  3. a statement from email passed the strict sender check directly (not through forwarding)
 *     and opened with the account's saved statement password;
 *  4. the account has no balance for that day's end or later, so an old statement can't undo a newer one.
 * Banks and wallets only: card balances keep their own month chain.
 */

export type StatementBalanceOffer =
  | { kind: "confirm"; date: string; balance: number }
  /** Balances agree, but it can't be saved yet: why. */
  | { kind: "agrees"; reason: string }
  | { kind: "confirmed"; date: string }
  | null;

const NOTE = "From statement";

export async function getStatementBalanceOffer(session: ReconciliationSession): Promise<StatementBalanceOffer> {
  const date = session.stmt_end_date;
  const closing = session.stmt_closing_bal;
  if (closing == null || !/^\d{4}-\d{2}-\d{2}$/.test(date ?? "")) return null;
  if (!(await usesCheckpoints(session.account_id))) return null;

  const db = getDatabase();
  const own = await db.getFirstAsync<{ n: number }>(
    `SELECT COUNT(*) AS n FROM balance_checkpoints
      WHERE account_id = ? AND as_of_date = ? AND as_of_time = '23:59:59' AND note = ? AND deleted_at IS NULL;`,
    session.account_id,
    date,
    NOTE,
  );
  if ((own?.n ?? 0) > 0) return { kind: "confirmed", date };

  const book = await getBalanceBook(date);
  const account = book.accounts.get(session.account_id);
  const arth = account ? balanceAtCutoff(book, account) : null;
  if (arth == null || round2(arth) !== round2(closing)) return null;

  if (date >= todayIso()) return { kind: "agrees", reason: "The statement's last day isn't over yet." };
  if (session.origin === "email") {
    const email = session.email_message_id
      ? await db.getFirstAsync<{ genuine: string; reader: string | null }>(`SELECT genuine, reader FROM email_messages WHERE id = ?;`, session.email_message_id)
      : null;
    if (email?.genuine !== "pass") {
      return { kind: "agrees", reason: "The email's sender was confirmed only through forwarding, so this balance isn't saved." };
    }
    if (email.reader !== "saved_password") {
      return { kind: "agrees", reason: "The statement wasn't locked with your saved password, so this balance isn't saved." };
    }
  }
  const unmatched = await db.getFirstAsync<{ n: number }>(
    "SELECT COUNT(*) AS n FROM reconciliation_items WHERE session_id = ? AND status = 'unmatched';",
    session.id,
  );
  if ((unmatched?.n ?? 0) > 0) {
    return { kind: "agrees", reason: "Deal with the missing rows first, then the balance can be saved." };
  }
  const later = await db.getFirstAsync<{ n: number }>(
    `SELECT COUNT(*) AS n FROM balance_checkpoints
      WHERE account_id = ? AND deleted_at IS NULL
        AND (as_of_date > ? OR (as_of_date = ? AND as_of_time = '23:59:59'));`,
    session.account_id,
    date,
    date,
  );
  if ((later?.n ?? 0) > 0) return { kind: "agrees", reason: "This account already has a newer confirmed balance." };

  return { kind: "confirm", date, balance: round2(closing) };
}

/** Saves the statement's closing balance as confirmed at the end of its last day. */
export async function confirmStatementBalance(session: ReconciliationSession, userId: string): Promise<void> {
  const offer = await getStatementBalanceOffer(session);
  if (offer?.kind !== "confirm") throw new Error("This balance can't be saved now");
  await confirmBalanceOn({ accountId: session.account_id, userId, date: offer.date, balance: offer.balance, note: NOTE });
}
