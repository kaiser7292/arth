import Ionicons from "@expo/vector-icons/Ionicons";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, FlatList, Pressable, TextInput, View } from "react-native";
import { ListSeparator, ScreenContainer, Text } from "@/components/ui";
import { useColorScheme } from "@/hooks/use-color-scheme";
import { getDatabase } from "@/database";
import { updateItem } from "@/services/reconciliation/reconciliation-crud";
import { GROUP_TOLERANCE, GroupMismatchError, matchLinesToEntries, signedLine } from "@/services/reconciliation/match-groups";
import { statementRowHints } from "@/services/ai/tasks/statement-rows";
import { useAlert } from "@/hooks/use-alert";
import { useTheme } from "@/hooks/use-theme";
import { todayIso } from "@/utils/local-date";
import { LoadingState } from "@/components/ui";
import { tint } from "@/constants/brand";

interface ArthEntry {
  id: string;
  kind: "expense" | "transfer";
  date: string;
  amount: number;
  description: string;
  direction: "debit" | "credit";
  account: string | null;
  category: string | null;
  merchant: string | null;
  /** Signed for the reconciled account: money in +, money out −. */
  signed: number;
  /** In this statement's days but not on it (the Extra tab). */
  extra?: boolean;
}

function amountStr(n: number): string {
  return "₹" + n.toLocaleString("en-IN", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}

function scoreEntry(
  entry: { amount: number; date: string; direction: "debit" | "credit"; description: string; merchant: string | null },
  stmtAmount: number,
  stmtDate: string,
  stmtDirection: "debit" | "credit",
  stmtNarration: string,
): number {
  let score = 0;

  // Amount similarity (strongest signal)
  const amtDiff = Math.abs(entry.amount - stmtAmount);
  if (amtDiff === 0) score += 30;
  else if (amtDiff <= 1) score += 20;
  else if (amtDiff <= 10) score += 10;
  else if (amtDiff <= 50) score += 3;

  // Date proximity
  const daysDiff = Math.abs(new Date(entry.date).getTime() - new Date(stmtDate).getTime()) / 86_400_000;
  if (daysDiff < 1) score += 20;
  else if (daysDiff <= 1) score += 15;
  else if (daysDiff <= 3) score += 10;
  else if (daysDiff <= 7) score += 5;
  else if (daysDiff <= 14) score += 2;

  // Direction match
  if (entry.direction === stmtDirection) score += 10;

  // Keyword overlap between narration and description/merchant
  if (stmtNarration) {
    const words = stmtNarration.toLowerCase().split(/\W+/).filter((w) => w.length > 3);
    const haystack = `${entry.description} ${entry.merchant ?? ""}`.toLowerCase();
    for (const word of words) {
      if (haystack.includes(word)) score += 5;
    }
  }

  return score;
}

export default function ManualLinkScreen() {
  // item_ids: several statement lines picked together (long-press on Missing) - always tick mode.
  const { item_id, item_ids, session_id, direction, amount, date, narration } = useLocalSearchParams<{
    item_id?: string;
    item_ids?: string;
    session_id: string;
    direction: string;
    amount: string;
    date: string;
    narration: string;
  }>();
  const router = useRouter();
  const { colors } = useColorScheme();
  const theme = useTheme();

  const [query, setQuery] = useState("");
  const [entries, setEntries] = useState<ArthEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [linking, setLinking] = useState(false);
  const alert = useAlert();
  const lineIds = useMemo(() => (item_ids ? item_ids.split(",").filter(Boolean) : item_id ? [item_id] : []), [item_ids, item_id]);
  /** Tick mode: several entries for the line(s). On from the start for several lines; a long-press starts it for one. */
  const [ticking, setTicking] = useState(lineIds.length > 1);
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  /** The statement side's total, signed. */
  const [target, setTarget] = useState<number | null>(null);

  const loadEntries = useCallback(async () => {
    const db = getDatabase();
    const dir = direction as "debit" | "credit";
    const session = session_id
      ? await db.getFirstAsync<{ account_id: string }>("SELECT account_id FROM reconciliation_sessions WHERE id = ?", [session_id])
      : null;
    const accountId = session?.account_id ?? null;
    const lineRows = lineIds.length
      ? await db.getAllAsync<{ stmt_amount: number; stmt_direction: "debit" | "credit" }>(
          `SELECT stmt_amount, stmt_direction FROM reconciliation_items WHERE id IN (${lineIds.map(() => "?").join(",")})`,
          lineIds,
        )
      : [];
    setTarget(Math.round(lineRows.reduce((t, l) => t + signedLine(l.stmt_amount, l.stmt_direction), 0) * 100) / 100);
    const extraRows = session_id
      ? await db.getAllAsync<{ matched_expense_id: string | null; matched_transfer_id: string | null }>(
          "SELECT matched_expense_id, matched_transfer_id FROM reconciliation_items WHERE session_id = ? AND status = 'added' AND deleted_at IS NULL",
          [session_id],
        )
      : [];
    const extraIds = new Set(extraRows.map((r) => r.matched_expense_id ?? r.matched_transfer_id));
    // The payee the device AI read from the line ranks entries that name it first.
    let payee: string | null = null;
    try {
      payee = lineIds.length === 1 ? (await statementRowHints(lineIds)).get(lineIds[0])?.payee ?? null : null;
    } catch {
      payee = null;
    }

    // Pool: expenses + transfers, ±30 days from stmt date
    const stmtDate = date ?? todayIso();
    const stmtAmount = parseFloat(amount ?? "0");
    const stmtNarration = narration ?? "";
    const windowStart = new Date(new Date(stmtDate).getTime() - 30 * 86_400_000).toISOString().slice(0, 10);
    const windowEnd = new Date(new Date(stmtDate).getTime() + 30 * 86_400_000).toISOString().slice(0, 10);

    // Show all expense types regardless of direction — manual link is the
    // fallback for when auto-match failed, which is often due to a direction
    // mismatch (e.g. a cashback credit parsed as debit in the PDF).
    const expenses = await db.getAllAsync<{
      id: string; date: string; amount: number;
      split_original_amount: number | null;
      nature: string;
      merchant_name: string | null; description: string | null;
      account_label: string | null; bank_name: string | null; account_identifier: string | null;
      category_name: string | null;
    }>(
      `SELECT e.id, e.date, e.amount, e.split_original_amount, e.nature,
              e.merchant_name, e.description,
              fa.account_label, fa.bank_name, fa.account_identifier,
              c.name AS category_name
       FROM expenses e
       LEFT JOIN financial_accounts fa ON fa.id = e.account_id
       LEFT JOIN categories c ON c.id = e.category_id
       WHERE e.nature IN ('realized', 'credit', 'ledger_adjustment')
         AND e.date BETWEEN ? AND ?
         AND e.deleted_at IS NULL AND e.status != 'rejected'
       ORDER BY (e.account_id = ?) DESC, ABS(julianday(e.date) - julianday(?)) ASC
       LIMIT 150`,
      [windowStart, windowEnd, accountId ?? "", stmtDate],
    );

    const expEntries: ArthEntry[] = expenses.map((e) => {
      const accountDisplay = e.account_label
        || (e.bank_name && e.account_identifier ? `${e.bank_name} ···${e.account_identifier.slice(-4)}` : null)
        || e.bank_name
        || null;
      return {
        id: e.id,
        kind: "expense",
        date: e.date,
        amount: e.split_original_amount && e.split_original_amount > 0
          ? e.split_original_amount : e.amount,
        description: e.merchant_name || e.description || "(no description)",
        direction: e.nature === "credit" ? "credit" : "debit",
        account: accountDisplay,
        category: e.category_name,
        merchant: e.merchant_name,
        signed: (e.nature === "credit" ? 1 : -1) * (e.split_original_amount && e.split_original_amount > 0 ? e.split_original_amount : e.amount),
        extra: extraIds.has(e.id),
      };
    });

    const transfers = await db.getAllAsync<{
      id: string; date: string; amount: number; description: string | null;
      from_account_id: string; to_account_id: string;
      from_label: string | null; from_bank: string | null; from_id: string | null;
      to_label: string | null; to_bank: string | null; to_id: string | null;
    }>(
      `SELECT t.id, t.date, t.amount, t.description, t.from_account_id, t.to_account_id,
              fa.account_label AS from_label, fa.bank_name AS from_bank, fa.account_identifier AS from_id,
              ta.account_label AS to_label, ta.bank_name AS to_bank, ta.account_identifier AS to_id
       FROM account_transfers t
       LEFT JOIN financial_accounts fa ON fa.id = t.from_account_id
       LEFT JOIN financial_accounts ta ON ta.id = t.to_account_id
       WHERE t.date BETWEEN ? AND ? AND t.deleted_at IS NULL
       ORDER BY (t.from_account_id = ? OR t.to_account_id = ?) DESC, ABS(julianday(t.date) - julianday(?)) ASC
       LIMIT 50`,
      [windowStart, windowEnd, accountId ?? "", accountId ?? "", stmtDate],
    );

    const trEntries: ArthEntry[] = transfers.map((t) => {
      const fromAcc = t.from_label || (t.from_bank && t.from_id ? `${t.from_bank} ···${t.from_id.slice(-4)}` : t.from_bank) || null;
      const toAcc = t.to_label || (t.to_bank && t.to_id ? `${t.to_bank} ···${t.to_id.slice(-4)}` : t.to_bank) || null;
      const accountDisplay = fromAcc && toAcc ? `${fromAcc} → ${toAcc}` : fromAcc || toAcc || null;
      return {
        id: t.id,
        kind: "transfer",
        date: t.date,
        amount: t.amount,
        description: t.description || "(transfer)",
        direction: accountId ? (t.from_account_id === accountId ? "debit" : "credit") : dir,
        account: accountDisplay,
        category: null,
        merchant: null,
        // The same rule as match-groups signedEntries: out only when it leaves this account.
        signed: accountId && t.from_account_id === accountId ? -t.amount : t.amount,
        extra: extraIds.has(t.id),
      };
    });

    const allEntries = [...expEntries, ...trEntries];
    const score = (e: ArthEntry) =>
      scoreEntry(e, stmtAmount, stmtDate, dir, stmtNarration) +
      (payee && `${e.description} ${e.merchant ?? ""}`.toLowerCase().includes(payee.toLowerCase()) ? 15 : 0) +
      (e.extra ? 25 : 0);
    allEntries.sort((a, b) => score(b) - score(a));
    setEntries(allEntries);
    setLoading(false);
  }, [direction, amount, date, narration, session_id, lineIds]);

  useEffect(() => { loadEntries(); }, [loadEntries]);

  const q = query.trim().toLowerCase();
  const filtered = q
    ? entries.filter((e) =>
        e.description.toLowerCase().includes(q) ||
        (e.merchant?.toLowerCase().includes(q) ?? false) ||
        (e.account?.toLowerCase().includes(q) ?? false) ||
        (e.category?.toLowerCase().includes(q) ?? false) ||
        String(e.amount).includes(q),
      )
    : entries;

  const handleLink = useCallback(async (entry: ArthEntry) => {
    if (ticking) {
      setTicked((prev) => {
        const next = new Set(prev);
        const k = `${entry.kind}-${entry.id}`;
        if (next.has(k)) next.delete(k); else next.add(k);
        return next;
      });
      return;
    }
    if (!item_id || linking) return;
    setLinking(true);
    try {
      await updateItem(item_id, {
        matched_expense_id: entry.kind === "expense" ? entry.id : null,
        matched_transfer_id: entry.kind === "transfer" ? entry.id : null,
        match_confidence: "manual",
        status: "matched",
      });
      router.back();
    } finally {
      setLinking(false);
    }
  }, [item_id, linking, router, ticking]);

  const tickedEntries = entries.filter((e) => ticked.has(`${e.kind}-${e.id}`));
  const pickedTotal = Math.round(tickedEntries.reduce((t, e) => t + e.signed, 0) * 100) / 100;
  const gap = target == null ? null : Math.round((target - pickedTotal) * 100) / 100;
  const addsUp = gap != null && tickedEntries.length > 0 && Math.abs(gap) <= GROUP_TOLERANCE;

  const handleMatchTicked = useCallback(async () => {
    if (!session_id || linking || !addsUp) return;
    setLinking(true);
    try {
      await matchLinesToEntries({
        sessionId: session_id,
        lineIds,
        entries: tickedEntries.map((e) => ({ kind: e.kind, id: e.id })),
      });
      router.back();
    } catch (e) {
      alert("Couldn't match", e instanceof GroupMismatchError || e instanceof Error ? e.message : "Please try again.");
    } finally {
      setLinking(false);
    }
  }, [session_id, linking, addsUp, lineIds, tickedEntries, router, alert]);

  const renderItem = ({ item }: { item: ArthEntry }) => {
    const stmtAmt = parseFloat(amount ?? "0");
    const diff = Math.abs(item.amount - stmtAmt);
    const meta: string[] = [];
    if (item.account) meta.push(item.account);
    if (item.category) meta.push(item.category);
    if (item.kind === "transfer") meta.push("Transfer");
    return (
      <Pressable
        onPress={() => handleLink(item)}
        // Always set: if it went away once ticking starts, React Native treats the release of that
        // same long press as a tap, and the tap unticks the row just ticked.
        onLongPress={() => {
          if (ticking) handleLink(item);
          else { setTicking(true); setTicked(new Set([`${item.kind}-${item.id}`])); }
        }}
        delayLongPress={350}
        className="flex-row items-center py-3.5"
        accessibilityRole={ticking ? "checkbox" : "button"}
        accessibilityState={ticking ? { checked: ticked.has(`${item.kind}-${item.id}`) } : undefined}
      >
        {ticking && (
          <View
            className="w-[22px] h-[22px] rounded-control items-center justify-center mr-3"
            style={ticked.has(`${item.kind}-${item.id}`) ? { backgroundColor: theme.primary } : { borderWidth: 1.5, borderColor: theme.faintForeground }}
          >
            {ticked.has(`${item.kind}-${item.id}`) && <Ionicons name="checkmark" size={15} color="#fff" />}
          </View>
        )}
        <View className="flex-1">
          <Text className="text-body font-medium text-foreground" numberOfLines={1}>
            {item.description}
          </Text>
          <Text className="text-label text-muted-foreground mt-0.5">
            {item.extra ? "Extra · " : ""}{formatDate(item.date)} · {amountStr(item.amount)}
            {diff > 0 && diff <= 10 && ` · ₹${diff.toFixed(2)} diff`}
          </Text>
          {meta.length > 0 && (
            <Text className="text-label text-faint-foreground mt-0.5" numberOfLines={1}>
              {meta.join(" · ")}
            </Text>
          )}
        </View>
        {ticking ? null : linking ? (
          <ActivityIndicator size="small" />
        ) : (
          <Ionicons name="link" size={18} color={theme.primary} />
        )}
      </Pressable>
    );
  };

  return (
    <ScreenContainer padTop={false}>
      <View className="px-4 pt-3 pb-2">
        <Text className="text-label text-muted-foreground mb-3">
          {lineIds.length > 1
            ? `Statement: ${lineIds.length} lines, ${target != null && target < 0 ? "−" : "+"}${amountStr(Math.abs(target ?? 0))}. Tick the Arth entries that make it up.`
            : `Statement: ${direction === "debit" ? "−" : "+"}${amountStr(parseFloat(amount ?? "0"))} on ${formatDate(date ?? "")}. ${ticking ? "Tick the Arth entries that make it up." : "Tap the matching Arth entry, or long-press to pick several."}`}
        </Text>
        <View
          className="flex-row items-center rounded-card px-3 py-2.5"
          style={{ backgroundColor: tint(theme.border, 0.33) }}
        >
          <Ionicons name="search-outline" size={16} color={theme.mutedForeground} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="Search by name or amount…"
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
          keyExtractor={(item) => `${item.kind}-${item.id}`}
          ItemSeparatorComponent={ListSeparator}
          renderItem={renderItem}
          contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: ticking ? 120 : 40 }}
          ListEmptyComponent={
            <View className="items-center py-12">
              <Text className="text-meta text-muted-foreground">
                {query ? `No results for "${query}"` : "No nearby Arth entries found."}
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
              {tickedEntries.length === 0 ? "Tick entries" : addsUp ? "Adds up" : `${amountStr(Math.abs(gap ?? 0))} ${Math.abs(pickedTotal) > Math.abs(target ?? 0) ? "over" : "to go"}`}
            </Text>
            <Text className="text-body font-bold text-foreground">
              Picked {pickedTotal < 0 ? "−" : pickedTotal > 0 ? "+" : ""}{amountStr(Math.abs(pickedTotal))} of {target != null && target < 0 ? "−" : "+"}{amountStr(Math.abs(target ?? 0))}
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
                {addsUp || tickedEntries.length === 0 ? "Match" : `${amountStr(Math.abs(gap ?? 0))} apart`}
              </Text>
            )}
          </Pressable>
        </View>
      )}
    </ScreenContainer>
  );
}
