/**
 * SMS-to-Expense converter.
 * Takes a parsed SMS result and creates a pending expense record.
 *
 * The expense is created with:
 *  - source: 'sms_auto'
 *  - status: 'pending_review' (user must approve in review queue)
 *  - raw_source_text: the original SMS body (stored for reference)
 *
 * Security: Only last 4 digits of card/account stored.
 * Full SMS body is stored in raw_source_text for user reference
 * but never logged or transmitted.
 */

import { claimSmsForUpiPayment, withUpiPaymentsHeld } from "@/services/upi-pay";
import { isBeforeStartDate } from "@/services/start-date";
import { cleanDueLabel } from "@/services/sms/due-description";
import { FILL_MODE_FROM_ACCOUNT_SQL } from "@/services/expense-defaults";
import { createTransfer } from "@/services/account-transfer";
import { getDatabase } from "@/database";
import { autoPopulateAccountMode, findPaymentModeByType } from "@/services/account-master";
import { findMatchingForecast, findRefundTarget } from "@/services/expense";
import { applyPartPaymentToRepaymentForecast, findMatchingRepaymentForecast, markRepaymentAsPaid } from "@/services/expense-forecasts";
import { discoverOrUpdateAccount, handlePaymentReceived, linkExpenseToAccount, updateAccountDues, updateAccountFromSMS, updateNachInfo } from "@/services/financial-account";
import { cleanMerchantName, normalizeMerchantName } from "@/services/merchant-alias";
import { bumpDataVersion } from "@/services/settings";
import { categorizeByMerchant } from "@/services/smart-categorizer";
import { applyAllRules, applyRuleLinkActions, applyRuleTags, stampApplication } from "@/services/smart-rules";
import { splitExistingExpense } from "@/services/expense-splits";
import type { SplitConfig } from "@/services/expense-types";
import { formatLocalDate } from "@/utils/fiscal-year";
import { logger } from "@/utils/logger";
import { generateUUID } from "@/utils/uuid";
import type { ParsedSMS } from "./bank-patterns";
import { detectInvestmentWithdrawal, detectSip, inferCreditKind, sipFundLabel } from "./money-signals";
import { resolveFdClosure, resolveSelfTransfer, setMoneyEvent } from "@/services/money-events";
import { markSmsFailed, markSmsIgnored, markSmsProcessed } from "./sms-parser";
import { isAiJobOn } from "@/services/ai/ai-reading";
import { queueAiJob } from "@/services/ai/jobs";
import { worthAsking } from "@/services/ai/tasks/payment-context";
import { todayIso } from "@/utils/local-date";

export interface SmsExpenseResult {
  success: boolean;
  expenseId: string | null;
  isCredit: boolean;
  error: string | null;
  /** IDs of all smart rules that fired for this expense (in priority order). */
  appliedRuleIds?: string[] | null;
}

/**
 * Create a pending expense from a parsed SMS.
 *
 * @param userId - User ID
 * @param pendingSmsId - ID in the pending_sms table (for linking)
 * @param parsed - Structured data extracted from SMS
 * @param rawBody - Original SMS text
 */
export async function createExpenseFromSms(
  userId: string,
  pendingSmsId: string,
  parsed: ParsedSMS,
  rawBody: string,
  smsDate?: number,
): Promise<SmsExpenseResult> {
  // While a "Pay by UPI" payment is open, its answer and its SMS must not be recorded at once.
  return withUpiPaymentsHeld(() => createFromSms(userId, pendingSmsId, parsed, rawBody, smsDate));
}

async function createFromSms(
  userId: string,
  pendingSmsId: string,
  parsed: ParsedSMS,
  rawBody: string,
  smsDate?: number,
): Promise<SmsExpenseResult> {
  // A message about an account the user chose to ignore is dropped here, whatever route it came by.
  {
    const { isIgnoredAccount } = await import("@/services/account-ignore");
    if (isIgnoredAccount(parsed.bank, parsed.cardLast4)) {
      await markSmsIgnored(pendingSmsId);
      return { success: true, expenseId: null, isCredit: false, error: null };
    }
  }

  // Before the start date: not read at all. Removed rather than marked, so that moving the date back
  // and scanning again finds it.
  if (isBeforeStartDate(parsed.date ?? (smsDate ? formatLocalDate(new Date(smsDate)) : null))) {
    await getDatabase().runAsync(`DELETE FROM pending_sms WHERE id = ?;`, pendingSmsId);
    return { success: true, expenseId: null, isCredit: false, error: null };
  }

  // Don't create expenses for skipped SMS or balance inquiries.
  // For balance_inquiry, still update the account's last_known_balance /
  // credit_limit so the app reflects the most recent bank-reported balance
  // even though no expense is created.
  const IGNORED_TYPES = ["balance_inquiry"] as const;
  if (parsed.skip || (IGNORED_TYPES as readonly string[]).includes(parsed.type)) {
    if (parsed.type === "balance_inquiry") {
      // The message's own day, so an older balance read later (a history scan) never counts as today's.
      const dated = parsed.date ? parsed : { ...parsed, date: smsDate ? formatLocalDate(new Date(smsDate)) : null };
      const accountId = await discoverOrUpdateAccount(userId, dated, pendingSmsId);
      // A pension balance (EPFO "TOTAL BALANCE") is the account's true figure: match it.
      if (accountId && dated.accountType === "pension" && dated.availableBalance != null) {
        try {
          const { matchBalanceFromSms } = await import("@/services/balance-update");
          await matchBalanceFromSms(userId, accountId, dated.availableBalance, "EPFO balance from SMS");
        } catch (e) {
          logger.warn("Matching the pension balance from SMS failed (non-fatal):", e);
        }
      }
    }
    await markSmsIgnored(pendingSmsId);
    return { success: true, expenseId: null, isCredit: false, error: null };
  }

  // An alert email may have added this transaction already (docs/EMAIL_IMAP_PROPOSAL.md 7.4): the
  // SMS joins it rather than adding a second one, and changes nothing on it.
  try {
    const own = await getDatabase().getFirstAsync<{ sms_id: string }>(`SELECT sms_id FROM pending_sms WHERE id = ?;`, pendingSmsId);
    if (own && !own.sms_id.startsWith("email:")) {
      const { findEmailTransactionForSms, joinSmsToEmail } = await import("@/services/email/sms-join");
      const joined = await findEmailTransactionForSms(parsed, smsDate ? formatLocalDate(new Date(smsDate)) : null);
      if (joined) {
        // The SMS still brings the account's latest balance ("Avl Bal"), which alert emails rarely
        // carry. Only the joined transaction's own account is updated: no account is created,
        // reactivated or re-typed here.
        try {
          if (joined.accountId) await updateAccountFromSMS(joined.accountId, parsed, pendingSmsId);
        } catch (e) {
          logger.warn("Balance from a joined SMS wasn't saved (non-fatal):", e);
        }
        await joinSmsToEmail(pendingSmsId, joined);
        return { success: true, expenseId: null, isCredit: false, error: null };
      }
    }
  } catch (e) {
    logger.warn("Checking for a transaction from email failed (non-fatal):", e);
  }

  // Credit SMS — create a pending_review credit expense.
  // Account is NOT created here; it's resolved (or created) only if the user
  // approves the credit in the review queue. If an account already exists for
  // this (bank, cardLast4), link it immediately so the user sees the context.
  if (parsed.type === "credit" || parsed.type === "upi_credit") {
    if (!parsed.amount) {
      await markSmsIgnored(pendingSmsId);
      return { success: true, expenseId: null, isCredit: true, error: null };
    }

    const db = getDatabase();
    const expenseId = generateUUID();
    const date = parsed.date ?? (smsDate ? formatLocalDate(new Date(smsDate)) : formatLocalDate(new Date()));
    const transactionTime = parsed.transactionTime ?? "00:00:00";
    const now = new Date().toISOString(); // Local time in ISO format

    // An FD maturity credit the app already queued for review
    // (materialiseMaturedInvestments) is the same money as this SMS — fill it
    // in from the SMS instead of adding a duplicate credit.
    const fdTolerance = Math.max(parsed.amount * 0.005, 1);
    const cardLast4 = parsed.cardLast4 ?? null;
    const fdMatch = await db.getFirstAsync<{ id: string }>(
      `SELECT e.id FROM expenses e
       JOIN investment_schedule_entries se ON se.linked_expense_id = e.id AND se.status = 'scheduled'
       JOIN financial_accounts fa ON fa.id = e.account_id
       WHERE e.user_id = ? AND e.nature = 'credit' AND e.status = 'pending_review'
         AND e.deleted_at IS NULL AND e.raw_source_text IS NULL
         AND e.amount >= ? AND e.amount <= ?
         AND e.date >= date(?, '-7 day') AND e.date <= date(?, '+3 day')
         AND (? IS NULL OR fa.account_identifier = ? OR fa.account_identifier LIKE '%' || ?)
       ORDER BY ABS(e.amount - ?) ASC
       LIMIT 1;`,
      userId,
      parsed.amount - fdTolerance,
      parsed.amount + fdTolerance,
      date,
      date,
      cardLast4,
      cardLast4,
      cardLast4,
      parsed.amount,
    );
    if (fdMatch) {
      await db.runAsync(
        `UPDATE expenses SET amount = ?, date = ?, transaction_time = ?, raw_source_text = ?, updated_at = datetime('now') WHERE id = ?;`,
        parsed.amount,
        date,
        transactionTime,
        rawBody,
        fdMatch.id,
      );
      await markSmsProcessed(pendingSmsId, fdMatch.id);
      await bumpDataVersion();
      return { success: true, expenseId: fdMatch.id, isCredit: true, error: null };
    }

    await db.runAsync(
      `INSERT INTO expenses (id, user_id, amount, currency, description, merchant_name, raw_merchant_name, date, transaction_time, nature, credit_kind, source, status, raw_source_text, created_at)
       VALUES (?, ?, ?, 'INR', ?, ?, ?, ?, ?, 'credit', ?, 'sms_auto', 'pending_review', ?, ?);`,
      expenseId,
      userId,
      parsed.amount,
      null,
      parsed.merchant ?? null,
      parsed.merchant ?? null,
      date,
      transactionTime,
      parsed.fdEvent === "closure" ? null : inferCreditKind(rawBody),
      rawBody,
      now,
    );
    // Best-effort link to an existing account (no creation).
    await linkExpenseToAccount(userId, expenseId, parsed.cardLast4, parsed.bank, parsed.accountNickname);
    // The template's default payment mode applies to money in too (it used to reach only
    // spending). Applied before Smart Rules, so a rule can still override it.
    if (parsed._matchedTemplateId) {
      try {
        const row = await db.getFirstAsync<{ default_payment_mode_id: string | null }>(
          `SELECT default_payment_mode_id FROM sms_template_patterns WHERE id = ?;`,
          parsed._matchedTemplateId,
        );
        if (row?.default_payment_mode_id) {
          await db.runAsync(`UPDATE expenses SET payment_mode_id = ? WHERE id = ? AND payment_mode_id IS NULL;`, row.default_payment_mode_id, expenseId);
        }
      } catch {
        // Non-fatal - payment mode is optional
      }
    }
    const appliedRuleIds = await applyRulesToSmsCredit(expenseId, rawBody, { allowAutoApprove: parsed.parseSource !== "ai" });

    // Not income: an FD paying out, or the user's own money arriving from another account.
    try {
      if (parsed.fdEvent === "closure") await resolveFdClosure(userId, expenseId, parsed);
      else if (detectInvestmentWithdrawal(parsed.type, parsed.merchant, rawBody)) {
        await setMoneyEvent(expenseId, "investment_withdrawal");
      } else await resolveSelfTransfer(userId, expenseId, "credit", parsed);
    } catch (e) {
      logger.warn("Credit money-event resolution failed (non-fatal):", e);
    }

    await markSmsProcessed(pendingSmsId, expenseId);
    await bumpDataVersion();
    return { success: true, expenseId, isCredit: true, error: null, appliedRuleIds };
  }

  // NACH bounce — flag but don't create an expense
  if (parsed.type === "nach_bounce") {
    await discoverOrUpdateAccount(userId, parsed, pendingSmsId);
    // A bounced SIP is worth a heads-up — but only for a fresh SMS, not one found by a history scan.
    const ageMs = smsDate ? Date.now() - smsDate : Infinity;
    if (ageMs <= 3 * 24 * 60 * 60 * 1000 && detectSip("nach_debit", parsed.merchant, rawBody)) {
      try {
        const { sendLocalNotification } = await import("@/services/notifications");
        await sendLocalNotification(
          `SIP to ${sipFundLabel(parsed.merchant, rawBody)} bounced`,
          `Check the balance in ${parsed.bank}${parsed.cardLast4 ? ` ··${parsed.cardLast4}` : ""} so the next one goes through.`,
        );
      } catch (e) {
        logger.warn("SIP bounce notification failed (non-fatal):", e);
      }
    }
    await markSmsProcessed(pendingSmsId, null);
    return { success: true, expenseId: null, isCredit: false, error: null };
  }

  // Payment received (CC bill payment).
  //
  // Matching ladder (most-specific → most-generic):
  //  1. Open repayment FORECAST on this CC, amount within ±0.5%
  //     → if a matching savings debit exists too, execute markRepaymentAsPaid
  //       (transfer + dues) and we're done.
  //     → if no matching savings debit, create a pending_review credit linked
  //       to the forecast (matched_forecast_id). User picks source account in
  //       the review queue, which then triggers markRepaymentAsPaid.
  //  2. No forecast match → look for a recent savings debit with the same
  //     amount (existing behavior) → reclassify it as a transfer.
  //  3. No signal at all → land as pending_review credit so the user can
  //     approve/reject and supply a source account manually. (Previously we
  //     auto-approved, which was too aggressive — user couldn't review.)
  if (parsed.type === "payment_received") {
    if (!parsed.amount) {
      await markSmsIgnored(pendingSmsId);
      return { success: true, expenseId: null, isCredit: false, error: null };
    }

    const db = getDatabase();
    const date = parsed.date ?? (smsDate ? formatLocalDate(new Date(smsDate)) : formatLocalDate(new Date()));
    const transactionTime = parsed.transactionTime ?? "00:00:00";

    // Resolve/create the CC account (authoritative for the ledger side).
    const ccAccountId = await discoverOrUpdateAccount(userId, parsed, pendingSmsId);
    if (ccAccountId) {
      await handlePaymentReceived(ccAccountId, parsed);
    }

    // Step 1: check for a matching repayment forecast on this CC (±0.5%).
    const forecastMatch = ccAccountId
      ? await findMatchingRepaymentForecast(userId, ccAccountId, parsed.amount, date)
      : null;

    // Step 1b: no bill matches the amount — a part payment reduces the open bill to what's
    // still due. The payment itself is then recorded as below (transfer or review credit).
    if (!forecastMatch && ccAccountId) {
      try {
        await applyPartPaymentToRepaymentForecast(userId, ccAccountId, parsed.amount, date);
      } catch (e) {
        logger.warn("Part-payment forecast update failed (non-fatal):", e);
      }
    }

    // Step 2: look for a recent savings debit with the same amount (±0.5%)
    // that could be the other side of this payment.
    const tolerance = Math.max(parsed.amount * 0.005, 0.01);
    const minAmount = parsed.amount - tolerance;
    const maxAmount = parsed.amount + tolerance;
    const savingsMatch = await db.getFirstAsync<{ id: string; account_id: string }>(
      `SELECT e.id, e.account_id FROM expenses e
       INNER JOIN financial_accounts fa ON fa.id = e.account_id
       WHERE fa.user_id = ? AND fa.is_active = 1
         AND fa.account_type = 'savings'
         AND e.nature = 'realized' AND e.status IN ('approved','pending_review')
         AND e.deleted_at IS NULL
         AND e.amount >= ? AND e.amount <= ?
         AND e.date >= date(?, '-2 day')
         AND e.date <= date(?, '+2 day')
       ORDER BY ABS(e.amount - ?) ASC, ABS(julianday(e.date) - julianday(?)) ASC
       LIMIT 1;`,
      userId,
      minAmount,
      maxAmount,
      date,
      date,
      parsed.amount,
      date,
    );

    // Case A: forecast found + source account known → run the Pay flow.
    if (forecastMatch && savingsMatch && ccAccountId) {
      try {
        await markRepaymentAsPaid(forecastMatch.id, savingsMatch.account_id);
        // Soft-delete the realized savings debit; the transfer now represents
        // that movement correctly.
        await db.runAsync(
          `UPDATE expenses SET deleted_at = datetime('now'), updated_at = datetime('now') WHERE id = ?;`,
          savingsMatch.id,
        );
        await markSmsProcessed(pendingSmsId, null);
        await bumpDataVersion();
        return { success: true, expenseId: forecastMatch.id, isCredit: true, error: null };
      } catch {
        // Fall through to Case B if the pay flow failed.
      }
    }

    // Case B: forecast matched but no source account in SMS → create a
    // pending_review credit linked to the forecast so the user picks the
    // source account in the review queue.
    // Case C: no forecast matched but savings debit matched → reclassify
    // the savings debit as a transfer (existing behavior, widened tolerance).
    // Case D: neither matched → pending_review credit, user approves manually.

    const parts: string[] = [];
    if (parsed.bank) parts.push(parsed.bank);
    parts.push("(CC Bill Payment)");
    const description = parts.join(" ") || "Credit card bill payment";

    if (!forecastMatch && savingsMatch && ccAccountId) {
      // Case C: clean transfer flow — no review queue, SMS is authoritative.
      const transferId = await createTransfer({
        userId,
        fromAccountId: savingsMatch.account_id,
        toAccountId: ccAccountId,
        amount: parsed.amount,
        description: `CC bill payment — ${parsed.bank ?? ""}`.trim(),
        date,
        linkedExpenseId: savingsMatch.id,
        source: "sms_auto",
      });
      await db.runAsync(
        `UPDATE expenses SET deleted_at = datetime('now'), updated_at = datetime('now') WHERE id = ?;`,
        savingsMatch.id,
      );
      await markSmsProcessed(pendingSmsId, null);
      await bumpDataVersion();
      return { success: true, expenseId: transferId, isCredit: true, error: null };
    }

    // Case B or D: land as pending_review credit on the CC ledger. The
    // review queue shows these under Auto-Detected; if matched_forecast_id
    // is set the approval UI can route through markRepaymentAsPaid with an
    // account picker.
    const expenseId = generateUUID();
    const now = new Date().toISOString(); // Local time in ISO format
    await db.runAsync(
      `INSERT INTO expenses (id, user_id, amount, currency, description, merchant_name, raw_merchant_name, account_id, date, transaction_time, nature, source, status, raw_source_text, matched_forecast_id, created_at)
       VALUES (?, ?, ?, 'INR', ?, ?, ?, ?, ?, ?, 'credit', 'sms_auto', 'pending_review', ?, ?, ?);`,
      expenseId,
      userId,
      parsed.amount,
      description,
      parsed.merchant ?? "CC Bill Payment",
      parsed.merchant ?? null,
      ccAccountId ?? null,
      date,
      transactionTime,
      rawBody,
      forecastMatch?.id ?? null,
      now,
    );
    if (!ccAccountId) {
      await linkExpenseToAccount(userId, expenseId, parsed.cardLast4, parsed.bank, parsed.accountNickname);
    }
    // No auto-approve here: approving a forecast-linked CC payment needs the
    // source-account picker in the review queue.
    const appliedRuleIds = await applyRulesToSmsCredit(expenseId, rawBody, { allowAutoApprove: false });
    // The bank's side of this payment may already be a transfer to this card: join it.
    try {
      const { attachCreditToWaitingTransfer } = await import("@/services/transfer-detect");
      await attachCreditToWaitingTransfer(userId, expenseId);
    } catch (e) {
      logger.warn("Card payment to transfer failed (non-fatal):", e);
    }

    await markSmsProcessed(pendingSmsId, expenseId);
    await bumpDataVersion();
    return { success: true, expenseId, isCredit: true, error: null, appliedRuleIds };
  }

  // Derive fallback date from SMS metadata timestamp (or today if unavailable)
  const fallbackDate = smsDate
    ? formatLocalDate(new Date(smsDate))
    : formatLocalDate(new Date());

  const REALIZED_TYPES = ["debit", "standing_instruction", "nach_debit", "upi_debit"] as const;
  const REFUND_TYPE = "refund";
  const FORECAST_TYPES = ["standing_instruction_reminder", "emi_reminder", "amount_due_reminder"] as const;

  const isRealized = (REALIZED_TYPES as readonly string[]).includes(parsed.type);
  const isRefund = parsed.type === REFUND_TYPE;
  const isForecast = (FORECAST_TYPES as readonly string[]).includes(parsed.type);

  if (!isRealized && !isRefund && !isForecast) {
    return { success: true, expenseId: null, isCredit: false, error: null };
  }

  try {
    const db = getDatabase();

    // Normalize merchant name: strip prefixes, apply user aliases
    const rawMerchantName = parsed.merchant ? cleanMerchantName(parsed.merchant) : null;
    const normalizedMerchant = await normalizeMerchantName(userId, parsed.merchant);
    const parsedWithNormalizedMerchant = { ...parsed, merchant: normalizedMerchant };
    const description = buildDescription(parsedWithNormalizedMerchant);

    // Smart categorization: auto-assign category from merchant name
    const categorization = await categorizeByMerchant(userId, normalizedMerchant);
    let categoryId: string | null = categorization.categoryId;

    // Discover or update the financial account from this SMS
    const accountId = await discoverOrUpdateAccount(userId, parsed, pendingSmsId);

    // V4: Resolve payment mode from parsed SMS detection
    let paymentModeId: string | null = null;
    if (parsed.paymentMode) {
      const mode = await findPaymentModeByType(userId, parsed.paymentMode);
      if (mode) {
        paymentModeId = mode.id;
        // Auto-populate account ↔ payment mode link table
        if (accountId) {
          await autoPopulateAccountMode(accountId, mode.id);
        }
      }
    }
    // Override with the template's default payment mode when a user template matched.
    // User-set preference wins over whatever the parser auto-detected.
    if (parsed._matchedTemplateId) {
      try {
        const row = await db.getFirstAsync<{ default_payment_mode_id: string | null }>(
          `SELECT default_payment_mode_id FROM sms_template_patterns WHERE id = ?;`,
          parsed._matchedTemplateId,
        );
        if (row?.default_payment_mode_id) {
          paymentModeId = row.default_payment_mode_id;
          if (accountId) {
            await autoPopulateAccountMode(accountId, paymentModeId);
          }
        }
      } catch {
        // Non-fatal — payment mode is optional
      }
    }

    // V4: Transaction time from SMS (defaults to 00:00:00 for formats without time)
    const transactionTime = parsed.transactionTime ?? "00:00:00";

    // For NACH debits, also update NACH mandate info on the account
    if (parsed.type === "nach_debit" && accountId && parsed.merchant) {
      await updateNachInfo(accountId, parsed.merchant, parsed.amount);
    }

    // For refund SMS, create a realized expense and try to link to original
    if (isRefund) {
      const date = parsed.date ?? fallbackDate;
      const expenseId = generateUUID();

      // Try to find the original expense this refund relates to
      const originalExpense = await findRefundTarget(
        userId,
        parsed.amount,
        parsed.cardLast4,
        date,
      );
      const now = new Date().toISOString(); // Local time in ISO format

      await db.runAsync(
        `INSERT INTO expenses (id, user_id, amount, currency, description, merchant_name, raw_merchant_name, category_id, payment_mode_id, date, transaction_time, nature, source, status, raw_source_text, refund_of_expense_id, created_at)
         VALUES (?, ?, ?, 'INR', ?, ?, ?, ?, ?, ?, ?, 'credit', 'sms_auto', 'pending_review', ?, ?, ?);`,
        expenseId,
        userId,
        parsed.amount,
        description,
        normalizedMerchant ?? null,
        rawMerchantName,
        categoryId,
        paymentModeId,
        date,
        transactionTime,
        rawBody,
        originalExpense?.id ?? null,
        now,
      );
      await linkExpenseToAccount(userId, expenseId, parsed.cardLast4, parsed.bank, parsed.accountNickname);
      const appliedRuleIds = await applyRulesToSmsCredit(expenseId, rawBody, { allowAutoApprove: parsed.parseSource !== "ai" });
      await markSmsProcessed(pendingSmsId, expenseId);
      await bumpDataVersion();
      return { success: true, expenseId, isCredit: false, error: null, appliedRuleIds };
    }

    // For realized transactions, check if a matching forecast exists
    if (isRealized) {
      const date = parsed.date ?? fallbackDate;

      // A Hisaab payment made through "Pay by UPI" and already recorded: this is the bank's message
      // about it, so it fills that one in instead of adding a second.
      const settled = await claimSmsForUpiPayment({
        userId,
        type: parsed.type,
        amount: parsed.amount,
        accountId: accountId ?? null,
        accountType: parsed.accountType ?? null,
        paymentMode: parsed.paymentMode ?? null,
        smsDate,
        rawBody,
        rawMerchant: rawMerchantName,
        transactionTime,
      });
      if (settled) {
        // A wallet or a nickname template has no digits to find the account by; this also tries the name.
        if (!settled.hasAccount) {
          await linkExpenseToAccount(userId, settled.expenseId, parsed.cardLast4, parsed.bank, parsed.accountNickname);
        }
        await markSmsProcessed(pendingSmsId, settled.expenseId);
        await bumpDataVersion();
        // Nothing new to review or alert about.
        return { success: true, expenseId: null, isCredit: false, error: null };
      }

      // A bill someone in the household recorded as paid by me, that I already added to this
      // account from "Paid for them": this is the bank's message about it, not a second payment.
      // Optional: if the check fails, the message is added for review as usual.
      const filed = await import("@/services/household/paid-bills")
        .then((m) =>
          m.claimSmsForPaidBill({
            userId,
            type: parsed.type,
            amount: parsed.amount,
            accountId: accountId ?? null,
            date,
            rawBody,
            rawMerchant: rawMerchantName,
            transactionTime,
          }),
        )
        .catch((e) => {
          logger.warn("Household bill check for SMS failed (non-fatal):", e);
          return null;
        });
      if (filed) {
        if (!filed.hasAccount) {
          await linkExpenseToAccount(userId, filed.expenseId, parsed.cardLast4, parsed.bank, parsed.accountNickname);
        }
        await markSmsProcessed(pendingSmsId, filed.expenseId);
        await bumpDataVersion();
        return { success: true, expenseId: null, isCredit: false, error: null };
      }

      // Discover the account first so we can use account_id for matching
      const matchAccountId = accountId ?? null;
      const matchResult = await findMatchingForecast(
        userId,
        parsed.amount,
        matchAccountId,
        date,
        normalizedMerchant ?? parsed.merchant ?? null,
      );

      // v15.2: apply smart rules before insert. Rule can:
      //   - fill category / payment mode when auto-categorizer didn't
      //   - promote status to 'approved' when action_mark_auto is 1
      //   - stamp applied_rule_id for audit
      let ruleAppliedRuleId: string | null = null;
      let ruleAppliedRuleIdsJson: string | null = null;
      let matchedRuleIds: string[] = [];
      let status: "pending_review" | "approved" = "pending_review";
      let ruleSplitPersonId: string | null = null;
      let ruleSplitMode: string | null = null;
      let ruleSplitPaidBy: string | null = null;
      let ruleSplitPercentage: number | null = null;
      let ruleSplitExactAmount: number | null = null;
      let ruleCategoryId: string | null = null;
      let ruleDescription: string | null = null;
      let ruleIsRightSpend: number | null = null;
      let ruleTagIds: string[] = [];
      let ruleLoanAccountId: string | null = null;
      let ruleBucketId: string | null = null;
      try {
        const allRules = await applyAllRules({
          amount: parsed.amount,
          merchant: normalizedMerchant ?? parsed.merchant ?? null,
          raw_merchant: rawMerchantName,
          description,
          category_id: categoryId,
          account_id: accountId ?? null,
          payment_mode_id: paymentModeId ?? null,
          sms_body: rawBody,
          date,
        });
        if (allRules) {
          const { application: ruleApp, ruleIds } = allRules;
          if (ruleApp.category_id) categoryId = ruleApp.category_id;
          ruleCategoryId = ruleApp.category_id;
          if (ruleApp.payment_mode) paymentModeId = ruleApp.payment_mode;
          // What on-device AI read always waits for a look, whatever the rule says.
          if (ruleApp.mark_auto && parsed.parseSource !== "ai") status = "approved";
          ruleSplitPersonId = ruleApp.split_person_id;
          ruleSplitMode = ruleApp.split_mode;
          ruleSplitPaidBy = ruleApp.split_paid_by;
          ruleSplitPercentage = ruleApp.split_percentage;
          ruleSplitExactAmount = ruleApp.split_exact_amount;
          ruleDescription = ruleApp.description;
          ruleIsRightSpend = ruleApp.is_right_spend;
          ruleTagIds = ruleApp.tag_ids;
          ruleLoanAccountId = ruleApp.loan_account_id;
          ruleBucketId = ruleApp.investment_bucket_id;
          matchedRuleIds = ruleIds;
          ruleAppliedRuleId = ruleIds[0];
          ruleAppliedRuleIdsJson = JSON.stringify(ruleIds);
        }
      } catch (e) {
        logger.warn("Smart rule application failed in SMS realize path (non-fatal):", e);
      }

      // Unless a rule decided, a spend follows its category's discretionary / unavoidable setting.
      if ((ruleIsRightSpend === null || ruleIsRightSpend === undefined) && categoryId) {
        try {
          const category = await db.getFirstAsync<{ is_unavoidable: number }>(
            `SELECT is_unavoidable FROM categories WHERE id = ?;`,
            categoryId,
          );
          if (category) ruleIsRightSpend = category.is_unavoidable;
        } catch (e) {
          logger.warn("Discretionary setting from category failed (non-fatal):", e);
        }
      }

      // Create the realized expense — always create, never auto-realize forecasts
      const expenseId = generateUUID();
      const now = new Date().toISOString(); // Local time in ISO format
      await db.runAsync(
        `INSERT INTO expenses (id, user_id, amount, currency, description, merchant_name, raw_merchant_name, category_id, payment_mode_id, date, transaction_time, nature, is_right_spend, source, status, raw_source_text, matched_forecast_id, applied_rule_id, applied_rule_ids, created_at)
         VALUES (?, ?, ?, 'INR', ?, ?, ?, ?, ?, ?, ?, 'realized', ?, 'sms_auto', ?, ?, ?, ?, ?, ?);`,
        expenseId,
        userId,
        parsed.amount,
        ruleDescription,
        normalizedMerchant ?? null,
        rawMerchantName,
        categoryId,
        paymentModeId,
        date,
        transactionTime,
        ruleIsRightSpend,
        status,
        rawBody,
        matchResult ? matchResult.forecast.id : null,
        ruleAppliedRuleId,
        ruleAppliedRuleIdsJson,
        now,
      );
      for (const ruleId of matchedRuleIds) {
        stampApplication(ruleId).catch(() => {});
      }
      // Link expense to its financial account
      await linkExpenseToAccount(userId, expenseId, parsed.cardLast4, parsed.bank, parsed.accountNickname);

      // Nothing detected a payment mode: the account's only linked one, if it has one.
      if (!paymentModeId) {
        try {
          const linked = await db.getFirstAsync<{ account_id: string | null }>(`SELECT account_id FROM expenses WHERE id = ?;`, expenseId);
          if (linked?.account_id) {
            await db.runAsync(
              `UPDATE expenses SET ${FILL_MODE_FROM_ACCOUNT_SQL} WHERE id = ?;`,
              linked.account_id,
              linked.account_id,
              expenseId,
            );
          }
        } catch (e) {
          logger.warn("Payment mode from account failed (non-fatal):", e);
        }
      }

      await applyRuleTags(expenseId, ruleTagIds);

      // Apply split from rule (if any). Uses skipAutoApprove so the expense
      // stays in pending_review for the user to confirm in the review queue.
      if (ruleSplitPersonId) {
        try {
          const splitConfig: SplitConfig = {
            paidBy: (ruleSplitPaidBy as SplitConfig["paidBy"]) ?? "me",
            splitMode: (ruleSplitMode as SplitConfig["splitMode"]) ?? "equal",
            personId: ruleSplitPersonId,
            ...(ruleSplitPercentage != null ? { percentage: ruleSplitPercentage } : {}),
            ...(ruleSplitExactAmount != null ? { exactAmount: ruleSplitExactAmount } : {}),
          };
          await splitExistingExpense(expenseId, splitConfig, { skipAutoApprove: true });
        } catch (e) {
          logger.warn("Smart rule split application failed in SMS path (non-fatal):", e);
        }
      }

      // Loan / bucket links touch other tables that rejecting doesn't undo, so
      // they only run now if the rule auto-approved; otherwise approveExpense
      // runs them (applyDeferredRuleLinks).
      if (status === "approved") {
        await applyRuleLinkActions(expenseId, userId, {
          loan_account_id: ruleLoanAccountId,
          investment_bucket_id: ruleBucketId,
        });
      }

      // Money that isn't spending: an FD deposit, a SIP, or a transfer to the
      // user's own account. FD/SIP are flagged for a one-tap review card;
      // self-transfers pair with their credit when it's already in Arth.
      // Skipped when a smart rule explicitly classified it as spending
      // (category / split / loan / bucket) — reclassifying it would silently
      // discard the rule's work.
      const ruleClassifiedAsSpend =
        ruleCategoryId !== null || ruleSplitPersonId !== null || ruleLoanAccountId !== null || ruleBucketId !== null;
      try {
        if (parsed.fdEvent === "open") {
          await setMoneyEvent(expenseId, "fd_open");
        } else if (detectSip(parsed.type, parsed.merchant, rawBody)) {
          if (!ruleBucketId) await setMoneyEvent(expenseId, "sip");
        } else if (!ruleClassifiedAsSpend && accountId) {
          await resolveSelfTransfer(userId, expenseId, "debit", parsed);
        }
      } catch (e) {
        logger.warn("Debit money-event resolution failed (non-fatal):", e);
      }

      // No mapping, brand or rule knew the merchant: on-device AI picks one of your categories
      // later, shown in Catch Up as a suggestion (services/ai/job-runner.ts).
      if (!categoryId && normalizedMerchant && isAiJobOn("category")) {
        queueAiJob("category", expenseId).catch(() => {});
      }
      // A hint the payment was more than a spend (mandate, EMI, SIP...) that Arth's own detectors
      // didn't settle (checked again when asked: a money event set later wins): on-device AI says
      // which, shown in Catch Up as a suggestion.
      if (status === "pending_review" && isAiJobOn("context") && worthAsking(rawBody, null)) {
        queueAiJob("context", expenseId).catch(() => {});
      }
      await markSmsProcessed(pendingSmsId, expenseId);
      await bumpDataVersion();
      return { success: true, expenseId, isCredit: false, error: null, appliedRuleIds: matchedRuleIds.length > 0 ? matchedRuleIds : null };
    }

    // v17.6.0 — if this is an EMI reminder AND we can match it to a known
    // loan by (bank_name, last-4 digits), stamp the loan's reminder columns
    // and skip creating a generic forecast expense. The loan detail banner
    // surfaces the reminder inside the loan page itself.
    if (parsed.type === "emi_reminder" && parsed.cardLast4 && parsed.dueDate) {
      const acctDigits = parsed.cardLast4.replace(/\D/g, "");
      if (acctDigits.length >= 3) {
        // Find a loan whose FA matches this user + bank + identifier ends with
        // the SMS's last-4 digits. Bank match is loose (same normalized prefix)
        // to survive user-friendly bank names (e.g. "Axis" vs "Axis Bank").
        const loan = await db.getFirstAsync<{ id: string }>(
          `SELECT la.id FROM loan_accounts la
            JOIN financial_accounts fa ON fa.id = la.financial_account_id
           WHERE fa.user_id = ?
             AND fa.is_active = 1
             AND la.status = 'active'
             AND LOWER(TRIM(fa.bank_name)) = LOWER(TRIM(?))
             AND (
               fa.account_identifier = ?
               OR fa.account_identifier LIKE '%' || ?
             )
           ORDER BY la.created_at DESC
           LIMIT 1;`,
          userId,
          parsed.bank,
          acctDigits,
          acctDigits,
        );
        if (loan) {
          const nowIso = new Date().toISOString();
          await db.runAsync(
            `UPDATE loan_accounts
                SET last_sms_reminder_at = ?,
                    last_sms_reminder_due_date = ?,
                    last_sms_reminder_amount = ?,
                    updated_at = datetime('now')
              WHERE id = ?;`,
            nowIso,
            parsed.dueDate,
            parsed.amount,
            loan.id,
          );
          // No forecast expense created — the loan's own amortization
          // schedule already holds the upcoming EMI. Mark the SMS processed.
          await markSmsProcessed(pendingSmsId, null);
          await bumpDataVersion();
          return { success: true, expenseId: null, isCredit: false, error: null };
        }
      }
    }

    // Forecast: create a forecast expense with due_date
    const expenseId = generateUUID();
    const today = todayIso();
    const now = new Date().toISOString(); // Local time in ISO format

    const forecastType =
      parsed.type === "amount_due_reminder" && parsed.accountType === "credit_card"
        ? "repayment"
        : "expense";

    await db.runAsync(
      `INSERT INTO expenses (id, user_id, amount, currency, description, merchant_name, raw_merchant_name, category_id, payment_mode_id, date, transaction_time, nature, due_date, source, status, raw_source_text, forecast_type, created_at)
       VALUES (?, ?, ?, 'INR', ?, ?, ?, ?, ?, ?, ?, 'forecast', ?, 'sms_auto', 'pending_review', ?, ?, ?);`,
      expenseId,
      userId,
      parsed.amount,
      // Dues get a clean label ("HDFC credit card bill"), not "…Amount Due via HDFC Bank (Amount Due)".
      cleanDueLabel(description),
      normalizedMerchant ?? null,
      rawMerchantName,
      categoryId,
      paymentModeId,
      today,
      transactionTime,
      parsed.dueDate,
      rawBody,
      forecastType,
      now,
    );
    // Link forecast expense to its financial account
    await linkExpenseToAccount(userId, expenseId, parsed.cardLast4, parsed.bank, parsed.accountNickname);

    // For CC due reminders, also update the account's dues info
    if (parsed.type === "amount_due_reminder" && accountId && parsed.dueDate) {
      await updateAccountDues(accountId, parsed.amount, parsed.minDue ?? null, parsed.dueDate);
    }

    await markSmsProcessed(pendingSmsId, expenseId);
    await bumpDataVersion();
    return { success: true, expenseId, isCredit: false, error: null };
  } catch (e) {
    const errorMsg = e instanceof Error ? e.message : String(e);
    await markSmsFailed(pendingSmsId, errorMsg);
    return { success: false, expenseId: null, isCredit: false, error: errorMsg };
  }
}

/**
 * Run smart rules against a just-inserted SMS credit / refund row (rules with
 * applies_to 'credit' or 'any'). Rule values win over auto-detected ones (same
 * as the debit path) for category, payment mode,
 * description, right-spend — adds tags, and stamps applied_rule_id(s).
 * Split / loan / bucket actions don't apply to credits. Non-fatal.
 * Returns the matched rule IDs, or null.
 */
async function applyRulesToSmsCredit(
  expenseId: string,
  rawBody: string,
  opts: { allowAutoApprove: boolean },
): Promise<string[] | null> {
  try {
    const db = getDatabase();
    const row = await db.getFirstAsync<{
      amount: number;
      merchant_name: string | null;
      raw_merchant_name: string | null;
      description: string | null;
      category_id: string | null;
      account_id: string | null;
      payment_mode_id: string | null;
      date: string;
    }>(
      `SELECT amount, merchant_name, raw_merchant_name, description, category_id, account_id, payment_mode_id, date
       FROM expenses WHERE id = ?;`,
      expenseId,
    );
    if (!row) return null;

    const allRules = await applyAllRules({
      amount: row.amount,
      nature: "credit",
      merchant: row.merchant_name,
      raw_merchant: row.raw_merchant_name,
      description: row.description,
      category_id: row.category_id,
      account_id: row.account_id,
      payment_mode_id: row.payment_mode_id,
      sms_body: rawBody,
      date: row.date,
    });
    if (!allRules) return null;
    const { application: app, ruleIds } = allRules;

    await db.runAsync(
      `UPDATE expenses SET
         category_id = COALESCE(?, category_id),
         payment_mode_id = COALESCE(?, payment_mode_id),
         description = COALESCE(?, description),
         is_right_spend = COALESCE(?, is_right_spend),
         credit_kind = CASE WHEN refund_of_expense_id IS NULL THEN COALESCE(?, credit_kind) ELSE credit_kind END,
         applied_rule_id = ?,
         applied_rule_ids = ?
       WHERE id = ?;`,
      app.category_id,
      app.payment_mode,
      app.description,
      app.is_right_spend,
      app.credit_kind,
      ruleIds[0],
      JSON.stringify(ruleIds),
      expenseId,
    );
    await applyRuleTags(expenseId, app.tag_ids);
    for (const ruleId of ruleIds) {
      stampApplication(ruleId).catch(() => {});
    }

    if (app.mark_auto && opts.allowAutoApprove) {
      // Go through approveExpense so credit account-resolution and refund
      // split adjustment run exactly as they would from the review queue.
      const { approveExpense } = await import("@/services/expense-crud");
      await approveExpense(expenseId);
    }
    return ruleIds;
  } catch (e) {
    logger.warn("Smart rule application failed in SMS credit path (non-fatal):", e);
    return null;
  }
}

/**
 * Build a human-readable description from parsed SMS data.
 * Format: "merchant via Bank (Type)". Masked account digits deliberately
 * excluded — account context is carried by account_id and showing "****1234"
 * in the description duplicates what the linked account already labels.
 */
function buildDescription(parsed: ParsedSMS): string {
  const parts: string[] = [];

  if (parsed.merchant) {
    parts.push(parsed.merchant);
  }

  if (parsed.bank) {
    parts.push(`via ${parsed.bank}`);
  }

  if (parsed.type === "standing_instruction") {
    parts.push("(Standing Instruction)");
  } else if (parsed.type === "standing_instruction_reminder") {
    parts.push("(Upcoming SI)");
  } else if (parsed.type === "emi_reminder") {
    parts.push("(EMI Due)");
  } else if (parsed.type === "amount_due_reminder") {
    parts.push("(Amount Due)");
  } else if (parsed.type === "refund") {
    parts.push("(Refund)");
  } else if (parsed.type === "nach_debit") {
    parts.push("(NACH Auto-Debit)");
  } else if (parsed.upiSubtype === "p2a") {
    parts.push("(UPI Transfer)");
  } else if (parsed.upiSubtype === "p2m") {
    parts.push("(UPI Payment)");
  }

  return parts.join(" ") || "Bank transaction";
}

/**
 * Process a batch of parsed items — creates pending expenses for each.
 * Returns the count of expenses created.
 */
export async function processParseResults(
  userId: string,
  items: Array<{
    pendingSmsId: string;
    parsed: ParsedSMS;
    rawBody: string;
    smsDate?: number;
  }>,
  /** Called after each message: how many done, and the one just handled (merchant, amount, money in?). */
  onProgress?: (
    done: number,
    total: number,
    item: { merchant: string | null; amount: number | null; credit: boolean; added: boolean },
  ) => Promise<void> | void,
): Promise<{
  created: number;
  credits: number;
  skipped: number;
  errors: string[];
  itemResults: Array<{ pendingSmsId: string; appliedRuleIds: string[] | null; expenseId: string | null }>;
}> {
  let created = 0;
  let credits = 0;
  let skipped = 0;
  const errors: string[] = [];
  const itemResults: Array<{ pendingSmsId: string; appliedRuleIds: string[] | null; expenseId: string | null }> = [];

  let handled = 0;
  for (const item of items) {
    const result = await createExpenseFromSms(
      userId,
      item.pendingSmsId,
      item.parsed,
      item.rawBody,
      item.smsDate,
    );
    handled++;
    await onProgress?.(handled, items.length, {
      merchant: item.parsed.merchant ?? null,
      amount: item.parsed.amount ?? null,
      credit: result.isCredit === true || item.parsed.type === "credit",
      added: !result.error && (!!result.expenseId || result.isCredit === true),
    });

    itemResults.push({
      pendingSmsId: item.pendingSmsId,
      appliedRuleIds: result.appliedRuleIds ?? null,
      expenseId: result.error ? null : result.expenseId ?? null,
    });

    if (result.error) {
      errors.push(result.error);
    } else if (result.expenseId) {
      created++;
    } else if (result.isCredit) {
      credits++;
    } else {
      skipped++;
    }
  }

  return { created, credits, skipped, errors, itemResults };
}
