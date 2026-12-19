import { useCallback, useState } from "react";
import { FormFooter } from "@/components/ui/FormParts";
import { ActivityIndicator, KeyboardAvoidingView, Platform, ScrollView, Switch, View } from "react-native";
import { useRouter } from "expo-router";
import { Button, Card, EmptyState, Input, ScreenContainer, Text, useToast } from "@/components/ui";
import { DEFAULT_USER_ID } from "@/constants/app";
import { useAlert } from "@/hooks/use-alert";
import { useDataRefresh } from "@/hooks/use-data-refresh";
import { useTheme } from "@/hooks/use-theme";
import { keepCarried, removeCheckpoint } from "@/services/balance-checkpoints";
import { getBalanceLines, saveBalanceUpdates, type BalanceLine } from "@/services/balance-update";
import { parseBalance } from "@/utils/expense-validation";
import { formatExactAmount } from "@/utils/format";
import { formatDisplayDate } from "@/utils/date";

/**
 * Update balances: what's really in each bank account and wallet, and what's owed on each card.
 * Each box starts at the figure from the bank's latest SMS when it's newer than the last balance the
 * user gave, otherwise at Arth's own figure. A bank or wallet figure is kept as true from now on, and
 * what Arth can't explain shows as an unexplained difference; a card's difference is a balance
 * adjustment. Neither touches the budget unless "Count in budget" is on. "Matches my bank" confirms a
 * figure that needs no change. A balance kept from before checkpoints shows the old and the newly
 * counted figure to choose from. Opened from Settings and from the Home balance check.
 */
export default function UpdateBalancesScreen() {
  const router = useRouter();
  const theme = useTheme();
  const alert = useAlert();
  const toast = useToast();
  const [lines, setLines] = useState<BalanceLine[] | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});
  /** Per account: count a spend difference against the budget. Off unless switched on. */
  const [inBudget, setInBudget] = useState<Record<string, boolean>>({});
  /** Banks and wallets whose unchanged figure the user says is right. */
  const [matches, setMatches] = useState<Record<string, boolean>>({});
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const l = await getBalanceLines(DEFAULT_USER_ID);
      setLines(l);
      // Start each box at the bank's SMS figure, else Arth's, keeping anything already typed.
      setValues((prev) => {
        const next = { ...prev };
        for (const x of l) if (next[x.accountId] == null) next[x.accountId] = x.sms ? String(x.sms.value) : x.known ? String(x.current) : "";
        return next;
      });
    } catch {
      setLines([]);
    }
  }, []);
  useDataRefresh(load);

  const changed = (lines ?? []).filter((l) => {
    const v = parseBalance(values[l.accountId] ?? "");
    return v != null && (!l.known || Math.abs(v - l.current) >= 1 || (l.kind === "balance" && !!matches[l.accountId]));
  });

  /** Settle a balance kept from before: leave it, or take the newly counted one. */
  const settle = async (l: BalanceLine, useNew: boolean) => {
    if (!l.carried) return;
    try {
      // The box follows the figure chosen.
      setValues((s) => ({ ...s, [l.accountId]: String(useNew ? l.carried!.recalculated : l.current) }));
      if (useNew) await removeCheckpoint(l.carried.checkpointId);
      else await keepCarried(l.carried.checkpointId);
    } catch (e) {
      alert("Couldn't save that", e instanceof Error ? e.message : "Try again.");
    }
  };

  const save = async () => {
    setSaving(true);
    try {
      const n = await saveBalanceUpdates(
        DEFAULT_USER_ID,
        changed.map((line) => ({ line, value: parseBalance(values[line.accountId] ?? "") ?? line.current, note: notes[line.accountId], countInBudget: !!inBudget[line.accountId], confirmed: !!matches[line.accountId] })),
      );
      toast(n === 0 ? "Everything already matched" : `Updated ${n} ${n === 1 ? "account" : "accounts"}`, { tone: "success" });
      router.back();
    } catch (e) {
      alert("Couldn't update", e instanceof Error ? e.message : "Try again.");
    } finally {
      setSaving(false);
    }
  };

  if (!lines) {
    return (
      <ScreenContainer padTop={false}>
        <View className="flex-1 items-center justify-center">
          <ActivityIndicator color={theme.primary} />
        </View>
      </ScreenContainer>
    );
  }
  if (lines.length === 0) {
    return (
      <ScreenContainer padTop={false}>
        <EmptyState icon="wallet-outline" title="No accounts yet" subtitle="Add a bank account, wallet or card first." />
      </ScreenContainer>
    );
  }

  const section = (kind: BalanceLine["kind"], title: string) => {
    const list = lines.filter((l) => l.kind === kind);
    if (list.length === 0) return null;
    return (
      <>
        <Text className="text-label font-semibold uppercase tracking-wider text-muted-foreground mb-2 mt-2">{title}</Text>
        {list.map((l) => {
          const v = parseBalance(values[l.accountId] ?? "");
          const diff = v != null ? v - l.current : 0;
          const isChanged = v != null && l.known && Math.abs(diff) >= 1;
          return (
            <Card key={l.accountId} className="mb-2">
              <Text className="text-body font-semibold text-foreground">{l.name}</Text>
              <Text className="text-label text-muted-foreground mt-0.5">
                {!l.known ? "Balance not set" : `${l.estimated ? "Estimated from your bank's message" : "Arth"}: ${formatExactAmount(l.current)}`}
                {kind === "card_due" ? " owed" : ""}
                {kind === "card_due" && l.limit ? ` of ${formatExactAmount(l.limit)} limit` : ""}
              </Text>
              {l.carried && (
                <View className="mt-2 mb-1 p-3 rounded-control" style={{ backgroundColor: theme.alpha("warning", 0.1) }}>
                  <Text className="text-label text-foreground leading-4">
                    Arth has been showing {formatExactAmount(l.current)}. Counted again from the last balance you gave, it&apos;s{" "}
                    {formatExactAmount(l.carried.recalculated)}. Enter what your bank shows below, or pick one.
                  </Text>
                  <View className="flex-row flex-wrap mt-2" style={{ gap: 8 }}>
                    <Button title={`Keep ${formatExactAmount(l.current)}`} variant="outline" onPress={() => void settle(l, false)} />
                    <Button title={`Use ${formatExactAmount(l.carried.recalculated)}`} variant="outline" onPress={() => void settle(l, true)} />
                  </View>
                </View>
              )}
              <Text className="text-label mt-0.5" style={{ color: l.sms ? theme.primary : theme.mutedForeground }}>
                {l.sms
                  ? `Filled in from your bank's SMS${l.sms.date ? ` on ${formatDisplayDate(l.sms.date.slice(0, 10))}` : ""}${kind === "balance" ? ", with what Arth has seen since" : ""}. Change it if your bank shows something else.`
                  : l.known
                    ? "Replace Arth's figure with what your bank app shows."
                    : "Enter what your bank app shows."}
              </Text>
              <Input formula
                value={values[l.accountId] ?? ""}
                onChangeText={(t) => setValues((s) => ({ ...s, [l.accountId]: t }))}
                keyboardType="numeric"
                placeholder={kind === "card_due" ? "Owed now" : "Balance now"}
                containerClassName="mt-2"
                accessibilityLabel={`${kind === "card_due" ? "Owed now on" : "Balance now in"} ${l.name}`}
              />
              {kind === "balance" && l.known && !isChanged && v != null && (
                <View className="flex-row items-center mt-2">
                  <View className="flex-1 mr-3">
                    <Text className="text-meta text-foreground">Matches my bank</Text>
                    <Text className="text-label text-muted-foreground">Arth keeps this as right and counts on from it</Text>
                  </View>
                  <Switch
                    value={!!matches[l.accountId]}
                    onValueChange={(on) => setMatches((m) => ({ ...m, [l.accountId]: on }))}
                    accessibilityLabel={`${l.name} matches my bank`}
                  />
                </View>
              )}
              {isChanged && (
                <>
                  <Text className="text-label mt-1" style={{ color: theme.warning }}>
                    {(kind === "balance" ? diff < 0 : diff > 0)
                      ? `${formatExactAmount(Math.abs(diff))} counted as money out`
                      : `${formatExactAmount(Math.abs(diff))} counted as money in`}
                  </Text>
                  {(kind === "balance" ? diff < 0 : diff > 0) && (
                    <View className="flex-row items-center mt-2">
                      <View className="flex-1 mr-3">
                        <Text className="text-meta text-foreground">Count in budget</Text>
                        <Text className="text-label text-muted-foreground">
                          {inBudget[l.accountId] ? "Counts as uncategorised spending this month" : "Money out, but not against your budget"}
                        </Text>
                      </View>
                      <Switch
                        value={!!inBudget[l.accountId]}
                        onValueChange={(v) => setInBudget((b) => ({ ...b, [l.accountId]: v }))}
                        accessibilityLabel={`Count ${l.name}'s difference in budget`}
                      />
                    </View>
                  )}
                  <Input
                    value={notes[l.accountId] ?? ""}
                    onChangeText={(t) => setNotes((s) => ({ ...s, [l.accountId]: t }))}
                    placeholder="Note (optional): cash withdrawal, bank charges…"
                    containerClassName="mt-2"
                    maxLength={120}
                    accessibilityLabel={`Note for ${l.name}`}
                  />
                </>
              )}
            </Card>
          );
        })}
      </>
    );
  };

  return (
    <ScreenContainer padTop={false}>
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 48 }} keyboardShouldPersistTaps="handled">
          <Text className="text-meta text-muted-foreground mb-3 leading-5">
            Type what your bank and card apps show right now. Arth takes a bank or wallet balance as true from this moment and counts on
            from it, so an older transaction found later can&apos;t change it. Any difference counts as money in or out, not in your
            budget unless you switch on Count in budget.
          </Text>
          {section("balance", "Bank accounts and wallets")}
          {section("card_due", "Credit cards · owed now")}
        </ScrollView>
        {/* Light footer: how many changes, and Save */}
        <FormFooter
          primary={saving ? "Saving…" : changed.length === 0 ? "Nothing changed" : `Save ${changed.length} ${changed.length === 1 ? "balance" : "balances"}`}
          onPrimary={() => void save()}
          disabled={changed.length === 0 || saving}
          onCancel={() => router.back()}
        />
      </KeyboardAvoidingView>
    </ScreenContainer>
  );
}
