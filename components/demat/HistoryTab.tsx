import Ionicons from "@expo/vector-icons/Ionicons";
import { useRouter } from "expo-router";
import { useCallback, useRef, useState } from "react";
import { View } from "react-native";

import { Button, Text } from "@/components/ui";
import { LoadFailedBanner } from "@/components/ui/ListToolbar";
import { useDataRefresh } from "@/hooks/use-data-refresh";
import { useTheme } from "@/hooks/use-theme";
import { quarterOf } from "@/services/broker-history/compute";
import { fyOf, getAccountHistory, type AccountHistory, type CaptureStatus } from "@/services/broker-history/history";
import { formatClockTime, formatDisplayDate } from "@/utils/date";
import { formatAmount } from "@/utils/format";
import { todayIso } from "@/utils/local-date";
import { FigureRow, FlatGroup, FyStepper, GroupNote, MoneyQuarters, QUARTERS_DESC, signedAmount, useGainColor, useGainTag } from "./DematParts";

/** The demat page's History: what was saved, gains period by period, and money in and out. */
export function HistoryTab({ accountId }: { accountId: string }) {
  const router = useRouter();
  const currentFy = fyOf(todayIso());
  const [fy, setFy] = useState(currentFy);
  const [history, setHistory] = useState<AccountHistory | null>(null);
  const [failed, setFailed] = useState(false);

  // Stepping through years quickly: only the last one asked for is shown.
  const request = useRef(0);
  const load = useCallback(async () => {
    const mine = ++request.current;
    try {
      const next = await getAccountHistory(accountId, fy);
      if (mine !== request.current) return;
      setHistory(next);
      setFailed(false);
    } catch {
      if (mine === request.current) setFailed(true);
    }
  }, [accountId, fy]);
  useDataRefresh(load);

  if (failed) return <LoadFailedBanner onRetry={load} />;
  if (!history) return null;
  return (
    <HistoryView
      history={history}
      // The year the figures are for, until the next one is ready.
      fy={history.fy}
      currentFy={currentFy}
      onFy={setFy}
      onSales={(params) => router.push({ pathname: "/demat/gains", params: { accountId, fy: String(history.fy), ...params } })}
      onImport={() => router.push({ pathname: "/demat/import", params: { accountId } })}
    />
  );
}

export function HistoryView({
  history,
  fy,
  currentFy,
  onFy,
  onSales,
  onImport,
}: {
  history: AccountHistory;
  fy: number;
  currentFy: number;
  onFy: (fy: number) => void;
  onSales: (params: { quarter?: string; check?: string }) => void;
  onImport: () => void;
}) {
  const theme = useTheme();
  const gainColor = useGainColor();
  const gainTag = useGainTag();
  const [folded, setFolded] = useState<Record<string, boolean>>({});

  const { totals, money, mutualFunds, source, needsCheck, unmatched } = history;
  const nothing = source === "none" && !money.hasRecords && mutualFunds.bought === 0 && mutualFunds.sold === 0 && history.captures.length === 0;
  const from = source === "report" ? "From broker report" : "Calculated";
  const kinds = [
    { title: "Short-term", value: totals.shortTerm },
    { title: "Long-term", value: totals.longTerm },
    { title: "Crypto", value: totals.crypto },
    { title: "Intraday and F&O", value: totals.otherIncome },
  ].filter((k) => k.value !== 0);
  const group = (id: string) => ({ id: `hist-${id}`, open: !folded[id], onToggle: () => setFolded((f) => ({ ...f, [id]: !f[id] })) });
  const note = [
    history.gainsBasis,
    history.chargesTotal ? `Charges ${formatAmount(history.chargesTotal)}.` : null,
    history.coveredUntil && source === "calculated" ? `Report covers up to ${formatDisplayDate(history.coveredUntil)}, the rest is calculated.` : null,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <View>
      {history.captures.map((c) => (
        <CaptureLine key={c.broker} capture={c} named={history.captures.length > 1} />
      ))}
      <FyStepper fy={fy} currentFy={currentFy} onChange={onFy} />

      {nothing ? (
        <View className="items-center px-8 py-8">
          <Text className="text-body font-semibold text-foreground">No records for this year</Text>
          <Text className="text-meta text-muted-foreground text-center mt-1">
            Upload your broker&apos;s past reports to see gains and money moved, period by period.
          </Text>
        </View>
      ) : (
        <>
          {source !== "none" && (
            <>
              <FlatGroup {...group("gains")} label="Gains" tag={gainTag(kinds.reduce((sum, k) => sum + k.value, 0))}>
                {needsCheck > 0 && (
                  <FigureRow
                    title={`${needsCheck} ${needsCheck === 1 ? "sale needs" : "sales need"} your check`}
                    titleColor={theme.warning}
                    onPress={() => onSales({ check: "1" })}
                  />
                )}
                {QUARTERS_DESC.filter(({ q }) => history.sales.some((s) => quarterOf(s.sellDate) === q)).map(({ q, label }) => (
                  <FigureRow
                    key={q}
                    title={label}
                    value={signedAmount(history.byQuarter[q])}
                    valueColor={gainColor(history.byQuarter[q])}
                    onPress={() => onSales({ quarter: String(q) })}
                  />
                ))}
                {kinds.map((k) => (
                  <FigureRow key={k.title} title={k.title} subtitle={from} value={signedAmount(k.value)} valueColor={gainColor(k.value)} />
                ))}
              </FlatGroup>
              {unmatched.length > 0 && (
                <GroupNote warn>
                  {unmatched.length === 1
                    ? "1 sale has no buy on record, so isn't counted. Upload the Tax P&L to include it."
                    : `${unmatched.length} sales have no buy on record, so aren't counted. Upload the Tax P&L to include them.`}
                </GroupNote>
              )}
              {note ? <GroupNote>{note}</GroupNote> : null}
            </>
          )}

          {money.hasRecords && (
            <>
              <FlatGroup {...group("money")} label="Money in and out" inflow={money.added} outflow={money.withdrawn}>
                <MoneyQuarters byQuarter={money.byQuarter} />
              </FlatGroup>
              <GroupNote>
                {money.fromStatement
                  ? "From your broker's statement, and transfers Arth detected for any period it doesn't cover."
                  : "From the transfers Arth detected for this account."}
              </GroupNote>
              {money.unmatched > 0 && (
                <GroupNote warn>
                  {money.unmatched === 1 ? "1 entry doesn't match your transfers in Arth." : `${money.unmatched} entries don't match your transfers in Arth.`}
                </GroupNote>
              )}
            </>
          )}

          {mutualFunds.bought + mutualFunds.sold > 0 && (
            <>
              <FlatGroup {...group("funds")} label="Mutual funds">
                {mutualFunds.bought > 0 && <FigureRow title="Bought" value={formatAmount(mutualFunds.bought)} />}
                {mutualFunds.sold > 0 && <FigureRow title="Sold" value={formatAmount(mutualFunds.sold)} />}
              </FlatGroup>
              <GroupNote>Paid from your bank, so not in the money added above.</GroupNote>
            </>
          )}
        </>
      )}

      <View className="px-4 pt-5">
        <Button title="Upload historic records" variant="outline" onPress={onImport} />
        <Text className="text-meta text-muted-foreground text-center mt-2.5">
          What Arth saved and detected stays. A report overwrites it only for the period it covers.
        </Text>
      </View>
    </View>
  );
}

/** One broker's daily saving of trades: a slim line, with anything that needs a look under it. */
function CaptureLine({ capture, named }: { capture: CaptureStatus; named: boolean }) {
  const theme = useTheme();
  const at = new Date(capture.lastCapturedAt);
  const time = Number.isNaN(at.getTime()) ? "" : `, ${formatClockTime(at)}`;
  const { missingDays, differences, savedToday } = capture;
  const issues = [
    missingDays.length > 0 ? `${missingDays.length} ${missingDays.length === 1 ? "day" : "days"} may be missing` : null,
    differences.length > 0 ? `${differences.length} holding${differences.length === 1 ? "" : "s"} changed outside your trades` : null,
  ].filter(Boolean);
  return (
    <View className="px-4 py-2.5 border-b border-border">
      <View className="flex-row items-center" style={{ gap: 8 }}>
        <Ionicons name={savedToday ? "checkmark" : "alert-circle-outline"} size={16} color={savedToday ? theme.success : theme.warning} />
        <Text className="text-meta text-muted-foreground flex-1" style={savedToday ? undefined : { color: theme.warning }}>
          {named ? `${capture.brokerName}: ` : ""}
          {savedToday ? `Trades saved today${time}` : "Trades not saved today"}
        </Text>
        <Text className="text-meta text-muted-foreground">since {formatDisplayDate(capture.firstDate)}</Text>
      </View>
      {issues.length > 0 ? (
        <Text className="text-meta mt-0.5" style={{ color: theme.warning, marginLeft: 24 }}>{issues.join(", ")}</Text>
      ) : null}
    </View>
  );
}
