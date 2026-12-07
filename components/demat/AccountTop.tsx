import { Pressable, View } from "react-native";
import { Text } from "@/components/ui";
import { useTheme } from "@/hooks/use-theme";
import { formatAmount } from "@/utils/format";
import { TABULAR } from "./DematParts";

export type AccountTab = "snapshot" | "holding" | "history";
const TABS: { value: AccountTab; label: string }[] = [
  { value: "snapshot", label: "Snapshot" },
  { value: "holding", label: "Holding" },
  { value: "history", label: "History" },
];

export const ACCOUNT_TABS = TABS;

/** The top of a demat account's page: what it's worth, what that's made of, and (optionally) the three pages. */
export function AccountTop({
  holdings,
  cash,
  asOf,
  name,
  tab,
  onTab,
}: {
  holdings: number | null;
  cash: number | null;
  asOf: string | null;
  /** The account's own name, now that the screen's title just says Demat. */
  name?: string;
  /** Leave out to draw no tab row: the account screen puts the pages in a SwipePager of its own. */
  tab?: AccountTab;
  onTab?: (tab: AccountTab) => void;
}) {
  const theme = useTheme();
  return (
    <View>
      <View className="px-4 pt-2 pb-3.5">
        <Text className="text-meta text-muted-foreground" numberOfLines={1}>{name ? `${name} · total value` : "Total value"}</Text>
        <Text className="text-display font-bold text-foreground" style={TABULAR} numberOfLines={1} adjustsFontSizeToFit>
          {holdings != null || cash != null ? formatAmount((holdings ?? 0) + (cash ?? 0)) : "—"}
        </Text>
        {/* One line for what it's made of and when: money in and out is on Snapshot and History. */}
        <Text className="text-meta text-muted-foreground" style={TABULAR}>
          {[
            holdings != null ? `Holdings ${formatAmount(holdings)}` : null,
            cash != null ? `Cash ${formatAmount(cash)}` : null,
            // Non-breaking spaces: a wrap never parts a label from its figure, or leaves "as" at a line end.
            asOf ? `as of ${asOf}` : "No snapshot yet",
          ]
            .filter(Boolean)
            .join(" · ")}
        </Text>
      </View>
      {tab && onTab && <View className="flex-row border-b border-border" accessibilityRole="tablist">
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
      </View>}
    </View>
  );
}
