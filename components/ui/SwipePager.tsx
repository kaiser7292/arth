import { Children, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Text } from "./Text";
import { Animated, Pressable, ScrollView, View } from "react-native";
import { useFocusEffect } from "expo-router";
import { useTheme } from "@/hooks/use-theme";

export interface SwipePagerPage {
  key: string;
  label: string;
}

interface SwipePagerProps {
  pages: SwipePagerPage[];
  activeIndex: number;
  onIndexChange: (index: number) => void;
  /** One per page. A page that's switched off passes null and is left out. */
  children: React.ReactNode;
  trailing?: React.ReactNode;
  /**
   * MINIMUM width of each tab cell. Defaults to 80. Tabs grow past it to fit their label, so a
   * long one is never truncated - this used to be a fixed width, which clipped "Monthly Summary"
   * to "Monthly Su...".
   */
  tabWidth?: number;
  /**
   * Tabs share the strip's width equally instead of sitting together in the middle. For a short
   * fixed set of tabs (a demat account's three pages); a strip that might overflow leaves it off.
   */
  fill?: boolean;
}

export function SwipePager({ pages, activeIndex, onIndexChange, children, trailing, tabWidth: tabWidthProp, fill = false }: SwipePagerProps) {
  const tw = tabWidthProp ?? 80;
  const theme = useTheme();
  const contentRef = useRef<ScrollView>(null);
  const tabStripRef = useRef<ScrollView>(null);
  // Dimensions of the content area (below tab strip)
  const [contentSize, setContentSize] = useState({ width: 0, height: 0 });
  // Measured tab geometry. Tabs are sized by their label, so the underline cannot be derived from
  // a constant - it has to follow what actually got laid out.
  const [tabs, setTabs] = useState<{ x: number; width: number }[]>([]);
  // Mirror of `tabs` for effects and callbacks to read WITHOUT depending on it. Every
  // onLayout makes a new array, so having the scroll effect depend on `tabs` meant each
  // measurement re-ran the effect and re-issued a programmatic scroll.
  const tabsRef = useRef<{ x: number; width: number }[]>([]);
  const [stripWidth, setStripWidth] = useState(0);
  const measured = tabs.length === pages.length && tabs.every((t) => t && t.width > 0);
  const totalTabsWidth = tabs.reduce((sum, t) => sum + (t ? t.width : 0), 0);
  /**
   * Whether the strip actually needs to scroll.
   *
   * This used to be `scrollEnabled={pages.length > 4}` and I changed it to always-on when
   * tabs became content-sized. That broke tapping: on Android a scrollable horizontal
   * ScrollView intercepts touches from its children, so on a 3-tab strip that never needed
   * to scroll, the strip swallowed the tap and only swiping the page still worked.
   * Measuring the overflow keeps long strips scrollable and short ones tappable.
   */
  const overflows = measured && stripWidth > 0 && totalTabsWidth > stripWidth + 1;
  const scrollX = useRef(new Animated.Value(0)).current;

  const activeIndexRef = useRef(activeIndex);
  activeIndexRef.current = activeIndex;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const startOffset = useMemo(() => ({ x: activeIndexRef.current * contentSize.width, y: 0 }), [contentSize.width]);

  // Coming back to the screen (another bottom tab, a screen on top): Android can detach the screen
  // while it's away and the page scroll comes back at the first page, so a later page (Home's
  // Insights) would flash the first one and jump. Put it back on the selected page at once.
  useFocusEffect(
    useCallback(() => {
      if (contentSize.width === 0) return;
      const id = requestAnimationFrame(() =>
        contentRef.current?.scrollTo({ x: activeIndexRef.current * contentSize.width, animated: false }),
      );
      return () => cancelAnimationFrame(id);
    }, [contentSize.width]),
  );

  // Scroll content to active page whenever activeIndex changes (from tab tap)
  useEffect(() => {
    if (contentSize.width === 0) return;
    contentRef.current?.scrollTo({ x: activeIndex * contentSize.width, animated: true });
    // Keep tab strip centred on active tab
    const prev = tabsRef.current[activeIndex - 1];
    tabStripRef.current?.scrollTo({ x: prev ? prev.x : 0, animated: true });
  }, [activeIndex, contentSize.width]);

  const handleTabPress = useCallback(
    (index: number) => {
      onIndexChange(index);
    },
    [onIndexChange],
  );

  const handleMomentumScrollEnd = useCallback(
    (e: { nativeEvent: { contentOffset: { x: number } } }) => {
      if (contentSize.width === 0) return;
      const newIndex = Math.round(e.nativeEvent.contentOffset.x / contentSize.width);
      if (newIndex !== activeIndex) {
        onIndexChange(newIndex);
        const prev = tabsRef.current[newIndex - 1];
        tabStripRef.current?.scrollTo({ x: prev ? prev.x : 0, animated: true });
      }
    },
    [activeIndex, contentSize.width, onIndexChange],
  );

  /**
   * Underline geometry, interpolated from measured tabs so it matches whatever width each label
   * needed.
   *
   * `width` cannot be animated with the native driver, which the page scroll uses, so the bar is
   * 1px wide and scaled. scaleX grows it about its own centre, hence positioning by tab centre.
   */
  const INSET = 14;
  const canAnimate = measured && contentSize.width > 0 && pages.length > 1;
  const inputRange = pages.map((_, i) => i * contentSize.width);

  const underlineX = canAnimate
    ? scrollX.interpolate({
        inputRange,
        outputRange: tabs.map((t) => t.x + t.width / 2 - 0.5),
        extrapolate: "clamp",
      })
    : new Animated.Value(measured ? tabs[activeIndex].x + tabs[activeIndex].width / 2 - 0.5 : 0);

  const underlineScale = canAnimate
    ? scrollX.interpolate({
        inputRange,
        outputRange: tabs.map((t) => Math.max(1, t.width - INSET * 2)),
        extrapolate: "clamp",
      })
    : new Animated.Value(measured ? Math.max(1, tabs[activeIndex].width - INSET * 2) : 1);

  return (
    <View style={{ flex: 1 }}>
      {/* Tab strip */}
      <View style={{ display: pages.length > 1 ? "flex" : "none", flexDirection: "row", alignItems: "center", borderBottomWidth: 1, borderBottomColor: theme.border, backgroundColor: theme.background }}>
        <ScrollView
          ref={tabStripRef}
          horizontal
          showsHorizontalScrollIndicator={false}
          scrollEnabled={overflows}
          style={{ flex: 1 }}
          onLayout={(e) => setStripWidth(e.nativeEvent.layout.width)}
          contentContainerStyle={{
            position: "relative",
            flexGrow: 1,
            justifyContent: overflows ? "flex-start" : "center",
          }}
        >
          {pages.map((page, index) => (
            <Pressable
              key={page.key}
              onPress={() => handleTabPress(index)}
              onLayout={(e) => {
                const { x, width } = e.nativeEvent.layout;
                tabsRef.current[index] = { x, width };
                setTabs((prev) => {
                  const next = [...prev];
                  next[index] = { x, width };
                  return next;
                });
              }}
              style={{ minWidth: tw, flex: fill ? 1 : undefined, height: 44, alignItems: "center", justifyContent: "center", paddingHorizontal: 14 }}
              hitSlop={8}
            >
              <Text
                numberOfLines={1}
                className={`text-body ${activeIndex === index ? "font-semibold" : "font-medium"}`}
                style={{ color: activeIndex === index ? theme.foreground : theme.mutedForeground }}
              >
                {page.label}
              </Text>
            </Pressable>
          ))}

          {/* Animated underline pill */}
          <Animated.View
            style={{
              position: "absolute",
              bottom: 0,
              left: 0,
              height: 3,
              width: 1,
              opacity: measured ? 1 : 0,
              backgroundColor: theme.primary,
              borderRadius: 2,
              transform: [{ translateX: underlineX }, { scaleX: underlineScale }],
            }}
          />
        </ScrollView>
        {trailing && (
          <View style={{ paddingHorizontal: 12, flexDirection: "row", alignItems: "center" }}>
            {trailing}
          </View>
        )}
      </View>

      {/* Content area — captures its own size so pages fill it exactly */}
      <View
        style={{ flex: 1 }}
        onLayout={(e) => {
          const { width, height } = e.nativeEvent.layout;
          // Same size again (a screen coming back lays out again): keep the state, so every page
          // isn't drawn again, and keep the selected page in place.
          setContentSize((prev) => (prev.width === width && prev.height === height ? prev : { width, height }));
        }}
      >
        {contentSize.width > 0 && (
          <Animated.ScrollView
            ref={contentRef}
            horizontal
            pagingEnabled
            // Each outer ScrollView needs it too, or a tap with the keyboard open (a page's search
            // box) only closes the keyboard.
            keyboardShouldPersistTaps="handled"
            showsHorizontalScrollIndicator={false}
            scrollEventThrottle={16}
            decelerationRate="fast"
            onScroll={Animated.event([{ nativeEvent: { contentOffset: { x: scrollX } } }], {
              useNativeDriver: true,
            })}
            onMomentumScrollEnd={handleMomentumScrollEnd}
            // Starts on the selected page, so a page after the first never shows the first one first.
            // Fixed per width: following every page change would jump instead of sliding.
            contentOffset={startOffset}
            style={{ flex: 1 }}
            contentContainerStyle={{
              flexDirection: "row",
              height: contentSize.height,
            }}
          >
            {Children.toArray(children).map((child, index) => (
              <View
                key={pages[index]?.key ?? index}
                style={{ width: contentSize.width, height: contentSize.height }}
              >
                {child}
              </View>
            ))}
          </Animated.ScrollView>
        )}
      </View>
    </View>
  );
}
