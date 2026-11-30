import Ionicons from "@expo/vector-icons/Ionicons";
import { View } from "react-native";
import { Card, Text } from "@/components/ui";
import { useTheme } from "@/hooks/use-theme";
import { Frame } from "../preview-kit/Frame";
import { Bar, Chev, HomeTabs, Label } from "../preview-kit/ShotParts";

/** Store/website screenshot: Home > Insights on 18 Nov. Same invented figures as the other shots. */
const MONTHS: [string, number, number][] = [
  ["Jun", 142500, 66120],
  ["Jul", 142500, 71480],
  ["Aug", 142500, 63810],
  ["Sep", 142500, 61240],
  ["Oct", 142500, 58930],
  ["Nov", 142500, 64734],
];

export default function ShotInsights() {
  const theme = useTheme();
  const see = <Text className="text-meta font-semibold" style={{ color: theme.primary }}>See more ›</Text>;
  const flows: [string, string, string][] = [
    ["Came in", "₹1,42,500", theme.success],
    ["Went out", "₹64,734", theme.primary],
  ];
  const looks: [keyof typeof Ionicons.glyphMap, string, string, string][] = [
    ["trending-down-outline", "Shopping down 30%", "Saved ₹2,330 vs last month", theme.success],
    ["fast-food-outline", "Food delivery up 18%", "₹1,140 more than your usual", theme.warning],
  ];
  return (
    <Frame title="Arth · अर्थ" icons={["search-outline", "mic-outline", "eye-outline"]} tab="home" scroll={false}>
      <HomeTabs active="Insights" />
      <View className="px-4 pt-3" style={{ gap: 12 }}>
        <Card>
          <View className="flex-row justify-between">
            <Text className="text-body font-semibold text-foreground">Budget vs actual</Text>
            {see}
          </View>
          <Text className="text-meta text-muted-foreground mt-1">Spent of your ₹90,000 budget, 12 days left</Text>
          <Text className="text-hero font-bold text-foreground">₹51,209</Text>
          <View className="mt-1.5">
            <Bar height={6} parts={[{ w: 0.569, color: theme.success }]} />
          </View>
          <Text className="text-label mt-1.5" style={{ color: theme.success }}>On track: 57% used, 60% of the month gone</Text>
        </Card>
        <Card>
          <View className="flex-row justify-between">
            <Text className="text-body font-semibold text-foreground">Money in and out</Text>
            {see}
          </View>
          {flows.map(([l, v, c]) => (
            <View key={l} className="flex-row items-center mt-2" style={{ gap: 8 }}>
              <View className="w-2 h-2 rounded-pill" style={{ backgroundColor: c }} />
              <Text className="text-body text-foreground flex-1">{l}</Text>
              <Text className="text-body font-semibold text-foreground">{v}</Text>
              <Chev />
            </View>
          ))}
          <View className="flex-row items-center mt-3">
            <Text className="text-body font-semibold text-foreground flex-1">Left this month</Text>
            <Text className="text-body font-bold" style={{ color: theme.success }}>₹77,766</Text>
          </View>
          <View className="flex-row items-end justify-between mt-3 px-2">
            {MONTHS.map(([m, inn, out]) => (
              <View key={m} className="items-center" style={{ gap: 4 }}>
                <View className="flex-row items-end" style={{ gap: 3, height: 76 }}>
                  <View style={{ width: 10, height: 76 * (inn / 150000), borderRadius: 3, backgroundColor: theme.success }} />
                  <View style={{ width: 10, height: 76 * (out / 150000), borderRadius: 3, backgroundColor: theme.primary, opacity: 0.8 }} />
                </View>
                <Text className="text-label text-muted-foreground">{m}</Text>
              </View>
            ))}
          </View>
        </Card>
        <Label>Worth a look</Label>
        {looks.map(([ic, t, s, c]) => (
          <Card key={t} className="p-3">
            <View className="flex-row items-center" style={{ gap: 10 }}>
              <View className="w-9 h-9 rounded-control items-center justify-center" style={{ backgroundColor: theme.alpha("primary", 0.1) }}>
                <Ionicons name={ic} size={18} color={c} />
              </View>
              <View className="flex-1">
                <Text className="text-body font-semibold text-foreground">{t}</Text>
                <Text className="text-label text-muted-foreground">{s}</Text>
              </View>
              <Chev />
            </View>
          </Card>
        ))}
      </View>
    </Frame>
  );
}
