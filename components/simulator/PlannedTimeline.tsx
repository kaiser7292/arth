import { memo } from "react";
import { Pressable, View } from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Text } from "@/components/ui";
import { tint } from "@/constants/brand";
import { useTheme } from "@/hooks/use-theme";
import type { FinancialAccount } from "@/services/financial-account";
import type { HisaabPerson } from "@/services/hisaab";
import type { SimulationEntry } from "@/services/simulator";
import { entryOrigin, type EntryOrigin } from "@/services/simulator-prefill";
import { formatAmount } from "@/utils/format";

const ORIGIN_LABEL: Record<EntryOrigin, string> = {
  reminder: "Reminder",
  card_bill: "Card bill",
  emi: "EMI",
  salary: "Salary",
  you: "You",
};

function dayMonth(iso: string): { day: string; month: string } {
  const [y, m, d] = iso.split("-").map(Number);
  return {
    day: String(d),
    month: new Date(y, m - 1, d).toLocaleDateString("en-GB", { month: "short" }),
  };
}

export function entryTitle(
  e: SimulationEntry,
  personMap: Record<string, HisaabPerson>,
  categoryNames: Record<string, string>,
): string {
  const person = e.hisaab_person_id ? personMap[e.hisaab_person_id] : undefined;
  if (!e.description && !e.merchant_name && person) {
    return e.hisaab_kind === "collect" ? `Collect from ${person.name}` : `Pay back to ${person.name}`;
  }
  return (
    e.description
    || e.merchant_name
    || (e.category_id && categoryNames[e.category_id])
    || (e.direction === "out" ? "Money out" : "Money in")
  );
}

/**
 * Every planned entry in one list, by date, with the projected balance after each one (Dec 2026
 * redesign). The tick switches an entry off and on: an unticked entry stays in the list, greyed,
 * and the balance ignores it. Tap edits; long-press offers duplicate and delete.
 */
export const PlannedTimeline = memo(function PlannedTimeline({
  entries,
  balanceAfter,
  accounts,
  personMap,
  categoryNames,
  onTap,
  onLongPress,
  onToggle,
}: {
  /** Upcoming and switched-off (dismissed) entries, any order. */
  entries: SimulationEntry[];
  /** Projected total after each upcoming entry, keyed by entry id. */
  balanceAfter: Record<string, number>;
  accounts: FinancialAccount[];
  personMap: Record<string, HisaabPerson>;
  categoryNames: Record<string, string>;
  onTap: (e: SimulationEntry) => void;
  onLongPress: (e: SimulationEntry) => void;
  onToggle: (e: SimulationEntry) => void;
}) {
  const theme = useTheme();
  const sorted = [...entries].sort((a, b) => (a.date === b.date ? (a.id < b.id ? -1 : 1) : a.date < b.date ? -1 : 1));

  return (
    <View>
      {sorted.map((e, i) => {
        const on = e.status !== "dismissed";
        const acct = accounts.find((a) => a.id === (e.account_id ?? e.from_account_id));
        const acctLabel = acct ? acct.account_label ?? `${acct.bank_name} ••${acct.account_identifier}` : null;
        const isTransfer = !!(e.from_account_id && e.to_account_id);
        const origin = entryOrigin(e);
        const { day, month } = dayMonth(e.date);
        const sameDayAsPrev = i > 0 && sorted[i - 1].date === e.date;
        const amountColor = !on
          ? theme.mutedForeground
          : isTransfer
            ? theme.foreground
            : e.direction === "in"
              ? theme.success
              : theme.foreground;
        const after = on ? balanceAfter[e.id] : undefined;
        const title = entryTitle(e, personMap, categoryNames);
        return (
          <Pressable
            key={e.id}
            onPress={() => onTap(e)}
            onLongPress={() => onLongPress(e)}
            className="flex-row items-center py-2.5"
            style={i > 0 ? { borderTopWidth: sameDayAsPrev ? 0 : 1, borderTopColor: theme.border } : undefined}
            accessibilityRole="button"
            accessibilityLabel={`${title}, ${e.direction === "in" ? "plus" : "minus"} ${formatAmount(e.amount)}, ${day} ${month}${on ? "" : ", switched off"}`}
          >
            <Pressable
              onPress={() => onToggle(e)}
              hitSlop={10}
              className="pr-3"
              accessibilityRole="checkbox"
              accessibilityState={{ checked: on }}
              accessibilityLabel={on ? `Leave out ${title}` : `Count ${title}`}
            >
              <Ionicons name={on ? "checkbox" : "square-outline"} size={20} color={on ? theme.primary : theme.mutedForeground} />
            </Pressable>
            <View className="items-center mr-3" style={{ width: 30, opacity: sameDayAsPrev ? 0 : 1 }}>
              <Text className="text-body font-bold" style={{ color: on ? theme.foreground : theme.mutedForeground }}>{day}</Text>
              <Text className="text-label" style={{ color: theme.mutedForeground }}>{month}</Text>
            </View>
            <View className="flex-1 mr-2" style={{ opacity: on ? 1 : 0.55 }}>
              <Text className="text-body font-medium" style={{ color: theme.foreground }} numberOfLines={1}>
                {title}
              </Text>
              <View className="flex-row items-center mt-0.5">
                {origin !== "you" && (
                  <View className="px-1.5 rounded mr-1.5" style={{ backgroundColor: tint(theme.primary, 0.1) }}>
                    <Text className="text-label font-semibold" style={{ color: theme.primary }}>
                      {ORIGIN_LABEL[origin]}
                    </Text>
                  </View>
                )}
                {(acctLabel || e.frequency) && (
                  <Text className="text-label flex-1" style={{ color: theme.mutedForeground }} numberOfLines={1}>
                    {[isTransfer ? "Transfer" : null, acctLabel, e.frequency ? "repeats" : null].filter(Boolean).join(" · ")}
                  </Text>
                )}
              </View>
            </View>
            <View className="items-end" style={{ opacity: on ? 1 : 0.55 }}>
              <Text className="text-body font-semibold" style={{ color: amountColor, fontVariant: ["tabular-nums"] }}>
                {isTransfer ? "" : e.direction === "in" ? "+" : "−"}
                {formatAmount(e.amount)}
              </Text>
              <Text className="text-label" style={{ color: after != null && after < 0 ? theme.danger : theme.mutedForeground, fontVariant: ["tabular-nums"] }}>
                {after != null ? formatAmount(after) : on ? "" : "Off"}
              </Text>
            </View>
          </Pressable>
        );
      })}
    </View>
  );
});
