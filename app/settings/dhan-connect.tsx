import { TotpBrokerScreen, type TotpBrokerDriver } from "@/components/broker/TotpBrokerScreen";
import { dhanHoldingRow } from "@/services/portfolio-rows";
import {
  clearDhanSession,
  dhanInvested,
  dhanPortfolioTotal,
  getCachedDhanFunds,
  getCachedDhanHoldings,
  getDhanClientId,
  getDhanClientName,
  getDhanLastSynced,
  isDhanConnected,
  isDhanTokenExpired,
  syncDhanData,
} from "@/services/dhan-connect";

const driver: TotpBrokerDriver = {
  broker: "dhan",
  name: "Dhan",
  icon: "pulse-outline",
  credentialsRoute: "/settings/dhan-connect-credentials",
  syncs: "Connect your Dhan account to bring in your holdings and available funds, and keep each day's trades.",
  loginNote: "A Dhan login lasts about a day; Arth logs in again by itself from your PIN and TOTP secret.",
  isConnected: isDhanConnected,
  isTokenExpired: () => isDhanTokenExpired(),
  lastSynced: getDhanLastSynced,
  accountLabel: async () => getDhanClientName() ?? (await getDhanClientId()),
  accountNumber: getDhanClientId,
  cached: () => {
    const holdings = getCachedDhanHoldings();
    return {
      rows: holdings.map(dhanHoldingRow),
      current: dhanPortfolioTotal(holdings),
      invested: dhanInvested(holdings),
      funds: getCachedDhanFunds(),
    };
  },
  sync: async () => {
    await syncDhanData();
  },
  clearSession: clearDhanSession,
};

export default function DhanConnectScreen() {
  return <TotpBrokerScreen driver={driver} />;
}
