import { useCallback, useEffect, useMemo } from "react";
import { View, Pressable, Modal } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useColorScheme } from "@/hooks/use-color-scheme";

import { Button, Sheet, Text } from "@/components/ui";
import { formatAmount } from "@/utils/format";
import {
  type LoanAccount,
  type LoanScheduleEntry,
  type LoanPrepaymentRow,
  type LoanCorrectionRow,
  loanRateAt,
  loanToParams,
  loanToTerms,
} from "@/services/loan-accounts";
import { computeForeclosureQuote } from "@/services/loan-engine";
import { useTheme } from "@/hooks/use-theme";
import { todayIso } from "@/utils/local-date";

/**
 * ForeclosureQuoteSheet (v17.1.0)
 *
 * Non-binding quote. Shows the full cost of closing the loan today:
 * principal outstanding + accrued interest + charge + GST, minus what the
 * user would've paid if they ran to term.
 *
 * If the user wants to actually foreclose, they tap "Foreclose" —
 * the parent records it as a prepayment with kind='foreclosure'.
 */

interface Props {
  visible: boolean;
  loan: LoanAccount;
  schedule: LoanScheduleEntry[];
  prepayments: LoanPrepaymentRow[];
  corrections: LoanCorrectionRow[];
  onForeclose: (payload: {
    prepayment_date: string;
    amount: number;
    prepayment_charge: number;
    gst_on_charge: number;
  }) => void;
  onClose: () => void;
}

export function ForeclosureQuoteSheet({
  visible,
  loan,
  schedule,
  prepayments,
  corrections,
  onForeclose,
  onClose,
}: Props) {
  const { colors } = useColorScheme();
  const theme = useTheme();
  const today = todayIso();

  useEffect(() => {

  }, [visible]);

  const handleClose = useCallback(() => {
    onClose();
  }, [onClose]);



  const quote = useMemo(() => {
    try {
      return computeForeclosureQuote(
        { ...loanToParams(loan), ...loanToTerms(loan), interest_rate_pa: loanRateAt(loan, corrections, today) },
        schedule.map((e) => ({
          id: e.id,
          installment_num: e.installment_num,
          due_date: e.due_date,
          opening_principal: e.opening_principal,
          emi_amount: e.emi_amount,
          principal_component: e.principal_component,
          interest_component: e.interest_component,
          closing_principal: e.closing_principal,
          status: e.status,
        })),
        prepayments.map((p) => ({
          prepayment_date: p.prepayment_date,
          amount: p.amount,
          prepayment_charge: p.prepayment_charge,
          gst_on_charge: p.gst_on_charge,
          kind: p.kind,
          strategy: p.strategy ?? undefined,
          created_at: p.created_at,
        })),
        today,
        corrections,
      );
    } catch {
      return null;
    }
  }, [loan, schedule, prepayments, corrections, today]);

  const formatMoney = (n: number) =>
    loan.currency === "INR"
      ? formatAmount(n)
      : `${loan.currency} ${n.toLocaleString()}`;

  if (!visible || !quote) return null;

  return (
    <Sheet visible={visible} onClose={handleClose}>
      <View className="px-5 pb-3">
        <Text className="text-body font-bold" style={{ color: theme.foreground }}>
          Foreclosure Quote
        </Text>
        <Text className="text-meta mt-0.5" style={{ color: theme.mutedForeground }}>
          Close this loan today. Quote valid for {today}.
        </Text>
      </View>
      <View className="px-5">
        <View
          className="p-4 rounded-card"
          style={{ backgroundColor: theme.card, borderWidth: 1, borderColor: theme.border }}
        >
          <Row label="Principal outstanding" value={formatMoney(quote.principalOutstanding)} />
          <Row label="Interest accrued (from last EMI)" value={formatMoney(quote.interestAccruedToDate)} />
          <Row
            label="Prepayment charge"
            value={quote.prepaymentCharge > 0 ? formatMoney(quote.prepaymentCharge) : "- waived"}
            color={quote.prepaymentCharge === 0 ? "success" : undefined}
          />
          {quote.gst > 0 && <Row label="GST" value={formatMoney(quote.gst)} />}
          <View className="border-t border-border my-2" />
          <Row
            label="Total to pay"
            value={formatMoney(quote.totalToPay)}
            bold
            color="danger"
          />
          <View className="border-t border-border my-2" />
          <Row
            label="Interest saved vs running to term"
            value={formatMoney(quote.interestSavedVsTerm)}
            color="success"
          />
          <Row label="Months saved" value={`${quote.monthsSaved}`} color="success" />
        </View>
      </View>
      <View className="px-5 pt-3 flex-row gap-2">
        <View className="flex-1">
          <Button title="Close" variant="outline" onPress={handleClose} />
        </View>
        <View className="flex-1">
          <Button
            title="Foreclose"
            onPress={() =>
              onForeclose({
                prepayment_date: today,
                amount: quote.principalOutstanding + quote.interestAccruedToDate,
                prepayment_charge: quote.prepaymentCharge,
                gst_on_charge: quote.gst,
              })
            }
          />
        </View>
      </View>
    </Sheet>
  );
}

function Row({
  label,
  value,
  color,
  bold,
}: {
  label: string;
  value: string;
  color?: "success" | "danger";
  bold?: boolean;
}) {
  const { colors } = useColorScheme();
  const theme = useTheme();
  const valueColor =
    color === "success"
      ? theme.success
      : color === "danger"
        ? theme.danger
        : theme.foreground;
  return (
    <View className="flex-row items-center justify-between py-1.5">
      <Text className="text-meta" style={{ color: theme.mutedForeground }}>
        {label}
      </Text>
      <Text
        className={`text-body ${bold ? "font-bold text-heading" : "font-medium"}`}
        style={{ color: valueColor }}
      >
        {value}
      </Text>
    </View>
  );
}
