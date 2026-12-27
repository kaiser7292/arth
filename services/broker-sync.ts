import { getBrokerLinkedAccount } from "@/services/broker-link";
import { getAngelCredentials, getAngelLastSynced, isAngelConnected, syncAngelData } from "@/services/angel-connect";
import { getAccountById, saveBrokerSnapshot } from "@/services/financial-account";
import { getKiteCredentials, getLastSynced as getKiteLastSynced, isKiteTokenExpired, syncKiteData } from "@/services/kite-connect";
import { getZebpayLastSynced, isZebpayConnected, syncZebpayData } from "@/services/zebpay-connect";
import { getUpstoxLastSynced, isUpstoxConnected, syncUpstoxData } from "@/services/upstox-connect";
import { getDhanLastSynced, isDhanConnected, syncDhanData } from "@/services/dhan-connect";
import { checkForSync, ERROR_TEXT, getGrowwLastSynced, growwSyncs, totalOf, vivekaStatus, type CheckResult } from "@/services/viveka-link";

/**
 * One tap in Investments: fetch each connected broker and save today's snapshot. A broker's trouble
 * stays its own, so the others still save. Zerodha's login ends every day and can only be renewed on
 * its own page, so that one comes back asking for a login rather than failing.
 */
export type SyncBroker = "kite" | "angel" | "zebpay" | "upstox" | "dhan";

/** What Sync brings in: the brokers Arth connects to itself, and Groww, which it asks Viveka for. */
export type SyncSource = SyncBroker | "groww";

export const SYNC_BROKER_NAMES: Record<SyncSource, string> = { kite: "Zerodha", angel: "Angel One", zebpay: "Zebpay", upstox: "Upstox", dhan: "Dhan", groww: "Groww" };

export const SYNC_BROKER_ROUTES: Record<SyncSource, string> = {
  kite: "/settings/kite-connect",
  angel: "/settings/angel-connect",
  zebpay: "/settings/zebpay-connect",
  upstox: "/settings/upstox-connect",
  dhan: "/settings/dhan-connect",
  groww: "/investments/viveka-check",
};

export type BrokerSyncResult =
  | { broker: SyncSource; status: "saved"; portfolio: number; fund: number }
  | { broker: SyncSource; status: "needs_login" }
  | { broker: SyncSource; status: "needs_account" }
  /** Groww only: shares or cash don't match Arth, so nothing is saved until you say so. */
  | { broker: "groww"; status: "differs"; count: number }
  | { broker: SyncSource; status: "failed"; message: string };

const money = (v: string | number | null | undefined) => (typeof v === "number" ? v : parseFloat(v ?? "") || 0);

/** The brokers Arth reaches by itself, so without Groww: background syncs run from this list, and Viveka must never open unasked. */
export async function getConnectedBrokers(): Promise<SyncBroker[]> {
  const [kite, angel] = await Promise.all([
    getKiteCredentials().catch(() => null),
    isAngelConnected() ? Promise.resolve(true) : getAngelCredentials().then((c) => !!c).catch(() => false),
  ]);
  const out: SyncBroker[] = [];
  if (kite?.apiKey) out.push("kite");
  if (angel) out.push("angel");
  if (isZebpayConnected()) out.push("zebpay");
  if (isUpstoxConnected()) out.push("upstox");
  if (isDhanConnected()) out.push("dhan");
  return out;
}

const looksLikeExpiredLogin = (message: string) => {
  const m = message.toLowerCase().replace(/_/g, " ");
  return message === "TOKEN_EXPIRED" || m.includes("access token") || m.includes("api key") || m.includes("invalid token") || m.includes("token expired");
};

export async function syncBroker(broker: SyncBroker): Promise<BrokerSyncResult> {
  try {
    if (broker === "kite") {
      if (isKiteTokenExpired()) return { broker, status: "needs_login" };
      const r = await syncKiteData();
      if (!r.linkedAccountId || !(await isLiveAccount(r.linkedAccountId))) return { broker, status: "needs_account" };
      const saved = await saveBrokerSnapshot(r.linkedAccountId, r.portfolioTotal, r.fundsAvailable);
      await alsoSaveTrades(broker);
      return { broker, status: "saved", ...saved };
    }

    const accountId = getBrokerLinkedAccount(broker);
    if (!accountId || !(await isLiveAccount(accountId))) return { broker, status: "needs_account" };

    if (broker === "angel") {
      const r = await syncAngelData();
      // Holdings without a total would save a false ₹0 over the real value.
      if (r.holdings.length > 0 && !r.totalHolding) {
        return { broker, status: "failed", message: "Angel One didn't send your portfolio total. Try again in a moment." };
      }
      const saved = await saveBrokerSnapshot(accountId, money(r.totalHolding?.totalholdingvalue), money(r.funds?.availablecash ?? r.funds?.net));
      await alsoSaveTrades(broker);
      return { broker, status: "saved", ...saved };
    }

    if (broker === "upstox") {
      const r = await syncUpstoxData();
      // While Upstox's funds service is down (midnight to 5:30 am) funds are the last synced figure.
      const saved = await saveBrokerSnapshot(accountId, r.portfolioTotal, r.funds ?? 0);
      await alsoSaveTrades(broker);
      return { broker, status: "saved", ...saved };
    }

    if (broker === "dhan") {
      const r = await syncDhanData();
      const saved = await saveBrokerSnapshot(accountId, r.portfolioTotal, r.funds ?? 0);
      await alsoSaveTrades(broker);
      return { broker, status: "saved", ...saved };
    }

    const r = await syncZebpayData();
    const saved = await saveBrokerSnapshot(accountId, r.totalInr, r.inrBalance);
    await alsoSaveTrades(broker);
    return { broker, status: "saved", ...saved };
  } catch (e) {
    const message = e instanceof Error && e.message ? e.message : "Couldn't sync.";
    if (message === "NO_ACCOUNT_LINKED") return { broker, status: "needs_account" };
    if (broker === "kite" && looksLikeExpiredLogin(message)) return { broker, status: "needs_login" };
    if (message.includes("NativeDatabase")) return { broker, status: "failed", message: "Fetched, but couldn't save it. Sync again." };
    return { broker, status: "failed", message };
  }
}

/** The link outlives a disconnect, so the account may have been closed or deleted since. */
export async function isLiveAccount(id: string): Promise<boolean> {
  const a = await getAccountById(id).catch(() => null);
  return !!a && a.is_active === 1 && !a.closed_at;
}

/** A sync is also a chance to keep today's trades. Never in the way of the sync itself. */
async function alsoSaveTrades(broker: SyncBroker): Promise<void> {
  try {
    const { captureBroker } = await import("@/services/broker-history/capture");
    const { syncBrokerReminders } = await import("@/services/broker-history/reminders");
    await captureBroker(broker);
    await syncBrokerReminders();
  } catch {
    // The day can still be filled from a report.
  }
}

export function growwResult(r: CheckResult): BrokerSyncResult {
  const broker = "groww" as const;
  if (r.error || !r.answer) return { broker, status: "failed", message: ERROR_TEXT[r.error ?? "failed"] };
  if (!r.saved) return { broker, status: "differs", count: r.differences.length };
  const portfolio = totalOf(r.answer.holdings);
  if (portfolio == null) return { broker, status: "failed", message: "Viveka has no price for one of your shares, so today's value wasn't saved." };
  return { broker, status: "saved", portfolio, fund: r.answer.cash?.amount ?? 0 };
}

/** Opens Viveka for a moment to ask it, so only ever from a tap on Sync. */
async function syncGroww(): Promise<BrokerSyncResult> {
  try {
    const accountId = getBrokerLinkedAccount("groww");
    if (!accountId || !(await isLiveAccount(accountId))) return { broker: "groww", status: "needs_account" };
    if (vivekaStatus() === "old") return { broker: "groww", status: "failed", message: "Update Viveka on this phone, then sync again." };
    return growwResult(await checkForSync(accountId));
  } catch (e) {
    const message = e instanceof Error && e.message && !e.message.includes("NativeDatabase") ? e.message : "Couldn't save it. Sync again.";
    return { broker: "groww", status: "failed", message };
  }
}

/** `wanted` turns false when the screen has been left: Viveka then isn't opened over whatever you went to. */
export async function syncAllBrokers(wanted: () => boolean = () => true): Promise<BrokerSyncResult[]> {
  const brokers = await getConnectedBrokers();
  // One at a time: each save is a database transaction, and two at once fail each other.
  const results: BrokerSyncResult[] = [];
  for (const broker of brokers) results.push(await syncBroker(broker));
  // Last, because it leaves Arth for a moment.
  if (growwSyncs() && wanted()) results.push(await syncGroww());
  return results;
}

export interface LastSyncRun {
  /** The newest sync of any connected broker, ISO. */
  at: string;
  brokers: SyncSource[];
  /** Connected brokers that didn't sync on the day of the newest one, and why (as far as Arth can tell). */
  behind: { broker: SyncSource; reason: "needs_login" | "older" }[];
}

const localDay = (iso: string) => {
  const d = new Date(iso);
  return isNaN(d.getTime()) ? "" : `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
};

/** When the brokers last synced, for Investments' value card. Null if none is connected or none has synced. */
export async function getLastSyncRun(): Promise<LastSyncRun | null> {
  const brokers: SyncSource[] = [...(await getConnectedBrokers()), ...(growwSyncs() ? ["groww" as const] : [])];
  const last: Record<SyncSource, () => string | null> = {
    kite: getKiteLastSynced,
    angel: getAngelLastSynced,
    zebpay: getZebpayLastSynced,
    upstox: getUpstoxLastSynced,
    dhan: getDhanLastSynced,
    groww: getGrowwLastSynced,
  };
  const times = new Map(brokers.map((b) => [b, last[b]()] as const));
  const at = [...times.values()].filter((t): t is string => !!t && !isNaN(new Date(t).getTime()))
    .sort((a, b) => new Date(a).getTime() - new Date(b).getTime())
    .pop();
  if (!at) return null;
  const day = localDay(at);
  const behind = brokers
    .filter((b) => {
      const t = times.get(b);
      return !t || localDay(t) !== day;
    })
    .map((broker) => ({ broker, reason: broker === "kite" && isKiteTokenExpired() ? ("needs_login" as const) : ("older" as const) }));
  return { at, brokers, behind };
}
