import { useCallback, useMemo, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useRouter } from "expo-router";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Button, Card, EmptyState, ScreenContainer, Text, useToast } from "@/components/ui";
import { useDataRefresh } from "@/hooks/use-data-refresh";
import { useTheme } from "@/hooks/use-theme";
import { getDatabase } from "@/database";
import { logger } from "@/utils/logger";
import { formatAmount } from "@/utils/format";
import { formatDate } from "@/utils/date";
import { acceptSuggestions, FIELD_LABELS, getPendingSuggestions, skipSuggestions, type EmailSuggestion } from "@/services/email/suggestions";

/**
 * Details from email (docs/EMAIL_IMAP_PROPOSAL.md 8.2): one card per transaction with its
 * suggested details, each with a tick. Accept saves the ticked ones; Skip drops them all. Nothing
 * here is saved until you accept, and an accepted detail can be undone from the transaction.
 */

interface Group {
  expenseId: string;
  title: string;
  amount: number;
  date: string;
  status: string;
  items: EmailSuggestion[];
}

export default function DetailsFromEmailScreen() {
  const router = useRouter();
  const theme = useTheme();
  const toast = useToast();
  const [groups, setGroups] = useState<Group[] | null>(null);
  const [unticked, setUnticked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);

  const load = useCallback(async () => {
    // useDataRefresh doesn't catch: a failed load must still leave the screen usable.
    try {
      const rows: EmailSuggestion[] = await getPendingSuggestions();
      const ids = Array.from(new Set(rows.map((r) => r.target_id)));
      const expenses = ids.length
        ? await getDatabase().getAllAsync<{ id: string; merchant_name: string | null; description: string | null; amount: number; date: string; status: string }>(
            `SELECT id, merchant_name, description, amount, date, status FROM expenses WHERE id IN (${ids.map(() => "?").join(",")});`,
            ...ids,
          )
        : [];
      const byId = new Map(expenses.map((e) => [e.id, e]));
      setGroups(
        ids
          .filter((id) => byId.has(id))
          .map((id) => {
            const e = byId.get(id)!;
            return { expenseId: id, title: e.merchant_name || e.description || "Transaction", amount: e.amount, date: e.date, status: e.status, items: rows.filter((r) => r.target_id === id) };
          }),
      );
      setLoadFailed(false);
    } catch (e) {
      logger.warn("[email] details load failed", e);
      setLoadFailed(true);
      setGroups([]);
    }
  }, []);
  useDataRefresh(load);

  const total = useMemo(() => groups?.length ?? 0, [groups]);

  if (groups === null) return <ScreenContainer padTop={false}><View /></ScreenContainer>;
  if (loadFailed) {
    return (
      <ScreenContainer padTop={false}>
        <EmptyState icon="alert-circle-outline" title="Couldn’t load" subtitle="The details waiting from your bank emails couldn’t be loaded. They’re still kept." action={<Button title="Try again" onPress={() => void load()} />} />
      </ScreenContainer>
    );
  }
  if (total === 0) {
    return (
      <ScreenContainer padTop={false}>
        <EmptyState icon="checkmark-done-outline" title="Nothing to add" subtitle="When an alert email has details a transaction is missing, such as the time, the full merchant name or the reference number, they wait here for you." />
      </ScreenContainer>
    );
  }

  const accept = async (g: Group) => {
    const ticked = g.items.filter((s) => !unticked.has(s.id)).map((s) => s.id);
    const skipped = g.items.filter((s) => unticked.has(s.id)).map((s) => s.id);
    // Nothing ticked: the same as Skip.
    if (ticked.length === 0) return skip(g);
    setBusy(g.expenseId);
    try {
      let applied: number;
      try {
        applied = await acceptSuggestions(ticked);
      } catch (e) {
        logger.warn("[email] accepting details failed", e);
        toast("Couldn't save these details. Try again.");
        return;
      }
      if (skipped.length) {
        try {
          await skipSuggestions(skipped);
        } catch (e) {
          // The unticked ones stay waiting; what was accepted is saved.
          logger.warn("[email] skipping unticked details failed", e);
        }
      }
      toast(applied === ticked.length ? `Saved ${applied} detail${applied === 1 ? "" : "s"}` : `Saved ${applied}. The rest had changed since, so they were dropped.`);
    } finally {
      setBusy(null);
      await load();
    }
  };

  const skip = async (g: Group) => {
    setBusy(g.expenseId);
    try {
      await skipSuggestions(g.items.map((s) => s.id));
    } catch (e) {
      logger.warn("[email] skipping details failed", e);
      toast("Couldn't skip these. Try again.");
    } finally {
      setBusy(null);
    }
    await load();
  };

  return (
    <ScreenContainer padTop={false}>
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40, gap: 12 }}>
        <Text className="text-meta text-muted-foreground leading-5">
          Details your bank’s alert emails have and these transactions don’t. Nothing is saved until you accept, and amounts and dates are never changed.
        </Text>
        {groups.map((g) => (
          <Card key={g.expenseId}>
            <Pressable onPress={() => router.push(`/expense/${g.expenseId}`)} accessibilityRole="button">
              <View className="flex-row items-center justify-between">
                <Text className="text-body font-semibold text-foreground flex-1 mr-2" numberOfLines={1}>
                  {g.title}
                </Text>
                <Text className="text-body font-semibold text-foreground">{formatAmount(g.amount)}</Text>
              </View>
              <Text className="text-label text-muted-foreground">
                {formatDate(g.date)}
                {g.status === "pending_review" ? " · in review" : ""}
              </Text>
            </Pressable>
            <View className="mt-2">
              {g.items.map((s, i) => {
                const on = !unticked.has(s.id);
                return (
                  <Pressable
                    key={s.id}
                    onPress={() =>
                      setUnticked((prev) => {
                        const next = new Set(prev);
                        if (next.has(s.id)) next.delete(s.id);
                        else next.add(s.id);
                        return next;
                      })
                    }
                    className="flex-row items-start py-2"
                    style={i ? { borderTopWidth: 1, borderTopColor: theme.border } : undefined}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: on }}
                  >
                    <Ionicons name={on ? "checkbox" : "square-outline"} size={18} color={on ? theme.primary : theme.mutedForeground} style={{ marginTop: 1 }} />
                    <View className="flex-1 ml-2">
                      <Text className="text-label text-muted-foreground">{FIELD_LABELS[s.field]}</Text>
                      {s.old_value ? <Text className="text-meta text-faint-foreground line-through">{s.old_value}</Text> : null}
                      <Text className="text-meta text-foreground">{s.new_value}</Text>
                    </View>
                  </Pressable>
                );
              })}
            </View>
            <View className="flex-row mt-2" style={{ gap: 8 }}>
              <View className="flex-1">
                <Button title="Accept" onPress={() => void accept(g)} loading={busy === g.expenseId} disabled={busy != null} />
              </View>
              <View className="flex-1">
                <Button title="Skip" variant="outline" onPress={() => void skip(g)} disabled={busy != null} />
              </View>
            </View>
          </Card>
        ))}
      </ScrollView>
    </ScreenContainer>
  );
}
