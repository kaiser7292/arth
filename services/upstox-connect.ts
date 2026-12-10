import * as SecureStore from 'expo-secure-store';
import { settingsStorage } from '@/services/storage';
import { generateTOTP } from '@/utils/totp';

/**
 * Upstox (API v2), read only: holdings, funds and today's trades.
 *
 * Login is Upstox's TOTP login (POST /v2/totp-login/authorization/token): the API key goes in the
 * x-api-key header, the 6-digit PIN and authenticator code in the body. Arth makes the code from the
 * saved TOTP secret, so no browser, redirect URL or API secret is needed, and nothing goes through a
 * server. Upstox ends every login at 3:30 am IST the next day, so Arth logs in again by itself.
 * Field names follow upstox.com/developer/api-documentation (checked 2026-12-09).
 *
 * Secrets stay in the phone's secure storage and aren't in backups; the Vault carries them to a new
 * phone (services/broker-vault.ts).
 */

const API = 'https://api.upstox.com/v2';

// ─── Secure storage ───────────────────────────────────────────────────────────
const SS_API_KEY = 'upstox_api_key';
const SS_PIN = 'upstox_pin';
const SS_TOTP_SECRET = 'upstox_totp_secret';
const SS_ACCESS_TOKEN = 'upstox_access_token';

// ─── MMKV (session state and the last sync; not backed up) ───────────────────
const MMKV_CONNECTED = 'upstox_connected';
const MMKV_TOKEN_EXPIRY = 'upstox_token_expiry';
const MMKV_USER_ID = 'upstox_user_id';
const MMKV_LAST_SYNCED = 'upstox_last_synced';
const MMKV_HOLDINGS_CACHE = 'upstox_holdings_cache';
const MMKV_FUNDS_CACHE = 'upstox_funds_cache';

// ─── Types ────────────────────────────────────────────────────────────────────

/** One long-term holding, as GET /v2/portfolio/long-term-holdings sends it (fields Arth uses). */
export interface UpstoxHolding {
  isin: string;
  company_name: string;
  trading_symbol: string;
  exchange: string;
  /** Upstox calls this the total holding quantity. */
  quantity: number;
  /** Bought, still settling. */
  t1_quantity: number;
  average_price: number;
  last_price: number;
  close_price: number;
  pnl: number;
  day_change_percentage: number | null;
}

export interface UpstoxSyncResult {
  holdings: UpstoxHolding[];
  /** Equity "available_margin"; null when Upstox didn't send it (its funds service sleeps 12 to 5:30 am). */
  funds: number | null;
  /** What the holdings are worth at Upstox's last price. */
  portfolioTotal: number;
  lastSynced: string;
}

export interface UpstoxCredentials {
  apiKey: string;
  pin: string;
  totpSecret: string;
}

// ─── Credentials ──────────────────────────────────────────────────────────────

export async function getUpstoxCredentials(): Promise<UpstoxCredentials | null> {
  const [apiKey, pin, totpSecret] = await Promise.all([
    SecureStore.getItemAsync(SS_API_KEY),
    SecureStore.getItemAsync(SS_PIN),
    SecureStore.getItemAsync(SS_TOTP_SECRET),
  ]);
  if (!apiKey || !pin || !totpSecret) return null;
  return { apiKey, pin, totpSecret };
}

async function storeUpstoxCredentials(c: UpstoxCredentials): Promise<void> {
  await Promise.all([
    SecureStore.setItemAsync(SS_API_KEY, c.apiKey),
    SecureStore.setItemAsync(SS_PIN, c.pin),
    SecureStore.setItemAsync(SS_TOTP_SECRET, c.totpSecret),
  ]);
}

export function isUpstoxConnected(): boolean {
  return settingsStorage.getString(MMKV_CONNECTED) === 'true';
}

export function isUpstoxTokenExpired(now: number = Date.now()): boolean {
  const expiry = Number(settingsStorage.getString(MMKV_TOKEN_EXPIRY));
  return !Number.isFinite(expiry) || expiry <= 0 || now >= expiry;
}

export function getUpstoxUserId(): string | null {
  return settingsStorage.getString(MMKV_USER_ID) ?? null;
}

export function getUpstoxLastSynced(): string | null {
  return settingsStorage.getString(MMKV_LAST_SYNCED) ?? null;
}

/**
 * When a login made at `now` ends: 3:30 am IST, the first one after now. IST has no daylight saving,
 * so that's always 22:00 UTC. A few minutes early, so a sync never starts on a token about to end.
 */
export function upstoxTokenExpiry(now: number): number {
  const d = new Date(now);
  let end = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 22, 0, 0, 0);
  if (end <= now) end += 24 * 60 * 60 * 1000;
  return end - 5 * 60 * 1000;
}

// ─── Responses ────────────────────────────────────────────────────────────────

/** Upstox's answers for a token that has ended or isn't accepted. */
const SESSION_ENDED_CODES = new Set(['UDAPI100050', 'UDAPI100016']);

type Part = { ok: boolean; sessionEnded: boolean; data: unknown; reason: string | null; code: string | null };

/** {status:"success", data} or {status:"error", errors:[{error_code, message}]}. Pure. */
export function readUpstoxAnswer(httpStatus: number, json: unknown): Part {
  const body = (json ?? {}) as { status?: unknown; data?: unknown; errors?: unknown };
  if (body.status === 'success') return { ok: true, sessionEnded: false, data: body.data ?? null, reason: null, code: null };
  const first = Array.isArray(body.errors) ? (body.errors[0] as Record<string, unknown> | undefined) : undefined;
  const code = String(first?.error_code ?? first?.errorCode ?? '') || null;
  const message = String(first?.message ?? '') || null;
  return {
    ok: false,
    sessionEnded: httpStatus === 401 || (code != null && SESSION_ENDED_CODES.has(code)),
    data: null,
    reason: message ? (code ? `${message} (${code})` : message) : code,
    code,
  };
}

async function getPart(path: string, token: string): Promise<Part> {
  try {
    const resp = await fetch(`${API}${path}`, {
      headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
    });
    let json: unknown = null;
    try {
      json = await resp.json();
    } catch {
      return { ok: false, sessionEnded: resp.status === 401, data: null, reason: `HTTP ${resp.status}`, code: null };
    }
    return readUpstoxAnswer(resp.status, json);
  } catch {
    return { ok: false, sessionEnded: false, data: null, reason: null, code: null };
  }
}

const num = (v: unknown): number => {
  const n = typeof v === 'number' ? v : parseFloat(String(v ?? ''));
  return Number.isFinite(n) ? n : 0;
};
const str = (v: unknown): string => (v == null ? '' : String(v).trim());

/** Holdings as Arth keeps them. Rows with nothing held are left out. Pure. */
export function mapUpstoxHoldings(data: unknown): UpstoxHolding[] {
  if (!Array.isArray(data)) return [];
  const out: UpstoxHolding[] = [];
  for (const r of data as Record<string, unknown>[]) {
    const quantity = num(r.quantity);
    const t1 = num(r.t1_quantity);
    if (quantity <= 0 && t1 <= 0) continue;
    const dayPct = r.day_change_percentage;
    out.push({
      isin: str(r.isin),
      company_name: str(r.company_name),
      // The field table says trading_symbol; Upstox's own sample also carries tradingsymbol.
      trading_symbol: str(r.trading_symbol) || str(r.tradingsymbol),
      exchange: str(r.exchange),
      quantity,
      t1_quantity: t1,
      average_price: num(r.average_price),
      last_price: num(r.last_price),
      close_price: num(r.close_price),
      pnl: num(r.pnl),
      day_change_percentage: dayPct == null || dayPct === '' ? null : num(dayPct),
    });
  }
  return out;
}

/** Equity funds: data.equity.available_margin. Pure. */
export function upstoxFundsFrom(data: unknown): number | null {
  const equity = (data as { equity?: Record<string, unknown> } | null)?.equity;
  if (!equity || equity.available_margin == null) return null;
  return num(equity.available_margin);
}

/** Holdings at Upstox's last price. Pure. */
export function upstoxPortfolioTotal(holdings: UpstoxHolding[]): number {
  return holdings.reduce((sum, h) => sum + h.quantity * h.last_price, 0);
}

export function upstoxInvested(holdings: UpstoxHolding[]): number {
  return holdings.reduce((sum, h) => sum + h.quantity * h.average_price, 0);
}

// ─── Login ────────────────────────────────────────────────────────────────────

function loginFailure(code: string | null, reason: string | null): string {
  if (code === 'UDAPI100098') return 'TOTP isn\'t turned on for this Upstox account. Turn it on in Upstox first (see How to set up Upstox).';
  if (code === 'UDAPI100096') return 'Upstox didn\'t accept the API key. Copy it again from your Upstox app page.';
  if (code === 'UDAPI100097') return 'Upstox didn\'t accept the PIN or the code. Check the PIN and the TOTP secret, and that the phone\'s clock is right.';
  if (code === 'UDAPI1241') return 'The Upstox PIN must be exactly 6 digits.';
  if (reason) return `Upstox said: ${reason}`;
  return 'Couldn\'t reach Upstox. Check your internet and try again.';
}

/** Logs in with the PIN and a fresh authenticator code. Replaces any token Upstox had for the app. */
async function login(c: UpstoxCredentials): Promise<string> {
  let resp: Response;
  try {
    resp = await fetch(`${API}/totp-login/authorization/token`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'x-api-key': c.apiKey },
      body: JSON.stringify({ totp: generateTOTP(c.totpSecret), pin: c.pin }),
    });
  } catch {
    throw new Error(loginFailure(null, null));
  }
  let json: Record<string, unknown> | null = null;
  try {
    json = (await resp.json()) as Record<string, unknown>;
  } catch {
    throw new Error(loginFailure(null, `HTTP ${resp.status}`));
  }
  // Success is the token object itself (no data wrapper), per the Get Token page.
  const token = str(json?.access_token ?? (json?.data as Record<string, unknown> | undefined)?.access_token);
  if (!token) {
    const p = readUpstoxAnswer(resp.status, json);
    throw new Error(loginFailure(p.code, p.reason));
  }
  const userId = str(json?.user_id ?? (json?.data as Record<string, unknown> | undefined)?.user_id);
  await SecureStore.setItemAsync(SS_ACCESS_TOKEN, token);
  settingsStorage.set(MMKV_TOKEN_EXPIRY, String(upstoxTokenExpiry(Date.now())));
  if (userId) settingsStorage.set(MMKV_USER_ID, userId);
  return token;
}

/**
 * One login at a time. Two syncs at once (the automatic one and a tap on Sync) would otherwise both
 * send the same 6-digit code, and a broker may refuse a code it has just seen; for Upstox a second
 * login also ends the first one's token.
 */
let pendingLogin: Promise<string> | null = null;
function loginOnce(c: UpstoxCredentials): Promise<string> {
  if (!pendingLogin) {
    pendingLogin = login(c).finally(() => {
      pendingLogin = null;
    });
  }
  return pendingLogin;
}

/** fresh: the token was made just now, so a refusal isn't an ended login and logging in again won't help. */
async function validToken(): Promise<{ token: string; creds: UpstoxCredentials; fresh: boolean }> {
  const creds = await getUpstoxCredentials();
  if (!creds) throw new Error('Upstox details not found. Connect your account again.');
  if (pendingLogin) return { token: await pendingLogin, creds, fresh: true };
  const saved = await SecureStore.getItemAsync(SS_ACCESS_TOKEN);
  if (saved && !isUpstoxTokenExpired()) return { token: saved, creds, fresh: false };
  return { token: await loginOnce(creds), creds, fresh: true };
}

/** Saves the details only once Upstox accepts them, so a typo never leaves a half-connected account. */
export async function connectUpstox(c: UpstoxCredentials): Promise<void> {
  const clean = { apiKey: c.apiKey.trim(), pin: c.pin.trim(), totpSecret: c.totpSecret.replace(/[\s=]/g, '').toUpperCase() };
  // Let a background login finish first: the same 6-digit code can't be used twice.
  if (pendingLogin) await pendingLogin.catch(() => undefined);
  await login(clean);
  await storeUpstoxCredentials(clean);
  settingsStorage.set(MMKV_CONNECTED, 'true');
}

// ─── Sync ─────────────────────────────────────────────────────────────────────

function failureMessage(parts: Part[]): string {
  const reason = parts.find((p) => p.reason)?.reason ?? null;
  if (parts.some((p) => p.sessionEnded)) {
    return `Upstox didn't accept the login${reason ? ` (${reason})` : ''}. Check your details under Update credentials.`;
  }
  if (reason) return `Upstox said: ${reason}`;
  return 'Couldn\'t reach Upstox. Your last synced data is still here. Try again in a moment.';
}

/**
 * Holdings and funds. A refused token means log in again and retry once. Only what came back replaces
 * the saved copy, so a failed sync never blanks the screen. Funds are optional: Upstox's funds service
 * is down from midnight to 5:30 am, and the holdings still sync then.
 */
export async function syncUpstoxData(): Promise<UpstoxSyncResult> {
  let { token, creds, fresh } = await validToken();
  const read = (t: string) => Promise.all([getPart('/portfolio/long-term-holdings', t), getPart('/user/get-funds-and-margin?segment=SEC', t)]);
  let [holdingsPart, fundsPart] = await read(token);
  if (!fresh && (holdingsPart.sessionEnded || fundsPart.sessionEnded)) {
    token = await loginOnce(creds);
    [holdingsPart, fundsPart] = await read(token);
  }
  if (!holdingsPart.ok) throw new Error(failureMessage([holdingsPart]));

  const holdings = mapUpstoxHoldings(holdingsPart.data);
  const funds = fundsPart.ok ? upstoxFundsFrom(fundsPart.data) : getCachedUpstoxFunds();
  const lastSynced = new Date().toISOString();
  settingsStorage.set(MMKV_HOLDINGS_CACHE, JSON.stringify(holdings));
  if (funds != null) settingsStorage.set(MMKV_FUNDS_CACHE, String(funds));
  settingsStorage.set(MMKV_LAST_SYNCED, lastSynced);
  return { holdings, funds, portfolioTotal: upstoxPortfolioTotal(holdings), lastSynced };
}

/** Today's trades (Upstox's trade book only holds today), and holdings to check nothing was missed. */
export async function getUpstoxDayRecords(): Promise<{ trades: Record<string, unknown>[]; holdings: Record<string, unknown>[] }> {
  let { token, creds, fresh } = await validToken();
  const read = (t: string) => Promise.all([getPart('/order/trades/get-trades-for-day', t), getPart('/portfolio/long-term-holdings', t)]);
  let [trades, holdings] = await read(token);
  if (!fresh && (trades.sessionEnded || holdings.sessionEnded)) {
    token = await loginOnce(creds);
    [trades, holdings] = await read(token);
  }
  if (!trades.ok) throw new Error(failureMessage([trades]));
  return {
    trades: Array.isArray(trades.data) ? (trades.data as Record<string, unknown>[]) : [],
    holdings: holdings.ok && Array.isArray(holdings.data) ? (holdings.data as Record<string, unknown>[]) : [],
  };
}

// ─── Saved copy ───────────────────────────────────────────────────────────────

export function getCachedUpstoxHoldings(): UpstoxHolding[] {
  try {
    const s = settingsStorage.getString(MMKV_HOLDINGS_CACHE);
    return s ? (JSON.parse(s) as UpstoxHolding[]) : [];
  } catch {
    return [];
  }
}

export function getCachedUpstoxFunds(): number | null {
  const s = settingsStorage.getString(MMKV_FUNDS_CACHE);
  const n = s == null ? NaN : Number(s);
  return Number.isFinite(n) ? n : null;
}

// ─── Disconnect ───────────────────────────────────────────────────────────────

/** Ends the session and forgets the synced data; the saved details stay, for a quick reconnect. */
export async function clearUpstoxSession(): Promise<void> {
  await SecureStore.deleteItemAsync(SS_ACCESS_TOKEN);
  [MMKV_CONNECTED, MMKV_TOKEN_EXPIRY, MMKV_LAST_SYNCED, MMKV_HOLDINGS_CACHE, MMKV_FUNDS_CACHE].forEach((k) => settingsStorage.delete(k));
}

export async function clearUpstoxCredentials(): Promise<void> {
  await Promise.all([
    SecureStore.deleteItemAsync(SS_API_KEY),
    SecureStore.deleteItemAsync(SS_PIN),
    SecureStore.deleteItemAsync(SS_TOTP_SECRET),
  ]);
  await clearUpstoxSession();
  settingsStorage.delete(MMKV_USER_ID);
}
