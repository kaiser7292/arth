import { useEffect, useMemo, useState } from "react";
import { Pressable, View } from "react-native";
import { Text } from "@/components/ui";
import { INKS, isDark } from "@/components/year-review/paper/Paper";
import { MonthShareCard, monthPages } from "@/components/month-story/paper/MonthPages";
import { buildMonthStory, monthShareLines, plainHeadline, type MonthStory } from "@/services/month-story";

/**
 * The month story's pages with an invented November, for checking the look: ?page=N opens one
 * (the last is the share poster), ?current=1 tells it as "December so far"; tap for the next page.
 * Every figure is invented.
 */

function inventedMonth(current: boolean): MonthStory {
  let seed = 11;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const places = ["Swiggy", "Blue Tokai", "Zepto", "Uber", "Amazon", "Croma", "Apollo Pharmacy"];
  const cats = ["food", "food", "groc", "travel", "shop", "shop", "health"];
  let id = 0;
  const rows = (ym: string, days: number, scale: number) => {
    const out: { id: string; date: string; amount: number; category_id: string | null; merchant_name: string | null; raw_merchant_name: string | null }[] = [];
    for (let d = 1; d <= days; d++) {
      if (rnd() < 0.2) continue;
      const n = 1 + Math.floor(rnd() * 3);
      for (let k = 0; k < n; k++) {
        const p = Math.floor(rnd() * 5);
        out.push({ id: `r${++id}`, date: `${ym}-${String(d).padStart(2, "0")}`, amount: Math.round((150 + rnd() * 900) * scale), category_id: cats[p], merchant_name: places[p], raw_merchant_name: null });
      }
    }
    out.push({ id: `r${++id}`, date: `${ym}-01`, amount: 22000, category_id: "rent", merchant_name: "Landlord", raw_merchant_name: null });
    return out;
  };
  const names = new Map([
    ["food", "Food & Dining"],
    ["groc", "Groceries"],
    ["travel", "Travel & Going Out"],
    ["shop", "Shopping & Gifts"],
    ["health", "Health & Wellness"],
    ["rent", "Rent & Utilities"],
  ]);
  const month = current ? "2026-12" : "2026-11";
  const prev = current ? "2026-11" : "2026-10";
  const now = rows(month, current ? 19 : 30, 1);
  now.push({ id: "big", date: `${month}-08`, amount: 24600, category_id: "shop", merchant_name: "Croma", raw_merchant_name: null });
  const s = buildMonthStory(month, now, rows(prev, 31, 1.15), names, 1, current ? new Date(2026, 11, 19) : new Date(2026, 11, 19));
  s.moneyIn = 148000;
  if (s.biggestPayment) s.biggestPayment.item = "Air fryer for Maa";
  return s;
}

export default function MonthStoryPaper() {
  const [current, setCurrent] = useState(false);
  const s = useMemo(() => inventedMonth(current), [current]);
  const pages = useMemo(() => monthPages(s, plainHeadline(s)), [s]);
  const [i, setI] = useState(0);
  useEffect(() => {
    if (typeof window === "undefined") return;
    const m = window.location.search.match(/page=(\d+)/);
    if (m) setI(Number(m[1]));
    setCurrent(/current=1/.test(window.location.search));
  }, []);
  const total = pages.length + 1;
  const page = pages[i];
  const ink = page?.ink ?? INKS.cover;
  const mark = isDark(ink) ? "#FFFFFF" : ink.ink;
  return (
    <View style={{ flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: "#000" }}>
      <Pressable onPress={() => setI((n) => (n + 1) % total)} style={{ width: 390, height: 844, backgroundColor: ink.bg, overflow: "hidden" }}>
        <View key={`${i}-${current}`} style={{ flex: 1 }}>
          {page ? (
            page.node
          ) : (
            <View style={{ padding: 20, paddingTop: 92 }}>
              <MonthShareCard s={s} lines={monthShareLines(s, false, (n) => `₹${Math.round(n).toLocaleString("en-IN")}`)} />
            </View>
          )}
        </View>
        <View style={{ position: "absolute", top: 12, left: 12, right: 12, flexDirection: "row", gap: 4 }}>
          {Array.from({ length: total }, (_, k) => (
            <View key={k} style={{ flex: 1, height: 2.5, borderRadius: 2, backgroundColor: mark, opacity: k <= i ? 0.9 : 0.22 }} />
          ))}
        </View>
        <Text style={{ position: "absolute", top: 24, left: 12, color: mark, fontSize: 11, opacity: 0.6 }}>{page?.key ?? "wrap"}</Text>
      </Pressable>
    </View>
  );
}
