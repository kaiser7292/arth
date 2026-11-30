import { NetWorthTrendCard } from "@/components/goals/NetWorthTrendCard";
import type { NetWorthPoint } from "@/services/net-worth-history";
import { Frame } from "../preview-kit/Frame";

/** Website screenshot: Net worth over the year. Invented data. */
const MONTHS = ["2026-03", "2026-04", "2026-05", "2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"];
const zero = { saved: 0, marketGains: 0, loansPaidDown: 0, other: 0 };
const POINTS: NetWorthPoint[] = MONTHS.map((month, i) => {
  // Ends on the same November figures as the other shots (bank ₹2,26,690 + wallet ₹3,955,
  // investments ₹14,54,000 + EPF ₹6,84,500, Hisaab ₹4,150, ICICI card ₹18,240, car loan ₹6,13,662).
  const k = MONTHS.length - 1 - i;
  const liquidCash = 230645 - k * 21000;
  const investments = 2138500 - k * 30000 + (i % 3 === 1 ? -22000 : 0);
  const receivables = 4150 + k * 1500;
  const cards = 18240 + (i % 2) * 6000;
  const loans = 613662 + k * 9200;
  const payables = 0;
  const netWorth = liquidCash + investments + receivables - cards - loans - payables;
  return {
    month,
    asOfDate: `${month}-28`,
    savings: liquidCash,
    market: investments,
    cards,
    loans,
    hisaab: receivables - payables,
    liquidCash,
    investments,
    receivables,
    payables,
    netWorth,
    estimated: false,
    change: i === 0 ? zero : { saved: 21000 + 20000, marketGains: i % 3 === 1 ? -22000 : 10000, loansPaidDown: 9200, other: -1500 },
  } as unknown as NetWorthPoint;
});

export default function ShotNetWorth() {
  return (
    <Frame title="Net worth" back icons={["search-outline"]}>
      <NetWorthTrendCard points={POINTS} fyStartMonth="2026-04" />
    </Frame>
  );
}
