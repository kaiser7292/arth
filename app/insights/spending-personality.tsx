import { useCallback, useState } from "react";
import { ScrollView, View } from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Card, EmptyState, LoadingState, ScreenContainer, SectionHeader, Text } from "@/components/ui";
import { LoadFailedBanner } from "@/components/ui/ListToolbar";
import { DEFAULT_USER_ID } from "@/constants/app";
import { useDataRefresh } from "@/hooks/use-data-refresh";
import { useTheme } from "@/hooks/use-theme";
import {
  generateSpendingPersonalityReport,
  type SpendingPersonalityReport,
} from "@/services/reports/spending-personality-report";
import { formatMonthLabel } from "@/utils/date";
import { formatAmount } from "@/utils/format";
import { logger } from "@/utils/logger";

/**
 * Spending personality as a report of its own (owner, Dec 2026). The same numbers were only a
 * slide inside Year in review; this page shows the type (Weekend Warrior, Foodie…) and what it's
 * based on: weekday vs weekend, the day pattern, top categories and merchants, consistency.
 */
export default function SpendingPersonalityScreen() {
  const theme = useTheme();
  const [report, setReport] = useState<SpendingPersonalityReport | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    try {
      setReport(await generateSpendingPersonalityReport(DEFAULT_USER_ID));
      setFailed(false);
    } catch (e) {
      logger.warn("Spending personality: load failed", e);
      setFailed(true);
    }
  }, []);
  useDataRefresh(load);

  if (!report) {
    return (
      <ScreenContainer padTop={false}>
        {failed ? <LoadFailedBanner onRetry={load} /> : <LoadingState message="Reading your spending..." icon="happy-outline" />}
      </ScreenContainer>
    );
  }

  // Under two months the report is a placeholder (no day pattern, no consistency): say so instead.
  if (report.monthsAnalyzed < 2 || !report.mostExpensiveDay) {
    return (
      <ScreenContainer padTop={false}>
        <EmptyState
          icon="happy-outline"
          title="Not enough spending yet"
          subtitle="Your spending personality shows up once there are two months of spending to read."
        />
      </ScreenContainer>
    );
  }

  const a = report.archetype;
  const maxDay = Math.max(1, ...report.dayOfWeekPattern.map((d) => d.avgSpend));
  const sentimentColor = (s: "positive" | "neutral" | "warning") =>
    s === "positive" ? theme.success : s === "warning" ? theme.warning : theme.primary;

  return (
    <ScreenContainer padTop={false}>
      {failed && <LoadFailedBanner onRetry={load} />}
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 48 }} showsVerticalScrollIndicator={false}>
        {/* The type */}
        <Card className="items-center py-6">
          <Text style={{ fontSize: 52, lineHeight: 62 }}>{a.emoji}</Text>
          <Text className="text-title font-bold text-foreground mt-2 text-center">{a.name}</Text>
          <Text className="text-meta text-muted-foreground mt-1.5 text-center px-2">{a.description}</Text>
          {a.traits.length > 0 && (
            <View className="flex-row flex-wrap justify-center mt-4" style={{ gap: 8 }}>
              {a.traits.slice(0, 4).map((t) => (
                <View key={t} className="rounded-pill px-3 py-1" style={{ backgroundColor: theme.alpha("primary", 0.1) }}>
                  <Text className="text-label font-semibold" style={{ color: theme.primary }}>{t}</Text>
                </View>
              ))}
            </View>
          )}
          <Text className="text-label text-muted-foreground mt-4">
            Based on the last {report.monthsAnalyzed} {report.monthsAnalyzed === 1 ? "month" : "months"} of spending
          </Text>
        </Card>

        {/* Weekday vs weekend */}
        <View className="mt-5">
          <SectionHeader title="Weekdays and weekends" />
          <View className="flex-row" style={{ gap: 12 }}>
            <Stat label="Weekday, per day" value={formatAmount(report.weekdayAvgDaily)} />
            <Stat
              label="Weekend, per day"
              value={formatAmount(report.weekendAvgDaily)}
              note={report.weekendMultiple > 0 ? `${report.weekendMultiple.toFixed(1)}× weekdays` : undefined}
              noteColor={report.weekendMultiple > 1.3 ? theme.warning : theme.mutedForeground}
            />
          </View>
        </View>

        {/* Day pattern */}
        {report.dayOfWeekPattern.length > 0 && (
          <View className="mt-5">
            <SectionHeader title="By day of the week" />
            <Card>
              {report.dayOfWeekPattern.map((d, i) => {
                const top = d.day === report.mostExpensiveDay;
                return (
                  <View key={d.day} className={`flex-row items-center${i > 0 ? " mt-2.5" : ""}`}>
                    <Text className="text-label text-muted-foreground" style={{ width: 40 }} numberOfLines={1}>
                      {d.day.slice(0, 3)}
                    </Text>
                    <View className="flex-1 h-2 rounded-full mx-2" style={{ backgroundColor: theme.alpha("foreground", 0.06) }}>
                      <View
                        className="h-2 rounded-full"
                        style={{ width: `${Math.max(2, (d.avgSpend / maxDay) * 100)}%`, backgroundColor: top ? theme.warning : theme.primary }}
                      />
                    </View>
                    <Text className="text-label text-foreground text-right" style={{ width: 84 }} numberOfLines={1}>
                      {formatAmount(d.avgSpend)}
                    </Text>
                  </View>
                );
              })}
              <Text className="text-label text-muted-foreground mt-3">
                Average spend on each day. {report.mostExpensiveDay} costs the most, {report.cheapestDay} the least.
              </Text>
            </Card>
          </View>
        )}

        {/* Top categories */}
        {report.topCategories.length > 0 && (
          <View className="mt-5">
            <SectionHeader title="Where most of it goes" />
            <Card>
              {report.topCategories.slice(0, 5).map((c, i) => (
                <Row
                  key={c.categoryId}
                  first={i === 0}
                  title={c.categoryName}
                  detail={`${Math.round(c.percentage)}% · ${formatAmount(c.avgMonthly)} a month${c.trend === "rising" ? " · rising" : c.trend === "falling" ? " · falling" : ""}`}
                  value={formatAmount(c.totalSpent)}
                />
              ))}
            </Card>
          </View>
        )}

        {/* Top merchants */}
        {report.topMerchants.length > 0 && (
          <View className="mt-5">
            <SectionHeader title="Most visited" />
            <Card>
              {report.topMerchants.slice(0, 5).map((m, i) => (
                <Row
                  key={m.merchant}
                  first={i === 0}
                  title={m.merchant}
                  detail={`${m.transactionCount} ${m.transactionCount === 1 ? "time" : "times"} · ${formatAmount(m.avgTransaction)} each`}
                  value={formatAmount(m.totalSpent)}
                />
              ))}
            </Card>
          </View>
        )}

        {/* Consistency */}
        <View className="mt-5">
          <SectionHeader title="Month to month" />
          <Card>
            <View className="flex-row items-center justify-between">
              <Text className="text-body font-semibold text-foreground">{report.consistencyLabel}</Text>
              <Text className="text-body font-bold" style={{ color: theme.primary }}>{Math.round(report.consistencyScore)}/100</Text>
            </View>
            <Text className="text-label text-muted-foreground mt-1">
              About {formatAmount(report.monthlyAvg)} a month.
              {report.monthlyPattern.length > 1 && report.highestSpendMonth.month
                ? ` Highest ${formatMonthLabel(report.highestSpendMonth.month)} (${formatAmount(report.highestSpendMonth.total)}), lowest ${formatMonthLabel(report.lowestSpendMonth.month)} (${formatAmount(report.lowestSpendMonth.total)}).`
                : ""}
            </Text>
          </Card>
        </View>

        {/* Observations */}
        {report.insights.length > 0 && (
          <View className="mt-5">
            <SectionHeader title="What stands out" />
            <Card>
              {report.insights.map((ins, i) => (
                <View key={ins.title} className={`flex-row items-start${i > 0 ? " mt-3 pt-3 border-t border-border" : ""}`}>
                  <Ionicons
                    name={(ins.icon in Ionicons.glyphMap ? ins.icon : "ellipse-outline") as keyof typeof Ionicons.glyphMap}
                    size={16}
                    color={sentimentColor(ins.sentiment)}
                    style={{ marginTop: 2 }}
                  />
                  <View className="flex-1 ml-2.5">
                    <Text className="text-meta font-semibold text-foreground">{ins.title}</Text>
                    <Text className="text-label text-muted-foreground mt-0.5">{ins.detail}</Text>
                  </View>
                </View>
              ))}
            </Card>
          </View>
        )}
      </ScrollView>
    </ScreenContainer>
  );
}

function Stat({ label, value, note, noteColor }: { label: string; value: string; note?: string; noteColor?: string }) {
  return (
    <Card className="flex-1">
      <Text className="text-label text-muted-foreground" numberOfLines={1}>{label}</Text>
      <Text className="text-body font-bold text-foreground mt-1" numberOfLines={1}>{value}</Text>
      {note ? (
        <Text className="text-label mt-0.5" style={{ color: noteColor }} numberOfLines={1}>{note}</Text>
      ) : null}
    </Card>
  );
}

function Row({ title, detail, value, first }: { title: string; detail: string; value: string; first: boolean }) {
  return (
    <View className={`flex-row items-center${first ? "" : " mt-3 pt-3 border-t border-border"}`}>
      <View className="flex-1 mr-3">
        <Text className="text-meta font-semibold text-foreground" numberOfLines={1}>{title}</Text>
        <Text className="text-label text-muted-foreground mt-0.5" numberOfLines={1}>{detail}</Text>
      </View>
      <Text className="text-meta font-semibold text-foreground" numberOfLines={1}>{value}</Text>
    </View>
  );
}
