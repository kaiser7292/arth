import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, View } from "react-native";
import { useRouter } from "expo-router";
import { Button, Card, Text } from "@/components/ui";
import { shadeOf } from "@/components/insights/SpendCalendar";
import { DEFAULT_USER_ID } from "@/constants/app";
import { changePctColor } from "@/constants/semantic-colors";
import { useTheme } from "@/hooks/use-theme";
import { useDataRefresh } from "@/hooks/use-data-refresh";
import { getComparisonRows, type ComparisonRow } from "@/services/comparison-insights";
import { heatPlan, shortDate, slotState, sumInto, type HeatPart } from "@/services/compare-heatmap";
import { categoryNames } from "@/services/reports/year-review";
import { getFYStartMonth } from "@/services/settings";
import { formatAmount, formatShortAmount } from "@/utils/format";
import { logger } from "@/utils/logger";

const short = (n: number) => formatShortAmount(Math.round(n));
const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/**
 * Compare's heat map (services/compare-heatmap.ts): both periods as two rows of cells, one step finer
 * than the periods (a week's days, a month's weeks, a quarter's months, a year's quarters), darker
 * the more was spent, on one scale. Beside each row: the period's name and total; under each column:
 * the change. Tap a column to see both side by side, what moved most, and the payments behind them.
 */
export function CompareHeatMap({ r1Start, r1End, r2Start, r2End }: { r1Start: string; r1End: string; r2Start: string; r2End: string }) {
  const [rows, setRows] = useState<{ prev: ComparisonRow[]; cur: ComparisonRow[] } | null>(null);
  const [names, setNames] = useState<Map<string, string>>(new Map());
  const seq = useRef(0);

  // A new pair of periods starts clean.
  useEffect(() => {
    setRows(null);
  }, [r1Start, r1End, r2Start, r2End]);

  const load = useCallback(async () => {
    const s = ++seq.current;
    try {
      const [prev, cur, cats] = await Promise.all([
        getComparisonRows(DEFAULT_USER_ID, r1Start, r1End),
        getComparisonRows(DEFAULT_USER_ID, r2Start, r2End),
        categoryNames(DEFAULT_USER_ID).catch(() => new Map<string, { name: string }>()),
      ]);
      if (s !== seq.current) return;
      setRows({ prev, cur });
      setNames(new Map([...cats].map(([id, c]) => [id, c.name])));
    } catch (e) {
      logger.warn("Compare heat map: load failed", e);
    }
  }, [r1Start, r1End, r2Start, r2End]);
  useDataRefresh(load);

  if (!rows) return null;
  return <HeatMapView key={`${r1Start}${r1End}${r2Start}${r2End}`} r1Start={r1Start} r1End={r1End} r2Start={r2Start} r2End={r2End} rows={rows} names={names} today={todayIso()} />;
}

/**
 * What a button says, kept to one line: "See Nov", "FY25-26" for a longer name, and for a long
 * custom range ("29 Nov–6 Dec") "See earlier" or "See later".
 */
function seeLabel(name: string, side: "prev" | "cur"): string {
  if (name.length <= 6) return `See ${name}`;
  if (name.length <= 9) return name;
  return side === "prev" ? "See earlier" : "See later";
}

/** The heat map itself, from the payments of both periods. Exported for the preview harness. */
export function HeatMapView({
  r1Start,
  r1End,
  r2Start,
  r2End,
  rows,
  names,
  today,
  fyStartMonth = getFYStartMonth(),
}: {
  r1Start: string;
  r1End: string;
  r2Start: string;
  r2End: string;
  rows: { prev: ComparisonRow[]; cur: ComparisonRow[] };
  names: Map<string, string>;
  today: string;
  fyStartMonth?: number;
}) {
  const theme = useTheme();
  const router = useRouter();
  const [picked, setPicked] = useState<number | null>(null);
  const plan = useMemo(() => heatPlan(r1Start, r1End, r2Start, r2End, fyStartMonth), [r1Start, r1End, r2Start, r2End, fyStartMonth]);
  const sums = useMemo(
    () => ({ prev: sumInto(plan.slots.map((s) => s.prev), rows.prev), cur: sumInto(plan.slots.map((s) => s.cur), rows.cur) }),
    [rows, plan],
  );

  // Open on the column that changed most, so the story starts with the news.
  useEffect(() => {
    if (picked != null) return;
    let best = -1;
    let gap = -1;
    plan.slots.forEach((s, k) => {
      if (!s.cur || !s.prev || slotState(s.cur, today) === "to_come") return;
      const d = Math.abs(sums.cur[k].total - sums.prev[k].total);
      if (d > gap) {
        gap = d;
        best = k;
      }
    });
    if (best >= 0 && gap > 0) setPicked(best);
  }, [sums, plan, picked, today]);

  const all = [...sums.prev, ...sums.cur].map((s) => s.total);
  const prevTotal = sums.prev.reduce((a, s) => a + s.total, 0);
  const curTotal = sums.cur.reduce((a, s) => a + s.total, 0);
  const curRunning = plan.slots.some((s) => s.cur && slotState(s.cur, today) !== "done");
  const showHeader = plan.slots.some((s) => s.header);
  // The label column is as wide as its words need ("Nov" ~40, "Dec W2" ~56, "FY25-26" ~64), so the
  // cells get the rest; with seven day columns the cell text steps down a size.
  const labelW = Math.min(
    78,
    Math.max(
      40,
      Math.ceil(Math.max(plan.prevName.length, plan.curName.length) * 8.6),
      Math.ceil(Math.max(short(prevTotal).length, short(curTotal).length + (curRunning ? 1 : 0)) * 7.2),
    ) + 6,
  );
  const cols = plan.slots.length;
  // Seven or more columns (a week by day, long custom ranges): each row's name and total go on a
  // line above it, so the cells get the card's full width.
  const stacked = cols >= 7;
  const gridW = stacked ? 0 : labelW;
  const cellFont = cols >= 8 ? 10 : cols >= 7 ? 11 : cols >= 5 ? 11 : 12;
  // The grid's text may grow with the phone's text size, but not past where the cells overflow.
  const GRID_SCALE = 1.2;
  // Past seven columns, or six with a month name in each cell, there's no room for ₹ in every
  // cell; the row totals keep it.
  const named = plan.slots.some((s) => s.prev?.name || s.cur?.name);
  const cellAmount = (n: number) => (cols >= 7 || (cols >= 6 && named) ? short(n).replace("₹", "") : short(n));
  const fill = (shade: number) => (shade === 0 ? theme.alpha("foreground", 0.06) : theme.alpha("primary", [0, 0.22, 0.42, 0.68, 1][shade]));
  const ink = (shade: number) => (shade >= 3 ? theme.primaryForeground : theme.mutedForeground);

  const cell = (part: HeatPart | null, total: number, k: number, side: "prev" | "cur") => {
    if (!part) return <View key={k} style={{ flex: 1 }} />;
    const state = slotState(part, today);
    const on = picked === k;
    const shade = state === "to_come" ? 0 : shadeOf(total, all);
    return (
      <View key={k} style={{ flex: 1, padding: cols >= 7 ? 1.5 : 2 }}>
        <Pressable
          onPress={() => setPicked(on ? null : k)}
          className="rounded-control items-center justify-center"
          style={{
            height: 46,
            backgroundColor: state === "to_come" ? "transparent" : fill(shade),
            borderWidth: on ? 2 : state === "to_come" ? 1.5 : 0,
            borderStyle: !on && state === "to_come" ? "dashed" : "solid",
            borderColor: on ? theme.foreground : theme.border,
          }}
          accessibilityRole="button"
          accessibilityState={{ selected: on }}
          accessibilityLabel={`${side === "prev" ? plan.prevName : plan.curName} ${part.name || plan.slots[k].header}: ${state === "to_come" ? "still to come" : formatAmount(total)}`}
        >
          {part.name ? (
            <Text className="text-label" style={{ color: ink(shade), fontSize: 10, fontWeight: "600" }} numberOfLines={1} maxFontSizeMultiplier={GRID_SCALE}>
              {part.name}
            </Text>
          ) : null}
          <Text className="text-label font-semibold" style={{ color: ink(shade), fontSize: cellFont, letterSpacing: -0.2 }} numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={GRID_SCALE}>
            {state === "to_come" ? "–" : `${cellAmount(total)}${state === "so_far" ? "*" : ""}`}
          </Text>
        </Pressable>
      </View>
    );
  };

  const label = (name: string, total: number, color: string, running: boolean) => (
    <View style={{ width: labelW, paddingRight: 4 }}>
      <Text className="text-meta font-bold" style={{ color, lineHeight: 17 }} numberOfLines={2}>
        {name}
      </Text>
      <Text className="text-label text-muted-foreground" numberOfLines={1} adjustsFontSizeToFit>
        {short(total)}
        {running ? "*" : ""}
      </Text>
    </View>
  );

  // The stacked layout's row name: "Dec W1 · ₹5.4K" on a line above the cells.
  const rowLine = (name: string, total: number, color: string, running: boolean) => (
    <Text className="text-meta mt-1.5 mb-0.5 px-0.5" numberOfLines={1}>
      <Text className="text-meta font-bold" style={{ color }}>
        {name}
      </Text>
      <Text className="text-meta text-muted-foreground">
        {"  "}
        {short(total)}
        {running ? "*" : ""}
      </Text>
    </Text>
  );

  const change = (k: number) => {
    const s = plan.slots[k];
    if (!s.cur || !s.prev) return { text: "", color: theme.mutedForeground, pct: null as number | null };
    const state = slotState(s.cur, today);
    if (state === "to_come") return { text: "", color: theme.mutedForeground, pct: null };
    if (state === "so_far") return { text: "so far", color: theme.warning, pct: null };
    const a = sums.prev[k].total;
    const b = sums.cur[k].total;
    if (a <= 0) return { text: b > 0 ? "new" : "", color: theme.mutedForeground, pct: null };
    const pct = Math.round(((b - a) / a) * 100);
    return { text: `${pct > 0 ? "+" : ""}${pct}%`, color: changePctColor(pct), pct };
  };

  // ── The picked column, side by side ──
  const panel = (() => {
    if (picked == null) return null;
    const s = plan.slots[picked];
    const prev = sums.prev[picked];
    const cur = sums.cur[picked];
    const curState = s.cur ? slotState(s.cur, today) : "to_come";
    // The same month in both rows ("Oct" and "Oct") says its year: "Oct 25 vs Oct 26".
    const twin = !!s.prev?.name && s.prev.name === s.cur?.name;
    const yearOf = (part: HeatPart) => `${part.name} ${part.start.slice(2, 4)}`;
    const nameOf = (side: "prev" | "cur") => {
      const part = side === "prev" ? s.prev : s.cur;
      const period = side === "prev" ? plan.prevName : plan.curName;
      if (part?.name && !s.header) return twin ? yearOf(part) : part.name;
      if (plan.grain === "day" && part) return `${period} · ${s.header} ${shortDate(part.start)}`;
      // Weeks of a custom range say their dates: "W2 · 22–28 Nov".
      if (plan.grain === "week" && s.header.startsWith("W") && part) return `${s.header} · ${shortDate(part.start)}–${shortDate(part.end)}`;
      return `${period} · ${s.header || part?.name || ""}`;
    };
    const title = s.prev?.name && s.cur?.name && !s.header ? (twin ? `${yearOf(s.prev)} vs ${yearOf(s.cur!)}` : `${s.prev.name} vs ${s.cur.name}`) : s.header;
    const diff = cur.total - prev.total;
    // The category behind most of the difference.
    const byCat = new Map<string, number>();
    for (const r of prev.rows) byCat.set(r.category_id ?? "", (byCat.get(r.category_id ?? "") ?? 0) - r.amount);
    for (const r of cur.rows) byCat.set(r.category_id ?? "", (byCat.get(r.category_id ?? "") ?? 0) + r.amount);
    const mover = [...byCat].filter(([id]) => names.has(id)).sort((x, y) => Math.abs(y[1]) - Math.abs(x[1]))[0];
    const c = change(picked);
    const open = (side: "prev" | "cur") => {
      const list = side === "prev" ? prev.rows : cur.rows;
      if (list.length === 0) return;
      router.push({ pathname: "/insights/filtered", params: { expenseIds: list.map((r) => r.id).join(","), title: nameOf(side) } });
    };
    const amountBlock = (side: "prev" | "cur") => {
      const it = side === "prev" ? prev : cur;
      const toCome = side === "cur" && curState === "to_come";
      return (
        <View style={{ flex: 1 }}>
          <Text className="text-label text-muted-foreground" numberOfLines={1}>
            {nameOf(side)}
          </Text>
          <Text className="text-body font-bold" style={{ color: side === "cur" ? theme.primary : theme.foreground }}>
            {toCome ? "To come" : formatAmount(it.total)}
          </Text>
          {!toCome && (
            <Text className="text-label text-muted-foreground">
              {it.rows.length} payment{it.rows.length === 1 ? "" : "s"}
              {side === "cur" && curState === "so_far" ? " so far" : ""}
            </Text>
          )}
        </View>
      );
    };
    return (
      <View className="mt-3 rounded-control px-3 py-3" style={{ backgroundColor: theme.alpha("foreground", 0.05) }}>
        <View className="flex-row items-baseline justify-between">
          <Text className="text-meta font-semibold text-foreground">{title}</Text>
          {c.text ? <Text className="text-label font-semibold" style={{ color: c.color }}>{c.text}</Text> : null}
        </View>
        <View className="flex-row mt-2" style={{ gap: 12 }}>
          {amountBlock("prev")}
          {amountBlock("cur")}
        </View>
        {curState !== "to_come" && Math.abs(diff) >= 1 && (
          <Text className="text-label text-muted-foreground mt-2 leading-5">
            {formatAmount(Math.abs(diff))} {diff < 0 ? "less" : "more"}
            {curState === "so_far" ? " so far" : ""}
            {mover && Math.abs(mover[1]) >= 1 ? `. Most of the change: ${names.get(mover[0])}, ${short(Math.abs(mover[1]))} ${mover[1] < 0 ? "less" : "more"}.` : "."}
          </Text>
        )}
        <View className="flex-row mt-3" style={{ gap: 8 }}>
          <View className="flex-1">
            <Button title={seeLabel(s.prev?.name && !s.header ? (twin ? yearOf(s.prev) : s.prev.name) : plan.prevName, "prev")} variant="outline" onPress={() => open("prev")} disabled={prev.rows.length === 0} />
          </View>
          <View className="flex-1">
            <Button title={seeLabel(s.cur?.name && !s.header ? (twin ? yearOf(s.cur) : s.cur.name) : plan.curName, "cur")} onPress={() => open("cur")} disabled={cur.rows.length === 0} />
          </View>
        </View>
      </View>
    );
  })();

  return (
    <Card className="mx-4 mt-3">
      <View className="flex-row items-center justify-between">
        <Text className="text-label font-semibold uppercase tracking-wider text-muted-foreground">{plan.title}</Text>
        <View className="flex-row items-center" style={{ gap: 3 }}>
          <Text className="text-label text-muted-foreground mr-1">less</Text>
          {[1, 2, 4].map((sh) => (
            <View key={sh} style={{ width: 10, height: 10, borderRadius: 3, backgroundColor: fill(sh) }} />
          ))}
          <Text className="text-label text-muted-foreground ml-1">more</Text>
        </View>
      </View>

      <View className="mt-3">
        {showHeader && (
          <View className="flex-row mb-1">
            <View style={{ width: gridW }} />
            {plan.slots.map((s, k) => (
              <Text key={k} className="text-label text-muted-foreground text-center" style={{ flex: 1, fontWeight: "600" }} numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={GRID_SCALE}>
                {s.header}
              </Text>
            ))}
          </View>
        )}
        {stacked && rowLine(plan.prevName, prevTotal, theme.mutedForeground, false)}
        <View className="flex-row items-center">
          {!stacked && label(plan.prevName, prevTotal, theme.mutedForeground, false)}
          {plan.slots.map((s, k) => cell(s.prev, sums.prev[k].total, k, "prev"))}
        </View>
        {stacked && rowLine(plan.curName, curTotal, theme.primary, curRunning)}
        <View className="flex-row items-center">
          {!stacked && label(plan.curName, curTotal, theme.primary, curRunning)}
          {plan.slots.map((s, k) => cell(s.cur, sums.cur[k].total, k, "cur"))}
        </View>
        <View className="flex-row mt-1">
          <View style={{ width: gridW }} />
          {plan.slots.map((_, k) => {
            const c = change(k);
            return (
              <Text key={k} className="text-label text-center" style={{ flex: 1, color: c.color, fontWeight: "600", fontSize: cellFont, letterSpacing: -0.2 }} numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={GRID_SCALE}>
                {c.text}
              </Text>
            );
          })}
        </View>
      </View>

      {panel ?? <Text className="text-label text-muted-foreground mt-2">Tap a column to compare it side by side.</Text>}
      {curRunning && <Text className="text-label text-faint-foreground mt-2">* so far. A dashed cell is still to come.</Text>}
    </Card>
  );
}
