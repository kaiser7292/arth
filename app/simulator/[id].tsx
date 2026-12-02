import { Chevron } from "@/components/motion/Chevron";
import { BalanceStepChart } from "@/components/simulator/BalanceStepChart";
import { HisaabInclusionSheet } from "@/components/simulator/HisaabInclusionSheet";
import { HorizonChips } from "@/components/simulator/HorizonChips";
import { PlannedTimeline } from "@/components/simulator/PlannedTimeline";
import { entryOrigin } from "@/services/simulator-prefill";
import { StaleEntryResolveSheet } from "@/components/simulator/StaleEntryResolveSheet";
import { Card, FAB, ScreenContainer, Sheet, Text } from "@/components/ui";
import { CalendarModal } from "@/components/ui/CalendarModal";
import { HeaderGlobalActions } from "@/components/ui/HeaderGlobalActions";
import { DEFAULT_USER_ID } from "@/constants/app";

import { getDatabase } from "@/database";
import { useAlert } from "@/hooks/use-alert";
import { useColorScheme } from "@/hooks/use-color-scheme";
import type { Category } from "@/services/category";
import { getCategories } from "@/services/category";
import type { FinancialAccount } from "@/services/financial-account";
import { getActiveAccounts } from "@/services/financial-account";
import type { HisaabPerson } from "@/services/hisaab";
import { getPersonsByIds } from "@/services/hisaab";
import type {
    CreateEntryInput,
    EntryFulfillment,
    FulfilledSummary,
    ScenarioOverview,
    SimulationEntry,
    UpdateEntryInput
} from "@/services/simulator";
import {
    archiveScenario,
    createEntry,
    deleteEntry,
    deleteEntrySeries,
    deleteScenario,
    dismissEntry,
    duplicateEntry,
    fulfillEntryMulti,
    getEntryFulfillments,
    unlinkEntryFulfillment,
    getFulfilledSummary,
    getScenarioOverview,
    rescheduleEntry,
    seedScenario,
    dismissEntry as switchOffEntry,
    restoreEntry,
    updateEntry,
    updateScenario
} from "@/services/simulator";

import { todayIso } from "@/utils/date";
import { formatError } from "@/utils/error-message";
import { formatAmount, formatShortAmount } from "@/utils/format";
import Ionicons from "@expo/vector-icons/Ionicons";
import { useFocusEffect, useLocalSearchParams, useNavigation, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Modal, Pressable, ScrollView, TextInput, View } from "react-native";
import { useTheme } from "@/hooks/use-theme";
import { LoadingState } from "@/components/ui";
import { tint } from "@/constants/brand";

function prettyDate(ymd: string): string {
  if (!ymd) return "";
  const parts = ymd.split("-").map(Number);
  if (parts.length !== 3 || parts.some(isNaN)) return ymd;
  const [y, m, d] = parts;
  const dt = new Date(y, m - 1, d);
  return dt.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

export default function ScenarioDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const alert = useAlert();
  const navigation = useNavigation();
  const { colors, colorScheme } = useColorScheme();
  const theme = useTheme();

  const [overview, setOverview] = useState<ScenarioOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [recomputing, setRecomputing] = useState(false);
  const [accounts, setAccounts] = useState<FinancialAccount[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [staleSheetEntry, setStaleSheetEntry] = useState<SimulationEntry | null>(null);
  const [renameVisible, setRenameVisible] = useState(false);
  const [horizonPickerVisible, setHorizonPickerVisible] = useState(false);
  const [menuVisible, setMenuVisible] = useState(false);
  // v16.0.4 — starting-balance drawer, closed by default. When open it
  // shows the per-account current balances that make up the starting net.
  const [expandStarting, setExpandStarting] = useState(false);
  // v16.0.8 — projected-balance drawer, closed by default. Shows all
  // accounts with their remaining balance till horizon date.
  const [expandProjected, setExpandProjected] = useState(false);
  const [fulfilledSummary, setFulfilledSummary] = useState<FulfilledSummary | null>(null);
  const [expandFulfilled, setExpandFulfilled] = useState(false);
  const [expandedFulfilledId, setExpandedFulfilledId] = useState<string | null>(null);
  const [fulfillmentDetails, setFulfillmentDetails] = useState<Record<string, EntryFulfillment[]>>({});
  // v16.0.5 — hisaab inclusion sheet + cached person-name map for the
  // drawer rows.
  const [hisaabSheetVisible, setHisaabSheetVisible] = useState(false);
  const [hisaabPersonMap, setHisaabPersonMap] = useState<Record<string, HisaabPerson>>({});

  const load = useCallback(
    async (soft = false) => {
      if (!id) return;
      if (!soft) setLoading(true);
      else setRecomputing(true);
      try {
        const ov = await getScenarioOverview(id, DEFAULT_USER_ID);
        setOverview(ov);
        const summary = await getFulfilledSummary(id);
        setFulfilledSummary(summary);
        setFulfillmentDetails({});
        setExpandedFulfilledId(null);
      } finally {
        setLoading(false);
        setRecomputing(false);
      }
    },
    [id],
  );

  useEffect(() => {
    void load(false);
    (async () => {
      const [a, c] = await Promise.all([
        getActiveAccounts(DEFAULT_USER_ID),
        getCategories(DEFAULT_USER_ID),
      ]);
      setAccounts(a);
      setCategories(c);
    })();
  }, [load]);

  useFocusEffect(
    useCallback(() => {
      void load(true);
    }, [load]),
  );

  // v16.0.5 — resolve person names for any included hisaab rows so the
  // starting-balance drawer can label them. Runs whenever the list of
  // included ids changes.
  const categoryNameMap = useMemo(() => {
    const m: Record<string, string> = {};
    for (const c of categories) m[c.id] = c.name;
    return m;
  }, [categories]);

  const includedPersonIds = useMemo(
    () => (overview?.hisaabIncluded ?? []).map((i) => i.person_id),
    [overview?.hisaabIncluded],
  );
  const includedPersonIdsKey = includedPersonIds.join(",");
  useEffect(() => {
    if (includedPersonIds.length === 0) {
      setHisaabPersonMap({});
      return;
    }
    (async () => {
      const personMap = await getPersonsByIds(includedPersonIds);
      const asRecord: Record<string, HisaabPerson> = {};
      personMap.forEach((p, id) => {
        asRecord[id] = p;
      });
      setHisaabPersonMap(asRecord);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [includedPersonIdsKey]);

  // Header title reflects scenario name.
  // v16.0.1 — dep narrowed to just the name, so this only fires on an
  // actual rename. Previously it re-ran on every `overview` change
  // (e.g. every recomputing tick).
  const scenarioName = overview?.scenario.name;
  useEffect(() => {
    if (scenarioName) navigation.setOptions({ title: scenarioName });
  }, [scenarioName, navigation]);

  // ⋯ sits in the header, right of Search and Hide amounts (owner, Dec 2026). It used to sit
  // alone on a row under the header, with Change date as a separate button on the card.
  useEffect(() => {
    navigation.setOptions({
      headerRight: () => (
        <HeaderGlobalActions
          trailing={
            <Pressable
              onPress={() => setMenuVisible(true)}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="Scenario menu"
              style={{ padding: 4 }}
            >
              <Ionicons name="ellipsis-horizontal" size={20} color={theme.primary} />
            </Pressable>
          }
        />
      ),
    });
  }, [navigation, theme.primary]);

  const handleCreateEntry = useCallback(
    async (input: CreateEntryInput) => {
      if (!id) return;
      await createEntry(id, input);
      await load(true);
    },
    [id, load],
  );

  const handleUpdateEntry = useCallback(
    async (entryId: string, patch: UpdateEntryInput) => {
      await updateEntry(entryId, patch);
      await load(true);
    },
    [load],
  );

  // v16.0.1 — long-press handler offers Duplicate + Remove so the
  // duplicate action is reachable alongside delete.
  //
  // Recurring entries (a template with frequency set, or one of its already-
  // generated children via seed_source_id) get a second removal choice —
  // plain deleteEntry only ever removes the single tapped row, which for a
  // template silently leaves every future cycle in place. "Entire series"
  // uses deleteEntrySeries so cancelling the plan actually stops it.
  const handleEntryLongPress = useCallback(
    (entry: SimulationEntry) => {
      const origin = entryOrigin(entry);
      // Card bills, EMIs and salary are one row each: no series to remove.
      const isRecurring = entry.frequency != null || (entry.seed_source_id != null && (origin === "reminder" || origin === "you"));
      const title = entry.description || entry.merchant_name || (entry.category_id && categoryNameMap[entry.category_id]) || "Planned entry";
      alert(
        title,
        formatAmount(entry.amount),
        [
          { text: "Cancel", style: "cancel" },
          {
            text: "Duplicate",
            onPress: async () => {
              await duplicateEntry(entry.id);
              await load(true);
            },
          },
          {
            text: isRecurring ? "Remove this occurrence" : "Remove",
            style: "destructive" as const,
            onPress: async () => {
              await deleteEntry(entry.id);
              await load(true);
            },
          },
          ...(isRecurring
            ? [
                {
                  text: "Remove entire series",
                  style: "destructive" as const,
                  onPress: async () => {
                    await deleteEntrySeries(entry.id);
                    await load(true);
                  },
                },
              ]
            : []),
        ],
      );
    },
    [alert, load, categoryNameMap],
  );

  const handleReschedule = useCallback(
    async (entryId: string, newDate: string) => {
      await rescheduleEntry(entryId, newDate);
      await load(true);
    },
    [load],
  );

  /**
   * v17.3.1 — tap a fulfilled simulator entry to jump to the matched
   * transaction. `fulfilled_expense_id` is a lossy label — the matcher may
   * have linked an expense OR an account_transfer. Check both and route.
   */
  const handleOpenFulfilledEntry = useCallback(
    async (entry: SimulationEntry) => {
      const realId = entry.fulfilled_expense_id;
      if (!realId) return;
      try {
        const db = getDatabase();
        // Try expense first (more common match)
        const expRow = await db.getFirstAsync<{ id: string }>(
          "SELECT id FROM expenses WHERE id = ? AND deleted_at IS NULL LIMIT 1;",
          realId,
        );
        if (expRow) {
          router.push({ pathname: "/expense/[id]", params: { id: realId } });
          return;
        }
        // Fall back to transfer → route to its from-account ledger with highlight
        const transferRow = await db.getFirstAsync<{
          id: string;
          from_account_id: string | null;
          to_account_id: string | null;
        }>(
          "SELECT id, from_account_id, to_account_id FROM account_transfers WHERE id = ? AND deleted_at IS NULL LIMIT 1;",
          realId,
        );
        if (transferRow) {
          const accountId = transferRow.from_account_id ?? transferRow.to_account_id;
          if (accountId) {
            router.push({
              pathname: "/reconciliation/account-ledger",
              params: { accountId, transferId: realId },
            });
            return;
          }
        }
        alert(
          "Matched transaction not found",
          "It may have been deleted. Unfulfill this entry to re-match against a newer transaction.",
        );
      } catch {
        alert(
          "Couldn't open",
          "Something went wrong navigating to the matched transaction.",
        );
      }
    },
    [router, alert],
  );

  const handleUnlinkFulfillment = useCallback(
    async (entryId: string, expenseId: string) => {
      try {
        await unlinkEntryFulfillment(entryId, expenseId);
        // Refresh this entry's expanded list; removing the last link moves the entry out of
        // the fulfilled section entirely, which load() picks up.
        const rest = await getEntryFulfillments(entryId);
        setFulfillmentDetails((prev) => ({ ...prev, [entryId]: rest }));
        await load(true);
      } catch (e) {
        alert("Couldn't unlink", formatError("Unlink transaction", e));
      }
    },
    [load, alert],
  );

  const handleFulfill = useCallback(
    async (entryId: string, expenseIds: string[]) => {
      await fulfillEntryMulti(entryId, expenseIds);
      await load(true);
    },
    [load],
  );

  const handleDismissStale = useCallback(
    async (entryId: string) => {
      await dismissEntry(entryId);
      await load(true);
    },
    [load],
  );

  const handleReseed = useCallback(async () => {
    if (!id) return;
    setMenuVisible(false);
    // Errors used to escape this handler unseen, so the button looked dead.
    try {
      const r = await seedScenario(id, DEFAULT_USER_ID);
      const parts = ([
        [r.reminders, "reminder", "reminders"],
        [r.cardBills, "card bill", "card bills"],
        [r.emis, "EMI", "EMIs"],
        [r.salary, "salary", "salaries"],
      ] as [number, string, string][])
        .filter(([n]) => n > 0)
        .map(([n, one, many]) => `${n} ${n === 1 ? one : many}`);
      alert(
        r.total === 0 ? "Nothing new to add" : `Added ${r.total}`,
        r.total === 0
          ? `No reminders, card bills, EMIs or salary fall due before ${prettyDate(overview?.scenario.horizon_date ?? "")} that aren't here already.`
          : `${parts.join(", ")}. Untick any you don't expect.`,
      );
    } catch (e) {
      alert("Couldn't add from reminders", e instanceof Error ? e.message : String(e));
    }
    await load(true);
  }, [id, alert, load, overview?.scenario.horizon_date]);

  // The tick on each row: switching off keeps the row (greyed) but leaves it out of the balance.
  const handleToggleEntry = useCallback(
    async (entry: SimulationEntry) => {
      try {
        if (entry.status === "dismissed") await restoreEntry(entry.id);
        else await switchOffEntry(entry.id);
      } catch (e) {
        alert("Couldn't change that entry", e instanceof Error ? e.message : String(e));
      }
      await load(true);
    },
    [alert, load],
  );

  const changeHorizon = useCallback(
    async (d: string) => {
      if (!overview || d === overview.scenario.horizon_date) return;
      await updateScenario(overview.scenario.id, { horizon_date: d });
      await load(true);
    },
    [overview, load],
  );

  const handleArchive = useCallback(() => {
    if (!overview) return;
    setMenuVisible(false);
    alert("Mark as done?", `"${overview.scenario.name}" will move to the Completed list. You can restore it at any time.`, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Mark done",
        onPress: async () => {
          await archiveScenario(overview.scenario.id);
          router.back();
        },
      },
    ]);
  }, [overview, alert, router]);

  const handleDeleteScenario = useCallback(() => {
    if (!overview) return;
    setMenuVisible(false);
    alert(
      "Delete scenario?",
      `"${overview.scenario.name}" and all its planned entries will be permanently removed.`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete",
          style: "destructive",
          onPress: async () => {
            await deleteScenario(overview.scenario.id);
            router.back();
          },
        },
      ],
    );
  }, [overview, alert, router]);

  if (loading || !overview) {
    return (
      <ScreenContainer padTop={false}>
        <LoadingState message="Loading scenario…" />
      </ScreenContainer>
    );
  }

  const { scenario, baseline, entries, simulation } = overview;
  // v16.0.5 — segregate by direction, then by date window inside each.
  // "Incoming" and "Outgoing" are different mental buckets; users asked
  // to see them grouped rather than interleaved.
  // The engine stops at the end date; so do the list, the tiles and the count. Otherwise picking
  // an earlier date left later EMIs in the totals while the balance ignored them.
  const planned = entries.upcoming.filter((e) => e.date <= scenario.horizon_date);
  // Money between two accounts in this total (transfers, card bills) is neither in nor out. A
  // transfer with one side outside it (an investment, say) counts by which side that is.
  const inTotal = new Set(baseline.map((a) => a.id));
  const side = (e: SimulationEntry): "in" | "out" | null => {
    if (!e.from_account_id || !e.to_account_id) return e.direction;
    const from = inTotal.has(e.from_account_id);
    const to = inTotal.has(e.to_account_id);
    return from === to ? null : to ? "in" : "out";
  };
  const outgoingEntries = planned.filter((e) => side(e) === "out");
  const incomingEntries = planned.filter((e) => side(e) === "in");
  const outgoingTotal = outgoingEntries.reduce((s, e) => s + e.amount, 0);
  const incomingTotal = incomingEntries.reduce((s, e) => s + e.amount, 0);

  // v16.0.5 — hisaab inclusions fold into the starting balance.
  // Positive-sign rows lift "money available". Negative-sign rows add to
  // "money owed".
  const hisaabIncluded = overview.hisaabIncluded;
  const hisaabAvailable = hisaabIncluded
    .filter((h) => h.amount_sign === "positive")
    .reduce((s, h) => s + h.amount, 0);
  const hisaabOwed = hisaabIncluded
    .filter((h) => h.amount_sign === "negative")
    .reduce((s, h) => s + h.amount, 0);
  const hisaabNet = hisaabAvailable - hisaabOwed;
  const adjustedNetStart = simulation.netWorthStart + hisaabNet;
  const adjustedNetEnd = simulation.netWorthEnd + hisaabNet;
  const delta = adjustedNetEnd - adjustedNetStart;
  const deltaColor = delta >= 0 ? theme.success : theme.danger;

  // Per-account affected set — only show trajectory cards for accounts that
  // actually see movement. Unaffected accounts clutter the view.
  const touchedAccountIds = new Set<string>();
  for (const e of entries.upcoming) {
    if (e.account_id) touchedAccountIds.add(e.account_id);
    if (e.to_account_id) touchedAccountIds.add(e.to_account_id);
  }
  const affectedAccounts = baseline.filter((a) => touchedAccountIds.has(a.id));

  // Timeline: upcoming plus switched-off rows still ahead of us.
  const today = todayIso();
  const timelineEntries = [
    ...planned,
    ...entries.dismissed.filter((e) => e.date >= today && e.date <= scenario.horizon_date),
  ];
  const balanceAfter: Record<string, number> = {};
  for (const t of simulation.trajectory) {
    if (t.entryId) balanceAfter[t.entryId] = t.netWorth + hisaabNet;
  }
  // The lowest moment of any bank or wallet account the plan moves, below today's balance.
  let lowest: { value: number; date: string; account: string | null } | null = null;
  for (const a of affectedAccounts) {
    if (a.type === "credit_card") continue;
    const start = simulation.trajectory[0]?.byAccount[a.id] ?? a.balance;
    for (const t of simulation.trajectory) {
      const v = t.byAccount[a.id];
      if (v == null || v >= start - 0.5) continue;
      if (!lowest || v < lowest.value) lowest = { value: v, date: t.date, account: a.label };
    }
  }

  return (
    <ScreenContainer padTop={false}>
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingBottom: 96 }}
      >
        {/* Hero / overview — v16.0.5 redesign. Hierarchy:
              1. Projected balance hero (hero size, dominant)
              2. Supporting line — today → horizon + delta pill
              3. Collapsible "Starting balance · Today" drawer
              4. Per-account current → projected breakdown
            Warnings live in their own tinted strip BELOW the card (see below). */}
        <Card className="mx-4 mt-3">
          <View className="flex-row items-center justify-between">
            <Pressable onPress={() => setHorizonPickerVisible(true)} accessibilityRole="button" accessibilityLabel="Change the end date" className="flex-row items-center">
              <Text className="text-meta text-muted-foreground">On {prettyDate(scenario.horizon_date)} {"you'll have"}</Text>
              <Ionicons name="chevron-down" size={14} color={theme.mutedForeground} style={{ marginLeft: 4 }} />
            </Pressable>
            {recomputing && (
              <View
                className="flex-row items-center px-2 py-0.5 rounded-full"
                style={{ backgroundColor: theme.alpha("primary", 0.1) }}
              >
                <ActivityIndicator size="small" color={theme.primary} />
                <Text className="text-label font-semibold ml-1.5" style={{ color: theme.primary }}>
                  Updating…
                </Text>
              </View>
            )}
          </View>

          {/* Hero number */}
          <View className="flex-row items-end mt-2" style={{ opacity: recomputing ? 0.55 : 1 }}>
            <Text className="text-display font-bold" style={{ color: theme.foreground }}>
              {formatAmount(adjustedNetEnd)}
            </Text>
            <View
              className="ml-3 mb-1.5 flex-row items-center px-2 py-0.5 rounded-full"
              style={{ backgroundColor: tint(deltaColor, 0.08) }}
            >
              <Ionicons name={delta >= 0 ? "arrow-up" : "arrow-down"} size={10} color={deltaColor} />
              <Text className="text-label font-semibold ml-1" style={{ color: deltaColor }}>
                {delta >= 0 ? "+" : ""}
                {formatAmount(Math.round(delta))}
              </Text>
            </View>
          </View>
          <Text className="text-label mt-1" style={{ color: theme.mutedForeground }}>
            {planned.length === 0
              ? `Nothing planned yet, so the same as today (${formatAmount(adjustedNetStart)}).`
              : `${formatAmount(adjustedNetStart)} today, after ${planned.length} planned ${planned.length === 1 ? "entry" : "entries"}.`}
          </Text>

          {/* The path there: dips show up before the end number does. */}
          {planned.length > 0 && (
            <View className="mt-3">
              <BalanceStepChart trajectory={simulation.trajectory} offset={hisaabNet} />
            </View>
          )}
          {lowest && (
            <View className="flex-row items-center mt-2">
              <Ionicons name="trending-down-outline" size={14} color={lowest.value < 0 ? theme.danger : theme.warning} />
              <Text className="text-label ml-1.5 flex-1" style={{ color: lowest.value < 0 ? theme.danger : theme.foreground }}>
                Lowest: {formatAmount(lowest.value)} on {prettyDate(lowest.date)}
                {lowest.account ? ` (${lowest.account})` : ""}
              </Text>
            </View>
          )}
          {simulation.warnings.map((w) => (
            <View key={`${w.accountId}-${w.kind}`} className="flex-row items-start mt-1.5">
              <Ionicons name="alert-circle" size={14} color={theme.danger} />
              <Text className="text-label ml-1.5 flex-1" style={{ color: theme.danger }}>
                {w.accountLabel}{" "}
                {w.kind === "negative_balance"
                  ? `goes below zero (${formatAmount(w.amount)}) on ${prettyDate(w.firstTriggerDate)}`
                  : w.kind === "min_balance_breach"
                    ? `drops under its minimum balance on ${prettyDate(w.firstTriggerDate)}`
                    : `goes over its limit by ${formatAmount(w.amount)} on ${prettyDate(w.firstTriggerDate)}`}
              </Text>
            </View>
          ))}

          <View className="mt-3">
            <HorizonChips value={scenario.horizon_date} onChange={changeHorizon} onPick={() => setHorizonPickerVisible(true)} />
          </View>

          {/* Available now, money in, money out (board "Scenario"), short so they never get cut */}
          <View className="flex-row mt-3" style={{ gap: 8 }}>
            {[
              { label: "Available now", value: formatShortAmount(adjustedNetStart), color: theme.foreground },
              { label: "Money in", value: `+${formatShortAmount(incomingTotal)}`, color: theme.success },
              { label: "Money out", value: `−${formatShortAmount(outgoingTotal)}`, color: theme.foreground },
            ].map((t) => (
              <View key={t.label} className="flex-1 rounded-control px-2.5 py-2" style={{ backgroundColor: theme.alpha("foreground", 0.04) }}>
                <Text className="text-label text-muted-foreground" numberOfLines={1}>{t.label}</Text>
                <Text className="text-body font-bold" style={{ color: t.color, fontVariant: ["tabular-nums"] }} numberOfLines={1}>
                  {t.value}
                </Text>
              </View>
            ))}
          </View>

          {/* STARTING BALANCE — collapsible drawer. Closed by default. */}
          <Pressable
            onPress={() => setExpandStarting((v) => !v)}
            className="flex-row items-center justify-between mt-4 pt-3 py-2 border-t border-border"
            accessibilityRole="button"
            accessibilityLabel={
              expandStarting
                ? "Hide starting balance breakdown"
                : "Show starting balance breakdown"
            }
          >
            <View className="flex-row items-center flex-1">
              <Ionicons
                name={expandStarting ? "chevron-down" : "chevron-forward"}
                size={14}
                color={theme.mutedForeground}
              />
              <Text className="ml-1 text-label font-semibold uppercase tracking-wider" style={{ color: theme.mutedForeground }}>
                Starting balance · Today
              </Text>
            </View>
            <Text className="text-body font-semibold" style={{ color: theme.foreground }}>
              {formatAmount(adjustedNetStart)}
            </Text>
          </Pressable>

          {expandStarting && (() => {
            // v16.0.5 — CC with negative balance = overpaid, so the bank
            // owes US. Classify those with other assets, not liabilities.
            // Non-CC with negative balance = overdrawn; stays on the
            // "available" side as a negative number (still an asset, just
            // in the red). CC zero = neither side.
            const haveAccounts = baseline.filter(
              (a) => a.type !== "credit_card" || a.balance < 0,
            );
            const oweAccounts = baseline.filter(
              (a) => a.type === "credit_card" && a.balance > 0,
            );
            const haveTotal = haveAccounts.reduce(
              (s, a) => s + (a.type === "credit_card" ? -a.balance : a.balance),
              0,
            ) + hisaabAvailable;
            const oweTotal = oweAccounts.reduce((s, a) => s + a.balance, 0) + hisaabOwed;
            const hisaabHaveRows = hisaabIncluded.filter((h) => h.amount_sign === "positive");
            const hisaabOweRows = hisaabIncluded.filter((h) => h.amount_sign === "negative");
            return (
              <View
                className="mt-1 pl-3"
                style={{ borderLeftWidth: 2, borderLeftColor: theme.border, opacity: recomputing ? 0.55 : 1 }}
              >
                {/* Money available — bank + wallet + overpaid CCs + hisaab (positive) */}
                {(haveAccounts.length > 0 || hisaabHaveRows.length > 0) && (
                  <View className="mt-1 mb-2">
                    <View className="flex-row items-center justify-between mb-1">
                      <Text
                        className="text-label font-semibold uppercase tracking-wider"
                        style={{ color: theme.success }}
                      >
                        Money available
                      </Text>
                      <Text className="text-label font-bold" style={{ color: theme.success }}>
                        {formatAmount(haveTotal)}
                      </Text>
                    </View>
                    {haveAccounts.map((a) => {
                      // For an overpaid CC (negative utilized), the bank owes us — show
                      // the absolute value as positive available money.
                      const shownAmount =
                        a.type === "credit_card" ? Math.abs(a.balance) : a.balance;
                      const sublabel =
                        a.type === "savings"
                          ? "Savings"
                          : a.type === "wallet"
                            ? "Wallet"
                            : a.type === "credit_card"
                              ? "Credit card · overpaid"
                              : a.type;
                      return (
                        <View key={a.id} className="flex-row items-center justify-between py-1">
                          <View className="flex-1 mr-2">
                            <Text className="text-meta" style={{ color: theme.foreground }} numberOfLines={1}>
                              {a.label}
                            </Text>
                            <Text className="text-label" style={{ color: theme.mutedForeground }}>
                              {sublabel}
                            </Text>
                          </View>
                          <Text className="text-body font-semibold" style={{ color: theme.foreground }}>
                            {formatAmount(shownAmount)}
                          </Text>
                        </View>
                      );
                    })}
                    {hisaabHaveRows.map((h) => {
                      const person = hisaabPersonMap[h.person_id];
                      return (
                        <View key={h.person_id} className="flex-row items-center justify-between py-1">
                          <View className="flex-1 mr-2">
                            <Text className="text-meta" style={{ color: theme.foreground }} numberOfLines={1}>
                              {person?.name ?? "Hisaab person"}
                            </Text>
                            <Text className="text-label" style={{ color: theme.mutedForeground }}>
                              Hisaab · they owe you
                            </Text>
                          </View>
                          <Text className="text-body font-semibold" style={{ color: theme.foreground }}>
                            {formatAmount(h.amount)}
                          </Text>
                        </View>
                      );
                    })}
                  </View>
                )}

                {/* Money owed — credit cards.
                    v16.0.5 — CC balance semantics:
                      positive  = utilized → you owe the bank
                      zero      = no one owes anything
                      negative  = overpaid → the bank owes YOU
                    Previously this section unconditionally prefixed "−"
                    in front of the utilized number, so positive utilized
                    rendered as "−₹X" (double negation). Now the sign is
                    conveyed by the section ("Money owed") and the number
                    itself is shown as-is. Overpaid cards (balance < 0)
                    get flipped to the Money available section at the top. */}
                {(oweAccounts.length > 0 || hisaabOweRows.length > 0) && (
                  <View className="mt-2 mb-1 pt-2 border-t border-border">
                    <View className="flex-row items-center justify-between mb-1">
                      <Text
                        className="text-label font-semibold uppercase tracking-wider"
                        style={{ color: theme.danger }}
                      >
                        Money owed
                      </Text>
                      <Text className="text-label font-bold" style={{ color: theme.danger }}>
                        {formatAmount(oweTotal)}
                      </Text>
                    </View>
                    {oweAccounts.map((a) => (
                      <View key={a.id} className="flex-row items-center justify-between py-1">
                        <View className="flex-1 mr-2">
                          <Text className="text-meta" style={{ color: theme.foreground }} numberOfLines={1}>
                            {a.label}
                          </Text>
                          <Text className="text-label" style={{ color: theme.mutedForeground }}>
                            Credit card · utilized
                          </Text>
                        </View>
                        <Text className="text-body font-semibold" style={{ color: theme.danger }}>
                          {formatAmount(a.balance)}
                        </Text>
                      </View>
                    ))}
                    {hisaabOweRows.map((h) => {
                      const person = hisaabPersonMap[h.person_id];
                      return (
                        <View key={h.person_id} className="flex-row items-center justify-between py-1">
                          <View className="flex-1 mr-2">
                            <Text className="text-meta" style={{ color: theme.foreground }} numberOfLines={1}>
                              {person?.name ?? "Hisaab person"}
                            </Text>
                            <Text className="text-label" style={{ color: theme.mutedForeground }}>
                              Hisaab · you owe
                            </Text>
                          </View>
                          <Text className="text-body font-semibold" style={{ color: theme.danger }}>
                            {formatAmount(h.amount)}
                          </Text>
                        </View>
                      );
                    })}
                  </View>
                )}

                {/* Include hisaab launcher */}
                <Pressable
                  onPress={() => setHisaabSheetVisible(true)}
                  className="mt-2 pt-2 border-t border-border flex-row items-center justify-between py-1.5"
                  accessibilityRole="button"
                  accessibilityLabel="Include hisaab balances in this scenario"
                >
                  <View className="flex-row items-center flex-1">
                    <Ionicons name="people-outline" size={14} color={theme.primary} />
                    <Text className="ml-1.5 text-label font-semibold" style={{ color: theme.primary }}>
                      {hisaabIncluded.length > 0
                        ? `Hisaab included · ${hisaabIncluded.length} ${hisaabIncluded.length === 1 ? "person" : "people"}`
                        : "Include hisaab balances"}
                    </Text>
                  </View>
                  <Ionicons name="chevron-forward" size={14} color={theme.primary} />
                </Pressable>

                {/* Net reconciliation */}
                <View className="mt-2 pt-2 border-t border-border flex-row items-center justify-between">
                  <Text className="text-label font-semibold" style={{ color: theme.foreground }}>
                    Net starting balance
                  </Text>
                  <Text className="text-body font-bold" style={{ color: theme.foreground }}>
                    {formatAmount(adjustedNetStart)}
                  </Text>
                </View>
                <Text className="text-label mt-2" style={{ color: theme.mutedForeground }}>
                  Net = money available − money owed. Demat, pension, and loans are out of scope.
                </Text>
              </View>
            );
          })()}

          {/* v16.0.8 — PROJECTED BALANCE BREAKDOWN — collapsible drawer showing
              all accounts with their remaining balance till horizon date. */}
          <Pressable
            onPress={() => setExpandProjected((v) => !v)}
            className="flex-row items-center justify-between mt-4 pt-3 py-2 border-t border-border"
            accessibilityRole="button"
            accessibilityLabel={
              expandProjected
                ? "Hide projected balance breakdown"
                : "Show projected balance breakdown"
            }
          >
            <View className="flex-row items-center flex-1">
              <Ionicons
                name={expandProjected ? "chevron-down" : "chevron-forward"}
                size={14}
                color={theme.mutedForeground}
              />
              <Text className="ml-1 text-label font-semibold uppercase tracking-wider" style={{ color: theme.mutedForeground }}>
                Remaining balance · {prettyDate(scenario.horizon_date)}
              </Text>
            </View>
            <Text className="text-body font-semibold" style={{ color: theme.foreground }}>
              {formatAmount(adjustedNetEnd)}
            </Text>
          </Pressable>

          {expandProjected && (() => {
            // v16.0.8 — show ALL accounts, not just affected ones
            const allAccounts = baseline;
            const availRows = allAccounts.filter(
              (a) => a.type !== "credit_card" || a.balance < 0,
            );
            const owedRows = allAccounts.filter(
              (a) => a.type === "credit_card" && a.balance > 0,
            );
            const renderRow = (a: typeof allAccounts[number], idx: number, isOwed: boolean) => {
              const startVal = simulation.trajectory[0]?.byAccount[a.id] ?? a.balance;
              const endVal = simulation.endBalances[a.id] ?? a.balance;
              const accountDelta = endVal - startVal;
              const isGood = a.type === "credit_card" ? accountDelta < 0 : accountDelta >= 0;
              const rowDeltaColor = accountDelta === 0
                ? theme.mutedForeground
                : isGood
                  ? theme.success
                  : theme.danger;
              const zebra = idx % 2 === 1
                ? { backgroundColor: tint(theme.border, 0.2) }
                : undefined;
              return (
                <View
                  key={a.id}
                  className="flex-row items-center py-2 px-2 -mx-2 rounded-control"
                  style={{ opacity: recomputing ? 0.55 : 1, ...zebra }}
                >
                  <View className="flex-1">
                    <Text className="text-body font-semibold" style={{ color: theme.foreground }} numberOfLines={1}>
                      {a.label}
                    </Text>
                    <Text className="text-label mt-0.5" style={{ color: rowDeltaColor }}>
                      {accountDelta >= 0 ? "+" : ""}{formatAmount(Math.round(accountDelta))}
                    </Text>
                  </View>
                  <View className="items-end">
                    <Text className="text-body font-semibold" style={{ color: theme.foreground }}>
                      {formatAmount(endVal)}
                    </Text>
                  </View>
                </View>
              );
            };

            return (
              <View
                className="mt-1 pl-3"
                style={{ borderLeftWidth: 2, borderLeftColor: theme.border, opacity: recomputing ? 0.55 : 1 }}
              >
                {availRows.length > 0 && (
                  <View className="mt-1 mb-2">
                    <View className="flex-row items-center justify-between mb-1">
                      <Text
                        className="text-label font-semibold uppercase tracking-wider"
                        style={{ color: theme.success }}
                      >
                        Money available
                      </Text>
                      <Text className="text-label font-bold" style={{ color: theme.success }}>
                        {formatAmount(availRows.reduce((s, a) => {
                          const endVal = simulation.endBalances[a.id] ?? a.balance;
                          return s + (a.type === "credit_card" ? -endVal : endVal);
                        }, 0))}
                      </Text>
                    </View>
                    {availRows.map((a, i) => renderRow(a, i, false))}
                  </View>
                )}
                {owedRows.length > 0 && (
                  <View
                    className={availRows.length > 0 ? "pt-3 border-t border-border" : undefined}
                  >
                    <View className="flex-row items-center justify-between mb-1">
                      <Text
                        className="text-label font-semibold uppercase tracking-wider"
                        style={{ color: theme.danger }}
                      >
                        Money owed · Credit cards
                      </Text>
                      <Text className="text-label font-bold" style={{ color: theme.danger }}>
                        {formatAmount(owedRows.reduce((s, a) => s + (simulation.endBalances[a.id] ?? a.balance), 0))}
                      </Text>
                    </View>
                    {owedRows.map((a, i) => renderRow(a, i, true))}
                  </View>
                )}
              </View>
            );
          })()}
        </Card>


        {/* Stale entries card */}
        {entries.stale.length > 0 && (
          <Card className="mx-4 mt-5">
            <View className="flex-row items-center mb-2">
              <Ionicons name="alert-circle-outline" size={18} color={theme.warning} />
              <Text
                className="ml-2 text-body font-semibold"
                style={{ color: theme.foreground }}
              >
                {entries.stale.length} planned {entries.stale.length === 1 ? "entry" : "entries"} may have passed
              </Text>
            </View>
            <Text className="text-label mb-3" style={{ color: theme.mutedForeground }}>
              These were planned for dates that have already gone by. Pick what
              happened for each one.
            </Text>
            {entries.stale.map((e) => (
              <Pressable
                key={e.id}
                onPress={() => setStaleSheetEntry(e)}
                className="flex-row items-center py-2 border-t border-border"
                accessibilityRole="button"
                accessibilityLabel={`Resolve stale entry ${e.description ?? e.merchant_name ?? "entry"}`}
              >
                <View className="flex-1">
                  <Text className="text-body font-semibold" style={{ color: theme.foreground }} numberOfLines={1}>
                    {e.description || e.merchant_name || (e.category_id && categoryNameMap[e.category_id]) || "Planned entry"}
                  </Text>
                  <Text className="text-label mt-0.5" style={{ color: theme.mutedForeground }}>
                    Was due {prettyDate(e.date)}
                  </Text>
                </View>
                <Text
                  className="text-body font-bold mx-2"
                  style={{ color: e.direction === "out" ? theme.danger : theme.success }}
                >
                  {e.direction === "out" ? "−" : "+"}
                  {formatAmount(e.amount)}
                </Text>
                <Ionicons name="chevron-forward" size={14} color={theme.mutedForeground} />
              </Pressable>
            ))}
          </Card>
        )}

        {/* Planned entries: one list by date (Dec 2026 redesign). Unticked rows stay, greyed. */}
        <View className="mx-4 mt-5 mb-2 flex-row items-center justify-between">
          <Text className="text-label font-semibold uppercase tracking-wider" style={{ color: theme.mutedForeground }}>
            Planned{timelineEntries.length > 0 ? ` · ${timelineEntries.length}` : ""}
          </Text>
          {planned.length > 0 && (
            <Text className="text-label font-semibold" style={{ color: theme.mutedForeground, fontVariant: ["tabular-nums"] }}>
              <Text className="text-label font-semibold" style={{ color: theme.success }}>+{formatShortAmount(incomingTotal)}</Text>
              {"  "}−{formatShortAmount(outgoingTotal)}
            </Text>
          )}
        </View>
        {timelineEntries.length === 0 ? (
          <Card className="mx-4 items-center py-6">
            <View
              className="w-12 h-12 rounded-full items-center justify-center mb-3"
              style={{ backgroundColor: theme.alpha("primary", 0.1) }}
            >
              <Ionicons name="calendar-outline" size={22} color={theme.primary} />
            </View>
            <Text className="text-body font-semibold text-center" style={{ color: theme.foreground }}>
              Nothing planned yet
            </Text>
            <Text className="text-label text-center mt-1.5 px-4" style={{ color: theme.mutedForeground }}>
              Add money you expect to come in or go out before {prettyDate(scenario.horizon_date)}, or fill in your reminders, card bills, EMIs and salary.
            </Text>
            <Pressable
              onPress={handleReseed}
              className="mt-4 rounded-pill border border-border px-4 justify-center"
              style={{ height: 36 }}
              accessibilityRole="button"
            >
              <Text className="text-meta font-semibold" style={{ color: theme.primary }}>Fill in from reminders</Text>
            </Pressable>
          </Card>
        ) : (
          <Card className="mx-4 py-1">
            <PlannedTimeline
              entries={timelineEntries}
              balanceAfter={balanceAfter}
              accounts={accounts}
              personMap={hisaabPersonMap}
              categoryNames={categoryNameMap}
              onTap={(e) => router.push({ pathname: "/simulator/[id]/entry", params: { id, entryId: e.id } })}
              onLongPress={handleEntryLongPress}
              onToggle={handleToggleEntry}
            />
            <Text className="text-label py-2" style={{ color: theme.mutedForeground }}>
              Untick to leave one out. Hold for duplicate or delete.
            </Text>
          </Card>
        )}

        {/* Already happened: closed by default, so linked entries don't lengthen the page. */}
        {entries.fulfilled.length > 0 && (
          <View className="mt-4">
            <Card className="mx-4 mb-2">
              <Pressable
                onPress={() => setExpandFulfilled((v) => !v)}
                accessibilityRole="button"
                accessibilityState={{ expanded: expandFulfilled }}
                accessibilityLabel={expandFulfilled ? "Hide entries that already happened" : "Show entries that already happened"}
              >
                <View className="flex-row items-center justify-between">
                  <Text className="text-label font-semibold uppercase tracking-wider" style={{ color: theme.mutedForeground }}>
                    Already happened · {entries.fulfilled.length}
                  </Text>
                  <Chevron open={expandFulfilled} size={14} color={theme.mutedForeground} />
                </View>
                {fulfilledSummary && (["out", "in"] as const).map((direction) => {
                  const totals = direction === "out" ? fulfilledSummary.moneyOut : fulfilledSummary.moneyIn;
                  if (totals.count === 0) return null;
                  return (
                    <View key={direction} className="mt-2 pt-2 border-t border-border">
                      <View className="flex-row items-center justify-between">
                        <Text className="text-body font-semibold" style={{ color: theme.foreground }}>
                          {direction === "out" ? "Money out" : "Money in"}
                        </Text>
                        <VarianceTag variance={totals.variance} direction={direction} />
                      </View>
                      <Text className="text-label mt-0.5" style={{ color: theme.mutedForeground }}>
                        Planned {formatAmount(totals.planned)} · Actual {formatAmount(totals.actual)}
                      </Text>
                    </View>
                  );
                })}
              </Pressable>
            </Card>
            {expandFulfilled && entries.fulfilled.map((e) => {
              const isExpanded = expandedFulfilledId === e.id;
              const details = fulfillmentDetails[e.id];
              // The summary already knows each entry's actual, so a row shows its variance without being opened.
              const actualTotal = details
                ? details.reduce((s, f) => s + f.amount, 0)
                : fulfilledSummary?.entries.find((item) => item.entryId === e.id)?.actual ?? null;
              const entryVariance = actualTotal !== null ? actualTotal - e.amount : null;
              return (
                <View key={e.id}>
                  <Pressable
                    onPress={async () => {
                      if (isExpanded) {
                        setExpandedFulfilledId(null);
                      } else {
                        setExpandedFulfilledId(e.id);
                        if (!fulfillmentDetails[e.id]) {
                          const d = await getEntryFulfillments(e.id);
                          setFulfillmentDetails((prev) => ({ ...prev, [e.id]: d }));
                        }
                      }
                    }}
                    onLongPress={() => handleEntryLongPress(e)}
                    className="flex-row items-center mx-4 py-2.5 px-3 rounded-card mb-1"
                    style={{
                      backgroundColor: theme.card,
                      borderWidth: 1,
                      borderColor: isExpanded ? theme.alpha("primary", 0.33) : theme.border,
                      opacity: isExpanded ? 1 : 0.75,
                    }}
                    accessibilityRole="button"
                  >
                    <Ionicons name="checkmark-circle" size={16} color={theme.success} />
                    <View className="flex-1 ml-2">
                      <Text className="text-meta" style={{ color: theme.foreground }} numberOfLines={1}>
                        {e.description || e.merchant_name || (e.category_id && categoryNameMap[e.category_id]) || "Planned entry"}
                      </Text>
                      <View className="flex-row items-center mt-0.5">
                        <Text className="text-label" style={{ color: theme.mutedForeground }}>
                          Planned: {formatAmount(e.amount)}
                        </Text>
                        {/* No actual means nothing is linked, which says nothing about the plan. */}
                        {entryVariance !== null && !!actualTotal && (
                          <View className="ml-2">
                            <VarianceTag variance={entryVariance} direction={e.direction} />
                          </View>
                        )}
                      </View>
                    </View>
                    {actualTotal !== null ? (
                      <Text className="text-body font-semibold mr-1" style={{ color: theme.foreground }}>
                        {formatAmount(actualTotal)}
                      </Text>
                    ) : (
                      <Text className="text-body font-semibold mr-1" style={{ color: theme.foreground }}>
                        {formatAmount(e.amount)}
                      </Text>
                    )}
                    <Ionicons name={isExpanded ? "chevron-down" : "chevron-forward"} size={14} color={theme.mutedForeground} />
                  </Pressable>

                  {/* Inline expansion: linked transactions + link more */}
                  {isExpanded && (
                    <View className="mx-4 ml-10 mb-2">
                      {details && details.length > 0 ? details.map((f) => (
                        <Pressable
                          key={f.id}
                          onPress={() => router.push({ pathname: "/expense/[id]", params: { id: f.expense_id } })}
                          className="flex-row items-center py-2 px-2 rounded-control mb-1"
                          style={{ backgroundColor: theme.card, borderWidth: 0.5, borderColor: theme.border }}
                        >
                          <Ionicons name="receipt-outline" size={14} color={theme.mutedForeground} />
                          <View className="flex-1 ml-2">
                            <Text className="text-label" style={{ color: theme.foreground }} numberOfLines={1}>
                              {f.merchant_name || f.description || "Transaction"}
                            </Text>
                            <Text className="text-label" style={{ color: theme.mutedForeground }}>
                              {prettyDate(f.date)}
                            </Text>
                          </View>
                          <Text className="text-label font-semibold" style={{ color: theme.foreground }}>
                            {formatAmount(f.amount)}
                          </Text>
                          {/*
                            Unlink lives on the row rather than as one action for the whole
                            entry, because several transactions can fulfil one planned entry
                            and the wrong one is what you want to remove. Taking the last one
                            off un-fulfils the entry, which is handled in the service.
                          */}
                          <Pressable
                            onPress={() => handleUnlinkFulfillment(e.id, f.expense_id)}
                            hitSlop={10}
                            className="ml-2 p-1"
                            accessibilityRole="button"
                            accessibilityLabel={`Unlink ${f.merchant_name || f.description || "this transaction"}`}
                          >
                            <Ionicons name="close-circle-outline" size={16} color={theme.mutedForeground} />
                          </Pressable>
                          <Ionicons name="chevron-forward" size={12} color={theme.mutedForeground} style={{ marginLeft: 4 }} />
                        </Pressable>
                      )) : (
                        <Text className="text-label py-2" style={{ color: theme.mutedForeground }}>
                          No transactions linked yet.
                        </Text>
                      )}
                      <Pressable
                        onPress={() => setStaleSheetEntry(e)}
                        className="flex-row items-center justify-center py-2 mt-1 rounded-control"
                        style={{ borderWidth: 1, borderColor: theme.alpha("primary", 0.27), borderStyle: "dashed" }}
                      >
                        <Ionicons name="add-circle-outline" size={14} color={theme.primary} />
                        <Text className="text-label font-medium ml-1" style={{ color: theme.primary }}>
                          {details && details.length > 0 ? "Link more transactions" : "Link transactions"}
                        </Text>
                      </Pressable>
                    </View>
                  )}
                </View>
              );
            })}
          </View>
        )}
      </ScrollView>

      {/* v16.0.5 — hide FAB while any sheet/modal is open. Android's elevation
          renders the FAB above transparent modals, which was making the "+"
          button visible through the bottom edge of the Add-Entry sheet. */}
      {staleSheetEntry === null && !renameVisible
        && !horizonPickerVisible && !menuVisible && !hisaabSheetVisible && (
        <FAB
          icon="add"
          label="Entry"
          onPress={() => {
            router.push({
              pathname: "/simulator/[id]/entry",
              params: { id }
            });
          }}
        />
      )}

      <StaleEntryResolveSheet
        visible={staleSheetEntry !== null}
        entry={staleSheetEntry}
        userId={DEFAULT_USER_ID}
        onReschedule={handleReschedule}
        onLinkFulfillment={handleFulfill}
        onRemove={handleDismissStale}
        onClose={() => setStaleSheetEntry(null)}
      />

      <HisaabInclusionSheet
        visible={hisaabSheetVisible}
        scenarioId={scenario.id}
        userId={DEFAULT_USER_ID}
        onSaved={() => load(true)}
        onClose={() => setHisaabSheetVisible(false)}
      />

      {/* Rename */}
      <RenameScenarioModal
        visible={renameVisible}
        initialName={scenario.name}
        onSave={async (newName) => {
          await updateScenario(scenario.id, { name: newName });
          setRenameVisible(false);
          await load(true);
        }}
        onClose={() => setRenameVisible(false)}
      />

      {/* Horizon date picker */}
      <CalendarModal
        visible={horizonPickerVisible}
        onClose={() => setHorizonPickerVisible(false)}
        value={scenario.horizon_date}
        onChange={async (d) => {
          setHorizonPickerVisible(false);
          await updateScenario(scenario.id, { horizon_date: d });
          await load(true);
        }}
        minimumDate={new Date()}
        maximumDate={null}
      />

      {/* Menu */}
      <Sheet visible={menuVisible} onClose={() => setMenuVisible(false)}>
        <View className="pb-2">
            <MenuItem icon="calendar-outline" label="Change date" onPress={() => { setMenuVisible(false); setHorizonPickerVisible(true); }} />
            <MenuItem icon="pencil-outline" label="Rename" onPress={() => { setMenuVisible(false); setRenameVisible(true); }} />
            <MenuItem icon="refresh-outline" label="Refresh from reminders" onPress={handleReseed} />
            {/* v16.0.5 — isDefault guard dropped. The v16.0.0 auto-created
                default scenario is now removable; there's no auto-seed
                to re-create it. */}
            <MenuItem icon="checkmark-circle-outline" label="Mark done" onPress={handleArchive} />
            <MenuItem icon="trash-outline" label="Delete scenario" danger onPress={handleDeleteScenario} />
        </View>
      </Sheet>
    </ScreenContainer>
  );
}

// ═══════════════════════════════════════════════════════════════════════
// Helpers (inline)
// ═══════════════════════════════════════════════════════════════════════

function MenuItem({
  icon,
  label,
  onPress,
  danger,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  onPress: () => void;
  danger?: boolean;
}) {
  const { colors, colorScheme } = useColorScheme();
  const theme = useTheme();
  return (
    <Pressable onPress={onPress} className="flex-row items-center px-5 py-3">
      <Ionicons name={icon} size={18} color={danger ? theme.danger : theme.mutedForeground} />
      <Text
        className="ml-3 text-meta"
        style={{ color: danger ? theme.danger : theme.foreground }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

function RenameScenarioModal({
  visible,
  initialName,
  onSave,
  onClose,
}: {
  visible: boolean;
  initialName: string;
  onSave: (name: string) => void;
  onClose: () => void;
}) {
  const { colors } = useColorScheme();
  const theme = useTheme();
  const [name, setName] = useState(initialName);
  useEffect(() => {
    if (visible) setName(initialName);
  }, [visible, initialName]);
  if (!visible) return null;
  return (
    <Modal transparent animationType="fade" visible onRequestClose={onClose}>
      <Pressable
        className="flex-1 bg-black/40 items-center justify-center px-6"
        onPress={onClose}
      >
        <Pressable
          onPress={(e) => e.stopPropagation()}
          style={{
            backgroundColor: theme.card,
            borderRadius: 16,
            padding: 20,
            width: "100%",
            maxWidth: 400,
          }}
        >
          <Text className="text-body font-bold mb-2" style={{ color: theme.foreground }}>
            Rename scenario
          </Text>
          <TextInput
            value={name}
            onChangeText={setName}
            className="border border-border rounded-control px-3 py-2.5 text-meta"
            style={{ color: theme.foreground }}
            autoFocus
          />
          <View className="flex-row mt-3 gap-3">
            <Pressable
              onPress={onClose}
              className="flex-1 py-2.5 rounded-control items-center"
              style={{ backgroundColor: theme.card, borderWidth: 1, borderColor: theme.border }}
            >
              <Text className="text-meta" style={{ color: theme.mutedForeground }}>
                Cancel
              </Text>
            </Pressable>
            <Pressable
              onPress={() => onSave(name.trim())}
              disabled={!name.trim()}
              className="flex-1 py-2.5 rounded-control items-center"
              style={{ backgroundColor: theme.primary, opacity: name.trim() ? 1 : 0.5 }}
            >
              <Text className="text-body font-semibold text-primary-foreground">Save</Text>
            </Pressable>
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

/** Over, under or on plan. Spending more than planned is bad; receiving more than planned is good. */
function VarianceTag({ variance, direction }: { variance: number; direction: "in" | "out" }) {
  const theme = useTheme();
  const { colors } = useColorScheme();
  const onPlan = Math.abs(variance) < 0.005;
  const over = variance > 0;
  const good = direction === "in" ? over : !over;
  const color = onPlan ? theme.mutedForeground : good ? theme.success : theme.danger;
  return (
    <View className="px-1.5 py-0.5 rounded" style={{ backgroundColor: tint(color, 0.1) }}>
      <Text className="text-label font-bold" style={{ color }}>
        {onPlan ? "On plan" : `${formatAmount(Math.abs(variance))} ${over ? "over" : "under"}`}
      </Text>
    </View>
  );
}
