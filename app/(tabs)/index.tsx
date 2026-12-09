import { Fragment, type ReactNode } from "react";
import { countAiItems, loadCatchUpAiItems } from "@/services/catch-up-ai";
import { MyMonthCard } from "@/components/home/MyMonthCard";
import { SetupChecklistCard } from "@/components/home/SetupChecklistCard";
import Ionicons from "@expo/vector-icons/Ionicons";
import { useFocusEffect, useLocalSearchParams, useNavigation, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { InsightsPage } from "@/components/home/pages/InsightsPage";
import { VaultPage } from "@/components/home/pages/VaultPage";
import { SimulatorPage } from "@/components/home/pages/SimulatorPage";
import { InteractionManager, Platform, Pressable, RefreshControl, ScrollView, View } from "react-native";

import { AccountPickerSheet } from "@/components/expense/AccountPickerSheet";
import { LinkExpenseSheet } from "@/components/expense/LinkExpenseSheet";
import { HomeTile } from "@/components/home/HomeTile";
import { BalanceCheckBanner } from "@/components/home/BalanceCheckBanner";
import { CheckInsCard } from "@/components/home/CheckInsCard";
import { DueRow } from "@/components/home/DueRow";
import { ReviewQueueCard } from "@/components/home/ReviewQueueCard";
import { BankMessagesCard } from "@/components/home/BankMessagesCard";
import { HouseholdCard } from "@/components/home/HouseholdCard";
import { IphoneMessagesSetupCard } from "@/components/home/IphoneMessagesSetupCard";
import { AppUpdateCard } from "@/components/home/AppUpdateCard";
import { useAlert } from "@/hooks/use-alert";
import { formatError } from "@/utils/error-message";
import { BankBalanceSummary } from "@/components/home/BankBalanceSummary";
import { CreditCardDashboard } from "@/components/home/CreditCardDashboard";
import { VoiceEntrySheet } from "@/components/home/VoiceEntrySheet";
import { isSpeechRecognitionAvailable } from "@/services/speech-recognition";
import { LoanSummaryCard } from "@/components/home/LoanSummaryCard";
import { MinBalanceAlert } from "@/components/home/MinBalanceAlert";
import { SelfNamePromptCard } from "@/components/home/SelfNamePromptCard";
import { FirstScanSummaryCard } from "@/components/home/FirstScanSummaryCard";
import { YearReviewReadyCard } from "@/components/home/YearReviewReadyCard";
import { InvestmentsSummaryCard } from "@/components/home/InvestmentsSummaryCard";
import { WalletSummary } from "@/components/home/WalletSummary";
import { Card, ContextualHeader, Money, ProgressBar, ScreenContainer, SectionTitle, StatusPill, SwipePager, Text } from "@/components/ui";
import { Chevron } from "@/components/motion/Chevron";
import type { SwipePagerPage } from "@/components/ui";
import { AnimatedNumber, Appear, PressableScale } from "@/components/motion";
import { DEFAULT_USER_ID } from "@/constants/app";

import { useColorScheme } from "@/hooks/use-color-scheme";
import { useDataRefresh } from "@/hooks/use-data-refresh";
import { useForecastActions } from "@/hooks/use-forecast-actions";
import { getComputedBalances, computeUnseededBalance } from "@/services/account-balance";
import { getBudgetsForMonth, getCurrentMonth } from "@/services/budget";
import { scanAllDuplicatesCached } from "@/services/duplicate-detection";
import type { Expense } from "@/services/expense";
import {
    fulfillReminder,
    getDueRecurringReminders,
    getExpenseTotal,
    getForecastExpenses,
    getOverdueForecasts,
    getPendingExpenseCount,
    getUncategorizedCount,
    skipReminderCycle,
} from "@/services/expense";
import { getFlag } from "@/services/feature-flags";
import type { FinancialAccount } from "@/services/financial-account";
import { getActiveAccounts, getCcExpenseTotals } from "@/services/financial-account";
import { getHisaabSummary } from "@/services/hisaab";
import { getHomeCardOrder, homeCardHeadings, isHomeCardVisible, type HomeCardId } from "@/services/home-card-preferences";
import { getActiveHousehold } from "@/services/household/store";
import { isPartOn, type FeatureId } from "@/services/customise";
import { useCustomisation } from "@/hooks/use-customisation";
import { peekHomeSnapshot, saveHomeSnapshot, waitForHomeSection, type HomePreloadData, whenHomePreloadDone } from "@/services/home-preload";
import { ArthLoader } from "@/components/ArthLoader";
import type { LoansSummary } from "@/services/loan-accounts";
import { getLoansSummary } from "@/services/loan-accounts";
import {
  batchInvestmentProducts,
  getInvestmentSummary,
  isPensionLikeAccount,
  type InvestmentSummary,
} from "@/services/investment-accounts";
import {
    acknowledgeBreach,
    detectBreaches,
    unacknowledgedBreaches,
} from "@/services/min-balance";
import { dismissBackupWarning, getDataVersion, shouldShowBackupWarning } from "@/services/settings";
import { isAmountsHidden, toggleAmountsHidden } from "@/services/privacy-mode";
import { findAutoMatches, dismissReminderMatch, clearDismissalsForRule, pruneExpiredDismissals } from "@/services/reminder-matching";
import { getSmsScanAccountIds, isSmsDetectionEnabled, runSmsScan } from "@/services/sms";
import { emailScanAvailable, runEmailCheckFromScan } from "@/services/email/background";
import { getPendingSuggestionCount } from "@/services/email/suggestions";
import { importHandedMessages } from "@/services/message-inbox";
import type { ReminderAutoMatch } from "@/services/reminder-matching";

import {
    getBudgetStatus,
    getBudgetStatusColor,
    getDaysRemaining,
    getMonthDateRange,
} from "@/utils/budget-helpers";
import { formatAmount } from "@/utils/expense-validation";
import { formatMonthLabel } from "@/utils/date";
import { logger } from "@/utils/logger";
import { useTheme } from "@/hooks/use-theme";
import { todayIso } from "@/utils/local-date";
import { LoadFailedBanner } from "@/components/ui/ListToolbar";
import { DataRefreshScope } from "@/hooks/use-data-refresh";
import { useScopeKey } from "@/hooks/use-scope-key";

const HOME_TABS: SwipePagerPage[] = [
  { key: "overview", label: "Overview" },
  { key: "insights", label: "Insights" },
  { key: "simulator", label: "Projections" },
  { key: "vault", label: "Vault" },
];

/**
 * `present` overrides whether a card counts as on screen, for those that draw nothing without data of
 * their own (an element is always truthy). A title never sits over an empty space.
 */
/** Accounts and people-and-money cards are tiles, two to a row; the month's cards stay full width. */
const TILE_CARDS = new Set<HomeCardId>(["hisaab", "household", "credit_cards", "bank_balances", "wallets", "investments", "loans"]);

function renderHomeCards({ cards, present }: { cards: Partial<Record<HomeCardId, ReactNode>>; present: Partial<Record<HomeCardId, boolean | null>> }) {
  const order = getHomeCardOrder();
  const shown = (id: HomeCardId) => !!(present[id] ?? cards[id]);
  const headings = homeCardHeadings(order, shown);
  const out: ReactNode[] = [];
  let row: { key: string; tiles: ReactNode[] } | null = null;
  const closeRow = () => {
    if (row) {
      out.push(
        <View key={`tiles-${row.key}`} className="flex-row flex-wrap mx-4 mt-2" style={{ gap: 10 }}>
          {row.tiles}
        </View>,
      );
    }
    row = null;
  };
  for (const id of order) {
    const heading = headings[id];
    if (heading) {
      closeRow();
      out.push(
        <View key={`h-${id}`} className="mx-4 mt-6 mb-1">
          <Text className="text-label font-semibold uppercase tracking-wider text-muted-foreground">{heading}</Text>
        </View>,
      );
    }
    if (TILE_CARDS.has(id)) {
      if (!cards[id] || !shown(id)) continue;
      if (!row) row = { key: id, tiles: [] };
      row.tiles.push(<Fragment key={id}>{cards[id]}</Fragment>);
    } else {
      closeRow();
      out.push(<Fragment key={id}>{cards[id]}</Fragment>);
    }
  }
  closeRow();
  return out;
}

/** Longest Home shows the Arth loader on a cold start before rendering with what it has. */
const HOME_FIRST_LOAD_MAX_WAIT_MS = 6000;

export default function HomeScreen() {
  // Cards and pages here skip reloading when nothing changed (docs/SPEED_AND_VOICE_PROPOSAL.md, fix 3).
  const scopeKey = useScopeKey("home");
  const alert = useAlert();
  const router = useRouter();
  const { colors } = useColorScheme();
  const theme = useTheme();
  const month = getCurrentMonth();
  const { startDate, endDate } = getMonthDateRange(month);
  const daysRemaining = getDaysRemaining(month);

  // Only so Home knows the Together card has something to show under its title.
  const [hasHousehold, setHasHousehold] = useState(false);
  useDataRefresh(
    useCallback(async () => {
      setHasHousehold(!!(await getActiveHousehold().catch(() => null)));
    }, []),
  );

  // Seed every card from the last known Home data (non-destructive snapshot,
  // see services/home-preload.ts) so a re-mount after unlock renders instantly.
  const [snapshot] = useState(peekHomeSnapshot);
  const preloaded = snapshot?.data ?? null;

  // Cold start: show the Arth loader in place of Home until its first data is in, so Home never
  // opens on zeros. Done here, not by holding the root splash - that delayed the navigator and
  // raced the biometric-lock redirect (v4.1.6). Capped so Home can never stick on the loader.
  const [firstLoadDone, setFirstLoadDone] = useState(snapshot != null);

  // Once Home and the start-up preload are in, build Budget, Goals and Settings quietly, one at a
  // time, so the first switch to each plays its cross-fade instead of showing the tab you left
  // while the new one is still being drawn. Their data still loads when you open them. After the
  // preload, because Goals picks up its preloaded data when it is built. Not Transactions: a
  // filter handed to it from another screen must arrive before it is built.
  const navigation = useNavigation();
  useEffect(() => {
    if (!firstLoadDone) return;
    let cancelled = false;
    let task: { cancel: () => void } | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const tabs = [...(isPartOn("budget") ? ["budget"] : []), ...(isPartOn("goals") ? ["goals"] : []), "settings"];
    const preload = (navigation as unknown as { preload?: (name: string) => void }).preload;
    const next = () => {
      const name = tabs.shift();
      if (cancelled || !name || !preload) return;
      task = InteractionManager.runAfterInteractions(() => {
        if (cancelled) return;
        try {
          preload(name);
        } catch {
          // Only a head start: a tab that can't be built now is built when opened, as before.
        }
        timer = setTimeout(next, 400);
      });
    };
    void whenHomePreloadDone().then(() => {
      if (!cancelled) timer = setTimeout(next, 1000);
    });
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      task?.cancel();
    };
  }, [firstLoadDone, navigation]);
  useEffect(() => {
    if (firstLoadDone) return;
    const t = setTimeout(() => setFirstLoadDone(true), HOME_FIRST_LOAD_MAX_WAIT_MS);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [totalSpent, setTotalSpent] = useState(preloaded?.totalSpent ?? 0);
  const [totalBudget, setTotalBudget] = useState(preloaded?.totalBudget ?? 0);
  const [pendingCount, setPendingCount] = useState(preloaded?.pendingCount ?? 0);
  const [overdueCount, setOverdueCount] = useState(preloaded?.overdueCount ?? 0);
  const [upcomingDues, setUpcomingDues] = useState<Expense[]>(preloaded?.upcomingDues ?? []);
  const [dueReminders, setDueReminders] = useState<
    Awaited<ReturnType<typeof getDueRecurringReminders>>
  >(preloaded?.dueReminders ?? []);
  const [linkSheetFor, setLinkSheetFor] = useState<{
    ruleId: string;
    description: string;
    preloadedCandidates?: Expense[];
  } | null>(null);
  const [autoMatches, setAutoMatches] = useState<ReminderAutoMatch[]>(preloaded?.autoMatches ?? []);
  const [hisaabSummary, setHisaabSummary] = useState(preloaded?.hisaabSummary ?? {
    totalOwedToYou: 0,
    totalYouOwe: 0,
    netBalance: 0,
  });
  const [duplicateCount, setDuplicateCount] = useState(preloaded?.duplicateCount ?? 0);
  const [uncategorizedCount, setUncategorizedCount] = useState(preloaded?.uncategorizedCount ?? 0);
  // What the AI has waiting in Catch Up (a reply to paste, formats, same-place names): counted on
  // the Action required card, which replaced the old AI Assisted Setup card.
  const [aiWaitingCount, setAiWaitingCount] = useState(0);
  useDataRefresh(
    useCallback(async () => {
      const items = await loadCatchUpAiItems().catch(() => null);
      setAiWaitingCount(items ? countAiItems(items) : 0);
    }, []),
  );
  // Transactions with details from a bank email waiting in Catch Up.
  const [emailDetailsCount, setEmailDetailsCount] = useState(0);
  useDataRefresh(
    useCallback(async () => {
      setEmailDetailsCount(emailScanAvailable() ? await getPendingSuggestionCount() : 0);
    }, []),
  );
  const [showBackupReminder, setShowBackupReminder] = useState(shouldShowBackupWarning());
  const [ccAccounts, setCcAccounts] = useState<FinancialAccount[]>(preloaded?.ccAccounts ?? []);
  const [bankAccounts, setBankAccounts] = useState<FinancialAccount[]>(preloaded?.bankAccounts ?? []);
  const [walletAccounts, setWalletAccounts] = useState<FinancialAccount[]>(preloaded?.walletAccounts ?? []);
  // Card digits for Upcoming Dues ("Axis credit card ••4521"), so same-bank bills can be told apart.
  const accountIdentifiers = useMemo(
    () => new Map([...ccAccounts, ...bankAccounts, ...walletAccounts].map((a) => [a.id, a.account_identifier])),
    [ccAccounts, bankAccounts, walletAccounts],
  );
  const [ccExpenseTotals, setCcExpenseTotals] = useState<Record<string, number>>(preloaded?.ccExpenseTotals ?? {});
  const [computedBalanceMap, setComputedBalanceMap] = useState<Record<string, number | null>>(preloaded?.computedBalanceMap ?? {});
  const [investmentSummary, setInvestmentSummary] = useState<InvestmentSummary>(
    preloaded?.investmentSummary ?? { totalValue: 0, accountCount: 0, breakdown: [] },
  );
  // v17.4.0 — Loans summary (home stat card + Goals entry)
  const [loansSummary, setLoansSummary] = useState<LoansSummary | null>(preloaded?.loansSummary ?? null);
  const [refreshing, setRefreshing] = useState(false);
  const [smsScanning, setSmsScanning] = useState(false);
  const [activeHomeIndex, setActiveHomeIndex] = useState(0);
  const [visitedHomePages, setVisitedHomePages] = useState(new Set(["overview"]));
  useCustomisation();
  const homePages = HOME_TABS.filter((t) => t.key === "overview" || isPartOn(t.key as FeatureId));
  const activeHomePage = Math.min(activeHomeIndex, homePages.length - 1);
  const homePageKeys = homePages.map((p) => p.key).join();
  const handleHomeIndexChange = useCallback((idx: number) => {
    setActiveHomeIndex(idx);
    const key = homePageKeys.split(",")[idx];
    if (key) setVisitedHomePages((prev) => new Set([...prev, key]));
  }, [homePageKeys]);

  const handleHomeScan = useCallback(async () => {
    if (smsScanning) return;
    setSmsScanning(true);
    try {
      if (Platform.OS === "ios") {
        // iPhone can't read messages: take what the Shortcut handed over, else paste / set up.
        const outcome = await importHandedMessages();
        router.push(outcome ? "/expense/just-arrived" : "/settings/iphone-bank-messages");
        return;
      }
      if (isSmsDetectionEnabled()) {
        const accountIds = getSmsScanAccountIds();
        await runSmsScan({ manual: true, accountIds, range: "since_last" });
      }
      // Then the bank emails, so an email finds the SMS that just came in instead of adding it again.
      await runEmailCheckFromScan();
    } finally {
      setSmsScanning(false);
    }
  }, [smsScanning, router]);

  // Collapsible sections — dues expanded by default so they're visible without a tap
  // Both drawers start closed; a tap on the header opens one.
  const [duesOpen, setDuesOpen] = useState(false);
  const [remindersOpen, setRemindersOpen] = useState(false);

  // All setStates run synchronously in one batch — see the note in loadData
  // about split render cycles eating the first tap on hero cards.
  const applyHomeData = useCallback((d: HomePreloadData) => {
    setLoansSummary(d.loansSummary);
    setDueReminders(d.dueReminders);
    setAutoMatches(d.autoMatches);
    setTotalSpent(d.totalSpent);
    setTotalBudget(d.totalBudget);
    setPendingCount(d.pendingCount);
    setOverdueCount(d.overdueCount);
    setUpcomingDues(d.upcomingDues);
    setHisaabSummary(d.hisaabSummary);
    setDuplicateCount(d.duplicateCount);
    setUncategorizedCount(d.uncategorizedCount);
    setCcAccounts(d.ccAccounts);
    setBankAccounts(d.bankAccounts);
    setWalletAccounts(d.walletAccounts);
    setCcExpenseTotals(d.ccExpenseTotals);
    setComputedBalanceMap(d.computedBalanceMap);
    setInvestmentSummary(d.investmentSummary);
  }, []);

  const [loadFailed, setLoadFailed] = useState(false);
  const loadData = useCallback(async (source?: "focus" | "data-version") => {
    // Search can flip this too, so pick it up on coming back.
    setAmountsHiddenState(isAmountsHidden());
    // data-version triggers (SMS scan, smart rules, approvals) always reload —
    // they carry data no snapshot could have captured.
    if (source !== "data-version") {
      // Cold start: the preloader is usually still running when Home first
      // focuses. Wait for it instead of firing the same queries in parallel.
      // Only Home's own section of the preload matters here, not the other 13 screens.
      if (!peekHomeSnapshot()) await waitForHomeSection(HOME_FIRST_LOAD_MAX_WAIT_MS);
      const snap = peekHomeSnapshot();
      // A snapshot taken moments ago at the current data version is exactly
      // what a reload would return — apply it and skip the queries.
      if (snap && snap.version === getDataVersion() && Date.now() - snap.at < 30_000) {
        applyHomeData(snap.data);
        setFirstLoadDone(true);
        return;
      }
    }
    const version = getDataVersion();
    try {
      const today = todayIso();
      pruneExpiredDismissals();
      const [budgets, total, pending, hisaab, overdue, forecasts, dupScan, allAccounts, ccTotals, uncatCount, reminders, matches, loansSummaryResult] = await Promise.all([
        getBudgetsForMonth(DEFAULT_USER_ID, month).catch((e) => { logger.warn("getBudgetsForMonth failed", e); return []; }),
        getExpenseTotal(DEFAULT_USER_ID, startDate, endDate).catch((e) => { logger.warn("getExpenseTotal failed", e); return 0; }),
        getPendingExpenseCount(DEFAULT_USER_ID).catch((e) => { logger.warn("getPendingExpenseCount failed", e); return 0; }),
        getHisaabSummary(DEFAULT_USER_ID).catch((e) => { logger.warn("getHisaabSummary failed", e); return { totalOwedToYou: 0, totalYouOwe: 0, netBalance: 0 }; }),
        getOverdueForecasts(DEFAULT_USER_ID, today).catch((e) => { logger.warn("getOverdueForecasts failed", e); return []; }),
        getForecastExpenses(DEFAULT_USER_ID).catch((e) => { logger.warn("getForecastExpenses failed", e); return []; }),
        scanAllDuplicatesCached(DEFAULT_USER_ID).catch((e) => { logger.warn("scanAllDuplicatesCached failed", e); return { groups: [], scannedCount: 0, duplicateGroupCount: 0 }; }),
        getActiveAccounts(DEFAULT_USER_ID).catch((e) => { logger.warn("getActiveAccounts failed", e); return []; }),
        getCcExpenseTotals(DEFAULT_USER_ID, startDate, endDate).catch((e) => { logger.warn("getCcExpenseTotals failed", e); return {}; }),
        getUncategorizedCount(DEFAULT_USER_ID).catch((e) => { logger.warn("getUncategorizedCount failed", e); return 0; }),
        getDueRecurringReminders(DEFAULT_USER_ID).catch((e) => { logger.warn("getDueRecurringReminders failed", e); return []; }),
        findAutoMatches(DEFAULT_USER_ID).catch((e) => { logger.warn("findAutoMatches failed", e); return [] as ReminderAutoMatch[]; }),
        getLoansSummary(DEFAULT_USER_ID).catch((e) => { logger.warn("getLoansSummary failed", e); return null; }),
      ]);

      // Await the second-phase query BEFORE any setState so that React 18
      // auto-batching covers every update in a single render pass. The
      // previous structure interleaved awaits with setStates, splitting
      // into two render cycles — on Android this produced a mid-flight
      // touch responder rebind that ate the first tap on hero cards
      // until the user scrolled to force a re-layout.
      const allIds = allAccounts.map((a) => a.id);
      const balances = await getComputedBalances(allIds);

      const investmentAcctIds = allAccounts.filter((a) => a.account_type === "investment").map((a) => a.id);
      const investmentProductsMap = await batchInvestmentProducts(investmentAcctIds);
      const pensionAccts = allAccounts.filter((a) => isPensionLikeAccount(a, investmentProductsMap.get(a.id)));
      for (const p of pensionAccts) {
        if (balances[p.id] === null || balances[p.id] === undefined) {
          const unseeded = await computeUnseededBalance(p.id, month);
          balances[p.id] = unseeded.closing;
        }
      }

      const investmentLikeAccounts = allAccounts.filter(
        (a) => a.account_type === "investment" || a.account_type === "demat" || a.account_type === "pension",
      );
      const investmentSummaryResult = await getInvestmentSummary(DEFAULT_USER_ID, investmentLikeAccounts, investmentProductsMap)
        .catch((e) => { logger.warn("getInvestmentSummary failed", e); return { totalValue: 0, accountCount: 0, breakdown: [] }; });

      const activeDues = forecasts.filter(
        (f) => f.due_date && f.status !== "rejected",
      );
      const backupReminder = shouldShowBackupWarning();

      const data: HomePreloadData = {
        totalSpent: total,
        totalBudget: budgets.reduce((sum, b) => sum + b.amount, 0),
        pendingCount: pending,
        overdueCount: overdue.length,
        upcomingDues: activeDues,
        hisaabSummary: hisaab,
        duplicateCount: dupScan.duplicateGroupCount,
        uncategorizedCount: uncatCount,
        ccAccounts: allAccounts.filter((a) => a.account_type === "credit_card"),
        bankAccounts: allAccounts.filter((a) => a.account_type === "savings"),
        walletAccounts: allAccounts.filter((a) => a.account_type === "wallet"),
        ccExpenseTotals: ccTotals,
        computedBalanceMap: balances,
        investmentSummary: investmentSummaryResult,
        dueReminders: reminders,
        autoMatches: matches,
        loansSummary: loansSummaryResult,
      };
      saveHomeSnapshot(data, version);
      setShowBackupReminder(backupReminder);
      applyHomeData(data);
      setLoadFailed(false);
    } catch (e) {
      setLoadFailed(true);
      logger.warn("Home loadData failed", e);
    }
    setFirstLoadDone(true);
  }, [month, startDate, endDate, applyHomeData]);

  useDataRefresh(loadData);

  // Forecast lifecycle actions (shared hook)
  const {
    handleMarkPaid: handleForecastMarkPaid,
    handleRealise: handleForecastRealise,
    handleDelete: handleForecastDelete,
    handleRepaymentPaid: handleForecastRepaymentPaid,
    handlePaidExternally: handleForecastPaidExternally,
    handleAccountSelected,
    handleAccountPickerClose,
    accountPickerVisible,
  } = useForecastActions(loadData, setUpcomingDues);

  const remaining = totalBudget - totalSpent;
  const overallStatus = getBudgetStatus(totalSpent, totalBudget);
  const statusColor = getBudgetStatusColor(overallStatus);
  const budgetPct = totalBudget > 0 ? totalSpent / totalBudget : 0;

  // v15.5: Savings min-balance alerts. Filter down to unacknowledged-for-
  // this-month. Flag-gated — OFF means nothing renders. Recomputes when
  // the account list / balance map change, so as soon as a credit pushes
  // the balance back above min, the alert disappears.
  const [dismissTick, setDismissTick] = useState(0);
  const minBalanceBreaches = useMemo(() => {
    if (!getFlag("v15_min_balance_alert")) return [];
    const all = detectBreaches(bankAccounts, computedBalanceMap);
    return unacknowledgedBreaches(all, month);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bankAccounts, computedBalanceMap, month, dismissTick]);

  const handleDismissBreach = useCallback((accountId: string) => {
    acknowledgeBreach(accountId, month);
    setDismissTick((t) => t + 1);
  }, [month]);

  const healthLabel =
    overallStatus === "under" ? "On Track" :
    overallStatus === "warning" ? "Watch Spending" : "Over Budget";

  const [showVoiceSheet, setShowVoiceSheet] = useState(false);
  // The home-screen widget's Voice button opens artha://?voice=1: open the sheet once, then drop
  // the param so coming back to Home doesn't open it again.
  const { voice } = useLocalSearchParams<{ voice?: string }>();
  useEffect(() => {
    if (voice !== "1") return;
    setShowVoiceSheet(true);
    router.setParams({ voice: undefined });
  }, [voice, router]);
  // "Hide amounts" privacy toggle — masks every money figure app-wide
  // (formatAmount/formatCompact/formatNumber all check this). Local state
  // here is just for the icon itself; the actual masking is read live by
  // those formatters from services/privacy-mode.ts on every render.
  const [amountsHidden, setAmountsHiddenState] = useState(isAmountsHidden());
  // Every screen's header can flip it now, so pick it up again on coming back to Home.
  useFocusEffect(useCallback(() => setAmountsHiddenState(isAmountsHidden()), []));
  const handleToggleAmountsHidden = useCallback(() => {
    setAmountsHiddenState(toggleAmountsHidden());
  }, []);

  const smsScanIcon: "sync-outline" | "scan-outline" = smsScanning ? "sync-outline" : "scan-outline";
  const homeHeaderActions = [
    { icon: "search-outline" as const, onPress: () => router.push("/search"), accessibilityLabel: "Search or do something" },
    ...(isSpeechRecognitionAvailable ? [{ icon: "mic-outline" as const, onPress: () => setShowVoiceSheet(true) }] : []),
    {
      icon: amountsHidden ? "eye-off-outline" as const : "eye-outline" as const,
      onPress: handleToggleAmountsHidden,
      accessibilityLabel: amountsHidden ? "Show amounts" : "Hide amounts",
    },
    ...(Platform.OS === "ios" || isSmsDetectionEnabled() || emailScanAvailable() ? [{
      icon: smsScanIcon,
      onPress: handleHomeScan,
      disabled: smsScanning,
      accessibilityLabel: Platform.OS === "ios" ? "Bank messages: read, paste or set up" : emailScanAvailable() ? "Scan messages and bank emails" : "Scan messages",
    }] : []),
  ];

  if (!firstLoadDone) {
    return <ArthLoader step="Loading your finances..." />;
  }

  return (
    <DataRefreshScope skipKey={scopeKey}>
    <ScreenContainer>
      {loadFailed && <LoadFailedBanner onRetry={loadData} />}
      <ContextualHeader
        title="Arth · अर्थ"
        subtitle={formatMonthLabel(month, "long")}
        rightActions={homeHeaderActions}
        globalActions={false}
      />
      <SwipePager
        pages={homePages}
        activeIndex={activeHomePage}
        onIndexChange={handleHomeIndexChange}
      >
        <ScrollView
          className="flex-1"
          showsVerticalScrollIndicator={false}
          contentContainerStyle={{ paddingBottom: 80 }}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={async () => {
                setRefreshing(true);
                await loadData();
                setRefreshing(false);
              }}
            />
          }
        >
        {/* Stale backup warning */}
        {showBackupReminder && (
          <Pressable
            onPress={() => router.push("/settings/backup-restore")}
            className="mx-4 mt-3 p-3 rounded-xl flex-row items-center"
            style={{ backgroundColor: theme.warning + "1A" }}
          >
            <Ionicons name="shield-outline" size={20} color={theme.warning} />
            <View className="flex-1 ml-3">
              <Text className="text-sm font-semibold" style={{ color: theme.warning }}>
                Back up your data
              </Text>
              <Text className="text-xs text-muted-foreground mt-0.5">
                No backup for 30+ days. Tap to create one.
              </Text>
            </View>
            <Pressable
              onPress={() => {
                dismissBackupWarning();
                setShowBackupReminder(false);
              }}
              hitSlop={10}
              accessibilityLabel="Dismiss backup reminder"
            >
              <Ionicons name="close" size={18} color={colors.textSecondary} />
            </Pressable>
          </Pressable>
        )}

        {/* No money has moved for 3 days: are the balances still right? Self-loading; closable. */}
        {isHomeCardVisible("balance_check") && <BalanceCheckBanner />}

        {/* v15.5: Savings min-balance breach alerts (one per breached account) */}
        {isHomeCardVisible("min_balance_alert") && minBalanceBreaches.map((breach) => (
          <MinBalanceAlert
            key={breach.account.id}
            breach={breach}
            onDismiss={handleDismissBreach}
          />
        ))}

        {/* Action Required Card - unified review queue entry */}
        {/* Cards arrive in sequence when Home first opens (Appear plays on mount only, so data
            refreshes on focus don't replay it). */}
        {/* Always on: with no Queue page, this is how duplicates and uncategorized items get found. */}
        <Appear index={0}>
          <ReviewQueueCard
            counts={{
              pending: pendingCount,
              duplicates: duplicateCount,
              uncategorized: uncategorizedCount,
              ai: aiWaitingCount,
              email: emailDetailsCount,
            }}
            onPress={() => router.push("/expense/review-queue")}
            onCatchUp={() => router.push("/expense/catch-up")}
          />
        </Appear>

        {/* iPhone: what the bank-message Shortcut handed over. Self-loading; Android never shows it. */}
        <BankMessagesCard />
        {/* iPhone, until the first bank message arrives: how to set up the Shortcut, or paste one. */}
        <IphoneMessagesSetupCard />
        {/* Android: a newer Arth on Play (Play installs) or GitHub (APKs). Self-loading. */}
        <AppUpdateCard />

        {/* "Is <name> you?" — once, when bank SMS keep showing a name on transfers. Self-loading. */}
        <SelfNamePromptCard />
        <FirstScanSummaryCard />
        <SetupChecklistCard />
        {isPartOn("insights") && <YearReviewReadyCard />}

        {/* Cards in the order set in Customise Arth, with a title wherever the group changes. */}
        {renderHomeCards({
          present: {
            // Decides for itself whether to show, and has no title of its own: not counted, so an
            // empty one can't split a group and repeat its title.
            check_ins: false,
            household: isHomeCardVisible("household") && hasHousehold,
            credit_cards: isHomeCardVisible("credit_cards") && ccAccounts.length > 0,
            bank_balances: isHomeCardVisible("bank_balances") && bankAccounts.length > 0,
            wallets: isHomeCardVisible("wallets") && walletAccounts.length > 0,
            investments: isHomeCardVisible("investments") && investmentSummary.accountCount > 0,
          },
          cards: {
          check_ins: isHomeCardVisible("check_ins") && <Appear index={1}><CheckInsCard /></Appear>,
          my_month: <Appear index={2}>
          <MyMonthCard
            showCashFlow={isHomeCardVisible("my_month")}
            showSafeToSpend={isHomeCardVisible("safe_to_spend")}
            budget={
              isHomeCardVisible("total_spent") && totalBudget > 0
                ? { spent: totalSpent, total: totalBudget, remaining, progress: budgetPct, label: healthLabel, color: statusColor, daysLeft: daysRemaining }
                : null
            }
          />
        </Appear>,
          reminders: isHomeCardVisible("reminders") && dueReminders.length > 0 && (
          <Card className="mx-4 mt-3">
            <Pressable
              onPress={() => setRemindersOpen(!remindersOpen)}
              accessibilityLabel={`${remindersOpen ? "Collapse" : "Expand"} reminders`}
              accessibilityRole="button"
            >
              <SectionTitle
                icon="repeat-outline"
                title="Reminders"
                active
                right={
                  <View className="flex-row items-center" style={{ gap: 6 }}>
                    <StatusPill label={`${dueReminders.length}`} color={theme.primary} />
                    {autoMatches.length > 0 && <StatusPill label={`${autoMatches.length} matched`} color={theme.success} />}
                    <Chevron open={remindersOpen} size={16} color={theme.mutedForeground} />
                  </View>
                }
              />
            </Pressable>
            {remindersOpen && (
            <View className="mt-2">
            {dueReminders.map((r, i) => {
              const description =
                r.source?.description ?? r.source?.merchant_name ?? "Recurring";
              const isOverdue = r.state === "overdue";
              const last = r.lastFulfillment;
              const match = autoMatches.find((m) => m.ruleId === r.rule.id);
              const hasSingleMatch = match?.matches.length === 1;
              const hasMultipleMatches = (match?.matches.length ?? 0) > 1;
              const matchedExpense = hasSingleMatch ? match!.matches[0] : null;

              return (
                <View
                  key={r.rule.id}
                  className={`py-2 ${i < dueReminders.length - 1 ? "border-b border-border" : ""}`}
                >
                  {/* Row header: name + due date + action button */}
                  <View className="flex-row items-center justify-between">
                    <Pressable
                      className="flex-1 mr-2"
                      onPress={() => router.push(`/settings/recurring-rule-detail?ruleId=${r.rule.id}`)}
                      accessibilityRole="button"
                      accessibilityLabel={`Open reminder details for ${description}`}
                    >
                      <Text
                        className="text-sm text-foreground"
                        numberOfLines={1}
                      >
                        {description}
                      </Text>
                      <Text
                        className="text-label mt-0.5"
                        style={{
                          color: isOverdue
                            ? theme.danger
                            : theme.warning,
                        }}
                      >
                        {isOverdue
                          ? `Was due ${r.rule.next_due_date}`
                          : `Due ${r.rule.next_due_date === todayIso() ? "today" : "tomorrow"}`}
                        {last ? ` · Last paid ${last.cycle_due_date}` : ""}
                      </Text>
                    </Pressable>

                    {/* State C — multiple matches → "Review" opens sheet */}
                    {hasMultipleMatches && (
                      <Pressable
                        onPress={() => setLinkSheetFor({
                          ruleId: r.rule.id,
                          description,
                          preloadedCandidates: match!.matches,
                        })}
                        accessibilityRole="button"
                        className="px-3 py-1.5 rounded-pill flex-row items-center"
                        style={{ backgroundColor: theme.success + "22" }}
                      >
                        <Text className="text-xs font-semibold mr-1" style={{ color: theme.success }}>
                          {match!.matches.length} matches
                        </Text>
                        <Ionicons name="chevron-forward" size={12} color={theme.success} />
                      </Pressable>
                    )}

                    {/* State B — no match → Link + Skip */}
                    {!match && (
                      <View className="flex-row items-center" style={{ gap: 6 }}>
                        <Pressable
                          onPress={async () => {
                            try {
                              await skipReminderCycle(r.rule.id);
                              await loadData();
                            } catch (e) {
                              logger.warn("Skip reminder failed", e);
                              alert("Couldn't skip", formatError("Skip reminder", e));
                            }
                          }}
                          accessibilityRole="button"
                          accessibilityLabel="Skip this reminder cycle"
                          className="px-3 py-1.5 rounded-pill border"
                          style={{ borderColor: colors.border }}
                        >
                          <Text className="text-xs font-semibold text-muted-foreground">Skip</Text>
                        </Pressable>
                        <Pressable
                          onPress={() => setLinkSheetFor({ ruleId: r.rule.id, description })}
                          accessibilityRole="button"
                          accessibilityLabel="Link expense to this reminder"
                          className="px-3 py-1.5 rounded-pill"
                          style={{ backgroundColor: theme.primary }}
                        >
                          <Text className="text-xs font-semibold text-primary-foreground">Link</Text>
                        </Pressable>
                      </View>
                    )}
                  </View>

                  {/* State A — single match → inline approve/dismiss row */}
                  {hasSingleMatch && matchedExpense && (
                    <View
                      className="flex-row items-center mt-2 px-2 py-1.5 rounded-lg"
                      style={{ backgroundColor: theme.success + "12" }}
                    >
                      <Ionicons name="checkmark-circle" size={14} color={theme.success} />
                      <View className="flex-1 mx-2">
                        <Text className="text-xs font-medium text-foreground" numberOfLines={1}>
                          {matchedExpense.merchant_name ?? matchedExpense.description ?? "Expense"} · {matchedExpense.date}
                        </Text>
                        <Text className="text-label" style={{ color: theme.success }}>
                          {formatAmount(matchedExpense.amount)}
                        </Text>
                      </View>
                      <Pressable
                        onPress={async () => {
                          const ruleId = r.rule.id;
                          const expenseId = matchedExpense.id;
                          setAutoMatches((prev) => prev.filter((m) => m.ruleId !== ruleId));
                          try {
                            await fulfillReminder(ruleId, expenseId);
                            clearDismissalsForRule(ruleId);
                            await loadData();
                          } catch (e) {
                            logger.warn("Auto-match approve failed", e);
                            await loadData();
                          }
                        }}
                        accessibilityRole="button"
                        accessibilityLabel="Approve match"
                        className="px-2.5 py-1 rounded-md mr-1.5"
                        style={{ backgroundColor: theme.success }}
                      >
                        <Text className="text-xs font-semibold text-white">Approve</Text>
                      </Pressable>
                      <Pressable
                        onPress={() => {
                          dismissReminderMatch(r.rule.id, matchedExpense.id);
                          setAutoMatches((prev) =>
                            prev
                              .map((m) =>
                                m.ruleId === r.rule.id
                                  ? { ...m, matches: m.matches.filter((e) => e.id !== matchedExpense.id) }
                                  : m,
                              )
                              .filter((m) => m.matches.length > 0),
                          );
                        }}
                        accessibilityRole="button"
                        accessibilityLabel="Dismiss match"
                        hitSlop={8}
                      >
                        <Ionicons name="close" size={16} color={colors.textSecondary} />
                      </Pressable>
                    </View>
                  )}
                </View>
              );
            })}
            </View>
            )}
          </Card>
        ),
          upcoming_dues: isHomeCardVisible("upcoming_dues") && upcomingDues.length > 0 && (
          <View>
          <Card className="mx-4 mt-3">
            <Pressable
              onPress={() => setDuesOpen(!duesOpen)}
              accessibilityLabel={`${duesOpen ? "Collapse" : "Expand"} upcoming dues`}
              accessibilityRole="button"
            >
              <SectionTitle
                icon="time-outline"
                title="Upcoming dues"
                color={theme.warning}
                right={
                  <View className="flex-row items-center" style={{ gap: 6 }}>
                    <StatusPill label={`${upcomingDues.length}`} color={theme.warning} />
                    <Text className="text-body font-bold" style={{ color: theme.warning }}>
                      {formatAmount(upcomingDues.reduce((s, f) => s + f.amount, 0))}
                    </Text>
                    <Chevron open={duesOpen} size={16} color={theme.mutedForeground} />
                  </View>
                }
              />
            </Pressable>
            {duesOpen && (
              <>
                <View className="mt-3">
                {upcomingDues.slice(0, 4).map((f) => (
                  <View key={f.id} className="border-t border-border">
                    <DueRow
                      due={f}
                      accountIdentifier={f.account_id ? accountIdentifiers.get(f.account_id) : null}
                      onOpen={(id) => router.push(`/expense/${id}`)}
                      onMarkAsPaid={handleForecastMarkPaid}
                      onRealiseNow={handleForecastRealise}
                      onDelete={handleForecastDelete}
                      onRepaymentPaid={handleForecastRepaymentPaid}
                      onPaidExternally={handleForecastPaidExternally}
                    />
                  </View>
                ))}
                </View>
                {upcomingDues.length > 4 && (
                  <Pressable
                    onPress={() => router.push("/expense/review-queue")}
                    accessibilityLabel={`View all ${upcomingDues.length} dues`}
                    accessibilityRole="button"
                    className="border-t border-border pt-3 items-center"
                  >
                    <Text className="text-xs font-medium" style={{ color: theme.primary }}>
                      +{upcomingDues.length - 4} more - view all
                    </Text>
                  </Pressable>
                )}
              </>
            )}
          </Card>
          </View>
        ),
          hisaab: isHomeCardVisible("hisaab") && (
            <HomeTile
              index={0}
              icon="people-outline"
              label="Hisaab"
              value={Math.abs(hisaabSummary.netBalance)}
              tone={hisaabSummary.netBalance > 0 ? "success" : hisaabSummary.netBalance < 0 ? "danger" : "default"}
              sub={
                hisaabSummary.totalOwedToYou > 0 && hisaabSummary.totalYouOwe > 0
                  ? `${formatAmount(hisaabSummary.totalOwedToYou)} owed · ${formatAmount(hisaabSummary.totalYouOwe)} you owe`
                  : hisaabSummary.netBalance > 0
                    ? "Owed to you"
                    : hisaabSummary.netBalance < 0
                      ? "You owe"
                      : "All settled"
              }
              onPress={() => router.push("/hisaab/persons")}
            />
          ),
          household: isHomeCardVisible("household") && <HouseholdCard tileIndex={1} />,
          credit_cards: isHomeCardVisible("credit_cards") && (
            <CreditCardDashboard accounts={ccAccounts} expenseTotals={ccExpenseTotals} computedBalances={computedBalanceMap} tileIndex={2} />
          ),
          bank_balances: isHomeCardVisible("bank_balances") && <BankBalanceSummary accounts={bankAccounts} tileIndex={3} />,
          wallets: isHomeCardVisible("wallets") && <WalletSummary accounts={walletAccounts} tileIndex={4} />,
          investments: isHomeCardVisible("investments") && (
            <InvestmentsSummaryCard
              totalValue={investmentSummary.totalValue}
              accountCount={investmentSummary.accountCount}
              breakdown={investmentSummary.breakdown}
              tileIndex={5}
            />
          ),
          loans: isHomeCardVisible("loans") && loansSummary && loansSummary.activeCount > 0 && (
            <LoanSummaryCard summary={loansSummary} tileIndex={6} />
          ),
          },
        })}

        </ScrollView>

        {isPartOn("insights") ? (visitedHomePages.has("insights") ? <InsightsPage /> : <View style={{ flex: 1 }} />) : null}
        {isPartOn("simulator") ? (visitedHomePages.has("simulator") ? <SimulatorPage /> : <View style={{ flex: 1 }} />) : null}
        {isPartOn("vault") ? (visitedHomePages.has("vault") ? <VaultPage showInlineAdd /> : <View style={{ flex: 1 }} />) : null}
      </SwipePager>

      <AccountPickerSheet
        visible={accountPickerVisible}
        onSelect={handleAccountSelected}
        onClose={handleAccountPickerClose}
        title="Pay from which account?"
      />

      {/* Recurring-reminder link sheet. Picked expense → fulfillReminder. */}
      {linkSheetFor && (
        <LinkExpenseSheet
          visible={true}
          ruleId={linkSheetFor.ruleId}
          ruleDescription={linkSheetFor.description}
          preloadedCandidates={linkSheetFor.preloadedCandidates}
          onPickExisting={async (expenseId) => {
            const ruleId = linkSheetFor.ruleId;
            setLinkSheetFor(null);
            try {
              await fulfillReminder(ruleId, expenseId);
              clearDismissalsForRule(ruleId);
              await loadData();
            } catch (e) {
              // Surfaced, not swallowed. This used to log and continue, so a failing link was
              // indistinguishable from a no-op - reported as "nothing happens".
              logger.warn("Couldn't link expense", e);
              alert("Couldn't link", formatError("Link reminder", e));
            }
          }}
          onLogNew={() => {
            const ruleId = linkSheetFor.ruleId;
            setLinkSheetFor(null);
            router.push({
              pathname: "/expense/add",
              params: { fulfillsReminderId: ruleId },
            });
          }}
          onClose={() => setLinkSheetFor(null)}
        />
      )}
      <VoiceEntrySheet visible={showVoiceSheet} onClose={() => setShowVoiceSheet(false)} />
    </ScreenContainer>
    </DataRefreshScope>
  );
}
