/**
 * SMS Parser Service — orchestrates parsing raw SMS into structured data
 * and storing results in the pending_sms table.
 *
 * Flow:
 *  1. Receive RawSMS[] from sms-reader
 *  2. Parse each through bank-patterns
 *  3. Store parsed results in pending_sms table
 *  4. Return summary of what was found
 */

import { getDatabase } from "@/database";
import { generateUUID } from "@/utils/uuid";
import { parseBankSMS, inferPaymentMode, extractTime, annotateMoneySignals } from "./bank-patterns";
import type { ParsedSMS } from "./bank-patterns";
import type { RawSMS } from "./sms-reader";
import { inferAccountTypeFromKeywords } from "@/services/financial-account";
import { bumpDataVersion } from "@/services/settings";
import { harvestReminderHintFromParsed } from "@/services/public-data/reminder-hints";
import { tryTemplateMatch } from "@/services/public-data/sms-template-matcher";
import { V15_FLAGS } from "@/services/feature-flags";
import { isBankSender, looksLikeTransaction } from "./bank-senders";
import { hasSenderScopedUserTemplate } from "./user-sms-templates";
import { resolveBankFromSender } from "@/services/public-data/lookup";
import { logger } from "@/utils/logger";
import { isAiReadingOn } from "@/services/ai/ai-reading";

export interface UnmatchedSms {
  address: string;
  body: string;
  smsDate: number;
}

export interface ParseResult {
  /** Number of SMS successfully parsed */
  parsed: number;
  /** Number of SMS skipped (OTP, reminders, etc.) */
  skipped: number;
  /** Number of SMS that didn't match any pattern */
  unrecognized: number;
  /** Number of SMS already processed (duplicate) */
  duplicates: number;
  /** Errors encountered */
  errors: string[];
  /** The parsed items ready for review */
  items: ParsedItem[];
  /** SMS that didn't match any pattern (for scan run logging) */
  unrecognizedSms: UnmatchedSms[];
  /** SMS that were skipped (OTP, balance checks, etc.) */
  skippedSms: UnmatchedSms[];
}

export interface ParsedItem {
  pendingSmsId: string;
  parsed: ParsedSMS;
  rawBody: string;
  smsDate: number;
  /** The sender, for Scan history. */
  address?: string;
}

/**
 * Fill in what a parse doesn't carry itself: FD / counterparty signals, account type from
 * keywords, UPI P2M/P2A, payment mode and time. Runs after hardcoded and template parses —
 * here and when a new template reads messages from the Unrecognised backlog.
 */
export function enrichParsedSms(parsed: ParsedSMS, body: string): ParsedSMS {
  // FD events + counterparty name — hardcoded parses already have these;
  // this covers DB-template parses too.
  annotateMoneySignals(parsed, body);

  // Account type from the words. A pattern that set no type gets the keyword answer. A pattern
  // that said "savings" is only overridden by what the account digits are attached to ("Credit
  // Card XX1234") or a credit limit - not by "credit card" appearing anywhere, which used to turn
  // a savings A/c paying a card bill into a new credit-card account.
  const keywordType = inferAccountTypeFromKeywords(body, parsed.cardLast4);
  if (!parsed.accountType) {
    if (keywordType) parsed.accountType = keywordType;
  } else if (parsed.accountType === "savings" && keywordType && keywordType !== "savings") {
    const strong = keywordType === "credit_card"
      ? parsed.creditLimit != null || parsed.availableCreditLimit != null || /CREDIT\s*CARD[^0-9]{0,25}(?:X|\*|ENDING|NO)/i.test(body)
      : true;
    if (strong) parsed.accountType = keywordType;
  }

  // Detect UPI P2M/P2A subtype from raw SMS body
  if (
    (parsed.type === "upi_debit" || parsed.type === "upi_credit" || parsed.type === "debit") &&
    !parsed.upiSubtype
  ) {
    const upiMatch = body.match(/UPI\/(P2[MA])\//i);
    if (upiMatch) {
      parsed.upiSubtype = upiMatch[1].toUpperCase() === "P2M" ? "p2m" : "p2a";
    }
  }

  // V4: Infer payment mode from parsed data + raw SMS body
  if (!parsed.paymentMode) {
    parsed.paymentMode = inferPaymentMode(parsed, body);
  }

  // V4: Extract transaction time from raw SMS body
  if (!parsed.transactionTime) {
    parsed.transactionTime = extractTime(body);
  }
  return parsed;
}

/**
 * Parse a batch of raw SMS messages.
 * Stores each in pending_sms, skipping duplicates.
 * Returns a summary of results.
 */
export async function parseSmsBatch(
  userId: string,
  messages: RawSMS[],
  /** Called every few messages: how many have been looked at. */
  onProgress?: (done: number, total: number) => Promise<void> | void,
): Promise<ParseResult> {
  const db = getDatabase();
  const result: ParseResult = {
    parsed: 0,
    skipped: 0,
    unrecognized: 0,
    duplicates: 0,
    errors: [],
    items: [],
    unrecognizedSms: [],
    skippedSms: [],
  };

  let looked = 0;
  for (const sms of messages) {
    if (onProgress && looked % 25 === 0) await onProgress(looked, messages.length);
    looked++;
    try {
      // Check if already processed (by Android SMS _id)
      const existing = await db.getFirstAsync<{ id: string }>(
        "SELECT id FROM pending_sms WHERE sms_id = ?;",
        sms._id,
      );

      if (existing) {
        result.duplicates++;
        continue;
      }
      // Kept by hand from Scan history before any scan stored it (services/sms/correct-reading.ts):
      // the same message, so it takes the phone's id and isn't read a second time.
      const kept = await db.getFirstAsync<{ id: string }>(
        `SELECT id FROM pending_sms WHERE sms_id LIKE 'kept-%' AND sms_date = ? AND substr(body, 1, 500) = substr(?, 1, 500);`,
        sms.date,
        sms.body,
      );
      if (kept) {
        await db.runAsync(`UPDATE pending_sms SET sms_id = ? WHERE id = ?;`, sms._id, kept.id);
        result.duplicates++;
        continue;
      }

      // Parse the SMS body
      let parsed = parseBankSMS(sms.body);

      // v15 Phase 2 template fallback: if hardcoded BANK_PATTERNS missed, try
      // the DB-backed templates (system-seeded + user-authored).
      //
      // v15.7.0: Gate widened. Previously required isBankSender(). Now also
      // runs when the sender resolves to a bank via sms_sender_registry (which
      // user templates populate on save), OR when the body looks transactional
      // by keyword density. This lets user-authored templates actually catch
      // SMS from banks whose sender codes aren't in the hardcoded list.
      if (!parsed && V15_FLAGS.v15_sms_template_fallback) {
        const hardcodedBank = isBankSender(sms.address);
        let registeredBank: string | null = null;
        if (!hardcodedBank) {
          try {
            registeredBank = await resolveBankFromSender(sms.address);
          } catch {
            // Non-fatal — registry lookup is a hint.
          }
        }
        // v15.11.1: if a user template explicitly claims this sender,
        // bypass the "looksLikeTransaction" keyword gate. Wallet SMSes
        // (TataNeu NeuCoins, Amazon Pay Rewards, etc.) often lack the
        // bank-style keywords the heuristic checks for; the user's
        // decision to author a template IS the signal.
        const userClaimsSender = await hasSenderScopedUserTemplate(sms.address);
        const shouldTry =
          hardcodedBank ||
          registeredBank != null ||
          looksLikeTransaction(sms.body) ||
          userClaimsSender;
        if (shouldTry) {
          try {
            parsed = await tryTemplateMatch(sms.body, sms.address);
          } catch (e) {
            logger.warn("Template fallback failed (non-fatal):", e);
          }
        }
      }

      // v15.7.0: unparsed SMS that LOOK transactional are now persisted so
      // the user can see them in "Browse unrecognised SMS" and teach a
      // template. Heuristic: known bank sender OR body looks transactional.
      // This keeps promotional/OTP noise out while exposing everything that
      // might have been an expense.
      //
      // v15.11.1: also persist when a user template claims the sender —
      // the user should still see their wallet SMSes in the unrecognised
      // browser if the template (somehow) didn't match so they can debug.
      if (!parsed) {
        result.unrecognized++;
        result.unrecognizedSms.push({ address: sms.address, body: sms.body, smsDate: sms.date });
        const userClaimsSender = await hasSenderScopedUserTemplate(sms.address);
        const looksTransactional =
          isBankSender(sms.address) ||
          looksLikeTransaction(sms.body) ||
          userClaimsSender;
        if (looksTransactional) {
          try {
            const id = generateUUID();
            // Queued for on-device AI (services/ai/reading-queue.ts), which reads it while Arth
            // is open. Off, or a phone without the AI: it stays Unrecognised, as before.
            await db.runAsync(
              `INSERT INTO pending_sms (id, user_id, sms_id, address, body, sms_date, status, error_message, ai_status)
               VALUES (?, ?, ?, ?, ?, ?, 'failed', 'unrecognised', ?);`,
              id,
              userId,
              sms._id,
              sms.address,
              sms.body,
              sms.date,
              isAiReadingOn() ? "queued" : null,
            );
          } catch (e) {
            // If the insert itself fails, nothing to show the user — just log.
            logger.warn("Failed to persist unrecognised SMS (non-fatal):", e);
          }
        }
        continue;
      }

      enrichParsedSms(parsed, sms.body);

      if (parsed.skip) {
        result.skipped++;
        result.skippedSms.push({ address: sms.address, body: sms.body, smsDate: sms.date });
        // Still store it as "ignored" for audit trail
        const id = generateUUID();
        await db.runAsync(
          `INSERT INTO pending_sms (id, user_id, sms_id, address, body, sms_date, status)
           VALUES (?, ?, ?, ?, ?, ?, 'ignored');`,
          id,
          userId,
          sms._id,
          sms.address,
          sms.body,
          sms.date,
        );
        continue;
      }

      // Store as pending
      const id = generateUUID();
      await db.runAsync(
        `INSERT INTO pending_sms (id, user_id, sms_id, address, body, sms_date, status)
         VALUES (?, ?, ?, ?, ?, ?, 'pending');`,
        id,
        userId,
        sms._id,
        sms.address,
        sms.body,
        sms.date,
      );

      // v15: stage reminder-type parses into reminder_suggestions alongside
      // the existing forecast-expense path. No-op for non-reminder parses
      // and when the flag is off. Additive only.
      await harvestReminderHintFromParsed(parsed, sms.body).catch((e) =>
        logger.warn("Reminder-hint harvest failed (non-fatal):", e),
      );

      result.parsed++;
      result.items.push({
        pendingSmsId: id,
        parsed,
        rawBody: sms.body,
        smsDate: sms.date,
        address: sms.address,
      });
    } catch (e) {
      result.errors.push(
        `SMS ${sms._id}: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  if (result.parsed > 0 || result.skipped > 0) await bumpDataVersion();
  return result;
}

/**
 * Get all pending SMS entries that haven't been converted to expenses yet.
 */
export async function getPendingSmsEntries(userId: string): Promise<
  Array<{
    id: string;
    sms_id: string;
    address: string;
    body: string;
    sms_date: number;
    status: string;
    created_at: string;
  }>
> {
  const db = getDatabase();
  return db.getAllAsync(
    `SELECT id, sms_id, address, body, sms_date, status, created_at
     FROM pending_sms
     WHERE user_id = ? AND status = 'pending'
     ORDER BY sms_date DESC;`,
    userId,
  );
}

/**
 * Get all pending_sms records (all statuses) for diagnostics / recycle bin.
 */
export async function getAllSmsRecords(userId: string): Promise<
  Array<{
    id: string;
    sms_id: string;
    address: string;
    body: string;
    sms_date: number;
    status: string;
    expense_id: string | null;
    created_at: string;
  }>
> {
  const db = getDatabase();
  return db.getAllAsync(
    `SELECT id, sms_id, address, body, sms_date, status, expense_id, created_at
     FROM pending_sms
     WHERE user_id = ?
     ORDER BY sms_date DESC;`,
    userId,
  );
}

/**
 * Get count of pending SMS entries.
 */
export async function getPendingSmsCount(userId: string): Promise<number> {
  const db = getDatabase();
  const row = await db.getFirstAsync<{ count: number }>(
    "SELECT COUNT(*) as count FROM pending_sms WHERE user_id = ? AND status = 'pending';",
    userId,
  );
  return row?.count ?? 0;
}

/**
 * Mark a pending SMS entry as processed (linked to an expense).
 */
export async function markSmsProcessed(
  pendingSmsId: string,
  expenseId: string | null,
): Promise<void> {
  const db = getDatabase();
  await db.runAsync(
    `UPDATE pending_sms
     SET status = 'processed', expense_id = ?, processed_at = datetime('now')
     WHERE id = ?;`,
    expenseId,
    pendingSmsId,
  );
  await bumpDataVersion();
}

/**
 * Mark a pending SMS entry as ignored (credit, balance inquiry, etc.).
 */
export async function markSmsIgnored(pendingSmsId: string): Promise<void> {
  const db = getDatabase();
  await db.runAsync(
    `UPDATE pending_sms
     SET status = 'ignored', processed_at = datetime('now')
     WHERE id = ?;`,
    pendingSmsId,
  );
  await bumpDataVersion();
}

/**
 * Mark a pending SMS entry as failed.
 */
export async function markSmsFailed(
  pendingSmsId: string,
  errorMessage: string,
): Promise<void> {
  const db = getDatabase();
  await db.runAsync(
    `UPDATE pending_sms
     SET status = 'failed', error_message = ?, processed_at = datetime('now')
     WHERE id = ?;`,
    errorMessage,
    pendingSmsId,
  );
  await bumpDataVersion();
}

/**
 * Erase the transaction a message became: the ordinary delete first (loan EMI, bucket, reminder
 * and split-payment links are undone), then the permanent one, which clears everything that still
 * points at it in one database transaction. Stopped in between, it's simply in the recycle bin.
 */
async function eraseSmsTransaction(expenseId: string): Promise<void> {
  // Imported here: expense-crud reads SMS itself.
  const { deleteExpense, permanentlyDeleteExpense } = await import("@/services/expense-crud");
  const row = await getDatabase().getFirstAsync<{ deleted_at: string | null }>(
    "SELECT deleted_at FROM expenses WHERE id = ?;",
    expenseId,
  );
  if (!row) return;
  if (!row.deleted_at) await deleteExpense(expenseId);
  // Only its message is being read again, so someone paid back with it stays paid back. A row the
  // user had already put in the bin was undone, and stays undone.
  await permanentlyDeleteExpense(expenseId, { keepPayback: !row.deleted_at });
}

/**
 * Delete a pending_sms record.
 * Removes the dedup block so a future scan can re-detect the same SMS.
 * If the SMS produced an expense/credit row, that row is erased first, so a failure never
 * leaves a live transaction without its message (the next scan would add it again).
 * Callers should have warned the user about this cascade before invoking.
 */
export async function deleteSmsRecord(id: string): Promise<void> {
  const db = getDatabase();
  const row = await db.getFirstAsync<{ expense_id: string | null }>(
    "SELECT expense_id FROM pending_sms WHERE id = ?;",
    id,
  );
  if (row?.expense_id) await eraseSmsTransaction(row.expense_id);
  await db.runAsync("DELETE FROM pending_sms WHERE id = ?;", id);
  await bumpDataVersion();
}

/**
 * Look up the expense linked to an SMS record (if any), including amount and
 * account name. Used by delete-SMS dialogs to warn users about cascade.
 */
export async function getSmsLinkedExpenseInfo(smsId: string): Promise<{
  amount: number;
  nature: string;
  accountLabel: string | null;
} | null> {
  const db = getDatabase();
  const row = await db.getFirstAsync<{
    amount: number;
    nature: string;
    account_label: string | null;
    bank_name: string | null;
    account_identifier: string | null;
  }>(
    `SELECT e.amount, e.nature, a.account_label, a.bank_name, a.account_identifier
     FROM pending_sms p
     JOIN expenses e ON e.id = p.expense_id
     LEFT JOIN financial_accounts a ON a.id = e.account_id
     WHERE p.id = ?;`,
    smsId,
  );
  if (!row) return null;
  const accountLabel =
    row.account_label ||
    (row.bank_name && row.account_identifier
      ? `${row.bank_name} ****${row.account_identifier}`
      : row.bank_name) ||
    null;
  return { amount: row.amount, nature: row.nature, accountLabel };
}

/**
 * Delete all pending_sms records for a user.
 * Removes all dedup blocks so a future scan can re-detect SMS. Also erases any
 * expenses/credits made from these SMS, each with its own record; stopped part-way, what's
 * left is untouched. Callers should warn the user about the cascade.
 */
export async function deleteAllSmsRecords(userId: string): Promise<number> {
  const db = getDatabase();
  const before = await db.getFirstAsync<{ n: number }>("SELECT COUNT(*) AS n FROM pending_sms WHERE user_id = ?;", userId);
  const linkedRows = await db.getAllAsync<{ expense_id: string }>(
    "SELECT DISTINCT expense_id FROM pending_sms WHERE user_id = ? AND expense_id IS NOT NULL;",
    userId,
  );
  for (const { expense_id } of linkedRows) await eraseSmsTransaction(expense_id);
  // A record a scan linked to a new transaction meanwhile stays with it.
  await db.runAsync(
    "DELETE FROM pending_sms WHERE user_id = ? AND (expense_id IS NULL OR expense_id NOT IN (SELECT id FROM expenses));",
    userId,
  );
  const total = before?.n ?? 0;
  if (total > 0) await bumpDataVersion();
  return total;
}

/**
 * Clear only unrecognised SMS records (those that never became expenses).
 * Safe to call — doesn't delete any linked expenses or credits.
 */
export async function clearUnrecognisedSms(userId: string): Promise<number> {
  const db = getDatabase();
  const result = await db.runAsync(
    "DELETE FROM pending_sms WHERE user_id = ? AND expense_id IS NULL;",
    userId,
  );
  return result.changes;
}
