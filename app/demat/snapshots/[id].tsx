import { useCallback, useMemo, useState, type ReactNode } from "react";
import { RefreshControl, ScrollView } from "react-native";
import { Stack, useLocalSearchParams } from "expo-router";
import { AccountTop, accountTabs, type AccountTab } from "@/components/demat/AccountTop";
import { HistoryTab } from "@/components/demat/HistoryTab";
import { HoldingTab } from "@/components/demat/HoldingTab";
import { SimpleMoneyTab } from "@/components/demat/SimpleMoneyTab";
import { SnapshotMonths } from "@/components/demat/SnapshotMonths";
import { SnapshotSheet, type SnapshotTarget } from "@/components/demat/SnapshotSheet";
import { FAB, ScreenContainer, SwipePager } from "@/components/ui";
import type { SwipePagerPage } from "@/components/ui";
import { LoadFailedBanner } from "@/components/ui/ListToolbar";
import { useDataRefresh } from "@/hooks/use-data-refresh";
import { isBrokerHistoryOn } from "@/services/broker-history/enabled";
import { getHoldingsForAccount, type AccountHoldings } from "@/services/demat-holdings";
import { getDematStatement, type DematMonth } from "@/services/demat-statement";
import { getAccountById, getLatestFundSnapshot, getLatestSnapshot } from "@/services/financial-account";
import { formatAsOf } from "@/utils/date";

/** Apart from the rest: a bad saved sync must not take the account's figures down with it. */
function readHoldings(id: string | undefined): AccountHoldings[] {
  if (!id) return [];
  try {
    return getHoldingsForAccount(id);
  } catch {
    return [];
  }
}

interface AccountPage {
  name: string;
  holdings: number | null;
  cash: number | null;
  asOf: string | null;
  months: DematMonth[];
}

/** A demat account: its snapshots month by month, what it holds, and its history. */
export default function DematAccountScreen() {
  const { id, tab: openOn } = useLocalSearchParams<{ id: string; tab?: string }>();
  const [page, setPage] = useState<AccountPage | null>(null);
  // Read before the first draw (it's a quick local read): the page order and first page depend on it.
  const [holdings, setHoldings] = useState<AccountHoldings[]>(() => readHoldings(id));
  const hasHoldings = holdings.length > 0;
  const tabs = useMemo(() => accountTabs(hasHoldings), [hasHoldings]);
  const pages = useMemo<SwipePagerPage[]>(() => tabs.map((t) => ({ key: t.value, label: t.label })), [tabs]);
  // Not remembered: the page opens on the first page (Holdings when there are some, else
  // Snapshot), unless a link asked for History.
  const [tab, setTab] = useState<AccountTab>(() => (openOn === "history" ? "history" : tabs[0].value));
  // A page is drawn once first opened, then kept: History reads the broker's records.
  const [visited, setVisited] = useState<Set<AccountTab>>(() => new Set([tab]));
  const goTo = useCallback(
    (i: number) => {
      const next = tabs[i]?.value;
      if (!next) return;
      setTab(next);
      setVisited((v) => (v.has(next) ? v : new Set(v).add(next)));
    },
    [tabs],
  );
  const [target, setTarget] = useState<SnapshotTarget | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);

  const load = useCallback(async () => {
    if (!id) return;
    setHoldings(readHoldings(id));
    try {
      const [account, latest, latestCash, months] = await Promise.all([
        getAccountById(id),
        getLatestSnapshot(id),
        getLatestFundSnapshot(id),
        getDematStatement(id),
      ]);
      const asOf = latest ?? latestCash;
      setPage({
        name: account ? account.account_label || `${account.bank_name} ****${account.account_identifier}` : "Demat account",
        holdings: latest?.portfolio_value ?? null,
        cash: latestCash?.fund_value ?? null,
        asOf: asOf ? formatAsOf(asOf.snapshot_date, asOf.updated_at) : null,
        months,
      });
      setLoadFailed(false);
    } catch {
      setLoadFailed(true);
    }
  }, [id]);
  // Every visit: a broker sync saves its holdings outside the database.
  useDataRefresh(load, { reloadOnFocus: true });

  const refresh = async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  };

  const pageScroll = (key: AccountTab, content: ReactNode) => (
    <ScrollView
      key={key}
      contentContainerStyle={{ paddingBottom: 100 }}
      showsVerticalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} />}
    >
      {content || null}
    </ScrollView>
  );

  return (
    <ScreenContainer padTop={false}>
      <Stack.Screen options={{ title: "Demat" }} />
      {loadFailed && <LoadFailedBanner onRetry={() => void load()} />}
      {page && (
        <>
          <AccountTop name={page.name} holdings={page.holdings} cash={page.cash} asOf={page.asOf} />
          {/* Swipe between the pages, or tap a tab: the same sliding row as Home, the three tabs sharing the width. */}
          {/* Keyed on the order: when holdings arrive or go, the pages are laid out afresh on the open
              tab, instead of sliding over an unopened page to reach it. */}
          <SwipePager key={hasHoldings ? "holdings-first" : "snapshot-first"} pages={pages} activeIndex={Math.max(0, tabs.findIndex((t) => t.value === tab))} onIndexChange={goTo} fill>
            {tabs.map((t) => {
              if (!visited.has(t.value)) return pageScroll(t.value, null);
              if (t.value === "snapshot") return pageScroll(t.value, <SnapshotMonths months={page.months} onOpenDay={(day) => setTarget({ kind: "edit", day })} />);
              if (t.value === "holding") return pageScroll(t.value, <HoldingTab holdings={holdings} />);
              return pageScroll(t.value, isBrokerHistoryOn() ? <HistoryTab accountId={id} /> : <SimpleMoneyTab accountId={id} />);
            })}
          </SwipePager>
        </>
      )}

      {page && tab === "snapshot" && (
        <FAB icon="add" label="Snapshot" onPress={() => setTarget({ kind: "add" })} accessibilityLabel="Add snapshot" />
      )}
      <SnapshotSheet accountId={id} target={target} months={page?.months ?? []} onClose={() => setTarget(null)} />
    </ScreenContainer>
  );
}
