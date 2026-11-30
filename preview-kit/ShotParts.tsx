import Ionicons from "@expo/vector-icons/Ionicons";
import { View } from "react-native";
import { Text } from "@/components/ui";
import { useTheme } from "@/hooks/use-theme";

/** Shared bits for the store/website screenshot pages (preview harness only). */
export function HomeTabs({ active }: { active: string }) {
  const theme = useTheme();
  return (
    <View className="flex-row border-b border-border px-2">
      {["Overview", "Insights", "Projections", "Vault"].map((t) => (
        <View key={t} className="px-3 py-2.5" style={{ borderBottomWidth: t === active ? 3 : 0, borderBottomColor: theme.primary }}>
          <Text className="text-body font-semibold" style={{ color: t === active ? theme.foreground : theme.mutedForeground }}>{t}</Text>
        </View>
      ))}
    </View>
  );
}

export function Bar({ parts, height = 8 }: { parts: { w: number; color: string }[]; height?: number }) {
  const theme = useTheme();
  return (
    <View className="flex-row rounded-pill overflow-hidden" style={{ height, backgroundColor: theme.alpha("foreground", 0.08), gap: 2 }}>
      {parts.map((p, i) => (
        <View key={i} style={{ width: `${p.w * 100}%`, backgroundColor: p.color }} />
      ))}
    </View>
  );
}

export function Chev() {
  const theme = useTheme();
  return <Ionicons name="chevron-forward" size={16} color={theme.mutedForeground} />;
}

export function Label({ children }: { children: string }) {
  return <Text className="text-label font-semibold uppercase tracking-wider text-muted-foreground">{children}</Text>;
}
