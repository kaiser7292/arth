import { useCallback, useEffect, useMemo, useState } from "react";
import { View, Pressable, ScrollView } from "react-native";
import { Sheet, Text } from "@/components/ui";
import { FDFields, emptyFDValues, fdMaturityOverride, validateFDValues, type FDFieldValues } from "@/components/account/FDFields";
import { useAlert } from "@/hooks/use-alert";
import { createFDAccountShell, linkFDToBucket, setFDMaturityOverride } from "@/services/investment-accounts";
import { reclassifyExpenseAsTransfer } from "@/services/account-transfer";
import { DEFAULT_USER_ID } from "@/constants/app";
import { formatAmount } from "@/utils/format";
import { formatDate } from "@/utils/date";
import { formatError } from "@/utils/error-message";
import { useTheme } from "@/hooks/use-theme";

interface MarkAsFDSheetProps {
  visible: boolean;
  expenseId: string;
  expenseUpdatedAt: string | undefined;
  sourceAccountId: string;
  amount: number;
  date: string;
  /** Best-effort guess at the bank name, e.g. from the expense's merchant/description. */
  suggestedBankName: string;
  onDone: (financialAccountId: string) => void;
  onClose: () => void;
}

/**
 * "Mark as fixed deposit" — reclassifies an SMS-detected debit as the funding
 * transfer for a brand-new FD account, in one step, instead of requiring the
 * FD to be created separately first (the full /investments/add-fd form) and
 * then reclassified as a transfer to it via the generic account picker.
 *
 * Same fields as Add and Edit (components/account/FDFields.tsx); the amount, date and
 * account come from the debit. Interest rate and maturity date are optional here — a debit
 * alert rarely carries them — matching createFDAccountShell: leave both blank and fill
 * them in later from the account detail screen once you have the FD receipt.
 */
export function MarkAsFDSheet({
  visible,
  expenseId,
  expenseUpdatedAt,
  sourceAccountId,
  amount,
  date,
  suggestedBankName,
  onDone,
  onClose,
}: MarkAsFDSheetProps) {
  const theme = useTheme();
  const alert = useAlert();
  const [values, setValues] = useState<FDFieldValues>(() => emptyFDValues());
  const [saving, setSaving] = useState(false);
  const onChange = useCallback((patch: Partial<FDFieldValues>) => setValues((v) => ({ ...v, ...patch })), []);

  useEffect(() => {
    if (visible) {
      setValues(
        emptyFDValues({ bankName: suggestedBankName, principal: String(amount), startDate: date, sourceAccountId }),
      );
    }
  }, [visible, suggestedBankName, amount, date, sourceAccountId]);

  const handleClose = useCallback(() => onClose(), [onClose]);

  const handleSave = useCallback(async () => {
    const errors = validateFDValues(values, { rateOptional: true });
    if (errors.length > 0) {
      alert("Fix these fields", errors.join("\n"));
      return;
    }
    const hasRate = values.interestRate.trim() !== "";
    setSaving(true);
    try {
      const financialAccountId = await createFDAccountShell({
        user_id: DEFAULT_USER_ID,
        bank_name: values.bankName.trim(),
        account_label: values.name.trim() || undefined,
        account_identifier: values.receipt,
        principal: amount,
        start_date: date,
        source_account_id: sourceAccountId,
        interest_rate_pa: hasRate ? parseFloat(values.interestRate) : undefined,
        interest_method: hasRate ? values.interestMethod : undefined,
        compounding_freq: hasRate && values.interestMethod === "compound" ? values.compoundingFreq : undefined,
        maturity_date: hasRate ? values.maturityDate : undefined,
        renewal_mode: values.renewalMode,
      });
      await reclassifyExpenseAsTransfer(expenseId, financialAccountId, expenseUpdatedAt);
      const override = fdMaturityOverride(values);
      if (override != null) await setFDMaturityOverride(financialAccountId, override);
      if (values.bucketId) await linkFDToBucket(financialAccountId, values.bucketId);
      onDone(financialAccountId);
    } catch (e) {
      alert("Couldn't save", formatError("Mark as fixed deposit", e));
    } finally {
      setSaving(false);
    }
  }, [values, amount, date, sourceAccountId, expenseId, expenseUpdatedAt, alert, onDone]);

  const title = useMemo(() => `${formatAmount(amount)} on ${formatDate(date)}`, [amount, date]);

  if (!visible) return null;

  return (
    <Sheet visible={visible} onClose={handleClose} page>
      <View className="px-5 pb-3">
        <Text className="text-body font-bold" style={{ color: theme.foreground }}>
          Mark as fixed deposit
        </Text>
        <Text className="text-meta mt-0.5" style={{ color: theme.mutedForeground }}>
          {title} becomes the deposit into a new FD.
        </Text>
      </View>

      <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: 8 }}>
        <View className="px-5">
          <FDFields values={values} onChange={onChange} locks={{ principal: true, startDate: true, source: true }} rateOptional />
        </View>
      </ScrollView>

      <View className="flex-row px-5 pt-3 pb-1 gap-3">
        <Pressable
          onPress={handleClose}
          accessibilityRole="button"
          className="flex-1 py-3 rounded-control items-center"
          style={{ backgroundColor: theme.card, borderWidth: 1, borderColor: theme.border }}
        >
          <Text className="text-body font-semibold" style={{ color: theme.mutedForeground }}>Cancel</Text>
        </Pressable>
        <Pressable
          onPress={handleSave}
          disabled={saving}
          accessibilityRole="button"
          className="flex-1 py-3 rounded-control items-center"
          style={{ backgroundColor: theme.primary, opacity: saving ? 0.6 : 1 }}
        >
          <Text className="text-body font-semibold text-primary-foreground">{saving ? "Saving…" : "Create FD"}</Text>
        </Pressable>
      </View>
    </Sheet>
  );
}
