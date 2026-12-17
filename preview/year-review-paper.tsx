import { useEffect, useMemo, useState } from "react";
import { Pressable, View } from "react-native";
import { Text } from "@/components/ui";
import { INKS, isDark } from "@/components/year-review/paper/Paper";
import { storyPages, yearName } from "@/components/year-review/paper/Slides";
import { ShareCard } from "@/components/year-review/ShareCard";
import { buildShareLines, type YearReview } from "@/services/reports/year-review";

/**
 * The year review's pages with an invented year, for checking the look: ?page=N opens one
 * (the last is the share poster); tap to go to the next. Every figure is invented.
 */

function inventedReview(): YearReview {
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const daily: YearReview["daily"] = [];
  const start = new Date(Date.UTC(2026, 0, 1));
  for (let i = 0; i < 351; i++) {
    const d = new Date(start.getTime() + i * 86_400_000);
    const iso = d.toISOString().slice(0, 10);
    const dow = d.getUTCDay();
    let amt = rnd() < 0.12 ? 0 : 400 + rnd() * 1800 * (dow === 0 || dow === 6 ? 1.8 : 1);
    if (d.getUTCDate() === 1) amt += 18000 + rnd() * 4000;
    if (rnd() < 0.04) amt += 6000 + rnd() * 12000;
    if (iso === "2026-11-08") amt = 48200;
    if (amt > 0) daily.push({ date: iso, amount: Math.round(amt) });
  }
  const months = Array.from({ length: 12 }, (_, m) => {
    const key = `2026-${String(m + 1).padStart(2, "0")}`;
    return { month: key, total: daily.filter((d) => d.date.startsWith(key)).reduce((s, d) => s + d.amount, 0) };
  });
  const spent = daily.reduce((s, d) => s + d.amount, 0);
  return {
    fyYear: 2026,
    calendar: true,
    fyLabel: "2026",
    startDate: "2026-01-01",
    endDate: "2026-12-17",
    isComplete: false,
    totals: { spent, moneyIn: 1640000, txCount: 2184, smsCount: 1911 },
    savings: { ratePct: 31.4, targetPct: 30, saved: 515000, income: 1640000, prevRatePct: 24, source: "plan" },
    netWorth: {
      start: 2400000,
      end: 3180000,
      change: 780000,
      points: months.map((m, i) => ({ month: m.month, netWorth: 2400000 + i * 60000 + (i % 3) * 25000 })),
    },
    categories: [
      { id: "f", name: "Food & dining", color: "", amount: spent * 0.27, pct: 27 },
      { id: "r", name: "Rent", color: "", amount: spent * 0.22, pct: 22 },
      { id: "s", name: "Shopping", color: "", amount: spent * 0.16, pct: 16 },
      { id: "t", name: "Travel", color: "", amount: spent * 0.11, pct: 11 },
      { id: "b", name: "Bills", color: "", amount: spent * 0.08, pct: 8 },
      { id: null, name: "Everything else", color: "", amount: spent * 0.16, pct: 16 },
    ],
    merchants: { bySpend: [{ name: "Amazon", amount: 182000, count: 64 }], byVisits: [{ name: "Swiggy", amount: 96400, count: 212 }] },
    months,
    biggestMonth: months.reduce((a, b) => (b.total > a.total ? b : a)),
    quietestMonth: months[1],
    debt: { start: 820000, end: 610000, reduced: 210000 },
    invested: { amount: 360000, fdsOpened: 2 },
    hisaab: { peopleSettled: 6, settledAmount: 42300, netAtEnd: 3500 },
    vsLastYear: {
      spentPrev: spent * 0.9,
      spentChangePct: 11,
      changes: [
        { name: "Travel", prev: 40000, curr: 92000, changePct: 130 },
        { name: "Food & dining", prev: 170000, curr: 150000, changePct: -12 },
      ],
    },
    daily,
    hours: [2, 1, 0, 0, 0, 1, 3, 9, 22, 31, 26, 24, 38, 41, 29, 24, 27, 33, 46, 61, 88, 72, 39, 12],
    weekdays: [92, 51, 48, 55, 60, 74, 110].map((v) => v * 1000),
    weekendPct: 37,
    biggestPurchase: { amount: 48200, name: "Croma", item: "New phone", date: "2026-11-08" },
    noSpend: { days: 41, longest: 6 },
    paySplit: { upi: spent * 0.64, card: spent * 0.27, other: spent * 0.09 },
    goals: [
      { name: "Emergency fund", kind: "goal", target: 200000, done: 210000, status: "met", date: null },
      { name: "Goa trip", kind: "milestone", target: 80000, done: 80000, status: "met", date: "2026-10-12" },
      { name: "New laptop", kind: "milestone", target: 150000, done: 96000, status: "missed", date: "2026-09-30" },
      { name: "Retirement SIP", kind: "goal", target: 360000, done: 270000, status: "going", date: null },
    ],
    work: { smsCount: 1911, statements: 14, minutesSaved: 1166 },
  };
}

export default function YearReviewPaper() {
  const r = useMemo(inventedReview, []);
  const pages = useMemo(() => storyPages(r, null), [r]);
  const [i, setI] = useState(0);
  const [clean, setClean] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined") return;
    const m = window.location.search.match(/page=(\d+)/);
    if (m) setI(Number(m[1]));
    setClean(/clean=1/.test(window.location.search));
    // The promo video's stage page (scripts/promo) moves the story along by message.
    const onMessage = (e: MessageEvent) => {
      if (e.data && typeof e.data.page === "number") setI(e.data.page);
    };
    window.addEventListener("message", onMessage);
    window.parent?.postMessage({ previewReady: true }, "*");
    return () => window.removeEventListener("message", onMessage);
  }, []);
  const total = pages.length + 1;
  const page = pages[i];
  const ink = page?.ink ?? INKS.cover;
  const mark = isDark(ink) ? "#FFFFFF" : ink.ink;
  return (
    <View style={{ flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: "#000" }}>
      <Pressable onPress={() => setI((n) => (n + 1) % total)} style={{ width: 390, height: 844, backgroundColor: ink.bg, overflow: "hidden" }}>
        <View key={i} style={{ flex: 1 }}>
          {page ? (
            page.node
          ) : (
            <View style={{ padding: 20, paddingTop: 92 }}>
              <ShareCard label={yearName(r)} lines={buildShareLines(r, true, String)} isComplete={false} days={r.daily} start={r.startDate} year="2026" />
            </View>
          )}
        </View>
        <View style={{ position: "absolute", top: 12, left: 12, right: 12, flexDirection: "row", gap: 4 }}>
          {Array.from({ length: total }, (_, k) => (
            <View key={k} style={{ flex: 1, height: 2.5, borderRadius: 2, backgroundColor: mark, opacity: k <= i ? 0.9 : 0.22 }} />
          ))}
        </View>
        {!clean && <Text style={{ position: "absolute", top: 24, left: 12, color: mark, fontSize: 11, opacity: 0.6 }}>{page?.key ?? "wrap"}</Text>}
      </Pressable>
    </View>
  );
}
