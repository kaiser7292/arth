import { Pressable, View } from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Text } from "@/components/ui";
import { tint } from "@/constants/brand";
import { useTheme } from "@/hooks/use-theme";
import { getFYStartMonth } from "@/services/settings";
import { formatLocalDate, getCurrentFY, getFYRange } from "@/utils/fiscal-year";

/** Last day of this month; on the last day itself, the last day of next month. */
export function endOfMonthIso(today: Date = new Date()): string {
  const end = new Date(today.getFullYear(), today.getMonth() + 1, 0);
  if (end.getDate() === today.getDate()) return formatLocalDate(new Date(today.getFullYear(), today.getMonth() + 2, 0));
  return formatLocalDate(end);
}

/** Last day of the current financial year (31 Mar by default). */
export function endOfFyIso(today: Date = new Date()): string {
  const start = getFYStartMonth();
  return formatLocalDate(getFYRange(getCurrentFY(start, today), start).end);
}

/** Short scenario name from its end date, e.g. "Dec 2026 End". */
export function nameForHorizon(iso: string): string {
  const [y, m] = iso.split("-").map(Number);
  return `${new Date(y, m - 1, 1).toLocaleDateString("en-GB", { month: "short" })} ${y} End`;
}

/**
 * End-of-month / End-of-FY / Pick date. One tap for the two dates people plan to most often; the
 * picked one is highlighted.
 */
export function HorizonChips({
  value,
  onChange,
  onPick,
}: {
  value: string;
  onChange: (iso: string) => void;
  onPick: () => void;
}) {
  const theme = useTheme();
  const eom = endOfMonthIso();
  const eofy = endOfFyIso();
  const chips: { key: string; label: string; iso?: string }[] = [
    { key: "eom", label: "End of month", iso: eom },
    ...(eofy !== eom ? [{ key: "eofy", label: "End of FY", iso: eofy }] : []),
    { key: "pick", label: "Pick date" },
  ];
  const presetPicked = chips.some((c) => c.iso === value);
  return (
    <View className="flex-row flex-wrap" style={{ gap: 8 }}>
      {chips.map((c) => {
        const active = c.iso ? c.iso === value : !presetPicked;
        return (
          <Pressable
            key={c.key}
            onPress={() => (c.iso ? onChange(c.iso) : onPick())}
            className="flex-row items-center rounded-pill px-3"
            style={{
              height: 32,
              borderWidth: 1,
              borderColor: active ? theme.primary : theme.border,
              backgroundColor: active ? tint(theme.primary, 0.12) : "transparent",
            }}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
          >
            {!c.iso && <Ionicons name="calendar-outline" size={13} color={active ? theme.primary : theme.mutedForeground} style={{ marginRight: 4 }} />}
            <Text className="text-label font-semibold" style={{ color: active ? theme.foreground : theme.mutedForeground }}>
              {c.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}
