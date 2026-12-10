import { useCallback, useState } from "react";
import { ScrollView, View } from "react-native";
import { useFocusEffect, useRouter } from "expo-router";
import type Ionicons from "@expo/vector-icons/Ionicons";

import { Button, EmptyState, ScreenContainer, Text } from "@/components/ui";
import { GroupLabel, LinkRow } from "@/components/ui/LinkRow";
import { useTheme } from "@/hooks/use-theme";
import { getConnections, type Connection, type ConnectionList } from "@/services/connections";
import { logger } from "@/utils/logger";

/**
 * Settings → Connections: the brokers and the bank inbox Arth reads from, each with where it stands.
 * Each row opens that connection's own screen. Brokers set up come first; the rest are under
 * Add a broker. Brokers are left out while Investments is off; bank emails while email reading
 * isn't available on this phone.
 */
export default function ConnectionsScreen() {
  const router = useRouter();
  const theme = useTheme();
  const [list, setList] = useState<ConnectionList | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useFocusEffect(
    useCallback(() => {
      let live = true;
      setFailed(false);
      getConnections()
        .then((l) => {
          if (!live) return;
          setList(l);
          setFailed(false);
        })
        .catch((e) => {
          logger.warn("[connections] load failed", e);
          if (live) setFailed(true);
        });
      return () => {
        live = false;
      };
    }, [attempt]),
  );

  const badge = (c: Connection) => {
    const color = c.state === "connected" ? theme.success : c.state === "attention" ? theme.warning : theme.mutedForeground;
    return (
      <View className="rounded-full px-2 py-0.5" style={{ backgroundColor: theme.alpha(c.state === "connected" ? "success" : c.state === "attention" ? "warning" : "foreground", 0.1) }}>
        <Text className="text-label font-semibold" style={{ color }}>
          {c.badge}
        </Text>
      </View>
    );
  };

  const card = (items: Connection[]) => (
    <View className="rounded-card bg-card border border-border overflow-hidden">
      {items.map((c, i) => (
        <LinkRow
          key={c.id}
          divider={i > 0}
          icon={c.icon as keyof typeof Ionicons.glyphMap}
          color={c.state === "off" ? undefined : theme.primary}
          title={c.name}
          sub={c.detail}
          right={badge(c)}
          onPress={() => router.push(c.route as never)}
          accessibilityLabel={`${c.name}, ${c.badge}`}
        />
      ))}
    </View>
  );

  const set = list?.brokers.filter((c) => c.state !== "off") ?? [];
  const notSet = list?.brokers.filter((c) => c.state === "off") ?? [];

  return (
    <ScreenContainer padTop={false}>
      <ScrollView className="flex-1" showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: 40 }}>
        <View className="px-4 pt-3" style={{ gap: 16 }}>
          <Text className="text-meta text-muted-foreground">
            Accounts Arth reads from. Arth only reads: it can't place orders or move money. Your details stay on this phone.
          </Text>
          {failed && !list && (
            <EmptyState
              icon="alert-circle-outline"
              title="Couldn't load your connections"
              subtitle="Try again in a moment."
              action={<Button title="Try again" onPress={() => setAttempt((a) => a + 1)} />}
            />
          )}
          {set.length > 0 && (
            <View>
              <GroupLabel>Brokers</GroupLabel>
              {card(set)}
            </View>
          )}
          {notSet.length > 0 && (
            <View>
              <GroupLabel>{set.length > 0 ? "Add a broker" : "Brokers"}</GroupLabel>
              {card(notSet)}
            </View>
          )}
          {list?.email && (
            <View>
              <GroupLabel>Email</GroupLabel>
              {card([list.email])}
            </View>
          )}
          {list && list.brokers.length === 0 && !list.email && (
            <Text className="text-meta text-muted-foreground">
              Brokers show here when Investments is on in Customise Arth.
            </Text>
          )}
        </View>
      </ScrollView>
    </ScreenContainer>
  );
}
