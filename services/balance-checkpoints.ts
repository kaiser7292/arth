import { getDatabase } from "@/database";
import { balanceAtCutoff, getBalanceBook, isBankType, openingOf, closingOf } from "@/services/balance-book";
import { bumpDataVersion } from "@/services/settings";
import { localClock, todayIso } from "@/utils/local-date";
import { round2 } from "@/utils/math";
import { generateUUID } from "@/utils/uuid";

/** Writing balance checkpoints. Reading balances is services/balance-book.ts. */

/** Accounts whose confirmed balance is a checkpoint: banks and wallets. Others take an adjustment entry. */
export async function usesCheckpoints(accountId: string): Promise<boolean> {
  const a = await getDatabase().getFirstAsync<{ account_type: string }>("SELECT account_type FROM financial_accounts WHERE id = ?;", accountId);
  return isBankType(a?.account_type);
}

/**
 * The user says this is what's in the account now. Returns the difference from what Arth had, or 0
 * when Arth had no balance.
 */
export async function confirmBalance(params: {
  accountId: string;
  userId: string;
  balance: number;
  note?: string | null;
}): Promise<number> {
  const now = new Date();
  const date = todayIso();
  const book = await getBalanceBook(date);
  const account = book.accounts.get(params.accountId);
  if (!account) throw new Error("That account isn't here any more");
  const before = balanceAtCutoff(book, account);
  const balance = round2(params.balance);
  const at = now.toISOString();
  await getDatabase().runAsync(
    `INSERT INTO balance_checkpoints (id, user_id, account_id, as_of_date, as_of_time, balance, source, note, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'confirmed', ?, ?, ?);`,
    generateUUID(),
    params.userId,
    params.accountId,
    date,
    localClock(now),
    balance,
    params.note?.trim() || null,
    at,
    at,
  );
  bumpDataVersion();
  return before == null ? 0 : round2(balance - before);
}

/**
 * A balance that was true at the end of a past day, such as a statement's closing balance
 * (docs/EMAIL_IMAP_PROPOSAL.md, 10.2). Saved at 23:59:59 that day. Refused when the account already
 * has a balance after that day, so an older statement can never undo a later one.
 * Returns the difference from what Arth had at that moment, or 0 when Arth had no balance.
 */
export async function confirmBalanceOn(params: {
  accountId: string;
  userId: string;
  date: string;
  balance: number;
  note?: string | null;
}): Promise<number> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(params.date)) throw new Error("Not a date");
  // Today isn't over: a 23:59:59 balance would hold back everything still to come today.
  if (params.date >= todayIso()) throw new Error("That day isn't over yet");
  if (!(await usesCheckpoints(params.accountId))) throw new Error("Only banks and wallets keep a confirmed balance");
  const db = getDatabase();
  const later = await db.getFirstAsync<{ n: number }>(
    `SELECT COUNT(*) AS n FROM balance_checkpoints
      WHERE account_id = ? AND deleted_at IS NULL
        AND (as_of_date > ? OR (as_of_date = ? AND as_of_time = '23:59:59'));`,
    params.accountId,
    params.date,
    params.date,
  );
  if ((later?.n ?? 0) > 0) throw new Error("This account already has a balance for that day or later");
  const book = await getBalanceBook(params.date);
  const account = book.accounts.get(params.accountId);
  if (!account) throw new Error("That account isn't here any more");
  const before = balanceAtCutoff(book, account);
  const balance = round2(params.balance);
  const at = new Date().toISOString();
  await db.runAsync(
    `INSERT INTO balance_checkpoints (id, user_id, account_id, as_of_date, as_of_time, balance, source, note, created_at, updated_at)
     VALUES (?, ?, ?, ?, '23:59:59', ?, 'confirmed', ?, ?, ?);`,
    generateUUID(),
    params.userId,
    params.accountId,
    params.date,
    balance,
    params.note?.trim() || null,
    at,
    at,
  );
  bumpDataVersion();
  return before == null ? 0 : round2(balance - before);
}

/** The balance at the start of a date (a start date): replaces one already given for that moment. */
export async function setBalanceAtStartOf(params: {
  accountId: string;
  userId: string;
  date: string;
  balance: number;
  source: "opening" | "kept";
}): Promise<void> {
  const db = getDatabase();
  const at = new Date().toISOString();
  await db.withTransactionAsync(async () => {
    await db.runAsync(
      `UPDATE balance_checkpoints SET deleted_at = ?, updated_at = ?
        WHERE account_id = ? AND as_of_date = ? AND as_of_time IS NULL AND deleted_at IS NULL;`,
      at, at, params.accountId, params.date,
    );
    await db.runAsync(
      `INSERT INTO balance_checkpoints (id, user_id, account_id, as_of_date, as_of_time, balance, source, created_at, updated_at)
       VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?);`,
      generateUUID(), params.userId, params.accountId, params.date, round2(params.balance), params.source, at, at,
    );
  });
  bumpDataVersion();
}

/** Forget a confirmed balance: the account goes back to counting from the one before it. */
export async function removeCheckpoint(id: string): Promise<void> {
  await getDatabase().runAsync(
    "UPDATE balance_checkpoints SET deleted_at = datetime('now'), updated_at = datetime('now') WHERE id = ? AND deleted_at IS NULL;",
    id,
  );
  bumpDataVersion();
}

/**
 * A transaction just added for `date` with no time of its own, on a day the account's balance was
 * confirmed: Arth can't tell whether that balance already included it. Returns the latest one to ask about.
 */
export async function confirmedBalanceToAskAbout(accountId: string, date: string): Promise<{ balance: number; time: string; name: string } | null> {
  if (!(await usesCheckpoints(accountId))) return null;
  return getDatabase().getFirstAsync<{ balance: number; time: string; name: string }>(
    `SELECT c.balance, c.as_of_time AS time, COALESCE(NULLIF(fa.account_label, ''), fa.bank_name) AS name
       FROM balance_checkpoints c JOIN financial_accounts fa ON fa.id = c.account_id
      WHERE c.account_id = ? AND c.as_of_date = ? AND c.as_of_time IS NOT NULL AND c.deleted_at IS NULL
      ORDER BY as_of_time DESC LIMIT 1;`,
    accountId,
    date,
  );
}

/** The user said the confirmed balance already included these. Not an edit: an open screen's copy stays valid. */
export async function markInConfirmedBalance(ids: { expenses?: string[]; transfers?: string[] }): Promise<void> {
  const db = getDatabase();
  for (const id of ids.expenses ?? []) await db.runAsync("UPDATE expenses SET in_confirmed_balance = 1 WHERE id = ?;", id);
  for (const id of ids.transfers ?? []) await db.runAsync("UPDATE account_transfers SET in_confirmed_balance = 1 WHERE id = ?;", id);
  bumpDataVersion();
}

// ── Checking the figures kept from before checkpoints ──

export interface CarriedBalance {
  checkpointId: string;
  accountId: string;
  /** Today's balance as it stands, counting from the figure Arth had before. */
  kept: number;
  /** Today's balance worked out from the last balance the user gave. */
  recalculated: number;
}

/** Accounts whose balance was kept from before migration 102 and differs from a fresh count. */
export async function getCarriedBalances(): Promise<CarriedBalance[]> {
  const month = todayIso().slice(0, 7);
  const book = await getBalanceBook();
  const out: CarriedBalance[] = [];
  // Only accounts Update balances can list: a closed one would leave a question nobody can answer.
  const open = new Set((await getDatabase().getAllAsync<{ id: string }>("SELECT id FROM financial_accounts WHERE is_active = 1 AND closed_at IS NULL;")).map((r) => r.id));
  for (const a of book.accounts.values()) {
    if (!open.has(a.id)) continue;
    const i = a.anchors.findIndex((x) => x.source === "carried");
    // Once a later balance is confirmed the carried one no longer decides today's.
    if (i < 0 || i !== a.anchors.length - 1) continue;
    const kept = closingOf(a, month);
    if (kept == null) continue;
    // Without it, its own transactions would count from the anchor before (or back from nothing).
    const carried = a.anchors[i];
    const without = { ...a, anchors: a.anchors.slice(0, i), cells: a.cells.map((c) => (c.seg > i ? { ...c, seg: i } : c)) };
    const fresh = openingOf(without, carried.date.slice(0, 7));
    if (fresh == null) continue;
    const recalculated = round2(kept - carried.balance + fresh);
    if (Math.abs(recalculated - kept) < 1) continue;
    out.push({ checkpointId: carried.id, accountId: a.id, kept, recalculated });
  }
  return out;
}

/** The user looked at a carried figure and it's the right one. */
export async function keepCarried(checkpointId: string): Promise<void> {
  await getDatabase().runAsync(
    "UPDATE balance_checkpoints SET source = 'kept', updated_at = datetime('now') WHERE id = ? AND source = 'carried';",
    checkpointId,
  );
  bumpDataVersion();
}
