import { useCallback, useEffect, useRef, useState } from "react";
import { Animated, View, type LayoutChangeEvent } from "react-native";
import { useFocusEffect } from "expo-router";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Text } from "@/components/ui";
import { useReduceMotion } from "@/hooks/use-reduce-motion";
import { useTheme } from "@/hooks/use-theme";

const SHOW_MS = 4500;
const FADE_MS = 220;
const STYLE = { fontSize: 20, lineHeight: 27, fontWeight: "700" as const, letterSpacing: -0.3 };

/**
 * Headlines that take turns in one place, in a loop: each shows for a few seconds, then fades into
 * the next (owner, Dec 2026). The box keeps the height of the longest one, so the chart and tiles
 * below never move. It turns only while the screen is in view, and stays on the first one when the
 * phone asks for reduced motion. `aiFirst` marks items[0] as the phone's own wording.
 */
export function RotatingHeadline({ items, aiFirst }: { items: string[]; aiFirst: boolean }) {
  const theme = useTheme();
  const reduceMotion = useReduceMotion();
  const [index, setIndex] = useState(0);
  // Measured heights by headline text: a headline that stays across a refresh keeps its height,
  // and a new one is measured when its own view mounts (keys are the texts, not positions).
  const [heights, setHeights] = useState<Record<string, number>>({});
  const opacity = useRef(new Animated.Value(1)).current;
  const key = items.join("\n");

  // New facts: start again from the first headline.
  useEffect(() => {
    setIndex(0);
    opacity.setValue(1);
  }, [key, opacity]);

  const canTurn = items.length > 1 && !reduceMotion;
  // Turning stopped (reduce motion switched on): back to the first headline, as promised.
  useEffect(() => {
    if (!canTurn) {
      setIndex(0);
      opacity.setValue(1);
    }
  }, [canTurn, opacity]);
  useFocusEffect(
    useCallback(() => {
      if (!canTurn) return;
      const timer = setInterval(() => {
        Animated.timing(opacity, { toValue: 0, duration: FADE_MS, useNativeDriver: true }).start(({ finished }) => {
          if (!finished) return;
          setIndex((i) => (i + 1) % items.length);
          Animated.timing(opacity, { toValue: 1, duration: FADE_MS, useNativeDriver: true }).start();
        });
      }, SHOW_MS);
      return () => {
        clearInterval(timer);
        opacity.stopAnimation();
        opacity.setValue(1);
      };
    }, [canTurn, items.length, opacity]),
  );

  const current = items[Math.min(index, items.length - 1)] ?? "";
  const measured = items.length <= 1 || items.every((h) => heights[h] != null);
  const tallest = items.length > 1 ? Math.max(0, ...items.map((h) => heights[h] ?? 0)) : 0;
  const showAiNote = aiFirst && index === 0;

  return (
    <View>
      {/* Every headline laid out unseen, to find the tallest. */}
      {items.length > 1 && (
        <View style={{ position: "absolute", left: 0, right: 0, opacity: 0 }} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          {items.map((h) => (
            <View
              key={h}
              style={{ position: "absolute", left: 0, right: 0 }}
              onLayout={(e: LayoutChangeEvent) => {
                const hgt = e.nativeEvent.layout.height;
                setHeights((prev) => (prev[h] === hgt ? prev : { ...prev, [h]: hgt }));
              }}
            >
              <Text className="text-foreground" style={STYLE}>{h}</Text>
            </View>
          ))}
        </View>
      )}

      <Animated.View style={{ opacity, minHeight: tallest || undefined }} accessibilityLiveRegion="none">
        {/* Held back for the first frame until every headline is measured, so the card opens at its
            final height instead of growing a moment later. */}
        <Text className="text-foreground" style={[STYLE, measured ? null : { opacity: 0 }]}>{current}</Text>
      </Animated.View>

      {(items.length > 1 || showAiNote) && (
        <View className="flex-row items-center mt-1.5" style={{ minHeight: 14 }}>
          {items.length > 1 && (
            <View className="flex-row items-center" style={{ gap: 4 }}>
              {items.map((_, i) => (
                <View
                  key={i}
                  style={{
                    width: i === index ? 12 : 5,
                    height: 5,
                    borderRadius: 3,
                    backgroundColor: i === index ? theme.primary : theme.alpha("mutedForeground", 0.35),
                  }}
                />
              ))}
            </View>
          )}
          {aiFirst && (
            <View className="flex-row items-center ml-2" style={{ opacity: showAiNote ? 1 : 0 }}>
              <Ionicons name="sparkles-outline" size={11} color={theme.mutedForeground} />
              <Text className="text-label text-muted-foreground ml-1">Written on this phone</Text>
            </View>
          )}
        </View>
      )}
    </View>
  );
}
