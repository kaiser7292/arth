import { ReportAmount } from "@/components/ui";
import { useCallback, useRef, useState } from "react";
import { useRouter } from "expo-router";

import { View, ScrollView, Pressable } from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";

import { Card, EmptyState, Input, LoadingState, ScreenContainer, SectionHeader, Text } from "@/components/ui";
import { LumpSumCard } from "@/components/loans/LumpSumCard";
import { useColorScheme } from "@/hooks/use-color-scheme";
import { useDataRefresh } from "@/hooks/use-data-refresh";

import { DEFAULT_USER_ID } from "@/constants/app";
import { settingsStorage } from "@/services/storage";
import {
  generateLoanPayoffReport,
  DEFAULT_LOAN_PAYOFF_INPUTS,
  type LoanPayoffInputs,
  type LoanPayoffReport,
} from "@/services/reports/loan-payoff-report";
import { bestSaving } from "@/services/reports/loan-lump-sum";
import {
  exportLoanPayoffPDF,
  sharePDF,
} from "@/services/reports/report-pdf-export";
import { useTheme } from "@/hooks/use-theme";
import { useAlert } from "@/hooks/use-alert";

/** What was typed, as a whole amount; empty or not a number = none. */
const amountOf = (text: string) => Math.max(0, Math.round(Number(text.replace(/,/g, "")) || 0));

const INPUTS_KEY = "report_loan_payoff_inputs";

function loadSavedInputs(): LoanPayoffInputs {
  try {
    const raw = settingsStorage.getString(INPUTS_KEY);
    if (raw) return { ...DEFAULT_LOAN_PAYOFF_INPUTS, ...JSON.parse(raw) };
  } catch {}
  return DEFAULT_LOAN_PAYOFF_INPUTS;
}

function StrategyCard({
  strategy,
  isRecommended,
  colorScheme,
}: {
  strategy: LoanPayoffReport["avalanche"];
  isRecommended: boolean;
  colorScheme: "light" | "dark";
}) {
  const theme = useTheme();
  const borderColor = isRecommended ? theme.success : colorScheme === "dark" ? "#2E2E2E" : theme.border;

  return (
    <Card>
      <View className="flex-row items-center justify-between mb-2">
        <Text className="text-body font-bold text-foreground">
          {strategy.name}
        </Text>
        {isRecommended && (
          <View className="px-2 py-0.5 rounded" style={{ backgroundColor: theme.alpha("success", 0.08) }}>
            <Text className="text-label font-semibold" style={{ color: theme.success }}>Recommended</Text>
          </View>
        )}
      </View>
      <Text className="text-label text-muted-foreground mb-3">
        {strategy.description}
      </Text>
      <View className="flex-row gap-3">
        <View className="flex-1">
          <Text className="text-label text-muted-foreground">Debt-free by</Text>
          <Text className="text-body font-bold text-foreground">{strategy.debtFreeDate}</Text>
        </View>
        <View className="flex-1">
          <Text className="text-label text-muted-foreground">Interest saved</Text>
          <Text className="text-body font-bold" style={{ color: theme.success }}><ReportAmount value={strategy.interestSaved} /></Text>
        </View>
      </View>
      <View className="flex-row gap-3 mt-2">
        <View className="flex-1">
          <Text className="text-label text-muted-foreground">Months saved</Text>
          <Text className="text-body font-bold" style={{ color: theme.success }}>{strategy.monthsSaved}</Text>
        </View>
        <View className="flex-1">
          <Text className="text-label text-muted-foreground">Total interest</Text>
          <Text className="text-body font-bold" style={{ color: theme.warning }}><ReportAmount value={strategy.totalInterestPaid} /></Text>
        </View>
      </View>
      {/* Timeline milestones */}
      {strategy.timeline.length > 0 && (
        <View className="mt-3 pt-3 border-t border-border">
          <Text className="text-label font-semibold text-muted-foreground mb-2">Payoff timeline</Text>
          {strategy.timeline.map((step, i) => (
            <View key={i} className="flex-row items-center gap-2 mb-1.5">
              <View className="w-4 h-4 rounded-full items-center justify-center" style={{ backgroundColor: theme.alpha("success", 0.08) }}>
                <Ionicons name="checkmark" size={10} color={theme.success} />
              </View>
              <Text className="text-label text-foreground flex-1">
                {step.loanName}
              </Text>
              <Text className="text-label text-muted-foreground">{step.date}</Text>
            </View>
          ))}
        </View>
      )}
    </Card>
  );
}

export default function LoanPayoffReportScreen() {
  const alert = useAlert();
  const router = useRouter();
  const { colorScheme, colors } = useColorScheme();
  const theme = useTheme();
  const tint = theme.primary;

  const [inputs] = useState<LoanPayoffInputs>(loadSavedInputs);
  const [report, setReport] = useState<LoanPayoffReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [showSheet, setShowSheet] = useState(true);
  const [noLoans, setNoLoans] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [oneTimeText, setOneTimeText] = useState(inputs.oneTimeAmount > 0 ? String(inputs.oneTimeAmount) : "");
  const [extraText, setExtraText] = useState(inputs.extraMonthlyAmount > 0 ? String(inputs.extraMonthlyAmount) : "");
  const nothingEntered = amountOf(oneTimeText) === 0 && amountOf(extraText) === 0;

  /** What the open report was worked out for; null while the questions show. */
  const openInputs = useRef<LoanPayoffInputs | null>(null);
  const loadSeq = useRef(0);

  // Only the latest load may change the screen.
  const load = useCallback(async (forInputs: LoanPayoffInputs) => {
    const seq = ++loadSeq.current;
    try {
      const data = await generateLoanPayoffReport(DEFAULT_USER_ID, forInputs);
      if (seq !== loadSeq.current) return;
      setReport(data);
      setNoLoans(!data);
    } catch {
      // Already logged. A report that's open stays; a new one shows "Could not generate report".
    }
    if (seq === loadSeq.current) setLoading(false);
  }, []);

  // Back from recording a prepayment: work the open report out again on the loan as it is now.
  useDataRefresh(
    useCallback(async () => {
      if (openInputs.current) await load(openInputs.current);
    }, [load]),
  );

  function generate() {
    const next = { oneTimeAmount: amountOf(oneTimeText), extraMonthlyAmount: amountOf(extraText) };
    settingsStorage.set(INPUTS_KEY, JSON.stringify(next));
    openInputs.current = next;
    setReport(null);
    setShowSheet(false);
    setLoading(true);
    void load(next);
  }

  function reconfigure() {
    openInputs.current = null;
    loadSeq.current++;
    setShowSheet(true);
  }

  async function handleExportPDF() {
    if (!report || exporting) return;
    setExporting(true);
    try {
      const uri = await exportLoanPayoffPDF(report);
      await sharePDF(uri);
    } catch (e: any) {
      alert("Export failed", e?.message || "Could not generate PDF");
    }
    setExporting(false);
  }

  if (noLoans) {
    return (
      <ScreenContainer padTop={false}>
        <EmptyState
          icon="checkmark-circle-outline"
          title="No active loans"
          subtitle="You have no active loans to analyze. Great job staying debt-free!"
          fillScreen
        />
      </ScreenContainer>
    );
  }

  if (showSheet) {
    return (
      <ScreenContainer padTop={false}>
        <View className="px-4 pt-4 flex-1">
          <Text className="text-body font-bold text-foreground mb-1">
            What could you pay beyond your EMIs?
          </Text>
          <Text className="text-label text-muted-foreground mb-6">
            Fill in either or both. Each is worked out on its own, and nothing is saved to your loans.
          </Text>

          <Input
            label="One-time payment"
            value={oneTimeText}
            onChangeText={setOneTimeText}
            formula
            placeholder="200000"
            containerClassName="mb-4"
          />
          <Input
            label="Extra every month"
            value={extraText}
            onChangeText={setExtraText}
            formula
            placeholder="10000"
          />

          <Pressable
            onPress={generate}
            disabled={nothingEntered}
            className="rounded-card p-3.5 items-center mt-6"
            style={{ backgroundColor: tint, opacity: nothingEntered ? 0.5 : 1 }}
            accessibilityRole="button"
          >
            <Text className="text-body font-semibold text-primary-foreground">Generate report</Text>
          </Pressable>
        </View>
      </ScreenContainer>
    );
  }

  if (loading) {
    return (
      <ScreenContainer padTop={false}>
        <LoadingState message="Simulating payoff strategies..." />
      </ScreenContainer>
    );
  }

  if (!report) {
    return (
      <ScreenContainer padTop={false}>
        <View className="flex-1 items-center justify-center px-8">
          <Ionicons name="alert-circle-outline" size={48} color={theme.mutedForeground} />
          <Text className="text-heading font-medium text-foreground mt-4">
            Could not generate report
          </Text>
          <Pressable onPress={reconfigure} className="mt-4">
            <Text className="text-body font-medium" style={{ color: tint }}>Try again</Text>
          </Pressable>
        </View>
      </ScreenContainer>
    );
  }

  return (
    <ScreenContainer padTop={false}>
      <ScrollView
        className="flex-1"
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingBottom: 80 }}
      >
        <View className="px-4 pt-2 pb-1 flex-row justify-between items-center">
          <Text className="text-label text-muted-foreground opacity-60">
            Generated {new Date(report.generatedAt).toLocaleDateString()}
          </Text>
          <Pressable onPress={reconfigure} hitSlop={8}>
            <Text className="text-label font-medium" style={{ color: tint }}>Reconfigure</Text>
          </Pressable>
        </View>

        {/* Debt Snapshot */}
        <View className="px-4">
          <SectionHeader title="Debt Snapshot" />
          <View className="flex-row gap-3 mb-3">
            <View className="flex-1 bg-card rounded-card p-3 border border-border">
              <Text className="text-label text-muted-foreground">Outstanding</Text>
              <Text className="text-body font-bold text-foreground" style={{ color: theme.danger }}><ReportAmount value={report.totalOutstanding} /></Text>
            </View>
            <View className="flex-1 bg-card rounded-card p-3 border border-border">
              <Text className="text-label text-muted-foreground">Monthly EMI</Text>
              <Text className="text-body font-bold text-foreground"><ReportAmount value={report.totalMonthlyEMI} /></Text>
            </View>
          </View>
          <View className="flex-row gap-3 mb-3">
            <View className="flex-1 bg-card rounded-card p-3 border border-border">
              <Text className="text-label text-muted-foreground">Avg rate</Text>
              <Text className="text-body font-bold text-foreground">{report.weightedAvgRate.toFixed(1)}%</Text>
            </View>
            <View className="flex-1 bg-card rounded-card p-3 border border-border">
              <Text className="text-label text-muted-foreground">{report.inputs.extraMonthlyAmount > 0 ? "Extra/mo" : "One-time"}</Text>
              <Text className="text-body font-bold text-foreground" style={{ color: theme.success }}><ReportAmount value={report.inputs.extraMonthlyAmount || report.inputs.oneTimeAmount} /></Text>
            </View>
          </View>
        </View>

        {/* Active Loans */}
        <View className="px-4">
          <SectionHeader title={`Active Loans (${report.loans.length})`} />
          {report.loans.map((loan) => (
            <Card key={loan.id}>
              <View className="flex-row justify-between items-start mb-1">
                <Text className="text-label font-semibold text-foreground flex-1">{loan.name}</Text>
                <Text className="text-label" style={{ color: theme.danger }}>{loan.interestRate}%</Text>
              </View>
              <View className="flex-row justify-between">
                <Text className="text-label text-muted-foreground">
                  <ReportAmount value={loan.outstanding} /> outstanding
                </Text>
                <Text className="text-label text-muted-foreground">
                  EMI <ReportAmount value={loan.emiAmount} />
                </Text>
              </View>
              {loan.unmarked > 0 && (
                <Text className="text-label text-muted-foreground mt-1">
                  {loan.unmarked === 1 ? "1 EMI due before today isn't marked paid. It's" : `${loan.unmarked} EMIs due before today aren't marked paid. They're`} counted as paid here.
                </Text>
              )}
            </Card>
          ))}
        </View>

        {/* One payment now */}
        {report.inputs.oneTimeAmount > 0 && (
          <View className="px-4 mt-4">
            <SectionHeader title="If You Pay Once, Now" />
            <Text className="text-label text-muted-foreground mb-2">
              What <ReportAmount value={report.inputs.oneTimeAmount} /> does{report.lumpSums.length > 1 ? " on each loan, if all of it goes there" : ""}.
            </Text>
            {report.lumpSums.map((r, i) => (
              <LumpSumCard
                key={r.loanId}
                r={r}
                best={i === 0 && report.lumpSums.length > 1 && bestSaving(r) > 0}
                onRecord={(strategy) =>
                  router.push({ pathname: "/loans/[id]/prepayment", params: { id: r.loanId, amount: String(r.amount), strategy } })
                }
                onOpenLoan={() => router.push({ pathname: "/loans/[id]", params: { id: r.loanId } })}
              />
            ))}
            {report.lumpSumSkipped.length > 0 && (
              <Text className="text-label text-muted-foreground">
                Not compared, as they're in another currency: {report.lumpSumSkipped.join(", ")}.
              </Text>
            )}
          </View>
        )}

        {/* Natural vs Optimized */}
        <View className="px-4 mt-4">
          <SectionHeader title="Without Extra Payments" />
          <Card>
            <View className="flex-row justify-between items-center">
              <View>
                <Text className="text-label text-muted-foreground">Debt-free by</Text>
                <Text className="text-body font-semibold text-foreground">{report.naturalEndDate}</Text>
              </View>
              <View className="items-end">
                <Text className="text-label text-muted-foreground">Total interest</Text>
                <Text className="text-body font-bold" style={{ color: theme.danger }}><ReportAmount value={report.naturalTotalInterest} /></Text>
              </View>
            </View>
          </Card>
        </View>

        {/* Strategies: only with something extra every month. */}
        {report.inputs.extraMonthlyAmount > 0 && (
        <View className="px-4 mt-4">
          <SectionHeader title="With Extra Every Month" />
          <View className="mb-3">
            <StrategyCard
              strategy={report.avalanche}
              isRecommended={report.recommended === "avalanche"}
              colorScheme={colorScheme}
            />
          </View>
          <StrategyCard
            strategy={report.snowball}
            isRecommended={report.recommended === "snowball"}
            colorScheme={colorScheme}
          />
        </View>
        )}

        {/* After debt-free */}
        <View className="px-4 mt-4">
          <Card>
            <View className="rounded-control p-3" style={{ backgroundColor: theme.alpha("success", 0.08) }}>
              <Text className="text-label font-semibold mb-1" style={{ color: theme.success }}>
                After debt-free
              </Text>
              <Text className="text-label text-muted-foreground">
                You'll free up <ReportAmount value={report.postDebtFreeMonthlySurplus} />/month from EMIs.
                Redirect this to investments for maximum wealth building.
              </Text>
            </View>
          </Card>
        </View>

        {/* Download PDF */}
        <View className="px-4 mt-4">
          <Pressable
            onPress={handleExportPDF}
            className="rounded-card p-3.5 items-center flex-row justify-center gap-2"
            style={{ backgroundColor: theme.primary }}
            disabled={exporting}
            accessibilityRole="button"
          >
            <Ionicons name={exporting ? "hourglass-outline" : "download-outline"} size={18} color="white" />
            <Text className="text-body font-semibold text-white">
              {exporting ? "Generating PDF..." : "Download PDF"}
            </Text>
          </Pressable>
        </View>
      </ScrollView>
    </ScreenContainer>
  );
}
