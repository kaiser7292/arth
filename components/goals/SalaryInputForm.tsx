import { useState } from "react";
import { View, Pressable } from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Card, Input, Text } from "@/components/ui";
import { useColorScheme } from "@/hooks/use-color-scheme";

import { Toggle, StatePicker } from "./salary-helpers";
import { formatAmount } from "@/utils/expense-validation";
import { getFYMonthLabels } from "@/utils/fiscal-year";
import { useTheme } from "@/hooks/use-theme";

// ─── Types ───────────────────────────────────────────────

export type MonthlyOverrides = Record<number, string>;

// ─── Props ────────────────────────────────────────────────

export interface SalaryInputFormProps {
  inputMode: "ctc" | "direct";

  // CTC mode fields
  ctc: string;
  onCtcChange: (v: string) => void;
  basicPct: string;
  onBasicPctChange: (v: string) => void;
  hraPct: string;
  onHraPctChange: (v: string) => void;
  isMetro: string;
  onIsMetroChange: (v: string) => void;
  epfMode: "full_basic" | "restricted";
  onEpfModeChange: (v: string) => void;
  epfInCTC: string;
  onEpfInCTCChange: (v: string) => void;
  gratuityInCTC: string;
  onGratuityInCTCChange: (v: string) => void;
  vpfMonthly: string;
  onVpfMonthlyChange: (v: string) => void;
  state: string | null;
  onStateChange: (v: string | null) => void;
  profTax: number;

  // Manual rupee-amount breakdown (v16.0.9)
  ctcMode: "percentage" | "manual";
  onCtcModeChange: (v: "percentage" | "manual") => void;
  manualBasic: string;
  onManualBasicChange: (v: string) => void;
  manualHra: string;
  onManualHraChange: (v: string) => void;
  manualSpecial: string;
  onManualSpecialChange: (v: string) => void;
  manualEmployerEPF: string;
  onManualEmployerEPFChange: (v: string) => void;
  manualGratuity: string;
  onManualGratuityChange: (v: string) => void;

  // Direct mode fields
  directMonthly: string;
  onDirectMonthlyChange: (v: string) => void;
  directAnnual: number;

  // Month-wise overrides (direct mode)
  monthlyOverrides?: MonthlyOverrides;
  onMonthlyOverridesChange?: (overrides: MonthlyOverrides) => void;
  fyStartMonth?: number;

  /** EPF wage ceiling (₹/month) for the selected year — labels the "Minimum" EPF option. */
  epfCeilingMonthly?: number;
  /**
   * Basic pay is under half of gross pay. The Labour Codes (from 21 Nov 2025) count the
   * excess allowances as wages for PF and gratuity, so the employer may restructure.
   */
  basicBelowHalf?: boolean;
}

// ─── Component ────────────────────────────────────────────

export function SalaryInputForm({
  inputMode,
  ctc,
  onCtcChange,
  basicPct,
  onBasicPctChange,
  hraPct,
  onHraPctChange,
  isMetro,
  onIsMetroChange,
  epfMode,
  onEpfModeChange,
  epfInCTC,
  onEpfInCTCChange,
  gratuityInCTC,
  onGratuityInCTCChange,
  vpfMonthly,
  onVpfMonthlyChange,
  state,
  onStateChange,
  profTax,
  ctcMode,
  onCtcModeChange,
  manualBasic,
  onManualBasicChange,
  manualHra,
  onManualHraChange,
  manualSpecial,
  onManualSpecialChange,
  manualEmployerEPF,
  onManualEmployerEPFChange,
  manualGratuity,
  onManualGratuityChange,
  directMonthly,
  onDirectMonthlyChange,
  directAnnual,
  monthlyOverrides,
  onMonthlyOverridesChange,
  fyStartMonth = 4,
  epfCeilingMonthly = 15000,
  basicBelowHalf = false,
}: SalaryInputFormProps) {
  const { colors } = useColorScheme();
  const theme = useTheme();
  const [showMonthWise, setShowMonthWise] = useState(false);

  if (inputMode === "direct") {
    const monthLabels = getFYMonthLabels(fyStartMonth);
    const overrides = monthlyOverrides ?? {};
    const hasAnyOverride = Object.keys(overrides).length > 0;
    const overrideCount = Object.keys(overrides).length;

    return (
      <>
        <Card className="mb-4">
          <View className="flex-row items-center mb-3">
            <View className="w-10 h-10 rounded-full items-center justify-center mr-3" style={{ backgroundColor: theme.alpha("primary", 0.08) }}>
              <Ionicons
                name="wallet-outline"
                size={20}
                color={theme.data.series[3]}
              />
            </View>
            <View>
              <Text className="text-body font-bold text-foreground">
                Monthly take-home
              </Text>
              <Text className="text-label text-muted-foreground">
                What reaches your bank each month
              </Text>
            </View>
          </View>

          <Input
            label="Usual take-home"
            value={directMonthly}
            onChangeText={onDirectMonthlyChange}
            keyboardType="numeric"
            formula
            placeholder="e.g. 150000"
          />

          {/* Customize by Month toggle */}
          <Pressable
            className="flex-row items-center justify-between mt-3 py-2"
            onPress={() => setShowMonthWise(!showMonthWise)}
          >
            <View className="flex-row items-center">
              <Ionicons
                name={showMonthWise ? "chevron-up" : "chevron-down"}
                size={16}
                color={theme.primary}
              />
              <Text
                className="text-label font-medium ml-1"
                style={{ color: theme.primary }}
              >
                Different in some months
              </Text>
              {hasAnyOverride && !showMonthWise && (
                <View
                  className="ml-2 px-1.5 py-0.5 rounded-full"
                  style={{ backgroundColor: theme.alpha("primary", 0.12) }}
                >
                  <Text
                    className="text-label font-semibold"
                    style={{ color: theme.primary }}
                  >
                    {overrideCount} customized
                  </Text>
                </View>
              )}
            </View>
            {hasAnyOverride && showMonthWise && (
              <Pressable
                onPress={() => onMonthlyOverridesChange?.({})}
                hitSlop={8}
              >
                <Text className="text-label text-danger">
                  Reset all
                </Text>
              </Pressable>
            )}
          </Pressable>

          {showMonthWise && (
            <View className="mt-1">
              <Text className="text-label text-faint-foreground mb-2">
                Override specific months. Empty = uses default above.
              </Text>
              {monthLabels.map((label, index) => {
                const overrideValue = overrides[index];
                const isOverridden = overrideValue !== undefined;

                return (
                  <View
                    key={index}
                    className="flex-row items-center mb-1.5"
                  >
                    <Text
                      className={`w-10 text-label font-medium ${
                        isOverridden
                          ? ""
                          : "text-muted-foreground"
                      }`}
                      style={isOverridden ? { color: theme.primary } : undefined}
                    >
                      {label}
                    </Text>
                    <View className="flex-1 mx-2">
                      <Input
                        value={isOverridden ? overrideValue : ""}
                        onChangeText={(v) => {
                          const next = { ...overrides };
                          if (v === "") {
                            delete next[index];
                          } else {
                            next[index] = v;
                          }
                          onMonthlyOverridesChange?.(next);
                        }}
                        keyboardType="numeric"
                        formula
                        placeholder={directMonthly || "0"}
                        containerClassName="mb-0"
                      />
                    </View>
                    {isOverridden && (
                      <Pressable
                        onPress={() => {
                          const next = { ...overrides };
                          delete next[index];
                          onMonthlyOverridesChange?.(next);
                        }}
                        hitSlop={8}
                        className="w-7 h-7 items-center justify-center"
                      >
                        <Ionicons
                          name="close-circle"
                          size={16}
                          color={theme.mutedForeground}
                        />
                      </Pressable>
                    )}
                  </View>
                );
              })}
            </View>
          )}
        </Card>

        {/* Direct mode summary */}
        {directAnnual > 0 && (
          <Card className="mb-4">
            <View className="items-center py-2">
              <Text className="text-label font-semibold tracking-wider uppercase text-muted-foreground mb-1">
                Take-home this year
              </Text>
              <Text className="text-display font-bold text-success">
                {formatAmount(directAnnual)}
              </Text>
              <Text className="text-meta text-muted-foreground mt-0.5">
                {formatAmount(directAnnual / 12)} a month on average
              </Text>
              {hasAnyOverride && (
                <Text className="text-label text-faint-foreground mt-1">
                  {overrideCount} month{overrideCount > 1 ? "s" : ""} set differently
                </Text>
              )}
            </View>
          </Card>
        )}

        {/* Empty state for direct mode */}
        {directAnnual <= 0 && (
          <Card className="mb-4">
            <View className="items-center py-6">
              <View className="w-14 h-14 rounded-full items-center justify-center mb-3" style={{ backgroundColor: theme.alpha("primary", 0.08) }}>
                <Ionicons
                  name="wallet-outline"
                  size={28}
                  color={theme.data.series[3]}
                />
              </View>
              <Text className="text-body font-medium text-foreground mb-1">
                Enter your salary
              </Text>
              <Text className="text-meta text-muted-foreground text-center px-4">
                Enter your monthly take-home salary. No tax calculation
                needed - just the amount you receive.
              </Text>
            </View>
          </Card>
        )}
      </>
    );
  }

  // CTC mode
  return (
    <>
      {/* CTC Input */}
      <Card className="mb-4">
        <View className="flex-row items-center mb-3">
          <View className="w-10 h-10 rounded-full items-center justify-center mr-3" style={{ backgroundColor: theme.alpha("primary", 0.08) }}>
            <Ionicons
              name="cash-outline"
              size={20}
              color={theme.data.series[3]}
            />
          </View>
          <View>
            <Text className="text-body font-bold text-foreground">
              Annual CTC
            </Text>
            <Text className="text-label text-muted-foreground">
              Enter your cost-to-company
            </Text>
          </View>
        </View>

        <Input
          label="Annual CTC"
          value={ctc}
          onChangeText={onCtcChange}
          keyboardType="numeric"
          formula
          placeholder="e.g. 2000000"
          containerClassName="mb-3"
        />

        <Toggle
          label="How to split it"
          options={[
            { label: "By Percentage", value: "percentage" },
            { label: "Manual Amounts", value: "manual" },
          ]}
          value={ctcMode}
          onChange={(v) => onCtcModeChange(v as "percentage" | "manual")}
        />

        {ctcMode === "percentage" ? (
          <View className="flex-row">
            <View className="flex-1 mr-2">
              <Input
                label="Basic %"
                value={basicPct}
                onChangeText={onBasicPctChange}
                keyboardType="numeric"
                placeholder="40"
              />
            </View>
            <View className="flex-1">
              <Input
                label="HRA, % of basic"
                value={hraPct}
                onChangeText={onHraPctChange}
                keyboardType="numeric"
                placeholder="50"
              />
            </View>
          </View>
        ) : (
          <View>
            <Text className="text-label text-muted-foreground mb-2">
              Enter rupee amounts from your offer letter. Leave Special Allowance blank to auto-fill from remainder.
            </Text>
            <Input
              label="Basic"
              value={manualBasic}
              onChangeText={onManualBasicChange}
              keyboardType="numeric"
              formula
              placeholder="e.g. 800000"
              containerClassName="mb-2"
            />
            <Input
              label="HRA"
              value={manualHra}
              onChangeText={onManualHraChange}
              keyboardType="numeric"
              formula
              placeholder="e.g. 400000"
              containerClassName="mb-2"
            />
            <Input
              label="Special allowance (optional)"
              value={manualSpecial}
              onChangeText={onManualSpecialChange}
              keyboardType="numeric"
              formula
              placeholder="auto from remainder"
              containerClassName="mb-2"
            />
            <Input
              label="Employer EPF"
              value={manualEmployerEPF}
              onChangeText={onManualEmployerEPFChange}
              keyboardType="numeric"
              formula
              placeholder="e.g. 21600"
              containerClassName="mb-2"
            />
            <Input
              label="Gratuity"
              value={manualGratuity}
              onChangeText={onManualGratuityChange}
              keyboardType="numeric"
              formula
              placeholder="e.g. 38480"
            />
          </View>
        )}
      </Card>

      {basicBelowHalf && (
        <View
          className="flex-row items-start px-3 py-2.5 rounded-control mb-4"
          style={{ backgroundColor: theme.alpha("warning", 0.08) }}
        >
          <Ionicons name="alert-circle-outline" size={16} color={theme.warning} />
          <Text className="text-label text-muted-foreground ml-2 flex-1">
            Basic pay is under half of your gross pay. Under the new Labour Codes (from 21 Nov 2025),
            basic + DA must be at least 50% of pay for PF and gratuity, so your employer may raise
            basic. That means more PF and gratuity and slightly lower take-home. Check your latest
            salary slip.
          </Text>
        </View>
      )}

      {/* EPF & Settings */}
      <Card title="EPF and settings" className="mb-4">
        <Toggle
          label="EPF on"
          options={[
            { label: `Minimum (${Math.round(epfCeilingMonthly / 1000)}K)`, value: "restricted" },
            { label: "12% of Basic Pay", value: "full_basic" },
          ]}
          value={epfMode}
          onChange={onEpfModeChange}
        />

        <Toggle
          label="Employer EPF part of CTC?"
          options={[
            { label: "Yes", value: "yes" },
            { label: "No", value: "no" },
          ]}
          value={epfInCTC}
          onChange={onEpfInCTCChange}
        />

        <Toggle
          label="Gratuity part of CTC?"
          options={[
            { label: "Yes", value: "yes" },
            { label: "No", value: "no" },
          ]}
          value={gratuityInCTC}
          onChange={onGratuityInCTCChange}
        />

        <Toggle
          label="Live in a metro?"
          options={[
            { label: "Yes", value: "yes" },
            { label: "No", value: "no" },
          ]}
          value={isMetro}
          onChange={onIsMetroChange}
        />

        <Input
          label="Voluntary PF, a month"
          value={vpfMonthly}
          onChangeText={onVpfMonthlyChange}
          keyboardType="numeric"
          formula
          placeholder="0"
          containerClassName="mb-3"
        />

        <StatePicker value={state} onChange={onStateChange} />
        <View className="flex-row items-center px-1">
          <Ionicons
            name="information-circle-outline"
            size={14}
            color={theme.mutedForeground}
          />
          <Text className="text-label text-faint-foreground ml-1">
            Professional Tax: {formatAmount(profTax)}/year
          </Text>
        </View>
      </Card>
    </>
  );
}
