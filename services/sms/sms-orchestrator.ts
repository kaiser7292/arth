/**
 * SMS Scan Orchestrator
 *
 * Single entry point for running an end-to-end SMS scan:
 *   read → parse → filter (account) → process → log → (optional) notify.
 *
 * v17.6.6: Account filtering moved HERE from sms-reader.ts so that user
 * templates get a chance to match before any filtering. The scan run is
 * logged with per-SMS detail for the Scan Runs UI.
 */

import { logger } from "@/utils/logger";
import { isIgnoredAccount } from "@/services/account-ignore";
import {
  checkForNewBankSMS,
  manualScan as manualReadSms,
  scanSinceLastCheck,
  sinceLastCheckTimestamp,
  parseSmsBatch,
  processParseResults,
  isSmsDetectionEnabled,
  getLastAutoScanRun,
  setLastAutoScanRun,
  hasSmsPermission,
  getSmsScanAccountIds,
  getSmsStartDate,
  getSmsEndDate,
} from "@/services/sms";
import { DEFAULT_USER_ID } from "@/constants/app";
import { getActiveAccounts, type FinancialAccount } from "@/services/financial-account";
import { batchInvestmentProducts, isPensionLikeAccount } from "@/services/investment-accounts";
import { parseBankSMS } from "./bank-patterns";
import type { ParsedSMS } from "./bank-patterns";
import type { ParsedItem } from "./sms-parser";
import {
  saveScanRun,
  type ScanDetail,
  type ScanDetailCategory,
} from "./sms-scan-logging";
import type { RawSMS } from "./sms-reader";

export interface ScanOutcome {
  ran: boolean;
  created: number;
  credits: number;
  skipped: number;
  totalScanned: number;
  scanRunId?: string | null;
  /** Rows this scan added (expenses and credits); "Just arrived" on iPhone shows these. */
  addedIds?: string[];
  /** Messages no parser or template could read, for "teach Arth". */
  unreadable?: { body: string; sender: string; date: number }[];
  reason?: "sms_disabled" | "no_permission" | "cooldown" | "no_new_sms" | "error";
  error?: string;
}

/** 30 minutes — cooldown between automatic scans on app open. */
export const SCAN_COOLDOWN_MS = 30 * 60 * 1000;

/**
 * Run an SMS scan end-to-end.
 *
 * @param options.manual - true when invoked by a user button. Bypasses the
 *   30-min cooldown, reads SMS from the user-configured start date (via
 *   manualScan), and skips the auto-scan notification.
 * @param options.accountIds - optional list of account IDs to filter SMS scan by.
 *   If provided, only parsed SMS matching these accounts will be processed.
 * @param options.range - manual scans only. "settings" (default) reads the date range chosen
 *   in Settings; "since_last" reads everything since the last scan up to now (quick "Scan now"
 *   buttons).
 */
/**
 * Where a scan has got to, for a progress screen. Reading the inbox gives no count until it's done;
 * then every message is understood ("reading"), and the transactions among them are added
 * ("adding") - the slow part, so it carries the most weight in `fraction`.
 */
export interface ScanProgress {
  stage: "inbox" | "reading" | "adding" | "finishing";
  /** 0..1 across the whole scan. */
  fraction: number;
  messagesRead: number;
  transactionsAdded: number;
  moneyIn: number;
  moneyOut: number;
  /** The transaction just added, for the live list. */
  latest?: { merchant: string | null; amount: number | null; credit: boolean };
}

const breathe = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

export async function runSmsScan(
  options: {
    manual?: boolean;
    accountIds?: string[];
    range?: "settings" | "since_last";
    onProgress?: (p: ScanProgress) => void;
    /**
     * Messages handed over instead of read from the phone's inbox - on iPhone, which gives apps no
     * access to messages, by the "Add bank message to Arth" Shortcuts action (message-inbox.ts).
     * They skip the inbox, its permission and the cooldown, and go through everything else.
     */
    messages?: RawSMS[];
    /** false: don't start on-device AI on what this scan couldn't read (onboarding runs it itself). */
    aiQueue?: boolean;
  } = {},
): Promise<ScanOutcome> {
  const onProgress = options.onProgress;
  const live: ScanProgress = { stage: "inbox", fraction: 0.02, messagesRead: 0, transactionsAdded: 0, moneyIn: 0, moneyOut: 0 };
  onProgress?.({ ...live });
  const manual = options.manual ?? false;
  const accountIds = options.accountIds;
  const sinceLast = manual && options.range === "since_last";
  const startTime = Date.now();
  // The range this run covers, for the Scan Runs log (automatic scans don't record one).
  const isoDay = (ms: number) => {
    const d = new Date(ms);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };
  const rangeStart = !manual ? null : sinceLast ? isoDay(sinceLastCheckTimestamp(startTime)) : getSmsStartDate();
  const rangeEnd = !manual ? null : sinceLast ? isoDay(startTime) : getSmsEndDate();

  const handed = options.messages;
  if (!handed && !isSmsDetectionEnabled()) {
    return { ran: false, created: 0, credits: 0, skipped: 0, totalScanned: 0, reason: "sms_disabled" };
  }

  if (!handed && !(await hasSmsPermission())) {
    return { ran: false, created: 0, credits: 0, skipped: 0, totalScanned: 0, reason: "no_permission" };
  }

  if (!manual && !handed) {
    const lastRun = getLastAutoScanRun();
    if (Date.now() - lastRun < SCAN_COOLDOWN_MS) {
      return { ran: false, created: 0, credits: 0, skipped: 0, totalScanned: 0, reason: "cooldown" };
    }
  }

  try {
    // Phase 1: Read SMS from device (no account filtering here anymore)
    const readResult = handed
      ? { messages: handed, count: handed.length, rawCount: handed.length, oldestRawTimestamp: 0, error: null }
      : sinceLast
      ? await scanSinceLastCheck()
      : manual
        ? await manualReadSms()
        : await checkForNewBankSMS();
    if (readResult.error) {
      const scanRunId = await saveScanRun({
        userId: DEFAULT_USER_ID,
        isManual: manual,
        startDate: rangeStart,
        endDate: rangeEnd,
        accountIds: accountIds ?? null,
        smsReadCount: 0,
        hardcodedMatchCount: 0,
        templateMatchCount: 0,
        filteredCount: 0,
        unrecognizedCount: 0,
        skippedCount: 0,
        expenseCreatedCount: 0,
        creditCreatedCount: 0,
        durationMs: Date.now() - startTime,
        error: readResult.error,
        details: [],
      });
      return {
        ran: false,
        created: 0,
        credits: 0,
        skipped: 0,
        totalScanned: 0,
        scanRunId,
        reason: "error",
        error: readResult.error,
      };
    }

    if (readResult.count === 0) {
      setLastAutoScanRun(Date.now());
      const scanRunId = await saveScanRun({
        userId: DEFAULT_USER_ID,
        isManual: manual,
        startDate: rangeStart,
        endDate: rangeEnd,
        accountIds: accountIds ?? null,
        smsReadCount: 0,
        hardcodedMatchCount: 0,
        templateMatchCount: 0,
        filteredCount: 0,
        unrecognizedCount: 0,
        skippedCount: 0,
        expenseCreatedCount: 0,
        creditCreatedCount: 0,
        durationMs: Date.now() - startTime,
        details: [],
      });
      return { ran: true, created: 0, credits: 0, skipped: 0, totalScanned: 0, scanRunId, reason: "no_new_sms" };
    }

    // Phase 2: Parse SMS (hardcoded + template matching)
    const parseResult = await parseSmsBatch(
      DEFAULT_USER_ID,
      readResult.messages,
      onProgress
        ? async (done, total) => {
            live.stage = "reading";
            live.messagesRead = done;
            live.fraction = 0.05 + 0.2 * (total > 0 ? done / total : 1);
            onProgress({ ...live, latest: undefined });
            await breathe();
          }
        : undefined,
    );
    if (onProgress) {
      live.messagesRead = readResult.messages.length;
      live.stage = "adding";
      live.fraction = 0.25;
      onProgress({ ...live });
    }

    // Phase 3: Account filtering (post-parse, so templates had their chance)
    const { passed, filtered, filterDetails } = await filterByAccount(
      parseResult.items,
      accountIds,
    );

    // Phase 4: Process (create expenses/credits)
    let processResult = {
      created: 0,
      credits: 0,
      skipped: 0,
      errors: [] as string[],
      itemResults: [] as Array<{ pendingSmsId: string; appliedRuleIds: string[] | null; expenseId: string | null }>,
    };
    if (passed.length > 0) {
      processResult = await processParseResults(
        DEFAULT_USER_ID,
        passed.map((item) => ({
          pendingSmsId: item.pendingSmsId,
          parsed: item.parsed,
          rawBody: item.rawBody,
          smsDate: item.smsDate,
        })),
        onProgress
          ? async (done, total, item) => {
              if (item.added) {
                live.transactionsAdded++;
                if (item.amount) {
                  if (item.credit) live.moneyIn += item.amount;
                  else live.moneyOut += item.amount;
                }
              }
              live.fraction = 0.25 + 0.7 * (total > 0 ? done / total : 1);
              onProgress({ ...live, latest: item.added ? item : undefined });
              if (done % 3 === 0) await breathe();
            }
          : undefined,
      );
      if (onProgress) {
        live.stage = "finishing";
        live.fraction = 0.96;
        onProgress({ ...live });
      }
    }

    // Phase 5: Build scan details for logging
    const details: ScanDetail[] = [];

    const ruleMap = new Map(
      processResult.itemResults.map((r) => [r.pendingSmsId, r.appliedRuleIds]),
    );

    for (const item of passed) {
      const cat: ScanDetailCategory = item.parsed._matchSource === "template"
        ? "template"
        : "hardcoded";
      details.push({
        pendingSmsId: item.pendingSmsId,
        smsBodyPreview: item.rawBody,
        smsDate: item.smsDate,
        smsAddress: item.address ?? null,
        category: cat,
        matchedTemplateId: item.parsed._matchedTemplateId ?? null,
        parsedAmount: item.parsed.amount ?? null,
        parsedMerchant: item.parsed.merchant ?? null,
        parsedType: item.parsed.type ?? null,
        appliedRuleIds: ruleMap.get(item.pendingSmsId) ?? null,
      });
    }

    for (const fd of filterDetails) {
      details.push({
        pendingSmsId: fd.pendingSmsId,
        smsBodyPreview: fd.rawBody,
        smsDate: fd.smsDate,
        category: "filtered",
        filterReason: fd.reason,
        parsedAmount: fd.parsed?.amount ?? null,
        parsedMerchant: fd.parsed?.merchant ?? null,
        parsedType: fd.parsed?.type ?? null,
      });
    }

    for (const sms of parseResult.unrecognizedSms) {
      details.push({
        smsBodyPreview: sms.body,
        smsDate: sms.smsDate,
        smsAddress: sms.address,
        category: "unrecognized",
      });
    }

    for (const sms of parseResult.skippedSms) {
      details.push({
        smsBodyPreview: sms.body,
        smsDate: sms.smsDate,
        smsAddress: sms.address,
        category: "skipped",
      });
    }

    // Transfers between the user's own accounts, now that both halves of each are in: the order
    // the messages were read in no longer decides whether a payment counts as spending.
    if (passed.length > 0) {
      try {
        const oldest = Math.min(...passed.map((p) => p.smsDate ?? Date.now()));
        const d = new Date(oldest - 4 * 86400000);
        const since = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
        const { settleTransfersAfterScan } = await import("@/services/transfer-detect");
        await settleTransfersAfterScan(DEFAULT_USER_ID, since);
      } catch (e) {
        logger.warn("Settling transfers after the scan failed (non-fatal):", e);
      }
    }

    const durationMs = Date.now() - startTime;
    const scanRunId = await saveScanRun({
      userId: DEFAULT_USER_ID,
      isManual: manual,
      startDate: rangeStart,
      endDate: rangeEnd,
      accountIds: accountIds ?? null,
      smsReadCount: readResult.count,
      hardcodedMatchCount: passed.filter(
        (i) => i.parsed._matchSource !== "template",
      ).length,
      templateMatchCount: passed.filter(
        (i) => i.parsed._matchSource === "template",
      ).length,
      filteredCount: filtered.length,
      unrecognizedCount: parseResult.unrecognized,
      skippedCount: parseResult.skipped,
      expenseCreatedCount: processResult.created,
      creditCreatedCount: processResult.credits,
      durationMs,
      details,
    });

    setLastAutoScanRun(Date.now());
    // Messages this scan couldn't read wait for on-device AI; read them shortly, while Arth is
    // open. Onboarding runs the queue itself (after approving the history), so it opts out.
    // New transactions can leave questions for it too (a category for a merchant no mapping knows).
    if (options.aiQueue !== false && (parseResult.unrecognized > 0 || processResult.created > 0)) {
      import("@/services/ai/reading-queue")
        .then((q) => q.scheduleAiQueue())
        .catch((e) => logger.warn("Scheduling the AI queue failed (non-fatal):", e));
    }
    return {
      ran: true,
      created: processResult.created,
      credits: processResult.credits,
      skipped: processResult.skipped,
      totalScanned: readResult.count,
      scanRunId,
      addedIds: processResult.itemResults.map((r) => r.expenseId).filter((id): id is string => !!id),
      unreadable: parseResult.unrecognizedSms.map((s) => ({ body: s.body, sender: s.address, date: s.smsDate })),
    };
  } catch (e) {
    const errorMsg = e instanceof Error ? e.message : String(e);
    await saveScanRun({
      userId: DEFAULT_USER_ID,
      isManual: manual,
      startDate: rangeStart,
      endDate: rangeEnd,
      accountIds: accountIds ?? null,
      smsReadCount: 0,
      hardcodedMatchCount: 0,
      templateMatchCount: 0,
      filteredCount: 0,
      unrecognizedCount: 0,
      skippedCount: 0,
      expenseCreatedCount: 0,
      creditCreatedCount: 0,
      durationMs: Date.now() - startTime,
      error: errorMsg,
      details: [],
    }).catch(() => {});
    return {
      ran: false,
      created: 0,
      credits: 0,
      skipped: 0,
      totalScanned: 0,
      reason: "error",
      error: errorMsg,
    };
  }
}

// ─── Account Filtering (post-parse) ───

interface FilterResult {
  passed: ParsedItem[];
  filtered: ParsedItem[];
  filterDetails: Array<{
    pendingSmsId: string;
    rawBody: string;
    smsDate: number;
    reason: string;
    parsed: ParsedSMS | null;
  }>;
}

async function filterByAccount(
  allItems: ParsedItem[],
  accountIds?: string[],
): Promise<FilterResult> {
  // Accounts the user chose to ignore: their messages never become transactions.
  const ignored: ParsedItem[] = [];
  const items = allItems.filter((item) => {
    if (!isIgnoredAccount(item.parsed.bank, item.parsed.cardLast4)) return true;
    ignored.push(item);
    return false;
  });
  const ignoredDetails: FilterResult["filterDetails"] = ignored.map((item) => ({
    pendingSmsId: item.pendingSmsId,
    rawBody: item.rawBody,
    smsDate: item.smsDate,
    reason: "ignored_account",
    parsed: item.parsed,
  }));
  if (!accountIds || accountIds.length === 0) {
    return { passed: items, filtered: ignored, filterDetails: ignoredDetails };
  }

  const allAccounts = await getActiveAccounts(DEFAULT_USER_ID);
  const selectedAccounts = allAccounts.filter((acc: FinancialAccount) =>
    accountIds.includes(acc.id),
  );

  const investmentIds = selectedAccounts.filter((a) => a.account_type === "investment").map((a) => a.id);
  const investmentProducts = await batchInvestmentProducts(investmentIds);
  const pensionAccounts = selectedAccounts.filter(
    (acc) => isPensionLikeAccount(acc, investmentProducts.get(acc.id)),
  );
  const otherAccounts = selectedAccounts.filter(
    (acc) => !isPensionLikeAccount(acc, investmentProducts.get(acc.id)),
  );

  const otherIdentifiers = otherAccounts.map((acc) => acc.account_identifier);
  const pensionIdentifiers = pensionAccounts.map((acc) => acc.account_identifier);

  const passed: ParsedItem[] = [];
  const filtered: ParsedItem[] = [];
  const filterDetails: FilterResult["filterDetails"] = [];

  for (const item of items) {
    const parsed = item.parsed;

    // EPFO/pension matching
    if (parsed.bank === "EPFO" && pensionIdentifiers.length > 0) {
      if (parsed.cardLast4 && pensionIdentifiers.includes(parsed.cardLast4)) {
        passed.push(item);
        continue;
      }
      if (
        parsed.merchant &&
        pensionIdentifiers.some(
          (id) => parsed.merchant!.includes(id) || id.includes(parsed.merchant!),
        )
      ) {
        passed.push(item);
        continue;
      }
      filtered.push(item);
      filterDetails.push({
        pendingSmsId: item.pendingSmsId,
        rawBody: item.rawBody,
        smsDate: item.smsDate,
        reason: "account_mismatch",
        parsed,
      });
      continue;
    }

    // Regular account matching via cardLast4
    if (!parsed.cardLast4) {
      filtered.push(item);
      filterDetails.push({
        pendingSmsId: item.pendingSmsId,
        rawBody: item.rawBody,
        smsDate: item.smsDate,
        reason: "no_card_identifier",
        parsed,
      });
      continue;
    }

    if (otherIdentifiers.includes(parsed.cardLast4)) {
      passed.push(item);
    } else {
      filtered.push(item);
      filterDetails.push({
        pendingSmsId: item.pendingSmsId,
        rawBody: item.rawBody,
        smsDate: item.smsDate,
        reason: `account_mismatch:${parsed.cardLast4}`,
        parsed,
      });
    }
  }

  return { passed, filtered: [...ignored, ...filtered], filterDetails: [...ignoredDetails, ...filterDetails] };
}
