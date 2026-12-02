import { useCallback, useEffect, useState } from "react";
import { View, Pressable, ScrollView } from "react-native";
import { Sheet, Text } from "@/components/ui";
import { FDFields, emptyFDValues, validateFDValues, type FDFieldValues } from "@/components/account/FDFields";
import { useAlert } from "@/hooks/use-alert";
import {
  completeFDDetails,
  defaultFDName,
  getFDDeposit,
  getFDRenewedOn,
  isGeneratedFDIdentifier,
  linkFDToBucket,
  setFDMaturityOverride,
  unlinkFDFromBucket,
  updateFDDetails,
  updateFDIdentity,
  updateFDPrincipal,
  type InvestmentProduct,
} from "@/services/investment-accounts";
import { formatDate } from "@/utils/date";
import { formatError } from "@/utils/error-message";
import { useTheme } from "@/hooks/use-theme";

interface CompleteFDDetailsSheetProps {
  visible: boolean;
  product: InvestmentProduct;
  /** The FD's account: its bank, name and receipt number. */
  account: { bank_name: string; account_label: string | null; account_identifier: string };
  /** False once any schedule entry has materialised — rate/maturity become read-only, only the bucket link and the maturity override stay editable. */
  editable: boolean;
  onDone: () => void;
  onClose: () => void;
}

/**
 * Fills in (first time) or edits (afterwards) an FD — the same fields as Add and Mark as FD
 * (components/account/FDFields.tsx). The start date and funding account are fixed (the deposit
 * is already recorded); everything else can change until the FD matures, after which only the
 * name, receipt number, maturity correction and bucket link can.
 *
 * First-time completion (product.interest_rate_pa == null, from
 * createFDAccountShell's "Mark as fixed deposit" quick-create) calls
 * completeFDDetails. Editing an already-completed FD calls updateFDDetails
 * instead, which regenerates the schedule — blocked once `editable` is false
 * (a schedule entry has already materialised, i.e. money has moved).
 */
export function CompleteFDDetailsSheet({ visible, product, account, editable, onDone, onClose }: CompleteFDDetailsSheetProps) {
  const theme = useTheme();
  const alert = useAlert();

  const isFirstTime = product.interest_rate_pa == null;

  const [values, setValues] = useState<FDFieldValues>(() => emptyFDValues());
  /** What was deposited (the principal now plus any partial withdrawals), as loaded. */
  const [depositWas, setDepositWas] = useState<number | null>(null);
  const [renewedOn, setRenewedOn] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const onChange = useCallback((patch: Partial<FDFieldValues>) => setValues((v) => ({ ...v, ...patch })), []);

  const nameShown = account.account_label && account.account_label !== defaultFDName(account.bank_name) ? account.account_label : "";
  const receiptShown = isGeneratedFDIdentifier(account.account_identifier) ? "" : account.account_identifier;

  useEffect(() => {
    if (!visible) return;
    setValues(
      emptyFDValues({
        bankName: account.bank_name,
        name: nameShown,
        receipt: receiptShown,
        principal: product.principal != null ? String(product.principal) : "",
        interestRate: product.interest_rate_pa != null ? String(product.interest_rate_pa) : "",
        interestMethod: product.interest_method ?? "compound",
        compoundingFreq: product.compounding_freq ?? "quarterly",
        startDate: product.start_date ?? "",
        maturityDate: product.maturity_date ?? "",
        sourceAccountId: product.source_account_id,
        renewalMode: product.renewal_mode ?? "none",
        bucketId: product.investment_bucket_id,
        correctedMaturity: product.maturity_amount_override != null ? String(product.maturity_amount_override) : null,
      }),
    );
    getFDDeposit(product.financial_account_id)
      .then((d) => {
        setDepositWas(d);
        if (d != null) setValues((v) => ({ ...v, principal: String(d) }));
      })
      .catch(() => setDepositWas(null));
    getFDRenewedOn(product.id)
      .then(setRenewedOn)
      .catch(() => setRenewedOn(null));
  }, [visible, product, account.bank_name, nameShown, receiptShown]);

  const handleClose = useCallback(() => onClose(), [onClose]);

  const handleSave = useCallback(async () => {
    const errors = validateFDValues(values, { rateOptional: !editable });
    if (errors.length > 0) {
      alert("Fix these fields", errors.join("\n"));
      return;
    }
    const depositValue = parseFloat(values.principal);
    const depositChanged = editable && depositWas != null && Math.abs(depositValue - depositWas) >= 0.01;

    setSaving(true);
    try {
      if (values.bankName.trim() !== account.bank_name || values.name.trim() !== nameShown || values.receipt.replace(/\s+/g, "") !== receiptShown) {
        await updateFDIdentity(product.financial_account_id, { bankName: values.bankName, name: values.name, receipt: values.receipt });
      }
      // The principal first: the schedule below is then worked out on the new amount.
      if (depositChanged) await updateFDPrincipal(product.financial_account_id, depositValue);
      if (editable) {
        const details = {
          interest_rate_pa: parseFloat(values.interestRate),
          interest_method: values.interestMethod,
          compounding_freq: values.interestMethod === "compound" ? values.compoundingFreq : undefined,
          maturity_date: values.maturityDate,
          renewal_mode: values.renewalMode,
        };
        if (isFirstTime) {
          await completeFDDetails(product.financial_account_id, details);
        } else {
          await updateFDDetails(product.financial_account_id, details);
        }
      }

      await setFDMaturityOverride(product.financial_account_id, values.correctedMaturity != null ? parseFloat(values.correctedMaturity) : null);

      if (values.bucketId !== product.investment_bucket_id) {
        if (product.investment_bucket_id) await unlinkFDFromBucket(product.financial_account_id);
        if (values.bucketId) await linkFDToBucket(product.financial_account_id, values.bucketId);
      }

      onDone();
    } catch (e) {
      alert("Couldn't save", formatError("Fixed deposit details", e));
    } finally {
      setSaving(false);
    }
  }, [values, editable, isFirstTime, depositWas, account.bank_name, nameShown, receiptShown, product, alert, onDone]);

  if (!visible) return null;

  // After a partial withdrawal, interest is earned on what's left, not on the deposit shown.
  const earning = depositWas != null && product.principal != null && Math.abs(depositWas - product.principal) >= 0.01 ? product.principal : undefined;

  return (
    <Sheet visible={visible} onClose={handleClose} page>
      <View className="px-5 pb-3">
        <Text className="text-body font-bold" style={{ color: theme.foreground }}>
          {isFirstTime ? "Complete fixed deposit" : "Edit fixed deposit"}
        </Text>
        <Text className="text-meta mt-0.5" style={{ color: theme.mutedForeground }}>
          {product.start_date ? `Started ${formatDate(product.start_date)}. ` : ""}
          {editable
            ? "Changing the amount, rate or maturity works out its schedule again."
            : "This FD has matured. Its amount, rate and maturity are fixed; the name, receipt number, maturity correction and bucket can still change."}
        </Text>
      </View>

      <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: 8 }}>
        <View className="px-5">
          {renewedOn && editable && (
            <View className="rounded-card px-4 py-3 mb-3" style={{ backgroundColor: theme.alpha("primary", 0.08) }}>
              <Text className="text-meta" style={{ color: theme.foreground }}>
                Renewed on {formatDate(renewedOn)} at the old rate. If the bank renewed it at a different rate, enter the new one below.
              </Text>
            </View>
          )}
          <FDFields
            values={values}
            onChange={onChange}
            locks={{ startDate: true, source: true, principal: !editable, terms: !editable }}
            keepBucketId={product.investment_bucket_id}
            earningPrincipal={earning}
          />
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
          <Text className="text-body font-semibold text-primary-foreground">{saving ? "Saving…" : "Save"}</Text>
        </Pressable>
      </View>
    </Sheet>
  );
}
