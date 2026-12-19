import { ScrollView, View } from "react-native";
import { Text } from "@/components/ui";
import { HeatMapView } from "@/components/insights/CompareHeatMap";
import type { ComparisonRow } from "@/services/comparison-insights";

/**
 * The Compare heat map with invented payments, one card per kind of comparison
 * (week, month, quarter, year), "today" fixed at 19 Dec 2026, April financial year.
 * Every figure is invented.
 */

const names = new Map([
  ["food", "Food & Dining"],
  ["groc", "Groceries"],
  ["travel", "Travel"],
  ["shop", "Shopping"],
]);

function rows(start: string, end: string, seed0: number, scale: number): ComparisonRow[] {
  let seed = seed0;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const cats = ["food", "groc", "travel", "shop"];
  const out: ComparisonRow[] = [];
  const d = new Date(`${start}T00:00:00`);
  const last = new Date(`${end}T00:00:00`);
  let id = 0;
  while (d <= last) {
    const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    if (iso > "2026-12-19") break;
    if (rnd() > 0.25) out.push({ id: `${seed0}-${++id}`, date: iso, amount: Math.round((200 + rnd() * 1500) * scale), category_id: cats[Math.floor(rnd() * 4)] });
    d.setDate(d.getDate() + 1);
  }
  return out;
}

const CASES = [
  { title: "Week", r1: ["2026-12-07", "2026-12-13"], r2: ["2026-12-14", "2026-12-20"] },
  { title: "Month", r1: ["2026-11-01", "2026-11-30"], r2: ["2026-12-01", "2026-12-31"] },
  { title: "Quarter", r1: ["2026-07-01", "2026-09-30"], r2: ["2026-10-01", "2026-12-31"] },
  { title: "Year", r1: ["2025-04-01", "2026-03-31"], r2: ["2026-04-01", "2027-03-31"] },
  { title: "Custom, 8 days", r1: ["2026-11-29", "2026-12-06"], r2: ["2026-12-07", "2026-12-14"] },
  { title: "Custom, 30 days", r1: ["2026-10-20", "2026-11-18"], r2: ["2026-11-19", "2026-12-18"] },
  { title: "Custom, 2 months", r1: ["2026-08-15", "2026-10-14"], r2: ["2026-10-15", "2026-12-14"] },
  { title: "Custom, 6 months", r1: ["2025-07-01", "2025-12-31"], r2: ["2026-07-01", "2026-12-31"] },
  { title: "Custom, 2 years", r1: ["2023-04-01", "2025-03-31"], r2: ["2025-04-01", "2027-03-31"] },
];

export default function CompareHeatmapPreview() {
  return (
    <ScrollView className="flex-1 bg-background" contentContainerStyle={{ paddingVertical: 16, gap: 16 }}>
      {CASES.map((c, i) => (
        <View key={c.title} style={{ gap: 6 }}>
          <Text className="mx-4 text-xs font-semibold uppercase tracking-wider text-muted-foreground">{c.title}</Text>
            <HeatMapView
              r1Start={c.r1[0]}
              r1End={c.r1[1]}
              r2Start={c.r2[0]}
              r2End={c.r2[1]}
              rows={{ prev: rows(c.r1[0], c.r1[1], 7 + i, 1), cur: rows(c.r2[0], c.r2[1], 31 + i, 1.2) }}
              names={names}
              today="2026-12-19"
              fyStartMonth={4}
            />
        </View>
      ))}
    </ScrollView>
  );
}
