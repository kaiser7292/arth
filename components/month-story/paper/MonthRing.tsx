import { useMemo } from "react";
import { View } from "react-native";
import Svg, { Circle, Text as SvgText } from "react-native-svg";
import { DrawPath, Drift } from "@/components/year-review/paper/Paper";

/** Gold to terracotta across the month: the colour each day's line is drawn in (as the year's mandala). */
const DAY_INKS = ["#E9C98A", "#EDB26E", "#EC975C", "#E27E57", "#E07A5F", "#E69777", "#E9BC86"];

/**
 * A month as one picture, the month story's cover and poster: a line for every day round a circle,
 * like a clock face, each as long as what was spent that day. The days grow out one after another,
 * then the whole turns slowly. Days still to come are dots. The biggest day ends in a small ring.
 * No amounts are printed on it, so it can be shared as it is.
 */
export function MonthRing({ perDay, daysInMonth, label, size = 300 }: { perDay: (number | null)[]; daysInMonth: number; label: string; size?: number }) {
  const c = size / 2;
  const inner = size * 0.2;
  const reach = size * 0.27;
  const lines = useMemo(() => {
    const max = Math.max(1, ...perDay.map((v) => v ?? 0));
    let top = -1;
    perDay.forEach((v, i) => {
      if (v != null && v > 0 && (top < 0 || v > (perDay[top] ?? 0))) top = i;
    });
    return Array.from({ length: daysInMonth }, (_, i) => {
      const a = -Math.PI / 2 + ((i + 0.5) / daysInMonth) * Math.PI * 2;
      const v = perDay[i];
      const x1 = c + Math.cos(a) * inner;
      const y1 = c + Math.sin(a) * inner;
      if (v == null) return { i, future: true, x1, y1, d: "", len: 0, end: null, top: false };
      // A gentle curve so one huge day doesn't flatten the rest; a quiet day is a short stub.
      const len = v > 0 ? 6 + Math.pow(v / max, 0.55) * reach : 3;
      const x2 = c + Math.cos(a) * (inner + len);
      const y2 = c + Math.sin(a) * (inner + len);
      return { i, future: false, x1, y1, d: `M${x1.toFixed(1)} ${y1.toFixed(1)}L${x2.toFixed(1)} ${y2.toFixed(1)}`, len, end: { x: x2, y: y2 }, top: i === top };
    });
  }, [perDay, daysInMonth, c, inner, reach]);
  const marks = [1, 8, 15, 22, 29].filter((d) => d <= daysInMonth);
  const labelR = Math.min(inner + reach + 16, c - 8);
  const topLine = lines.find((l) => l.top);
  return (
    <View style={{ width: size, height: size }}>
      <Drift seconds={160}>
        <Svg width={size} height={size}>
          <Circle cx={c} cy={c} r={inner - 8} stroke="#E9B872" strokeOpacity={0.35} strokeWidth={1} strokeDasharray="2 5" fill="none" />
          {lines.map((l) =>
            l.future ? (
              <Circle key={l.i} cx={l.x1} cy={l.y1} r={1.6} fill="#F4EDE1" fillOpacity={0.3} />
            ) : (
              <DrawPath
                key={l.i}
                d={l.d}
                len={l.len + 2}
                color={DAY_INKS[Math.floor((l.i / daysInMonth) * DAY_INKS.length)]}
                width={l.len > 3 ? 4 : 3}
                opacity={l.len > 3 ? 1 : 0.45}
                delay={300 + l.i * 45}
                duration={700}
              />
            ),
          )}
          {topLine?.end && <Circle cx={topLine.end.x} cy={topLine.end.y} r={5} stroke="#F4EDE1" strokeWidth={1.4} fill="none" />}
          {marks.map((d) => {
            const a = -Math.PI / 2 + ((d - 0.5) / daysInMonth) * Math.PI * 2;
            return (
              <SvgText key={d} x={c + Math.cos(a) * labelR} y={c + Math.sin(a) * labelR + 3} fill="#F4EDE1" fillOpacity={0.45} fontSize={9} fontWeight="600" textAnchor="middle">
                {d}
              </SvgText>
            );
          })}
        </Svg>
      </Drift>
      <View style={{ position: "absolute", left: 0, right: 0, top: c - 14, alignItems: "center" }} pointerEvents="none">
        <Svg width={120} height={28}>
          <SvgText x={60} y={21} fill="#E9B872" fontSize={label.length > 5 ? 15 : 19} fontWeight="700" textAnchor="middle" letterSpacing={1}>
            {label}
          </SvgText>
        </Svg>
      </View>
    </View>
  );
}
