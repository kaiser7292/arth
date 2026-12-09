import { View } from "react-native";
import { Card, Text } from "@/components/ui";
import { formatAmount } from "@/utils/format";
import { TABULAR } from "./DematParts";

export type AccountTab = "snapshot" | "holding" | "history";

/**
 * The account's pages, in order. Holdings lead when the broker has synced some: that's the live
 * picture. Without them the Holdings page is only a "link a broker" prompt, so Snapshot leads.
 */
export function accountTabs(hasHoldings: boolean): { value: AccountTab; label: string }[] {
  const snapshot = { value: "snapshot" as const, label: "Snapshot" };
  const holding = { value: "holding" as const, label: "Holdings" };
  const history = { value: "history" as const, label: "History" };
  return hasHoldings ? [holding, snapshot, history] : [snapshot, holding, history];
}

/** The top of a demat account's page: one card of what it's worth, what that's made of, and when. */
export function AccountTop({
  holdings,
  cash,
  asOf,
  name,
}: {
  holdings: number | null;
  cash: number | null;
  asOf: string | null;
  /** The account's own name, now that the screen's title just says Demat. */
  name?: string;
}) {
  const parts = [
    holdings != null ? { label: "Holdings", value: holdings } : null,
    cash != null ? { label: "Cash", value: cash } : null,
  ].filter((p): p is { label: string; value: number } => p != null);
  return (
    <Card className="mx-4 mt-2 mb-3">
      <Text className="text-label font-semibold uppercase tracking-wider text-muted-foreground" numberOfLines={1}>
        {name ? `${name} · total value` : "Total value"}
      </Text>
      <Text className="text-display font-bold text-foreground mt-1" style={TABULAR} numberOfLines={1} adjustsFontSizeToFit>
        {parts.length > 0 ? formatAmount((holdings ?? 0) + (cash ?? 0)) : "—"}
      </Text>
      {/* What it's made of, side by side: money in and out is on Snapshot and History. */}
      {parts.length > 0 ? (
        <View className="flex-row mt-3" style={{ gap: 24 }}>
          {parts.map((p) => (
            <View key={p.label} className="shrink">
              <Text className="text-meta text-muted-foreground">{p.label}</Text>
              <Text className="text-body font-semibold text-foreground" style={TABULAR} numberOfLines={1} adjustsFontSizeToFit>
                {formatAmount(p.value)}
              </Text>
            </View>
          ))}
        </View>
      ) : null}
      <Text className="text-meta text-muted-foreground mt-2">{asOf ? `As of ${asOf}` : "No snapshot yet"}</Text>
    </Card>
  );
}
