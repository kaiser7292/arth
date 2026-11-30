import Ionicons from "@expo/vector-icons/Ionicons";
import { View } from "react-native";
import { Card, FAB, Text } from "@/components/ui";
import { useTheme } from "@/hooks/use-theme";
import { Frame } from "../preview-kit/Frame";
import { Chev } from "../preview-kit/ShotParts";

/** Store/website screenshot: Hisaab family ledger. Same invented figures as the other shots. */
const PEOPLE = [
  { n: "Priya", sub: "3 entries · 16 Nov", amt: "₹3,550", note: "owes you", owes: true },
  { n: "Rohan", sub: "2 entries · 9 Nov", amt: "₹600", note: "owes you", owes: true },
  { n: "Mom", sub: "4 entries · 2 Nov", amt: "₹0", note: "settled", owes: false },
  { n: "Ananya", sub: "2 entries · 19 Oct", amt: "₹0", note: "settled", owes: false },
];

export default function ShotHisaab() {
  const theme = useTheme();
  const totals: [string, string, string, string][] = [
    ["Owed to you", "₹4,150", "2 people", theme.success],
    ["You owe", "₹0", "nobody", theme.foreground],
  ];
  return (
    <Frame title="Hisaab - Family Ledger" back icons={["search-outline", "eye-outline"]} overlay={<FAB icon="add" label="Person" onPress={() => {}} />}>
      <View className="flex-row px-4 pt-1" style={{ gap: 10 }}>
        {totals.map(([l, v, s, c]) => (
          <Card key={l} className="flex-1 p-3">
            <Text className="text-label text-muted-foreground">{l}</Text>
            <Text className="text-title font-bold" style={{ color: c }}>{v}</Text>
            <Text className="text-label text-muted-foreground">{s}</Text>
          </Card>
        ))}
      </View>
      <Text className="text-meta text-muted-foreground px-4 mt-3">Net owed to you: ₹4,150</Text>
      <View className="mx-4 mt-3 flex-row rounded-control bg-card border border-border overflow-hidden">
        {["All", "Owe you", "You owe"].map((t, i) => (
          <View key={t} className="flex-1 items-center py-2" style={{ backgroundColor: i === 0 ? theme.alpha("primary", 0.12) : "transparent" }}>
            <Text className="text-meta font-semibold" style={{ color: i === 0 ? theme.primary : theme.mutedForeground }}>{t}</Text>
          </View>
        ))}
      </View>
      <Card className="mx-4 mt-3 p-0">
        {PEOPLE.map((p, i) => (
          <View key={p.n} className={`flex-row items-center px-3.5 py-3 ${i > 0 ? "border-t border-border" : ""}`} style={{ gap: 12 }}>
            <View className="w-9 h-9 rounded-pill items-center justify-center" style={{ backgroundColor: theme.alpha("primary", 0.12) }}>
              <Text className="text-body font-bold" style={{ color: theme.primary }}>{p.n[0]}</Text>
            </View>
            <View className="flex-1">
              <Text className="text-body font-semibold text-foreground">{p.n}</Text>
              <Text className="text-label text-muted-foreground">{p.sub}</Text>
            </View>
            <View className="items-end">
              <Text className="text-body font-bold" style={{ color: p.owes ? theme.success : theme.foreground }}>{p.amt}</Text>
              <Text className="text-label text-muted-foreground">{p.note}</Text>
            </View>
            <Chev />
          </View>
        ))}
      </Card>
      <View className="mx-4 mt-3 flex-row items-center rounded-control px-3 py-2.5" style={{ gap: 8, backgroundColor: theme.alpha("primary", 0.08) }}>
        <Ionicons name="git-branch-outline" size={15} color={theme.primary} />
        <Text className="text-meta text-foreground flex-1">Split an expense and each person&apos;s share lands here by itself.</Text>
      </View>
    </Frame>
  );
}
