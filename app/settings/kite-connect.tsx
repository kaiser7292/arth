import { AutoSyncCard } from '@/components/broker/AutoSyncCard';
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { NO_DAY_ORDERS, type DayOrderTally } from '@/services/kite-day-orders';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, View } from 'react-native';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import Ionicons from "@expo/vector-icons/Ionicons";
import * as Linking from 'expo-linking';
import * as Clipboard from 'expo-clipboard';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';

import { Card, ScreenContainer, Text } from '@/components/ui';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { useAlert } from '@/hooks/use-alert';
import { useTheme } from '@/hooks/use-theme';
import { createBrokerAccount } from '@/services/broker-link';
import { GROWW_FILLS, growwFills } from '@/services/viveka-link';
import { formatAmount } from '@/utils/format';
import { generateTOTP, totpSecondsRemaining } from '@/utils/totp';
import { logger } from '@/utils/logger';
import {
  KITE_LOGIN_WATCHER_JS,
  buildLoginFillJs,
  buildTotpFillJs,
  getKiteLoginCandidates,
  getKiteLoginSecrets,
  getKiteVaultEntryId,
  isKiteLoginUrl,
  setKiteVaultEntryId,
} from '@/services/kite-login-autofill';
import { getVaultEntry, type VaultEntry } from '@/services/vault';
import {
  kiteHoldingRow,
  kiteMFOrderRow,
  kiteMFRow,
  kiteOrderRow,
  kitePositionRow,
  kiteSipRow,
} from '@/services/portfolio-rows';
import {
  PortfolioNoMatches,
  PortfolioSearchSort,
  PortfolioSection,
  PortfolioSummary,
  usePortfolioView,
} from '@/components/portfolio/PortfolioList';
import { saveBrokerSnapshot } from '@/services/financial-account';
import { LoadingState } from "@/components/ui";
import {
  clearKiteCredentials,
  clearKiteSession,
  exchangeRequestToken,
  getCachedHoldings,
  getCachedMFHoldings,
  getCachedMFOrders,
  getCachedOrders,
  getCachedPositions,
  getCachedSIPs,
  getCachedTotals,
  getDematAccountsForPicker,
  getKiteCredentials,
  getKiteLoginUrl,
  getLastSynced,
  getLinkedAccountId,
  getCachedDayOrders,
  isKiteAuthenticated,
  isKiteTokenExpired,
  setLinkedAccountId,
  storeKiteAccessToken,
  syncKiteData,
  type KiteHolding,
  type KiteMFHolding,
  type KiteOrder,
  type KiteMFOrder,
  type KitePosition,
  type KiteSIP,
} from '@/services/kite-connect';

export default function KiteConnectScreen() {
  const insets = useSafeAreaInsets();
  const alert = useAlert();
  // Sent here by Sync in Investments: go straight to the login, then back so that sync carries on.
  const { loginForSync } = useLocalSearchParams<{ loginForSync?: string }>();
  const loginStarted = useRef(false);
  const { colors } = useColorScheme();
  const theme = useTheme();

  // Auth state
  const [isLoading, setIsLoading]           = useState(true);
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [tokenExpired, setTokenExpired]       = useState(false);
  const [showWebView, setShowWebView]         = useState(false);
  const [loginUrl, setLoginUrl]               = useState('');
  const webViewRef = useRef<WebView>(null);
  // Android's WebView reports the redirect more than once; Zerodha's request_token is single-use,
  // so a second exchange fails with "Token is invalid or has expired" after the first succeeded.
  const exchangedTokens = useRef(new Set<string>());

  // Vault-backed login fill
  const [vaultEntry, setVaultEntry]             = useState<VaultEntry | null>(null);
  const [vaultCandidates, setVaultCandidates]   = useState<VaultEntry[]>([]);
  const [showVaultPicker, setShowVaultPicker]   = useState(false);
  const [loginTotpSecret, setLoginTotpSecret]   = useState<string | null>(null);
  const [totpNow, setTotpNow]                   = useState(Date.now());

  // Linked account
  const [linkedAccountId, setLinkedAccountIdState] = useState<string | null>(null);
  const [showAccountPicker, setShowAccountPicker]  = useState(false);
  const [pickerAccounts, setPickerAccounts]         = useState<{ id: string; label: string }[]>([]);

  // Sync state
  const [syncing, setSyncing]               = useState(false);
  const [savingSnapshot, setSavingSnapshot]   = useState(false);
  const [lastSynced, setLastSynced]           = useState<string | null>(null);
  const [holdings, setHoldings]               = useState<KiteHolding[]>([]);
  const [mfHoldings, setMFHoldings]           = useState<KiteMFHolding[]>([]);
  const [positions, setPositions]             = useState<KitePosition[]>([]);
  const [sips, setSIPs]                       = useState<KiteSIP[]>([]);
  const [orders, setOrders]                   = useState<KiteOrder[]>([]);
  const [mfOrders, setMFOrders]               = useState<KiteMFOrder[]>([]);
  const [portfolioTotal, setPortfolioTotal]   = useState(0);
  const [equityTotal, setEquityTotal]         = useState(0);
  const [mfTotal, setMFTotal]                 = useState(0);
  const [dayOrders, setDayOrders]             = useState<DayOrderTally>(NO_DAY_ORDERS);
  const [fundsAvailable, setFundsAvailable]   = useState(0);
  const [hasCachedData, setHasCachedData]     = useState(false);
  const { query, setQuery, sort, chooseSort, view } = usePortfolioView('kite');

  const load = useCallback(async () => {
    try {
      try {
        const entryId = getKiteVaultEntryId();
        setVaultEntry(entryId ? await getVaultEntry(entryId) : null);
      } catch (e) {
        logger.error('Kite: could not load the saved login', e);
      }
      const auth = await isKiteAuthenticated();
      setIsAuthenticated(auth);
      if (auth) {
        setTokenExpired(isKiteTokenExpired());
        setLinkedAccountIdState(getLinkedAccountId());
        const ls = getLastSynced();
        setLastSynced(ls);
        if (ls) {
          const cached   = getCachedHoldings();
          const cachedMF = getCachedMFHoldings();
          const totals   = getCachedTotals();
          setHoldings(cached);
          setMFHoldings(cachedMF);
          setPositions(getCachedPositions());
          setSIPs(getCachedSIPs());
          setOrders(getCachedOrders());
          setMFOrders(getCachedMFOrders());
          setPortfolioTotal(totals.portfolio);
          setDayOrders(getCachedDayOrders());
          setEquityTotal(cached.reduce((s, h) => s + (h.quantity + (h.t1_quantity ?? 0)) * h.last_price, 0));
          setMFTotal(cachedMF.reduce((s, h) => s + h.quantity * h.last_price, 0));
          setFundsAvailable(totals.funds);
          setHasCachedData(cached.length > 0 || cachedMF.length > 0);
        }
      }
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (!loginForSync || isLoading || loginStarted.current) return;
    loginStarted.current = true;
    void handleConnectPress();
    // Runs once, as soon as the screen has loaded.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loginForSync, isLoading]);

  // Coming back from the credentials screen: pick up a newly saved login.
  useFocusEffect(
    useCallback(() => {
      const entryId = getKiteVaultEntryId();
      if (!entryId) { setVaultEntry(null); return; }
      getVaultEntry(entryId).then(setVaultEntry).catch(() => {});
    }, []),
  );

  // ── Connect / reconnect ──────────────────────────────────────────────────

  const handleConnectPress = async () => {
    try {
      const credentials = await getKiteCredentials();
      if (!credentials?.apiKey) {
        alert(
          'API Key Required',
          'Enter your Kite API key first.',
          [
            { text: 'Cancel', style: 'cancel' },
            { text: 'Enter API Key', onPress: () => router.push('/settings/kite-connect-api-key' as any) },
          ],
        );
        return;
      }
      // Filling the login is a convenience: if the saved login can't be read, still open the page.
      try {
        // Read the link fresh: it may have been set on the credentials screen since this one opened.
        const entryId = getKiteVaultEntryId();
        const entry = entryId ? await getVaultEntry(entryId) : null;
        const secrets = entry ? await getKiteLoginSecrets(entry.id) : null;
        setVaultEntry(entry);
        setLoginTotpSecret(secrets?.totpSecret ?? null);
      } catch (e) {
        logger.error('Kite: could not load the saved login for filling', e);
        setVaultEntry(null);
        setLoginTotpSecret(null);
      }
      setLoginUrl(getKiteLoginUrl(credentials.apiKey));
      setShowWebView(true);
    } catch (e) {
      const reason = e instanceof Error && e.message ? e.message : String(e);
      alert('Could not start Kite login', reason);
    }
  };

  // ── Vault login entry ────────────────────────────────────────────────────

  const handleChooseVaultEntry = async () => {
    const candidates = await getKiteLoginCandidates();
    if (candidates.length === 0) {
      alert(
        'No login saved in Vault',
        'Add a Vault entry with your Zerodha user ID, password and TOTP secret first.',
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Add to Vault',
            onPress: () => router.push({
              pathname: '/vault/add',
              params: { prefill_category: 'demat', prefill_title: 'Zerodha' },
            } as any),
          },
        ],
      );
      return;
    }
    setVaultCandidates(candidates);
    setShowVaultPicker(true);
  };

  const handlePickVaultEntry = (entry: VaultEntry | null) => {
    setKiteVaultEntryId(entry?.id ?? null);
    setVaultEntry(entry);
    setShowVaultPicker(false);
  };

  // ── Login window fill ────────────────────────────────────────────────────

  useEffect(() => {
    if (!showWebView || !loginTotpSecret) return;
    const id = setInterval(() => setTotpNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [showWebView, loginTotpSecret]);

  const handleWebViewMessage = async (event: WebViewMessageEvent) => {
    if (!vaultEntry || !isKiteLoginUrl(event.nativeEvent.url)) return;
    let msg: { arth?: string; type?: string };
    try {
      msg = JSON.parse(event.nativeEvent.data);
    } catch {
      return;
    }
    if (msg.arth !== 'kite-login') return;

    const secrets = await getKiteLoginSecrets(vaultEntry.id);
    if (!secrets) return;

    if (msg.type === 'login_form' && (secrets.userId || secrets.password)) {
      webViewRef.current?.injectJavaScript(buildLoginFillJs(secrets.userId, secrets.password));
    } else if (msg.type === 'totp_form' && secrets.totpSecret) {
      // A code about to roll over would likely be rejected; wait for the next one.
      const secsLeft = totpSecondsRemaining();
      const delayMs = secsLeft <= 3 ? secsLeft * 1000 + 300 : 0;
      setTimeout(() => {
        webViewRef.current?.injectJavaScript(buildTotpFillJs(generateTOTP(secrets.totpSecret!)));
      }, delayMs);
    }
  };

  const handleDisconnect = () => {
    alert(
      'Disconnect Kite',
      'This will clear all Kite credentials and cached data.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Disconnect',
          style: 'destructive',
          onPress: async () => {
            await clearKiteSession();
            setIsAuthenticated(false);
            setTokenExpired(false);
            setLinkedAccountIdState(null);
            setHoldings([]);
            setMFHoldings([]);
            setPositions([]);
            setSIPs([]);
            setOrders([]);
            setMFOrders([]);
            setPortfolioTotal(0);
            setEquityTotal(0);
            setMFTotal(0);
            setFundsAvailable(0);
            setLastSynced(null);
            setHasCachedData(false);
          },
        },
      ],
    );
  };

  // ── WebView OAuth ────────────────────────────────────────────────────────

  const handleWebViewNavChange = async (navState: any) => {
    const url = navState.url;
    if (!url.includes('request_token=')) return;

    setShowWebView(false);
    setLoginTotpSecret(null);
    const parsed = Linking.parse(url);
    const requestToken = parsed.queryParams?.request_token as string;
    if (!requestToken) {
      alert('Error', 'Authentication failed or was cancelled');
      return;
    }
    if (exchangedTokens.current.has(requestToken)) return;
    exchangedTokens.current.add(requestToken);

    let connected = false;
    try {
      setIsLoading(true);
      const credentials = await exchangeRequestToken(requestToken);
      await storeKiteAccessToken(credentials);
      setIsAuthenticated(true);
      setTokenExpired(false);
      connected = true;
    } catch (err: any) {
      alert('Could not connect to Kite', err?.message || 'Failed to complete authentication');
    } finally {
      setIsLoading(false);
    }
    if (connected && loginForSync && router.canGoBack()) {
      router.back();
      return;
    }
    if (connected) await handleSync();
  };

  // ── Sync ─────────────────────────────────────────────────────────────────

  const handleSync = async () => {
    setSyncing(true);
    try {
      const result = await syncKiteData();

      // If no account was auto-linked, show the picker
      if (!result.linkedAccountId) {
        const accounts = await getDematAccountsForPicker();
        setPickerAccounts(accounts);
        setShowAccountPicker(true);
        setSyncing(false);
        return;
      }

      setLinkedAccountIdState(result.linkedAccountId);
      setHoldings(result.holdings);
      setMFHoldings(result.mfHoldings);
      setPositions(result.positions);
      setSIPs(result.sips);
      setOrders(result.orders);
      setMFOrders(result.mfOrders);
      setPortfolioTotal(result.portfolioTotal);
      setDayOrders(result.dayOrders ?? NO_DAY_ORDERS);
      setEquityTotal(result.equityTotal);
      setMFTotal(result.mfTotal);
      setFundsAvailable(result.fundsAvailable);
      setLastSynced(result.syncedAt);
      setHasCachedData(true);
    } catch (err: any) {
      const msg: string = err.message ?? '';
      const isAuthError = msg === 'TOKEN_EXPIRED'
        || msg.toLowerCase().includes('access token')
        || msg.toLowerCase().includes('api key')
        || msg.toLowerCase().includes('invalid token')
        || msg.toLowerCase().includes('token expired');

      if (isAuthError) {
        setTokenExpired(true);
        alert('Session expired', 'Your Kite session has expired. Tap "Reconnect" to log in again.');
      } else if (msg === 'NO_ACCOUNT_LINKED') {
        const accounts = await getDematAccountsForPicker();
        setPickerAccounts(accounts);
        setShowAccountPicker(true);
      } else {
        alert('Sync failed', msg || 'Could not fetch data from Kite');
      }
    } finally {
      setSyncing(false);
    }
  };

  // ── Update snapshot ──────────────────────────────────────────────────────

  const handleUpdateSnapshot = async () => {
    if (!linkedAccountId) {
      alert('No account linked', 'Link a demat account first by tapping Sync Now.');
      return;
    }
    setSavingSnapshot(true);
    try {
      // Portfolio and funds are always saved together; funds of 0 are saved as 0.
      const saved = await saveBrokerSnapshot(linkedAccountId, portfolioTotal, fundsAvailable);
      alert('Snapshot saved', `Portfolio ${formatAmount(saved.portfolio)} and funds ${formatAmount(saved.fund)} saved for today.`);
    } catch (err: any) {
      alert('Error', err.message || 'Failed to save snapshot');
    } finally {
      setSavingSnapshot(false);
    }
  };

  // ── Account picker ────────────────────────────────────────────────────────

  // No account to pick (or none of them is it): make one named Zerodha, numbered with the Kite user
  // ID so future syncs find it by themselves, and link it.
  const handleCreateAccount = async () => {
    try {
      const creds = await getKiteCredentials();
      const id = await createBrokerAccount("kite", creds?.userId ?? null);
      await handlePickAccount(id);
    } catch (e) {
      alert("Couldn't create the account", e instanceof Error ? e.message : String(e));
    }
  };

  const handlePickAccount = async (id: string) => {
    if (growwFills(id)) return alert(...GROWW_FILLS);
    setLinkedAccountId(id);
    setLinkedAccountIdState(id);
    setShowAccountPicker(false);
    // Re-run sync now that we have an account
    await handleSync();
  };

  // ── Helpers ───────────────────────────────────────────────────────────────

  const formatSyncTime = (iso: string | null) => {
    if (!iso) return null;
    const d = new Date(iso);
    const today = new Date();
    const isToday = d.toDateString() === today.toDateString();
    const time = d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
    return isToday ? `Today ${time}` : `${d.toLocaleDateString('en-IN')} ${time}`;
  };

  // ── WebView view ──────────────────────────────────────────────────────────

  if (showWebView) {
    return (
      <View style={{ flex: 1, backgroundColor: theme.background }}>
        {loginTotpSecret && (() => {
          const code = generateTOTP(loginTotpSecret, totpNow);
          const secsLeft = totpSecondsRemaining(totpNow);
          return (
            <View
              className="flex-row items-center px-4 py-2.5"
              style={{ backgroundColor: theme.alpha('primary', 0.1), borderBottomWidth: 1, borderBottomColor: theme.border }}
            >
              <Ionicons name="lock-closed-outline" size={14} color={theme.primary} />
              <Text className="text-label text-muted-foreground ml-2">TOTP from Vault</Text>
              <Text className="text-body font-bold text-foreground font-mono tracking-widest ml-3 flex-1">
                {code.slice(0, 3)} {code.slice(3)}
              </Text>
              <Text
                className="text-label mr-3"
                style={{ color: secsLeft <= 5 ? theme.danger : theme.mutedForeground, fontVariant: ['tabular-nums'] }}
              >
                {secsLeft}s
              </Text>
              <Pressable onPress={() => Clipboard.setStringAsync(code)} hitSlop={8}>
                <Text className="text-label font-semibold" style={{ color: theme.primary }}>Copy</Text>
              </Pressable>
            </View>
          );
        })()}
        <WebView
          ref={webViewRef}
          source={{ uri: loginUrl }}
          onNavigationStateChange={handleWebViewNavChange}
          injectedJavaScript={vaultEntry ? KITE_LOGIN_WATCHER_JS : undefined}
          onMessage={handleWebViewMessage}
          javaScriptEnabled
          domStorageEnabled
          startInLoadingState
        />
      </View>
    );
  }

  // ── Loading ───────────────────────────────────────────────────────────────

  if (isLoading) {
    return (
      <ScreenContainer padTop={false}>
        <LoadingState />
      </ScreenContainer>
    );
  }

  // ── Main UI ───────────────────────────────────────────────────────────────

  const isConnected = isAuthenticated && !tokenExpired;

  const stockRows = view(holdings.map(kiteHoldingRow));
  const mfRows = view(mfHoldings.map(kiteMFRow));
  const positionRows = view(positions.map(kitePositionRow));
  const sipRows = view(sips.map(kiteSipRow));
  const orderRows = view(orders.map(kiteOrderRow), false);
  const mfOrderRows = view(mfOrders.map(kiteMFOrderRow), false);
  const allRowCount = holdings.length + mfHoldings.length + positions.length + sips.length + orders.length + mfOrders.length;
  const visibleRowCount = stockRows.length + mfRows.length + positionRows.length + sipRows.length + orderRows.length + mfOrderRows.length;
  const investedTotal =
    holdings.reduce((sum, h) => sum + (h.quantity + (h.t1_quantity ?? 0)) * h.average_price, 0) +
    mfHoldings.reduce((sum, h) => sum + h.quantity * h.average_price, 0);

  return (
    <ScreenContainer padTop={false}>
      {allRowCount > 0 && <PortfolioSearchSort query={query} onQuery={setQuery} sort={sort} onSort={chooseSort} />}
      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: 40 }}>

        {/* ── Status card ── */}
        <Card className="mx-4 mt-3 mb-3">
          <View className="flex-row items-center justify-between">
            <View className="flex-row items-center flex-1">
              <View
                className="w-2 h-2 rounded-full mr-2"
                style={{
                  backgroundColor: isConnected
                    ? theme.success
                    : tokenExpired
                    ? theme.warning
                    : theme.mutedForeground,
                }}
              />
              <View className="flex-1">
                <Text className="text-body font-semibold text-foreground">
                  {!isAuthenticated ? 'Not connected' : tokenExpired ? 'Session expired' : 'Connected'}
                </Text>
                <Text className="text-label text-muted-foreground mt-0.5">
                  {!isAuthenticated
                    ? 'Tap Connect to link your Kite account'
                    : tokenExpired
                    ? 'Session expired — tap Reconnect'
                    : lastSynced
                    ? `Last synced ${formatSyncTime(lastSynced)}`
                    : 'Not yet synced'}
                </Text>
              </View>
            </View>
            {!isAuthenticated ? (
              <Pressable
                onPress={handleConnectPress}
                className="flex-row items-center px-3 py-2 rounded-control"
                style={{ backgroundColor: theme.primary }}
              >
                <Ionicons name="link-outline" size={16} color="#fff" />
                <Text className="text-white text-label font-semibold ml-1">Connect</Text>
              </Pressable>
            ) : tokenExpired ? (
              <Pressable
                onPress={handleConnectPress}
                className="flex-row items-center px-3 py-2 rounded-control"
                style={{ backgroundColor: theme.warning }}
              >
                <Ionicons name="refresh-outline" size={16} color="#fff" />
                <Text className="text-white text-label font-semibold ml-1">Reconnect</Text>
              </Pressable>
            ) : (
              <Pressable
                onPress={handleSync}
                disabled={syncing}
                className="flex-row items-center px-3 py-2 rounded-control"
                style={{ backgroundColor: theme.primary, opacity: syncing ? 0.7 : 1 }}
              >
                {syncing ? (
                  <ActivityIndicator size="small" color="#fff" />
                ) : (
                  <>
                    <Ionicons name="sync-outline" size={16} color="#fff" />
                    <Text className="text-white text-label font-semibold ml-1">Sync</Text>
                  </>
                )}
              </Pressable>
            )}
          </View>
        </Card>

        {isAuthenticated && <AutoSyncCard broker="kite" />}

        {/* ── Login from Vault ── */}
        <Card className="mx-4 mb-3">
          <Pressable onPress={handleChooseVaultEntry} className="flex-row items-center">
            <Ionicons
              name="lock-closed-outline"
              size={16}
              color={vaultEntry ? theme.primary : theme.mutedForeground}
            />
            <View className="flex-1 ml-3">
              <Text className="text-body font-semibold text-foreground">Fill login from Vault</Text>
              <Text className="text-label text-muted-foreground mt-0.5">
                {vaultEntry
                  ? `Using "${vaultEntry.title}" — user ID, password and TOTP are filled in for you`
                  : 'Off — tap to choose a Vault entry'}
              </Text>
            </View>
            <Ionicons name="chevron-forward" size={14} color={theme.mutedForeground} />
          </Pressable>
        </Card>

        {/* ── Holdings ── */}
        {hasCachedData && (
          <>
            <PortfolioSummary
              current={portfolioTotal}
              breakdown={[
                { label: 'Stocks', value: equityTotal },
                { label: 'Mutual funds', value: mfTotal },
                // Not in holdings until the day ends, so it's added here (a sell takes away).
                { label: "Today's orders", value: dayOrders.holdingsChange },
              ].filter((b) => b.value !== 0)}
              invested={investedTotal}
              funds={fundsAvailable}
              onSaveSnapshot={handleUpdateSnapshot}
              saving={savingSnapshot}
              saveDisabled={!linkedAccountId}
            />
            {dayOrders.count > 0 && (
              <Text className="text-label text-muted-foreground mx-4 mb-3">
                Today: bought {formatAmount(dayOrders.bought)}, sold {formatAmount(dayOrders.sold)}. Included above until they reach your holdings.
              </Text>
            )}

            <PortfolioSection title="Stocks" rows={stockRows} total={holdings.length} />
            <PortfolioSection title="Mutual funds" rows={mfRows} total={mfHoldings.length} />
            <PortfolioSection title="Open positions" rows={positionRows} total={positions.length} />
            <PortfolioSection title="Active SIPs" rows={sipRows} total={sips.length} />
            <PortfolioSection title="Recent stock orders" rows={orderRows} total={orders.length} />
            <PortfolioSection title="Recent MF orders" rows={mfOrderRows} total={mfOrders.length} />
            {query.trim() !== '' && visibleRowCount === 0 && allRowCount > 0 && (
              <PortfolioNoMatches query={query} />
            )}
          </>
        )}

        {/* ── Manage card ── */}
        {isAuthenticated && (
          <Card className="mx-4 mt-1 mb-3">
            <Pressable
              onPress={() => router.push('/settings/kite-connect-api-key' as any)}
              className="flex-row items-center py-2.5 border-b border-border"
            >
              <Ionicons name="key-outline" size={16} color={theme.foreground} />
              <Text className="text-meta text-foreground ml-3 flex-1">Update API Key</Text>
              <Ionicons name="chevron-forward" size={14} color={theme.mutedForeground} />
            </Pressable>
            <Pressable onPress={handleDisconnect} className="flex-row items-center py-2.5">
              <Ionicons name="log-out-outline" size={16} color={theme.danger} />
              <Text className="text-body font-medium ml-3" style={{ color: theme.danger }}>
                Disconnect Kite
              </Text>
            </Pressable>
          </Card>
        )}

      </ScrollView>

      {/* ── Account picker modal ── */}
      <Modal visible={showAccountPicker} transparent animationType="slide">
        <View className="flex-1 justify-end" style={{ backgroundColor: 'rgba(0,0,0,0.5)', paddingBottom: insets.bottom }}>
          <View style={{ backgroundColor: theme.background, borderRadius: 16, padding: 20, maxHeight: '70%' }}>
            <Text className="text-body font-bold text-foreground mb-1">Link demat account</Text>
            <Text className="text-label text-muted-foreground mb-4">
              Which account is your Zerodha demat? This is a one-time setup.
            </Text>
            <ScrollView>
              {pickerAccounts.map((a) => (
                <Pressable
                  key={a.id}
                  onPress={() => handlePickAccount(a.id)}
                  className="py-3 border-b border-border flex-row items-center"
                >
                  <Ionicons name="trending-up-outline" size={16} color={theme.mutedForeground} style={{ marginRight: 10 }} />
                  <Text className="text-meta text-foreground flex-1">{a.label}</Text>
                  <Ionicons name="chevron-forward" size={14} color={theme.mutedForeground} />
                </Pressable>
              ))}
              {pickerAccounts.length === 0 && (
                <Text className="text-meta text-muted-foreground text-center py-4">
                  You don't have a demat account in Arth yet.
                </Text>
              )}
            </ScrollView>
          <Pressable
            onPress={() => void handleCreateAccount()}
            className="mt-3 py-3 rounded-control flex-row items-center justify-center"
            style={{ borderWidth: 1.5, borderColor: theme.primary }}
            accessibilityRole="button"
          >
            <Ionicons name="add-circle-outline" size={18} color={theme.primary} />
            <Text className="text-body font-semibold ml-2" style={{ color: theme.primary }}>
              Create a Zerodha account and link it
            </Text>
          </Pressable>
            <Pressable
              onPress={() => setShowAccountPicker(false)}
              className="mt-4 py-3 items-center"
            >
              <Text className="text-meta text-muted-foreground">Cancel</Text>
            </Pressable>
          </View>
        </View>
      </Modal>

      {/* ── Vault entry picker modal ── */}
      <Modal visible={showVaultPicker} transparent animationType="slide">
        <View className="flex-1 justify-end" style={{ backgroundColor: 'rgba(0,0,0,0.5)', paddingBottom: insets.bottom }}>
          <View style={{ backgroundColor: theme.background, borderRadius: 16, padding: 20, maxHeight: '70%' }}>
            <Text className="text-body font-bold text-foreground mb-1">Zerodha login from Vault</Text>
            <Text className="text-label text-muted-foreground mb-4">
              Pick the entry with your Zerodha user ID and password. Add a TOTP secret to it to fill the code too.
            </Text>
            <ScrollView>
              {vaultCandidates.map((e) => {
                const selected = vaultEntry?.id === e.id;
                return (
                  <Pressable
                    key={e.id}
                    onPress={() => handlePickVaultEntry(e)}
                    className="py-3 border-b border-border flex-row items-center"
                  >
                    <Ionicons name="lock-closed-outline" size={16} color={selected ? theme.primary : theme.mutedForeground} style={{ marginRight: 10 }} />
                    <View className="flex-1">
                      <Text className="text-meta text-foreground" style={selected ? { color: theme.primary } : undefined}>{e.title}</Text>
                      <Text className="text-label text-muted-foreground">{e.username || e.phone || e.email}</Text>
                    </View>
                    {selected && <Ionicons name="checkmark" size={16} color={theme.primary} />}
                  </Pressable>
                );
              })}
            </ScrollView>
            {vaultEntry && (
              <Pressable onPress={() => handlePickVaultEntry(null)} className="mt-4 py-3 items-center">
                <Text className="text-body font-medium" style={{ color: theme.danger }}>Stop filling from Vault</Text>
              </Pressable>
            )}
            <Pressable onPress={() => setShowVaultPicker(false)} className="mt-2 py-3 items-center">
              <Text className="text-meta text-muted-foreground">Cancel</Text>
            </Pressable>
          </View>
        </View>
      </Modal>
    </ScreenContainer>
  );
}
