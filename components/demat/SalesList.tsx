import { useState } from "react";
import { Pressable, View } from "react-native";
import { Text } from "@/components/ui";
import { useTheme } from "@/hooks/use-theme";
import type { HistorySale } from "@/services/broker-history/history";
import type { GainCategory } from "@/services/broker-history/types";
import { formatDisplayDate } from "@/utils/date";
import { formatAmount } from "@/utils/format";
import { FlatGroup, TABULAR, signedAmount, useGainColor, useGainTag } from "./DematParts";

/** In the order the groups are listed. */
const CATEGORIES: { key: GainCategory; label: string }[] = [
  { key: "long_term", label: "Long-term" },
  { key: "short_term", label: "Short-term" },
  { key: "intraday", label: "Intraday" },
  { key: "fno", label: "F&O" },
  { key: "currency", label: "Currency" },
  { key: "commodity", label: "Commodity" },
  { key: "buyback", label: "Buyback" },
  { key: "crypto", label: "Crypto" },
];

/** Sales grouped by how they're taxed, each group with its total. */
export function SalesList({ sales, onOpen }: { sales: HistorySale[]; onOpen: (sale: HistorySale) => void }) {
  const theme = useTheme();
  const gainColor = useGainColor();
  const gainTag = useGainTag();
  const [folded, setFolded] = useState<Record<string, boolean>>({});
  return (
    <>
      {CATEGORIES.map(({ key, label }) => {
        const rows = sales.filter((s) => s.category === key);
        if (rows.length === 0) return null;
        return (
          <FlatGroup
            key={key}
            id={`sales-${key}`}
            label={label}
            count={rows.length}
            tag={gainTag(rows.reduce((sum, s) => sum + s.taxable, 0))}
            open={!folded[key]}
            onToggle={() => setFolded((f) => ({ ...f, [key]: !f[key] }))}
          >
            {rows.map((s, i) => (
              <Pressable
                key={s.id ?? `${s.symbol}-${s.sellDate}-${i}`}
                onPress={() => onOpen(s)}
                // A calculated sale has no saved row to correct.
                disabled={!s.id}
                className="px-4 py-2.5 border-b border-border"
                style={{ gap: 2 }}
                accessibilityRole={s.id ? "button" : undefined}
                accessibilityHint={s.id ? "Correct its cost or how it's taxed" : undefined}
              >
                <View className="flex-row items-start justify-between" style={{ gap: 12 }}>
                  <Text className="text-body font-semibold text-foreground shrink" numberOfLines={2}>{s.symbol}</Text>
                  <Text className="text-body font-bold" style={[TABULAR, { color: gainColor(s.taxable) }]}>{signedAmount(s.taxable)}</Text>
                </View>
                <View className="flex-row items-baseline justify-between" style={{ gap: 12 }}>
                  <Text className="text-meta text-muted-foreground shrink" style={TABULAR}>
                    {s.quantity} sold{s.source === "calculated" ? " · Calculated" : ""}
                  </Text>
                  <Text className="text-meta text-muted-foreground" style={TABULAR}>{formatAmount(s.buyValue)} to {formatAmount(s.sellValue)}</Text>
                </View>
                <Text className="text-meta text-muted-foreground">
                  {s.buyDate ? `${formatDisplayDate(s.buyDate)} to ` : "Sold "}{formatDisplayDate(s.sellDate)}
                </Text>
                {s.checkReason ? (
                  <View className="self-start rounded-control px-2 py-1 mt-1" style={{ backgroundColor: theme.alpha("warning", 0.1) }}>
                    <Text className="text-label font-semibold" style={{ color: theme.warning }}>{s.checkReason}</Text>
                  </View>
                ) : null}
              </Pressable>
            ))}
          </FlatGroup>
        );
      })}
    </>
  );
}
