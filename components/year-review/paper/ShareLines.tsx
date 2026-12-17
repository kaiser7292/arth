import { useEffect, useMemo, useState } from "react";
import { View } from "react-native";
import Svg, { Path } from "react-native-svg";
import Animated, { Easing, useAnimatedProps, useReducedMotion, useSharedValue, withDelay, withTiming } from "react-native-reanimated";

const AnimatedPath = Animated.createAnimatedComponent(Path);

/**
 * A chapter cover's pattern for "Where it went": one flowing line per category, stacked like the
 * contours of a map. The bigger a category's share, the higher its line swells. Lines draw left to
 * right, the biggest first.
 */
export function ShareLines({ shares, color, height = 420 }: { shares: number[]; color: string; height?: number }) {
  const [w, setW] = useState(0);
  const lines = useMemo(() => {
    if (w === 0) return [];
    const max = Math.max(...shares, 1);
    const gap = height / (shares.length + 1.6);
    return shares.map((s, i) => {
      const base = gap * (i + 1.6);
      const amp = 6 + (s / max) * gap * 1.25;
      // Each line its own rhythm: a slow swell plus a smaller ripple, shifted per line.
      const pts: string[] = [];
      let len = 0;
      let px = 0;
      let py = 0;
      for (let x = 0; x <= w; x += 6) {
        const t = x / w;
        const y = base - amp * Math.sin(Math.PI * t) * (0.75 + 0.25 * Math.sin(t * Math.PI * (3 + i) + i));
        if (x > 0) len += Math.hypot(x - px, y - py);
        pts.push(`${x === 0 ? "M" : "L"}${x} ${y.toFixed(1)}`);
        px = x;
        py = y;
      }
      return { d: pts.join(""), len, opacity: 0.95 - i * (0.6 / shares.length) };
    });
  }, [shares, w, height]);

  return (
    <View style={{ height }} onLayout={(e) => setW(e.nativeEvent.layout.width)}>
      {w > 0 ? (
        <Svg width={w} height={height}>
          {lines.map((l, i) => (
            <Line key={i} d={l.d} len={l.len} color={color} opacity={l.opacity} delay={200 + i * 140} />
          ))}
        </Svg>
      ) : null}
    </View>
  );
}

function Line({ d, len, color, opacity, delay }: { d: string; len: number; color: string; opacity: number; delay: number }) {
  const reduce = useReducedMotion();
  const p = useSharedValue(reduce ? 1 : 0);
  useEffect(() => {
    if (!reduce) p.value = withDelay(delay, withTiming(1, { duration: 1600, easing: Easing.inOut(Easing.cubic) }));
  }, [reduce, delay, p]);
  const props = useAnimatedProps(() => ({ strokeDashoffset: len * (1 - p.value), opacity: p.value > 0.02 ? 1 : 0 }));
  return (
    <AnimatedPath d={d} stroke={color} strokeOpacity={opacity} strokeWidth={1.4} fill="none" strokeLinecap="round" strokeDasharray={`${len} ${len}`} animatedProps={props} />
  );
}
