import type { ReactNode } from "react";
import { Pressable, View } from "react-native";
import { Button, Card, CheckRow, Chip, ChipWrap, SectionHeader, Text } from "@/components/ui";
import { useTheme } from "@/hooks/use-theme";
import { isPartOn } from "@/services/customise";
import { TOTAL_ONLY_DAYS, safeTotals, type SafeSuggestion, type SafeToSpend } from "@/services/safe-to-spend";
import { formatAmount } from "@/utils/format";

const dayMonth = (date: string) => new Date(`${date}T00:00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "short" });
const rs = (n: number) => formatAmount(Math.round(n));

const KEEP_CHOICES = [0, 5000, 10000, 25000];

export interface SafeToSpendDetailProps {
  d: SafeToSpend;
  onToggleBill: (key: string, on: boolean) => void;
  /** Null: follow the minimum balances. */
  onKeep: (amount: number | null) => void;
  onAdd: (s: SafeSuggestion) => void;
  onDismiss: (s: SafeSuggestion) => void;
  adding?: boolean;
  onCheckBalances: () => void;
  onBalancesRight: () => void;
  onReview: () => void;
  onReminders: () => void;
}

function Line({ color, label, sub, value, children }: { color?: string; label: string; sub: string; value: string; children?: ReactNode }) {
  return (
    <View className="py-3.5 border-t border-border">
      <View className="flex-row items-center" style={{ gap: 12 }}>
        {color ? <View style={{ width: 10, height: 10, borderRadius: 3, backgroundColor: color }} /> : null}
        <View className="flex-1">
          <Text className="text-body font-semibold text-foreground">{label}</Text>
          <Text className="text-meta text-muted-foreground">{sub}</Text>
        </View>
        <Text className="text-body font-bold text-foreground">{value}</Text>
      </View>
      {children}
    </View>
  );
}

/** The Safe to spend sum, top to bottom: the figure, where the bank money goes, the bills to tick, and what to keep aside. */
export function SafeToSpendDetail({
  d,
  onToggleBill,
  onKeep,
  onAdd,
  onDismiss,
  adding = false,
  onCheckBalances,
  onBalancesRight,
  onReview,
  onReminders,
}: SafeToSpendDetailProps) {
  const theme = useTheme();
  const { bills, left, perDay } = safeTotals(d);
  const short = left < 0;
  const aDay = perDay != null && d.days != null && d.days > TOTAL_ONLY_DAYS;
  const end = dayMonth(d.date);
  const days = d.days === 1 ? "1 day" : `${d.days} days`;

  const period =
    d.kind === "salary" ? `until salary on ${end}` : d.kind === "month" ? `until ${end}, the end of the month` : `until salary comes. It was due on ${end}`;
  const heroSub = short
    ? d.kind === "salary"
      ? `before salary on ${end}`
      : d.kind === "month"
        ? `before ${end}, the end of the month`
        : `and salary, due on ${end}, hasn't come`
    : aDay
      ? `${rs(left)} over ${days}, ${period}`
      : d.days != null
        ? `for ${days}, ${period}`
        : `to last ${period}`;
  const billsLabel = d.kind === "salary" ? `Bills before ${end}` : d.kind === "month" ? "Bills this month" : "Bills in the next 7 days";

  const colors = { cards: theme.foreground, bills: theme.accentSolid, keep: theme.faintForeground, free: theme.primary };
  const parts = [
    { key: "cards", n: d.owedOnCards, color: colors.cards },
    { key: "bills", n: bills, color: colors.bills },
    { key: "keep", n: d.keep, color: colors.keep },
    { key: "free", n: Math.max(0, left), color: colors.free },
  ].filter((p) => p.n > 0);

  const minimum = Math.round(d.minimumKeep);
  const keepChoices = [...new Set([...KEEP_CHOICES, minimum, Math.round(d.keep)])].sort((a, b) => a - b);
  const budgetOn = isPartOn("budget") && d.budgetPerDay != null;
  const budgetTighter = budgetOn && perDay != null && d.budgetPerDay! < perDay;

  return (
    <>
      {d.stale && (
        <Card>
          <Text className="text-body font-semibold text-foreground">Are your balances up to date?</Text>
          <Text className="text-meta text-muted-foreground mt-1">No money has moved for a week, so this may be working from old figures.</Text>
          <View className="flex-row mt-3" style={{ gap: 8 }}>
            <View className="flex-1"><Button title="They're right" variant="outline" onPress={onBalancesRight} /></View>
            <View className="flex-1"><Button title="Check them" onPress={onCheckBalances} /></View>
          </View>
        </Card>
      )}

      <Card>
        <View className="flex-row items-baseline flex-wrap" style={{ columnGap: 8 }}>
          <Text className="text-hero font-bold" style={{ color: short ? theme.danger : theme.foreground }}>
            {rs(short ? -left : aDay ? perDay! : left)}
          </Text>
          {(short || aDay) && <Text className="text-body text-muted-foreground">{short ? "short" : "a day"}</Text>}
        </View>
        <Text className="text-meta text-muted-foreground mt-1">{heroSub}</Text>
        {parts.length > 0 && (
          <View
            className="flex-row rounded-pill overflow-hidden mt-4"
            style={{ height: 12, gap: 2 }}
            accessible
            accessibilityLabel="Your bank money, split into card dues, bills, kept aside and safe to spend"
          >
            {parts.map((p) => (
              <View key={p.key} style={{ flex: p.n, backgroundColor: p.color }} />
            ))}
          </View>
        )}
        {budgetTighter && (
          <Text className="text-meta text-muted-foreground mt-3">
            {d.budgetPerDay! > 0 ? (
              <>
                Your budget is tighter: <Text className="text-meta font-semibold text-foreground">{rs(d.budgetPerDay!)} a day</Text> keeps you inside it this month.
              </>
            ) : (
              "This month's budget is already used up."
            )}
          </Text>
        )}
      </Card>

      <Card className="py-1">
        <View className="flex-row items-center py-3.5" style={{ gap: 12 }}>
          <Text className="text-body font-semibold text-foreground flex-1">In your bank and wallets</Text>
          <Text className="text-body font-bold text-foreground">{rs(d.inBank)}</Text>
        </View>

        {d.owedOnCards > 0 && (
          <Line color={colors.cards} label="Owed on cards" sub="Everything spent, billed or not" value={`−${rs(d.owedOnCards)}`} />
        )}

        <Line
          color={colors.bills}
          label={billsLabel}
          sub={d.bills.length > 0 ? "Untick one you won't pay this time" : "None that Arth knows of"}
          value={bills > 0 ? `−${rs(bills)}` : rs(0)}
        >
          <View className="mt-1.5" style={{ paddingLeft: 22 }}>
            {d.bills.map((b) => (
              <CheckRow
                key={b.key}
                label={b.name}
                sub={b.overdue ? `Was due ${dayMonth(b.date)}` : dayMonth(b.date)}
                on={b.on}
                onPress={() => onToggleBill(b.key, !b.on)}
                trailing={
                  <Text
                    className="text-body ml-3"
                    style={{ color: b.on ? theme.foreground : theme.mutedForeground, textDecorationLine: b.on ? "none" : "line-through" }}
                  >
                    {rs(b.amount)}
                  </Text>
                }
              />
            ))}
            <Pressable onPress={onReminders} className="justify-center self-start" style={{ minHeight: 44 }} accessibilityRole="button">
              <Text className="text-meta font-semibold" style={{ color: theme.primary }}>
                Something missing? See your reminders
              </Text>
            </Pressable>
          </View>
        </Line>

        <Line
          color={colors.keep}
          label="Keep aside"
          sub={Math.round(d.keep) === minimum && minimum > 0 ? "Your minimum balance" : "Money you don't want to touch"}
          value={d.keep > 0 ? `−${rs(d.keep)}` : rs(0)}
        >
          <View className="mt-2.5" style={{ paddingLeft: 22 }}>
            <ChipWrap>
              {keepChoices.map((v) => (
                <Chip
                  key={v}
                  label={v === 0 ? "Nothing" : rs(v)}
                  on={Math.round(d.keep) === v}
                  onPress={() => onKeep(v === minimum ? null : v)}
                  accessibilityLabel={v === 0 ? "Keep nothing aside" : `Keep ${rs(v)} aside`}
                />
              ))}
            </ChipWrap>
          </View>
        </Line>

        <View className="flex-row items-center py-4 border-t border-border" style={{ gap: 12 }}>
          <View style={{ width: 10, height: 10, borderRadius: 3, backgroundColor: short ? theme.danger : colors.free }} />
          <Text className="text-heading font-bold text-foreground flex-1">{short ? "Short by" : "Safe to spend"}</Text>
          <Text className="text-heading font-bold" style={{ color: short ? theme.danger : theme.foreground }}>
            {rs(Math.abs(left))}
          </Text>
        </View>
      </Card>

      {d.suggestion && (
        <View className="mt-1">
          <SectionHeader title="Is this one coming too?" />
          <Card className="mt-2">
            <Text className="text-body font-semibold text-foreground">
              {d.suggestion.name}, {rs(d.suggestion.amount)}
            </Text>
            <Text className="text-meta text-muted-foreground mt-0.5">
              Paid monthly, {d.suggestion.times} times lately. Next around {dayMonth(d.suggestion.date)}. Adding it sets a monthly reminder.
            </Text>
            <View className="flex-row mt-3" style={{ gap: 8 }}>
              <View className="flex-1"><Button title="No" variant="outline" disabled={adding} onPress={() => onDismiss(d.suggestion!)} /></View>
              <View className="flex-1"><Button title="Add" loading={adding} onPress={() => onAdd(d.suggestion!)} /></View>
            </View>
          </Card>
        </View>
      )}

      {d.waitingForReview > 0 && (
        <Pressable onPress={onReview} className="justify-center px-1" style={{ minHeight: 44 }} accessibilityRole="button">
          <Text className="text-meta font-semibold" style={{ color: theme.primary }}>
            {d.waitingForReview} {d.waitingForReview === 1 ? "payment" : "payments"} waiting for review {d.waitingForReview === 1 ? "isn't" : "aren't"} counted yet
          </Text>
        </Pressable>
      )}
      <Text className="text-meta text-muted-foreground px-1">Your next salary and money others owe you aren&apos;t counted until they arrive.</Text>
    </>
  );
}
