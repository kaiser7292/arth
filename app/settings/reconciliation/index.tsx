import Ionicons from "@expo/vector-icons/Ionicons";

import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useState } from "react";
import { FlatList, Pressable, View } from "react-native";
import { FAB, ProgressBar, ScreenContainer, Text } from "@/components/ui";
import { useColorScheme } from "@/hooks/use-color-scheme";
import { useAlert } from "@/hooks/use-alert";
import { getActiveAccounts, type FinancialAccount } from "@/services/financial-account";
import { DEFAULT_USER_ID } from "@/constants/app";
import { getSessionsWithLeft, deleteSession, formatStmtRange, type ReconciliationSession, type SessionWithLeft } from "@/services/reconciliation/reconciliation-crud";
import { useTheme, type Theme } from "@/hooks/use-theme";
import { LoadingState } from "@/components/ui";
import { tint } from "@/constants/brand";

function statusLabel(status: string): string {
  if (status === "completed") return "Completed";
  if (status === "in_progress") return "In progress";
  return "Abandoned";
}

/** Takes the theme as an argument: this is a plain helper, not a component, so it must not
 *  call a hook. It is invoked from inside map callbacks, where a conditional hook call would
 *  break hook order. */
function statusColor(status: string, theme: Theme): string {
  if (status === "completed") return theme.success;
  if (status === "in_progress") return theme.primary;
  return theme.mutedForeground;
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-IN", {
    day: "numeric", month: "short", year: "numeric",
  });
}

export default function ReconciliationHubScreen() {
  const router = useRouter();
  const { colors } = useColorScheme();
  const theme = useTheme();
  const alert = useAlert();

  const [sessions, setSessions] = useState<SessionWithLeft[]>([]);
  const [accounts, setAccounts] = useState<Record<string, FinancialAccount>>({});
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    try {
      const [sess, accs] = await Promise.all([
        getSessionsWithLeft(),
        getActiveAccounts(DEFAULT_USER_ID),
      ]);
      setSessions(sess);
      const map: Record<string, FinancialAccount> = {};
      for (const a of accs) map[a.id] = a;
      setAccounts(map);
    } finally {
      setLoading(false);
    }
  }, []);

  useFocusEffect(useCallback(() => { load(); }, [load]));

  const confirmDelete = useCallback((item: ReconciliationSession) => {
    const account = accounts[item.account_id];
    const name = account ? (account.account_label || account.bank_name) : "this session";
    const dateRange = item.stmt_start_date && item.stmt_end_date
      ? ` (${formatDate(item.stmt_start_date)} – ${formatDate(item.stmt_end_date)})`
      : "";
    alert(`Delete reconciliation?`, `Delete "${name}"${dateRange}? This cannot be undone.`, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: async () => {
          await deleteSession(item.id);
          load();
        },
      },
    ]);
  }, [accounts, alert, load]);

  type Row = { kind: "head"; label: string } | { kind: "session"; item: SessionWithLeft };
  const open = sessions.filter((x) => x.status === "in_progress");
  const rest = sessions.filter((x) => x.status !== "in_progress");
  const rows: Row[] = [
    ...(open.length ? [{ kind: "head" as const, label: `Under way · ${open.length}` }, ...open.map((item) => ({ kind: "session" as const, item }))] : []),
    ...(rest.length ? [{ kind: "head" as const, label: "Reconciled" }, ...rest.map((item) => ({ kind: "session" as const, item }))] : []),
  ];

  const renderRow = ({ item: row }: { item: Row }) =>
    row.kind === "head" ? (
      <Text className="text-label font-semibold uppercase tracking-wider text-muted-foreground mt-5 mb-1">{row.label}</Text>
    ) : (
      renderItem({ item: row.item })
    );

  const renderItem = ({ item }: { item: SessionWithLeft }) => {
    const account = accounts[item.account_id];
    const color = statusColor(item.status, theme);
    const matchRatio = item.total_stmt_count
      ? (item.matched_count ?? 0) / item.total_stmt_count
      : null;
    const matchLabel = item.total_stmt_count
      ? `${item.matched_count ?? 0} / ${item.total_stmt_count} matched`
      : null;

    return (
      <Pressable
        onPress={() => router.push(`/settings/reconciliation/${item.id}`)}
        className="py-3.5 border-b border-border"
      >
        <View className="flex-row items-center">
          <View
            className="w-9 h-9 rounded-full items-center justify-center mr-3"
            style={{ backgroundColor: tint(color, 0.13) }}
          >
            <Ionicons
              name={item.status === "completed" ? "checkmark-circle-outline" : "ellipse-outline"}
              size={18}
              color={color}
            />
          </View>
          <View className="flex-1 min-w-0">
            <Text className="text-body font-medium text-foreground" numberOfLines={1}>
              {account ? (account.account_label || account.bank_name) : "Unknown account"}
            </Text>
            <Text className="text-label text-muted-foreground mt-0.5">
              {item.stmt_start_date && item.stmt_end_date
                ? formatStmtRange(item.stmt_start_date, item.stmt_end_date)
                : formatDate(item.created_at)}
              {item.origin === "email" ? " · from email" : ""}
            </Text>
          </View>
          <View className="items-end ml-3 shrink-0">
            <Text className="text-label font-semibold" style={{ color }}>
              {item.status === "in_progress" ? (item.left > 0 ? `${item.left} left` : "All matched") : statusLabel(item.status)}
            </Text>
            {item.import_format && (
              <Text className="text-label text-faint-foreground uppercase mt-0.5">
                {item.import_format}
              </Text>
            )}
          </View>
          <Pressable onPress={() => confirmDelete(item)} hitSlop={8} className="ml-3">
            <Ionicons name="trash-outline" size={16} color="#EF444466" />
          </Pressable>
        </View>

        {/* Inline match progress */}
        {matchRatio !== null && (
          <View className="mt-2 ml-12 mr-10">
            <ProgressBar value={matchRatio} height={3} animated={false} />
            <Text className="text-label text-faint-foreground mt-1">
              {matchLabel}
            </Text>
          </View>
        )}
      </Pressable>
    );
  };

  return (
    <ScreenContainer padTop={false}>
      <Pressable
        onPress={() => router.push("/settings/reconciliation/rules")}
        className="flex-row items-center mx-4 mt-3 px-4 py-3 rounded-card bg-card border border-border"
        accessibilityRole="button"
        accessibilityLabel="Matching rules"
      >
        <Ionicons name="options-outline" size={18} color={theme.primary} />
        <View className="flex-1 ml-3">
          <Text className="text-body font-medium text-foreground">Matching rules</Text>
          <Text className="text-meta text-muted-foreground">How close a statement line and an entry must be</Text>
        </View>
        <Ionicons name="chevron-forward" size={16} color={theme.faintForeground} />
      </Pressable>
      {loading ? (
        <LoadingState />
      ) : sessions.length === 0 ? (
        <View className="flex-1 items-center justify-center pb-16 px-10">
          <Ionicons name="checkmark-done-outline" size={48} color={theme.mutedForeground} />
          <Text className="text-heading font-semibold text-foreground mt-4 text-center">
            No reconciliations yet
          </Text>
          <Text className="text-meta text-muted-foreground mt-1 text-center">
            Import a bank statement to match it against your Arth ledger and spot any gaps.
          </Text>
        </View>
      ) : (
        <FlatList
          initialNumToRender={12}
          maxToRenderPerBatch={10}
          windowSize={7}
          data={rows}
          keyExtractor={(row) => (row.kind === "head" ? `h-${row.label}` : row.item.id)}
          renderItem={renderRow}
          contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 80 }}
        />
      )}
      <FAB icon="add" label="Reconcile" onPress={() => router.push("/settings/reconciliation/new")} />
    </ScreenContainer>
  );
}
