import { TotpBrokerScreen, type TotpBrokerDriver } from "@/components/broker/TotpBrokerScreen";
import { upstoxHoldingRow } from "@/services/portfolio-rows";
import {
  clearUpstoxSession,
  getCachedUpstoxFunds,
  getCachedUpstoxHoldings,
  getUpstoxLastSynced,
  getUpstoxUserId,
  isUpstoxConnected,
  isUpstoxTokenExpired,
  syncUpstoxData,
  upstoxInvested,
  upstoxPortfolioTotal,
} from "@/services/upstox-connect";

const driver: TotpBrokerDriver = {
  broker: "upstox",
  name: "Upstox",
  icon: "stats-chart-outline",
  credentialsRoute: "/settings/upstox-connect-credentials",
  syncs: "Connect your Upstox account to bring in your holdings and available funds, and keep each day's trades.",
  loginNote: "Upstox ends every login at 3:30 am; Arth logs in again by itself from your PIN and TOTP secret.",
  isConnected: isUpstoxConnected,
  isTokenExpired: () => isUpstoxTokenExpired(),
  lastSynced: getUpstoxLastSynced,
  accountLabel: async () => getUpstoxUserId(),
  accountNumber: async () => getUpstoxUserId(),
  cached: () => {
    const holdings = getCachedUpstoxHoldings();
    return {
      rows: holdings.map(upstoxHoldingRow),
      current: upstoxPortfolioTotal(holdings),
      invested: upstoxInvested(holdings),
      funds: getCachedUpstoxFunds(),
    };
  },
  sync: async () => {
    await syncUpstoxData();
  },
  clearSession: clearUpstoxSession,
};

export default function UpstoxConnectScreen() {
  return <TotpBrokerScreen driver={driver} />;
}
