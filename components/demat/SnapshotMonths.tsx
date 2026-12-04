import { useState } from "react";
import { Pressable, View } from "react-native";
import { Text } from "@/components/ui";
import { useTheme } from "@/hooks/use-theme";
import type { DematDay, DematMonth } from "@/services/demat-statement";
import { formatMonthLabel } from "@/utils/date";
import { formatAmount } from "@/utils/format";
import { FlatGroup, TABULAR, signedAmount, useGainColor, useGainTag } from "./DematParts";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const dayLabel = (iso: string) => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]}`;

/**
 * Every snapshot, month by month: what the account was worth each day, the money added or
 * withdrawn, and what the market made or lost (the change in value minus your own money). The
 * latest month is open. Tap a day to change or delete what was saved for it.
 */
export function SnapshotMonths({ months, onOpenDay }: { months: DematMonth[]; onOpenDay: (day: DematDay) => void }) {
  const gainTag = useGainTag();
  const [flipped, setFlipped] = useState<Record<string, boolean>>({});
  if (months.length === 0) {
    return (
      <View className="items-center px-8 py-12">
        <Text className="text-body font-semibold text-foreground text-center">No snapshots yet</Text>
        <Text className="text-meta text-muted-foreground text-center mt-1">
          A snapshot is what the account is worth on a day. Add one to start counting gains.
        </Text>
      </View>
    );
  }
  return (
    <>
      {months.map((m, i) => {
        const open = flipped[m.month] ?? i === 0;
        return (
          <FlatGroup
            key={m.month}
            id={`snap-${m.month}`}
            label={formatMonthLabel(m.month)}
            count={m.days.length}
            tag={gainTag(m.gain)}
            open={open}
            onToggle={() => setFlipped((f) => ({ ...f, [m.month]: !open }))}
          >
            {m.days.map((d) => (
              <DayRow key={d.date} day={d} onOpen={onOpenDay} />
            ))}
          </FlatGroup>
        );
      })}
    </>
  );
}

function DayRow({ day, onOpen }: { day: DematDay; onOpen: (day: DematDay) => void }) {
  const theme = useTheme();
  const gainColor = useGainColor();
  const moved = Math.abs(day.gain) >= 0.01;
  const color = gainColor(day.gain);
  // Money moved on a day with no snapshot: what the account was worth isn't known, so it isn't shown.
  const title = day.hasSnapshot ? formatAmount(day.value) : day.moneyOut === 0 ? "Money added" : day.moneyIn === 0 ? "Money withdrawn" : "Money moved";
  const subtitle = !day.hasSnapshot
    ? "No snapshot this day"
    : [
        day.cash != null ? `Cash ${formatAmount(day.cash)}` : null,
        day.isStart ? "gains count from here" : null,
        day.gainSince ? `change since ${dayLabel(day.gainSince)}` : null,
      ]
        .filter(Boolean)
        .join(" · ");
  const entries = day.entries.map((e) => ({
    id: e.id,
    text: e.direction === "in" ? `Added from ${e.counterparty}` : `Withdrawn to ${e.counterparty}`,
    amount: formatAmount(e.amount),
  }));
  return (
    <Pressable
      onPress={() => onOpen(day)}
      disabled={!day.hasSnapshot}
      className="flex-row items-center px-4 py-2.5 border-b border-border"
      style={{ minHeight: 67, gap: 12 }}
      accessibilityRole={day.hasSnapshot ? "button" : undefined}
      accessibilityLabel={[
        dayLabel(day.date),
        title,
        moved ? `${day.gain > 0 ? "gain" : "loss"} ${formatAmount(Math.abs(day.gain))}` : null,
        subtitle,
        ...entries.map((e) => `${e.text} ${e.amount}`),
      ]
        .filter(Boolean)
        .join(", ")}
      accessibilityHint={day.hasSnapshot ? "Change or delete it" : undefined}
    >
      <View className="rounded-control items-center justify-center" style={{ width: 44, height: 46, backgroundColor: theme.alpha("primary", 0.1) }}>
        <Text className="text-heading font-bold" style={{ color: theme.primary, lineHeight: 22 }}>{Number(day.date.slice(8, 10))}</Text>
        <Text className="text-label font-semibold uppercase" style={{ color: theme.primary }}>{MONTHS[Number(day.date.slice(5, 7)) - 1]}</Text>
      </View>
      <View className="flex-1" style={{ minWidth: 0, gap: 2 }}>
        <View className="flex-row items-baseline justify-between" style={{ gap: 8 }}>
          <Text className="text-body font-bold text-foreground shrink" style={TABULAR} numberOfLines={1}>{title}</Text>
          {moved ? <Text className="text-body font-semibold" style={[TABULAR, { color }]}>{signedAmount(day.gain)}</Text> : null}
        </View>
        {subtitle || (moved && day.gainPct != null) ? (
          <View className="flex-row items-baseline justify-between" style={{ gap: 8 }}>
            <Text className="text-meta text-muted-foreground shrink" style={TABULAR} numberOfLines={1}>{subtitle}</Text>
            {moved && day.gainPct != null ? (
              <Text className="text-label" style={[TABULAR, { color }]}>{`${day.gain > 0 ? "+" : "−"}${Math.abs(day.gainPct).toFixed(1)}%`}</Text>
            ) : null}
          </View>
        ) : null}
        {entries.map((e) => (
          <View key={e.id} className="flex-row items-baseline justify-between" style={{ gap: 8 }}>
            <Text className="text-meta text-muted-foreground shrink" numberOfLines={1}>{e.text}</Text>
            <Text className="text-meta font-semibold text-foreground" style={TABULAR}>{e.amount}</Text>
          </View>
        ))}
      </View>
    </Pressable>
  );
}
