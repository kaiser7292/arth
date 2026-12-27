import { NO_DAY_ORDERS, tallyDayOrders, type DayOrderTally } from '@/services/kite-day-orders';
import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { settingsStorage } from '@/services/storage';
import { getBrokerLinkedAccount } from '@/services/broker-link';
import { getDatabase } from '@/database';
import { DEFAULT_USER_ID } from '@/constants/app';
import { logger } from '@/utils/logger';

const KITE_API_KEY       = 'kite_api_key';
const KITE_API_SECRET    = 'kite_api_secret';
const KITE_ACCESS_TOKEN  = 'kite_access_token';
const KITE_USER_ID       = 'kite_user_id';
const KITE_PUBLIC_TOKEN  = 'kite_public_token';

const MMKV_LINKED_ACCOUNT    = 'kite_linked_account_id';
const MMKV_TOKEN_EXPIRY      = 'kite_token_expiry';        // Unix ms of next 6 AM
const MMKV_LAST_SYNCED       = 'kite_last_synced';         // ISO string
const MMKV_HOLDINGS_CACHE    = 'kite_holdings_cache';      // JSON — equity
const MMKV_MF_HOLDINGS_CACHE = 'kite_mf_holdings_cache';  // JSON — mutual funds
const MMKV_PORTFOLIO_TOTAL   = 'kite_portfolio_total';     // number string (equity + MF)
const MMKV_FUNDS_TOTAL       = 'kite_funds_total';         // number string
const MMKV_DAY_ORDERS_CACHE  = 'kite_day_orders_cache';
const MMKV_POSITIONS_CACHE   = 'kite_positions_cache';     // JSON — net positions
const MMKV_SIPS_CACHE        = 'kite_sips_cache';          // JSON — active SIPs
const MMKV_ORDERS_CACHE      = 'kite_orders_cache';        // JSON — recent equity orders
const MMKV_MF_ORDERS_CACHE   = 'kite_mf_orders_cache';    // JSON — recent MF orders

const KITE_API   = 'https://api.kite.trade';

// ── Public types ────────────────────────────────────────────────────────────

export interface KiteCredentials {
  apiKey: string;
  accessToken?: string;
  userId?: string;
  publicToken?: string;
}

export interface KiteOAuthResponse {
  access_token: string;
  user_id: string;
  public_token: string;
}

export interface KiteHolding {
  tradingsymbol: string;
  exchange: string;
  isin: string;
  quantity: number;       // Settled (T+0) quantity
  t1_quantity: number;    // Pending settlement (T+1) — recently purchased, not yet in DEMAT
  average_price: number;
  last_price: number;
  close_price: number;
  pnl: number;
  day_change_percentage: number;
}

export interface KiteMFHolding {
  folio: string | null;
  fund: string;          // Full fund name
  tradingsymbol: string; // ISIN
  average_price: number; // Avg NAV
  last_price: number;    // Current NAV
  last_price_date: string;
  quantity: number;      // Units held
  pnl: number;
  pledged_quantity: number;
}

export interface KitePosition {
  tradingsymbol: string;
  exchange: string;
  product: string;
  quantity: number;           // net qty; negative = short
  buy_quantity: number;
  sell_quantity: number;
  average_price: number;
  last_price: number;
  pnl: number;
  day_change_percentage: number;
}

export interface KiteSIP {
  sip_id: string;
  fund: string;
  tradingsymbol: string;
  status: string;             // 'active' | 'paused' | 'cancelled'
  frequency: string;          // 'monthly' | 'weekly' etc.
  instalment_amount: number;
  instalments_remaining: number;
  next_instalment: string;    // YYYY-MM-DD
  instalment_day: number;
}

export interface KiteOrder {
  order_id: string;
  tradingsymbol: string;
  exchange: string;
  transaction_type: string;   // 'BUY' | 'SELL'
  order_type: string;         // 'MARKET' | 'LIMIT'
  product: string;
  quantity: number;
  price: number;
  average_price: number;
  filled_quantity: number;
  status: string;             // 'COMPLETE' | 'REJECTED' | 'CANCELLED' | 'OPEN' etc.
  order_timestamp: string;
}

export interface KiteMFOrder {
  order_id: string;
  fund: string;
  tradingsymbol: string;
  status: string;             // 'CONFIRMED' | 'REJECTED' | 'CANCELLED'
  order_type?: string;        // not in Kite's /mf/orders response; kept for older caches
  transaction_type?: string;  // 'BUY' | 'SELL'
  average_price?: number;
  amount: number;
  quantity: number;
  price: number;              // NAV at order time
  order_timestamp: string;
  folio: string | null;
  last_price: number;
}

export interface KiteSyncResult {
  holdings: KiteHolding[];       // Equity
  mfHoldings: KiteMFHolding[];   // Mutual funds
  positions: KitePosition[];     // Net open positions
  sips: KiteSIP[];               // Active SIPs
  orders: KiteOrder[];           // Recent equity orders
  mfOrders: KiteMFOrder[];       // Recent MF orders
  portfolioTotal: number;        // equity + MF market value + today's filled delivery orders
  dayOrders: DayOrderTally;
  equityTotal: number;
  mfTotal: number;
  fundsAvailable: number;        // equity cash margin
  linkedAccountId: string;
  syncedAt: string;
}

// ── Credential helpers (unchanged) ─────────────────────────────────────────

export async function storeKiteApiKey(apiKey: string): Promise<void> {
  await SecureStore.setItemAsync(KITE_API_KEY, apiKey);
}

/**
 * Secure storage can refuse to decrypt a value (after a restore, or when the phone's keystore
 * changes). Treat that as "not saved" so the user is asked to enter it again, not shown an error.
 */
async function readSecure(key: string): Promise<string | null> {
  try {
    return await SecureStore.getItemAsync(key);
  } catch (e) {
    logger.error(`Kite: could not read ${key} from secure storage`, e);
    return null;
  }
}

export async function getKiteApiKey(): Promise<string | null> {
  return readSecure(KITE_API_KEY);
}

/**
 * The user's own Kite Connect API secret (bring-your-own-key). It never leaves the phone:
 * only a SHA-256 checksum derived from it is sent to Zerodha during login.
 */
export async function storeKiteApiSecret(apiSecret: string): Promise<void> {
  await SecureStore.setItemAsync(KITE_API_SECRET, apiSecret);
}

export async function getKiteApiSecret(): Promise<string | null> {
  return readSecure(KITE_API_SECRET);
}

/**
 * Store OAuth credentials and record token expiry (next 6 AM).
 */
export async function storeKiteAccessToken(credentials: KiteOAuthResponse): Promise<void> {
  await SecureStore.setItemAsync(KITE_ACCESS_TOKEN, credentials.access_token);
  await SecureStore.setItemAsync(KITE_USER_ID, credentials.user_id);
  await SecureStore.setItemAsync(KITE_PUBLIC_TOKEN, credentials.public_token);

  // Token expires at 6 AM the next day (Zerodha regulatory requirement).
  const expiry = nextSixAM();
  settingsStorage.set(MMKV_TOKEN_EXPIRY, expiry.toString());
}

export async function getKiteCredentials(): Promise<KiteCredentials | null> {
  const apiKey = await getKiteApiKey();
  if (!apiKey) return null;
  const accessToken  = await readSecure(KITE_ACCESS_TOKEN);
  const userId       = await readSecure(KITE_USER_ID);
  const publicToken  = await readSecure(KITE_PUBLIC_TOKEN);
  return {
    apiKey,
    accessToken:  accessToken  || undefined,
    userId:       userId       || undefined,
    publicToken:  publicToken  || undefined,
  };
}

/** Clear session tokens + cached data. Keeps the API key (no re-entry) and the linked account. */
export async function clearKiteSession(): Promise<void> {
  await SecureStore.deleteItemAsync(KITE_ACCESS_TOKEN);
  await SecureStore.deleteItemAsync(KITE_USER_ID);
  await SecureStore.deleteItemAsync(KITE_PUBLIC_TOKEN);
  settingsStorage.delete(MMKV_TOKEN_EXPIRY);
  settingsStorage.delete(MMKV_LAST_SYNCED);
  settingsStorage.delete(MMKV_HOLDINGS_CACHE);
  settingsStorage.delete(MMKV_MF_HOLDINGS_CACHE);
  settingsStorage.delete(MMKV_PORTFOLIO_TOTAL);
  settingsStorage.delete(MMKV_FUNDS_TOTAL);
  settingsStorage.delete(MMKV_POSITIONS_CACHE);
  settingsStorage.delete(MMKV_SIPS_CACHE);
  settingsStorage.delete(MMKV_ORDERS_CACHE);
  settingsStorage.delete(MMKV_MF_ORDERS_CACHE);
  // The linked account stays: it's which of your accounts Zerodha's value goes into, not part of the
  // login, so connecting again carries on where it was.
}

/** Full wipe including the API key. Use only from the API key screen when the user explicitly removes it. */
export async function clearKiteCredentials(): Promise<void> {
  await SecureStore.deleteItemAsync(KITE_API_KEY);
  await SecureStore.deleteItemAsync(KITE_API_SECRET);
  await clearKiteSession();
}

/**
 * Exchange the one-time request_token for an access_token, directly with Zerodha.
 *
 * Kite's token API needs checksum = SHA-256(api_key + request_token + api_secret). Zerodha
 * asks public apps not to embed *their* api_secret; with bring-your-own-key each user
 * supplies their own secret, kept encrypted on their phone, so no server is involved.
 */
export async function exchangeRequestToken(requestToken: string): Promise<KiteOAuthResponse> {
  const apiKey = await getKiteApiKey();
  const apiSecret = await getKiteApiSecret();
  if (!apiKey || !apiSecret) {
    throw new Error('Add your Kite API key and API secret in Zerodha credentials, then connect again.');
  }
  const checksum = await Crypto.digestStringAsync(
    Crypto.CryptoDigestAlgorithm.SHA256,
    apiKey + requestToken + apiSecret,
  );
  const body = `api_key=${encodeURIComponent(apiKey)}&request_token=${encodeURIComponent(requestToken)}&checksum=${checksum}`;
  const response = await fetch(`${KITE_API}/session/token`, {
    method: 'POST',
    headers: { 'X-Kite-Version': '3', 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  let json: any = null;
  try {
    json = await response.json();
  } catch {
    /* non-JSON error page */
  }
  if (!response.ok || json?.status !== 'success' || !json?.data?.access_token) {
    throw new Error(json?.message || `Zerodha rejected the login (HTTP ${response.status}). Check your API key and secret.`);
  }
  const { access_token, user_id, public_token } = json.data;
  return { access_token, user_id, public_token };
}

export async function isKiteAuthenticated(): Promise<boolean> {
  const creds = await getKiteCredentials();
  return !!(creds?.apiKey && creds?.accessToken);
}

export function getKiteLoginUrl(apiKey: string): string {
  return `https://kite.zerodha.com/connect/login?api_key=${apiKey}&v=3`;
}

// ── Token expiry ────────────────────────────────────────────────────────────

/** Returns true when the stored access_token has expired (past 6 AM today). */
export function isKiteTokenExpired(): boolean {
  const expiry = settingsStorage.getString(MMKV_TOKEN_EXPIRY);
  if (!expiry) return true; // no expiry = token state unknown, force re-login
  return Date.now() > parseInt(expiry, 10);
}

function nextSixAM(): number {
  const d = new Date();
  // If it's already past 6 AM today, next expiry is tomorrow 6 AM.
  // If it's before 6 AM today, expiry is today 6 AM.
  if (d.getHours() >= 6) d.setDate(d.getDate() + 1);
  d.setHours(6, 0, 0, 0);
  return d.getTime();
}

// ── Linked account ──────────────────────────────────────────────────────────

export function getLinkedAccountId(): string | null {
  return settingsStorage.getString(MMKV_LINKED_ACCOUNT) ?? null;
}

export function setLinkedAccountId(id: string): void {
  settingsStorage.set(MMKV_LINKED_ACCOUNT, id);
}

export function clearLinkedAccountId(): void {
  settingsStorage.delete(MMKV_LINKED_ACCOUNT);
}

/**
 * Auto-match: find a demat account whose account_number or account_identifier
 * contains the Kite user_id (e.g. "ZA1234"). Returns null if no match.
 */
export async function findLinkedAccountByKiteUserId(kiteUserId: string): Promise<string | null> {
  const db = getDatabase();
  const pattern = `%${kiteUserId}%`;
  const row = await db.getFirstAsync<{ id: string }>(
    `SELECT id FROM financial_accounts
     WHERE user_id = ?
       AND (account_type = 'demat' OR account_type = 'investment')
       AND is_active = 1
       AND (
         LOWER(account_number) LIKE LOWER(?)
         OR LOWER(account_identifier) LIKE LOWER(?)
       )
     LIMIT 1;`,
    DEFAULT_USER_ID,
    pattern,
    pattern,
  );
  // Never the account Groww was given: that one is filled from Viveka.
  return row && row.id !== getBrokerLinkedAccount('groww') ? row.id : null;
}

/** All open demat/investment accounts — used for the manual link picker. Closing an account leaves is_active at 1. */
export async function getDematAccountsForPicker(): Promise<{ id: string; label: string }[]> {
  const db = getDatabase();
  const rows = await db.getAllAsync<{
    id: string;
    account_label: string | null;
    bank_name: string;
    account_number: string | null;
  }>(
    `SELECT id, account_label, bank_name, account_number
     FROM financial_accounts
     WHERE user_id = ?
       AND (account_type = 'demat' OR account_type = 'investment')
       AND is_active = 1 AND closed_at IS NULL
     ORDER BY bank_name ASC;`,
    DEFAULT_USER_ID,
  );
  return rows.map(r => ({
    id: r.id,
    label: [r.account_label || r.bank_name, r.account_number].filter(Boolean).join(' · '),
  }));
}

// ── Last synced / cache ─────────────────────────────────────────────────────

export function getLastSynced(): string | null {
  return settingsStorage.getString(MMKV_LAST_SYNCED) ?? null;
}

export function getCachedHoldings(): KiteHolding[] {
  const raw = settingsStorage.getString(MMKV_HOLDINGS_CACHE);
  if (!raw) return [];
  try { return JSON.parse(raw); } catch { return []; }
}

export function getCachedMFHoldings(): KiteMFHolding[] {
  const raw = settingsStorage.getString(MMKV_MF_HOLDINGS_CACHE);
  if (!raw) return [];
  try { return JSON.parse(raw); } catch { return []; }
}

export function getCachedTotals(): { portfolio: number; funds: number } {
  return {
    portfolio: parseFloat(settingsStorage.getString(MMKV_PORTFOLIO_TOTAL) ?? '0') || 0,
    funds:     parseFloat(settingsStorage.getString(MMKV_FUNDS_TOTAL)     ?? '0') || 0,
  };
}

export function getCachedDayOrders(): DayOrderTally {
  const raw = settingsStorage.getString(MMKV_DAY_ORDERS_CACHE);
  if (!raw) return NO_DAY_ORDERS;
  try { return JSON.parse(raw); } catch { return NO_DAY_ORDERS; }
}

export function getCachedPositions(): KitePosition[] {
  const raw = settingsStorage.getString(MMKV_POSITIONS_CACHE);
  if (!raw) return [];
  try { return JSON.parse(raw); } catch { return []; }
}

export function getCachedSIPs(): KiteSIP[] {
  const raw = settingsStorage.getString(MMKV_SIPS_CACHE);
  if (!raw) return [];
  try { return JSON.parse(raw); } catch { return []; }
}

export function getCachedOrders(): KiteOrder[] {
  const raw = settingsStorage.getString(MMKV_ORDERS_CACHE);
  if (!raw) return [];
  try { return JSON.parse(raw); } catch { return []; }
}

export function getCachedMFOrders(): KiteMFOrder[] {
  const raw = settingsStorage.getString(MMKV_MF_ORDERS_CACHE);
  if (!raw) return [];
  try { return JSON.parse(raw); } catch { return []; }
}

// ── Kite API calls ──────────────────────────────────────────────────────────

function kiteHeaders(apiKey: string, accessToken: string): Record<string, string> {
  return {
    'Authorization': `token ${apiKey}:${accessToken}`,
    'X-Kite-Version': '3',
    'Content-Type': 'application/json',
  };
}

async function kiteGet<T>(path: string, apiKey: string, accessToken: string): Promise<T> {
  const res = await fetch(`${KITE_API}${path}`, {
    headers: kiteHeaders(apiKey, accessToken),
  });
  const json = await res.json();
  if (json.status !== 'success') {
    throw new Error(json.message || `Kite API error on ${path}`);
  }
  return json.data as T;
}

/**
 * What can't be fetched later: today's trades (Kite's list only holds today) and today's money in and
 * out. Fund orders go back 7 days. Holdings come along to check nothing was missed.
 */
export async function getKiteDayRecords(): Promise<{
  trades: Record<string, unknown>[];
  mfOrders: Record<string, unknown>[];
  holdings: Record<string, unknown>[];
  payin: number;
  payout: number;
}> {
  const creds = await getKiteCredentials();
  if (!creds?.accessToken || !creds?.apiKey) throw new Error('Not connected to Kite');
  if (isKiteTokenExpired()) throw new Error('TOKEN_EXPIRED');
  const { apiKey, accessToken } = creds;
  const [trades, mfOrders, holdings, margins] = await Promise.all([
    kiteGet<Record<string, unknown>[]>('/trades', apiKey, accessToken),
    kiteGet<Record<string, unknown>[]>('/mf/orders', apiKey, accessToken),
    kiteGet<Record<string, unknown>[]>('/portfolio/holdings', apiKey, accessToken),
    kiteGet<{ equity?: { available?: { intraday_payin?: number }; utilised?: { payout?: number } } }>('/user/margins', apiKey, accessToken),
  ]);
  return {
    trades: trades ?? [],
    mfOrders: mfOrders ?? [],
    holdings: holdings ?? [],
    payin: margins.equity?.available?.intraday_payin ?? 0,
    payout: margins.equity?.utilised?.payout ?? 0,
  };
}

/**
 * Fetch holdings + margins from Kite, resolve the linked account,
 * cache results in MMKV, and return the sync result.
 *
 * Does NOT write a snapshot — that is a separate manual step.
 */
export async function syncKiteData(): Promise<KiteSyncResult> {
  const creds = await getKiteCredentials();
  if (!creds?.accessToken || !creds?.apiKey) {
    throw new Error('Not connected to Kite');
  }
  if (isKiteTokenExpired()) {
    throw new Error('TOKEN_EXPIRED');
  }

  const { apiKey, accessToken } = creds;

  // Fetch all endpoints in parallel
  const [
    profile,
    holdingsRaw,
    mfHoldingsRaw,
    margins,
    positionsRaw,
    sipsRaw,
    ordersRaw,
    mfOrdersRaw,
  ] = await Promise.all([
    kiteGet<{ user_id: string }>('/user/profile', apiKey, accessToken),
    kiteGet<KiteHolding[]>('/portfolio/holdings', apiKey, accessToken),
    kiteGet<KiteMFHolding[]>('/mf/holdings', apiKey, accessToken),
    kiteGet<{ equity: { available: { cash?: number; live_balance?: number }; net?: number } }>('/user/margins', apiKey, accessToken),
    kiteGet<{ net: KitePosition[]; day: KitePosition[] }>('/portfolio/positions', apiKey, accessToken),
    kiteGet<KiteSIP[]>('/mf/sips', apiKey, accessToken),
    kiteGet<KiteOrder[]>('/orders', apiKey, accessToken),
    kiteGet<KiteMFOrder[]>('/mf/orders', apiKey, accessToken),
  ]);

  // Resolve linked account
  let linkedAccountId = getLinkedAccountId();
  if (!linkedAccountId) {
    linkedAccountId = await findLinkedAccountByKiteUserId(profile.user_id);
    if (linkedAccountId) setLinkedAccountId(linkedAccountId);
  }
  if (!linkedAccountId) {
    throw new Error('NO_ACCOUNT_LINKED');
  }

  // Zerodha's MF prices often trail by a day: value each fund at AMFI's NAV when it's newer.
  // Never in the way of the sync: on any trouble the broker's prices stand.
  let mfHoldings = mfHoldingsRaw;
  try {
    const { getAmfiNavs, applyAmfiNavs } = await import('@/services/amfi-nav');
    const navs = await getAmfiNavs(mfHoldingsRaw.map((h) => h.tradingsymbol));
    mfHoldings = applyAmfiNavs(mfHoldingsRaw, navs).holdings;
  } catch {
    mfHoldings = mfHoldingsRaw;
  }

  // Compute totals
  const equityTotal = holdingsRaw.reduce(
    (sum, h) => sum + (h.quantity + (h.t1_quantity ?? 0)) * h.last_price,
    0,
  );
  const mfTotal = mfHoldings.reduce(
    (sum, h) => sum + h.quantity * h.last_price,
    0,
  );
  // From the whole order book, before it's trimmed for display below.
  const dayOrders = tallyDayOrders(ordersRaw ?? [], [...holdingsRaw, ...(positionsRaw.day ?? []), ...(positionsRaw.net ?? [])]);
  const portfolioTotal = Math.max(0, equityTotal + mfTotal + dayOrders.holdingsChange);
  const fundsAvailable = margins.equity?.available?.live_balance
    ?? margins.equity?.available?.cash
    ?? margins.equity?.net
    ?? 0;
  const syncedAt = new Date().toISOString();

  // Keep only net positions with non-zero quantity and active SIPs
  const positions = (positionsRaw.net ?? []).filter((p) => p.quantity !== 0);
  const sips = (sipsRaw ?? []).filter((s) => s.status === 'active');

  // Orders — most recent 20, sorted newest first
  const sortByTime = (a: { order_timestamp: string }, b: { order_timestamp: string }) =>
    new Date(b.order_timestamp).getTime() - new Date(a.order_timestamp).getTime();
  const orders   = [...(ordersRaw   ?? [])].sort(sortByTime).slice(0, 20);
  const mfOrders = [...(mfOrdersRaw ?? [])].sort(sortByTime).slice(0, 20);

  // Cache in MMKV
  settingsStorage.set(MMKV_HOLDINGS_CACHE,    JSON.stringify(holdingsRaw));
  settingsStorage.set(MMKV_MF_HOLDINGS_CACHE, JSON.stringify(mfHoldings));
  settingsStorage.set(MMKV_PORTFOLIO_TOTAL,   portfolioTotal.toString());
  settingsStorage.set(MMKV_DAY_ORDERS_CACHE,  JSON.stringify(dayOrders));
  settingsStorage.set(MMKV_FUNDS_TOTAL,       fundsAvailable.toString());
  settingsStorage.set(MMKV_POSITIONS_CACHE,   JSON.stringify(positions));
  settingsStorage.set(MMKV_SIPS_CACHE,        JSON.stringify(sips));
  settingsStorage.set(MMKV_ORDERS_CACHE,      JSON.stringify(orders));
  settingsStorage.set(MMKV_MF_ORDERS_CACHE,   JSON.stringify(mfOrders));
  settingsStorage.set(MMKV_LAST_SYNCED,       syncedAt);

  return {
    holdings:        holdingsRaw,
    mfHoldings,
    positions,
    sips,
    orders,
    mfOrders,
    portfolioTotal,
    dayOrders,
    equityTotal,
    mfTotal,
    fundsAvailable,
    linkedAccountId,
    syncedAt,
  };
}
