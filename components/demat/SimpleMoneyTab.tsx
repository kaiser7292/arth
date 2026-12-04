import { useCallback, useRef, useState } from "react";
import { View } from "react-native";

import { Text } from "@/components/ui";
import { LoadFailedBanner } from "@/components/ui/ListToolbar";
import { useDataRefresh } from "@/hooks/use-data-refresh";
import { fyOf, getDetectedMoney, type DetectedMoney } from "@/services/broker-history/history";
import { todayIso } from "@/utils/local-date";
import { FlatGroup, FyStepper, GroupNote, MoneyQuarters } from "./DematParts";

/** History with broker records off: money in and out from the transfers Arth detected, and nothing else. */
export function SimpleMoneyTab({ accountId }: { accountId: string }) {
  const currentFy = fyOf(todayIso());
  const [fy, setFy] = useState(currentFy);
  const [money, setMoney] = useState<(DetectedMoney & { fy: number }) | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(true);

  // Stepping through years quickly: only the last one asked for is shown.
  const request = useRef(0);
  const load = useCallback(async () => {
    const mine = ++request.current;
    try {
      const next = await getDetectedMoney(accountId, fy);
      if (mine !== request.current) return;
      setMoney({ ...next, fy });
      setFailed(false);
    } catch {
      if (mine === request.current) setFailed(true);
    }
  }, [accountId, fy]);
  useDataRefresh(load);

  if (failed) return <LoadFailedBanner onRetry={load} />;
  if (!money) return null;

  return (
    <View>
      <FyStepper fy={money.fy} currentFy={currentFy} onChange={setFy} />
      {money.count === 0 ? (
        <Text className="text-body text-muted-foreground text-center px-8 py-8">No transfers detected for this year.</Text>
      ) : (
        <>
          <FlatGroup id="simple-money" label="Money in and out" inflow={money.added} outflow={money.withdrawn} open={open} onToggle={() => setOpen(!open)}>
            <MoneyQuarters byQuarter={money.byQuarter} />
          </FlatGroup>
          <GroupNote>From the transfers Arth detected for this account.</GroupNote>
        </>
      )}
      <Text className="text-meta text-muted-foreground text-center px-8 pt-5">
        To upload past reports and see gains, turn on Broker historic records in Settings &gt; Customise Arth.
      </Text>
    </View>
  );
}
