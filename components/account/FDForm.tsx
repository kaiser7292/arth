import { useCallback, useEffect, useRef, useState } from "react";
import { useAlert } from "@/hooks/use-alert";
import { Button, Text } from "@/components/ui";
import { FDFields, emptyFDValues, fdMaturityOverride, validateFDValues, type FDFieldValues } from "@/components/account/FDFields";
import {
  createFDAccount,
  getFDDeposit,
  getInvestmentProduct,
  isGeneratedFDIdentifier,
  linkFDToBucket,
} from "@/services/investment-accounts";
import { addFDTerm, fdTermBetween } from "@/services/investment-engine";
import { getAccountById } from "@/services/financial-account";
import { DEFAULT_USER_ID } from "@/constants/app";
import { logger } from "@/utils/logger";
import { todayIso } from "@/utils/date";
import { formatError } from "@/utils/error-message";

interface FDFormProps {
  /** Called with the new FD account's id once it's saved. */
  onSaved: (fdAccountId: string) => void;
  initialBankName?: string;
  /** Start from a copy of this FD (Duplicate): same bank, amount, rate, term and account, starting today. */
  duplicateOf?: string;
}

/**
 * The "add a fixed deposit" form, shared by Investments → Add FD
 * (app/investments/add-fd.tsx, also Duplicate) and Add account (app/settings/account-add.tsx),
 * where it shows below the type picker like every other type. Renders its
 * own cards and Save button but no ScrollView — the screen supplies that.
 * The fields themselves are FDFields, the same ones Mark as FD and Edit use.
 */
export function FDForm({ onSaved, initialBankName, duplicateOf }: FDFormProps) {
  const alert = useAlert();
  const [values, setValues] = useState<FDFieldValues>(() =>
    emptyFDValues({ bankName: initialBankName ?? "", startDate: todayIso() }),
  );
  const [copiedFrom, setCopiedFrom] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  /** The user has changed something: a copy that loads late mustn't overwrite it. */
  const touched = useRef(false);
  const onChange = useCallback((patch: Partial<FDFieldValues>) => {
    touched.current = true;
    setValues((v) => ({ ...v, ...patch }));
  }, []);

  useEffect(() => {
    if (!duplicateOf) return;
    let cancelled = false;
    (async () => {
      try {
        const [product, account, deposit] = await Promise.all([
          getInvestmentProduct(duplicateOf),
          getAccountById(duplicateOf),
          getFDDeposit(duplicateOf),
        ]);
        if (cancelled) return;
        if (!product || !account) {
          alert("Couldn't copy", "That fixed deposit couldn't be found. Fill in the new one here.");
          return;
        }
        if (touched.current) return;
        const start = todayIso();
        // Same term as the original, from today.
        const maturity =
          product.start_date && product.maturity_date && product.maturity_date > product.start_date
            ? addFDTerm(start, fdTermBetween(product.start_date, product.maturity_date))
            : "";
        setValues(
          emptyFDValues({
            bankName: account.bank_name,
            principal: deposit != null ? String(deposit) : product.principal != null ? String(product.principal) : "",
            interestRate: product.interest_rate_pa != null ? String(product.interest_rate_pa) : "",
            interestMethod: product.interest_method ?? "compound",
            compoundingFreq: product.compounding_freq ?? "quarterly",
            startDate: start,
            maturityDate: maturity,
            sourceAccountId: product.source_account_id,
            renewalMode: product.renewal_mode ?? "none",
          }),
        );
        const receipt = isGeneratedFDIdentifier(account.account_identifier) ? "" : ` ••••${account.account_identifier.slice(-4)}`;
        setCopiedFrom(`${account.account_label ?? account.bank_name}${receipt}`);
      } catch (e) {
        logger.error("Load FD to duplicate failed:", e);
        if (!cancelled) alert("Couldn't copy", formatError("Load the fixed deposit to copy", e));
      }
    })();
    return () => {
      cancelled = true;
    };
    // Load the copy once per FD; alert comes from context and mustn't re-run it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [duplicateOf]);

  const handleSave = useCallback(async () => {
    const errors = validateFDValues(values, { requireSource: true });
    if (errors.length > 0) {
      alert("Fix these fields", errors.join("\n"));
      return;
    }
    setSaving(true);
    try {
      const fdAccountId = await createFDAccount({
        user_id: DEFAULT_USER_ID,
        bank_name: values.bankName.trim(),
        account_label: values.name.trim() || undefined,
        account_identifier: values.receipt,
        principal: parseFloat(values.principal),
        interest_rate_pa: parseFloat(values.interestRate),
        interest_method: values.interestMethod,
        compounding_freq: values.interestMethod === "compound" ? values.compoundingFreq : undefined,
        start_date: values.startDate,
        maturity_date: values.maturityDate,
        source_account_id: values.sourceAccountId!,
        renewal_mode: values.renewalMode,
        maturity_amount_override: fdMaturityOverride(values),
      });
      if (values.bucketId) {
        try {
          await linkFDToBucket(fdAccountId, values.bucketId);
        } catch (e) {
          // The FD itself is saved; only the bucket link failed. Say so instead of losing the FD.
          logger.error("Link new FD to bucket failed:", e);
          alert(
            "FD saved",
            "The fixed deposit is saved, but it couldn't be linked to the bucket. Open it from Investments to try again.",
          );
        }
      }
      onSaved(fdAccountId);
    } catch (e) {
      alert("Couldn't save", formatError("Save fixed deposit", e));
    } finally {
      setSaving(false);
    }
  }, [values, alert, onSaved]);

  return (
    <>
      {copiedFrom && (
        <Text className="text-meta text-muted-foreground mb-3">
          A copy of {copiedFrom}, starting today. Change anything that&apos;s different.
        </Text>
      )}
      <FDFields values={values} onChange={onChange} />
      <Button title={saving ? "Saving…" : "Save fixed deposit"} onPress={handleSave} disabled={saving} className="mt-4" />
    </>
  );
}
