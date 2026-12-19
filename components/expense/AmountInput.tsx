import { View } from "react-native";
import { FORMULA_KEYBOARD, Input, Text, useFormulaText } from "@/components/ui";
import { isFormulaMode } from "@/utils/formula";
import { formatAmount } from "@/utils/format";
import { useTheme } from "@/hooks/use-theme";

interface AmountInputProps {
  value: string;
  onChangeText: (text: string) => void;
  error?: string;
  autoFocus?: boolean;
}

/** Enforce max 2 decimal places while typing (skipped for a sum). */
function cap2Decimals(text: string): string {
  const dotIndex = text.indexOf(".");
  if (dotIndex === -1) return text;
  return text.slice(0, dotIndex + 3);
}

/**
 * Large prominent amount input with INR currency prefix.
 *
 * Typing a sum (500+790, or the older =500+790) works it out:
 * - A live preview shows the result below
 * - The parent is handed the worked-out number on every keystroke, so Save works with the
 *   keyboard still up; leaving the box replaces the sum with the number
 *
 * Supports full BODMAS precedence, parentheses, and % (postfix, = /100):
 *   5000+2500        → 7500
 *   10000*18%        → 1800
 *   (1+18%)*5000     → 5900
 *   50000-12500/2    → 43750
 */
export function AmountInput({
  value,
  onChangeText,
  error,
  autoFocus,
}: AmountInputProps) {
  const theme = useTheme();
  const f = useFormulaText({ enabled: true, value, onChangeText });
  const inFormula = f.inFormula;
  const hasExpr = f.hasExpr;
  const ready = f.ready;
  const formulaResult = f.result;
  const formulaValid = formulaResult !== null;
  const shown = typeof f.shown === "string" ? f.shown : value;

  const handleChange = (text: string) => f.handleChange(isFormulaMode(text) ? text : cap2Decimals(text));

  return (
    <View className="items-center mb-6">
      <Text className="text-meta text-muted-foreground mb-1">
        Amount
      </Text>
      <View className="flex-row items-center">
        {/* ₹ prefix — dimmed in formula mode since user is typing an expression */}
        <Text
          className={`text-display font-bold mr-1 ${inFormula ? "text-faint-foreground" : "text-faint-foreground"}`}
        >
          {"₹"}
        </Text>
        <Input
          value={shown}
          onChangeText={handleChange}
          onFocus={f.handleFocus}
          onBlur={f.handleBlur}
          placeholder={inFormula ? "expression…" : "0"}
          // The full keyboard, so sums (5000+2500*2) can be typed; on iPhone it opens on its
          // number-and-symbols page.
          keyboardType={FORMULA_KEYBOARD}
          maxLength={inFormula ? 80 : 15}
          error={inFormula ? undefined : error}
          className={`text-display font-bold text-center border-0 bg-transparent px-0 py-0 ${
            inFormula ? "min-w-[200px]" : "min-w-[120px]"
          }`}
          autoFocus={autoFocus}
          autoCapitalize="none"
          autoCorrect={false}
        />
      </View>

      {/* Formula result preview */}
      {inFormula && ready && (
        <Text
          className="text-body font-semibold mt-1"
          style={{ color: formulaValid ? theme.primary : theme.danger }}
        >
          {formulaValid
            ? `= ${formatAmount(formulaResult!)}`
            : "Can't work this sum out"}
        </Text>
      )}

      {/* Hint shown as soon as "=" is typed but the sum is empty */}
      {inFormula && !hasExpr && (
        <Text className="text-label text-faint-foreground mt-1">
          Type a sum, e.g. 5000+2500
        </Text>
      )}

      {/* Normal error (suppressed in formula mode) */}
      {error && !inFormula && (
        <Text className="text-label text-danger mt-1">{error}</Text>
      )}
    </View>
  );
}
