import { useCallback, useEffect, useRef, useState } from "react";
import { ScrollView, View } from "react-native";
import { useFocusEffect, useLocalSearchParams } from "expo-router";
import { Button, Card, EmptyState, LoadingState, ScreenContainer, Text } from "@/components/ui";
import { LinkRow } from "@/components/ui/LinkRow";
import { useAlert } from "@/hooks/use-alert";
import { useTheme } from "@/hooks/use-theme";
import { createBrokerAccount, getBrokerLinkedAccount } from "@/services/broker-link";
import { getDematAccountsForPicker } from "@/services/kite-connect";
import {
  applyCheck,
  checkUnderWay,
  checkWithViveka,
  dismissCheck,
  ERROR_TEXT,
  filledByOthers,
  getGrowwLastSynced,
  lastCheck,
  linkGroww,
  markSeen,
  openViveka,
  stopViveka,
  totalOf,
  vivekaStatus,
  type CheckResult,
  type Difference,
} from "@/services/viveka-link";
import { formatDate, formatRelativeDateTime } from "@/utils/date";
import { formatAmount } from "@/utils/format";

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
const qty = (n: number) => n.toLocaleString("en-IN", { maximumFractionDigits: 4 });

function sideText(d: Difference, side: number | null): string {
  if (side == null) return d.kind === "total" ? "No price" : "Not set";
  return d.kind === "shares" ? qty(side) : formatAmount(side);
}

/** Asks the companion app for Groww's shares and cash, shows what differs from Arth, and updates Arth on your say-so. */
export default function VivekaCheckScreen() {
  const { go } = useLocalSearchParams<{ go?: string }>();
  const alert = useAlert();
  const theme = useTheme();
  const [accounts, setAccounts] = useState<{ id: string; label: string }[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [others, setOthers] = useState<Record<string, string>>({});
  const [reload, setReload] = useState(0);
  const [linked, setLinked] = useState<string | null>(() => getBrokerLinkedAccount("groww"));
  const [choosing, setChoosing] = useState(false);
  const [result, setResult] = useState<CheckResult | null>(() => lastCheck(getBrokerLinkedAccount("groww")));
  const [busy, setBusy] = useState(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  useEffect(() => {
    if (result && accounts) markSeen(result);
  }, [result, accounts]);

  const failedCheck = useCallback((e: unknown) => alert("Couldn't check", e instanceof Error ? e.message : "Try again."), [alert]);

  const check = useCallback(
    async (accountId: string) => {
      setBusy(true);
      try {
        const r = await checkWithViveka(accountId);
        if (live.current) setResult(r);
      } catch (e) {
        if (live.current) failedCheck(e);
      } finally {
        if (live.current) setBusy(false);
      }
    },
    [failedCheck],
  );

  // Asked for once: coming back from the companion app, or from the app lock, mustn't ask again.
  const asked = useRef(false);
  useFocusEffect(
    useCallback(() => {
      let on = true;
      const id = getBrokerLinkedAccount("groww");
      Promise.all([getDematAccountsForPicker(), filledByOthers()])
        .catch(() => null)
        .then((got) => {
          if (!on) return;
          setFailed(!got);
          if (!got) return;
          const [list, taken] = got;
          setAccounts(list);
          setOthers(taken);
          // An account that has since been closed can't be filled: choose again.
          const there = id && list.some((a) => a.id === id) ? id : null;
          setLinked(there);
          const kept = lastCheck(there);
          if (kept) setResult(kept);
          if (checkUnderWay() || asked.current) return;
          asked.current = true;
          if (go === "1" && there && !kept && vivekaStatus() === "ready") void check(there);
        });
      const under = checkUnderWay();
      if (under) {
        setBusy(true);
        under.then((r) => on && setResult(r)).catch((e) => on && failedCheck(e)).finally(() => on && setBusy(false));
      }
      return () => {
        on = false;
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps -- reload: Try again
    }, [check, failedCheck, go, reload]),
  );

  const choose = async (id: string) => {
    try {
      await linkGroww(id);
    } catch (e) {
      alert("Already in use", e instanceof Error ? e.message : "Choose another account.");
      setBusy(false);
      return;
    }
    setLinked(id);
    setChoosing(false);
    setResult(null);
    void check(id);
  };

  const create = async () => {
    setBusy(true);
    try {
      const id = await createBrokerAccount("groww", null);
      setAccounts(await getDematAccountsForPicker());
      await choose(id);
    } catch (e) {
      setBusy(false);
      alert("Couldn't create the account", e instanceof Error ? e.message : "Try again.");
    }
  };

  const update = async () => {
    if (!result) return;
    setBusy(true);
    try {
      setResult(await applyCheck(result));
    } catch (e) {
      alert("Couldn't save", e instanceof Error ? e.message : "Try again.");
    } finally {
      setBusy(false);
    }
  };

  /** Whatever you change there makes the figures on screen old, so the next step here is a new check. */
  const visit = () => {
    dismissCheck();
    setResult(null);
    openViveka();
  };

  const stop = () =>
    alert("Stop using Viveka?", "Arth forgets the Groww share list and stops asking Viveka. Values already saved in the account stay.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Stop",
        style: "destructive",
        onPress: () => {
          stopViveka();
          setLinked(null);
          setResult(null);
          setChoosing(false);
        },
      },
    ]);

  if (failed && accounts == null) {
    return (
      <ScreenContainer padTop={false}>
        <EmptyState icon="alert-circle-outline" title="Couldn't load your accounts" subtitle="Nothing was changed." action={<Button title="Try again" variant="outline" onPress={() => setReload((n) => n + 1)} />} />
      </ScreenContainer>
    );
  }
  if (accounts == null) return <LoadingState />;
  const status = vivekaStatus();
  const name = accounts.find((a) => a.id === linked)?.label ?? "your Groww account";

  if (status !== "ready" && !linked) {
    return (
      <ScreenContainer padTop={false}>
        <Card className="mx-4 mt-3">
          <Text className="text-body text-foreground">
            {status === "old" ? "Update Viveka on this phone, then come back." : "Viveka isn't on this phone."}
          </Text>
        </Card>
      </ScreenContainer>
    );
  }

  if (!linked || choosing) {
    return (
      <ScreenContainer padTop={false}>
        <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: 40 }}>
          <View className="px-4 pt-3" style={{ gap: 12 }}>
            <Text className="text-body font-semibold text-foreground">Which account is your Groww account?</Text>
            <Text className="text-meta text-muted-foreground">Its shares, value and cash will come from Viveka. You see what changes before anything is saved.</Text>
            {accounts.length > 0 ? (
              <View className="rounded-card bg-card border border-border overflow-hidden">
                {accounts.map((a, i) => {
                  const other = others[a.id];
                  return (
                    <LinkRow key={a.id} divider={i > 0} icon="briefcase-outline" title={a.label} sub={other ? `Filled by ${other}` : undefined} onPress={other ? undefined : () => void choose(a.id)} />
                  );
                })}
              </View>
            ) : null}
            <Button title="Create a Groww account" variant="outline" onPress={() => void create()} loading={busy} />
          </View>
        </ScrollView>
      </ScreenContainer>
    );
  }

  const v = result?.answer ?? null;
  const total = v ? totalOf(v.holdings) : null;
  const noPrice = v?.holdings.filter((h) => h.price == null).map((h) => h.symbol) ?? [];
  const oldest = v?.holdings.reduce<string | null>((d, h) => (h.priceDate && (!d || h.priceDate < d) ? h.priceDate : d), null) ?? null;
  const open = !!result && !result.saved && !result.error;
  const last = getGrowwLastSynced();
  const typed = v ? [v.addedBuys ? count(v.addedBuys, "buy") : "", v.addedSells ? count(v.addedSells, "sale") : ""].filter(Boolean).join(" and ") : "";
  // Only the first check can lack a list to compare with; losing every share is worth a second look.
  const emptied = open && v?.holdings.length === 0;

  return (
    <ScreenContainer padTop={false}>
      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: 40 }}>
        <View className="px-4 pt-3" style={{ gap: 12 }}>
          <Card>
            <Text className="text-heading font-semibold text-foreground" accessibilityRole="header">
              {busy && !result
                ? "Asking Viveka"
                : !result
                  ? name
                  : result.error
                    ? "Nothing was changed"
                    : result.saved
                      ? result.differences.length > 0
                        ? "Arth is updated"
                        : "Everything matches"
                      : result.first
                        ? "First check"
                        : count(result.differences.length, "difference")}
            </Text>
            {result?.error ? <Text className="text-meta text-foreground mt-1">{ERROR_TEXT[result.error]}</Text> : null}
            {!result && !busy ? <Text className="text-meta text-muted-foreground mt-1">{last ? `Checked ${formatRelativeDateTime(last)}` : "Not checked yet"}</Text> : null}
            {v ? (
              <Text className="text-meta text-muted-foreground mt-1">
                {`${count(v.holdings.length, "share")}${total != null ? ` worth ${formatAmount(total)}` : ""}${v.cash ? `, ${formatAmount(v.cash.amount)} cash${v.cash.estimate ? " (estimated)" : ""}` : ""}.`}
              </Text>
            ) : null}
            {v ? (
              <Text className="text-meta text-muted-foreground mt-1">
                {`${v.fileTo ? `Groww file up to ${formatDate(v.fileTo)}` : "No Groww file yet"}${typed ? `, plus ${typed} you typed` : ""}.${oldest ? ` Prices from ${formatDate(oldest)}.` : ""}`}
              </Text>
            ) : null}
            {noPrice.length > 0 ? (
              <Text className="text-meta mt-1" style={{ color: theme.warning }}>
                {`No price for ${noPrice.join(", ")}, so ${result?.saved ? "today's value wasn't saved" : "today's value won't be saved"}.`}
              </Text>
            ) : null}
            {v && !v.cash ? <Text className="text-meta text-muted-foreground mt-1">Viveka doesn't know your Groww cash, so Arth keeps its own figure.</Text> : null}
          </Card>

          {emptied ? (
            <Text className="text-meta" style={{ color: theme.danger }}>Viveka says you hold no Groww shares. Update Arth only if you've sold them all.</Text>
          ) : null}
          {open && result.first ? (
            <Text className="text-meta text-muted-foreground">Arth has only a total for this account so far. From the next check, each share is compared.</Text>
          ) : null}
          {open && result.differences.length > 0 ? (
            <View className="rounded-card bg-card border border-border overflow-hidden">
              {result.differences.map((d, i) => (
                <View key={d.key} className={`px-3.5 py-3 ${i > 0 ? "border-t border-border" : ""}`} style={{ gap: 2 }} accessible accessibilityLabel={`${d.label}${d.kind === "cost" ? " average cost" : ""}. Arth ${sideText(d, d.arth)}, Viveka ${sideText(d, d.viveka)}`}>
                  <Text className="text-body font-semibold text-foreground">{d.kind === "cost" ? `${d.label}, average cost` : d.label}</Text>
                  <View className="flex-row justify-between" style={{ gap: 12 }}>
                    <Text className="text-meta text-muted-foreground shrink">{`Arth ${sideText(d, d.arth)}`}</Text>
                    <Text className="text-meta text-foreground shrink">{`Viveka ${sideText(d, d.viveka)}`}</Text>
                  </View>
                </View>
              ))}
            </View>
          ) : null}

          {open ? (
            <View className="flex-row" style={{ gap: 8 }}>
              <Button title="Update Arth" className="flex-1" onPress={() => void update()} loading={busy} />
              <Button
                title="Not now"
                variant="outline"
                className="flex-1"
                disabled={busy}
                onPress={() => {
                  dismissCheck();
                  setResult(null);
                }}
              />
            </View>
          ) : (
            <Button title={result ? "Check again" : "Check now"} onPress={() => void check(linked)} loading={busy} disabled={status !== "ready"} />
          )}
          {status !== "ready" ? (
            <Text className="text-meta text-muted-foreground">{status === "old" ? "Update Viveka to check from here." : "Viveka isn't on this phone."}</Text>
          ) : null}

          <View className="rounded-card bg-card border border-border overflow-hidden">
            <LinkRow divider={false} icon="briefcase-outline" title="Account" sub={name} onPress={busy ? undefined : () => setChoosing(true)} />
            {status !== "none" ? <LinkRow icon="open-outline" title="Open Viveka" onPress={busy ? undefined : visit} /> : null}
            <LinkRow icon="close-circle-outline" title="Stop using Viveka" danger onPress={busy ? undefined : stop} />
          </View>
          <Text className="text-label text-muted-foreground">Arth asks Viveka only when you tap Sync or Check. It goes from one app to the other on this phone, never over the internet.</Text>
        </View>
      </ScrollView>
    </ScreenContainer>
  );
}
