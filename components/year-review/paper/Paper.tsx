import { useEffect, type ReactNode } from "react";
import { View } from "react-native";
import Animated, {
  Easing,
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
