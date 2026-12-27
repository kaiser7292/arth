import * as Crypto from "expo-crypto";

import { askHoldings, openViveka, vivekaStatus, type VivekaStatus } from "../modules/arth-viveka";
import { getAllLinkedAccounts, getBrokerLinkedAccount, setBrokerLinkedAccount, brokerName, unlinkBroker, type Broker } from "@/services/broker-link";
import { addOrUpdateFundSnapshot, addOrUpdateSnapshot, getLatestFundSnapshot, getLatestSnapshot, saveBrokerSnapshot } from "@/services/financial-account";
import { bumpDataVersion } from "@/services/settings";
import { settingsStorage } from "@/services/storage";
import { todayIso } from "@/utils/local-date";

/**
 * Groww has no connection of its own in Arth. The companion app Viveka, on the same phone, knows those shares, so Arth asks it
 * when you tap Sync or Check: it compares the answer with what Arth has, saves by itself when they match, and asks first when they don't.
 */

const HOLDINGS_CACHE = "groww_holdings_cache";
const LAST_SYNCED = "groww_last_synced";
const VERSION = 1;
const MOST_SHARES = 500;
const MOST_CHARS = 200_000;
/** Long enough to unlock Arth and come back to the screen. After that, tapping Check asks again. */
const KEEP_MS = 2 * 60_000;

export interface GrowwHolding {
  symbol: string;
  name: string;
  qty: number;
  avg: number;
  /** Null when Viveka has no price at all: then no total is saved. */
  price: number | null;
  prev: number | null;
  priceDate: string | null;
}

export interface VivekaAnswer {
  /** The last day the Groww file behind these figures covers. */
  fileTo: string | null;
  addedBuys: number;
  addedSells: number;
  /** Null when Viveka doesn't know it: Arth keeps its own figure. */
  cash: { amount: number; date: string; estimate: boolean } | null;
  holdings: GrowwHolding[];
}

export type VivekaError = "not_allowed" | "no_records" | "busy" | "too_old" | "failed" | "no_answer";

export const ERROR_TEXT: Record<VivekaError, string> = {
  not_allowed: "Viveka didn't share. Check again and tap Share when it asks.",
  no_records: "Viveka has no records on this phone yet. Open it and add them first.",
  busy: "Viveka is still busy. Try again in a minute.",
  too_old: "This version of Arth or Viveka is too old for the other. Update both.",
  failed: "Viveka couldn't work out your holdings. Open it to see what's wrong.",
  no_answer: "Viveka closed without an answer. Try again.",
};

// ─── Reading the answer ─────────────────────────────────────────────────────

const isDay = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
const isNum = (v: unknown, min: number, max = 1e11): v is number => typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;

/** Checks every field before anything is used. Pure. */
export function readAnswer(raw: string | null, request: string): { ok: true; answer: VivekaAnswer } | { ok: false; error: VivekaError } {
  const no = (error: VivekaError) => ({ ok: false as const, error });
  if (!raw) return no("no_answer");
  if (raw.length > MOST_CHARS) return no("failed");
  let a: Record<string, unknown>;
  try {
    a = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return no("failed");
  }
  if (!a || typeof a !== "object") return no("failed");
  if (typeof a.error === "string") return no(Object.keys(ERROR_TEXT).includes(a.error) ? (a.error as VivekaError) : "failed");
  if (a.version !== VERSION) return no("too_old");
  if (a.request !== request || a.broker !== "groww" || !Array.isArray(a.holdings) || a.holdings.length > MOST_SHARES) return no("failed");

  const holdings: GrowwHolding[] = [];
  const seen = new Set<string>();
  for (const h of a.holdings as Record<string, unknown>[]) {
    if (!h || typeof h.symbol !== "string" || !/^[A-Z0-9&_-]{1,25}$/.test(h.symbol) || seen.has(h.symbol)) return no("failed");
    if (!isNum(h.qty, 1e-6) || !isNum(h.avg, 0)) return no("failed");
    if (h.price != null && !(isNum(h.price, 0) && h.price > 0 && isDay(h.price_date))) return no("failed");
    seen.add(h.symbol);
    holdings.push({
      symbol: h.symbol,
      name: typeof h.name === "string" && h.name.trim() ? h.name.trim().slice(0, 120) : h.symbol,
      qty: h.qty,
      avg: h.avg,
      price: (h.price as number | null) ?? null,
      prev: isNum(h.prev, 0) && h.prev > 0 ? h.prev : null,
      priceDate: h.price == null ? null : (h.price_date as string),
    });
  }
  let cash: VivekaAnswer["cash"] = null;
  if (a.cash != null) {
    const c = a.cash as Record<string, unknown>;
    if (!isNum(c.amount, 0) || !isDay(c.date)) return no("failed");
    cash = { amount: c.amount, date: c.date, estimate: c.estimate === true };
  }
  const count = (v: unknown) => (isNum(v, 0, 10_000) ? Math.round(v) : 0);
  return { ok: true, answer: { fileTo: isDay(a.file_to) ? a.file_to : null, addedBuys: count(a.added_buys), addedSells: count(a.added_sells), cash, holdings } };
}

/** What the shares are worth, or null when one has no price. Pure. */
export function totalOf(holdings: GrowwHolding[]): number | null {
  let sum = 0;
  for (const h of holdings) {
    if (h.price == null) return null;
    sum += h.qty * h.price;
  }
  return Math.round(sum * 100) / 100;
}

// ─── Comparing ──────────────────────────────────────────────────────────────

export interface Difference {
  key: string;
  /** The share, or "Cash" / "Shares, in all". */
  label: string;
  kind: "shares" | "cost" | "cash" | "total";
  arth: number | null;
  viveka: number | null;
}

/** What Arth holds now: the shares from the last check (null: never checked), and its latest saved totals. */
export interface ArthSide {
  holdings: GrowwHolding[] | null;
  value: number | null;
  cash: number | null;
}

/**
 * Counts, cost and cash that differ. Prices move every day, so they're never a difference. Before the first check Arth has no
 * share list for Groww, so only the totals can be put side by side. Pure.
 */
export function compare(arth: ArthSide, v: VivekaAnswer): Difference[] {
  const out: Difference[] = [];
  if (arth.holdings) {
    const mine = new Map(arth.holdings.map((h) => [h.symbol, h]));
    const theirs = new Map(v.holdings.map((h) => [h.symbol, h]));
    for (const s of [...new Set([...mine.keys(), ...theirs.keys()])].sort()) {
      const a = mine.get(s);
      const b = theirs.get(s);
      if (Math.abs((a?.qty ?? 0) - (b?.qty ?? 0)) > 0.0001) out.push({ key: `${s}:qty`, label: s, kind: "shares", arth: a?.qty ?? 0, viveka: b?.qty ?? 0 });
      else if (a && b && Math.abs(a.avg - b.avg) > 0.011) out.push({ key: `${s}:avg`, label: s, kind: "cost", arth: a.avg, viveka: b.avg });
    }
  } else {
    out.push({ key: "total", label: "Shares, in all", kind: "total", arth: arth.value, viveka: totalOf(v.holdings) });
  }
  if (v.cash && (arth.cash == null || Math.abs(arth.cash - v.cash.amount) > 1)) {
    out.push({ key: "cash", label: "Cash", kind: "cash", arth: arth.cash, viveka: v.cash.amount });
  }
  return out;
}

// ─── What Arth keeps ────────────────────────────────────────────────────────

export function getCachedGrowwHoldings(): GrowwHolding[] | null {
  try {
    const raw = settingsStorage.getString(HOLDINGS_CACHE);
    const list = raw ? (JSON.parse(raw) as unknown) : null;
    return Array.isArray(list) ? (list as GrowwHolding[]) : null;
  } catch {
    return null;
  }
}

export function getGrowwLastSynced(): string | null {
  return settingsStorage.getString(LAST_SYNCED) ?? null;
}

export function growwInvested(holdings: GrowwHolding[]): number {
  return holdings.reduce((sum, h) => sum + h.qty * h.avg, 0);
}

/**
 * Accounts another broker fills, with its name. Two sources writing one account would overwrite each other each day.
 * A broker keeps its account after a disconnect, so only the ones Arth still syncs count.
 */
export async function filledByOthers(): Promise<Record<string, string>> {
  const { getConnectedBrokers } = await import("@/services/broker-sync");
  const syncing: Broker[] = await getConnectedBrokers();
  return Object.fromEntries(getAllLinkedAccounts().filter((l) => syncing.includes(l.broker)).map((l) => [l.accountId, brokerName(l.broker)]));
}

/** The same rule from the other side: a broker's own account picker mustn't take the account Viveka fills. */
export function growwFills(accountId: string): boolean {
  return getBrokerLinkedAccount("groww") === accountId && vivekaStatus() !== "none";
}

export const GROWW_FILLS = ["Already in use", "Groww's shares from Viveka fill this account. Choose another one."] as const;

export async function linkGroww(accountId: string): Promise<void> {
  const other = (await filledByOthers())[accountId];
  if (other) throw new Error(`${other} already fills this account. Choose another one, or create one for Groww.`);
  // A disconnected broker's old link would fill this account again the day it is reconnected.
  for (const l of getAllLinkedAccounts()) if (l.accountId === accountId && l.broker !== "groww") unlinkBroker(l.broker);
  if (getBrokerLinkedAccount("groww") !== accountId) forgetShares();
  setBrokerLinkedAccount("groww", accountId);
}

function forgetShares(): void {
  settingsStorage.delete(HOLDINGS_CACHE);
  settingsStorage.delete(LAST_SYNCED);
  held = null;
}

/** Ends the link. Values already saved in the account stay. */
export function stopViveka(): void {
  setBrokerLinkedAccount("groww", null);
  forgetShares();
  bumpDataVersion();
}

// ─── A check ────────────────────────────────────────────────────────────────

export interface CheckResult {
  at: number;
  accountId: string;
  error: VivekaError | null;
  answer: VivekaAnswer | null;
  /** Arth had no share list yet. */
  first: boolean;
  differences: Difference[];
  /** Saved in Arth: by itself when everything matched, or after Update Arth. */
  saved: boolean;
}

/** Kept here, not on the screen: coming back from Viveka can put the app lock in front and rebuild the screen. */
let held: CheckResult | null = null;
let asking: Promise<CheckResult> | null = null;
let seen: CheckResult | null = null;

/** The answer just received, failed or not, if the screen is rebuilt before it was seen. A tap on Check asks again. */
export function lastCheck(accountId: string | null): CheckResult | null {
  return held && held.accountId === accountId && Date.now() - held.at < KEEP_MS ? held : null;
}

export function dismissCheck(): void {
  held = null;
}

/** The screen is showing this answer. */
export function markSeen(result: CheckResult): void {
  seen = result;
}

/** A tap on Check elsewhere asks afresh, unless an answer came in behind the app lock and was never seen. */
export function dismissSeen(): void {
  if (!asking && held === seen) held = null;
}

export function checkUnderWay(): Promise<CheckResult> | null {
  return asking;
}

async function save(accountId: string, v: VivekaAnswer): Promise<void> {
  const { isLiveAccount } = await import("@/services/broker-sync");
  if (!(await isLiveAccount(accountId))) throw new Error("Your Groww account is closed or deleted in Arth. Choose another account.");
  const total = totalOf(v.holdings);
  // Whatever Viveka doesn't know keeps Arth's own last figure, rather than becoming 0.
  if (total != null && v.cash) await saveBrokerSnapshot(accountId, total, v.cash.amount);
  else if (total != null) await addOrUpdateSnapshot(accountId, todayIso(), total, "broker");
  else if (v.cash) await addOrUpdateFundSnapshot(accountId, todayIso(), v.cash.amount, "broker");
  settingsStorage.set(HOLDINGS_CACHE, JSON.stringify(v.holdings));
  settingsStorage.set(LAST_SYNCED, new Date().toISOString());
  bumpDataVersion();
}

/** Asks Viveka and compares. Everything matching is saved at once; anything else waits for applyCheck. */
export function checkWithViveka(accountId: string): Promise<CheckResult> {
  asking ??= run(accountId).finally(() => {
    asking = null;
  });
  return asking;
}

async function run(accountId: string): Promise<CheckResult> {
  const request = Crypto.randomUUID();
  held = null;
  const base: CheckResult = { at: Date.now(), accountId, error: null, answer: null, first: false, differences: [], saved: false };
  const read = readAnswer(await askHoldings(request).catch(() => null), request);
  if (!read.ok) return (held = { ...base, at: Date.now(), error: read.error });

  const [value, cash] = await Promise.all([getLatestSnapshot(accountId), getLatestFundSnapshot(accountId)]);
  const mine = getCachedGrowwHoldings();
  const differences = compare({ holdings: mine, value: value?.portfolio_value ?? null, cash: cash?.fund_value ?? null }, read.answer);
  const result: CheckResult = { ...base, at: Date.now(), answer: read.answer, first: mine == null, differences };
  if (mine != null && differences.length === 0) {
    await save(accountId, read.answer);
    result.saved = true;
  }
  return (held = result);
}

/** "Update Arth": saves the answer being shown. */
export async function applyCheck(result: CheckResult): Promise<CheckResult> {
  if (!result.answer) return result;
  if (getBrokerLinkedAccount("groww") !== result.accountId) throw new Error("The account changed. Check again.");
  await save(result.accountId, result.answer);
  return (held = { ...result, saved: true });
}

/** Groww is brought in by Sync: linked, and Viveka is on this phone. Without Viveka its value is typed in again. */
export function growwSyncs(): boolean {
  return !!getBrokerLinkedAccount("groww") && vivekaStatus() !== "none";
}

/**
 * Sync's turn for Groww. An answer that came in behind the app lock and was never seen is used rather than asking twice;
 * otherwise it asks afresh.
 */
export async function checkForSync(accountId: string): Promise<CheckResult> {
  dismissSeen();
  return lastCheck(accountId) ?? checkWithViveka(accountId);
}

export { openViveka, vivekaStatus, type VivekaStatus };
