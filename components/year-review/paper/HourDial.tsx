import { useEffect, useMemo } from "react";
import { View } from "react-native";
import Svg, { Circle, Path, Text as SvgText } from "react-native-svg";
import Animated, { Easing, useAnimatedProps, useReducedMotion, useSharedValue, withDelay, withTiming } from "react-native-reanimated";
import type { Ink } from "./Paper";

const AnimatedPath = Animated.createAnimatedComponent(Path);

/**
 * A day as a clock face: 24 strokes, one per hour, each as long as the money that moved in it.
 * The owner's hour is drawn in the chapter's colour with an arc round it; the rest stay quiet.
 * Strokes draw in round the dial, midnight first.
 */
export function HourDial({ hours, top, ink, size = 300, centre }: { hours: number[]; top: number; ink: Ink; size?: number; centre: string }) {
  const c = size / 2;
  const inner = size * 0.16;
  const reach = size * 0.21;
  const ticks = useMemo(() => {
    const max = Math.max(1, ...hours);
    return hours.map((v, h) => {
      const a = -Math.PI / 2 + ((h + 0.5) / 24) * Math.PI * 2;
      const len = 6 + (v / max) * reach;
      return {
        d: `M${(c + Math.cos(a) * inner).toFixed(1)} ${(c + Math.sin(a) * inner).toFixed(1)}L${(c + Math.cos(a) * (inner + len)).toFixed(1)} ${(c + Math.sin(a) * (inner + len)).toFixed(1)}`,
        len,
      };
    });
  }, [hours, c, inner, reach]);

  // The arc round the owner's hour, just outside the longest stroke.
  const arcR = inner + reach + 10;
  const a0 = -Math.PI / 2 + (top / 24) * Math.PI * 2;
  const a1 = a0 + (Math.PI * 2) / 24;
  const arc = `M${c + Math.cos(a0) * arcR} ${c + Math.sin(a0) * arcR}A${arcR} ${arcR} 0 0 1 ${c + Math.cos(a1) * arcR} ${c + Math.sin(a1) * arcR}`;
  const labelR = Math.min(arcR + 16, c - 6);
  const labels: [string, number][] = [["12 am", 0], ["6 am", 6], ["12 pm", 12], ["6 pm", 18]];

  return (
    <View style={{ width: size, height: size, alignSelf: "center" }}>
      <Svg width={size} height={size}>
        <Circle cx={c} cy={c} r={inner - 8} stroke={ink.line} strokeWidth={1} strokeDasharray="1 5" strokeLinecap="round" fill="none" />
        <Circle cx={c} cy={c} r={arcR} stroke={ink.line} strokeOpacity={0.5} strokeWidth={0.8} fill="none" />
        {ticks.map((t, h) => (
          <Tick key={h} d={t.d} len={t.len} color={h === top ? ink.accent : ink.line} width={h === top ? 9 : 7} delay={h * 45} />
        ))}
        <ArcIn d={arc} color={ink.accent} delay={24 * 45 + 300} />
        {labels.map(([l, h]) => {
          const a = -Math.PI / 2 + (h / 24) * Math.PI * 2;
          // Left and right labels sit beside the ring, top and bottom above and below it.
          const side = h === 6 ? "start" : h === 18 ? "end" : "middle";
          const r = side === "middle" ? labelR : arcR + 6;
          return (
            <SvgText key={l} x={c + Math.cos(a) * r} y={c + Math.sin(a) * r + 4} fill={ink.soft} fontSize={10} fontWeight="600" textAnchor={side}>
              {l}
            </SvgText>
          );
        })}
        <SvgText x={c} y={c + 4} fill={ink.soft} fontSize={10} fontWeight="600" textAnchor="middle">
          {centre}
        </SvgText>
      </Svg>
    </View>
  );
}

function Tick({ d, len, color, width, delay }: { d: string; len: number; color: string; width: number; delay: number }) {
  const reduce = useReducedMotion();
  const p = useSharedValue(reduce ? 1 : 0);
  useEffect(() => {
    if (!reduce) p.value = withDelay(500 + delay, withTiming(1, { duration: 600, easing: Easing.out(Easing.cubic) }));
  }, [reduce, delay, p]);
  const props = useAnimatedProps(() => ({ strokeDashoffset: len * (1 - p.value), opacity: p.value > 0.02 ? 1 : 0 }));
  return <AnimatedPath d={d} stroke={color} strokeWidth={width} strokeLinecap="round" strokeDasharray={`${len} ${len}`} animatedProps={props} />;
}

function ArcIn({ d, color, delay }: { d: string; color: string; delay: number }) {
  const reduce = useReducedMotion();
  const p = useSharedValue(reduce ? 1 : 0);
  const len = 60;
  useEffect(() => {
    if (!reduce) p.value = withDelay(delay, withTiming(1, { duration: 500, easing: Easing.out(Easing.cubic) }));
  }, [reduce, delay, p]);
  const props = useAnimatedProps(() => ({ strokeDashoffset: len * (1 - p.value), opacity: p.value > 0.02 ? 1 : 0 }));
  return <AnimatedPath d={d} stroke={color} strokeWidth={2} strokeLinecap="round" fill="none" strokeDasharray={`${len} ${len}`} animatedProps={props} />;
}
