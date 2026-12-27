import React, { useCallback, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, View } from "react-native";
import { router, type Href } from "expo-router";
import { useFocusEffect } from "@react-navigation/native";
import Ionicons from "@expo/vector-icons/Ionicons";

import { Card, ScreenContainer, Sheet, Text } from "@/components/ui";
import { AutoSyncCard } from "@/components/broker/AutoSyncCard";
import { PortfolioNoMatches, PortfolioSearchSort, PortfolioSection, PortfolioSummary, usePortfolioView } from "@/components/portfolio/PortfolioList";
import { useTheme } from "@/hooks/use-theme";
import { useAlert } from "@/hooks/use-alert";
import { saveBrokerSnapshot } from "@/services/financial-account";
import { GROWW_FILLS, growwFills } from "@/services/viveka-link";
import { createBrokerAccount, getBrokerLinkedAccount, setBrokerLinkedAccount } from "@/services/broker-link";
import { getDematAccountsForPicker } from "@/services/kite-connect";
import type { PortfolioRow } from "@/services/portfolio-rows";
import { formatAmount } from "@/utils/format";
import { formatRelativeDateTime } from "@/utils/date";
import { logger } from "@/utils/logger";

/** What the broker's screen shows: read from the saved copy, so opening it never calls the broker. */
export interface TotpBrokerView {
  rows: PortfolioRow[];
  current: number;
  invested: number;
  funds: number | null;
}

/** One broker that logs in by itself from a PIN and TOTP secret (Upstox, Dhan). */
export interface TotpBrokerDriver {
  broker: "upstox" | "dhan";
  name: string;
  icon: React.ComponentProps<typeof Ionicons>["name"];
  credentialsRoute: Href;
  /** What a sync brings in, for the not-connected screen. */
  syncs: string;
  /** How the login ends, for the status card. */
  loginNote: string;
  isConnected: () => boolean;
  isTokenExpired: () => boolean;
  lastSynced: () => string | null;
  /** Shown after "Connected": the user or client ID. */
  accountLabel: () => Promise<string | null>;
  /** Numbers the account Arth creates, so it's recognisable. */
  accountNumber: () => Promise<string | null>;
  cached: () => TotpBrokerView;
  sync: () => Promise<void>;
  clearSession: () => Promise<void>;
}

export function TotpBrokerScreen({ driver }: { driver: TotpBrokerDriver }) {
  const alert = useAlert();
  const theme = useTheme();
  const { broker, name } = driver;

  const [connected, setConnected] = useState(() => driver.isConnected());
  const [tokenExpired, setTokenExpired] = useState(() => driver.isTokenExpired());
  const [lastSynced, setLastSynced] = useState<string | null>(() => driver.lastSynced());
  const [label, setLabel] = useState<string | null>(null);
  const [data, setData] = useState<TotpBrokerView>(() => driver.cached());
  const [syncing, setSyncing] = useState(false);
  const [savingSnapshot, setSavingSnapshot] = useState(false);
  const [linkedAccountId, setLinkedAccountId] = useState<string | null>(() => getBrokerLinkedAccount(broker));
  const [showAccountPicker, setShowAccountPicker] = useState(false);
  const [pickerAccounts, setPickerAccounts] = useState<{ id: string; label: string }[]>([]);
  const { query, setQuery, sort, chooseSort, view } = usePortfolioView(broker);

  useFocusEffect(
    useCallback(() => {
      setConnected(driver.isConnected());
      setTokenExpired(driver.isTokenExpired());
      setLastSynced(driver.lastSynced());
      setData(driver.cached());
      setLinkedAccountId(getBrokerLinkedAccount(broker));
      driver.accountLabel().then(setLabel).catch(() => setLabel(null));
    }, [driver, broker]),
  );

  const handleSync = useCallback(async () => {
    setSyncing(true);
    try {
      await driver.sync();
      setData(driver.cached());
      setLastSynced(driver.lastSynced());
      setTokenExpired(driver.isTokenExpired());
      driver.accountLabel().then(setLabel).catch(() => {});
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      alert("Sync failed", msg || `Couldn't sync ${name}.`);
    } finally {
      setSyncing(false);
    }
  }, [alert, driver, name]);

  // accountIdOverride: the account just picked; state hasn't caught up yet at that point.
  const handleUpdateSnapshot = async (accountIdOverride?: string) => {
    const accountId = accountIdOverride ?? linkedAccountId;
    if (!accountId) {
      const accounts = await getDematAccountsForPicker().catch(() => []);
      setPickerAccounts(accounts);
      setShowAccountPicker(true);
      return;
    }
    setSavingSnapshot(true);
    try {
      const saved = await saveBrokerSnapshot(accountId, data.current, data.funds ?? 0);
      alert("Snapshot saved", `Portfolio ${formatAmount(saved.portfolio)} and funds ${formatAmount(saved.fund)} saved for today.`);
    } catch (e) {
      alert("Couldn't save", e instanceof Error ? e.message : "Try again.");
    } finally {
      setSavingSnapshot(false);
    }
  };

  const handlePickAccount = (id: string) => {
    if (growwFills(id)) return alert(...GROWW_FILLS);
    setLinkedAccountId(id);
    setBrokerLinkedAccount(broker, id);
    setShowAccountPicker(false);
    void handleUpdateSnapshot(id);
  };

  const handleCreateAccount = async () => {
    try {
      const id = await createBrokerAccount(broker, await driver.accountNumber());
      handlePickAccount(id);
    } catch (e) {
      alert("Couldn't create the account", e instanceof Error ? e.message : String(e));
    }
  };

  const handleDisconnect = () => {
    alert("Disconnect", `This ends the ${name} session and clears the synced holdings. Your saved details stay, so you can reconnect in one tap.`, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Disconnect",
        style: "destructive",
        onPress: async () => {
          try {
            await driver.clearSession();
            setConnected(false);
            setData(driver.cached());
            setLastSynced(null);
          } catch (e) {
            logger.error(`${broker} disconnect error:`, e);
          }
        },
      },
    ]);
  };

  if (!connected) {
    return (
      <ScreenContainer padTop={false}>
        <View className="mx-4 mt-3">
          <Card className="mb-3">
            <View className="items-center py-4">
              <View className="w-14 h-14 rounded-full items-center justify-center mb-3" style={{ backgroundColor: theme.alpha("primary", 0.1) }}>
                <Ionicons name={driver.icon} size={28} color={theme.primary} />
              </View>
              <Text className="text-body font-semibold text-foreground mb-1">{name}</Text>
              <Text className="text-label text-muted-foreground text-center mb-4">{driver.syncs}</Text>
              <Pressable
                onPress={() => router.push(driver.credentialsRoute)}
                className="flex-row items-center px-6 py-3 rounded-control"
                style={{ backgroundColor: theme.primary }}
                accessibilityRole="button"
              >
                <Ionicons name="link-outline" size={18} color={theme.primaryForeground} />
                <Text className="text-primary-foreground font-semibold text-body ml-2">Connect {name}</Text>
              </Pressable>
            </View>
          </Card>
          <Card>
            <View className="flex-row items-center mb-2">
              <Ionicons name="information-circle-outline" size={16} color={theme.primary} />
              <Text className="text-label font-semibold ml-1.5" style={{ color: theme.primary }}>How it works</Text>
            </View>
            <Text className="text-label text-muted-foreground leading-5">
              {`Arth only reads: it can't place orders or move money. ${driver.loginNote} Your details stay on this phone and go only to ${name}.`}
            </Text>
          </Card>
        </View>
      </ScreenContainer>
    );
  }

  const rows = view(data.rows);
  return (
    <ScreenContainer padTop={false}>
      {data.rows.length > 0 && <PortfolioSearchSort query={query} onQuery={setQuery} sort={sort} onSort={chooseSort} />}
      <ScrollView className="flex-1" showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: 40 }}>
        <View className="mt-3">
          <AutoSyncCard broker={broker} />

          <Card className="mx-4 mb-3">
            <View className="flex-row items-center justify-between">
              <View className="flex-row items-center flex-1">
                <View className="w-2 h-2 rounded-full mr-2" style={{ backgroundColor: tokenExpired ? theme.warning : theme.success }} />
                <View className="flex-1">
                  <Text className="text-body font-semibold text-foreground">
                    {tokenExpired ? "Logs in again at the next sync" : "Connected"}
                    {label ? ` · ${label}` : ""}
                  </Text>
                  <Text className="text-label text-muted-foreground mt-0.5">
                    {lastSynced ? `Last synced ${formatRelativeDateTime(lastSynced)}` : "Not synced yet. Tap Sync."}
                  </Text>
                </View>
              </View>
              <Pressable
                onPress={handleSync}
                disabled={syncing}
                className="flex-row items-center px-3 py-2 rounded-control"
                style={{ backgroundColor: theme.primary, opacity: syncing ? 0.7 : 1 }}
                accessibilityRole="button"
                accessibilityLabel={`Sync ${name}`}
              >
                {syncing ? (
                  <ActivityIndicator size="small" color={theme.primaryForeground} />
                ) : (
                  <>
                    <Ionicons name="refresh-outline" size={16} color={theme.primaryForeground} />
                    <Text className="text-primary-foreground text-label font-semibold ml-1">Sync</Text>
                  </>
                )}
              </Pressable>
            </View>
          </Card>

          {lastSynced && (
            <PortfolioSummary
              current={data.current}
              invested={data.invested > 0 ? data.invested : null}
              funds={data.funds}
              onSaveSnapshot={() => void handleUpdateSnapshot()}
              saving={savingSnapshot}
            />
          )}

          <PortfolioSection title="Stocks" rows={rows} total={data.rows.length} />
          {query.trim() !== "" && rows.length === 0 && data.rows.length > 0 && <PortfolioNoMatches query={query} />}

          <Card className="mx-4">
            <Pressable onPress={() => router.push(driver.credentialsRoute)} className="flex-row items-center py-2.5 border-b border-border" accessibilityRole="button">
              <Ionicons name="key-outline" size={16} color={theme.foreground} />
              <Text className="text-meta text-foreground ml-3 flex-1">Update credentials</Text>
              <Ionicons name="chevron-forward" size={14} color={theme.mutedForeground} />
            </Pressable>
            <Pressable onPress={handleDisconnect} className="flex-row items-center py-2.5" accessibilityRole="button">
              <Ionicons name="log-out-outline" size={16} color={theme.danger} />
              <Text className="text-body font-medium ml-3" style={{ color: theme.danger }}>Disconnect {name}</Text>
            </Pressable>
          </Card>
        </View>
      </ScrollView>

      <Sheet visible={showAccountPicker} onClose={() => setShowAccountPicker(false)}>
        <View className="px-5 pb-4" style={{ flexShrink: 1 }}>
          <Text className="text-body font-bold text-foreground mb-1">Link a demat account</Text>
          <Text className="text-label text-muted-foreground mb-4">Choose the account where {name} snapshots and holdings go.</Text>
          <ScrollView style={{ flexShrink: 1 }}>
            {pickerAccounts.map((a) => (
              <Pressable key={a.id} onPress={() => handlePickAccount(a.id)} className="py-3 border-b border-border flex-row items-center" accessibilityRole="button">
                <Ionicons name="briefcase-outline" size={16} color={theme.mutedForeground} />
                <Text className="text-meta text-foreground ml-3">{a.label}</Text>
              </Pressable>
            ))}
            {pickerAccounts.length === 0 && (
              <Text className="text-meta text-muted-foreground text-center py-4">You don't have a demat account in Arth yet.</Text>
            )}
          </ScrollView>
          <Pressable
            onPress={() => void handleCreateAccount()}
            className="mt-3 py-3 rounded-control flex-row items-center justify-center"
            style={{ borderWidth: 1.5, borderColor: theme.primary }}
            accessibilityRole="button"
          >
            <Ionicons name="add-circle-outline" size={18} color={theme.primary} />
            <Text className="text-body font-semibold ml-2" style={{ color: theme.primary }}>Create a new account for {name} and link it</Text>
          </Pressable>
          <Pressable onPress={() => setShowAccountPicker(false)} className="mt-4 py-3 rounded-control items-center" style={{ backgroundColor: theme.border }} accessibilityRole="button">
            <Text className="text-body font-semibold text-foreground">Cancel</Text>
          </Pressable>
        </View>
      </Sheet>
    </ScreenContainer>
  );
}
