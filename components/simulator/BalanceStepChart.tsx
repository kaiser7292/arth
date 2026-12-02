import { memo, useState } from "react";
import { View, type LayoutChangeEvent } from "react-native";
import Svg, { Circle, Line, Path } from "react-native-svg";
import { Text } from "@/components/ui";
import { useTheme } from "@/hooks/use-theme";
import type { BalanceSnapshot } from "@/services/simulator-engine";

const HEIGHT = 72;
const PAD = 6;

function dayIndex(iso: string): number {
  const [y, m, d] = iso.split("-").map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / 86_400_000);
}

function shortDate(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

/**
 * Projected balance from today to the end date as a step line: flat between planned entries, a
 * step at each one. The lowest point gets a dot, red when it is below zero. Reads the engine's
 * trajectory as is, so it can never disagree with the numbers above it.
 */
export const BalanceStepChart = memo(function BalanceStepChart({
  trajectory,
  offset = 0,
}: {
  trajectory: BalanceSnapshot[];
  /** Added to every point (hisaab amounts the scenario counts in). */
  offset?: number;
}) {
  const theme = useTheme();
  const [width, setWidth] = useState(0);
  if (trajectory.length < 2) return null;

  const first = dayIndex(trajectory[0].date);
  const last = Math.max(first + 1, dayIndex(trajectory[trajectory.length - 1].date));
  const values = trajectory.map((t) => t.netWorth + offset);
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const span = hi - lo || 1;

  const x = (iso: string) => PAD + ((dayIndex(iso) - first) / (last - first)) * (width - PAD * 2);
  const y = (v: number) => PAD + (1 - (v - lo) / span) * (HEIGHT - PAD * 2);

  let d = `M ${x(trajectory[0].date)} ${y(values[0])}`;
  for (let i = 1; i < trajectory.length; i++) {
    d += ` H ${x(trajectory[i].date)} V ${y(values[i])}`;
  }

  let lowIdx = 0;
  values.forEach((v, i) => {
    if (v < values[lowIdx]) lowIdx = i;
  });
  const lowColor = values[lowIdx] < 0 ? theme.danger : theme.warning;
  const showLow = lowIdx > 0 && values[lowIdx] < values[0];

  return (
    <View onLayout={(e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width)} accessible={false}>
      {width > 0 && (
        <Svg width={width} height={HEIGHT}>
          {lo < 0 && (
            <Line x1={PAD} x2={width - PAD} y1={y(0)} y2={y(0)} stroke={theme.danger} strokeOpacity={0.4} strokeDasharray="4 4" />
          )}
          <Path d={d} stroke={theme.primary} strokeWidth={2} fill="none" />
          {showLow && <Circle cx={x(trajectory[lowIdx].date)} cy={y(values[lowIdx])} r={4} fill={lowColor} />}
        </Svg>
      )}
      <View className="flex-row justify-between mt-1">
        <Text className="text-label text-muted-foreground">Today</Text>
        <Text className="text-label text-muted-foreground">{shortDate(trajectory[trajectory.length - 1].date)}</Text>
      </View>
    </View>
  );
});
