import { useState } from "react";
import { Pressable, View } from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import { useRouter } from "expo-router";
import { PortfolioNoMatches, PortfolioSearchSort, usePortfolioView } from "@/components/portfolio/PortfolioList";
import { Chip, Text } from "@/components/ui";
import { useTheme } from "@/hooks/use-theme";
import { BROKER_SCREENS, type AccountHoldings } from "@/services/demat-holdings";
import type { PortfolioRow } from "@/services/portfolio-rows";
import { formatClockTime, formatDisplayDate } from "@/utils/date";
import { formatAmount, formatShortAmount } from "@/utils/format";
import { Figure, FlatGroup, GroupNote, TABULAR, signedAmount, useGainColor } from "./DematParts";

function syncedAt(iso: string | null): string {
  const d = iso ? new Date(iso) : null;
  return d && !isNaN(d.getTime()) ? `${formatDisplayDate(d)}, ${formatClockTime(d)}` : "";
}

const gainText = (amount: number, pct: number | null) => `${signedAmount(amount)}${pct != null ? ` (${Math.abs(pct).toFixed(1)}%)` : ""}`;

/** What the linked broker held at its last sync. */
export function HoldingTab({ holdings }: { holdings: AccountHoldings[] }) {
  const theme = useTheme();
  const router = useRouter();
  const gainColor = useGainColor();
  const { query, setQuery, sort, chooseSort, view } = usePortfolioView("demat");
  const [folded, setFolded] = useState<Record<string, boolean>>({});

  if (holdings.length === 0) {
    return (
      <View className="items-center px-8 py-12">
        <Text className="text-body font-semibold text-foreground">No holdings for this account</Text>
        <Text className="text-meta text-muted-foreground text-center mt-1">Holdings come from your broker. Link one to see them here.</Text>
        <View className="flex-row flex-wrap justify-center mt-4" style={{ gap: 8 }}>
          {BROKER_SCREENS.map((b) => (
            <Chip key={b.broker} label={b.label} onPress={() => router.push(b.route)} />
          ))}
        </View>
      </View>
    );
  }

  // Each broker's totals cover everything it holds, whatever the search shows.
  const searching = query.trim() !== "";
  const shown = holdings.map((h) => ({ ...h, rows: view(h.rows) })).filter((h) => h.rows.length > 0);
  return (
    <>
      <PortfolioSearchSort query={query} onQuery={setQuery} sort={sort} onSort={chooseSort} />
      {shown.length === 0 ? <PortfolioNoMatches query={query} /> : null}
      {shown.map((h) => {
        const open = searching || !folded[h.broker];
        const pnl = h.invested != null && h.invested > 0 ? h.current - h.invested : null;
        const at = syncedAt(h.lastSynced);
        return (
          <View key={h.broker}>
            <View className="flex-row items-center px-4 pt-1 pb-2.5" style={{ gap: 12 }}>
              {pnl != null ? (
                <>
                  <Figure label="Invested" value={formatAmount(h.invested as number)} />
                  <Figure label="Profit or loss" value={gainText(pnl, (pnl / (h.invested as number)) * 100)} color={gainColor(pnl)} />
                </>
              ) : (
                <Figure label="Worth" value={formatAmount(h.current)} />
              )}
              <Pressable
                onPress={() => router.push(h.route)}
                className="flex-row items-center rounded-pill border border-border px-3.5"
                style={{ minHeight: 44, gap: 6 }}
                accessibilityRole="link"
                accessibilityLabel={`Open ${h.brokerLabel} to sync`}
              >
                <Ionicons name="sync-outline" size={16} color={theme.primary} />
                <Text className="text-meta font-semibold" style={{ color: theme.primary }}>Sync</Text>
              </Pressable>
            </View>
            <FlatGroup
              id={`hold-${h.broker}`}
              label={holdings.length > 1 ? h.brokerLabel : "Holdings"}
              count={h.rows.length}
              // A search shows only some of them, so the total would belong to rows that aren't there.
              tag={searching ? null : { label: formatShortAmount(h.current) }}
              open={open}
              onToggle={() => setFolded((f) => ({ ...f, [h.broker]: !f[h.broker] }))}
            >
              {h.rows.map((r) => (
                <HoldingRow key={r.key} row={r} />
              ))}
            </FlatGroup>
            <GroupNote>{`From ${h.brokerLabel}${at ? `, ${at}` : ""}`}</GroupNote>
          </View>
        );
      })}
    </>
  );
}

function HoldingRow({ row }: { row: PortfolioRow }) {
  const theme = useTheme();
  const gainColor = useGainColor();
  const tones = { success: theme.success, danger: theme.danger, warning: theme.warning, neutral: theme.mutedForeground };
  const price = row.details.slice(1).join(" · ").replace(/^LTP /, "Price ");
  const day = row.dayChangePct;
  return (
    <View className="px-4 py-2.5 border-b border-border" style={{ gap: 2 }}>
      <View className="flex-row items-start justify-between" style={{ gap: 12 }}>
        <View className="flex-row items-center shrink" style={{ gap: 8, minWidth: 0 }}>
          <Text className="text-body font-semibold text-foreground shrink" numberOfLines={2}>{row.title}</Text>
          {row.badge ? <Chip variant="status" label={row.badge.label} tone={row.badge.tone} /> : null}
        </View>
        {row.value != null ? <Text className="text-body font-bold text-foreground" style={TABULAR}>{formatAmount(row.value)}</Text> : null}
      </View>
      <View className="flex-row items-baseline justify-between" style={{ gap: 12 }}>
        <Text className="text-meta text-muted-foreground shrink" style={TABULAR}>{row.details[0] ?? ""}</Text>
        {row.pnl ? (
          <Text className="text-meta font-semibold" style={[TABULAR, { color: gainColor(row.pnl.amount) }]}>{gainText(row.pnl.amount, row.pnl.pct)}</Text>
        ) : row.note ? (
          <Text className="text-meta" style={{ color: tones[row.note.tone] }}>{row.note.text}</Text>
        ) : null}
      </View>
      {price || day != null ? (
        <View className="flex-row items-baseline justify-between" style={{ gap: 12 }}>
          <Text className="text-meta text-muted-foreground shrink" style={TABULAR}>{price}</Text>
          {day != null ? (
            <Text className="text-meta text-muted-foreground" style={TABULAR}>
              {"today "}
              <Text className="text-meta" style={{ color: gainColor(day) }}>{`${day > 0 ? "+" : day < 0 ? "−" : ""}${Math.abs(day).toFixed(2)}%`}</Text>
            </Text>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
