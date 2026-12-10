import * as SecureStore from 'expo-secure-store';
import { settingsStorage } from '@/services/storage';
import { generateTOTP } from '@/utils/totp';

/**
 * Dhan (DhanHQ API v2), read only: holdings, funds and today's trades.
 *
 * Login is Dhan's TOTP login: POST auth.dhan.co/app/generateAccessToken with the client ID, PIN and
 * authenticator code as query parameters (Dhan's documented form). Arth makes the code from the saved
 * TOTP secret. No API key, redirect URL or server is needed. A token lasts about 24 hours; Arth logs in
 * again when it ends. Reading holdings and funds doesn't need Dhan's static IP, which is only for
 * placing orders. Field names follow docs.dhanhq.co (export of 2026-11-25), misspellings included.
 *
 * Secrets stay in the phone's secure storage and aren't in backups; the Vault carries them to a new
 * phone (services/broker-vault.ts).
 */

const AUTH = 'https://auth.dhan.co';
const API = 'https://api.dhan.co/v2';

const SS_CLIENT_ID = 'dhan_client_id';
const SS_PIN = 'dhan_pin';
const SS_TOTP_SECRET = 'dhan_totp_secret';
const SS_ACCESS_TOKEN = 'dhan_access_token';

const MMKV_CONNECTED = 'dhan_connected';
const MMKV_TOKEN_EXPIRY = 'dhan_token_expiry';
const MMKV_CLIENT_NAME = 'dhan_client_name';
const MMKV_LAST_SYNCED = 'dhan_last_synced';
const MMKV_HOLDINGS_CACHE = 'dhan_holdings_cache';
const MMKV_FUNDS_CACHE = 'dhan_funds_cache';

// ─── Types ────────────────────────────────────────────────────────────────────

/** One holding, as GET /v2/holdings sends it (fields Arth uses). */
export interface DhanHolding {
  exchange: string;
  tradingSymbol: string;
  isin: string;
  /** Delivered plus still settling (Dhan: "T1 qty + delivered qty"). */
  totalQty: number;
  t1Qty: number;
  avgCostPrice: number;
  lastTradedPrice: number;
}

export interface DhanSyncResult {
  holdings: DhanHolding[];
  /** "availabelBalance" (sic) from /v2/fundlimit; null when Dhan didn't send it. */
  funds: number | null;
  portfolioTotal: number;
  lastSynced: string;
}

export interface DhanCredentials {
  clientId: string;
  pin: string;
  totpSecret: string;
}

// ─── Credentials ──────────────────────────────────────────────────────────────

export async function getDhanCredentials(): Promise<DhanCredentials | null> {
  const [clientId, pin, totpSecret] = await Promise.all([
    SecureStore.getItemAsync(SS_CLIENT_ID),
    SecureStore.getItemAsync(SS_PIN),
    SecureStore.getItemAsync(SS_TOTP_SECRET),
  ]);
  if (!clientId || !pin || !totpSecret) return null;
  return { clientId, pin, totpSecret };
}

async function storeDhanCredentials(c: DhanCredentials): Promise<void> {
  await Promise.all([
    SecureStore.setItemAsync(SS_CLIENT_ID, c.clientId),
    SecureStore.setItemAsync(SS_PIN, c.pin),
    SecureStore.setItemAsync(SS_TOTP_SECRET, c.totpSecret),
  ]);
}

export function isDhanConnected(): boolean {
  return settingsStorage.getString(MMKV_CONNECTED) === 'true';
}

export function isDhanTokenExpired(now: number = Date.now()): boolean {
  const expiry = Number(settingsStorage.getString(MMKV_TOKEN_EXPIRY));
  return !Number.isFinite(expiry) || expiry <= 0 || now >= expiry;
}

export async function getDhanClientId(): Promise<string | null> {
  return SecureStore.getItemAsync(SS_CLIENT_ID);
}

export function getDhanClientName(): string | null {
  return settingsStorage.getString(MMKV_CLIENT_NAME) ?? null;
}

export function getDhanLastSynced(): string | null {
  return settingsStorage.getString(MMKV_LAST_SYNCED) ?? null;
}

/**
 * When a token got at `now` stops being used. Dhan sends expiryTime like "2025-01-01T09:00:00.000",
 * with no zone: Dhan is in India, so it's read as IST. Never later than 24 hours, and a few minutes
 * early. An answer that doesn't read as a date counts as 23 hours. Pure.
 */
export function dhanTokenExpiry(expiryTime: unknown, now: number): number {
  const day = now + 24 * 60 * 60 * 1000;
  const raw = typeof expiryTime === 'string' ? expiryTime.trim() : '';
  let at = NaN;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(raw)) {
    const hasZone = /(Z|[+-]\d{2}:?\d{2})$/.test(raw);
    at = Date.parse(hasZone ? raw : `${raw}+05:30`);
  }
  if (!Number.isFinite(at) || at <= now) return now + 23 * 60 * 60 * 1000;
  return Math.min(at, day) - 5 * 60 * 1000;
}

// ─── Responses ────────────────────────────────────────────────────────────────

/** DH-901: "Client ID or user generated access token is invalid or expired". 807-809 are the data API's. */
const SESSION_ENDED_CODES = new Set(['DH-901', '807', '808', '809']);

type Part = { ok: boolean; sessionEnded: boolean; data: unknown; reason: string | null };

/** Success is the data itself; an error is {errorType, errorCode, errorMessage}. Pure. */
export function readDhanAnswer(httpStatus: number, json: unknown): Part {
  const body = json as Record<string, unknown> | null;
  const code = body && !Array.isArray(body) && body.errorCode != null ? String(body.errorCode) : null;
  if (httpStatus >= 200 && httpStatus < 300 && !code) return { ok: true, sessionEnded: false, data: json, reason: null };
  const message = body && !Array.isArray(body) ? String(body.errorMessage ?? body.message ?? '') : '';
  return {
    ok: false,
    sessionEnded: httpStatus === 401 || (code != null && SESSION_ENDED_CODES.has(code)),
    data: null,
    reason: [message, code ? `(${code})` : ''].filter(Boolean).join(' ') || (httpStatus ? `HTTP ${httpStatus}` : null),
  };
}

/** Dhan answers an empty demat with an error rather than []; that's no holdings, not a failure. */
function isNoHoldings(p: Part): boolean {
  return !p.ok && !p.sessionEnded && /no holding/i.test(p.reason ?? '');
}

async function getPart(path: string, token: string): Promise<Part> {
  try {
    const resp = await fetch(`${API}${path}`, { headers: { Accept: 'application/json', 'access-token': token } });
    let json: unknown = null;
    try {
      json = await resp.json();
    } catch {
      return { ok: false, sessionEnded: resp.status === 401, data: null, reason: `HTTP ${resp.status}` };
    }
    return readDhanAnswer(resp.status, json);
  } catch {
    return { ok: false, sessionEnded: false, data: null, reason: null };
  }
}

const num = (v: unknown): number => {
  const n = typeof v === 'number' ? v : parseFloat(String(v ?? ''));
  return Number.isFinite(n) ? n : 0;
};
const str = (v: unknown): string => (v == null ? '' : String(v).trim());

export function mapDhanHoldings(data: unknown): DhanHolding[] {
  if (!Array.isArray(data)) return [];
  const out: DhanHolding[] = [];
  for (const r of data as Record<string, unknown>[]) {
    const totalQty = num(r.totalQty);
    if (totalQty <= 0) continue;
    out.push({
      exchange: str(r.exchange),
      tradingSymbol: str(r.tradingSymbol),
      isin: str(r.isin),
      totalQty,
      t1Qty: num(r.t1Qty),
      avgCostPrice: num(r.avgCostPrice),
      lastTradedPrice: num(r.lastTradedPrice),
    });
  }
  return out;
}

/** "availabelBalance" is Dhan's own spelling; the corrected one is read too in case Dhan fixes it. */
export function dhanFundsFrom(data: unknown): number | null {
  const f = data as Record<string, unknown> | null;
  if (!f || Array.isArray(f)) return null;
  const v = f.availabelBalance ?? f.availableBalance;
  return v == null ? null : num(v);
}

export function dhanPortfolioTotal(holdings: DhanHolding[]): number {
  return holdings.reduce((sum, h) => sum + h.totalQty * h.lastTradedPrice, 0);
}

export function dhanInvested(holdings: DhanHolding[]): number {
  return holdings.reduce((sum, h) => sum + h.totalQty * h.avgCostPrice, 0);
}

// ─── Login ────────────────────────────────────────────────────────────────────

async function login(c: DhanCredentials): Promise<string> {
  const q = new URLSearchParams({ dhanClientId: c.clientId, pin: c.pin, totp: generateTOTP(c.totpSecret) });
  let resp: Response;
  try {
    resp = await fetch(`${AUTH}/app/generateAccessToken?${q.toString()}`, { method: 'POST', headers: { Accept: 'application/json' } });
  } catch {
    throw new Error('Couldn\'t reach Dhan. Check your internet and try again.');
  }
  let json: Record<string, unknown> | null = null;
  try {
    json = (await resp.json()) as Record<string, unknown>;
  } catch {
    throw new Error(`Dhan didn't accept the login (HTTP ${resp.status}). Check the client ID, PIN and TOTP secret.`);
  }
  const token = str(json?.accessToken);
  if (!token) {
    const said = str(json?.errorMessage ?? json?.message ?? json?.remarks ?? json?.status);
    throw new Error(
      `Dhan didn't accept the login${said ? ` (${said})` : ''}. Check the client ID, PIN and TOTP secret, that TOTP is set up on Dhan Web, and that the phone's clock is right.`,
    );
  }
  await SecureStore.setItemAsync(SS_ACCESS_TOKEN, token);
  settingsStorage.set(MMKV_TOKEN_EXPIRY, String(dhanTokenExpiry(json?.expiryTime, Date.now())));
  const name = str(json?.dhanClientName);
  if (name) settingsStorage.set(MMKV_CLIENT_NAME, name);
  return token;
}

/**
 * One login at a time. Two syncs at once (the automatic one and a tap on Sync) would otherwise both
 * send the same 6-digit code, and a broker may refuse a code it has just seen; for Upstox a second
 * login also ends the first one's token.
 */
let pendingLogin: Promise<string> | null = null;
function loginOnce(c: DhanCredentials): Promise<string> {
  if (!pendingLogin) {
    pendingLogin = login(c).finally(() => {
      pendingLogin = null;
    });
  }
  return pendingLogin;
}

/** fresh: the token was made just now, so a refusal isn't an ended login and logging in again won't help. */
async function validToken(): Promise<{ token: string; creds: DhanCredentials; fresh: boolean }> {
  const creds = await getDhanCredentials();
  if (!creds) throw new Error('Dhan details not found. Connect your account again.');
  if (pendingLogin) return { token: await pendingLogin, creds, fresh: true };
  const saved = await SecureStore.getItemAsync(SS_ACCESS_TOKEN);
  if (saved && !isDhanTokenExpired()) return { token: saved, creds, fresh: false };
  return { token: await loginOnce(creds), creds, fresh: true };
}

/** Saves the details only once Dhan accepts them, so a typo never leaves a half-connected account. */
export async function connectDhan(c: DhanCredentials): Promise<void> {
  const clean = { clientId: c.clientId.trim(), pin: c.pin.trim(), totpSecret: c.totpSecret.replace(/[\s=]/g, '').toUpperCase() };
  // Let a background login finish first: the same 6-digit code can't be used twice.
  if (pendingLogin) await pendingLogin.catch(() => undefined);
  await login(clean);
  await storeDhanCredentials(clean);
  settingsStorage.set(MMKV_CONNECTED, 'true');
}

// ─── Sync ─────────────────────────────────────────────────────────────────────

function failureMessage(p: Part): string {
  if (p.sessionEnded) return `Dhan didn't accept the login${p.reason ? ` (${p.reason})` : ''}. Check your details under Update credentials.`;
  if (p.reason) return `Dhan said: ${p.reason}`;
  return 'Couldn\'t reach Dhan. Your last synced data is still here. Try again in a moment.';
}

/** Holdings and funds; a refused token means log in again and retry once. A failed sync keeps the saved copy. */
export async function syncDhanData(): Promise<DhanSyncResult> {
  let { token, creds, fresh } = await validToken();
  const read = (t: string) => Promise.all([getPart('/holdings', t), getPart('/fundlimit', t)]);
  let [holdingsPart, fundsPart] = await read(token);
  if (!fresh && (holdingsPart.sessionEnded || fundsPart.sessionEnded)) {
    token = await loginOnce(creds);
    [holdingsPart, fundsPart] = await read(token);
  }
  if (!holdingsPart.ok && !isNoHoldings(holdingsPart)) throw new Error(failureMessage(holdingsPart));

  const holdings = holdingsPart.ok ? mapDhanHoldings(holdingsPart.data) : [];
  const funds = fundsPart.ok ? dhanFundsFrom(fundsPart.data) : getCachedDhanFunds();
  const lastSynced = new Date().toISOString();
  settingsStorage.set(MMKV_HOLDINGS_CACHE, JSON.stringify(holdings));
  if (funds != null) settingsStorage.set(MMKV_FUNDS_CACHE, String(funds));
  settingsStorage.set(MMKV_LAST_SYNCED, lastSynced);
  return { holdings, funds, portfolioTotal: dhanPortfolioTotal(holdings), lastSynced };
}

/** Today's trades (GET /v2/trades holds only today), and holdings to check nothing was missed. */
export async function getDhanDayRecords(): Promise<{ trades: Record<string, unknown>[]; holdings: Record<string, unknown>[] }> {
  let { token, creds, fresh } = await validToken();
  const read = (t: string) => Promise.all([getPart('/trades', t), getPart('/holdings', t)]);
  let [trades, holdings] = await read(token);
  if (!fresh && (trades.sessionEnded || holdings.sessionEnded)) {
    token = await loginOnce(creds);
    [trades, holdings] = await read(token);
  }
  if (!trades.ok) throw new Error(failureMessage(trades));
  return {
    trades: Array.isArray(trades.data) ? (trades.data as Record<string, unknown>[]) : [],
    holdings: holdings.ok && Array.isArray(holdings.data) ? (holdings.data as Record<string, unknown>[]) : [],
  };
}

// ─── Saved copy ───────────────────────────────────────────────────────────────

export function getCachedDhanHoldings(): DhanHolding[] {
  try {
    const s = settingsStorage.getString(MMKV_HOLDINGS_CACHE);
    return s ? (JSON.parse(s) as DhanHolding[]) : [];
  } catch {
    return [];
  }
}

export function getCachedDhanFunds(): number | null {
  const s = settingsStorage.getString(MMKV_FUNDS_CACHE);
  const n = s == null ? NaN : Number(s);
  return Number.isFinite(n) ? n : null;
}

// ─── Disconnect ───────────────────────────────────────────────────────────────

export async function clearDhanSession(): Promise<void> {
  await SecureStore.deleteItemAsync(SS_ACCESS_TOKEN);
  [MMKV_CONNECTED, MMKV_TOKEN_EXPIRY, MMKV_LAST_SYNCED, MMKV_HOLDINGS_CACHE, MMKV_FUNDS_CACHE].forEach((k) => settingsStorage.delete(k));
}

export async function clearDhanCredentials(): Promise<void> {
  await Promise.all([
    SecureStore.deleteItemAsync(SS_CLIENT_ID),
    SecureStore.deleteItemAsync(SS_PIN),
    SecureStore.deleteItemAsync(SS_TOTP_SECRET),
  ]);
  await clearDhanSession();
  settingsStorage.delete(MMKV_CLIENT_NAME);
}
