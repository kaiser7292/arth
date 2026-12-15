import { tint } from "@/constants/brand";
import { TransactionRow, type TransactionRowStatus } from "@/components/ui/TransactionRow";
import { isPartOn } from "@/services/customise";
import { creditLook } from "@/services/expense-types";
import { useListTools } from "@/hooks/use-list-tools";
import { transactionDayLabel } from "@/utils/day-label";
import type { ListField, ListSort } from "@/utils/list-tools";
import { AccountPickerSheet } from "@/components/expense/AccountPickerSheet";
import { Badge, Button, Card, DateInput, FABMenu, DrawerCell, GroupHeading, Input, ListToolbar, LoadFailedBanner, Money, PeriodNavigator, ScreenContainer, SectionTitle, Segmented, Sheet, Text } from "@/components/ui";
import { defaultEntryDate } from "@/utils/ledger-dates";
import type { FABMenuItem } from "@/components/ui";
import { DEFAULT_USER_ID } from "@/constants/app";
import { TRANSFER_COLOR } from "@/constants/semantic-colors";

import { useAlert } from "@/hooks/use-alert";
import { useDataRefresh } from "@/hooks/use-data-refresh";
import {
    adjustAccountAvailable,
    clearAccountLedger,
    computeUnseededBalance,
    getEarliestMonthForAccounts,
    getLedgerExpenses,
    getMonthBalanceSummary,
    isAccountSeeded,
} from "@/services/account-balance";
import {
    addCredit,
    deleteCredit,
    getCreditsForMonth,
    updateCredit,
} from "@/services/account-credit";
import {
    deleteTransfer,
    getTransfersForMonth,
    getTransfersInTotal,
    getTransfersOutTotal,
    reclassifyCreditAsTransfer,
} from "@/services/account-transfer";
import { getCheckpoints, getIdsAfterCheckpoint, getUnexplainedGaps, isBankType, type Anchor } from "@/services/balance-book";
import { removeCheckpoint } from "@/services/balance-checkpoints";
import { getCurrentMonth } from "@/services/budget";
import type { BalanceBasis } from "@/services/home-preload";
import { handleDematWithdrawalSideEffects } from "@/services/demat-transfer";
import { isDematLikeAccountById } from "@/services/investment-accounts";
import { balanceBasisNote } from "@/components/account/AccountCards";
import { OpeningBalanceBanner } from "@/components/account/OpeningBalanceBanner";
import { Statement } from "@/components/ui/LinkRow";
import type { FinancialAccount } from "@/services/financial-account";
import { getActiveAccounts, getAllAccounts } from "@/services/financial-account";
import { getVaultEntriesForAccount } from "@/services/vault";
import { formatStmtDay, formatStmtRange, getReconStateFor, type MonthReconState } from "@/services/reconciliation/reconciliation-crud";
import { getPersonsByIds, getSettlementsForCredits } from "@/services/hisaab";
import { getMonthDateRange } from "@/utils/budget-helpers";
import { formatLocalDate } from "@/utils/fiscal-year";
import { formatAdjustmentDescription, formatExactAmount } from "@/utils/format";
import { logger } from "@/utils/logger";
import { transactionTitle } from "@/utils/transaction-title";
import { getCategories } from "@/services/category";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { KeyboardAvoidingView, Modal, Platform, Pressable, RefreshControl, ScrollView, TextInput, View } from "react-native";
import Animated from "react-native-reanimated";
import { listLayout } from "@/components/motion/motion";
import { useTheme } from "@/hooks/use-theme";
import { todayIso } from "@/utils/local-date";
import { useGuardedLoad } from "@/hooks/use-guarded-load";

interface LedgerEntry {
  id: string;
  type: "debit" | "credit" | "transfer_in" | "transfer_out";
  amount: number;
  splitPersonName: string | null;
  description: string;
  /** Searchable alongside the description. */
  merchant?: string | null;
  /** An expense's category, for grouping. */
  categoryName?: string | null;
  /** Its icon and colour, for the row's tile and chip. */
  category?: { name: string; icon: string; color: string };
  /** A credit's type: its icon and name on the row. */
  creditType?: { name: string; icon: string; color: string };
  date: string;
  source: string;
  isRefund: boolean;
  isAdjustment?: boolean;
  /** The part of a confirmed balance no transaction explains: worked out, not a row in the database. */
  gap?: { confirmed: number };
  canDelete: boolean;
  reclassifiedAsTransfer?: boolean;
  linkedTransferId?: string | null;
  counterAccountName?: string;
  /** For shared-pool CC ledgers: which sibling card this entry came from. */
  cardLast4?: string;
  /** Original account_id — used for per-card filter in shared pools. */
  sourceAccountId?: string;
  /** v15.12.1: full SMS body preserved when a transfer was reclassified from an SMS credit/debit. */
  rawSourceText?: string | null;
  /** v15.12.1: DLT sender ID of the originating SMS. */
  sourceSmsAddress?: string | null;
  /** v15.12.1: if this credit is linked as a hisaab settlement, the person's name + id for display and deep-link. */
  linkedHisaabPersonId?: string;
  linkedHisaabPersonName?: string;
  /**
   * v15.13.1: for SMS-detected refund credits AND manual refund rows, the
   * originating expense id. Tapping the ledger row deep-links to the
   * originating expense detail so the user can audit the refund→source pair.
   */
  refundOfExpenseId?: string;
  /** v17.x: updated_at timestamp for concurrent edit protection */
  updatedAt?: string;
  /**
   * For transfers: the linked expense id if the transfer was created by
   * reclassifying an expense. Tapping the transfer row deep-links to the
   * expense detail.
   */
  linkedExpenseId?: string | null;
}

const isLedgerTransfer = (e: LedgerEntry) => e.type === "transfer_in" || e.type === "transfer_out";
const ledgerKind = (e: LedgerEntry) =>
  isLedgerTransfer(e) ? "Transfers" : e.isAdjustment ? "Balance corrections" : e.isRefund ? "Refunds" : e.type === "credit" ? "Credits" : "Debits";
const ledgerAmount = (e: LedgerEntry) => (e.type === "debit" || e.type === "transfer_out" ? -e.amount : e.amount);
const LEDGER_SORTS: ListSort<LedgerEntry>[] = [
  { id: "date_desc", label: "Newest first", compare: (a, b) => b.date.localeCompare(a.date) },
  { id: "date_asc", label: "Oldest first", compare: (a, b) => a.date.localeCompare(b.date) },
  { id: "amount_desc", label: "Amount (highest first)", compare: (a, b) => b.amount - a.amount },
  { id: "amount_asc", label: "Amount (lowest first)", compare: (a, b) => a.amount - b.amount },
];

export default function AccountLedgerScreen() {
  const router = useRouter();
  const alert = useAlert();
  const { accountId, month: monthParam, autoOpenAdjust, transferId: focusTransferId, filterMode } = useLocalSearchParams<{
    accountId: string;
    month?: string;
    autoOpenAdjust?: string;
    transferId?: string;
    filterMode?: string;
  }>();
  const theme = useTheme();
  // Theme-aware status colors (migrated from flat STATUS_COLORS in v14.8.0).
  const scrollRef = useRef<ScrollView>(null);

  // When keyboard opens for the bottom "clear ledger" area we previously
  // auto-scrolled to the end. Forms now render at top of the scroll view, so
  // auto-scroll on keyboard was actively hiding them. KeyboardAvoidingView
  // handles field visibility without this listener.

  const [month, setMonth] = useState(monthParam ?? getCurrentMonth());
  const [refreshing, setRefreshing] = useState(false);
  const [opening, setOpening] = useState(0);
  const [totalExpenses, setTotalExpenses] = useState(0);
  const [totalCredits, setTotalCredits] = useState(0);
  const [totalTransfersOut, setTotalTransfersOut] = useState(0);
  const [totalTransfersIn, setTotalTransfersIn] = useState(0);
  const [closing, setClosing] = useState(0);
  const [seeded, setSeeded] = useState(false);
  // Banks and wallets: whether the balance comes from the user, the bank's message, or isn't known.
  const [basis, setBasis] = useState<BalanceBasis>("given");
  const [bankLedger, setBankLedger] = useState(false);
  const [checkpoints, setCheckpoints] = useState<Anchor[]>([]);
  const [isCreditCard, setIsCreditCard] = useState(false);
  const [poolSiblings, setPoolSiblings] = useState<{ id: string; last4: string }[]>([]);
  const [entries, setEntries] = useState<LedgerEntry[]>([]);
  // All active accounts, refreshed alongside the ledger. Lets callbacks
  // (e.g. handleConvertConfirm) look up an account's type without
  // another round-trip to the DB.
  const [allAccountsState, setAllAccountsState] = useState<FinancialAccount[]>([]);
  const [showAddCredit, setShowAddCredit] = useState(false);
  const [editingCreditId, setEditingCreditId] = useState<string | null>(null);
  const [creditAmount, setCreditAmount] = useState("");
  const [creditDescription, setCreditDescription] = useState("");
  const [creditDate, setCreditDate] = useState("");

  // Adjust-available form state
  const [showAdjust, setShowAdjust] = useState(autoOpenAdjust === "1");
  const [adjustActual, setAdjustActual] = useState("");
  // A card is corrected by what's used (owed) or by what's left to spend (owner, Nov 2026).
  const [adjustAs, setAdjustAs] = useState<"used" | "available">("used");
  const [adjustDescription, setAdjustDescription] = useState("");


  // Convert credit to transfer
  const [showConvertPicker, setShowConvertPicker] = useState(false);
  const [convertingCreditId, setConvertingCreditId] = useState<string | null>(null);
  const [convertingCreditUpdatedAt, setConvertingCreditUpdatedAt] = useState<string | null>(null);
  const [convertingCreditAmount, setConvertingCreditAmount] = useState<number | null>(null);
  const [convertingCreditDate, setConvertingCreditDate] = useState<string | null>(null);

  // v15.12.1: Source SMS viewer — shown when the user taps a transfer row that
  // was reclassified from an SMS-sourced credit/debit.
  const [sourceSmsModal, setSourceSmsModal] = useState<
    | { body: string; address: string | null; description: string }
    | null
  >(null);

  // Account lookup for transfer display
  const [accountMap, setAccountMap] = useState<Map<string, string>>(new Map());

  // When opened with focusTransferId, scroll to that row after it renders
  const focusedRowY = useRef<number | null>(null);
  const didScrollToFocus = useRef(false);

  // Month bounds for navigation
  const [minMonth, setMinMonth] = useState<string | undefined>(undefined);
  const maxMonth = useMemo(() => {
    const now = new Date();
    const future = new Date(now.getFullYear(), now.getMonth() + 3, 1);
    return `${future.getFullYear()}-${String(future.getMonth() + 1).padStart(2, "0")}`;
  }, []);

  const { startDate, endDate } = useMemo(() => getMonthDateRange(month), [month]);
  // The Reconcile button says whether a statement for this month is under way or done.
  const [reconState, setReconState] = useState<MonthReconState>({ kind: "none" });
  const reconSeq = useRef(0);
  useDataRefresh(useCallback(async () => {
    if (!accountId) return;
    const seq = ++reconSeq.current;
    try {
      const st = await getReconStateFor(accountId, startDate, endDate);
      if (seq === reconSeq.current) setReconState(st);
    } catch (e) {
      logger.warn("Reconcile state failed (non-fatal):", e);
      if (seq === reconSeq.current) setReconState({ kind: "none" });
    }
  }, [accountId, startDate, endDate]), { reloadOnFocus: true }); // reconciling doesn't mark data changed
  /** "1 Nov" and the month's last day, for the statement's labels (board "Account ledger"). */
  const dayLabel = (iso: string) => {
    const [, m, d] = iso.slice(0, 10).split("-").map(Number);
    return `${d} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][m - 1]}`;
  };

  const ledgerRowsIn = useMemo(
    () => (filterMode === "transfers" ? entries.filter(isLedgerTransfer) : entries),
    [entries, filterMode],
  );
  const ledgerFields = useMemo<ListField<LedgerEntry>[]>(
    () => [
      { id: "date", label: "Date", keyOf: (e) => e.date.slice(0, 10), labelOf: transactionDayLabel, group: true, groupOrder: "first" },
      { id: "kind", label: "Transaction type", keyOf: ledgerKind, group: true, filter: true },
      {
        id: "category",
        label: "Category or type",
        keyOf: (e) => (isLedgerTransfer(e) ? "Transfers" : e.isAdjustment ? "Balance corrections" : (e.creditType?.name ?? e.categoryName)),
        noneLabel: "Uncategorized",
        group: true,
        filter: true,
        searchable: true,
      },
      { id: "merchant", label: "Merchant or payer", keyOf: (e) => e.merchant?.trim(), noneLabel: "No merchant", group: true, filter: true, searchable: true },
      // Only cards sharing one limit have more than one to choose from.
      ...(poolSiblings.length > 1
        ? [{
            id: "card",
            label: "Card",
            keyOf: (e: LedgerEntry) => e.sourceAccountId,
            labelOf: (k: string) => `•••• ${poolSiblings.find((s) => s.id === k)?.last4 ?? ""}`,
            noneLabel: "No card",
            filter: true,
          }]
        : []),
    ],
    [poolSiblings],
  );
  const ledgerSearch = useCallback(
    (e: LedgerEntry) => ({ texts: [e.description, e.merchant, e.counterAccountName, e.splitPersonName], amounts: [e.amount] }),
    [],
  );
  const balanceAfter = useMemo(() => {
    const m = new Map<string, number>();
    if (basis === "none") return m;
    // The list arrives newest first; walk it oldest first, keeping the order within a day.
    const asc = entries
      .map((e, i) => ({ e, i }))
      .sort((a, b) => (a.e.date.slice(0, 10) === b.e.date.slice(0, 10) ? b.i - a.i : a.e.date < b.e.date ? -1 : 1));
    // Counted up to the closing, so it holds even when a balance was set partway through the month.
    const moved = entries.reduce((s, e) => s + ((e.type === "credit" || e.type === "transfer_in") !== isCreditCard ? e.amount : -e.amount), 0);
    let bal = isCreditCard ? opening : closing - moved;
    for (const { e } of asc) {
      const up = e.type === "credit" || e.type === "transfer_in";
      // A card counts what you owe: spending raises it, money in lowers it.
      bal += (isCreditCard ? !up : up) ? e.amount : -e.amount;
      m.set(e.id, Math.round(bal * 100) / 100);
    }
    return m;
  }, [entries, opening, closing, isCreditCard, basis]);

  const tools = useListTools<LedgerEntry>({
    screen: "account_ledger",
    noun: { one: "transaction", many: "transactions" },
    rows: ledgerRowsIn,
    fields: ledgerFields,
    search: ledgerSearch,
    searchPlaceholder: "Search name or >5000",
    sorts: LEDGER_SORTS,
    amountOf: ledgerAmount,
    // Grouped by day unless you pick another grouping (owner, Nov 2026).
    defaultGroup: "date",
  });
  const filteredEntries = tools.rows;
  const ledgerRows = tools.grouped;

  // Cards sharing one limit show every card's rows; start on the card that was opened. Once per
  // card, so clearing the chip sticks.
  const cardFilterFor = useRef<string | null>(null);
  const { setFieldFilter } = tools;
  useEffect(() => {
    if (!accountId || cardFilterFor.current === accountId) return;
    if (poolSiblings.length > 1 && poolSiblings.some((s) => s.id === accountId)) {
      cardFilterFor.current = accountId;
      setFieldFilter("card", [accountId]);
    }
  }, [accountId, poolSiblings, setFieldFilter]);

  // A quick change of month starts a second load: the first must not finish over it.
  const loadRun = useRef(0);
  const loadData = useCallback(async () => {
      if (!accountId) return;
      const run = ++loadRun.current;
      const stale = () => run !== loadRun.current;

      // For shared-limit CCs, sibling cards may have older activity.
      // Expand the period selector's min-month to cover the whole bank group.
      const allAccountsForMin = await getActiveAccounts(DEFAULT_USER_ID);
      // A closed account's ledger still opens, so look past the active ones.
      const current = allAccountsForMin.find((a) => a.id === accountId) ?? (await getAllAccounts(DEFAULT_USER_ID)).find((a) => a.id === accountId);
      if (stale()) return;
      setIsCreditCard(current?.account_type === "credit_card");
      const groupIds =
        current?.account_type === "credit_card"
          ? allAccountsForMin
              .filter(
                (a) =>
                  a.account_type === "credit_card" &&
                  a.bank_name === current.bank_name,
              )
              .map((a) => a.id)
          : [accountId];
      const earliest = await getEarliestMonthForAccounts(groupIds);
      if (stale()) return;
      setMinMonth(earliest ?? undefined);

      const accountSeeded = await isAccountSeeded(accountId);
      if (stale()) return;
      setSeeded(accountSeeded);

      // For shared-pool CCs, aggregate ledger summary AND transactions across
      // siblings so the user sees a single pool-level ledger.
      const isPoolCC =
        current?.account_type === "credit_card" && groupIds.length > 1;
      const ledgerAccountIds = isPoolCC ? groupIds : [accountId];
      const poolIdSet = new Set(ledgerAccountIds);

      // Publish pool siblings for the filter chip row.
      if (isPoolCC) {
        const siblings = allAccountsForMin
          .filter((a) => poolIdSet.has(a.id))
          .map((a) => ({ id: a.id, last4: a.account_identifier }));
        setPoolSiblings(siblings);
      } else {
        setPoolSiblings([]);
      }

      let balanceData: { opening: number; expenses: number; credits: number; closing: number };
      const bankLike = isBankType(current?.account_type);
      const booked = bankLike ? await getMonthBalanceSummary(accountId, month) : null;
      if (stale()) return;
      setBankLedger(bankLike);
      setBasis(!bankLike || (booked && !booked.estimated) ? "given" : booked ? "estimate" : "none");

      if (bankLike) {
        // A bank or wallet with no balance given and none in its messages has no balance to show.
        balanceData = booked
          ? { opening: booked.opening_balance, expenses: booked.expenses, credits: booked.credits, closing: booked.closing_balance }
          : { opening: 0, expenses: 0, credits: 0, closing: 0 };
      } else if (accountSeeded) {
        // Perf (v14.8.0): parallel fan-out across pool siblings instead of a
        // serial for-await loop. Shared-pool CCs with 5 sibling cards drop
        // from 5 serial queries to 1 round-trip.
        //
        // Per account, not per screen: getMonthBalanceSummary returns null when there is a
        // GAP between the seeded month and the one being viewed, because
        // getOrCreateMonthBalance chains only one month back and is deliberately not
        // recursive - making it recursive caused UNIQUE constraint errors and took the whole
        // ledger down with it. A pension account seeded at 0 in 2022-06 and viewed in 2026-09
        // has no row for 2026-08, so every total silently stayed 0 and the closing balance
        // never appeared.
        //
        // computeUnseededBalance is the answer .context/ prescribes for exactly this: it
        // chains forward from the account's earliest activity, so each month opens on the
        // previous month's closing without any recursion.
        const summaries = await Promise.all(
          ledgerAccountIds.map(async (id) => {
            const seededSummary = await getMonthBalanceSummary(id, month);
            if (seededSummary) {
              return {
                opening: seededSummary.opening_balance,
                expenses: seededSummary.expenses,
                credits: seededSummary.credits,
                closing: seededSummary.closing_balance,
              };
            }
            return computeUnseededBalance(id, month);
          }),
        );
        let opening = 0, expenses = 0, credits = 0, closing = 0;
        for (const summary of summaries) {
          opening += summary.opening;
          expenses += summary.expenses;
          credits += summary.credits;
          closing += summary.closing;
        }
        balanceData = { opening, expenses, credits, closing };
      } else {
        balanceData = await computeUnseededBalance(accountId, month);
      }

      if (stale()) return;
      setOpening(balanceData.opening);
      setTotalExpenses(balanceData.expenses);
      setTotalCredits(balanceData.credits);
      setClosing(balanceData.closing);

      // Fetch transfer totals for summary card display
      const [txOutTotals, txInTotals] = await Promise.all([
        Promise.all(ledgerAccountIds.map((id) => getTransfersOutTotal(id, startDate, endDate))),
        Promise.all(ledgerAccountIds.map((id) => getTransfersInTotal(id, startDate, endDate))),
      ]);
      if (stale()) return;
      setTotalTransfersOut(txOutTotals.reduce((s, v) => s + v, 0));
      setTotalTransfersIn(txInTotals.reduce((s, v) => s + v, 0));

      // Fetch individual transactions — aggregated across pool siblings when applicable.
      const expenseLists = await Promise.all(
        ledgerAccountIds.map((id) => getLedgerExpenses(id, startDate, endDate)),
      );
      const creditLists = await Promise.all(
        ledgerAccountIds.map((id) => getCreditsForMonth(id, startDate, endDate)),
      );
      const transferLists = await Promise.all(
        ledgerAccountIds.map((id) => getTransfersForMonth(id, startDate, endDate)),
      );
      const expenses = expenseLists.flat();
      const credits = creditLists.flat();
      // Dedup transfers — intra-pool transfers would otherwise show twice (once per side).
      const seenTransferIds = new Set<string>();
      const transfers = transferLists.flat().filter((t) => {
        if (seenTransferIds.has(t.id)) return false;
        seenTransferIds.add(t.id);
        return true;
      });
      // Perf (v14.8.0): reuse allAccountsForMin fetched above; no second
      // round-trip for the same query.
      if (stale()) return;
      setAllAccountsState(allAccountsForMin);

      // Build account name map for transfer display with inactive account fallback
      const activeAcctMap = new Map<string, string>();
      const inactiveAcctMap = new Map<string, { name: string; isInactive: boolean }>();
      
      // Build active account map
      for (const a of allAccountsForMin) {
        activeAcctMap.set(a.id, a.account_label || `${a.bank_name} ****${a.account_identifier}`);
      }
      
      // Fetch inactive accounts for fallback
      const allAccounts = await getAllAccounts(DEFAULT_USER_ID);
      for (const a of allAccounts) {
        if (a.is_active === 0) {
          inactiveAcctMap.set(a.id, {
            name: a.account_label || `${a.bank_name} ****${a.account_identifier}`,
            isInactive: true,
          });
        }
      }
      
      // Combined lookup function: check active first, then inactive
      const getAccountName = (accountId: string | null): string => {
        if (!accountId) return "(Account deleted)";
        
        // Check active accounts first
        const activeName = activeAcctMap.get(accountId);
        if (activeName) return activeName;
        
        // Check inactive accounts as fallback
        const inactiveInfo = inactiveAcctMap.get(accountId);
        if (inactiveInfo) return `${inactiveInfo.name} (Inactive)`;
        
        // Account not found at all
        return "(Account deleted)";
      };
      
      if (stale()) return;
      setAccountMap(activeAcctMap);

      // Lookup of accountId → last-4, used to stamp individual ledger entries
      // with which sibling card they belong to (shared-pool CC view).
      const last4Map = new Map<string, string>();
      if (isPoolCC) {
        for (const a of allAccountsForMin) {
          if (poolIdSet.has(a.id)) last4Map.set(a.id, a.account_identifier);
        }
      }

      // Build combined ledger entries
      const ledger: LedgerEntry[] = [];

      // Batch-resolve hisaab person names for split expenses — single query
      // via getPersonsByIds. Previously fired one getPerson() per split
      // partner (N+1).
      const personIds = Array.from(
        new Set(expenses.filter((e) => e.split_person_id).map((e) => e.split_person_id!)),
      );
      const personsById = await getPersonsByIds(personIds);
      const personMap = new Map<string, string>();
      for (const [pid, p] of personsById) personMap.set(pid, p.name);

      // v15.12.1: for every credit row, look up any linked hisaab settlement
      // (both recordSettlement-created AND linkCreditAsSettlement-linked).
      // One batch query — previously there was no UI surface for this on the
      // account ledger at all.
      const settlementByCreditId = await getSettlementsForCredits(credits.map((c) => c.id));

      // Names rows that have no description or merchant, so it can't be allowed to stop the load.
      const categoryNames = new Map<string, string>();
      const categoryLooks = new Map<string, { name: string; icon: string; color: string }>();
      try {
        for (const c of await getCategories(DEFAULT_USER_ID)) {
          categoryNames.set(c.id, c.name);
          categoryLooks.set(c.id, { name: c.name, icon: c.icon, color: c.color });
        }
      } catch (e) {
        logger.warn("Ledger category names failed (non-fatal):", e);
      }

      for (const exp of expenses) {
        const isAdjustment = exp.nature === "ledger_adjustment";
        const adjRaises = isAdjustment && !(exp.description ?? "").includes(" -]");
        // "+" raises the closing: more money in a bank or wallet (a credit), more used on a card (a debit).
        const cardLedger = current?.account_type === "credit_card";
        const type: LedgerEntry["type"] = isAdjustment
          ? ((cardLedger ? adjRaises : !adjRaises) ? "debit" : "credit")
          : (exp.refund_of_expense_id ? "credit" : "debit");
        ledger.push({
          id: exp.id,
          type,
          amount: exp.split_original_amount ?? exp.amount,
          splitPersonName: exp.split_person_id ? (personMap.get(exp.split_person_id) ?? null) : null,
          description: isAdjustment
            ? formatAdjustmentDescription(exp.description)
            : transactionTitle(exp, exp.category_id ? categoryNames.get(exp.category_id) : null, "Expense"),
          merchant: exp.merchant_name,
          categoryName: exp.category_id ? categoryNames.get(exp.category_id) : null,
          category: exp.category_id ? categoryLooks.get(exp.category_id) : undefined,
          reclassifiedAsTransfer: exp.reclassified_as_transfer === 1,
          linkedTransferId: exp.linked_transfer_id,
          date: exp.date,
          source: exp.source,
          isRefund: !!exp.refund_of_expense_id,
          refundOfExpenseId: exp.refund_of_expense_id ?? undefined,
          isAdjustment,
          canDelete: isAdjustment,
          sourceAccountId: exp.account_id ?? undefined,
          cardLast4: exp.account_id ? last4Map.get(exp.account_id) : undefined,
        });
      }

      for (const cr of credits) {
        const settlement = settlementByCreditId.get(cr.id);
        // v15.13.1: SMS refund credits carry refund_of_expense_id pointing at
        // the original expense. Tapping the ledger row deep-links there.
        const isRefundCredit = !!cr.refund_of_expense_id;
        ledger.push({
          id: cr.id,
          type: "credit",
          amount: cr.amount,
          splitPersonName: null,
          description: transactionTitle(cr, creditLook(cr.credit_kind).name, "Credit"),
          merchant: cr.merchant_name,
          creditType: creditLook(cr.credit_kind),
          linkedHisaabPersonId: settlement?.personId,
          linkedHisaabPersonName: settlement?.personName,
          date: cr.date,
          source: cr.source,
          isRefund: isRefundCredit,
          refundOfExpenseId: cr.refund_of_expense_id ?? undefined,
          canDelete: true,
          sourceAccountId: cr.account_id ?? undefined,
          cardLast4: cr.account_id ? last4Map.get(cr.account_id) : undefined,
          updatedAt: cr.updated_at,
        });
      }

      for (const tr of transfers) {
        const isIn = poolIdSet.has(tr.to_account_id);
        const counterId = isIn ? tr.from_account_id : tr.to_account_id;
        // For pool ledgers, attribute the transfer to whichever side belongs
        // to the pool — that's the sibling the money moved in/out of.
        const poolSideId = poolIdSet.has(tr.to_account_id)
          ? tr.to_account_id
          : poolIdSet.has(tr.from_account_id)
            ? tr.from_account_id
            : undefined;
        ledger.push({
          id: tr.id,
          type: isIn ? "transfer_in" : "transfer_out",
          amount: tr.amount,
          splitPersonName: null,
          description: tr.description || "Transfer",
          date: tr.date,
          source: tr.source,
          isRefund: false,
          canDelete: true,
          counterAccountName: getAccountName(counterId),
          sourceAccountId: poolSideId,
          cardLast4: poolSideId ? last4Map.get(poolSideId) : undefined,
          rawSourceText: tr.raw_source_text,
          sourceSmsAddress: tr.source_sms_address,
          linkedExpenseId: tr.linked_expense_id,
        });
      }

      // Where a confirmed balance didn't match Arth: one line per difference, placed after what it included.
      const placeInDay = new Map<string, number>();
      if (bankLike) {
        const gaps = (await getUnexplainedGaps(startDate, endDate, [accountId])).reverse();
        for (const [i, g] of gaps.entries()) {
          ledger.push({
            id: g.checkpointId,
            type: g.gap > 0 ? "credit" : "debit",
            amount: Math.abs(g.gap),
            splitPersonName: null,
            description: g.note || "Unexplained difference",
            date: g.date,
            source: "manual",
            isRefund: false,
            isAdjustment: true,
            gap: { confirmed: g.confirmed },
            canDelete: false,
            sourceAccountId: accountId,
          });
          placeInDay.set(g.checkpointId, 2 * i + 1);
          for (const id of await getIdsAfterCheckpoint(g.checkpointId)) placeInDay.set(id, 2 * i + 2);
        }
      }
      const given = await getCheckpoints(accountId, startDate, endDate);
      if (stale()) return;
      setCheckpoints(given);

      // Sort by date descending
      ledger.sort((a, b) => b.date.slice(0, 10).localeCompare(a.date.slice(0, 10)) || (placeInDay.get(b.id) ?? 0) - (placeInDay.get(a.id) ?? 0));
      setEntries(ledger);
  }, [accountId, month, startDate, endDate]);

  // One failed query mustn't look like a month with no transactions.
  const guarded = useGuardedLoad(loadData);
  useDataRefresh(guarded.load);

  const handleStartEditCredit = useCallback((entry: LedgerEntry) => {
    setEditingCreditId(entry.id);
    setCreditAmount(String(entry.amount));
    setCreditDescription(entry.description);
    setCreditDate(entry.date);
    setShowAddCredit(true);
  }, []);

  const handleCancelCreditForm = useCallback(() => {
    setShowAddCredit(false);
    setEditingCreditId(null);
    setCreditAmount("");
    setCreditDescription("");
    setCreditDate("");
  }, []);

  const handleSaveCreditForm = useCallback(async () => {
    if (!accountId) return;
    const amount = parseFloat(creditAmount);
    if (isNaN(amount) || amount <= 0) {
      alert("Invalid amount", "Please enter a valid positive amount.");
      return;
    }
    const date = creditDate.trim() || todayIso();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      alert("Invalid date", "Please pick a valid date.");
      return;
    }

    if (editingCreditId) {
      await updateCredit(editingCreditId, {
        amount,
        description: creditDescription.trim() || "Credit",
        date,
      });
    } else {
      await addCredit({
        accountId,
        userId: DEFAULT_USER_ID,
        amount,
        description: creditDescription.trim() || "Manual credit",
        date,
        source: "manual",
      });
    }

    handleCancelCreditForm();
  }, [accountId, creditAmount, creditDescription, creditDate, editingCreditId, handleCancelCreditForm]);

  const handleDeleteCredit = useCallback(
    (id: string, description: string) => {
      alert("Delete credit", `Delete "${description}"?`, [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete",
          style: "destructive",
          onPress: async () => {
            await deleteCredit(id);
          },
        },
      ]);
    },
    [],
  );

  const handleDeleteTransfer = useCallback(
    (id: string, description: string) => {
      alert("Delete transfer", `Delete "${description}"?`, [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete",
          style: "destructive",
          onPress: async () => {
            // Surface errors — without this, a thrown exception in the
            // demat reverse chain silently aborts the Promise and the row
            // stays visible, making it look like "delete doesn't work".
            try {
              await deleteTransfer(id);
            } catch (e) {
              alert("Delete failed", e instanceof Error ? e.message : String(e));
            }
          },
        },
      ]);
    },
    [],
  );

  const handleConvertCreditToTransfer = useCallback(
    (creditId: string, updatedAt: string, amount: number, date: string) => {
      setConvertingCreditId(creditId);
      setConvertingCreditUpdatedAt(updatedAt);
      setConvertingCreditAmount(amount);
      setConvertingCreditDate(date);
      setShowConvertPicker(true);
    },
    [],
  );

  const handleConvertConfirm = useCallback(
    async (fromAccountId: string) => {
      if (!convertingCreditId) return;
      setShowConvertPicker(false);
      try {
        const transferId = await reclassifyCreditAsTransfer(convertingCreditId, fromAccountId, convertingCreditUpdatedAt ?? undefined);
        // If the source account is demat (fund redemption → savings), subtract from fund snapshot automatically.
        const fromAccount = allAccountsState.find((a) => a.id === fromAccountId);
        if (fromAccount && convertingCreditAmount != null && convertingCreditDate && (await isDematLikeAccountById(fromAccount))) {
          try {
            await handleDematWithdrawalSideEffects(transferId, fromAccount.id, convertingCreditAmount, convertingCreditDate);
          } catch (e) {
            alert("Warning", `Transfer saved but fund snapshot could not be updated: ${e instanceof Error ? e.message : String(e)}`);
          }
        }
      } catch (e) {
        logger.error("reclassifyCreditAsTransfer failed", e);
        alert(
          "Error",
          `Could not convert credit to transfer.${e instanceof Error ? `\n${e.message}` : ""}`,
        );
      }
      setConvertingCreditId(null);
      setConvertingCreditUpdatedAt(null);
      setConvertingCreditAmount(null);
      setConvertingCreditDate(null);
    },
    [convertingCreditId, convertingCreditUpdatedAt, convertingCreditAmount, convertingCreditDate, allAccountsState, alert],
  );

  const handleSaveAdjustment = useCallback(async () => {
    if (!accountId) return;
    const actual = parseFloat(adjustActual.replace(/,/g, ""));
    if (isNaN(actual)) {
      alert("Invalid amount", isCreditCard ? (adjustAs === "used" ? "Enter what the card shows as used." : "Enter what the card shows as available.") : "Enter the balance the bank shows.");
      return;
    }
    const trimmed = adjustDescription.trim();
    // The service takes what's left to spend; on a card, used = limit − available.
    const cardLimit = allAccountsState.find((a) => a.id === accountId)?.credit_limit ?? 0;
    const actualAvailable = isCreditCard && adjustAs === "used" ? cardLimit - actual : actual;
    const delta = await adjustAccountAvailable({
      accountId,
      userId: DEFAULT_USER_ID,
      actualAvailable,
      // Empty string means "no reason" — formatAdjustmentDescription renders
      // these as just "Adjustment" at display time.
      description: trimmed || undefined,
    });
    setShowAdjust(false);
    setAdjustActual("");
    setAdjustDescription("");
    if (delta === 0) {
      alert(
        bankLedger ? "Balance confirmed" : "No change",
        !bankLedger ? (isCreditCard ? "Arth already has this card at that figure." : "Arth already has this balance.") : `Arth counts on from ${formatExactAmount(actual)}. Older transactions added later won't change it.`,
      );
    }
  }, [accountId, adjustActual, adjustDescription, alert, isCreditCard, bankLedger, adjustAs, allAccountsState]);

  const handleRemoveCheckpoint = useCallback(
    (id: string, confirmed: number) => {
      alert("Remove this balance?", `Arth forgets that the balance was ${formatExactAmount(confirmed)} and goes back to counting from the one before it. No transaction changes.`, [
        { text: "Cancel", style: "cancel" },
        { text: "Remove", style: "destructive", onPress: () => removeCheckpoint(id) },
      ]);
    },
    [alert],
  );

  const handleClearLedger = useCallback(() => {
    if (!accountId) return;
    alert(
      "Clear all ledger data",
      "This will delete every balance you gave and all manual credits for this account. Expenses are not affected. Continue?",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Clear all",
          style: "destructive",
          onPress: async () => {
            await clearAccountLedger(accountId);
          },
        },
      ],
    );
  }, [accountId]);

  const formatEntryDate = (dateStr: string) => {
    const d = new Date(dateStr + "T00:00:00");
    return d.toLocaleDateString("en-IN", { day: "numeric", month: "short" });
  };

  const thisAccount = allAccountsState.find((a) => a.id === accountId);
  const accountName = thisAccount ? thisAccount.account_label || `${thisAccount.bank_name} ··${thisAccount.account_identifier}` : "Account ledger";
  const openAccountSettings = () => router.push({ pathname: "/settings/account-detail", params: { accountId } });

  return (
    <ScreenContainer padTop={false}>
      <Stack.Screen
        options={{
          // Just the name: account settings sit behind the gear (owner, Nov 2026).
          title: accountName,
          headerRight: () => (
            <Pressable onPress={openAccountSettings} hitSlop={8} className="p-2" accessibilityRole="button" accessibilityLabel="Account settings">
              <Ionicons name="settings-outline" size={20} color={theme.foreground} />
            </Pressable>
          ),
        }}
      />
      {/* Month navigator */}
      <PeriodNavigator mode="month" value={month} onChange={setMonth} minMonth={minMonth} maxMonth={maxMonth} />

      <KeyboardAvoidingView
        className="flex-1"
        behavior="padding"
        keyboardVerticalOffset={100}
      >
        {entries.length > 0 && <ListToolbar {...tools.toolbar} />}
        <ScrollView
          ref={scrollRef}
          showsVerticalScrollIndicator={false}
          contentContainerStyle={{ paddingBottom: 100 }}
          keyboardShouldPersistTaps="handled"
          refreshControl={
            <RefreshControl refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await loadData(); setRefreshing(false); }} />
          }
        >
          {/* Balance summary card */}
          <Card className="mx-4 mt-3 mb-2">
            {basis !== "given" ? (
              <OpeningBalanceBanner accountId={accountId} message={balanceBasisNote(basis, thisAccount?.last_balance_date)} />
            ) : (
              !seeded && <OpeningBalanceBanner accountId={accountId} message="No opening balance set - computed from ₹0" />
            )}

            {/* The closing balance leads; under it, the month as a statement that adds up:
                opening + in − out − transfers (± adjustments) = closing. Arithmetic unchanged. */}
            <View className="mb-2">
              <Text className="text-meta text-muted-foreground">{isCreditCard ? "Utilized" : "Closing balance"}</Text>
              {basis === "none" ? (
                <Text className="text-title font-bold text-foreground mt-0.5">Balance not set</Text>
              ) : (
                <Money
                  exact
                  value={closing}
                  className="text-hero font-bold mt-0.5"
                  style={{ color: closing < 0 && !isCreditCard ? theme.danger : theme.foreground }}
                />
              )}
            </View>
            {(() => {
              const sign = isCreditCard ? 1 : -1;
              // What the listed rows add up to; anything left is the month's balance adjustments.
              const listed = isCreditCard
                ? opening + totalExpenses - totalCredits
                : opening - totalExpenses + totalCredits - totalTransfersOut + totalTransfersIn;
              const adj = Math.round((closing - listed) * 100) / 100;
              // Each line says how many rows it adds up, and the ends say which day (board "Account ledger").
              const n = (pred: (e: LedgerEntry) => boolean) => entries.filter(pred).length;
              const nCredits = n((e) => e.type === "credit" && !e.isAdjustment);
              const nExpenses = n((e) => e.type === "debit" && !e.isAdjustment);
              const nOut = n((e) => e.type === "transfer_out");
              const nIn = n((e) => e.type === "transfer_in");
              const plural = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;
              const isThisMonth = month === getCurrentMonth();
              const endLabel = isThisMonth ? "today" : dayLabel(endDate);
              const lines: { label: string; amount: string; sign?: "+" | "−" | "" }[] = [
                { label: `${isCreditCard ? "Started the cycle at" : "Opening balance"} · ${dayLabel(startDate)}`, amount: formatExactAmount(opening) },
              ];
              // Savings and wallets: everything in, everything out, transfers on the side they went.
              if (bankLedger) {
                const ins = entries.filter((e) => ledgerAmount(e) > 0);
                const outs = entries.filter((e) => ledgerAmount(e) < 0);
                let inflow = Math.round(ins.reduce((s, e) => s + e.amount, 0) * 100) / 100;
                let outflow = Math.round(outs.reduce((s, e) => s + e.amount, 0) * 100) / 100;
                // Opening + inflow − outflow is always the closing (owner, Nov 2026): corrections are
                // rows already; anything the rows don't explain joins the side it moved.
                if (basis === "none") {
                  return (
                    <Statement
                      lines={[{ label: `Inflow · ${ins.length}`, sign: "+", amount: formatExactAmount(inflow) }]}
                      total={{ label: `Outflow · ${outs.length}`, amount: formatExactAmount(outflow) }}
                    />
                  );
                }
                const rest = Math.round((closing - (opening + inflow - outflow)) * 100) / 100;
                if (rest > 0) inflow = Math.round((inflow + rest) * 100) / 100;
                else if (rest < 0) outflow = Math.round((outflow - rest) * 100) / 100;
                lines.push({ label: `Inflow · ${ins.length}`, sign: "+", amount: formatExactAmount(inflow) });
                lines.push({ label: `Outflow · ${outs.length}`, sign: "−", amount: formatExactAmount(outflow) });
                return <Statement lines={lines} total={{ label: `Closing balance · ${endLabel}`, amount: formatExactAmount(closing) }} />;
              }
              if (totalCredits > 0)
                lines.push({ label: `${isCreditCard ? "Paid back" : "Money in"}${nCredits ? ` · ${plural(nCredits, "credit", "credits")}` : ""}`, sign: isCreditCard ? "−" : "+", amount: formatExactAmount(totalCredits) });
              if (totalExpenses > 0)
                lines.push({ label: `${isCreditCard ? "Spent this cycle" : "Money out"}${nExpenses ? ` · ${plural(nExpenses, "expense", "expenses")}` : ""}`, sign: sign < 0 ? "−" : "+", amount: formatExactAmount(totalExpenses) });
              if (!isCreditCard && totalTransfersOut > 0) lines.push({ label: `Transfers out${nOut ? ` · ${nOut}` : ""}`, sign: "−", amount: formatExactAmount(totalTransfersOut) });
              if (!isCreditCard && totalTransfersIn > 0) lines.push({ label: `Transfers in${nIn ? ` · ${nIn}` : ""}`, sign: "+", amount: formatExactAmount(totalTransfersIn) });
              if (Math.abs(adj) >= 0.01) lines.push({ label: "Balance adjustments", sign: adj >= 0 ? "+" : "−", amount: formatExactAmount(Math.abs(adj)) });
              return <Statement lines={lines} total={{ label: `${isCreditCard ? "Utilized" : "Closing balance"} · ${endLabel}`, amount: formatExactAmount(closing) }} />;
            })()}

            {/* Reconcile status + action, and the Vault shortcut. One row: the status says where this
                period stands (never truncated), the pill says what a tap does, and Credentials is an
                icon so the two halves no longer fight for width. */}
            {(() => {
              const st = reconState;
              const color = st.kind === "open" ? theme.primary : st.kind === "done" ? theme.success : theme.mutedForeground;
              const icon = st.kind === "open" ? "time-outline" : st.kind === "done" ? "checkmark-circle-outline" : st.kind === "partly" ? "checkmark-done-outline" : "ellipse-outline";
              const status = st.kind === "open"
                ? (st.session.left > 0 ? `Reconciling · ${st.session.left} left` : "Reconciling")
                : st.kind === "done"
                  ? `Reconciled · ${formatStmtRange(st.session.stmt_start_date, st.session.stmt_end_date)}`
                  : st.kind === "partly"
                    ? `Reconciled to ${formatStmtDay(st.to)}`
                    : "Not reconciled";
              const action = st.kind === "open" ? "Continue" : st.kind === "done" ? "View" : "Reconcile";
              const openRecon = () => (st.kind === "open" || st.kind === "done")
                ? router.push(`/settings/reconciliation/${st.session.id}`)
                : router.push({ pathname: "/settings/reconciliation/new", params: { prefill_account_id: accountId } });
              return (
                <View className="flex-row items-center mt-3 pt-3 border-t border-border">
                  <Ionicons name={icon} size={14} color={color} />
                  <Text className="flex-1 text-label font-semibold ml-1.5" style={{ color }} numberOfLines={1}>
                    {status}
                  </Text>
                  <Pressable
                    onPress={openRecon}
                    hitSlop={8}
                    className="ml-2 px-3 py-1.5 rounded-pill"
                    style={{ backgroundColor: tint(theme.primary, 0.1) }}
                    accessibilityRole="button"
                    accessibilityLabel={`${action}. ${status}`}
                  >
                    <Text className="text-label font-semibold" style={{ color: theme.primary }} numberOfLines={1}>
                      {action}
                    </Text>
                  </Pressable>
                  {isPartOn("vault") && (
                    <Pressable
                      onPress={async () => {
                        try {
                          const entries = await getVaultEntriesForAccount(accountId);
                          if (entries.length > 0) {
                            router.push(`/vault/${entries[0].id}`);
                          } else {
                            const acct = allAccountsState.find((a) => a.id === accountId);
                            const prefillTitle = encodeURIComponent(acct?.account_label || acct?.bank_name || "");
                            const prefillCat = acct?.account_type === "credit_card" ? "card" : "banking";
                            router.push(`/vault/add?linked_account_id=${accountId}&prefill_category=${prefillCat}&prefill_title=${prefillTitle}`);
                          }
                        } catch {
                          router.push("/vault");
                        }
                      }}
                      className="ml-1 w-11 h-11 -my-2 -mr-2 items-center justify-center"
                      accessibilityRole="button"
                      accessibilityLabel="Credentials"
                    >
                      <Ionicons name="lock-closed-outline" size={18} color={theme.mutedForeground} />
                    </Pressable>
                  )}
                </View>
              );
            })()}
          </Card>

          {/* Inline forms render above the transactions list so edit/add
              actions are visible without scrolling past the full ledger. */}

          {/* Credit form (add or edit), in a sheet so it never pushes the ledger down */}
          <Sheet visible={showAddCredit} onClose={handleCancelCreditForm} page>
            <View className="px-5 pb-4">
              <SectionTitle
                icon="arrow-down-outline"
                title={editingCreditId ? "Edit credit" : "Add a credit"}
                hint="Money into this account"
                className="mb-4"
              />
              <Input
                label="Amount"
                placeholder="0"
                formula
                value={creditAmount}
                onChangeText={setCreditAmount}
                containerClassName="mb-3"
              />
              <Input
                label="Note"
                placeholder="e.g. Salary, UPI received"
                maxLength={200}
                value={creditDescription}
                onChangeText={setCreditDescription}
                containerClassName="mb-3"
              />
              <DateInput
                label="Date"
                value={creditDate || todayIso()}
                onChange={setCreditDate}
                containerClassName="mb-4"
              />
              <View className="flex-row" style={{ gap: 10 }}>
                <Button title="Cancel" variant="outline" onPress={handleCancelCreditForm} />
                <Button title={editingCreditId ? "Save" : "Add credit"} onPress={handleSaveCreditForm} className="flex-1" />
              </View>
            </View>
          </Sheet>

          {/* Adjust balance, in a sheet */}
          <Sheet visible={showAdjust} onClose={() => { setShowAdjust(false); setAdjustActual(""); }} page>
            <View className="px-5 pb-4">
              {(() => {
                const cardLimit = thisAccount?.credit_limit ?? 0;
                const isThisMonth = month === getCurrentMonth();
                const typed = parseFloat(adjustActual.replace(/,/g, ""));
                // What Arth will hold after: on a card, what's used; elsewhere, the balance.
                const target = isNaN(typed) ? null : isCreditCard ? (adjustAs === "used" ? typed : cardLimit - typed) : typed;
                const diff = target == null ? 0 : Math.round((target - closing) * 100) / 100;
                // More used on a card is a debit, less a credit; a bank or wallet the other way round.
                const isDebit = isCreditCard ? diff > 0 : diff < 0;
                return (
                  <>
                    <SectionTitle
                      icon="swap-vertical-outline"
                      title={isCreditCard ? "Correct what's used" : "Correct the balance"}
                      hint={
                        isCreditCard
                          ? `Arth has ${formatExactAmount(closing)} used${cardLimit > 0 ? ` of ${formatExactAmount(cardLimit)}, ${formatExactAmount(cardLimit - closing)} available` : ""}. The difference goes in today: a debit if more is used, a credit if less.`
                          : bankLedger
                            ? `${basis === "none" ? "" : `Arth has ${formatExactAmount(closing)}. `}Enter what the bank shows right now. Arth takes it as true and counts on from it.`
                            : `Arth has ${formatExactAmount(closing)}. The difference goes in today: a credit if there's more, a debit if less.`
                      }
                      className="mb-4"
                    />
                    {isCreditCard && cardLimit > 0 && (
                      <Segmented<"used" | "available">
                        options={[
                          { value: "used", label: "Used" },
                          { value: "available", label: "Available" },
                        ]}
                        value={adjustAs}
                        onChange={setAdjustAs}
                        className="mb-3"
                      />
                    )}
                    <Input
                      label={isCreditCard ? (adjustAs === "used" ? "Used, as the card shows it" : "Available, as the card shows it") : "Balance, as the bank shows it"}
                      value={adjustActual}
                      onChangeText={setAdjustActual}
                      placeholder="e.g. 1,55,000"
                      formula
                      containerClassName="mb-3"
                    />
                    {target != null && isThisMonth && basis !== "none" && (
                      <Text className="text-meta mb-3" style={{ color: Math.abs(diff) < 0.01 ? theme.mutedForeground : isDebit ? theme.danger : theme.success }}>
                        {Math.abs(diff) < 0.01 ? (bankLedger ? "Matches Arth: saved as confirmed." : "Already matches: nothing to add.") : bankLedger ? `${formatExactAmount(Math.abs(diff))} ${isDebit ? "less" : "more"} than Arth has, shown as an unexplained difference.` : `Adds a ${isDebit ? "debit" : "credit"} of ${formatExactAmount(Math.abs(diff))}.`}
                      </Text>
                    )}
                  </>
                );
              })()}
              <Input
                label="Reason (optional)"
                value={adjustDescription}
                onChangeText={setAdjustDescription}
                placeholder="e.g. Prepayment, untracked spend"
                containerClassName="mb-4"
              />
              <View className="flex-row" style={{ gap: 10 }}>
                <Button title="Cancel" variant="outline" onPress={() => { setShowAdjust(false); setAdjustActual(""); }} />
                <Button title="Save" onPress={handleSaveAdjustment} className="flex-1" />
              </View>
            </View>
          </Sheet>

          {/* Filter banner — shown when opened with filterMode=transfers */}
          {filterMode === "transfers" && (
            <View className="mx-4 mt-3 mb-1 flex-row items-center px-3 py-2 rounded-control" style={{ backgroundColor: tint(TRANSFER_COLOR, 0.09) }}>
              <Ionicons name="swap-horizontal-outline" size={14} color={TRANSFER_COLOR} />
              <Text className="ml-2 text-label font-medium" style={{ color: TRANSFER_COLOR }}>
                Showing transfers only
              </Text>
            </View>
          )}

          {guarded.failed && <LoadFailedBanner onRetry={guarded.load} />}

          {/* Transactions header */}
          <View className="flex-row items-center justify-between mx-4 mt-3 mb-2">
            <Text className="text-label font-semibold text-muted-foreground uppercase tracking-wider">
              Transactions ({filteredEntries.length}{filteredEntries.length !== entries.length ? ` of ${entries.length}` : ""})
            </Text>
          </View>

          {tools.filterSheet}

          {/* Transaction list */}
          {ledgerRows.map((row) => {
            if (row.type === "heading") {
              return <GroupHeading key={`group-${row.key}`} label={row.label} count={row.count} total={row.total} open={row.open} onToggle={row.onToggle} noun={row.noun} flat inflow={row.inflow} outflow={row.outflow} />;
            }
            const entry = row.item;
            const isTransfer = entry.type === "transfer_in" || entry.type === "transfer_out";
            const isDebitSide = entry.type === "debit" || entry.type === "transfer_out";
            const isReclassified = entry.reclassifiedAsTransfer === true;
            // Drawn as on Transactions: the category's tile, red out, green in, purple transfers.
            const rowIcon = (isTransfer
              ? "swap-horizontal"
              : entry.isAdjustment
                ? "swap-vertical-outline"
                : entry.creditType
                  ? entry.creditType.icon
                  : entry.isRefund
                    ? "return-down-back"
                    : entry.category
                      ? entry.category.icon
                      : isDebitSide
                        ? "receipt-outline"
                        : "arrow-down-outline") as keyof typeof Ionicons.glyphMap;
            const rowColor = isTransfer
              ? TRANSFER_COLOR
              : entry.isAdjustment
                ? (isDebitSide ? theme.danger : theme.success)
                : (entry.creditType?.color ?? entry.category?.color ?? (isDebitSide ? theme.mutedForeground : theme.success));
            const rowChip = isTransfer || entry.isAdjustment || entry.isRefund
              ? null
              : entry.type === "credit"
                ? (entry.linkedHisaabPersonName ? null : { label: entry.creditType?.name ?? "Credit", color: entry.creditType?.color ?? theme.success })
                : entry.category
                  ? { label: entry.category.name, color: entry.category.color }
                  : null;
            const rowMeta: string[] = [];
            if (isTransfer && entry.counterAccountName) rowMeta.push(`${entry.type === "transfer_in" ? "From" : "To"} ${entry.counterAccountName}`);
            if (poolSiblings.length > 1 && entry.cardLast4) rowMeta.push(`••${entry.cardLast4}`);
            if (entry.source === "email_auto") rowMeta.push("Email");
            else if (entry.source === "sms_auto" || (isTransfer && !!entry.rawSourceText)) rowMeta.push("SMS");
            // One status, by priority, as on Transactions.
            const rowStatus: TransactionRowStatus | null =
              entry.type === "credit" && entry.linkedHisaabPersonName
                ? { label: `Hisaab · ${entry.linkedHisaabPersonName}`, tone: "primary" }
                : entry.isRefund
                  ? { label: "Refund", tone: "success" }
                  : entry.gap
                    ? { label: "Unexplained", tone: "neutral" }
                  : entry.isAdjustment
                    ? { label: isDebitSide ? "Correction · debit" : "Correction · credit", tone: "neutral" }
                    : isTransfer && entry.linkedExpenseId
                      ? { label: "Reclassified", tone: "warning" }
                      : isTransfer || isReclassified
                        ? { label: "Transfer", tone: "transfer" }
                        : null;
            // Delete and convert sit behind a long-press, as rows elsewhere keep their actions.
            const rowActions: { text: string; style?: "destructive"; onPress: () => void }[] = [];
            const gap = entry.gap;
            if (gap) rowActions.push({ text: "Remove this balance", style: "destructive", onPress: () => handleRemoveCheckpoint(entry.id, gap.confirmed) });
            if (entry.type === "credit" && entry.canDelete && !entry.isAdjustment) {
              rowActions.push({ text: "Edit", onPress: () => handleStartEditCredit(entry) });
              rowActions.push({ text: "Convert to transfer", onPress: () => handleConvertCreditToTransfer(entry.id, entry.updatedAt || "", entry.amount, entry.date) });
            }
            if (entry.canDelete && !isTransfer) rowActions.push({ text: "Delete", style: "destructive", onPress: () => handleDeleteCredit(entry.id, entry.description) });
            if (isTransfer) rowActions.push({ text: "Delete transfer", style: "destructive", onPress: () => handleDeleteTransfer(entry.id, entry.description) });
            // When the ledger is opened via a cross-link (e.g. "From transfer"
            // on an investment contribution), soft-highlight the matching
            // transfer row so the user's eye lands on it.
            const isFocused = !!focusTransferId && entry.id === focusTransferId && isTransfer;

            const onRowPress =
                  // A balance correction opens like any transaction, where its reason can be changed.
                  // Every credit opens its own details (owner, Nov 2026): a refund, a Hisaab
                  // settlement or a hand-added credit used to open the expense it refunds, the
                  // person's Hisaab or the edit form instead. Those links live on the details
                  // screen; Edit stays behind a long-press.
                  gap
                    ? () => handleRemoveCheckpoint(entry.id, gap.confirmed)
                    : entry.isAdjustment || entry.type === "credit" || (entry.type === "debit" && !entry.isRefund)
                    ? () => router.push(`/expense/${entry.id}`)
                    : // v15.13.1: a refund on the debit side deep-links to the originating expense
                      // when the link is known.
                      entry.isRefund && entry.refundOfExpenseId
                      ? () => router.push(`/expense/${entry.refundOfExpenseId}`)
                      : entry.isRefund
                        ? () => router.push(`/expense/${entry.id}`)
                        : // Transfer rows with linked expense: navigate to expense details
                        isTransfer && entry.linkedExpenseId
                        ? () => router.push(`/expense/${entry.linkedExpenseId}`)
                            : isTransfer && entry.rawSourceText
                              ? () =>
                                  setSourceSmsModal({
                                    body: entry.rawSourceText!,
                                    address: entry.sourceSmsAddress ?? null,
                                    description: entry.description,
                                  })
                              : undefined;

            // Rows slide to close the gap when one is deleted or converted.
            return (
              <DrawerCell key={entry.id} row={row} flat>
              <Animated.View layout={listLayout()}>
              <TransactionRow
                exact
                highlighted={isFocused}
                onLayout={isFocused ? (e) => {
                  if (didScrollToFocus.current) return;
                  focusedRowY.current = e.nativeEvent.layout.y;
                  // Small delay so the ScrollView has settled its own layout
                  setTimeout(() => {
                    if (focusedRowY.current !== null) {
                      scrollRef.current?.scrollTo({ y: Math.max(0, focusedRowY.current - 80), animated: true });
                      didScrollToFocus.current = true;
                    }
                  }, 150);
                } : undefined}
                onPress={onRowPress}
                onLongPress={rowActions.length > 0 ? () => alert(entry.description, undefined, [...rowActions, { text: "Cancel", style: "cancel" }]) : undefined}
                accessibilityHint={rowActions.length > 0 ? "Long-press for more" : undefined}
                icon={rowIcon}
                color={rowColor}
                title={entry.description}
                amount={entry.amount}
                flow={isTransfer ? "moved" : isDebitSide ? "out" : "in"}
                plus={entry.type === "transfer_in"}
                chip={rowChip}
                meta={rowMeta.join(" · ") || null}
                status={rowStatus}
                date={formatEntryDate(entry.date)}
                note={gap ? `You confirmed ${formatExactAmount(gap.confirmed)}` : entry.splitPersonName ? `Split with ${entry.splitPersonName}` : null}
                after={balanceAfter.has(entry.id) ? `${isCreditCard ? "Owed" : "Balance"} ${formatExactAmount(balanceAfter.get(entry.id)!)}` : null}
              />
              </Animated.View>
            </DrawerCell>
);
          })}

          {/* Empty state */}
          {!guarded.failed && filteredEntries.length === 0 && (
            <View className="items-center py-12">
              <Ionicons name="receipt-outline" size={40} color={theme.mutedForeground} />
              <Text className="text-meta text-muted-foreground mt-3">
                {tools.narrowed ? "Nothing matches" : "No transactions this month"}
              </Text>
            </View>
          )}

          {/* Cleanup actions — Adjust lives in FAB menu; only Clear remains here. */}
          <View className="mx-4 mt-6 mb-2">
            <Text className="text-label font-semibold text-muted-foreground uppercase tracking-wider mb-2">
              Manage
            </Text>
            {checkpoints.map((c) => (
              <Pressable key={c.id} onPress={() => handleRemoveCheckpoint(c.id, c.balance)} className="flex-row items-center py-3" accessibilityRole="button">
                <Ionicons name="scale-outline" size={16} color={theme.mutedForeground} />
                <Text className="text-meta ml-3 flex-1 text-foreground">
                  {formatExactAmount(c.balance)} {c.source === "confirmed" ? "confirmed" : "set"} on {dayLabel(c.date)}
                </Text>
                <Ionicons name="close" size={14} color={theme.mutedForeground} />
              </Pressable>
            ))}
            <Pressable
              onPress={handleClearLedger}
              className="flex-row items-center py-3"
            >
              <Ionicons name="trash-outline" size={16} color={theme.danger} />
              <Text className="text-meta ml-3 flex-1" style={{ color: theme.danger }}>
                Clear all ledger data
              </Text>
              <Ionicons name="chevron-forward" size={14} color={theme.mutedForeground} />
            </Pressable>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>

      {/* Animated FAB menu — hidden while any inline form is open so it doesn't overlap */}
      <FABMenu
        hidden={showAddCredit || showAdjust}
        accessibilityLabel="Add transaction"
        items={[
          {
            icon: "arrow-down-outline",
            label: "Add credit",
            color: theme.success,
            onPress: () => {
              // Same form as everywhere else, already on Received and this account. Date: today if
              // today is in the viewed month, otherwise the month's first day (else the credit lands
              // in another month and never shows up here).
              const today = formatLocalDate(new Date());
              router.push({
                pathname: "/expense/add",
                params: {
                  type: "credit",
                  prefillAccountId: accountId,
                  prefillDate: defaultEntryDate(today, startDate, endDate),
                },
              });
            },
          },
          {
            icon: "swap-horizontal",
            label: "Add transfer",
            color: TRANSFER_COLOR,
            onPress: () => {
              // The same form as Add credit, on Transfer and out of this account; date as for credits.
              const today = formatLocalDate(new Date());
              router.push({
                pathname: "/expense/add",
                params: {
                  type: "transfer",
                  prefillAccountId: accountId,
                  prefillDate: defaultEntryDate(today, startDate, endDate),
                },
              });
            },
          },
          {
            icon: "swap-vertical-outline",
            label: "Correct balance",
            color: theme.warning,
            onPress: () => {
              setShowAdjust(true);
            },
          },
        ] satisfies FABMenuItem[]}
      />

      {/* Account picker for convert-credit-to-transfer */}
      <AccountPickerSheet
        visible={showConvertPicker}
        onSelect={handleConvertConfirm}
        onClose={() => { setShowConvertPicker(false); setConvertingCreditId(null); }}
        title="Money came from..."
        filterTypes={["savings", "wallet", "demat"]}
        excludeAccountId={accountId}
      />

      {/* v15.12.1: Source SMS viewer — shown when the user taps a transfer
          that was reclassified from an SMS credit/debit. The raw body + DLT
          sender ID preserve the audit trail even after the source expense
          row was soft-deleted by reclassify. */}
      {sourceSmsModal && (
        <Modal
          transparent
          visible
          animationType="fade"
          onRequestClose={() => setSourceSmsModal(null)}
        >
          <Pressable
            className="flex-1 bg-black/50 items-center justify-center px-6"
            onPress={() => setSourceSmsModal(null)}
            accessibilityLabel="Close source SMS"
          >
            <Pressable
              onPress={(e) => e.stopPropagation()}
              style={{
                backgroundColor: theme.card,
                borderRadius: 16,
                padding: 20,
                maxWidth: 480,
                width: "100%",
              }}
            >
              <View className="flex-row items-start justify-between mb-3">
                <View className="flex-1 mr-3">
                  <Text className="text-body font-bold" style={{ color: theme.foreground }}>
                    Source SMS
                  </Text>
                  <Text className="text-label mt-0.5" style={{ color: theme.mutedForeground }} numberOfLines={2}>
                    {sourceSmsModal.description}
                  </Text>
                </View>
                <Pressable
                  onPress={() => setSourceSmsModal(null)}
                  hitSlop={12}
                  accessibilityLabel="Close"
                >
                  <Ionicons name="close" size={22} color={theme.mutedForeground} />
                </Pressable>
              </View>

              {sourceSmsModal.address && (
                <View className="mb-3">
                  <Text className="text-label font-semibold uppercase tracking-wider mb-1" style={{ color: theme.mutedForeground }}>
                    Sender
                  </Text>
                  <Text className="text-label" style={{ color: theme.foreground }}>
                    {sourceSmsModal.address}
                  </Text>
                </View>
              )}

              <Text className="text-label font-semibold uppercase tracking-wider mb-1" style={{ color: theme.mutedForeground }}>
                Body
              </Text>
              <ScrollView
                style={{
                  maxHeight: 280,
                  backgroundColor: theme.background,
                  borderRadius: 8,
                  padding: 10,
                }}
              >
                <Text
                  className="text-label"
                  style={{ color: theme.foreground, fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace" }}
                  selectable
                >
                  {sourceSmsModal.body}
                </Text>
              </ScrollView>

              <Text className="text-label mt-3" style={{ color: theme.mutedForeground }}>
                This SMS originally came in as a credit or expense and was reclassified as a transfer.
              </Text>
            </Pressable>
          </Pressable>
        </Modal>
      )}

    </ScreenContainer>
  );
}
