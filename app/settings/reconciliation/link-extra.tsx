import Ionicons from "@expo/vector-icons/Ionicons";

import { useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, FlatList, Pressable, TextInput, View } from "react-native";
import { ScreenContainer, Text } from "@/components/ui";
import { useColorScheme } from "@/hooks/use-color-scheme";
import {
  getItemsEnriched,
  updateItem,
  deleteItem,
  type ReconciliationItemEnriched,
} from "@/services/reconciliation/reconciliation-crud";
import { GROUP_TOLERANCE, matchLinesToEntries, signedLine } from "@/services/reconciliation/match-groups";
import { useAlert } from "@/hooks/use-alert";
import { useTheme } from "@/hooks/use-theme";
import { todayIso } from "@/utils/local-date";
import { LoadingState } from "@/components/ui";
import { tint } from "@/constants/brand";

// mode="find_missing" — initiated from Extra tab: show unmatched statement rows to pair with
// mode="find_extra"   — initiated from Missing tab: show extra Arth entries to pair with

function amountStr(n: number): string {
  return "₹" + n.toLocaleString("en-IN", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}

export default function LinkExtraScreen() {
  // item_ids: several Extra entries picked together (long-press on Extra) - tick statement lines for them.
  const { mode, session_id, item_id, item_ids, date, amount } = useLocalSearchParams<{
    mode: "find_missing" | "find_extra";
    session_id: string;
    item_id: string;
    item_ids?: string;
    date: string;
    amount: string;
  }>();
  const router = useRouter();
  const { colors } = useColorScheme();
  const theme = useTheme();

  const [query, setQuery] = useState("");
  const [candidates, setCandidates] = useState<ReconciliationItemEnriched[]>([]);
  const [initiating, setInitiating] = useState<ReconciliationItemEnriched | null>(null);
  const [loading, setLoading] = useState(true);
  const [linking, setLinking] = useState(false);
  const alert = useAlert();
  const extraIds = useMemo(() => (item_ids ? item_ids.split(",").filter(Boolean) : [item_id].filter(Boolean)), [item_ids, item_id]);
  /** Tick mode (find_missing): several statement lines for the entry or entries. */
  const [ticking, setTicking] = useState(mode === "find_missing" && extraIds.length > 1);
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [extras, setExtras] = useState<ReconciliationItemEnriched[]>([]);

  useEffect(() => {
    if (!session_id || !item_id) return;
    (async () => {
      const all = await getItemsEnriched(session_id);
      const init = all.find((i) => i.id === item_id) ?? null;
      setInitiating(init);
      setExtras(all.filter((i) => extraIds.includes(i.id)));

      const pivotDate = new Date(date ?? todayIso()).getTime();

      if (mode === "find_missing") {
        // Show unmatched statement rows, sorted by date proximity to the Extra item
        const pool = all
          .filter((i) => i.status === "unmatched")
          .sort((a, b) =>
            Math.abs(new Date(a.stmt_date).getTime() - pivotDate) -
            Math.abs(new Date(b.stmt_date).getTime() - pivotDate),
          );
        setCandidates(pool);
      } else {
        // Show extra Arth entries, sorted by date proximity to the Missing item
        const pool = all
          .filter((i) => i.status === "added")
          .sort((a, b) => {
            const da = new Date(a.arth_date ?? a.stmt_date).getTime();
            const db2 = new Date(b.arth_date ?? b.stmt_date).getTime();
            return Math.abs(da - pivotDate) - Math.abs(db2 - pivotDate);
          });
        setCandidates(pool);
      }
      setLoading(false);
    })();
  }, [session_id, item_id, mode, date, extraIds]);

  const handlePick = useCallback(async (picked: ReconciliationItemEnriched) => {
    if (ticking) {
      setTicked((prev) => {
        const next = new Set(prev);
        if (next.has(picked.id)) next.delete(picked.id); else next.add(picked.id);
        return next;
      });
      return;
    }
    if (!initiating || linking) return;
    setLinking(true);
    try {
      // Determine which is Missing and which is Extra regardless of direction
      const missingItem = mode === "find_missing" ? picked : initiating;
      const extraItem  = mode === "find_missing" ? initiating : picked;

      // 1. Wire the Arth IDs from the Extra placeholder onto the Missing statement row
      await updateItem(missingItem.id, {
        matched_expense_id: extraItem.matched_expense_id,
        matched_transfer_id: extraItem.matched_transfer_id,
        match_confidence: "manual",
        status: "matched",
      });

      // 2. Remove the Extra placeholder — it has been resolved
      await deleteItem(extraItem.id);

      router.back();
    } finally {
      setLinking(false);
    }
  }, [initiating, linking, mode, router, ticking]);

  // The entries' total against the ticked lines', both signed.
  const target = Math.round(extras.reduce((t, e) => t + signedLine(e.arth_amount ?? e.stmt_amount, e.stmt_direction), 0) * 100) / 100;
  const tickedLines = candidates.filter((c) => ticked.has(c.id));
  const pickedTotal = Math.round(tickedLines.reduce((t, l) => t + signedLine(l.stmt_amount, l.stmt_direction), 0) * 100) / 100;
  const gap = Math.round((target - pickedTotal) * 100) / 100;
  const addsUp = tickedLines.length > 0 && Math.abs(gap) <= GROUP_TOLERANCE;

  const handleMatchTicked = useCallback(async () => {
    if (!session_id || linking || !addsUp) return;
    setLinking(true);
    try {
      await matchLinesToEntries({
        sessionId: session_id,
        lineIds: tickedLines.map((l) => l.id),
        entries: extras.map((e) => (e.matched_expense_id ? { kind: "expense" as const, id: e.matched_expense_id } : { kind: "transfer" as const, id: e.matched_transfer_id! })),
      });
      router.back();
    } catch (e) {
      alert("Couldn't match", e instanceof Error ? e.message : "Please try again.");
    } finally {
      setLinking(false);
    }
  }, [session_id, linking, addsUp, tickedLines, extras, router, alert]);

  const q = query.trim().toLowerCase();

  const filtered = q
    ? candidates.filter((c) => {
        if (mode === "find_missing") {
          return (
            (c.stmt_narration?.toLowerCase().includes(q) ?? false) ||
            String(c.stmt_amount).includes(q)
          );
        } else {
          return (
            (c.arth_description?.toLowerCase().includes(q) ?? false) ||
            (c.arth_account?.toLowerCase().includes(q) ?? false) ||
            (c.arth_category?.toLowerCase().includes(q) ?? false) ||
            String(c.arth_amount ?? c.stmt_amount).includes(q)
          );
        }
      })
    : candidates;

  const renderCandidate = ({ item }: { item: ReconciliationItemEnriched }) => {
    const stmtAmt = parseFloat(amount ?? "0");

    if (mode === "find_missing") {
      // Show the statement row
      const diff = Math.abs(item.stmt_amount - stmtAmt);
      return (
        <Pressable
          onPress={() => handlePick(item)}
          // Always set: if it went away once ticking starts, React Native treats the release of that
          // same long press as a tap, and the tap unticks the row just ticked.
          onLongPress={() => {
            if (ticking) handlePick(item);
            else { setTicking(true); setTicked(new Set([item.id])); }
          }}
          delayLongPress={350}
          className="flex-row items-center py-3.5 border-b border-border"
          accessibilityRole={ticking ? "checkbox" : "button"}
          accessibilityState={ticking ? { checked: ticked.has(item.id) } : undefined}
        >
          {ticking && (
            <View
              className="w-[22px] h-[22px] rounded-control items-center justify-center mr-3"
              style={ticked.has(item.id) ? { backgroundColor: theme.primary } : { borderWidth: 1.5, borderColor: theme.faintForeground }}
            >
              {ticked.has(item.id) && <Ionicons name="checkmark" size={15} color="#fff" />}
            </View>
          )}
          <View className="flex-1">
            <Text className="text-body font-medium text-foreground" numberOfLines={1}>
              {item.stmt_narration || "(no narration)"}
            </Text>
            <Text className="text-label text-muted-foreground mt-0.5">
              {formatDate(item.stmt_date)} · {item.stmt_direction === "debit" ? "−" : "+"}{amountStr(item.stmt_amount)}
              {diff > 0 && diff <= 10 && ` · ₹${diff.toFixed(2)} diff`}
            </Text>
          </View>
          {ticking ? null : linking ? (
            <ActivityIndicator size="small" />
          ) : (
            <Ionicons name="git-merge-outline" size={18} color={theme.primary} />
          )}
        </Pressable>
      );
    } else {
      // Show the Extra Arth entry
      const arthAmt = item.arth_amount ?? item.stmt_amount;
      const diff = Math.abs(arthAmt - stmtAmt);
      const meta: string[] = [];
      if (item.arth_account) meta.push(item.arth_account);
      if (item.arth_category) meta.push(item.arth_category);
      return (
        <Pressable
          onPress={() => handlePick(item)}
          className="flex-row items-center py-3.5 border-b border-border"
        >
          <View className="flex-1">
            <View className="flex-row items-center">
              <Text className="text-body font-medium text-foreground flex-1" numberOfLines={1}>
                {item.arth_description || "(no description)"}
              </Text>
              <View className="ml-2 px-2 py-0.5 rounded-full" style={{ backgroundColor: "#F59E0B22" }}>
                <Text className="text-label font-semibold uppercase" style={{ color: theme.warning }}>
                  {item.matched_transfer_id ? "Transfer" : "Expense"}
                </Text>
              </View>
            </View>
            <Text className="text-label text-muted-foreground mt-0.5">
              {item.arth_date ? formatDate(item.arth_date) : ""} · {amountStr(arthAmt)}
              {diff > 0 && diff <= 10 && ` · ₹${diff.toFixed(2)} diff`}
            </Text>
            {meta.length > 0 && (
              <Text className="text-label text-faint-foreground mt-0.5" numberOfLines={1}>
                {meta.join(" · ")}
              </Text>
            )}
          </View>
          {linking ? (
            <ActivityIndicator size="small" />
          ) : (
            <Ionicons name="git-merge-outline" size={18} color={theme.primary} />
          )}
        </Pressable>
      );
    }
  };

  const headerText = mode === "find_missing" && extras.length > 1
    ? `${extras.length} Arth entries, ${target < 0 ? "−" : "+"}${amountStr(Math.abs(target))}. Tick the statement lines that make them up.`
    : mode === "find_missing"
    ? `Arth entry: ${amount ? (initiating?.stmt_direction === "debit" ? "−" : "+") + amountStr(parseFloat(amount)) : ""} on ${date ? formatDate(date) : ""}. ${ticking ? "Tick the statement lines that make it up." : "Tap the matching statement row, or long-press to pick several."}`
    : `Statement: ${amount ? amountStr(parseFloat(amount)) : ""} on ${date ? formatDate(date) : ""}. Pick the matching Arth entry.`;

  const searchPlaceholder = mode === "find_missing"
    ? "Search by narration or amount…"
    : "Search by description, account, or amount…";

  return (
    <ScreenContainer padTop={false}>
      <View className="px-4 pt-3 pb-2">
        <Text className="text-label text-muted-foreground mb-3">
          {headerText}
        </Text>
        <View
          className="flex-row items-center rounded-card px-3 py-2.5"
          style={{ backgroundColor: tint(theme.border, 0.33) }}
        >
          <Ionicons name="search-outline" size={16} color={theme.mutedForeground} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder={searchPlaceholder}
            placeholderTextColor={theme.mutedForeground}
            className="flex-1 ml-2 text-meta text-foreground"
            autoCapitalize="none"
            autoCorrect={false}
          />
        </View>
      </View>

      {loading ? (
        <LoadingState />
      ) : (
        <FlatList
          initialNumToRender={12}
          maxToRenderPerBatch={10}
          windowSize={7}
          data={filtered}
          keyExtractor={(item) => item.id}
          renderItem={renderCandidate}
          contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: ticking ? 120 : 40 }}
          ListEmptyComponent={
            <View className="items-center py-12">
              <Text className="text-meta text-muted-foreground">
                {query
                  ? `No results for "${query}"`
                  : mode === "find_missing"
                    ? "No unmatched statement rows found."
                    : "No extra Arth entries found."}
              </Text>
            </View>
          }
        />
      )}
      {ticking && (
        <View
          className="absolute bottom-6 left-4 right-4 rounded-card px-4 py-3 flex-row items-center border"
          // Always solid: a tinted background let the list show through behind the totals.
          // "Adds up" is carried by the green border and label instead.
          style={{ backgroundColor: theme.card, borderColor: addsUp ? theme.success : theme.border }}
        >
          <View className="flex-1">
            <Text className="text-label font-semibold" style={{ color: addsUp ? theme.success : theme.mutedForeground }}>
              {tickedLines.length === 0 ? "Tick lines" : addsUp ? "Adds up" : `${amountStr(Math.abs(gap))} ${Math.abs(pickedTotal) > Math.abs(target) ? "over" : "to go"}`}
            </Text>
            <Text className="text-body font-bold text-foreground">
              Picked {pickedTotal < 0 ? "−" : pickedTotal > 0 ? "+" : ""}{amountStr(Math.abs(pickedTotal))} of {target < 0 ? "−" : "+"}{amountStr(Math.abs(target))}
            </Text>
          </View>
          <Pressable
            onPress={handleMatchTicked}
            disabled={!addsUp || linking}
            className="px-5 py-3 rounded-pill"
            style={{ backgroundColor: addsUp ? theme.success : theme.alpha("primary", 0.12) }}
            accessibilityRole="button"
          >
            {linking ? <ActivityIndicator size="small" color={theme.primaryForeground} /> : (
              <Text className="text-body font-semibold" style={{ color: addsUp ? theme.primaryForeground : theme.mutedForeground }}>
                {addsUp || tickedLines.length === 0 ? "Match" : `${amountStr(Math.abs(gap))} apart`}
              </Text>
            )}
          </Pressable>
        </View>
      )}
    </ScreenContainer>
  );
}
