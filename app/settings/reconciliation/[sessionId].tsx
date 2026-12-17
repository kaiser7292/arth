import Ionicons from "@expo/vector-icons/Ionicons";
import { TRANSFER_COLOR } from "@/constants/semantic-colors";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Modal, Pressable, View, ScrollView } from "react-native";
import * as Sharing from "expo-sharing";
import { Card, DateInput, ScreenContainer, Text } from "@/components/ui";
import { useAlert, type AlertButton } from "@/hooks/use-alert";
import { useColorScheme } from "@/hooks/use-color-scheme";
import { getActiveAccounts, type FinancialAccount } from "@/services/financial-account";
import { getDatabase } from "@/database";
import {
  getOrCreateMonthBalance,
  computeUnseededBalance,
  isAccountSeeded,
  getAccountExpensesTotal,
  getAccountCreditsTotal,
  getAccountAdjustmentNet,
  computeClosing,
} from "@/services/account-balance";
import { getTransfersOutTotal, getTransfersInTotal } from "@/services/account-transfer";
import { balanceAtCutoff, getBalanceBook } from "@/services/balance-book";
import { DEFAULT_USER_ID } from "@/constants/app";
import {
  getSession,
  getItemsEnriched,
  bulkMarkPreArth,
  undoPreArthItems,
  updateItem,
  updateSession,
  deleteSession,
  reopenSession,
  formatStmtRange,
  type ReconciliationSession,
  type ReconciliationItem,
  type ReconciliationItemEnriched,
  type ExcludeReason,
} from "@/services/reconciliation/reconciliation-crud";
import { matchAgain } from "@/services/reconciliation/auto-reconcile";
import { generateReconciliationPdf } from "@/services/reconciliation/reconciliation-export-pdf";
import { getGroupEntries, signedLine, unlinkGroup, type GroupEntry } from "@/services/reconciliation/match-groups";
import { acceptCombo, dismissCombo, sessionCombos } from "@/services/reconciliation/combo-suggestions";
import type { ComboSuggestion } from "@/services/reconciliation/statement-matcher";
import { confirmStatementBalance, getStatementBalanceOffer, type StatementBalanceOffer } from "@/services/reconciliation/statement-balance";
import { queueStatementRowHints, statementRowHints, STMT_ROW_KIND_LABELS, type StmtRowHint } from "@/services/ai/tasks/statement-rows";
import { useTheme } from "@/hooks/use-theme";
import { shareFile } from "@/services/share-file";
import { LoadingState } from "@/components/ui";
import { tint } from "@/constants/brand";

type Tab = "matched" | "missing" | "extra" | "excluded";

const EXCLUDE_REASONS: { value: ExcludeReason; label: string }[] = [
  { value: "cashback", label: "Cashback" },
  { value: "bank_charge", label: "Bank charge" },
  { value: "reward_fee", label: "Reward / fee" },
  { value: "refund", label: "Refund" },
  { value: "interest", label: "Interest" },
  { value: "other", label: "Other" },
];

function amountStr(n: number): string {
  return "₹" + n.toLocaleString("en-IN", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short" });
}

/** "Looks like: Bank charge · Sharma Stores", with an AI mark when the model read it. */
function RowHint({ hint, color }: { hint: StmtRowHint; color: string }) {
  const parts = [hint.kind ? STMT_ROW_KIND_LABELS[hint.kind] : null, hint.payee, hint.kind ? null : hint.method].filter(Boolean);
  if (parts.length === 0) return null;
  return (
    <View className="flex-row items-center mt-1">
      <Ionicons name={hint.by === "ai" ? "sparkles-outline" : "information-circle-outline"} size={12} color={color} />
      <Text className="text-label text-muted-foreground ml-1 flex-1" numberOfLines={1}>
        Looks like: {parts.join(" · ")}{hint.by === "ai" ? " (AI)" : ""}
      </Text>
    </View>
  );
}

export default function ReconciliationSessionScreen() {
  const { sessionId } = useLocalSearchParams<{ sessionId: string }>();
  const router = useRouter();
  const alert = useAlert();
  const { colors } = useColorScheme();
  const theme = useTheme();

  const [session, setSession] = useState<ReconciliationSession | null>(null);
  const [items, setItems] = useState<ReconciliationItemEnriched[]>([]);
  const [accounts, setAccounts] = useState<Record<string, FinancialAccount>>({});
  const [arthBalance, setArthBalance] = useState<number | null>(null);
  const [balanceOffer, setBalanceOffer] = useState<StatementBalanceOffer>(null);
  const [savingBalance, setSavingBalance] = useState(false);
  /** What each row Arth couldn't match looks like: read by code, or by on-device AI. */
  const [rowHints, setRowHints] = useState<Map<string, StmtRowHint>>(new Map());
  /** Which load is newest: an older load's hints never replace a newer one's. */
  const loadSeq = useRef(0);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<Tab>("matched");
  const tabChosen = useRef(false);
  const [groupEntries, setGroupEntries] = useState<GroupEntry[]>([]);
  /** Long-press selection: several Missing lines, or several Extra entries, to match as one. */
  const [selectKind, setSelectKind] = useState<"missing" | "extra" | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busyCombo, setBusyCombo] = useState<string | null>(null);
  const [markingDone, setMarkingDone] = useState(false);
  const [exporting, setExporting] = useState(false);

  // Pre-Arth baseline
  const [showPreArthModal, setShowPreArthModal] = useState(false);
  const [preArthPickerDate, setPreArthPickerDate] = useState("");

  const load = useCallback(async () => {
    if (!sessionId) return;
    const req = ++loadSeq.current;
    try {
      const [sess, allItems, accs, groups] = await Promise.all([
        getSession(sessionId),
        getItemsEnriched(sessionId),
        getActiveAccounts(DEFAULT_USER_ID),
        getGroupEntries(sessionId),
      ]);
      if (req !== loadSeq.current) return;
      setSession(sess);
      setItems(allItems);
      setGroupEntries(groups);
      setSelectKind(null);
      setSelected(new Set());
      // Open on Missing when there's something left to do.
      if (!tabChosen.current && sess) {
        tabChosen.current = true;
        if (sess.status === "in_progress" && allItems.some((i) => i.status === "unmatched")) setActiveTab("missing");
      }
      const map: Record<string, FinancialAccount> = {};
      for (const a of accs) map[a.id] = a;
      setAccounts(map);

      // Hints for the rows Arth couldn't match, after the screen shows (a new statement has
      // hundreds of rows to read). Only hints: a failure just shows none.
      const unmatchedIds = allItems.filter((i) => i.status === "unmatched").map((i) => i.id);
      void queueStatementRowHints(sessionId)
        .then(() => statementRowHints(unmatchedIds))
        .then((h) => { if (req === loadSeq.current) setRowHints(h); })
        .catch(() => { if (req === loadSeq.current) setRowHints(new Map()); });

      // Compute Arth balance as of stmt_end_date (not month-end, to avoid
      // mid-month statements showing inflated differences)
      if (sess) {
        try {
          const endDate = sess.stmt_end_date;
          const month = endDate.slice(0, 7); // YYYY-MM
          const monthStart = `${month}-01`;
          const db = getDatabase();
          const acct = await db.getFirstAsync<{ account_type: string }>(
            "SELECT account_type FROM financial_accounts WHERE id = ?",
            [sess.account_id],
          );
          const isCC = acct?.account_type === "credit_card";
          const book = await getBalanceBook(endDate);
          const booked = book.accounts.get(sess.account_id);
          const seeded = !booked && (await isAccountSeeded(sess.account_id));

          if (booked) {
            // Everything but credit cards: the figure the ledger has for that day.
            setArthBalance(balanceAtCutoff(book, booked));
          } else if (seeded) {
            const record = await getOrCreateMonthBalance(sess.account_id, month);
            if (record) {
              const [expenses, credits, tOut, tIn, adjNet] = await Promise.all([
                getAccountExpensesTotal(sess.account_id, monthStart, endDate),
                getAccountCreditsTotal(sess.account_id, monthStart, endDate),
                getTransfersOutTotal(sess.account_id, monthStart, endDate),
                getTransfersInTotal(sess.account_id, monthStart, endDate),
                getAccountAdjustmentNet(sess.account_id, monthStart, endDate),
              ]);
              setArthBalance(computeClosing({ opening: record.opening_balance, expenses, credits, transfersOut: tOut, transfersIn: tIn, adjustmentNet: adjNet, isCC }));
            }
          } else {
            const unseed = await computeUnseededBalance(sess.account_id, month);
            // computeUnseededBalance gives the full-month closing; for mid-month
            // statements approximate by recomputing with bounded endDate
            const [expenses, credits, tOut, tIn, adjNet] = await Promise.all([
              getAccountExpensesTotal(sess.account_id, monthStart, endDate),
              getAccountCreditsTotal(sess.account_id, monthStart, endDate),
              getTransfersOutTotal(sess.account_id, monthStart, endDate),
              getTransfersInTotal(sess.account_id, monthStart, endDate),
              getAccountAdjustmentNet(sess.account_id, monthStart, endDate),
            ]);
            setArthBalance(computeClosing({ opening: unseed.opening, expenses, credits, transfersOut: tOut, transfersIn: tIn, adjustmentNet: adjNet, isCC }));
          }
        } catch {
          // balance check non-fatal
        }
        try {
          const offer = await getStatementBalanceOffer(sess);
          if (req === loadSeq.current) setBalanceOffer(offer);
        } catch {
          if (req === loadSeq.current) setBalanceOffer(null);
        }
      }
    } finally {
      setLoading(false);
    }
  }, [sessionId]);

  useFocusEffect(useCallback(() => { load(); }, [load]));

  const matched = items.filter((i) => i.status === "matched");
  const missing = items.filter((i) => i.status === "unmatched");
  const added = items.filter((i) => i.status === "added");
  const preArthItems = items.filter((i) => i.status === "excluded" && i.exclude_reason === "pre_arth");
  const excluded = items.filter((i) => i.status === "excluded" && i.exclude_reason !== "pre_arth");
  const singles = matched.filter((i) => !i.match_group_id);
  const groups = useMemo(() => {
    const m = new Map<string, ReconciliationItemEnriched[]>();
    for (const i of items) {
      if (i.status === "matched" && i.match_group_id) m.set(i.match_group_id, [...(m.get(i.match_group_id) ?? []), i]);
    }
    return [...m.entries()].map(([id, lines]) => ({ id, lines, entries: groupEntries.filter((g) => g.group_id === id) }));
  }, [items, groupEntries]);

  // "These add up to this line": worked out from Missing and Extra, with the payee the device AI read.
  const combos = useMemo(
    () => (session?.status === "in_progress" ? sessionCombos(items, rowHints) : []),
    [items, rowHints, session?.status],
  );
  const itemById = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);

  const handleAcceptCombo = useCallback(async (c: ComboSuggestion) => {
    if (!sessionId || busyCombo) return;
    setBusyCombo(c.lineIds.join(","));
    try {
      await acceptCombo(sessionId, c, items);
    } catch (e) {
      alert("Couldn't match", e instanceof Error ? e.message : "Please try again.");
    } finally {
      setBusyCombo(null);
      load();
    }
  }, [sessionId, busyCombo, items, alert]);

  const handleDismissCombo = useCallback((c: ComboSuggestion) => {
    dismissCombo(c);
    load();
  }, []);

  const toggleSelect = useCallback((kind: "missing" | "extra", id: string) => {
    const next = new Set(selectKind === kind ? selected : []);
    if (next.has(id)) next.delete(id); else next.add(id);
    setSelected(next);
    setSelectKind(next.size > 0 ? kind : null);
  }, [selectKind, selected]);

  const clearSelection = useCallback(() => {
    setSelectKind(null);
    setSelected(new Set());
  }, []);

  const selectedTotal = useMemo(() => {
    let t = 0;
    for (const id of selected) {
      const i = itemById.get(id);
      if (!i) continue;
      t += signedLine(selectKind === "extra" ? (i.arth_amount ?? i.stmt_amount) : i.stmt_amount, i.stmt_direction);
    }
    return Math.round(t * 100) / 100;
  }, [selected, itemById, selectKind]);

  const handleFindForSelection = useCallback(() => {
    if (!sessionId || selected.size === 0) return;
    const ids = [...selected];
    if (selectKind === "missing") {
      const first = itemById.get(ids[0]);
      router.push({
        pathname: "/settings/reconciliation/manual-link",
        params: {
          item_ids: ids.join(","),
          session_id: sessionId,
          direction: first?.stmt_direction ?? "debit",
          amount: String(Math.abs(selectedTotal)),
          date: first?.stmt_date ?? "",
          narration: first?.stmt_narration ?? "",
        },
      });
    } else {
      const first = itemById.get(ids[0]);
      router.push({
        pathname: "/settings/reconciliation/link-extra",
        params: {
          mode: "find_missing",
          session_id: sessionId,
          item_id: ids[0],
          item_ids: ids.join(","),
          date: first?.arth_date ?? first?.stmt_date ?? "",
          amount: String(Math.abs(selectedTotal)),
        },
      });
    }
  }, [sessionId, selected, selectKind, itemById, selectedTotal, router]);

  const handleUnlinkGroup = useCallback((groupId: string, lineCount: number, entryCount: number) => {
    alert(
      "Undo this match?",
      `The ${lineCount} statement line${lineCount === 1 ? "" : "s"} go back to Missing and the ${entryCount} Arth entr${entryCount === 1 ? "y" : "ies"} to Extra.`,
      [
        { text: "Undo match", onPress: async () => {
          try { await unlinkGroup(groupId); } catch (e) { alert("Couldn't undo", e instanceof Error ? e.message : "Please try again."); }
          load();
        } },
        { text: "Cancel", style: "cancel" },
      ],
    );
  }, [alert]);

  const handleMore = useCallback(() => {
    if (!session) return;
    const buttons: AlertButton[] = [];
    if (session.status === "completed") {
      buttons.push({
        text: "Reopen",
        onPress: async () => {
          try {
            const ok = await reopenSession(session.id);
            if (!ok) alert("Can't reopen", "Another reconciliation for these days is under way. Finish or discard it first.");
          } catch (e) {
            alert("Couldn't reopen", e instanceof Error ? e.message : "Please try again.");
          }
          load();
        },
      });
    }
    if (session.status === "in_progress" && items.some((i) => i.status === "unmatched")) {
      buttons.push({
        text: "Match again",
        onPress: async () => {
          try {
            const r = await matchAgain(session.id);
            const found = r.matched === 0 ? "No new matches." : `Matched ${r.matched} more line${r.matched === 1 ? "" : "s"}.`;
            const aside = r.excluded > 0 ? ` ${r.excluded} set aside by your rules.` : "";
            const extra = r.newExtra > 0 ? ` ${r.newExtra} entr${r.newExtra === 1 ? "y" : "ies"} logged since ${r.newExtra === 1 ? "is" : "are"} now under Extra.` : "";
            alert("Matched again", `${found}${aside}${extra}`);
          } catch (e) {
            alert("Couldn't match again", e instanceof Error ? e.message : "Please try again.");
          }
          load();
        },
      });
    }
    buttons.push({ text: "Matching rules", onPress: () => router.push("/settings/reconciliation/rules") });
    buttons.push({
      text: "Discard reconciliation",
      style: "destructive",
      onPress: () => alert(
        "Discard this reconciliation?",
        "Your matching work for this statement goes. Anything you added to Arth from it stays.",
        [
          { text: "Discard", style: "destructive", onPress: async () => {
            try { await deleteSession(session.id); router.back(); } catch (e) { alert("Couldn't discard", e instanceof Error ? e.message : "Please try again."); }
          } },
          { text: "Cancel", style: "cancel" },
        ],
      ),
    });
    buttons.push({ text: "Cancel", style: "cancel" });
    alert(formatStmtRange(session.stmt_start_date, session.stmt_end_date), undefined, buttons);
  }, [session, items, alert, router, load]);

  const handleApplyPreArth = useCallback(async () => {
    if (!preArthPickerDate || !sessionId) return;
    // Store user's picked date, then mark items with stmt_date <= that date
    const cutoffExclusive = new Date(preArthPickerDate);
    cutoffExclusive.setDate(cutoffExclusive.getDate() + 1);
    const cutoffStr = cutoffExclusive.toISOString().slice(0, 10);
    await updateSession(sessionId, { pre_arth_cutoff: preArthPickerDate });
    await undoPreArthItems(sessionId);
    await bulkMarkPreArth(sessionId, cutoffStr);
    setShowPreArthModal(false);
    load();
  }, [preArthPickerDate, sessionId, load]);

  const handleClearPreArth = useCallback(() => {
    alert(
      "Clear pre-Arth baseline",
      "Move all pre-Arth excluded items back to Missing?",
      [
        {
          text: "Clear",
          onPress: async () => {
            await updateSession(sessionId!, { pre_arth_cutoff: null });
            await undoPreArthItems(sessionId!);
            load();
          },
        },
        { text: "Cancel", style: "cancel" },
      ],
    );
  }, [alert, sessionId, load]);

  const handleUnlink = useCallback((item: ReconciliationItem) => {
    alert("Unlink match", "Move this back to the Missing tab to re-review?", [
      { text: "Unlink", onPress: async () => {
        await updateItem(item.id, {
          status: "unmatched",
          matched_expense_id: null,
          matched_transfer_id: null,
          match_confidence: null,
        });
        load();
      }},
      { text: "Cancel", style: "cancel" },
    ]);
  }, [alert, load]);

  const handleExclude = useCallback((item: ReconciliationItem) => {
    // The reason the row looks like goes first.
    const kind = rowHints.get(item.id)?.kind;
    const likely: ExcludeReason | null = kind === "charge" ? "bank_charge" : kind === "cashback" ? "cashback" : kind === "refund" ? "refund" : null;
    const reasons = likely ? [...EXCLUDE_REASONS].sort((a, b) => Number(b.value === likely) - Number(a.value === likely)) : EXCLUDE_REASONS;
    const buttons: AlertButton[] = [
      ...reasons.map((r) => ({
        text: r.label,
        onPress: async () => {
          await updateItem(item.id, { status: "excluded", exclude_reason: r.value });
          load();
        },
      })),
      { text: "Cancel", style: "cancel" as const },
    ];
    alert("Mark as excluded", "What type of entry is this?", buttons);
  }, [alert, load, rowHints]);

  const handleUndoExclude = useCallback(async (item: ReconciliationItem) => {
    // Marked "kept", so Match again doesn't set it straight back aside by the owner's rules.
    await updateItem(item.id, { status: "unmatched", exclude_reason: "kept" });
    load();
  }, [load]);

  const handleAddExpense = useCallback((item: ReconciliationItem) => {
    const hint = rowHints.get(item.id);
    const creditKind = hint?.kind === "interest" || hint?.kind === "cashback" || hint?.kind === "refund" ? hint.kind : undefined;
    const ownTransfer = hint?.kind === "own_transfer";
    const acct = session?.account_id;
    router.push({
      pathname: "/expense/add",
      params: {
        // A move between your own accounts opens as a transfer, with this account on its side.
        ...(ownTransfer ? { type: "transfer" } : item.stmt_direction === "credit" ? { type: "credit" } : {}),
        prefillDate: item.stmt_date,
        prefillAmount: String(item.stmt_amount),
        ...(acct ? (ownTransfer && item.stmt_direction === "credit" ? { prefillToAccountId: acct } : { prefillAccountId: acct }) : {}),
        ...(hint?.payee ? { prefillMerchant: hint.payee } : {}),
        ...(item.stmt_narration ? { prefillDescription: item.stmt_narration.slice(0, 120) } : {}),
        ...(creditKind ? { prefillCreditKind: creditKind } : {}),
        reconItemId: item.id,
      },
    });
  }, [router, rowHints, session?.account_id]);

  const handleManualLink = useCallback((item: ReconciliationItem) => {
    router.push({
      pathname: "/settings/reconciliation/manual-link",
      params: {
        item_id: item.id,
        session_id: sessionId,
        direction: item.stmt_direction,
        amount: String(item.stmt_amount),
        date: item.stmt_date,
        narration: item.stmt_narration ?? "",
      },
    });
  }, [router, sessionId]);

  // From Extra tab: pick a Missing statement row to pair with this Arth entry
  const handleLinkExtraToMissing = useCallback((item: ReconciliationItemEnriched) => {
    router.push({
      pathname: "/settings/reconciliation/link-extra",
      params: {
        mode: "find_missing",
        session_id: sessionId,
        item_id: item.id,
        date: item.arth_date ?? item.stmt_date,
        amount: String(item.arth_amount ?? item.stmt_amount),
      },
    });
  }, [router, sessionId]);

  // From Missing tab: pick an Extra Arth entry to pair with this statement row
  const handleLinkMissingToExtra = useCallback((item: ReconciliationItem) => {
    router.push({
      pathname: "/settings/reconciliation/link-extra",
      params: {
        mode: "find_extra",
        session_id: sessionId,
        item_id: item.id,
        date: item.stmt_date,
        amount: String(item.stmt_amount),
      },
    });
  }, [router, sessionId]);

  const handleMarkReconciled = useCallback(async () => {
    if (!session) return;
    const unresolvedCount = missing.length; // pre-Arth items are excluded, not missing
    if (unresolvedCount > 0) {
      alert(
        "Unresolved items",
        `${unresolvedCount} statement item${unresolvedCount !== 1 ? "s" : ""} are still unmatched. Mark as reconciled anyway?`,
        [
          {
            text: "Mark reconciled",
            onPress: async () => {
              setMarkingDone(true);
              await updateSession(session.id, {
                status: "completed",
                matched_count: matched.length,
                completed_at: new Date().toISOString(),
              });
              router.back();
            },
          },
          { text: "Keep reviewing", style: "cancel" },
        ],
      );
    } else {
      setMarkingDone(true);
      await updateSession(session.id, {
        status: "completed",
        matched_count: matched.length,
        completed_at: new Date().toISOString(),
      });
      router.back();
    }
  }, [session, missing.length, matched.length, alert, router]);

  const handleExport = useCallback(async () => {
    if (!session) return;
    setExporting(true);
    try {
      const uri = await generateReconciliationPdf(
        session,
        items,
        accounts[session.account_id] ?? null,
        arthBalance,
      );
      if (await Sharing.isAvailableAsync()) {
        await shareFile(uri, { mimeType: "application/pdf", dialogTitle: "Reconciliation Report" });
      }
    } catch {
      // Non-fatal — share sheet cancelled or generation failed
    } finally {
      setExporting(false);
    }
  }, [session, items, accounts, arthBalance]);

  // ─── Tab content renderers ─────────────────────────────────────────────────

  const renderMatched = ({ item }: { item: ReconciliationItemEnriched }) => {
    const arthMeta: string[] = [];
    if (item.arth_date) arthMeta.push(formatDate(item.arth_date));
    if (item.arth_account) arthMeta.push(item.arth_account);
    if (item.arth_category) arthMeta.push(item.arth_category);
    const hasArthDetail = !!(item.arth_description || item.arth_amount != null || arthMeta.length);
    return (
      <View className="py-3 border-b border-border">
        {/* Statement side */}
        <View className="flex-row items-start justify-between">
          <View className="flex-1">
            <View className="flex-row items-center">
              <Text className="text-body font-medium text-foreground flex-1" numberOfLines={1}>
                {item.stmt_narration || "(no narration)"}
              </Text>
              <Text className="text-body font-semibold text-foreground ml-2">
                {item.stmt_direction === "debit" ? "−" : "+"}{amountStr(item.stmt_amount)}
              </Text>
            </View>
            <View className="flex-row items-center mt-0.5">
              <Text className="text-label text-muted-foreground">
                {formatDate(item.stmt_date)}
              </Text>
              <View
                className="ml-2 px-2 py-0.5 rounded-full"
                style={{ backgroundColor: theme.alpha("primary", 0.13) }}
              >
                <Text className="text-label font-semibold uppercase" style={{ color: theme.primary }}>
                  {item.match_confidence ?? "manual"}
                </Text>
              </View>
              {item.matched_transfer_id && (
                <View className="ml-1 px-2 py-0.5 rounded-full" style={{ backgroundColor: "#8B5CF622" }}>
                  <Text className="text-label font-semibold uppercase" style={{ color: TRANSFER_COLOR }}>Transfer</Text>
                </View>
              )}
            </View>
          </View>
          <Pressable onPress={() => handleUnlink(item)} hitSlop={8} className="ml-3 mt-0.5">
            <Ionicons name="close-circle-outline" size={18} color={theme.mutedForeground} />
          </Pressable>
        </View>
        {/* Arth side */}
        {hasArthDetail && (
          <View
            className="mt-2 pl-3"
            style={{ borderLeftWidth: 2, borderLeftColor: theme.alpha("primary", 0.33) }}
          >
            <View className="flex-row items-center">
              <Text className="text-label font-medium text-foreground flex-1" numberOfLines={1}>
                {item.arth_description || "(no description)"}
              </Text>
              {item.arth_amount != null && (
                <Text className="text-label font-semibold text-foreground ml-2">
                  {amountStr(item.arth_amount)}
                </Text>
              )}
            </View>
            {arthMeta.length > 0 && (
              <Text className="text-label text-muted-foreground mt-0.5" numberOfLines={1}>
                {arthMeta.join(" · ")}
              </Text>
            )}
          </View>
        )}
      </View>
    );
  };

  const signedStr = (n: number) => `${n < 0 ? "−" : "+"}${amountStr(Math.abs(n))}`;

  const renderGroup = (g: { id: string; lines: ReconciliationItemEnriched[]; entries: GroupEntry[] }) => {
    const hasTransfer = g.entries.some((e) => e.kind === "transfer");
    return (
      <View key={g.id} className="rounded-card bg-card border border-border px-4 py-3.5 mb-2.5">
        <View className="flex-row items-center">
          <View className="px-2 py-0.5 rounded-pill" style={{ backgroundColor: theme.alpha("primary", 0.13) }}>
            <Text className="text-label font-semibold" style={{ color: theme.primary }}>
              {g.lines.length} line{g.lines.length === 1 ? "" : "s"} ↔ {g.entries.length} entr{g.entries.length === 1 ? "y" : "ies"}
            </Text>
          </View>
          {g.lines[0]?.match_confidence === "suggested" && (
            <Text className="text-label text-muted-foreground ml-2">Suggested</Text>
          )}
          {hasTransfer && (
            <View className="ml-1.5 px-2 py-0.5 rounded-pill" style={{ backgroundColor: tint(TRANSFER_COLOR, 0.13) }}>
              <Text className="text-label font-semibold" style={{ color: TRANSFER_COLOR }}>Transfer</Text>
            </View>
          )}
          <View className="flex-1" />
          <Pressable onPress={() => handleUnlinkGroup(g.id, g.lines.length, g.entries.length)} hitSlop={8} accessibilityLabel="Undo this match">
            <Ionicons name="close-circle-outline" size={18} color={theme.mutedForeground} />
          </Pressable>
        </View>
        <Text className="text-label font-semibold uppercase tracking-wider text-muted-foreground mt-2.5">Statement</Text>
        {g.lines.map((l) => (
          <View key={l.id} className="mt-1.5">
            <View className="flex-row items-center">
              <Text className="text-body font-medium text-foreground flex-1" numberOfLines={1}>{l.stmt_narration || "(no narration)"}</Text>
              <Text className="text-body font-semibold ml-2" style={{ color: l.stmt_direction === "credit" ? theme.success : theme.foreground }}>
                {signedStr(signedLine(l.stmt_amount, l.stmt_direction))}
              </Text>
            </View>
            <Text className="text-label text-muted-foreground">{formatDate(l.stmt_date)}</Text>
          </View>
        ))}
        <View className="mt-2.5 pl-3" style={{ borderLeftWidth: 2, borderLeftColor: theme.alpha("primary", 0.33) }}>
          <Text className="text-label font-semibold uppercase tracking-wider text-muted-foreground">In Arth</Text>
          {g.entries.map((e) => (
            <View key={e.id} className="mt-1">
              <View className="flex-row items-center">
                <Text className="text-meta font-medium text-foreground flex-1" numberOfLines={1}>
                  {e.deleted ? "(deleted entry)" : e.description || "(no description)"}
                </Text>
                {e.signed != null && (
                  <Text className="text-meta font-semibold ml-2" style={{ color: e.signed > 0 ? theme.success : theme.foreground }}>
                    {signedStr(e.signed)}
                  </Text>
                )}
              </View>
              <Text className="text-label text-muted-foreground" numberOfLines={1}>
                {[e.date ? formatDate(e.date) : null, e.account, e.category].filter(Boolean).join(" · ")}
              </Text>
            </View>
          ))}
        </View>
      </View>
    );
  };

  const renderCombo = (c: ComboSuggestion) => {
    const lines = c.lineIds.map((id) => itemById.get(id)).filter(Boolean) as ReconciliationItemEnriched[];
    const entries = c.entryIds.map((id) => itemById.get(id)).filter(Boolean) as ReconciliationItemEnriched[];
    const key = c.lineIds.join(",");
    return (
      <View key={key} className="rounded-card bg-card px-4 py-3.5 mb-3" style={{ borderWidth: 1.5, borderColor: theme.alpha("primary", 0.45) }}>
        <Text className="text-label font-semibold uppercase tracking-wider" style={{ color: theme.primary }}>
          {lines.length === 1 ? "These add up to this line" : "These lines add up to this entry"}
        </Text>
        {lines.map((l) => (
          <View key={l.id} className="mt-2">
            <View className="flex-row items-center">
              <Text className="text-body font-medium text-foreground flex-1" numberOfLines={1}>{l.stmt_narration || "(no narration)"}</Text>
              <Text className="text-body font-semibold ml-2">{signedStr(signedLine(l.stmt_amount, l.stmt_direction))}</Text>
            </View>
            <Text className="text-label text-muted-foreground">{formatDate(l.stmt_date)} · statement</Text>
          </View>
        ))}
        <View className="mt-2.5 pl-3" style={{ borderLeftWidth: 2, borderLeftColor: theme.alpha("primary", 0.33) }}>
          {entries.map((e) => (
            <View key={e.id} className="flex-row items-center mt-0.5">
              <Text className="text-meta font-medium text-foreground flex-1" numberOfLines={1}>
                {e.arth_description || e.stmt_narration || "(no description)"}{e.arth_date ? ` · ${formatDate(e.arth_date)}` : ""}
              </Text>
              <Text className="text-meta font-semibold ml-2">{signedStr(signedLine(e.arth_amount ?? e.stmt_amount, e.stmt_direction))}</Text>
            </View>
          ))}
        </View>
        <View className="flex-row gap-2 mt-3">
          <Pressable
            onPress={() => handleAcceptCombo(c)}
            disabled={busyCombo != null}
            className="flex-1 py-2.5 rounded-pill items-center"
            style={{ backgroundColor: theme.primary }}
            accessibilityRole="button"
          >
            {busyCombo === key
              ? <ActivityIndicator size="small" color="#fff" />
              : <Text className="text-body font-semibold text-primary-foreground">Accept</Text>}
          </Pressable>
          <Pressable
            onPress={() => handleDismissCombo(c)}
            className="flex-1 py-2.5 rounded-pill items-center border border-border"
            accessibilityRole="button"
          >
            <Text className="text-body font-semibold text-foreground">Not it</Text>
          </Pressable>
        </View>
      </View>
    );
  };

  const SelectBox = ({ on }: { on: boolean }) => (
    <View
      className="w-[22px] h-[22px] rounded-control items-center justify-center mr-3"
      style={on ? { backgroundColor: theme.primary } : { borderWidth: 1.5, borderColor: theme.faintForeground }}
    >
      {on && <Ionicons name="checkmark" size={15} color="#fff" />}
    </View>
  );

  const renderMissing = ({ item }: { item: ReconciliationItem }) =>
    selectKind === "missing" ? (
      <Pressable
        key={item.id}
        onPress={() => toggleSelect("missing", item.id)}
        className="py-3 px-3 -mx-3 rounded-control flex-row items-center"
        style={selected.has(item.id) ? { backgroundColor: theme.alpha("primary", 0.08) } : undefined}
        accessibilityRole="checkbox"
        accessibilityState={{ checked: selected.has(item.id) }}
      >
        <SelectBox on={selected.has(item.id)} />
        <View className="flex-1">
          <Text className="text-body font-medium text-foreground" numberOfLines={1}>{item.stmt_narration || "(no narration)"}</Text>
          <Text className="text-label text-muted-foreground mt-0.5">
            {formatDate(item.stmt_date)} · {item.stmt_direction === "debit" ? "−" : "+"}{amountStr(item.stmt_amount)}
          </Text>
        </View>
      </Pressable>
    ) : renderMissingRow({ item });

  const renderMissingRow = ({ item }: { item: ReconciliationItem }) => (
    <Pressable
      key={item.id}
      onLongPress={session?.status === "in_progress" ? () => toggleSelect("missing", item.id) : undefined}
      delayLongPress={350}
      className="py-3 border-b border-border"
    >
      <View className="flex-row items-start justify-between">
        <View className="flex-1">
          <Text className="text-body font-medium text-foreground" numberOfLines={1}>
            {item.stmt_narration || "(no narration)"}
          </Text>
          <Text className="text-label text-muted-foreground mt-0.5">
            {formatDate(item.stmt_date)} · {item.stmt_direction === "debit" ? "−" : "+"}{amountStr(item.stmt_amount)}
          </Text>
          {rowHints.get(item.id) && <RowHint hint={rowHints.get(item.id)!} color={theme.mutedForeground} />}
        </View>
      </View>
      <View className="flex-row gap-2 mt-2.5">
        <Pressable
          onPress={() => handleAddExpense(item)}
          className="flex-1 flex-row items-center justify-center py-2 rounded-control border border-border"
        >
          <Ionicons name="add" size={14} color={theme.primary} />
          <Text className="text-label font-semibold ml-1" style={{ color: theme.primary }}>Add</Text>
        </Pressable>
        <Pressable
          onPress={() => handleManualLink(item)}
          className="flex-1 flex-row items-center justify-center py-2 rounded-control border border-border"
        >
          <Ionicons name="link-outline" size={14} color={theme.mutedForeground} />
          <Text className="text-label font-semibold ml-1 text-muted-foreground">Link</Text>
        </Pressable>
        {added.length > 0 && (
          <Pressable
            onPress={() => handleLinkMissingToExtra(item)}
            className="flex-1 flex-row items-center justify-center py-2 rounded-control border border-border"
          >
            <Ionicons name="git-merge-outline" size={14} color={theme.primary} />
            <Text className="text-label font-semibold ml-1" style={{ color: theme.primary }}>Extra</Text>
          </Pressable>
        )}
        <Pressable
          onPress={() => handleExclude(item)}
          className="flex-1 flex-row items-center justify-center py-2 rounded-control border border-border"
        >
          <Ionicons name="close-outline" size={14} color={theme.mutedForeground} />
          <Text className="text-label font-semibold ml-1 text-muted-foreground">Exclude</Text>
        </Pressable>
      </View>
    </Pressable>
  );

  const renderExcluded = ({ item }: { item: ReconciliationItem }) => (
    <View className="py-3 border-b border-border flex-row items-center">
      <View className="flex-1">
        <Text className="text-body font-medium text-foreground" numberOfLines={1}>
          {item.stmt_narration || "(no narration)"}
        </Text>
        <Text className="text-label text-muted-foreground mt-0.5">
          {formatDate(item.stmt_date)} · {item.stmt_direction === "debit" ? "−" : "+"}{amountStr(item.stmt_amount)}
          {item.exclude_reason ? ` · ${item.exclude_reason.replace("_", " ")}` : ""}
        </Text>
      </View>
      <Pressable onPress={() => handleUndoExclude(item)} hitSlop={8} className="ml-3">
        <Text className="text-label font-semibold" style={{ color: theme.primary }}>Undo</Text>
      </Pressable>
    </View>
  );

  const EmptyTab = ({ label }: { label: string }) => (
    <View className="items-center py-12">
      <Ionicons name="checkmark-circle-outline" size={36} color={theme.mutedForeground} />
      <Text className="text-meta text-muted-foreground mt-2">{label}</Text>
    </View>
  );

  if (loading) {
    return (
      <ScreenContainer padTop={false}>
        <LoadingState />
      </ScreenContainer>
    );
  }

  if (!session) {
    return (
      <ScreenContainer padTop={false}>
        <View className="flex-1 items-center justify-center">
          <Text className="text-muted-foreground">Session not found.</Text>
        </View>
      </ScreenContainer>
    );
  }

  const account = accounts[session.account_id];
  const offerDate = balanceOffer && balanceOffer.kind !== "agrees"
    ? new Date(`${balanceOffer.date}T12:00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "short" })
    : "";
  const handleConfirmBalance = () => {
    if (balanceOffer?.kind !== "confirm") return;
    alert(
      `Confirm ${amountStr(balanceOffer.balance)} on ${offerDate}?`,
      "Arth will count this account's balance from here. Transactions dated on or before that day won't change it.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Confirm",
          onPress: async () => {
            setSavingBalance(true);
            try {
              await confirmStatementBalance(session, DEFAULT_USER_ID);
              setBalanceOffer(await getStatementBalanceOffer(session));
            } catch (e) {
              alert("Couldn't save the balance", e instanceof Error ? e.message : "Please try again.");
            } finally {
              setSavingBalance(false);
            }
          },
        },
      ],
    );
  };
  const balanceDiff =
    session.stmt_closing_bal != null && arthBalance != null
      ? session.stmt_closing_bal - arthBalance
      : null;

  const tabs: { key: Tab; label: string; count: number }[] = [
    { key: "matched", label: "Matched", count: matched.length },
    { key: "missing", label: "Missing", count: missing.length },
    { key: "extra", label: "Extra", count: added.length },
    { key: "excluded", label: "Excluded", count: excluded.length + preArthItems.length },
  ];

  return (
    <ScreenContainer padTop={false}>
      {/* Pre-Arth date picker modal */}
      <Modal
        visible={showPreArthModal}
        transparent
        animationType="fade"
        onRequestClose={() => setShowPreArthModal(false)}
      >
        <View className="flex-1 justify-center items-center px-8" style={{ backgroundColor: "#00000066" }}>
          <View className="w-full rounded-card p-6" style={{ backgroundColor: theme.card }}>
            <Text className="text-body font-bold text-foreground mb-1">
              Set pre-Arth date
            </Text>
            <Text className="text-meta text-muted-foreground mb-4">
              Transactions on or before this date will be moved to Excluded. Pick the last date before you started logging in Arth.
            </Text>
            <DateInput
              value={preArthPickerDate}
              onChange={setPreArthPickerDate}
              placeholder="Pick date"
              maximumDate={new Date()}
            />
            <View className="flex-row gap-3 mt-4">
              <Pressable
                onPress={() => setShowPreArthModal(false)}
                className="flex-1 py-3 rounded-card items-center"
                style={{ backgroundColor: tint(theme.border, 0.33) }}
              >
                <Text className="text-body font-medium text-foreground">Cancel</Text>
              </Pressable>
              <Pressable
                onPress={handleApplyPreArth}
                disabled={!preArthPickerDate}
                className="flex-1 py-3 rounded-card items-center"
                style={{ backgroundColor: preArthPickerDate ? theme.primary : theme.border }}
              >
                <Text className="text-body font-semibold text-white">Apply</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      <ScrollView contentContainerStyle={{ paddingBottom: session.status === "in_progress" ? 100 : 32 }}>
        {/* Summary card */}
        <View className="px-4 pt-4">
          <Card className="mb-4">
            <View className="flex-row items-center justify-between">
              <Text className="text-body font-bold text-foreground flex-1 mr-2">
                {account ? (account.account_label || account.bank_name) : "Account"}
              </Text>
              <Pressable onPress={handleExport} disabled={exporting} hitSlop={8} accessibilityLabel="Share report">
                {exporting
                  ? <ActivityIndicator size="small" color={theme.mutedForeground} />
                  : <Ionicons name="share-outline" size={18} color={theme.mutedForeground} />
                }
              </Pressable>
              <Pressable onPress={handleMore} hitSlop={8} className="ml-4" accessibilityLabel="More">
                <Ionicons name="ellipsis-horizontal" size={18} color={theme.mutedForeground} />
              </Pressable>
            </View>
            <Text className="text-label text-muted-foreground mt-0.5">
              {session.stmt_start_date} – {session.stmt_end_date}
              {session.import_filename ? ` · ${session.import_filename}` : ""}
            </Text>

            {/* Match progress */}
            <View className="flex-row items-center mt-3">
              <View className="flex-1 h-2 bg-border rounded-full overflow-hidden">
                <View
                  className="h-full rounded-full"
                  style={{
                    width: session.total_stmt_count
                      ? `${Math.min(100, (matched.length / session.total_stmt_count) * 100)}%`
                      : "0%",
                    backgroundColor: session.status === "completed" ? theme.success : theme.primary,
                  }}
                />
              </View>
              <Text className="text-label font-semibold ml-3 text-foreground">
                {matched.length}/{session.total_stmt_count ?? items.length} matched
              </Text>
            </View>
            {session.status === "completed" && session.completed_at && (
              <View className="flex-row items-center mt-2">
                <Ionicons name="checkmark-circle" size={14} color={theme.success} />
                <Text className="text-label font-semibold ml-1" style={{ color: theme.success }}>
                  Reconciled on {new Date(session.completed_at).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}
                </Text>
              </View>
            )}

            {/* Balance comparison */}
            {session.stmt_closing_bal != null && (
              <View className="mt-3 pt-3 border-t border-border">
                <View className="flex-row justify-between">
                  <Text className="text-label text-muted-foreground">Statement closing</Text>
                  <Text className="text-label font-semibold text-foreground">
                    {amountStr(session.stmt_closing_bal)}
                  </Text>
                </View>
                {arthBalance != null && (
                  <View className="flex-row justify-between mt-1">
                    <Text className="text-label text-muted-foreground">Arth computed</Text>
                    <Text className="text-label font-semibold text-foreground">
                      {amountStr(arthBalance)}
                    </Text>
                  </View>
                )}
                {balanceDiff !== null && (
                  <View className="flex-row justify-between mt-1">
                    <Text className="text-label text-muted-foreground">Difference</Text>
                    <Text
                      className="text-label font-bold"
                      style={{ color: Math.abs(balanceDiff) < 1 ? theme.success : theme.danger }}
                    >
                      {Math.abs(balanceDiff) < 1 ? "✓ Match" : amountStr(Math.abs(balanceDiff))}
                    </Text>
                  </View>
                )}
                {balanceOffer?.kind === "confirm" && (
                  <Pressable
                    onPress={handleConfirmBalance}
                    disabled={savingBalance}
                    className="mt-3 py-3 rounded-card items-center"
                    style={{ backgroundColor: tint(theme.primary, 0.12) }}
                    accessibilityRole="button"
                  >
                    {savingBalance
                      ? <ActivityIndicator size="small" color={theme.primary} />
                      : <Text className="text-body font-semibold" style={{ color: theme.primary }}>
                          Confirm {amountStr(balanceOffer.balance)} on {offerDate}
                        </Text>}
                  </Pressable>
                )}
                {balanceOffer?.kind === "agrees" && (
                  <Text className="text-label text-muted-foreground mt-2">{balanceOffer.reason}</Text>
                )}
                {balanceOffer?.kind === "confirmed" && (
                  <View className="flex-row items-center mt-2">
                    <Ionicons name="checkmark-circle" size={14} color={theme.success} />
                    <Text className="text-label font-semibold ml-1" style={{ color: theme.success }}>
                      Balance confirmed for {offerDate}
                    </Text>
                  </View>
                )}
              </View>
            )}

            {/* Pre-Arth baseline row */}
            {session.status === "in_progress" && (
              <View className="mt-3 pt-3 border-t border-border flex-row items-center justify-between">
                <View className="flex-1">
                  <Text className="text-label font-semibold text-muted-foreground">
                    Pre-Arth baseline
                  </Text>
                  {session.pre_arth_cutoff ? (
                    <Text className="text-label font-medium text-foreground mt-0.5">
                      Up to {new Date(session.pre_arth_cutoff).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })} · {preArthItems.length} items excluded
                    </Text>
                  ) : (
                    <Text className="text-label text-muted-foreground mt-0.5">
                      Not set
                    </Text>
                  )}
                </View>
                {session.pre_arth_cutoff ? (
                  <View className="flex-row gap-3 ml-3">
                    <Pressable onPress={() => { setPreArthPickerDate(session.pre_arth_cutoff!); setShowPreArthModal(true); }}>
                      <Text className="text-label font-semibold" style={{ color: theme.primary }}>Change</Text>
                    </Pressable>
                    <Pressable onPress={handleClearPreArth}>
                      <Text className="text-label font-semibold text-muted-foreground">Clear</Text>
                    </Pressable>
                  </View>
                ) : (
                  <Pressable
                    onPress={() => {
                      setPreArthPickerDate(session.stmt_start_date);
                      setShowPreArthModal(true);
                    }}
                    className="ml-3"
                  >
                    <Text className="text-label font-semibold" style={{ color: theme.primary }}>Set date</Text>
                  </Pressable>
                )}
              </View>
            )}
          </Card>

          {/* Tabs */}
          <View className="flex-row mb-4 gap-1">
            {tabs.map((tab) => {
              const active = activeTab === tab.key;
              return (
                <Pressable
                  key={tab.key}
                  onPress={() => setActiveTab(tab.key)}
                  className="flex-1 py-2 rounded-card items-center"
                  style={{
                    backgroundColor: active ? theme.primary : tint(theme.border, 0.27),
                  }}
                >
                  <Text
                    className="text-label font-semibold"
                    style={{ color: active ? "#fff" : theme.mutedForeground }}
                  >
                    {tab.label}
                  </Text>
                  <Text
                    className="text-body font-bold"
                    style={{ color: active ? "#fff" : theme.foreground }}
                  >
                    {tab.count}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {/* Tab content */}
          {activeTab === "matched" && (
            matched.length === 0
              ? <EmptyTab label="No matched transactions yet." />
              : <>
                  {groups.map((g) => renderGroup(g))}
                  {singles.map((item) => <View key={item.id}>{renderMatched({ item })}</View>)}
                </>
          )}
          {activeTab === "missing" && (
            missing.length === 0
              ? <EmptyTab label="All statement transactions are matched or excluded." />
              : <>
                  {selectKind == null && combos.map((c) => renderCombo(c))}
                  {selectKind == null && session.status === "in_progress" && missing.length > 1 && (
                    <Text className="text-label text-muted-foreground mb-1">Long-press a line to match several together.</Text>
                  )}
                  {missing.map((item) => renderMissing({ item }))}
                </>
          )}
          {activeTab === "extra" && (
            added.length === 0
              ? <EmptyTab label="No extra Arth entries in this period." />
              : added.map((item) => (
                  <Pressable
                    key={item.id}
                    onPress={selectKind === "extra" ? () => toggleSelect("extra", item.id) : undefined}
                    onLongPress={session.status === "in_progress" && selectKind == null ? () => toggleSelect("extra", item.id) : undefined}
                    delayLongPress={350}
                    className="py-3 border-b border-border"
                    style={selected.has(item.id) ? { backgroundColor: theme.alpha("primary", 0.08) } : undefined}
                  >
                    <View className="flex-row items-start justify-between">
                      {selectKind === "extra" && <SelectBox on={selected.has(item.id)} />}
                      <View className="flex-1">
                        <Text className="text-body font-medium text-foreground" numberOfLines={1}>
                          {item.arth_description || item.stmt_narration || "(no description)"}
                        </Text>
                        <Text className="text-label text-muted-foreground mt-0.5">
                          {item.arth_date ? formatDate(item.arth_date) : formatDate(item.stmt_date)}
                          {" · "}{item.stmt_direction === "debit" ? "−" : "+"}{amountStr(item.arth_amount ?? item.stmt_amount)}
                          {item.arth_category ? ` · ${item.arth_category}` : ""}
                        </Text>
                        {item.arth_account && (
                          <Text className="text-label text-muted-foreground mt-0.5">
                            {item.arth_account}
                          </Text>
                        )}
                      </View>
                      <View className="ml-3 px-2 py-0.5 rounded-full" style={{ backgroundColor: "#F59E0B22" }}>
                        <Text className="text-label font-semibold uppercase" style={{ color: theme.warning }}>
                          {item.matched_transfer_id ? "Transfer" : "Expense"}
                        </Text>
                      </View>
                    </View>
                    {missing.length > 0 && selectKind == null && (
                      <Pressable
                        onPress={() => handleLinkExtraToMissing(item)}
                        className="flex-row items-center mt-2.5 py-2 px-3 rounded-control border border-border self-start"
                      >
                        <Ionicons name="git-merge-outline" size={14} color={theme.primary} />
                        <Text className="text-label font-semibold ml-1" style={{ color: theme.primary }}>Link to statement row</Text>
                      </Pressable>
                    )}
                  </Pressable>
                ))
          )}
          {activeTab === "excluded" && (
            excluded.length === 0 && preArthItems.length === 0
              ? <EmptyTab label="Nothing excluded." />
              : <>
                  {preArthItems.length > 0 && (
                    <>
                      <View className="flex-row items-center mb-2 mt-1">
                        <Text className="text-label font-semibold uppercase tracking-wider text-muted-foreground">
                          Pre-Arth period ({preArthItems.length})
                        </Text>
                        <View className="flex-1 h-px ml-2" style={{ backgroundColor: theme.border }} />
                      </View>
                      {preArthItems.map((item) => (
                        <View key={item.id} className="py-2.5 border-b border-border flex-row items-center opacity-50">
                          <View className="flex-1">
                            <Text className="text-body font-medium text-foreground" numberOfLines={1}>
                              {item.stmt_narration || "(no narration)"}
                            </Text>
                            <Text className="text-label text-muted-foreground mt-0.5">
                              {formatDate(item.stmt_date)} · {item.stmt_direction === "debit" ? "−" : "+"}{amountStr(item.stmt_amount)}
                            </Text>
                          </View>
                        </View>
                      ))}
                    </>
                  )}
                  {excluded.length > 0 && (
                    <>
                      {preArthItems.length > 0 && (
                        <View className="flex-row items-center mb-2 mt-3">
                          <Text className="text-label font-semibold uppercase tracking-wider text-muted-foreground">
                            Manually excluded ({excluded.length})
                          </Text>
                          <View className="flex-1 h-px ml-2" style={{ backgroundColor: theme.border }} />
                        </View>
                      )}
                      {excluded.map((item) => renderExcluded({ item }))}
                    </>
                  )}
                </>
          )}
        </View>
      </ScrollView>

      {/* Selection bar: several lines (or entries) to match as one */}
      {selectKind != null && (
        <View className="absolute bottom-6 left-4 right-4 rounded-card bg-card border border-border px-4 py-3 flex-row items-center">
          <View className="flex-1">
            <Text className="text-label text-muted-foreground">
              {selected.size} {selectKind === "missing" ? `line${selected.size === 1 ? "" : "s"}` : `entr${selected.size === 1 ? "y" : "ies"}`} selected
            </Text>
            <Text className="text-heading font-bold text-foreground">{signedStr(selectedTotal)}</Text>
          </View>
          <Pressable onPress={clearSelection} hitSlop={8} className="px-3 py-3 mr-1" accessibilityRole="button">
            <Text className="text-body font-semibold text-muted-foreground">Cancel</Text>
          </Pressable>
          <Pressable
            onPress={handleFindForSelection}
            className="px-5 py-3 rounded-pill"
            style={{ backgroundColor: theme.primary }}
            accessibilityRole="button"
          >
            <Text className="text-body font-semibold text-primary-foreground">
              {selectKind === "missing" ? "Find match" : "Find lines"}
            </Text>
          </Pressable>
        </View>
      )}

      {/* Mark Reconciled button */}
      {session.status === "in_progress" && selectKind == null && (
        <View className="absolute bottom-6 left-4 right-4">
          <Pressable
            onPress={handleMarkReconciled}
            disabled={markingDone}
            className="py-4 rounded-card items-center"
            style={{ backgroundColor: missing.length === 0 ? theme.success : theme.primary }}
          >
            {markingDone ? (
              <ActivityIndicator color="#fff" />
            ) : (
              <Text className="text-body font-semibold text-white">
                {missing.length === 0 ? "All matched · Mark reconciled" : `Mark reconciled (${missing.length} unresolved)`}
              </Text>
            )}
          </Pressable>
        </View>
      )}

    </ScreenContainer>
  );
}
