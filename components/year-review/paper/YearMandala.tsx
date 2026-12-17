import { useEffect, useMemo } from "react";
import { View } from "react-native";
import Svg, { Circle, G, Path, Text as SvgText } from "react-native-svg";
import Animated, { Easing, useAnimatedProps, useReducedMotion, useSharedValue, withDelay, withTiming } from "react-native-reanimated";
import { Drift } from "./Paper";

const AnimatedPath = Animated.createAnimatedComponent(Path);

const MONTH_LETTERS = ["J", "F", "M", "A", "M", "J", "J", "A", "S", "O", "N", "D"];

/** Gold to terracotta and back round the year: the colour each month's lines are drawn in. */
const MONTH_INKS = ["#E9C98A", "#EBBE7C", "#EDB26E", "#EEA563", "#EC975C", "#E88A58", "#E27E57", "#E07A5F", "#E3866A", "#E69777", "#E8AA82", "#E9BC86"];

export interface MandalaDay {
  /** ISO date. */
  date: string;
  /** Spent that day. */
  amount: number;
}

/**
 * The year as one picture: a line for every day, round a circle like a clock, each as long as
 * what was spent that day. Months bloom out one after another, then the whole turns slowly. No
 * two years look alike, so it is the cover and the poster to share.
 */
export function YearMandala({ days, start, size = 320, year }: { days: MandalaDay[]; start: string; size?: number; year: string }) {
  const c = size / 2;
  const inner = size * 0.15;
  const reach = size * 0.29;
  // The year starts at the top (January, or April for a financial year) and runs clockwise.
  const firstMonth = Number(start.slice(5, 7)) - 1;

  const { months, longest } = useMemo(() => {
    const max = Math.max(1, ...days.map((d) => d.amount));
    const t0 = Date.UTC(Number(start.slice(0, 4)), firstMonth, 1);
    const span = (Date.UTC(Number(start.slice(0, 4)) + 1, firstMonth, 1) - t0) / 86_400_000;
    const paths: string[] = Array.from({ length: 12 }, () => "");
    let longest = 0;
    days.forEach((d) => {
      if (!(d.amount > 0)) return;
      const i = (Date.UTC(Number(d.date.slice(0, 4)), Number(d.date.slice(5, 7)) - 1, Number(d.date.slice(8, 10))) - t0) / 86_400_000;
      if (i < 0 || i >= span) return;
      const a = -Math.PI / 2 + ((i + 0.5) / span) * Math.PI * 2;
      // A gentle curve so a few huge days don't flatten the rest.
      const len = 4 + Math.pow(d.amount / max, 0.5) * reach;
      longest = Math.max(longest, len);
      const x1 = c + Math.cos(a) * inner;
      const y1 = c + Math.sin(a) * inner;
      const x2 = c + Math.cos(a) * (inner + len);
      const y2 = c + Math.sin(a) * (inner + len);
      const m = (Number(d.date.slice(5, 7)) - 1 - firstMonth + 12) % 12;
      paths[m] += `M${x1.toFixed(1)} ${y1.toFixed(1)}L${x2.toFixed(1)} ${y2.toFixed(1)}`;
    });
    return { months: paths, longest };
  }, [days, start, firstMonth, c, inner, reach]);

  const labelR = Math.min(inner + reach + 14, c - 8);

  return (
    <View style={{ width: size, height: size }}>
      <Drift>
        <Svg width={size} height={size}>
          <Circle cx={c} cy={c} r={inner - 8} stroke="#E9B872" strokeOpacity={0.35} strokeWidth={1} strokeDasharray="2 5" fill="none" />
          {months.map((d, m) => (d ? <MonthLines key={m} d={d} color={MONTH_INKS[m]} len={longest} delay={m * 110} /> : null))}
          <G>
            {MONTH_LETTERS.map((_, m) => {
              const l = MONTH_LETTERS[(m + firstMonth) % 12];
              const a = -Math.PI / 2 + ((m + 0.5) / 12) * Math.PI * 2;
              return (
                <SvgText key={m} x={c + Math.cos(a) * labelR} y={c + Math.sin(a) * labelR + 3} fill="#F4EDE1" fillOpacity={0.4} fontSize={9} fontWeight="600" textAnchor="middle">
                  {l}
                </SvgText>
              );
            })}
          </G>
        </Svg>
      </Drift>
      <View style={{ position: "absolute", left: 0, right: 0, top: c - 14, alignItems: "center" }} pointerEvents="none">
        <Svg width={120} height={28}>
          <SvgText x={60} y={21} fill="#E9B872" fontSize={year.length > 5 ? 15 : 20} fontWeight="700" textAnchor="middle" letterSpacing={1}>
            {year}
          </SvgText>
        </Svg>
      </View>
    </View>
  );
}

/** One month's lines, growing outward together. The dash restarts on every line, so one offset grows them all. */
function MonthLines({ d, color, len, delay }: { d: string; color: string; len: number; delay: number }) {
  const reduce = useReducedMotion();
  const p = useSharedValue(reduce ? 1 : 0);
  useEffect(() => {
    if (!reduce) p.value = withDelay(300 + delay, withTiming(1, { duration: 900, easing: Easing.out(Easing.cubic) }));
  }, [reduce, delay, p]);
  const props = useAnimatedProps(() => ({ strokeDashoffset: len * (1 - p.value), opacity: p.value > 0.02 ? 1 : 0 }));
  return <AnimatedPath d={d} stroke={color} strokeWidth={1.3} strokeLinecap="round" strokeDasharray={`${len} ${len}`} animatedProps={props} />;
}
