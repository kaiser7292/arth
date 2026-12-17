import { useEffect, type ReactNode } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Path } from "react-native-svg";
import Animated, {
  Easing,
  useAnimatedProps,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withRepeat,
  withTiming,
} from "react-native-reanimated";
import { Text } from "@/components/ui";

/**
 * The year review's "paper" look: cards like the pages of a well-kept ledger, one ink colour per
 * chapter, thin line-art that draws itself in. Chapter covers are dark, with a pattern made from
 * the owner's own numbers. Colours are fixed art, the same in light and dark mode.
 */

export interface Ink {
  /** Page colour. */
  bg: string;
  /** Text. */
  ink: string;
  /** Secondary text. */
  soft: string;
  /** The chapter's colour: the big number, the highlighted line. */
  accent: string;
  /** Line-art that isn't the point. */
  line: string;
}

export const INKS = {
  cover: { bg: "#14110E", ink: "#F4EDE1", soft: "rgba(244,237,225,0.62)", accent: "#E9B872", line: "#E9B872" },
  money: { bg: "#F6F1E7", ink: "#1E2626", soft: "#5D6664", accent: "#0E7C74", line: "#9DBFB9" },
  spending: { bg: "#F8EEE6", ink: "#2A1D18", soft: "#6E5D55", accent: "#C4552F", line: "#E3B59F" },
  spendingCover: { bg: "#24130E", ink: "#F7E9E1", soft: "rgba(247,233,225,0.62)", accent: "#F09A74", line: "#E8875F" },
  habits: { bg: "#EEF0F6", ink: "#1D2233", soft: "#5C6275", accent: "#4B5BD7", line: "#B5BCE3" },
  growth: { bg: "#EEF3E8", ink: "#1B2A1C", soft: "#5B6A5C", accent: "#3C7A3B", line: "#A9C6A3" },
  growthCover: { bg: "#0F1A12", ink: "#E8F1E4", soft: "rgba(232,241,228,0.62)", accent: "#9CD48F", line: "#7FBF73" },
  people: { bg: "#F7EEF2", ink: "#2C1C24", soft: "#6F5A64", accent: "#A8436F", line: "#DDB0C3" },
  work: { bg: "#12141F", ink: "#ECEEF7", soft: "rgba(236,238,247,0.62)", accent: "#9FB2FF", line: "#9FB2FF" },
} as const satisfies Record<string, Ink>;

/** "ARTH · 2026" or "WHERE IT WENT · 2026": small, spaced capitals above the headline. */
export function Eyebrow({ children, color }: { children: string; color: string }) {
  return (
    <Text style={{ color, fontSize: 11, fontWeight: "700", letterSpacing: 2, textTransform: "uppercase" }}>{children}</Text>
  );
}

/** Fades and rises a few points into place. */
export function Rise({ delay = 0, children }: { delay?: number; children: ReactNode }) {
  const reduce = useReducedMotion();
  const p = useSharedValue(reduce ? 1 : 0);
  useEffect(() => {
    if (!reduce) p.value = withDelay(delay, withTiming(1, { duration: 700, easing: Easing.out(Easing.cubic) }));
  }, [delay, reduce, p]);
  const a = useAnimatedStyle(() => ({ opacity: p.value, transform: [{ translateY: (1 - p.value) * 14 }] }));
  return <Animated.View style={a}>{children}</Animated.View>;
}

/** Turns very slowly for as long as it's on screen: a cover's pattern, alive but calm. */
export function Drift({ children, seconds = 140 }: { children: ReactNode; seconds?: number }) {
  const reduce = useReducedMotion();
  const t = useSharedValue(0);
  useEffect(() => {
    if (!reduce) t.value = withRepeat(withTiming(1, { duration: seconds * 1000, easing: Easing.linear }), -1);
  }, [reduce, seconds, t]);
  const a = useAnimatedStyle(() => ({ transform: [{ rotate: `${t.value * 360}deg` }] }));
  return <Animated.View style={a}>{children}</Animated.View>;
}

/** A headline, then the one number in the chapter's colour, then a line of context. */
export function Statement({
  ink,
  headline,
  hero,
  body,
}: {
  ink: Ink;
  headline: string;
  hero: string;
  body: string;
}) {
  return (
    <View style={{ gap: 6 }}>
      <Rise delay={100}>
        <Text style={{ color: ink.ink, fontSize: 30, lineHeight: 36, fontWeight: "600", letterSpacing: -0.6 }}>{headline}</Text>
      </Rise>
      <Rise delay={300}>
        <Text style={{ color: ink.accent, fontSize: 58, lineHeight: 66, fontWeight: "700", letterSpacing: -2 }} adjustsFontSizeToFit numberOfLines={1}>
          {hero}
        </Text>
      </Rise>
      <Rise delay={500}>
        <Text style={{ color: ink.soft, fontSize: 15, lineHeight: 22 }}>{body}</Text>
      </Rise>
    </View>
  );
}

/** Is this ink dark? Chrome (progress, buttons) switches to light marks on it. */
export function isDark(ink: Ink): boolean {
  const n = parseInt(ink.bg.slice(1, 7), 16);
  const lum = 0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255);
  return lum < 128;
}

/**
 * One full-screen page of the story: the ink's paper, room for the top bar, an eyebrow, then the
 * content. `art` sits below and takes the rest of the height.
 */
export function Page({ ink, eyebrow, children, art }: { ink: Ink; eyebrow: string; children?: ReactNode; art?: ReactNode }) {
  const insets = useSafeAreaInsets();
  return (
    <View style={{ flex: 1, backgroundColor: ink.bg, paddingTop: insets.top + 92, paddingBottom: insets.bottom + 28, paddingHorizontal: 26 }}>
      <Rise>
        <Eyebrow color={ink.soft}>{eyebrow}</Eyebrow>
      </Rise>
      {/* With no drawing below, the words sit a little above the middle instead of leaving the lower half bare. */}
      <View style={art ? { marginTop: 18 } : { flex: 1, justifyContent: "center", paddingBottom: 90 }}>{children}</View>
      {art ? <View style={{ flex: 1, justifyContent: "center", marginTop: 18 }}>{art}</View> : null}
    </View>
  );
}

const AnimatedPath = Animated.createAnimatedComponent(Path);

/** An SVG path that draws itself in. `len` must be at least the path's length. */
export function DrawPath({
  d,
  len,
  color,
  width = 1.4,
  delay = 0,
  duration = 900,
  opacity = 1,
  cap = "round",
}: {
  d: string;
  len: number;
  color: string;
  width?: number;
  delay?: number;
  duration?: number;
  opacity?: number;
  cap?: "round" | "butt";
}) {
  const reduce = useReducedMotion();
  const p = useSharedValue(reduce ? 1 : 0);
  useEffect(() => {
    if (!reduce) p.value = withDelay(delay, withTiming(1, { duration, easing: Easing.out(Easing.cubic) }));
  }, [reduce, delay, duration, p]);
  // Hidden until it starts, so round caps don't show as dots before the line draws.
  const props = useAnimatedProps(() => ({ strokeDashoffset: len * (1 - p.value), opacity: p.value > 0.02 ? opacity : 0 }));
  return (
    <AnimatedPath d={d} stroke={color} strokeWidth={width} strokeLinecap={cap} fill="none" strokeDasharray={`${len} ${len}`} animatedProps={props} />
  );
}
