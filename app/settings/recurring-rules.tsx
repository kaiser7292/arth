import { listLayout } from "@/components/motion/motion";
import Animated from "react-native-reanimated";
import { useCallback, useState } from "react";
import { formatAmount, formatShortAmount } from "@/utils/format";
import { View } from "react-native";
import { useRouter, useFocusEffect } from "expo-router";
import Ionicons from "@expo/vector-icons/Ionicons";
import { ScreenContainer, Text } from "@/components/ui";
import { useAlert } from "@/hooks/use-alert";
import { DEFAULT_USER_ID } from "@/constants/app";
import { getRecurringReminders } from "@/services/expense";
import type { ReminderWithSource } from "@/services/expense";

import { daysBetween, formatDate, todayIso } from "@/utils/date";
import { getErrorMessage } from "@/utils/error-message";
import { ruleFrequencyLabel } from "@/utils/recurrence";
import { useTheme } from "@/hooks/use-theme";
import { LoadingState } from "@/components/ui";
import { DrawerCell, EntryRow, GroupHeading, ListToolbar } from "@/components/ui";
import { useListTools } from "@/hooks/use-list-tools";
import type { ListField, ListSort } from "@/utils/list-tools";
import { tint } from "@/constants/brand";

/**
 * Settings → Reminders.
 *
 * v14.7.0 model: rules are reminders, not forecast templates. The list
 * shows description-first (what the reminder is for), with the next due
 * date and last fulfillment date. Tap a row → the reminder's own page, where it is edited or
 * stopped. Drawn like Transactions: plain rows, every group open (owner, Dec 2026).
 */

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Under the amount: "4 days late", "today", "tomorrow", "in 8 days". */
function dueNote(due: string | null | undefined): string | null {
  if (!due) return null;
  const days = daysBetween(todayIso(), due);
  if (days < 0) return days === -1 ? "1 day late" : `${-days} days late`;
  return days === 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} days`;
}

const STATE_LABELS: Record<string, string> = { overdue: "Overdue", due_soon: "Due soon", upcoming: "Upcoming" };
const reminderName = (r: ReminderWithSource) => r.source?.description ?? r.source?.merchant_name ?? "Recurring expense";
const REMINDER_FIELDS: ListField<ReminderWithSource>[] = [
  { id: "state", label: "Status", keyOf: (r) => r.state, labelOf: (k) => STATE_LABELS[k] ?? k, groupSequence: ["overdue", "due_soon", "upcoming"], filter: true, group: true },
];
const REMINDER_SORTS: ListSort<ReminderWithSource>[] = [
  { id: "due", label: "Due soonest" , compare: (a, b) => (a.rule.next_due_date ?? "").localeCompare(b.rule.next_due_date ?? "") },
  { id: "amount", label: "Amount (highest first)", compare: (a, b) => (b.source?.amount ?? 0) - (a.source?.amount ?? 0) },
  { id: "name", label: "Name (A–Z)", compare: (a, b) => reminderName(a).localeCompare(reminderName(b)) },
];
const reminderSearch = (r: ReminderWithSource) => ({
  texts: [r.source?.description, r.source?.merchant_name],
  amounts: r.source ? [r.source.amount] : [],
});

export default function RecurringRulesScreen() {
  const router = useRouter();
  const alert = useAlert();
  const theme = useTheme();
  const [reminders, setReminders] = useState<ReminderWithSource[]>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    try {
      const data = await getRecurringReminders(DEFAULT_USER_ID);
      setReminders(data);
    } catch (e) {
      alert("Couldn't load", getErrorMessage(e));
    } finally {
      setLoading(false);
    }
  }, [alert]);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  const tools = useListTools<ReminderWithSource>({
    screen: "reminders",
    noun: { one: "reminder", many: "reminders" },
    rows: reminders,
    fields: REMINDER_FIELDS,
    sorts: REMINDER_SORTS,
    search: reminderSearch,
    searchPlaceholder: "Search name or >5000",
    amountOf: (r) => -(r.source?.amount ?? 0),
    // Overdue, Due soon, Upcoming (board "Reminders").
    defaultGroup: "state",
    startOpen: true,
  });

  if (loading) {
    return (
      <ScreenContainer padTop={false}>
        <LoadingState />
      </ScreenContainer>
    );
  }

  if (reminders.length === 0) {
    return (
      <ScreenContainer padTop={false}>
        <View className="flex-1 items-center justify-center px-8">
          <Ionicons name="repeat-outline" size={48} color={theme.mutedForeground} />
          <Text className="text-heading font-medium text-foreground mt-4">
            No reminders yet
          </Text>
          <Text className="text-meta text-muted-foreground text-center mt-2">
            Open an expense and tap "Set reminder" to get notified 24h before each cycle.
          </Text>
        </View>
      </ScreenContainer>
    );
  }

  return (
    <ScreenContainer padTop={false}>
      <ListToolbar {...tools.toolbar} />
      {tools.filterSheet}
      <Animated.FlatList
        itemLayoutAnimation={listLayout()}
        initialNumToRender={12}
        maxToRenderPerBatch={10}
        windowSize={7}
        data={tools.grouped}
        keyExtractor={(row) => (row.type === "heading" ? `heading-${row.key}` : row.item.rule.id)}
        keyboardShouldPersistTaps="handled"
        ListEmptyComponent={<Text className="text-meta text-muted-foreground text-center px-8 py-8">Nothing matches.</Text>}
        renderItem={({ item: row }) => {
          if (row.type === "heading") {
            return (
              <GroupHeading
                label={row.label}
                count={row.count}
                total={0}
                open={row.open}
                onToggle={row.onToggle}
                noun={row.noun}
                flat
                tag={row.count > 1 && row.total !== 0 ? { label: formatShortAmount(Math.abs(row.total)) } : null}
              />
            );
          }
          const item = row.item;
          const name = reminderName(item);
          const merchant = item.source?.merchant_name;
          const color = item.state === "overdue" ? theme.danger : item.state === "due_soon" ? theme.warning : theme.mutedForeground;
          const due = item.rule.next_due_date;
          const d = due ? new Date(due + "T00:00:00") : null;
          return (
            <DrawerCell row={row} flat>
              <EntryRow
                onPress={() => router.push(`/settings/recurring-rule-detail?ruleId=${item.rule.id}`)}
                // The next due date as a little calendar leaf, in the status colour
                leading={
                  <View className="rounded-control items-center justify-center" style={{ width: 44, height: 46, backgroundColor: tint(color, 0.1) }}>
                    {d && !isNaN(d.getTime()) ? (
                      <>
                        <Text className="text-heading font-bold" style={{ color, lineHeight: 22 }}>
                          {d.getDate()}
                        </Text>
                        <Text className="text-label font-semibold uppercase" style={{ color }}>
                          {MONTHS[d.getMonth()]}
                        </Text>
                      </>
                    ) : (
                      <Ionicons name="repeat-outline" size={18} color={color} />
                    )}
                  </View>
                }
                title={name}
                subtitle={[
                  merchant && merchant !== name ? merchant : null,
                  ruleFrequencyLabel(item.rule.frequency, item.rule.repeat_ordinal, item.rule.repeat_weekday),
                  item.lastFulfillment ? `Last paid ${formatDate(item.lastFulfillment.cycle_due_date)}` : "No payment linked yet",
                ]
                  .filter(Boolean)
                  .join(" · ")}
                subtitleLines={2}
                amount={item.source?.amount ? formatAmount(item.source.amount) : null}
                note={dueNote(due)}
                noteColor={color}
              />
            </DrawerCell>
          );
        }}
        contentContainerStyle={{ paddingBottom: 40 }}
        showsVerticalScrollIndicator={false}
      />
    </ScreenContainer>
  );
}
