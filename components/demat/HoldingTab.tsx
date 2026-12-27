import { useState } from "react";
import { Pressable, View } from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import { useRouter } from "expo-router";
import { PortfolioNoMatches, PortfolioSearchSort, usePortfolioView } from "@/components/portfolio/PortfolioList";
import { Card, Chip, Text } from "@/components/ui";
import { useTheme } from "@/hooks/use-theme";
import { brokerScreens, type AccountHoldings } from "@/services/demat-holdings";
import type { PortfolioRow } from "@/services/portfolio-rows";
import { formatClockTime, formatDisplayDate } from "@/utils/date";
import { formatAmount } from "@/utils/format";
import { TABULAR, signedAmount, useGainColor } from "./DematParts";

type Kind = "all" | "stocks" | "funds";
const KIND_LABEL: Record<Kind, string> = { all: "All", stocks: "Stocks", funds: "Funds" };

function syncedAt(iso: string | null): string {
  const d = iso ? new Date(iso) : null;
  if (!d || isNaN(d.getTime())) return "";
  const today = new Date().toDateString() === d.toDateString();
  return today ? formatClockTime(d) : `${formatDisplayDate(d)}, ${formatClockTime(d)}`;
}

const signedPct = (pct: number) => `${pct > 0 ? "+" : pct < 0 ? "−" : ""}${Math.abs(pct).toFixed(1)}%`;

/** What today's move was worth, from each row's value and its % change today. */
function todayChange(rows: PortfolioRow[]): { amount: number; pct: number; partial: boolean } | null {
  let amount = 0;
  let before = 0;
  let any = false;
  let partial = false;
  for (const r of rows) {
    const p = r.dayChangePct;
    // Funds come with no day change: left out, and the line says it covers shares only.
    if (p == null || r.value == null || p <= -100) {
      // Only a fund left out makes it "shares": a share the broker sent no change for is just skipped.
      if (r.fund) partial = true;
      continue;
    }
    const prev = r.value / (1 + p / 100);
    amount += r.value - prev;
    before += prev;
    any = true;
  }
  return any && before > 0 ? { amount, pct: (amount / before) * 100, partial } : null;
}

/** What the linked broker held at its last sync: one card of totals, then a three-line row each. */
export function HoldingTab({ holdings }: { holdings: AccountHoldings[] }) {
  const theme = useTheme();
  const router = useRouter();
  const gainColor = useGainColor();
  const { query, setQuery, sort, chooseSort, view } = usePortfolioView("demat");
  const [kind, setKind] = useState<Kind>("all");

  if (holdings.length === 0) {
    return (
      <View className="items-center px-8 py-12">
        <Text className="text-body font-semibold text-foreground">No holdings for this account</Text>
        <Text className="text-meta text-muted-foreground text-center mt-1">Holdings come from your broker. Link one to see them here.</Text>
        <View className="flex-row flex-wrap justify-center mt-4" style={{ gap: 8 }}>
          {brokerScreens().map((b) => (
            <Chip key={b.broker} label={b.label} onPress={() => router.push(b.route)} />
          ))}
        </View>
      </View>
    );
  }

  const allRows = holdings.flatMap((h) => h.rows);
  // The switch only when there are both: an account of shares alone has nothing to switch.
  const mixed = allRows.some((r) => r.fund) && allRows.some((r) => !r.fund);
  const ofKind = (rows: PortfolioRow[]) => (!mixed || kind === "all" ? rows : rows.filter((r) => (kind === "funds" ? !!r.fund : !r.fund)));
  const shown = holdings.map((h) => ({ ...h, rows: view(ofKind(h.rows)) })).filter((h) => h.rows.length > 0);
  const several = holdings.length > 1;
  const only = several ? null : holdings[0];
  const onlySynced = only ? syncedAt(only.lastSynced) : "";

  return (
    <View style={{ paddingTop: 16 }}>
      {holdings.map((h) => {
        // Each broker's totals cover everything it holds, whatever the search or switch shows.
        const pnl = h.invested != null && h.invested > 0 ? h.current - h.invested : null;
        const today = todayChange(h.rows);
        return (
          <Card key={h.broker} className="mx-4 mb-3">
            {several ? (
              // Two brokers: each card carries its own sync time, so search has no sync button.
              <View className="flex-row items-center justify-between mb-2">
                <Text className="text-label font-semibold uppercase tracking-wider text-muted-foreground">{h.brokerLabel}</Text>
                <SyncLink holdings={h} />
              </View>
            ) : null}
            <View className="flex-row justify-between" style={{ gap: 12 }}>
              {h.invested != null ? (
                <View className="shrink">
                  <Text className="text-meta text-muted-foreground">Invested</Text>
                  <Text className="text-heading font-semibold text-foreground" style={TABULAR} numberOfLines={1} adjustsFontSizeToFit>{formatAmount(h.invested)}</Text>
                </View>
              ) : <View />}
              <View className="items-end shrink">
                <Text className="text-meta text-muted-foreground">Current</Text>
                <Text className="text-heading font-semibold text-foreground" style={TABULAR} numberOfLines={1} adjustsFontSizeToFit>{formatAmount(h.current)}</Text>
              </View>
            </View>
            {pnl != null || today ? <View className="border-t border-border my-3" /> : null}
            {pnl != null ? (
              <View className="flex-row items-center justify-between">
                <Text className="text-body text-muted-foreground">P&amp;L</Text>
                <View className="flex-row items-center" style={{ gap: 8 }}>
                  <Text className="text-heading font-bold" style={[TABULAR, { color: gainColor(pnl) }]}>{signedAmount(pnl)}</Text>
                  <View className="rounded-pill px-2 py-0.5" style={{ backgroundColor: pnl === 0 ? theme.alpha("foreground", 0.07) : theme.alpha(pnl < 0 ? "danger" : "success", 0.12) }}>
                    <Text className="text-label font-semibold" style={[TABULAR, { color: gainColor(pnl) }]}>{signedPct((pnl / (h.invested as number)) * 100)}</Text>
                  </View>
                </View>
              </View>
            ) : null}
            {today ? (
              <View className="flex-row items-center justify-between mt-2">
                <Text className="text-body text-muted-foreground">{today.partial ? "Today (shares)" : "Today"}</Text>
                <Text className="text-body font-semibold" style={[TABULAR, { color: gainColor(today.amount) }]}>
                  {`${signedAmount(today.amount)} (${signedPct(today.pct)})`}
                </Text>
              </View>
            ) : null}
          </Card>
        );
      })}

      <PortfolioSearchSort
        query={query}
        onQuery={setQuery}
        sort={sort}
        onSort={chooseSort}
        // When it last synced is on the card at the top of the screen, so this is only the button.
        sync={only ? { label: `Open ${only.brokerLabel} to sync${onlySynced ? `, last synced ${onlySynced}` : ""}`, onPress: () => router.push(only.route) } : undefined}
      />

      {/* Chips, not underlined words: right under the page tabs, those read as a second row of tabs. */}
      {mixed ? (
        <View className="flex-row items-center px-4 py-1 border-b border-border" style={{ gap: 8, minHeight: 44 }}>
          {(["all", "stocks", "funds"] as Kind[]).map((k) => (
            <Chip key={k} label={KIND_LABEL[k]} on={kind === k} onPress={() => setKind(k)} />
          ))}
        </View>
      ) : (
        <View className="border-b border-border pt-1" />
      )}

      {shown.length === 0 ? <PortfolioNoMatches query={query} /> : null}
      {shown.map((h) => (
        <View key={h.broker}>
          {several ? <Text className="text-label font-semibold uppercase tracking-wider text-muted-foreground px-4 pt-4 pb-1">{h.brokerLabel}</Text> : null}
          {h.rows.map((r) => (
            <HoldingRow key={r.key} row={r} />
          ))}
        </View>
      ))}
    </View>
  );
}

/** When the broker last synced; a tap opens its screen to sync. */
function SyncLink({ holdings: h }: { holdings: AccountHoldings }) {
  const theme = useTheme();
  const router = useRouter();
  return (
    <Pressable
      onPress={() => router.push(h.route)}
      className="flex-row items-center px-2"
      style={{ minHeight: 44, gap: 6 }}
      accessibilityRole="link"
      accessibilityLabel={`Open ${h.brokerLabel} to sync`}
    >
      <Ionicons name="sync-outline" size={15} color={theme.primary} />
      <Text className="text-meta text-muted-foreground" numberOfLines={1}>{syncedAt(h.lastSynced) || "Sync"}</Text>
    </Pressable>
  );
}

/** "INDIGOPNTS-EQ" reads as "INDIGOPNTS": the segment suffix says nothing to the owner. */
const cleanName = (title: string) => title.replace(/-(EQ|BE|BZ|SM|ST)$/i, "");

/**
 * Three lines, numbers on the right, as the owner's broker app lays them out:
 *   qty · avg              P&L %
 *   NAME                   P&L
 *   invested → current     LTP price (today %)
 */
function HoldingRow({ row }: { row: PortfolioRow }) {
  const theme = useTheme();
  const gainColor = useGainColor();
  const [qtyLine, priceLine = ""] = row.details;
  // A fund's NAV keeps its date ("NAV ₹123.45 · 4 Dec 2026"): an old NAV must not pass for today's.
  const price = row.fund ? priceLine : priceLine.split(" · ")[0];
  const day = row.dayChangePct;
  const pnl = row.pnl;
  return (
    <View className="px-4 py-3 border-b border-border" style={{ gap: 3 }}>
      <View className="flex-row justify-between" style={{ gap: 12 }}>
        <Text className="text-meta text-muted-foreground shrink" style={TABULAR} numberOfLines={1}>{qtyLine ?? ""}</Text>
        {pnl?.pct != null ? <Text className="text-meta" style={[TABULAR, { color: gainColor(pnl.amount) }]}>{signedPct(pnl.pct)}</Text> : null}
      </View>
      <View className="flex-row items-baseline justify-between" style={{ gap: 12 }}>
        <Text className="text-body font-semibold text-foreground shrink" numberOfLines={1}>{cleanName(row.title)}</Text>
        {pnl ? (
          <Text className="text-body font-semibold" style={[TABULAR, { color: gainColor(pnl.amount) }]}>{signedAmount(pnl.amount)}</Text>
        ) : row.value != null ? (
          <Text className="text-body font-semibold text-foreground" style={TABULAR}>{formatAmount(row.value)}</Text>
        ) : null}
      </View>
      <View className="flex-row justify-between" style={{ gap: 12 }}>
        <Text className="text-meta text-muted-foreground shrink" style={TABULAR} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>
          {row.invested != null && row.value != null ? (
            <>
              {`${formatAmount(row.invested)} → `}
              <Text className="text-meta text-foreground">{formatAmount(row.value)}</Text>
            </>
          ) : pnl && row.value != null ? (
            <Text className="text-meta text-foreground">{formatAmount(row.value)}</Text>
          ) : (
            ""
          )}
        </Text>
        {price || day != null ? (
          <Text className="text-meta text-muted-foreground text-right shrink" style={TABULAR} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>
            {price}
            {day != null ? (
              <Text className="text-meta" style={{ color: gainColor(day) }}>{`${price ? " " : ""}(${day > 0 ? "+" : day < 0 ? "−" : ""}${Math.abs(day).toFixed(2)}%)`}</Text>
            ) : null}
          </Text>
        ) : null}
      </View>
      {row.badge ? <View className="flex-row"><Chip variant="status" label={row.badge.label} tone={row.badge.tone} /></View> : null}
      {!pnl && row.note ? <Text className="text-meta" style={{ color: { success: theme.success, danger: theme.danger, warning: theme.warning, neutral: theme.mutedForeground }[row.note.tone] ?? theme.mutedForeground }}>{row.note.text}</Text> : null}
    </View>
  );
}
