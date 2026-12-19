import { useEffect, useMemo, useState } from "react";
import { Pressable, View } from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Card, Input, Text } from "@/components/ui";
import { CalendarModal } from "@/components/ui/CalendarModal";
import { AccountPickerSheet } from "@/components/expense/AccountPickerSheet";
import { BankPicker } from "@/components/account/BankPicker";
import { BucketLinkPicker } from "@/components/account/BucketLinkPicker";
import { FDTermInput } from "@/components/account/FDTermInput";
import { FDRenewalPicker } from "@/components/account/FDRenewalPicker";
import { defaultFDName, type FDRenewalMode } from "@/services/investment-accounts";
import { computeFDMaturityValue, type CompoundingFreq, type InterestMethod } from "@/services/investment-engine";
import { getAccountById } from "@/services/financial-account";
import { formatAmount } from "@/utils/format";
import { formatDate } from "@/utils/date";
import { useTheme } from "@/hooks/use-theme";
import { tint } from "@/constants/brand";

/**
 * One set of fixed-deposit fields for every FD form (owner, Dec 2026: "make the creation and
 * edit form consistent"): Add / Duplicate (FDForm), Mark as fixed deposit (MarkAsFDSheet) and
 * Edit (CompleteFDDetailsSheet). Same cards, same order, same labels everywhere; each form only
 * says which fields are fixed. Name and receipt number are optional.
 */

export interface FDFieldValues {
  bankName: string;
  /** Blank = defaultFDName(bankName). */
  name: string;
  /** Blank = Arth makes one up (services/investment-accounts.ts fdIdentifierOrNew). */
  receipt: string;
  principal: string;
  interestRate: string;
  interestMethod: InterestMethod;
  compoundingFreq: CompoundingFreq;
  startDate: string;
  /** "" when not set. */
  maturityDate: string;
  sourceAccountId: string | null;
  renewalMode: FDRenewalMode;
  bucketId: string | null;
  /** The bank's maturity amount when it differs from Arth's; null = use Arth's. */
  correctedMaturity: string | null;
}

export function emptyFDValues(over: Partial<FDFieldValues> = {}): FDFieldValues {
  return {
    bankName: "",
    name: "",
    receipt: "",
    principal: "",
    interestRate: "",
    interestMethod: "compound",
    compoundingFreq: "quarterly",
    startDate: "",
    maturityDate: "",
    sourceAccountId: null,
    renewalMode: "none",
    bucketId: null,
    correctedMaturity: null,
    ...over,
  };
}

/** Which fields a form shows but doesn't let change. */
export interface FDFieldLocks {
  /** Principal: set by the bank debit (Mark as FD) or matured. */
  principal?: boolean;
  /** Start date: set by the bank debit, or the deposit is already recorded. */
  startDate?: boolean;
  /** Funded from: set by the bank debit, or the deposit is already recorded. */
  source?: boolean;
  /** Rate, interest type, maturity and renewal: the FD has matured. */
  terms?: boolean;
}

export interface FDValidateOptions {
  /** Rate and maturity may both be left blank (Mark as FD: add them later). */
  rateOptional?: boolean;
  /** A funded-from account must be picked. */
  requireSource?: boolean;
}

/** Everything wrong with the values, as sentences. Empty when they can be saved. */
export function validateFDValues(v: FDFieldValues, opts: FDValidateOptions = {}): string[] {
  const errors: string[] = [];
  if (!v.bankName.trim()) errors.push("Bank name is required.");
  const p = parseFloat(v.principal);
  if (!(p > 0)) errors.push("Principal must be a positive amount.");
  const hasRate = v.interestRate.trim() !== "";
  const r = parseFloat(v.interestRate);
  if (hasRate && !(r > 0)) errors.push("Interest rate must be a positive number.");
  if (opts.rateOptional) {
    if (hasRate && !v.maturityDate) errors.push("Maturity date is required if you enter an interest rate.");
    if (v.maturityDate && !hasRate) errors.push("Interest rate is required if you set a maturity date.");
  } else {
    if (!hasRate) errors.push("Interest rate is required.");
    if (!v.maturityDate) errors.push("Maturity date or term is required.");
  }
  if (v.maturityDate && v.startDate && v.maturityDate <= v.startDate) errors.push("Maturity date must be after the start date.");
  if (opts.requireSource && !v.sourceAccountId) errors.push("Choose which account this FD was funded from (and will pay back to).");
  if (v.correctedMaturity != null && !(parseFloat(v.correctedMaturity) > 0)) {
    errors.push("The corrected maturity amount must be a positive number.");
  }
  return errors;
}

/**
 * Arth's maturity amount for these values, or null while they're incomplete. `onPrincipal`: what
 * earns interest when it isn't the principal shown (an FD after a partial withdrawal).
 */
export function projectedFDMaturity(v: FDFieldValues, onPrincipal?: number): number | null {
  const p = onPrincipal ?? parseFloat(v.principal);
  const r = parseFloat(v.interestRate);
  if (!(p > 0) || !(r > 0) || !v.maturityDate || !v.startDate || v.maturityDate <= v.startDate) return null;
  return computeFDMaturityValue({
    principal: p,
    interest_rate_pa: r,
    start_date: v.startDate,
    maturity_date: v.maturityDate,
    interest_method: v.interestMethod,
    compounding_freq: v.compoundingFreq,
  });
}

/** The corrected maturity amount to store: only one that differs from Arth's figure. */
export function fdMaturityOverride(v: FDFieldValues): number | null {
  if (v.correctedMaturity == null) return null;
  const corrected = parseFloat(v.correctedMaturity);
  if (!(corrected > 0)) return null;
  const projected = projectedFDMaturity(v);
  return projected != null && Math.abs(corrected - projected) < 0.01 ? null : corrected;
}

const COMPOUNDING_OPTIONS: { value: CompoundingFreq; label: string }[] = [
  { value: "monthly", label: "Monthly" },
  { value: "quarterly", label: "Quarterly" },
  { value: "annually", label: "Annually" },
];

const sectionLabel = "text-label font-semibold uppercase tracking-wider text-muted-foreground mb-2";

interface FDFieldsProps {
  values: FDFieldValues;
  onChange: (patch: Partial<FDFieldValues>) => void;
  locks?: FDFieldLocks;
  /** Shown under the interest heading: rate and maturity can wait (Mark as FD). */
  rateOptional?: boolean;
  /** The bucket already linked, listed even when it's from a past year. */
  keepBucketId?: string | null;
  /** What earns interest, when it isn't the principal shown (after a partial withdrawal). */
  earningPrincipal?: number;
}

export function FDFields({ values: v, onChange, locks = {}, rateOptional, keepBucketId, earningPrincipal }: FDFieldsProps) {
  const theme = useTheme();
  const [showStartPicker, setShowStartPicker] = useState(false);
  const [showAccountPicker, setShowAccountPicker] = useState(false);
  const [sourceLabel, setSourceLabel] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (!v.sourceAccountId) {
      setSourceLabel(null);
      return;
    }
    getAccountById(v.sourceAccountId)
      .then((a) => {
        if (!cancelled) setSourceLabel(a ? (a.account_label ?? `${a.bank_name} ••••${a.account_identifier}`) : null);
      })
      .catch(() => {
        if (!cancelled) setSourceLabel(null);
      });
    return () => {
      cancelled = true;
    };
  }, [v.sourceAccountId]);

  const p = earningPrincipal ?? parseFloat(v.principal);
  const projected = useMemo(() => projectedFDMaturity(v, earningPrincipal), [v, earningPrincipal]);
  const terms = !locks.terms;

  const chip = (active: boolean, enabled: boolean) => ({
    backgroundColor: active ? tint(theme.primary, 0.13) : theme.card,
    borderColor: active ? theme.primary : theme.border,
    opacity: enabled ? 1 : 0.6,
  });

  const readOnlyRow = (text: string, icon: keyof typeof Ionicons.glyphMap) => (
    <View
      className="flex-row items-center justify-between border border-border rounded-control px-3 py-3"
      style={{ opacity: 0.6 }}
    >
      <Text className="text-meta text-foreground">{text}</Text>
      <Ionicons name={icon} size={18} color={theme.mutedForeground} />
    </View>
  );

  return (
    <>
      {/* 1. Which deposit */}
      <Card>
        <BankPicker value={v.bankName} onChange={(bankName) => onChange({ bankName })} className="mb-2" />
        <Input
          label="Name (optional)"
          value={v.name}
          onChangeText={(name) => onChange({ name })}
          placeholder={defaultFDName(v.bankName.trim() || "Bank", v.maturityDate)}
          maxLength={50}
        />
        <Input
          label="Receipt number (optional)"
          value={v.receipt}
          onChangeText={(receipt) => onChange({ receipt })}
          placeholder="As on the FD receipt"
          autoCapitalize="characters"
          autoCorrect={false}
        />
        <Text className="text-label text-faint-foreground">
          With the receipt number, Arth can match the bank&apos;s closing message to this FD by number. Without it, by amount.
        </Text>
      </Card>

      {/* 2. Amount and interest */}
      <Card className="mt-3">
        <Input
          label="Principal amount"
          value={v.principal}
          onChangeText={(principal) => onChange({ principal })}
          placeholder="e.g. 100000"
          keyboardType="numeric"
          prefix="₹"
          editable={!locks.principal}
          formula={!locks.principal}
        />
        {rateOptional && (
          <Text className="text-label text-faint-foreground mb-2">
            Rate and maturity are optional here. Add them later from the FD if the receipt isn&apos;t to hand.
          </Text>
        )}
        <Input
          label="Interest rate (% per year)"
          value={v.interestRate}
          onChangeText={(interestRate) => onChange({ interestRate })}
          placeholder="e.g. 7.1"
          keyboardType="numeric"
          editable={terms}
        />

        <Text className={`${sectionLabel} mt-2`}>Interest type</Text>
        <View className="flex-row gap-2 mb-3">
          {([{ value: "compound", label: "Compound" }, { value: "simple", label: "Simple" }] as const).map((opt) => {
            const active = v.interestMethod === opt.value;
            return (
              <Pressable
                key={opt.value}
                onPress={() => terms && onChange({ interestMethod: opt.value })}
                className="flex-1 py-2.5 rounded-control items-center border"
                style={chip(active, terms)}
                accessibilityRole="radio"
                accessibilityState={{ selected: active, disabled: !terms }}
              >
                <Text className="text-body font-semibold" style={{ color: active ? theme.primary : theme.mutedForeground }}>
                  {opt.label}
                </Text>
              </Pressable>
            );
          })}
        </View>

        {v.interestMethod === "compound" && (
          <>
            <Text className={sectionLabel}>Compounding frequency</Text>
            <View className="flex-row gap-2 mb-1">
              {COMPOUNDING_OPTIONS.map((opt) => {
                const active = v.compoundingFreq === opt.value;
                return (
                  <Pressable
                    key={opt.value}
                    onPress={() => terms && onChange({ compoundingFreq: opt.value })}
                    className="flex-1 py-2.5 rounded-control items-center border"
                    style={chip(active, terms)}
                    accessibilityRole="radio"
                    accessibilityState={{ selected: active, disabled: !terms }}
                  >
                    <Text className="text-body font-semibold" style={{ color: active ? theme.primary : theme.mutedForeground }}>
                      {opt.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </>
        )}
      </Card>

      {/* 3. Dates */}
      <Card className="mt-3">
        <Text className={sectionLabel}>Starts</Text>
        <View className="mb-3">
          {locks.startDate ? (
            readOnlyRow(v.startDate ? formatDate(v.startDate) : "—", "calendar-outline")
          ) : (
            <Pressable
              onPress={() => setShowStartPicker(true)}
              className="flex-row items-center justify-between border border-border rounded-control px-3 py-3"
              accessibilityRole="button"
            >
              <Text className="text-meta text-foreground">{v.startDate ? formatDate(v.startDate) : "Select start date"}</Text>
              <Ionicons name="calendar-outline" size={18} color={theme.mutedForeground} />
            </Pressable>
          )}
        </View>
        {terms && v.startDate ? (
          <FDTermInput startDate={v.startDate} value={v.maturityDate} onChange={(maturityDate) => onChange({ maturityDate })} />
        ) : (
          <>
            <Text className={sectionLabel}>Matures</Text>
            {readOnlyRow(v.maturityDate ? formatDate(v.maturityDate) : "No maturity date", "calendar-outline")}
          </>
        )}
      </Card>

      {/* 4. Where the money comes from and goes back to */}
      <Card className="mt-3">
        <Text className={sectionLabel}>Funded from / pays back to</Text>
        {locks.source ? (
          readOnlyRow(sourceLabel ?? "—", "lock-closed-outline")
        ) : (
          <Pressable
            onPress={() => setShowAccountPicker(true)}
            className="flex-row items-center justify-between border border-border rounded-control px-3 py-3"
            accessibilityRole="button"
          >
            <Text className="text-meta" style={{ color: sourceLabel ? theme.foreground : theme.mutedForeground }}>
              {sourceLabel ?? "Select account"}
            </Text>
            <Ionicons name="chevron-forward" size={18} color={theme.mutedForeground} />
          </Pressable>
        )}
        <Text className="text-label text-faint-foreground mt-1.5">
          The deposit moves out of this account. At maturity the principal comes back as a transfer, and only the interest counts as income.
        </Text>
      </Card>

      {/* 5. At maturity */}
      {terms && (
        <Card className="mt-3">
          <FDRenewalPicker value={v.renewalMode} onChange={(renewalMode) => onChange({ renewalMode })} />
        </Card>
      )}

      {/* 6. Investment bucket */}
      <BucketLinkPicker
        value={v.bucketId}
        onChange={(bucketId) => onChange({ bucketId })}
        keepBucketId={keepBucketId}
        className="mt-3"
      />

      {/* 7. Maturity amount, and the bank's figure when it differs */}
      {(projected != null || v.correctedMaturity != null) && (
        <Card className="mt-3">
          {v.correctedMaturity == null ? (
            <>
              <View className="flex-row justify-between items-end">
                <View>
                  <Text className="text-label font-semibold uppercase tracking-wider text-muted-foreground mb-1">Maturity amount</Text>
                  <Text className="text-heading font-bold" style={{ color: theme.success }}>
                    {formatAmount(projected!)}
                  </Text>
                </View>
                <View className="items-end">
                  <Text className="text-label text-muted-foreground mb-1">Interest</Text>
                  <Text className="text-body font-semibold text-foreground">{formatAmount(projected! - p)}</Text>
                </View>
              </View>
              <Pressable
                onPress={() => onChange({ correctedMaturity: projected!.toFixed(0) })}
                className="mt-3"
                accessibilityRole="button"
              >
                <Text className="text-body font-medium" style={{ color: theme.primary }}>
                  {"Bank's figure differs? Correct it"}
                </Text>
              </Pressable>
            </>
          ) : (
            <>
              <Text className={sectionLabel}>As on your FD receipt</Text>
              <View className="flex-row gap-2">
                <Input formula
                  label="Maturity amount"
                  value={v.correctedMaturity}
                  onChangeText={(t) => onChange({ correctedMaturity: t })}
                  keyboardType="numeric"
                  containerClassName="flex-1"
                />
                <Input formula
                  label="Interest"
                  value={(() => {
                    const m = parseFloat(v.correctedMaturity);
                    return Number.isFinite(m) && p > 0 ? (m - p).toFixed(2).replace(/\.00$/, "") : "";
                  })()}
                  onChangeText={(t) => {
                    const i = parseFloat(t);
                    onChange({ correctedMaturity: Number.isFinite(i) && p > 0 ? (p + i).toFixed(2).replace(/\.00$/, "") : "" });
                  }}
                  keyboardType="numeric"
                  containerClassName="flex-1"
                />
              </View>
              {projected != null && <Text className="text-label text-faint-foreground">Arth worked out {formatAmount(projected)}.</Text>}
              <Pressable onPress={() => onChange({ correctedMaturity: null })} className="mt-2" accessibilityRole="button">
                <Text className="text-body font-medium" style={{ color: theme.primary }}>
                  {"Use Arth's figure"}
                </Text>
              </Pressable>
            </>
          )}
        </Card>
      )}

      <CalendarModal
        visible={showStartPicker}
        onClose={() => setShowStartPicker(false)}
        value={v.startDate}
        onChange={(d) => {
          onChange({ startDate: d });
          setShowStartPicker(false);
        }}
        maximumDate={null}
      />
      <AccountPickerSheet
        visible={showAccountPicker}
        onSelect={async (accountId) => {
          setShowAccountPicker(false);
          const patch: Partial<FDFieldValues> = { sourceAccountId: accountId };
          // Most FDs are opened with the bank that holds the funding account.
          if (!v.bankName.trim()) {
            try {
              const a = await getAccountById(accountId);
              if (a && a.account_type !== "wallet") patch.bankName = a.bank_name;
            } catch {
              // leave the bank as it is
            }
          }
          onChange(patch);
        }}
        onClose={() => setShowAccountPicker(false)}
        title="Funded from / pays back to"
        filterTypes={["savings", "wallet"]}
      />
    </>
  );
}
