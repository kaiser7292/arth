import { View } from "react-native";
import { useColorScheme } from "@/hooks/use-color-scheme";
import { Card, CollapsibleSection, Input, Money, Text } from "@/components/ui";
import { formatAmount } from "@/utils/expense-validation";
import type { SalaryCalculation, CapitalGainsTaxResult, BonusTaxResult } from "@/services/tax-engine";
import { BreakdownRow } from "./salary-helpers";
import { useTheme } from "@/hooks/use-theme";

// ─── Old Regime Deductions (CTC mode only) ────────────────

export interface OldRegimeDeductionsProps {
  deductions80C: string;
  onDeductions80CChange: (v: string) => void;
  deductions80D: string;
  onDeductions80DChange: (v: string) => void;
  hraExemption: string;
  onHraExemptionChange: (v: string) => void;
  homeLoan: string;
  onHomeLoanChange: (v: string) => void;
  otherDeductions: string;
  onOtherDeductionsChange: (v: string) => void;
  /** HRA exemption is salary-only; hidden for business income. Default true. */
  showHra?: boolean;
}

export function OldRegimeDeductions({
  deductions80C,
  onDeductions80CChange,
  deductions80D,
  onDeductions80DChange,
  hraExemption,
  onHraExemptionChange,
  homeLoan,
  onHomeLoanChange,
  otherDeductions,
  onOtherDeductionsChange,
  showHra = true,
}: OldRegimeDeductionsProps) {
  return (
    <Card className="mb-4">
      <CollapsibleSection
        title="Old-regime deductions"
        storageKey="salary_old_regime"
        defaultExpanded={false}
        icon="document-text-outline"
      >
        <View className="pt-2">
          <Text className="text-label text-muted-foreground mb-2">
            These only affect the Old Tax Regime calculation.
          </Text>
          <Input
            label="80C: PPF, ELSS, insurance (up to ₹1.5L)"
            value={deductions80C}
            onChangeText={onDeductions80CChange}
            keyboardType="numeric" formula
            placeholder="0"
            containerClassName="mb-2"
          />
          <Input
            label="80D: health insurance (up to ₹75K)"
            value={deductions80D}
            onChangeText={onDeductions80DChange}
            keyboardType="numeric" formula
            placeholder="0"
            containerClassName="mb-2"
          />
          {showHra && (
            <Input
              label="HRA exemption, a year"
              value={hraExemption}
              onChangeText={onHraExemptionChange}
              keyboardType="numeric" formula
              placeholder="0"
              containerClassName="mb-2"
            />
          )}
          <Input
            label="Interest on your own home loan (up to ₹2L)"
            value={homeLoan}
            onChangeText={onHomeLoanChange}
            keyboardType="numeric" formula
            placeholder="0"
            containerClassName="mb-2"
          />
          <Input
            label="Other deductions"
            value={otherDeductions}
            onChangeText={onOtherDeductionsChange}
            keyboardType="numeric" formula
            placeholder="0"
          />
        </View>
      </CollapsibleSection>
    </Card>
  );
}

// ─── Annual Deductions Summary (CTC mode result) ──────────

export interface AnnualDeductionsProps {
  calculation: SalaryCalculation;
}

export function AnnualDeductions({ calculation }: AnnualDeductionsProps) {
  return (
    <Card title="Taken from your salary" className="mb-4">
      <BreakdownRow
        label="Income tax"
        annual={
          calculation.selectedRegime === "new"
            ? calculation.newRegimeTax.totalTax
            : calculation.oldRegimeTax.totalTax
        }
      />
      <BreakdownRow
        label="Your EPF and VPF"
        annual={calculation.epf.totalDeducted}
      />
      <BreakdownRow
        label="Professional tax"
        annual={calculation.professionalTaxAnnual}
      />
      <View className="border-t border-border my-1" />
      <BreakdownRow
        label="Total"
        annual={
          (calculation.selectedRegime === "new"
            ? calculation.newRegimeTax.totalTax
            : calculation.oldRegimeTax.totalTax) +
          calculation.epf.totalDeducted +
          calculation.professionalTaxAnnual
        }
        highlight
      />
    </Card>
  );
}

// ─── Bonus (Salary page) and investment gains (Extra income page) ────────

export interface BonusCardProps {
  expectedBonus: string;
  onExpectedBonusChange: (v: string) => void;
  bonusTaxResult: BonusTaxResult | null;
}

/** The year's expected bonus: salary income, so it sits with the salary. */
export function BonusCard({ expectedBonus, onExpectedBonusChange, bonusTaxResult }: BonusCardProps) {
  const theme = useTheme();
  return (
    <Card className="mb-4">
      <Input
        label="Bonus you expect this year"
        value={expectedBonus}
        onChangeText={onExpectedBonusChange}
        keyboardType="numeric" formula
        placeholder="e.g. 200000"
        containerClassName="mb-1"
      />
      {bonusTaxResult && bonusTaxResult.grossBonus > 0 ? (
        <View className="mt-1 px-2 py-2 rounded-control" style={{ backgroundColor: theme.alpha("primary", 0.08) }}>
          <Text className="text-label text-muted-foreground">
            {formatAmount(bonusTaxResult.grossBonus)} before tax{" "}
            <Text className="text-danger">
              → tax {formatAmount(bonusTaxResult.taxOnBonus)} ({bonusTaxResult.effectiveRate}%)
            </Text>
            {" → "}
            <Text className="font-semibold text-success">
              you keep {formatAmount(bonusTaxResult.netBonus)}
            </Text>
          </Text>
        </View>
      ) : (
        <Text className="text-meta text-muted-foreground mt-1">Before tax. It&apos;s taxed at your highest slab and added to the year, not to a month.</Text>
      )}
    </Card>
  );
}

export interface InvestmentGainsProps {
  cgEquityLtcg: string;
  onCgEquityLtcgChange: (v: string) => void;
  cgEquityStcg: string;
  onCgEquityStcgChange: (v: string) => void;
  cgDebt: string;
  onCgDebtChange: (v: string) => void;
  cgFd: string;
  onCgFdChange: (v: string) => void;
  cgGold: string;
  onCgGoldChange: (v: string) => void;
  cgRealEstate: string;
  cgCrypto: string;
  onCgCryptoChange: (value: string) => void;
  onCgRealEstateChange: (v: string) => void;
  capitalGainsTaxResult: CapitalGainsTaxResult | null;
}

/** Gains from selling investments, and interest, each at its own tax rate. */
export function InvestmentGains({
  cgEquityLtcg,
  onCgEquityLtcgChange,
  cgEquityStcg,
  onCgEquityStcgChange,
  cgDebt,
  onCgDebtChange,
  cgFd,
  onCgFdChange,
  cgGold,
  onCgGoldChange,
  cgRealEstate,
  cgCrypto,
  onCgCryptoChange,
  onCgRealEstateChange,
  capitalGainsTaxResult,
}: InvestmentGainsProps) {
  const theme = useTheme();
  const net = capitalGainsTaxResult?.totalNet ?? 0;
  return (
    <Card className="mb-4">
      <CollapsibleSection
        title="Investment gains"
        storageKey="salary_additional_income"
        defaultExpanded={false}
        icon="trending-up-outline"
        rightContent={
          net > 0 ? (
            <Text className="text-label font-medium text-success mr-2">
              +{formatAmount(net)}
            </Text>
          ) : undefined
        }
      >
        <View className="pt-2">
          <Text className="text-label text-muted-foreground mb-3">
            What you expect to make from selling investments this year, and interest earned. Each is taxed at its own rate.
          </Text>

          <Input
            label="Shares and equity funds, held over a year (12.5%, first ₹1.25L free)"
            value={cgEquityLtcg}
            onChangeText={onCgEquityLtcgChange}
            keyboardType="numeric" formula
            placeholder="0"
            containerClassName="mb-2"
          />
          <Input
            label="Shares and equity funds, held under a year (20%)"
            value={cgEquityStcg}
            onChangeText={onCgEquityStcgChange}
            keyboardType="numeric" formula
            placeholder="0"
            containerClassName="mb-2"
          />
          <Input
            label="Debt funds (your slab rate)"
            value={cgDebt}
            onChangeText={onCgDebtChange}
            keyboardType="numeric" formula
            placeholder="0"
            containerClassName="mb-2"
          />
          <Input
            label="FD and savings interest (your slab rate)"
            value={cgFd}
            onChangeText={onCgFdChange}
            keyboardType="numeric" formula
            placeholder="0"
            containerClassName="mb-2"
          />
          <Input
            label="Gold, held over two years (12.5%)"
            value={cgGold}
            onChangeText={onCgGoldChange}
            keyboardType="numeric" formula
            placeholder="0"
            containerClassName="mb-2"
          />
          <Input
            label="Property, held over two years (12.5%)"
            value={cgRealEstate}
            onChangeText={onCgRealEstateChange}
            keyboardType="numeric" formula
            placeholder="0"
            containerClassName="mb-2"
          />
          <Input
            label="Crypto (30%)"
            value={cgCrypto}
            onChangeText={onCgCryptoChange}
            keyboardType="numeric" formula
            placeholder="0"
            containerClassName="mb-1"
          />

          {/* CG Tax Summary */}
          {capitalGainsTaxResult && capitalGainsTaxResult.items.length > 0 && (
            <View className="mt-2 px-2 py-2 rounded-control" style={{ backgroundColor: theme.alpha("primary", 0.08) }}>
              {capitalGainsTaxResult.items.map((item) => (
                <View key={item.label} className="flex-row items-center justify-between py-1">
                  <Text className="text-label text-muted-foreground flex-1">
                    {item.label} ({item.rate})
                  </Text>
                  <Text className="text-label text-danger w-20 text-right">
                    <Money value={-item.tax} />
                  </Text>
                  <Text className="text-label font-medium text-foreground w-24 text-right">
                    {formatAmount(item.net)}
                  </Text>
                </View>
              ))}
              <View className="border-t border-border my-1" />
              <View className="flex-row items-center justify-between py-1">
                <Text className="text-label font-semibold text-foreground flex-1">
                  Total
                </Text>
                <Text className="text-label font-semibold text-danger w-20 text-right">
                  <Money value={-capitalGainsTaxResult.totalTax} />
                </Text>
                <Text className="text-label font-bold text-success w-24 text-right">
                  {formatAmount(capitalGainsTaxResult.totalNet)}
                </Text>
              </View>
            </View>
          )}
        </View>
      </CollapsibleSection>
    </Card>
  );
}
