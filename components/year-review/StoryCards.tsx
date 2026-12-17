import { useEffect, useMemo, useState, type ReactNode } from "react";
import { View, type ViewStyle, type StyleProp } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Ionicons from "@expo/vector-icons/Ionicons";
import Animated, {
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { Text } from "@/components/ui";

/**
 * The story pieces the month story (components/month-story) is built from: full-screen slides,
 * each in its own colours, where everything moves in. (Year in Review moved to the paper look in
 * components/year-review/paper.) The player shows one slide at a time and remounts it on arrival,
 * so the motion replays every time a slide comes round. With "Remove animations" on, every slide shows
 * its final state at once.
 *
 * Slide colours are fixed (not the theme): they're the art of the piece and look the same in light
 * and dark mode, with white text on deep colour.
 */

export const SLIDE_COLORS = {
  intro: ["#6B5FD6", "#26215C"],
  savings: ["#14896B", "#04342C"],
  networth: ["#4C8A17", "#173404"],
  categories: ["#B8406B", "#4B1528"],
  merchants: ["#E36A3C", "#712B13"],
  months: ["#2373C4", "#042C53"],
  debt: ["#B06A10", "#412402"],
  invested: ["#1A8A80", "#0C447C"],
  hisaab: ["#C2532A", "#4B1528"],
  vs: ["#4F45B0", "#4B1528"],
  persona: ["#8A4FC4", "#26215C"],
  wrap: ["#2E2770", "#0B0B14"],
} as const satisfies Record<string, readonly [string, string]>;

export const WHITE = "#FFFFFF";
export const SOFT = "rgba(255,255,255,0.78)";

// ── Motion pieces ──

/** Springs in from below: fades up, grows from 85%. */
export function Pop({ delay = 0, children, style }: { delay?: number; children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const reduce = useReducedMotion();
  const p = useSharedValue(reduce ? 1 : 0);
  useEffect(() => {
    if (!reduce) p.value = withDelay(delay, withSpring(1, { damping: 13, stiffness: 150 }));
  }, [delay, reduce, p]);
  const a = useAnimatedStyle(() => ({
    opacity: Math.min(1, p.value),
    transform: [{ translateY: (1 - p.value) * 26 }, { scale: 0.85 + 0.15 * p.value }],
  }));
  return <Animated.View style={[style, a]}>{children}</Animated.View>;
}

/** Bobs gently up and down for as long as it's on screen. */
export function Float({ children, period = 3200, offset = 0, style }: { children: ReactNode; period?: number; offset?: number; style?: StyleProp<ViewStyle> }) {
  const reduce = useReducedMotion();
  const y = useSharedValue(0);
  useEffect(() => {
    if (reduce) return;
    y.value = withDelay(
      offset,
      withRepeat(withSequence(withTiming(-7, { duration: period / 2, easing: Easing.inOut(Easing.sin) }), withTiming(0, { duration: period / 2, easing: Easing.inOut(Easing.sin) })), -1),
    );
  }, [reduce, period, offset, y]);
  const a = useAnimatedStyle(() => ({ transform: [{ translateY: y.value }] }));
  return <Animated.View style={[style, a]}>{children}</Animated.View>;
}

/** A number that counts up from zero, formatted on every frame. */
export function Count({ value, format, delay = 0, style }: { value: number; format: (n: number) => string; delay?: number; style?: object }) {
  const reduce = useReducedMotion();
  const [shown, setShown] = useState(reduce ? value : 0);
  useEffect(() => {
    if (reduce) {
      setShown(value);
      return;
    }
    let frame = 0;
    const duration = 1400;
    const start = setTimeout(() => {
      const t0 = Date.now();
      const tick = () => {
        const t = Math.min(1, (Date.now() - t0) / duration);
        setShown(value * (1 - Math.pow(1 - t, 3)));
        if (t < 1) frame = requestAnimationFrame(tick);
      };
      frame = requestAnimationFrame(tick);
    }, delay);
    // Frames pause in the background; the real value always lands.
    const settle = setTimeout(() => setShown(value), delay + duration + 200);
    return () => {
      clearTimeout(start);
      clearTimeout(settle);
      cancelAnimationFrame(frame);
    };
  }, [value, delay, reduce]);
  return (
    <Text style={style} accessibilityLabel={format(value)}>
      {format(shown)}
    </Text>
  );
}

/** A bar that grows up from the baseline. */
const CONFETTI = ["#FAC775", "#9FE1CB", "#F4C0D1", "#B5D4F4", "#FFFFFF", "#F0997B"];

/** Bits of confetti drifting down behind the content. */
export function Confetti({ count = 22 }: { count?: number }) {
  const reduce = useReducedMotion();
  const pieces = useMemo(
    () =>
      Array.from({ length: count }, (_, i) => ({
        left: `${(i * 37) % 100}%` as const,
        color: CONFETTI[i % CONFETTI.length],
        delay: (i * 260) % 3000,
        duration: 4200 + ((i * 530) % 2600),
        size: 6 + (i % 3) * 3,
        round: i % 2 === 0,
      })),
    [count],
  );
  if (reduce) return null;
  return (
    <View pointerEvents="none" importantForAccessibility="no-hide-descendants" accessibilityElementsHidden style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, overflow: "hidden" }}>
      {pieces.map((p, i) => (
        <Piece key={i} {...p} />
      ))}
    </View>
  );
}

function Piece({ left, color, delay, duration, size, round }: { left: `${number}%`; color: string; delay: number; duration: number; size: number; round: boolean }) {
  const t = useSharedValue(0);
  useEffect(() => {
    t.value = withDelay(delay, withRepeat(withTiming(1, { duration, easing: Easing.linear }), -1));
  }, [delay, duration, t]);
  const a = useAnimatedStyle(() => ({
    opacity: t.value > 0 ? 0.85 : 0,
    transform: [{ translateY: -30 + t.value * 900 }, { translateX: Math.sin(t.value * 12) * 14 }, { rotate: `${t.value * 720}deg` }],
  }));
  return <Animated.View style={[{ position: "absolute", top: 0, left, width: size, height: round ? size : size * 1.8, borderRadius: round ? size : 2, backgroundColor: color }, a]} />;
}

// ── Slide frame ──

export function Slide({ colors, eyebrow, children, confetti }: { colors: readonly [string, string]; eyebrow: string; children: ReactNode; confetti?: boolean }) {
  // Room on top for the player's progress bars and buttons.
  const insets = useSafeAreaInsets();
  return (
    <LinearGradient colors={colors} start={{ x: 0, y: 0 }} end={{ x: 0.4, y: 1 }} style={{ flex: 1 }}>
      {confetti && <Confetti />}
      <View style={{ flex: 1, paddingHorizontal: 24, paddingTop: insets.top + 80, paddingBottom: insets.bottom + 28 }}>
        <Pop>
          <Text style={{ color: SOFT, fontSize: 12, fontWeight: "700", letterSpacing: 1.6, textTransform: "uppercase" }}>{eyebrow}</Text>
        </Pop>
        {children}
      </View>
    </LinearGradient>
  );
}

export const H1 = { color: WHITE, fontSize: 46, fontWeight: "800" as const, lineHeight: 52, letterSpacing: -1 };
export const H2 = { color: WHITE, fontSize: 28, fontWeight: "800" as const, lineHeight: 34, letterSpacing: -0.5 };
export const BODY = { color: SOFT, fontSize: 15, lineHeight: 22 };

export function Headline({ children, delay = 150 }: { children: ReactNode; delay?: number }) {
  return (
    <Pop delay={delay} style={{ marginTop: 10 }}>
      <Text style={H2}>{children}</Text>
    </Pop>
  );
}

export function Sub({ children, delay = 350 }: { children: ReactNode; delay?: number }) {
  return (
    <Pop delay={delay} style={{ marginTop: 8 }}>
      <Text style={BODY}>{children}</Text>
    </Pop>
  );
}

/** A frosted pill for a small fact. */
export function Chip({ icon, label, delay }: { icon: keyof typeof Ionicons.glyphMap; label: string; delay: number }) {
  return (
    <Pop delay={delay}>
      <View style={{ flexDirection: "row", alignItems: "center", backgroundColor: "rgba(255,255,255,0.14)", borderRadius: 999, paddingHorizontal: 14, paddingVertical: 9, marginTop: 10, alignSelf: "flex-start" }}>
        <Ionicons name={icon} size={16} color={WHITE} />
        <Text style={{ color: WHITE, fontSize: 14, fontWeight: "600", marginLeft: 8 }}>{label}</Text>
      </View>
    </Pop>
  );
}
