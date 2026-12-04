import { Pressable, View } from "react-native";
import { Text } from "@/components/ui";
import { useTheme } from "@/hooks/use-theme";
import { formatAmount } from "@/utils/format";
import { Figure, TABULAR } from "./DematParts";

export type AccountTab = "snapshot" | "holding" | "history";
const TABS: { value: AccountTab; label: string }[] = [
  { value: "snapshot", label: "Snapshot" },
  { value: "holding", label: "Holding" },
  { value: "history", label: "History" },
];

/** The top of a demat account's page: what it's worth, what that's made of, and the three pages. */
export function AccountTop({
  holdings,
  cash,
  asOf,
  added,
  withdrawn,
  tab,
  onTab,
}: {
  holdings: number | null;
  cash: number | null;
  asOf: string | null;
  added: number;
  withdrawn: number;
  tab: AccountTab;
  onTab: (tab: AccountTab) => void;
}) {
  const theme = useTheme();
  return (
    <View>
      <View className="px-4 pt-2 pb-3.5">
        <Text className="text-meta text-muted-foreground">Total value</Text>
        <Text className="text-display font-bold text-foreground" style={TABULAR} numberOfLines={1} adjustsFontSizeToFit>
          {holdings != null || cash != null ? formatAmount((holdings ?? 0) + (cash ?? 0)) : "—"}
        </Text>
        <Text className="text-meta text-muted-foreground">{asOf ? `As of ${asOf}` : "No snapshot yet"}</Text>
        <View className="flex-row mt-3.5" style={{ gap: 12 }}>
          <Figure label="Holdings" value={holdings != null ? formatAmount(holdings) : "—"} />
          <Figure label="Idle cash" value={cash != null ? formatAmount(cash) : "—"} />
          <Figure label="Added" value={formatAmount(added)} />
          <Figure label="Withdrawn" value={formatAmount(withdrawn)} />
        </View>
      </View>
      <View className="flex-row border-b border-border" accessibilityRole="tablist">
        {TABS.map((t) => {
          const on = t.value === tab;
          return (
            <Pressable
              key={t.value}
              onPress={() => onTab(t.value)}
              className="flex-1 items-center justify-center"
              style={{ minHeight: 44, borderBottomWidth: 3, borderBottomColor: on ? theme.primary : "transparent" }}
              accessibilityRole="tab"
              accessibilityState={{ selected: on }}
            >
              <Text className="text-body font-semibold" style={{ color: on ? theme.foreground : theme.mutedForeground }}>{t.label}</Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}
