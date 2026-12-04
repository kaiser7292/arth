import { Stack, useLocalSearchParams } from "expo-router";
import { useCallback, useState } from "react";
import { ScrollView } from "react-native";

import { QUARTERS } from "@/components/demat/DematParts";
import { SalesList } from "@/components/demat/SalesList";
import { SegmentedControl } from "@/components/motion";
import { Button, Input, ScreenContainer, Text } from "@/components/ui";
import { LoadFailedBanner } from "@/components/ui/ListToolbar";
import { Sheet } from "@/components/ui/Sheet";
import { useDataRefresh } from "@/hooks/use-data-refresh";
import { useTheme } from "@/hooks/use-theme";
import { quarterOf } from "@/services/broker-history/compute";
import { getAccountHistory, type HistorySale } from "@/services/broker-history/history";
import { correctGain } from "@/services/broker-history/store";
import type { AssetClass } from "@/services/broker-history/types";

const CLASSES: { value: Exclude<AssetClass, "crypto">; label: string }[] = [
  { value: "equity", label: "Shares" },
  { value: "debt", label: "Bond or other" },
  { value: "gold", label: "Gold, silver" },
];
const isCapitalGain = (s: HistorySale) => s.category === "short_term" || s.category === "long_term";

/** Each sale in a period, or just those needing a check. A sale from a report can be corrected. */
export default function DematGainsScreen() {
  const { accountId, fy, quarter, check } = useLocalSearchParams<{ accountId: string; fy: string; quarter?: string; check?: string }>();
  const theme = useTheme();
  const [sales, setSales] = useState<HistorySale[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [editing, setEditing] = useState<HistorySale | null>(null);
  const [cost, setCost] = useState("");
  const [saveFailed, setSaveFailed] = useState(false);
  const [assetClass, setAssetClass] = useState<Exclude<AssetClass, "crypto">>("equity");

  const load = useCallback(async () => {
    try {
      const h = await getAccountHistory(accountId, Number(fy));
      setSales(
        h.sales.filter((s) => {
          if (check) return !!s.checkReason;
          return quarter ? quarterOf(s.sellDate) === Number(quarter) : true;
        }),
      );
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [accountId, fy, quarter, check]);
  useDataRefresh(load);

  const open = (s: HistorySale) => {
    setCost(s.buyValue > 0 ? String(s.buyValue) : "");
    setAssetClass(s.assetClass === "crypto" ? "equity" : s.assetClass);
    setSaveFailed(false);
    setEditing(s);
  };

  const save = async () => {
    if (!editing?.id) return;
    const parsed = parseFloat(cost.replace(/,/g, ""));
    setSaveFailed(false);
    try {
      await correctGain(editing.id, {
        ...(Number.isFinite(parsed) && parsed >= 0 && parsed !== editing.buyValue ? { cost: parsed } : {}),
        ...(isCapitalGain(editing) && assetClass !== editing.assetClass ? { assetClass } : {}),
        ...(isCapitalGain(editing) && editing.checkReason && !/₹0 cost/.test(editing.checkReason) ? { assetClass } : {}),
      });
      setEditing(null);
    } catch {
      setSaveFailed(true);
    }
  };

  const inQuarter = QUARTERS.find((x) => String(x.q) === quarter);
  // January to March falls in the financial year's second calendar year.
  const title = check ? "Sales to check" : inQuarter ? `${inQuarter.label} ${Number(fy) + (inQuarter.q === 4 ? 1 : 0)}` : "Sales";

  return (
    <ScreenContainer padTop={false}>
      <Stack.Screen options={{ title }} />
      {failed && <LoadFailedBanner onRetry={() => void load()} />}
      <ScrollView contentContainerStyle={{ paddingBottom: 40 }}>
        {sales?.length === 0 && !failed ? (
          <Text className="text-body text-muted-foreground text-center mt-10">
            {check ? "Nothing left to check." : "No sales in this period."}
          </Text>
        ) : null}
        {sales ? <SalesList sales={sales} onOpen={open} /> : null}
      </ScrollView>

      {/* A full-screen page, as it's typed into. */}
      <Sheet visible={editing !== null} onClose={() => setEditing(null)} page title={editing?.symbol}>
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, paddingBottom: 32 }} keyboardShouldPersistTaps="handled">
          {editing?.checkReason ? <Text className="text-meta mb-4" style={{ color: theme.warning }}>{editing.checkReason}</Text> : null}
          <Input label="What it cost you" value={cost} onChangeText={setCost} keyboardType="numeric" formula placeholder="0" containerClassName="mb-4" />
          {editing && isCapitalGain(editing) ? (
            <>
              <Text className="text-meta text-muted-foreground mb-1">Taxed as</Text>
              <SegmentedControl accessibilityLabel="Taxed as" options={CLASSES} value={assetClass} onChange={setAssetClass} className="mb-4" />
            </>
          ) : null}
          {saveFailed ? <Text className="text-meta mb-3" style={{ color: theme.danger }}>Couldn&apos;t save. Try again.</Text> : null}
          <Button title="Save" onPress={() => void save()} />
        </ScrollView>
      </Sheet>
    </ScreenContainer>
  );
}
