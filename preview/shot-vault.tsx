import Ionicons from "@expo/vector-icons/Ionicons";
import { ScrollView, View } from "react-native";
import { EntryRow, GroupHeading, Text } from "@/components/ui";
import { tint } from "@/constants/brand";
import { useTheme } from "@/hooks/use-theme";
import { Frame } from "../preview-kit/Frame";

/** Website screenshot: the Vault grouped by type. Invented data. */
export default function ShotVault() {
  const theme = useTheme();
  const groups: { label: string; icon: keyof typeof Ionicons.glyphMap; rows: { t: string; s?: string; link?: boolean }[] }[] = [
    { label: "Net banking", icon: "business-outline", rows: [{ t: "Savings bank login", s: "user4821" }, { t: "Salary bank app", s: "+91 98•••• 4410" }] },
    { label: "Credit / debit card", icon: "card-outline", rows: [{ t: "Rewards credit card", link: true }, { t: "Shopping credit card" }] },
    { label: "Demat / trading", icon: "trending-up-outline", rows: [{ t: "Trading account", s: "AB1234" }] },
    { label: "Subscription", icon: "play-circle-outline", rows: [{ t: "Video streaming", s: "family@example.com" }, { t: "Music streaming", s: "family@example.com" }] },
    { label: "Insurance", icon: "shield-checkmark-outline", rows: [{ t: "Health cover", s: "Policy 4410-22" }] },
    { label: "Other", icon: "ellipsis-horizontal-circle-outline", rows: [{ t: "Wi-Fi router" }] },
  ];
  return (
    <Frame title="Arth · अर्थ" icons={["search-outline", "mic-outline", "eye-outline"]} tab="home" scroll={false}>
      <View className="flex-row border-b border-border px-2">
        {["Overview", "Insights", "Projections", "Vault"].map((t) => (
          <View key={t} className="px-3 py-2.5" style={{ borderBottomWidth: t === "Vault" ? 3 : 0, borderBottomColor: theme.primary }}>
            <Text className="text-body font-semibold" style={{ color: t === "Vault" ? theme.foreground : theme.mutedForeground }}>{t}</Text>
          </View>
        ))}
      </View>
      <View className="mx-4 my-2 flex-row items-center rounded-control border border-border bg-card px-3" style={{ height: 44, gap: 8 }}>
        <Ionicons name="search" size={18} color={theme.mutedForeground} />
        <Text className="text-body text-faint-foreground">Search vault</Text>
      </View>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 40 }}>
        <View className="flex-row items-center px-4 pt-1 pb-2" style={{ gap: 6 }}>
          <Ionicons name="lock-closed-outline" size={14} color={theme.primary} />
          <Text className="text-meta text-muted-foreground flex-1">Encrypted and kept only on this phone.</Text>
        </View>
        {groups.map((g) => (
          <View key={g.label}>
            <GroupHeading label={g.label} count={g.rows.length} total={0} open onToggle={() => {}} flat />
            {g.rows.map((r) => (
              <EntryRow
                key={r.t}
                onPress={() => {}}
                leading={
                  <View className="w-10 h-10 rounded-control items-center justify-center" style={{ backgroundColor: tint(theme.primary, 0.1) }}>
                    <Ionicons name={g.icon} size={20} color={theme.primary} />
                  </View>
                }
                title={r.t}
                subtitle={r.s}
                status={r.link ? { label: "Not linked", tone: "warning" } : null}
              />
            ))}
          </View>
        ))}
      </ScrollView>
    </Frame>
  );
}
