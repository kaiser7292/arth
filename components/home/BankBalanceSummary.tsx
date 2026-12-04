import { memo, useState, useCallback } from "react";
import { AccountTypeTile } from "@/components/ui/AccountTypeIcon";
import { View, Pressable } from "react-native";
import { useRouter } from "expo-router";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Card, Text } from "@/components/ui";
import { useColorScheme } from "@/hooks/use-color-scheme";
import { useDataRefresh } from "@/hooks/use-data-refresh";

import { formatAmount } from "@/utils/format";

import type { FinancialAccount } from "@/services/financial-account";
import { getComputedBalanceComponents } from "@/services/account-balance";
import { useTheme } from "@/hooks/use-theme";
import { LoadFailed } from "@/components/ui/ListToolbar";
import { HomeTile } from "./HomeTile";

interface BankBalanceSummaryProps {
  accounts: FinancialAccount[];
  /** Draw as a compact Home tile (two to a row) at this place in the stagger. */
  tileIndex?: number;
}

interface Totals {
  opening: number;
  expenses: number;
  credits: number;
  transfersOut: number;
  transfersIn: number;
  closing: number;
}

function BankBalanceSummaryImpl({ accounts, tileIndex }: BankBalanceSummaryProps) {
  const router = useRouter();
  const { colors } = useColorScheme();
  const theme = useTheme();
  const [totals, setTotals] = useState<Totals>({ opening: 0, expenses: 0, credits: 0, transfersOut: 0, transfersIn: 0, closing: 0 });

  // Accounts with no balance given and none in their messages: left out of the total, and said so.
  const [unknown, setUnknown] = useState(0);

  const [loadFailed, setLoadFailed] = useState(false);
  const load = useCallback(async () => {
    if (accounts.length === 0) return;
    try {
      const ids = accounts.map((a) => a.id);
      const components = await getComputedBalanceComponents(ids);
      let known = 0;
      let opening = 0, expenses = 0, credits = 0, transfersOut = 0, transfersIn = 0, closing = 0;
      for (const id of ids) {
        const c = components[id];
        if (c) {
          opening += c.opening;
          expenses += c.expenses;
          credits += c.credits;
          transfersOut += c.transfersOut;
          transfersIn += c.transfersIn;
          closing += c.closing;
          known++;
        }
      }
      setTotals({ opening, expenses, credits, transfersOut, transfersIn, closing });
      setUnknown(ids.length - known);
      setLoadFailed(false);
    } catch {
      setLoadFailed(true);
      // DB not ready
    }
  }, [accounts]);

  useDataRefresh(load);

  if (accounts.length === 0) return null;

  if (loadFailed) return <LoadFailed onRetry={load} />;
  const { opening, expenses, credits, transfersOut, transfersIn, closing } = totals;

  if (tileIndex != null) {
    const moved = closing - opening;
    return (
      <HomeTile
        index={tileIndex}
        icon="wallet-outline"
        accountType="savings"
        label={`In the bank · ${accounts.length}`}
        value={closing}
        tone={closing < 0 ? "danger" : "default"}
        sub={unknown > 0 ? `${unknown} not set` : Math.abs(moved) >= 1 ? `${moved > 0 ? "+" : "−"}${formatAmount(Math.abs(moved))} this month` : "No change this month"}
        subTone={unknown > 0 ? "warning" : moved > 0 ? "success" : moved < 0 ? "danger" : "muted"}
        onPress={() => router.push("/reconciliation/bank-accounts")}
      />
    );
  }

  return (
    <View>
      <Pressable
        onPress={() => router.push("/reconciliation/bank-accounts")}
        accessibilityLabel="View bank account details"
        accessibilityRole="button"
      >
        <Card className="mx-4 mt-2">
          {/* Header */}
          <View className="flex-row items-center mb-3">
            <View className="mr-3">
              <AccountTypeTile type="savings" size={40} />
            </View>
            <Text className="text-sm font-semibold text-foreground flex-1">
              Bank Accounts
            </Text>
            <Text className="text-xs text-muted-foreground mr-2">
              {accounts.length} account{accounts.length !== 1 ? "s" : ""}
            </Text>
            <Ionicons name="chevron-forward" size={16} color={colors.textSecondary} />
          </View>

          {/* Opening balance */}
          <View className="flex-row justify-between mb-1">
            <Text className="text-xs text-muted-foreground">Opening Balance</Text>
            <Text className="text-sm font-semibold text-foreground">
              {formatAmount(opening)}
            </Text>
          </View>

          {/* Expenses */}
          {expenses > 0 && (
            <View className="flex-row justify-between mb-1">
              <Text className="text-xs text-muted-foreground">Expenses</Text>
              <Text className="text-sm font-semibold" style={{ color: theme.danger }}>
                −{formatAmount(expenses)}
              </Text>
            </View>
          )}

          {/* Credits */}
          {credits > 0 && (
            <View className="flex-row justify-between mb-1">
              <Text className="text-xs text-muted-foreground">Credits / Refunds</Text>
              <Text className="text-sm font-semibold" style={{ color: theme.success }}>
                +{formatAmount(credits)}
              </Text>
            </View>
          )}

          {/* Transfers Out */}
          {transfersOut > 0 && (
            <View className="flex-row justify-between mb-1">
              <Text className="text-xs text-muted-foreground">Transfers Out</Text>
              <Text className="text-sm font-semibold" style={{ color: theme.danger }}>
                −{formatAmount(transfersOut)}
              </Text>
            </View>
          )}

          {/* Transfers In */}
          {transfersIn > 0 && (
            <View className="flex-row justify-between mb-1">
              <Text className="text-xs text-muted-foreground">Transfers In</Text>
              <Text className="text-sm font-semibold" style={{ color: theme.success }}>
                +{formatAmount(transfersIn)}
              </Text>
            </View>
          )}

          {/* Divider + Closing */}
          <View className="flex-row justify-between pt-2 mt-1 border-t border-border">
            <Text className="text-xs font-semibold text-muted-foreground">
              Closing Balance
            </Text>
            <Text
              className="text-sm font-bold"
              style={{ color: closing >= 0 ? theme.success : theme.danger }}
            >
              {formatAmount(closing)}
            </Text>
          </View>
          {unknown > 0 && (
            <Text className="text-xs text-muted-foreground mt-1">
              {unknown === 1 ? "1 account's balance isn't set, so it isn't included." : `${unknown} accounts' balances aren't set, so they aren't included.`}
            </Text>
          )}
        </Card>
      </Pressable>
    </View>
  );
}

export const BankBalanceSummary = memo(BankBalanceSummaryImpl);
