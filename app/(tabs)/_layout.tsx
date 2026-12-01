import { isPartOn } from "@/services/customise";
import { useCustomisation } from "@/hooks/use-customisation";
import { DEFAULT_USER_ID } from "@/constants/app";
import { Shadows } from "@/constants/theme";
import { useColorScheme } from "@/hooks/use-color-scheme";
import { useReduceMotion } from "@/hooks/use-reduce-motion";
import { useTheme } from "@/hooks/use-theme";
import { forTabSwitch, TAB_SWITCH_SPEC } from "@/constants/tab-transition";
import { isAwaitingUnlock, setHasLandedOnHome, subscribeAwaitingUnlock } from "@/services/biometric-lock";
import { ArthLoader } from "@/components/ArthLoader";
import { getPendingExpenseCount } from "@/services/expense";
import { subscribeDataVersion } from "@/services/settings";
import Ionicons from "@expo/vector-icons/Ionicons";
import * as Haptics from "expo-haptics";
import { Tabs } from "expo-router";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { Platform, View } from "react-native";
import { Text } from "@/components/ui";
import { useSafeAreaInsets } from "react-native-safe-area-context";

export default function TabLayout() {
  const { colors } = useColorScheme();
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const reduceMotion = useReduceMotion();
  useCustomisation();
  const awaitingUnlock = useSyncExternalStore(subscribeAwaitingUnlock, isAwaitingUnlock);
  const [pendingCount, setPendingCount] = useState(0);

  const refreshPending = useCallback(async () => {
    const count = await getPendingExpenseCount(DEFAULT_USER_ID);
    setPendingCount(count);
  }, []);

  useEffect(() => {
    refreshPending();
    setHasLandedOnHome(true);
    const interval = setInterval(refreshPending, 30_000);
    const sub = subscribeDataVersion(refreshPending);
    return () => {
      clearInterval(interval);
      sub.remove();
    };
  }, [refreshPending]);

  // Cold start with the lock on: Home must not draw before the fingerprint or face check.
  if (awaitingUnlock) return <ArthLoader />;

  return (
    <View style={{ flex: 1 }}>
    <Tabs
      screenListeners={{
        tabPress: () => {
          Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
        },
      }}
      screenOptions={{
        tabBarActiveTintColor: colors.tint,
        tabBarInactiveTintColor: colors.tabIconDefault,
        tabBarStyle: {
          backgroundColor: colors.background,
          borderTopWidth: 0,
          height: 60 + insets.bottom,
          paddingBottom: 8 + insets.bottom,
          paddingTop: 8,
          ...Shadows.tabBar,
        },
        // A label that doesn't fit shrinks a little instead of being cut off: five tabs on an iPhone
        // left "Transactions" as "Transactio...". The phone's text size still applies, capped so the
        // labels keep fitting.
        tabBarLabel: ({ color, children }) => (
          <Text
            numberOfLines={1}
            adjustsFontSizeToFit
            minimumFontScale={0.75}
            maxFontSizeMultiplier={1.2}
            style={{ color, fontSize: 11, fontWeight: "600" }}
          >
            {children}
          </Text>
        ),
        headerShown: false,
        // Switching tabs: a short cross-fade with a slight sideways shift instead of a hard cut.
        // Off for "Remove animations", and on iPhone, where a tab could stay invisible after the fade
        // and leave a blank screen above the tab bar until you switched away and back.
        animation: reduceMotion || Platform.OS === "ios" ? "none" : "shift",
        // The new tab fades in quickly over the old one, which stays solid: the two never show as
        // half see-through ghosts of each other (constants/tab-transition.ts).
        ...(reduceMotion || Platform.OS === "ios" ? {} : { sceneStyleInterpolator: forTabSwitch, transitionSpec: TAB_SWITCH_SPEC }),
        // Each tab paints Arth's background itself, so nothing behind it shows through mid-fade.
        sceneStyle: { backgroundColor: theme.background },
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: "Arth",
          tabBarIcon: ({ color, size }) => (
            <Ionicons name="home-outline" size={size} color={color} />
          ),
        }}
      />
      <Tabs.Screen
        name="expenses"
        options={{
          // v15.13.1: renamed tab to "Transactions" — reflects that the list
          // shows expenses, credits, and (via filter) refunds/forecasts. Route
          // name stays "expenses" to avoid breaking deep-links that went
          // through `constants/routes.ts` or any saved navigation state.
          title: "Transactions",
          tabBarIcon: ({ color, size }) => (
            <Ionicons name="receipt-outline" size={size} color={color} />
          ),
          tabBarBadge: pendingCount > 0 ? pendingCount : undefined,
          tabBarBadgeStyle: { backgroundColor: theme.danger, fontSize: 10 },
        }}
      />
      <Tabs.Screen
        name="budget"
        options={{
          href: isPartOn("budget") ? undefined : null,
          title: "Budget",
          tabBarIcon: ({ color, size }) => (
            <Ionicons name="wallet-outline" size={size} color={color} />
          ),
        }}
      />
      <Tabs.Screen
        name="goals"
        options={{
          href: isPartOn("goals") ? undefined : null,
          title: "Goals",
          tabBarIcon: ({ color, size }) => (
            <Ionicons name="trophy-outline" size={size} color={color} />
          ),
        }}
      />
      <Tabs.Screen
        name="settings"
        options={{
          title: "Settings",
          tabBarIcon: ({ color, size }) => (
            <Ionicons name="settings-outline" size={size} color={color} />
          ),
        }}
      />
    </Tabs>
    </View>
  );
}
