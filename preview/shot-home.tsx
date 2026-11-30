import Ionicons from "@expo/vector-icons/Ionicons";
import { View } from "react-native";
import { Card, Chip, Text } from "@/components/ui";
import { useTheme } from "@/hooks/use-theme";
import { Frame } from "../preview-kit/Frame";
import { Bar, Chev, HomeTabs, Label } from "../preview-kit/ShotParts";

/** Store/website screenshot: Home overview on 18 Nov. Same invented figures as the other shots. */
export default function ShotHome() {
  const theme = useTheme();
  const spent = theme.primary;
  const tile = (icon: keyof typeof Ionicons.glyphMap, label: string, value: string, sub: string, color?: string) => (
    <Card className="flex-1 p-3">
      <View className="flex-row items-center" style={{ gap: 6 }}>
        <Ionicons name={icon} size={14} color={theme.mutedForeground} />
        <Text className="text-label text-muted-foreground flex-1">{label}</Text>
        <Chev />
      </View>
      <Text className="text-title font-bold text-foreground mt-1.5">{value}</Text>
      <Text className="text-label mt-0.5" style={{ color: color ?? theme.mutedForeground }}>{sub}</Text>
    </Card>
  );
  const checks: [keyof typeof Ionicons.glyphMap, string][] = [
    ["swap-vertical-outline", "3 new transactions to approve"],
    ["people-outline", "2 people owe you"],
  ];
  const legend: [string, string][] = [
    ["Spent by you ₹51,209", spent],
    ["EMIs ₹13,525", theme.warning],
    ["Left ₹77,766", theme.success],
  ];
  return (
    <Frame title="Arth · अर्थ" icons={["search-outline", "mic-outline", "eye-outline"]} tab="home" scroll={false}>
      <HomeTabs active="Overview" />
      <View className="px-4 pt-3" style={{ gap: 12 }}>
        <Card>
          <View className="flex-row items-center" style={{ gap: 10 }}>
            <View className="w-9 h-9 rounded-control items-center justify-center" style={{ backgroundColor: theme.alpha("primary", 0.12) }}>
              <Ionicons name="albums-outline" size={18} color={theme.primary} />
            </View>
            <View className="flex-1">
              <Text className="text-body font-semibold text-foreground">Check-ins</Text>
              <Text className="text-label text-muted-foreground">Quick swipes to keep things tidy</Text>
            </View>
            <Chip variant="status" tone="success" label="5" />
          </View>
          {checks.map(([ic, t]) => (
            <View key={t} className="flex-row items-center mt-2.5 pl-12" style={{ gap: 8 }}>
              <Ionicons name={ic} size={15} color={theme.primary} />
              <Text className="text-meta text-foreground flex-1">{t}</Text>
              <Chev />
            </View>
          ))}
        </Card>
        <Card>
          <View className="flex-row items-center justify-between">
            <Label>My month · November</Label>
            <Chev />
          </View>
          <View className="flex-row mt-2">
            <View className="flex-1">
              <Text className="text-label text-muted-foreground">Money in</Text>
              <Text className="text-title font-bold text-foreground">₹1,42,500</Text>
            </View>
            <View className="flex-1">
              <Text className="text-label text-muted-foreground">Money out</Text>
              <Text className="text-title font-bold text-foreground">₹64,734</Text>
            </View>
          </View>
          <View className="mt-2.5">
            <Bar parts={[{ w: 0.359, color: spent }, { w: 0.095, color: theme.warning }, { w: 0.53, color: theme.success }]} />
          </View>
          <View className="flex-row flex-wrap mt-2" style={{ columnGap: 12, rowGap: 2 }}>
            {legend.map(([t, c]) => (
              <View key={t} className="flex-row items-center" style={{ gap: 5 }}>
                <View className="w-2 h-2 rounded-pill" style={{ backgroundColor: c }} />
                <Text className="text-label text-muted-foreground">{t}</Text>
              </View>
            ))}
          </View>
          <View className="border-t border-border mt-3 pt-3">
            <View className="flex-row items-center justify-between">
              <Text className="text-meta text-muted-foreground">Budget</Text>
              <Chip variant="status" tone="success" label="On track" />
            </View>
            <Text className="text-body text-muted-foreground mt-1">
              <Text className="text-title font-bold text-foreground">₹51,209</Text> of ₹90,000
            </Text>
            <View className="mt-2">
              <Bar height={6} parts={[{ w: 0.569, color: theme.success }]} />
            </View>
            <View className="flex-row justify-between mt-1.5">
              <Text className="text-label font-semibold" style={{ color: theme.success }}>₹38,791 left to spend</Text>
              <Text className="text-label text-muted-foreground">12 days left</Text>
            </View>
          </View>
        </Card>
        <Label>People & accounts</Label>
        <View className="flex-row" style={{ gap: 10 }}>
          {tile("people-outline", "Hisaab", "₹4,150", "Owed to you · 2 people", theme.success)}
          {tile("business-outline", "In the bank · 2", "₹2,26,690", "+₹77,766 this month", theme.success)}
        </View>
      </View>
    </Frame>
  );
}
