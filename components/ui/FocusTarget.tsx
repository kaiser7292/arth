import { createContext, useCallback, useContext, useEffect, useMemo, useRef, type ReactNode, type RefObject } from "react";
import { Animated, View, type ScrollView, type StyleProp, type ViewStyle } from "react-native";
import { useLocalSearchParams } from "expo-router";
import { useTheme } from "@/hooks/use-theme";

/**
 * Search lands on the setting, not the top of its screen. A screen wraps its ScrollView in
 * <FocusScope>, and each setting search can name in <FocusTarget id>. Opened with `focus=<id>`, the
 * screen scrolls that setting into view and lights it up for a moment. Without the parameter both
 * are plain views.
 */
interface FocusScopeValue {
  focus?: string;
  /** Changes each time search opens the screen, so a tab that stays open lands again. */
  request?: string;
  land: (target: View) => void;
}

const FocusContext = createContext<FocusScopeValue | null>(null);

/** How far below the top of the screen the setting ends up, so its group label still shows. */
const MARGIN = 48;
/** Long enough for a screen's first load to lay out the rows above the setting. */
const SETTLE_MS = 450;
const GLOW_MS = 1800;

export function FocusScope({
  scrollRef,
  children,
  style,
}: {
  scrollRef: RefObject<ScrollView | null>;
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  const { focus, request } = useLocalSearchParams<{ focus?: string; request?: string }>();
  const frame = useRef<View>(null);

  const land = useCallback(
    (target: View) => {
      const scroll = scrollRef.current;
      if (!scroll) return;
      const go = (y: number) => scroll.scrollTo({ y: Math.max(0, y - MARGIN), animated: true });
      // From the ScrollView's own content, so it lands right however far the screen was scrolled.
      const inner = (scroll as unknown as { getInnerViewRef?: () => View | null }).getInnerViewRef?.();
      const fromWindow = () => {
        const box = frame.current;
        if (!box) return;
        box.measureInWindow((_x, top) => target.measureInWindow((_tx, y) => go(y - top)));
      };
      if (inner) target.measureLayout(inner, (_x, y) => go(y), fromWindow);
      else fromWindow();
    },
    [scrollRef],
  );

  const value = useMemo(() => ({ focus, request, land }), [focus, request, land]);
  return (
    <View ref={frame} collapsable={false} style={[{ flex: 1 }, style]}>
      <FocusContext.Provider value={value}>{children}</FocusContext.Provider>
    </View>
  );
}

/** One setting search can land on. `also` lists other names that land here (a hidden row's switch). */
export function FocusTarget({ id, also, children, style }: { id: string; also?: string[]; children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const scope = useContext(FocusContext);
  const theme = useTheme();
  const ref = useRef<View>(null);
  const glow = useRef(new Animated.Value(0)).current;
  const hit = !!scope?.focus && (scope.focus === id || (also ?? []).includes(scope.focus));

  useEffect(() => {
    if (!hit || !scope) return;
    let live = true;
    const timer = setTimeout(() => {
      if (!live || !ref.current) return;
      scope.land(ref.current);
      glow.setValue(1);
      Animated.timing(glow, { toValue: 0, duration: GLOW_MS, delay: 500, useNativeDriver: false }).start();
    }, SETTLE_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
    // Lands once per opening: a new request is a new opening.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hit, scope?.request]);

  if (!hit) {
    return (
      <View ref={ref} collapsable={false} style={style}>
        {children}
      </View>
    );
  }
  const backgroundColor = glow.interpolate({ inputRange: [0, 1], outputRange: [theme.alpha("primary", 0), theme.alpha("primary", 0.14)] });
  return (
    <Animated.View ref={ref} collapsable={false} style={[{ backgroundColor, borderRadius: 12 }, style]}>
      {children}
    </Animated.View>
  );
}
