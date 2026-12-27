import { getAngelCredentials, getAngelLastSynced, isAngelConnected } from "@/services/angel-connect";
import { getBrokerLinkedAccount } from "@/services/broker-link";
import { isPartOn } from "@/services/customise";
import { getDhanLastSynced, isDhanConnected } from "@/services/dhan-connect";
import { emailReadingAvailable, getConnectedAddress, getLastCheckAt, isAuthBroken } from "@/services/email/settings";
import { getKiteCredentials, getLastSynced as getKiteLastSynced, getLinkedAccountId, isKiteTokenExpired } from "@/services/kite-connect";
import { getUpstoxLastSynced, isUpstoxConnected } from "@/services/upstox-connect";
import { getGrowwLastSynced, vivekaStatus } from "@/services/viveka-link";
import { getZebpayLastSynced, isZebpayConnected } from "@/services/zebpay-connect";
import { formatRelativeDateTime } from "@/utils/date";

/**
 * Settings → Connections: every outside account Arth reads from, with where each one stands. Read
 * from what's saved on the phone, so opening the screen never calls a broker or an inbox.
 */

export type ConnectionId = "kite" | "angel" | "upstox" | "dhan" | "zebpay" | "groww" | "email";

/** connected: fine. attention: connected, but something needs the person. off: not set up. */
export type ConnectionState = "connected" | "attention" | "off";

export interface Connection {
  id: ConnectionId;
  name: string;
  icon: string;
  route: string;
  state: ConnectionState;
  /** The short pill: Connected, Needs login, Link an account, Not set up. */
  badge: string;
  /** The line under the name. */
  detail: string;
}

export interface BrokerFacts {
  id: Exclude<ConnectionId, "email">;
  connected: boolean;
  /** Only Zerodha: its login ends daily and can't be renewed without the person. */
  needsLogin: boolean;
  linked: boolean;
  lastSynced: string | null;
}

export interface EmailFacts {
  address: string | null;
  authBroken: boolean;
  lastCheck: number | null;
}

const BROKERS: Record<BrokerFacts["id"], { name: string; icon: string; route: string; offDetail: string }> = {
  kite: { name: "Zerodha", icon: "trending-up-outline", route: "/settings/kite-connect", offDetail: "Holdings, mutual funds and funds" },
  angel: { name: "Angel One", icon: "bar-chart-outline", route: "/settings/angel-connect", offDetail: "Holdings, positions and funds" },
  upstox: { name: "Upstox", icon: "stats-chart-outline", route: "/settings/upstox-connect", offDetail: "Holdings and funds" },
  dhan: { name: "Dhan", icon: "pulse-outline", route: "/settings/dhan-connect", offDetail: "Holdings and funds" },
  zebpay: { name: "Zebpay", icon: "logo-bitcoin", route: "/settings/zebpay-connect", offDetail: "Crypto balances" },
  groww: { name: "Groww", icon: "leaf-outline", route: "/investments/viveka-check", offDetail: "Shares and cash, from Viveka on this phone" },
};

const synced = (iso: string | null, now: Date) => (iso ? `Synced ${formatRelativeDateTime(iso, now)}` : "Not synced yet");

/** Pure. */
export function brokerConnection(f: BrokerFacts, now: Date = new Date()): Connection {
  const b = BROKERS[f.id];
  const base = { id: f.id, name: b.name, icon: b.icon, route: b.route };
  if (!f.connected) return { ...base, state: "off", badge: "Not set up", detail: b.offDetail };
  if (f.needsLogin) return { ...base, state: "attention", badge: "Needs login", detail: `Log in to sync today · ${synced(f.lastSynced, now)}` };
  if (!f.linked) return { ...base, state: "attention", badge: "Link an account", detail: "Pick the demat account its holdings go to" };
  return { ...base, state: "connected", badge: "Connected", detail: synced(f.lastSynced, now) };
}

/** Pure. */
export function emailConnection(f: EmailFacts, now: Date = new Date()): Connection {
  const base = { id: "email" as const, name: "Bank emails", icon: "mail-outline", route: "/settings/email" };
  if (!f.address) return { ...base, state: "off", badge: "Not set up", detail: "Read bank alerts and statements from your inbox" };
  if (f.authBroken) return { ...base, state: "attention", badge: "Needs password", detail: `${f.address} · sign-in stopped working` };
  const checked = f.lastCheck != null ? `checked ${formatRelativeDateTime(new Date(f.lastCheck).toISOString(), now)}` : "not checked yet";
  return { ...base, state: "connected", badge: "Connected", detail: `${f.address} · ${checked}` };
}

export interface ConnectionList {
  /** Empty when Investments is switched off in Customise. */
  brokers: Connection[];
  /** Null when email reading isn't available on this phone or build. */
  email: Connection | null;
}

export async function getConnections(now: Date = new Date()): Promise<ConnectionList> {
  let brokers: Connection[] = [];
  if (isPartOn("investments")) {
    const [kite, angelCreds] = await Promise.all([getKiteCredentials().catch(() => null), getAngelCredentials().catch(() => null)]);
    const facts: BrokerFacts[] = [
      { id: "kite", connected: !!kite?.apiKey, needsLogin: !!kite?.apiKey && isKiteTokenExpired(), linked: !!getLinkedAccountId(), lastSynced: getKiteLastSynced() },
      { id: "angel", connected: isAngelConnected() || !!angelCreds, needsLogin: false, linked: !!getBrokerLinkedAccount("angel"), lastSynced: getAngelLastSynced() },
      { id: "upstox", connected: isUpstoxConnected(), needsLogin: false, linked: !!getBrokerLinkedAccount("upstox"), lastSynced: getUpstoxLastSynced() },
      { id: "dhan", connected: isDhanConnected(), needsLogin: false, linked: !!getBrokerLinkedAccount("dhan"), lastSynced: getDhanLastSynced() },
      { id: "zebpay", connected: isZebpayConnected(), needsLogin: false, linked: !!getBrokerLinkedAccount("zebpay"), lastSynced: getZebpayLastSynced() },
    ];
    // Only when the companion app is on this phone, or was linked before.
    const growwLinked = !!getBrokerLinkedAccount("groww");
    if (growwLinked || vivekaStatus() !== "none") facts.push({ id: "groww", connected: growwLinked, needsLogin: false, linked: growwLinked, lastSynced: getGrowwLastSynced() });
    brokers = facts.map((f) => brokerConnection(f, now));
  }
  const email = emailReadingAvailable()
    ? emailConnection({ address: getConnectedAddress(), authBroken: isAuthBroken(), lastCheck: getLastCheckAt() }, now)
    : null;
  return { brokers, email };
}

/** The Settings row's line: "3 connected · Zerodha needs a login". Pure. */
export function connectionsSummary(list: ConnectionList): string {
  const all = [...list.brokers, ...(list.email ? [list.email] : [])];
  const on = all.filter((c) => c.state !== "off");
  if (on.length === 0) {
    if (list.brokers.length === 0) return "Bank emails";
    return list.email ? "Brokers and bank emails" : "Zerodha, Angel One, Upstox, Dhan, Zebpay";
  }
  const first = on.find((c) => c.state === "attention");
  const head = `${on.length} connected`;
  return first ? `${head} · ${first.name} ${first.badge === "Needs login" ? "needs a login" : first.badge === "Needs password" ? "needs its password" : "needs an account linked"}` : head;
}
