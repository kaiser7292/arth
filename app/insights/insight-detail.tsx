import { useState, useCallback, useRef } from "react";
import { View, ScrollView, Pressable } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import Ionicons from "@expo/vector-icons/Ionicons";

import { Button, Card, LoadingState, ScreenContainer, SectionHeader, Text } from "@/components/ui";
import { getCategoryMonthBreakdown, getCategoryMonthlyTrend, type CategoryMonthGroup } from "@/services/expense-queries";
import { getBudget } from "@/services/budget";
import { ProgressBar } from "@/components/ui/ProgressBar";
import { DrillGroupRow } from "@/components/analytics/DrillGroupRow";
import { YoYComparisonRow } from "@/components/analytics/YoYComparisonRow";
import { useDataRefresh } from "@/hooks/use-data-refresh";
import { getInsightDrill, type InsightDetail, type InsightDrillGroup } from "@/services/insight-engine";

import { DEFAULT_USER_ID } from "@/constants/app";
import { formatAmount } from "@/utils/format";
import { useTheme } from "@/hooks/use-theme";
import { LoadFailedBanner } from "@/components/ui/ListToolbar";

const SEVERITY_ROLE = {
  celebrate: "success" as const,
  info: "primary" as const,
  warning: "warning" as const,
  critical: "danger" as const,
};

/** The small label over an insight's title: what kind of thing happened. */
const KIND: Record<string, { label: string; icon: keyof typeof Ionicons.glyphMap }> = {
  budget_breach: { label: "Over budget", icon: "alert-circle-outline" },
  lifestyle_creep: { label: "Spending is up", icon: "trending-up-outline" },
  savings_win: { label: "Spending is down", icon: "sparkles-outline" },
  micro_leaks: { label: "Small payments", icon: "water-outline" },
  category_spike: { label: "Spending is up", icon: "trending-up-outline" },
};

const monthShort = (month: string) => {
  const [y, m] = month.split("-").map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString("en-IN", { month: "short" });
};

const monthLong = (month: string) => {
  const [y, m] = month.split("-").map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString("en-IN", { month: "long", year: "numeric" });
};

/** Another month picked on the chart: its shops, total and that month's budget. */
interface MonthView {
  month: string;
  groups: CategoryMonthGroup[];
  total: number;
  count: number;
  budget: number | null;
}

export default function InsightDetailScreen() {
  const router = useRouter();
  // month: from "Your month in words" on a past month; without it, this month.
  const { insightId, month } = useLocalSearchParams<{ insightId: string; title: string; month?: string }>();
  
  const theme = useTheme();
  const [detail, setDetail] = useState<InsightDetail | null>(null);
  // Six months of the insight's category, oldest first: the chart, each bar opening that month.
  const [trend, setTrend] = useState<{ month: string; total: number }[]>([]);
  const [loading, setLoading] = useState(true);
  // A month tapped on the chart other than the insight's own: the page below shows that month.
  const [selected, setSelected] = useState<string | null>(null);
  const [view, setView] = useState<MonthView | null>(null);
  const viewRequest = useRef(0);

  const loadMonth = useCallback(async (catId: string, m: string) => {
    const req = ++viewRequest.current;
    try {
      const [breakdown, budget] = await Promise.all([
        getCategoryMonthBreakdown(DEFAULT_USER_ID, catId, m),
        getBudget(DEFAULT_USER_ID, catId, m).catch(() => null),
      ]);
      if (req === viewRequest.current) setView({ month: m, ...breakdown, budget: budget?.amount ?? null });
    } catch {
      if (req === viewRequest.current) setView({ month: m, groups: [], total: 0, count: 0, budget: null });
    }
  }, []);

  const [loadFailed, setLoadFailed] = useState(false);
  const loadData = useCallback(async () => {
    if (!insightId) return;
    try {
      const data = await getInsightDrill(DEFAULT_USER_ID, insightId, month || undefined);
      setDetail(data);
      const catId = data?.insight.categoryId ?? (insightId.split("_").length > 2 ? insightId.split("_")[1] : undefined);
      setTrend(catId ? await getCategoryMonthlyTrend(DEFAULT_USER_ID, catId, 6, month || undefined).catch(() => []) : []);
      // A month picked on the chart is kept, with fresh figures.
      if (catId && selected) await loadMonth(catId, selected);
      setLoadFailed(false);
    } catch {
      setLoadFailed(true);
      // DB not ready
    } finally {
      setLoading(false);
    }
  }, [insightId, month, selected, loadMonth]);

  useDataRefresh(loadData);

  if (loading) {
    return (
      <ScreenContainer padTop={false}>
        {loadFailed && <LoadFailedBanner onRetry={loadData} />}
        <LoadingState message="Loading insight..." />
      </ScreenContainer>
    );
  }

  if (!detail) {
    return (
      <ScreenContainer padTop={false}>
        {loadFailed && <LoadFailedBanner onRetry={loadData} />}
        <View className="items-center py-16 px-8">
          <Ionicons name="alert-circle-outline" size={48} color={theme.faintForeground} />
          <Text className="text-heading font-medium text-foreground mt-4">
            Insight not available
          </Text>
          <Text className="text-meta text-muted-foreground mt-1 text-center">
            This insight may no longer be relevant for the current month.
          </Text>
        </View>
      </ScreenContainer>
    );
  }

  const { insight, drillGroups, totalAmount, budgetAmount, yoyComparison } = detail;
  const role = SEVERITY_ROLE[insight.severity];
  const severityColor = theme[role];
  const kind = KIND[insight.type] ?? { label: "Worth a look", icon: "bulb-outline" as const };
  const categoryId = insight.categoryId ?? (insightId && insightId.split("_").length > 2 ? insightId.split("_")[1] : undefined);
  const allIds = drillGroups.flatMap((g) => g.expenseIds);
  const past = trend.slice(0, -1).filter((t) => t.total > 0);
  const average = past.length > 0 ? past.reduce((s, t) => s + t.total, 0) / past.length : 0;
  const trendMax = Math.max(1, average, ...trend.map((t) => t.total));
  const insightMonth = trend.length > 0 ? trend[trend.length - 1].month : null;
  // The month the page shows: the insight's own, or one tapped on the chart.
  const shown = selected && view?.month === selected ? view : null;
  const shownMonth = shown?.month ?? insightMonth;
  const selectMonth = (m: string) => {
    if (!categoryId || m === insightMonth || m === selected) {
      setSelected(null);
      setView(null);
      viewRequest.current++;
      return;
    }
    setSelected(m);
    void loadMonth(categoryId, m);
  };
  const groups: InsightDrillGroup[] = shown ? shown.groups : drillGroups;
  const shownTotal = shown ? shown.total : totalAmount;
  const shownBudget = shown ? shown.budget : budgetAmount ?? null;
  const shownIds = shown ? shown.groups.flatMap((g) => g.expenseIds) : allIds;
  const shownCount = groups.reduce((s, g) => s + g.count, 0);
  const overPct = shownBudget && shownBudget > 0
    ? Math.round(((shownTotal - shownBudget) / shownBudget) * 100)
    : 0;
  const progressValue = shownBudget && shownBudget > 0
    ? Math.min(shownTotal / shownBudget, 1.5)
    : 0;

  const isCreepDrill = insight.type === "lifestyle_creep" && yoyComparison != null;

  // Max bar value: largest across either side of the comparison so bars are comparable.
  const maxBarValue = isCreepDrill
    ? Math.max(
        ...drillGroups.map((g) =>
          Math.max(g.amount, g.comparison?.previousAmount ?? 0),
        ),
        1,
      )
    : 0;

  const grandDelta = yoyComparison
    ? yoyComparison.currentTotal - yoyComparison.previousTotal
    : 0;
  const grandDeltaPct = yoyComparison && yoyComparison.previousTotal > 0
    ? Math.round((grandDelta / yoyComparison.previousTotal) * 100)
    : null;

  return (
    <ScreenContainer padTop={false}>
      {loadFailed && <LoadFailedBanner onRetry={loadData} />}
      <ScrollView
        className="flex-1"
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingBottom: 40 }}
      >
        {/* Insight Hero */}
        <View className="px-4 mt-3">
          <Card>
            <View className="flex-row items-center" style={{ gap: 12 }}>
              <View className="w-10 h-10 rounded-control items-center justify-center" style={{ backgroundColor: theme.alpha(role, role === "danger" ? 0.08 : 0.1) }}>
                <Ionicons name={kind.icon} size={20} color={severityColor} />
              </View>
              <Text className="text-label font-semibold uppercase tracking-wider" style={{ color: severityColor }}>{kind.label}</Text>
            </View>

            <Text className="text-title font-bold text-foreground mt-3">
              {insight.title}
            </Text>

            {/* Generic detail — suppressed for creep drill because the YoY summary below is more informative */}
            {!isCreepDrill && (
              <Text className="text-meta text-muted-foreground mt-1">
                {insight.detail}
              </Text>
            )}

            {/* YoY summary (lifestyle-creep only) */}
            {isCreepDrill && yoyComparison && (
              <View className="mt-3">
                <View className="flex-row">
                  <View className="flex-1 pr-2">
                    <Text className="text-label font-semibold uppercase tracking-wider text-faint-foreground">
                      {yoyComparison.currentLabel}
                    </Text>
                    <Text
                      className="text-heading font-bold mt-0.5"
                      style={{ color: grandDelta >= 0 ? theme.danger : theme.success }}
                    >
                      {formatAmount(yoyComparison.currentTotal)}
                    </Text>
                  </View>
                  <View className="flex-1 pl-2 border-l border-border">
                    <Text className="text-label font-semibold uppercase tracking-wider text-faint-foreground">
                      {yoyComparison.previousLabel}
                    </Text>
                    <Text className="text-heading font-bold text-muted-foreground mt-0.5">
                      {formatAmount(yoyComparison.previousTotal)}
                    </Text>
                  </View>
                </View>

                <View className="mt-3 pt-3 border-t border-border flex-row items-center justify-between">
                  <Text className="text-label font-medium text-muted-foreground">
                    Change YoY
                  </Text>
                  <View className="flex-row items-center">
                    <Ionicons
                      name={grandDelta >= 0 ? "arrow-up" : "arrow-down"}
                      size={14}
                      color={grandDelta >= 0 ? theme.danger : theme.success}
                    />
                    <Text
                      className="text-body font-bold ml-1"
                      style={{ color: grandDelta >= 0 ? theme.danger : theme.success }}
                    >
                      {grandDelta >= 0 ? "+" : "−"}
                      {formatAmount(Math.abs(grandDelta))}
                      {grandDeltaPct != null && ` (${grandDelta >= 0 ? "+" : ""}${grandDeltaPct}%)`}
                    </Text>
                  </View>
                </View>
              </View>
            )}

            {trend.length > 1 && trend.some((t) => t.total > 0) && (
              <View className="mt-4">
                <View className="flex-row items-end" style={{ height: 110, gap: 10 }}>
                  {trend.map((t) => {
                    const isShown = t.month === shownMonth;
                    // The insight's own month stays tinted while another month is picked.
                    const fill = isShown ? severityColor : t.month === insightMonth ? theme.alpha(role, 0.35) : theme.border;
                    return (
                      <Pressable
                        key={t.month}
                        onPress={() => selectMonth(t.month)}
                        className="flex-1 justify-end"
                        style={{ height: "100%" }}
                        accessibilityRole="button"
                        accessibilityState={{ selected: isShown }}
                        accessibilityLabel={`${monthShort(t.month)}, ${formatAmount(t.total)}`}
                      >
                        <View style={{ height: `${Math.max(3, (t.total / trendMax) * 100)}%`, backgroundColor: fill, borderTopLeftRadius: 6, borderTopRightRadius: 6 }} />
                      </Pressable>
                    );
                  })}
                  {average > 0 && (
                    <View pointerEvents="none" className="absolute left-0 right-0" style={{ bottom: `${(average / trendMax) * 100}%`, borderTopWidth: 1.5, borderStyle: "dashed", borderColor: theme.mutedForeground }} />
                  )}
                </View>
                <View className="flex-row mt-1.5" style={{ gap: 10 }}>
                  {trend.map((t) => (
                    <Text key={t.month} className={`flex-1 text-label text-center${t.month === shownMonth ? " font-bold" : ""}`} style={{ color: t.month === shownMonth ? severityColor : theme.mutedForeground }}>
                      {monthShort(t.month)}
                    </Text>
                  ))}
                </View>
                {shown && (
                  <View className="mt-3 pt-3 border-t border-border">
                    <Text className="text-body font-semibold text-foreground">
                      {monthLong(shown.month)}: {formatAmount(shown.total)}
                    </Text>
                    <Text className="text-label text-muted-foreground mt-0.5">
                      {shown.count === 0
                        ? "Nothing spent here that month."
                        : `${shown.count} payment${shown.count === 1 ? "" : "s"}${
                            shown.budget && shown.budget > 0
                              ? shown.total > shown.budget
                                ? ` · ${formatAmount(shown.total - shown.budget)} over the ${formatAmount(shown.budget)} budget`
                                : ` · ${formatAmount(shown.budget - shown.total)} left of the ${formatAmount(shown.budget)} budget`
                              : average > 0
                                ? ` · ${shown.total >= average ? `${formatAmount(Math.round(shown.total - average))} above` : `${formatAmount(Math.round(average - shown.total))} below`} your average`
                                : ""
                          }`}
                    </Text>
                  </View>
                )}
                <Text className="text-label text-muted-foreground mt-1.5">
                  {average > 0 ? `Dashed line: your average, ${formatAmount(Math.round(average))} a month. ` : ""}
                  {shown ? `Tap ${monthShort(insightMonth ?? shown.month)} to go back.` : "Tap a month to see what's behind it."}
                </Text>
              </View>
            )}

            {shownBudget != null && shownBudget > 0 && (
              <View className="mt-4">
                <ProgressBar
                  value={Math.min(progressValue, 1)}
                  color={overPct > 0 ? theme.danger : theme.success}
                  height={8}
                />
                <View className="flex-row justify-between mt-1.5">
                  <Text className="text-label text-muted-foreground">
                    {overPct > 0 ? `${overPct}% over` : "Within budget"}
                  </Text>
                  <Text className="text-label text-muted-foreground">
                    Budget: {formatAmount(shownBudget)}
                  </Text>
                </View>
              </View>
            )}
          </Card>
        </View>

        {/* Drill Down */}
        {groups.length > 0 && (
          <View className="px-4 mt-4">
            <SectionHeader
              title={isCreepDrill ? "Where the money went - vs last year" : shown ? `What's behind ${monthLong(shown.month)}` : "What's behind it"}
            />
            <Card>
              {isCreepDrill && (
                <Text className="text-label text-muted-foreground mb-2">
                  Sorted by largest absolute increase. Bars share the same scale so you can compare sizes.
                </Text>
              )}
              {groups.map((group, i) => {
                const onPress =
                  group.expenseIds.length === 0
                    ? undefined
                    : group.expenseIds.length === 1
                      ? () => router.push(`/expense/${group.expenseIds[0]}`)
                      : () =>
                          router.push({
                            pathname: "/insights/filtered",
                            params: {
                              expenseIds: group.expenseIds.join(","),
                              title: shown
                                ? `${insight.categoryName ?? insight.title} · ${monthShort(shown.month)} → ${group.label}`
                                : `${insight.title} → ${group.label}`,
                            },
                          });

                if (isCreepDrill && group.comparison) {
                  return (
                    <YoYComparisonRow
                      key={`${group.label}-${i}`}
                      label={group.label}
                      currentAmount={group.amount}
                      previousAmount={group.comparison.previousAmount}
                      deltaAmount={group.comparison.deltaAmount}
                      deltaPct={group.comparison.deltaPct}
                      count={group.count}
                      maxBarValue={maxBarValue}
                      onPress={onPress}
                    />
                  );
                }

                return (
                  <DrillGroupRow
                    key={`${group.label}-${i}`}
                    label={group.label}
                    amount={group.amount}
                    count={group.count}
                    percentage={group.percentage}
                    onPress={onPress}
                    lastRow={i === groups.length - 1}
                  />
                );
              })}
            </Card>
          </View>
        )}

        {/* Creep drill — plain-English footnote. Other insights keep the generic total card. */}
        {isCreepDrill ? (
          <View className="px-4 mt-4">
            <Card>
              <Text className="text-label font-semibold text-muted-foreground mb-2">
                How to read this
              </Text>
              <Text className="text-label text-muted-foreground leading-5">
                Each row shows one category. The red/green bar is what you spent in the last 3 months. The grey bar is what you spent in the same 3 months last year. A big gap between the two is where lifestyle creep is happening.
                {"\n\n"}
                <Text className="font-semibold">&ldquo;New this year&rdquo;</Text> means Arth has no data for that category last year - either you weren&apos;t tracking yet, or the category name is new. That can inflate the headline YoY % even when your real spending is similar.
              </Text>
            </Card>
          </View>
        ) : (
          <View className="px-4 mt-4">
            <Card>
              <View className="flex-row justify-between items-center">
                <Text className="text-body font-medium text-muted-foreground">
                  Total
                </Text>
                <Text className="text-body font-bold text-foreground">
                  {formatAmount(shownTotal)}
                </Text>
              </View>
              {groups.length > 0 && (
                <Text className="text-label text-muted-foreground mt-1">
                  {shown ? `${monthLong(shown.month)}, across` : "Across"} {shownCount} transaction{shownCount === 1 ? "" : "s"}
                </Text>
              )}
            </Card>
          </View>
        )}

        {/* What to do next: side by side, never stacked. */}
        {(shownIds.length > 0 || categoryId) && (
          <View className="px-4 mt-4 flex-row" style={{ gap: 8 }}>
            {shownIds.length > 0 && (
              <View className="flex-1">
                <Button
                  title={shownIds.length === 1 ? "See the payment" : `See all ${shownIds.length}`}
                  onPress={() =>
                    shownIds.length === 1
                      ? router.push(`/expense/${shownIds[0]}`)
                      : router.push({
                          pathname: "/insights/filtered",
                          params: {
                            expenseIds: shownIds.join(","),
                            title: shown ? `${insight.categoryName ?? insight.title} · ${monthShort(shown.month)}` : insight.title,
                          },
                        })
                  }
                />
              </View>
            )}
            {categoryId && (
              <View className="flex-1">
                <Button
                  title={shownBudget != null && shownBudget > 0 ? "Open in Budget" : "Set a budget"}
                  variant="outline"
                  onPress={() =>
                    router.push({
                      pathname: "/budget/[categoryId]",
                      params: shownMonth ? { categoryId, month: shownMonth } : { categoryId },
                    })
                  }
                />
              </View>
            )}
          </View>
        )}
      </ScrollView>
    </ScreenContainer>
  );
}

