import { useState } from "react";
import { ScrollView } from "react-native";
import { AccountTop, accountTabs, type AccountTab } from "@/components/demat/AccountTop";
import { HistoryView } from "@/components/demat/HistoryTab";
import { HoldingTab } from "@/components/demat/HoldingTab";
import { SalesList } from "@/components/demat/SalesList";
import { SnapshotMonths } from "@/components/demat/SnapshotMonths";
import { FAB, SwipePager } from "@/components/ui";
import type { AccountHistory, HistorySale } from "@/services/broker-history/history";
import type { AccountHoldings } from "@/services/demat-holdings";
import { buildDematMonths } from "@/services/demat-statement";
import { Frame } from "../preview-kit/Frame";

/** The demat account's pages: ?tab=snapshot|holding|history|sales, ?empty=1 for no holdings. Invented data. */
const snap = (date: string, value: number) => ({ id: date, date, value });
const months = buildDematMonths(
  "a",
  [snap("2026-10-31", 384100), snap("2026-11-20", 391100), snap("2026-11-30", 392500), snap("2026-12-01", 394400), snap("2026-12-02", 397600), snap("2026-12-03", 396250), snap("2026-12-04", 398400)],
  [snap("2026-10-31", 8900), snap("2026-11-27", 3900), snap("2026-12-03", 13900)],
  [
    { id: "t1", date: "2026-12-03", amount: 10000, from_account_id: "b", counterparty: "HDFC ****4821" },
    { id: "t2", date: "2026-11-27", amount: 5000, from_account_id: "a", counterparty: "SBI ****2207" },
    { id: "t3", date: "2026-09-12", amount: 20000, from_account_id: "b", counterparty: "HDFC ****4821" },
  ],
  "2026-12-04",
);
const holding = (title: string, qty: number, avg: number, price: number, day: number) => ({
  key: title,
  title,
  details: [`${qty} shares · avg ₹${avg}`, `LTP ₹${price}`],
  value: qty * price,
  pnl: { amount: qty * (price - avg), pct: (price / avg - 1) * 100 },
  invested: qty * avg,
  dayChangePct: day,
});
const rows = [
  holding("NIFTYBEES", 420, 248.1, 281.5, 0.42),
  holding("HDFCBANK", 90, 910, 985, -0.31),
  // A big holding, so line 3's long figures show whether they fit.
  holding("BIGHOLD-EQ", 3, 115432.57, 123456.78, -12.34),
  // A fund: no day change from the broker, its NAV keeps its date.
  { ...holding("Parag Parikh Flexi Cap Fund - Direct Plan Growth", 45, 1610, 1520, 0), details: ["45 units · avg ₹1,610", "NAV ₹1,520 · 3 Dec 2026"], dayChangePct: null, fund: true },
];
const holdings: AccountHoldings[] = [
  { broker: "kite", brokerLabel: "Zerodha", rows, current: 275280, invested: 258552, lastSynced: "2026-12-04T10:10:00Z", route: "/settings/kite-connect" },
];
const sale = (s: Partial<HistorySale>): HistorySale => ({
  id: s.symbol ?? "x", source: "report", broker: "kite", symbol: "", isin: null, quantity: 20, buyDate: "2025-03-12", sellDate: "2026-07-08",
  buyValue: 24600, sellValue: 31000, taxable: 6400, charges: 0, stt: 0, category: "long_term", assetClass: "equity", checkReason: null, ...s,
});
const sales = [
  sale({ symbol: "RELIANCE" }),
  sale({ symbol: "WIPRO", quantity: 160, buyDate: "2026-02-03", sellDate: "2026-07-21", buyValue: 36400, sellValue: 41000, taxable: 4600, category: "short_term" }),
  sale({ symbol: "BHARATBOND", quantity: 15, buyDate: "2026-01-10", sellDate: "2026-08-14", buyValue: 17600, sellValue: 18000, taxable: 400, category: "short_term", checkReason: "Looks like a bond, which isn't taxed like shares" }),
  sale({ id: null, symbol: "SBIN", source: "calculated", quantity: 30, buyDate: "2026-10-02", sellDate: "2026-11-09", buyValue: 24900, sellValue: 24100, taxable: -800, category: "short_term" }),
];
const history: AccountHistory = {
  fy: 2026,
  sales,
  totals: { shortTerm: 4200, longTerm: 6400, crypto: 0, otherIncome: 0 } as AccountHistory["totals"],
  byQuarter: { 1: 0, 2: 11400, 3: -800, 4: 0 },
  source: "report",
  coveredUntil: null,
  unmatched: [],
  needsCheck: 1,
  gainsBasis: "Zerodha's figures are before charges.",
  chargesTotal: 412,
  money: {
    added: 60000, withdrawn: 5000, unmatched: 0, hasRecords: true, fromStatement: true,
    byQuarter: { 1: { added: 30000, withdrawn: 0 }, 2: { added: 20000, withdrawn: 0 }, 3: { added: 10000, withdrawn: 5000 }, 4: { added: 0, withdrawn: 0 } },
  },
  mutualFunds: { bought: 48000, sold: 0 },
  captures: [{ broker: "kite", brokerName: "Zerodha", firstDate: "2026-11-09", lastCapturedAt: "2026-12-04T10:10:00Z", savedToday: true, missingDays: [], differences: [] }],
  brokers: ["kite"],
};

export default function PreviewDemat() {
  const params = typeof window !== "undefined" ? new URLSearchParams(window.location.search) : null;
  const asked = params?.get("tab") ?? null;
  // ?empty=1: an account no broker has synced, so Snapshot leads, as on the phone.
  const shown = params?.get("empty") === "1" ? [] : holdings;
  const tabs = accountTabs(shown.length > 0);
  const [tab, setTab] = useState<AccountTab>(asked === "holding" || asked === "history" || asked === "snapshot" ? asked : tabs[0].value);
  if (asked === "sales") {
    return (
      <Frame title="Jul - Sep 2026" back>
        <SalesList sales={sales} onOpen={() => {}} />
      </Frame>
    );
  }
  return (
    <Frame title="Demat" back scroll={false} overlay={tab === "snapshot" ? <FAB icon="add" label="Snapshot" onPress={() => {}} /> : undefined}>
      <AccountTop name="Sample Broker" holdings={398400} cash={13900} asOf="4 Dec 2026, 3:40 pm" />
      <SwipePager
        pages={tabs.map((t) => ({ key: t.value, label: t.label }))}
        activeIndex={tabs.findIndex((t) => t.value === tab)}
        onIndexChange={(i) => setTab(tabs[i].value)}
        fill
      >
        {tabs.map((t) => (
          <ScrollView key={t.value} contentContainerStyle={{ paddingBottom: 100 }}>
            {t.value === "snapshot" && <SnapshotMonths months={months} onOpenDay={() => {}} />}
            {t.value === "holding" && <HoldingTab holdings={shown} />}
            {t.value === "history" && <HistoryView history={history} fy={2026} currentFy={2026} onFy={() => {}} onSales={() => {}} onImport={() => {}} />}
          </ScrollView>
        ))}
      </SwipePager>
    </Frame>
  );
}
