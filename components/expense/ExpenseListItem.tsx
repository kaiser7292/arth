import { transactionTitle } from "@/utils/transaction-title";
import { Chip, Text, moneyTone, type ChipTone } from "@/components/ui";
import type { Category } from "@/services/category";
import { creditLook } from "@/services/expense-types";
import type { Expense } from "@/services/expense";
import { classifyRefund, type RefundState } from "@/services/expense";
import type { FinancialAccount } from "@/services/financial-account";
import type { PaymentMode } from "@/services/payment-mode";
import { tint } from "@/constants/brand";

import { formatAmount, formatDateForDisplay } from "@/utils/expense-validation";
import Ionicons from "@expo/vector-icons/Ionicons";
import React from "react";
import { Pressable, View } from "react-native";
import { useTheme } from "@/hooks/use-theme";
import { MONEY_EVENT_META } from "./money-event-meta";

interface ExpenseListItemProps {
  expense: Expense;
  category?: Category | null;
  /** The category as shown: "Food › Groceries" for a sub-category. Defaults to its name. */
  categoryLabel?: string;
  paymentMode?: PaymentMode | null;
  account?: FinancialAccount | null;
  /** Sum of approved refund credits linked to this expense. Defaults to 0. */
  refundedAmount?: number;
  onPress?: () => void;
  onLongPress?: () => void;
  /** Buttons for this row (approve / reject). They get their own line, with the status beside them. */
  actions?: React.ReactNode;
  /** Replaces the status the row works out for itself, e.g. "Overdue" in the review queue. */
  statusOverride?: RowStatus;
  /** Short annotation explaining a split or hisaab adjustment (drill-down screens only). */
  splitNote?: string | null;
  /** The list is grouped by day, so the heading already says the date: don't repeat it. */
  hideDate?: boolean;
  /** Untagged rows get a dashed "Add category" chip that calls this, to pick one in place. */
  onAddCategory?: (expense: Expense) => void;
  /** Ticked in bulk select. */
  selected?: boolean;
  /** Replaces the date under the amount, e.g. "Deleted 3 days ago". */
  dateOverride?: string;
}

export interface RowStatus {
  label: string;
  tone: ChipTone;
}

/**
 * The ONE status a row shows, by priority: needs review › bill due › refunded › what kind of debit
 * (SIP, FD, transfer, EMI, investment) › split. More than one badge on a row was the clutter the
 * old design had. The kind is the tag that tells a debit apart from spending (owner, Nov 2026).
 */
export function rowStatus(expense: Expense, refundState: RefundState): RowStatus | null {
  if (expense.status === "pending_review") {
    const ev = expense.money_event ? MONEY_EVENT_META[expense.money_event] : null;
    return { label: ev ? `Review · ${ev.short}` : "Needs review", tone: "warning" };
  }
  if (expense.nature === "forecast") return { label: "Bill due", tone: "warning" };
  if (refundState === "full") return { label: "Refunded", tone: "success" };
  if (refundState === "partial") return { label: "Partly refunded", tone: "warning" };
  if (expense.money_event) {
    const ev = MONEY_EVENT_META[expense.money_event];
    return { label: ev.short, tone: expense.money_event === "self_transfer" ? "transfer" : ev.tone };
  }
  if (expense.is_loan_payment) return { label: "EMI", tone: "accent" };
  if (expense.is_investment) return { label: "Investment", tone: "success" };
  if (expense.purchase_group_id) return { label: "Split payment", tone: "primary" };
  return null;
}

function ExpenseListItemInner({
  expense,
  category,
  categoryLabel,
  paymentMode,
  account,
  refundedAmount = 0,
  onPress,
  onLongPress,
  actions,
  statusOverride,
  splitNote,
  hideDate = false,
  onAddCategory,
  selected = false,
  dateOverride,
}: ExpenseListItemProps) {
  const theme = useTheme();
  const isCredit = expense.nature === "credit";
  const look = isCredit ? creditLook(expense.credit_kind) : category;
  // For split expenses, the refund is against the full original charge, not just the user's share.
  const originalForRefund = expense.split_original_amount ?? expense.amount;
  const refundState = classifyRefund(originalForRefund, refundedAmount);
  const isFullRefund = refundState === "full";
  const isPartialRefund = refundState === "partial";
  // Effective display amount for partial refund: remaining total × user's proportion.
  const myProportion = expense.split_original_amount != null && expense.split_original_amount > 0
    ? expense.amount / expense.split_original_amount
    : 1;
  const effectiveDisplayAmount = Math.max(0, Math.round((originalForRefund - refundedAmount) * myProportion * 100) / 100);

  const status = statusOverride ?? rowStatus(expense, refundState);
  const baseTone = moneyTone(theme, expense.money_event === "self_transfer" ? "moved" : isCredit ? "in" : "out");
  // Money out shows in red on transaction rows (owner, Nov 2026), money in green, transfers purple.
  const tone = !isCredit && expense.money_event !== "self_transfer" ? { ...baseTone, fg: theme.danger } : baseTone;

  // Line 2: category chip · paid by · account.
  const meta: string[] = [];
  if (expense.merchant_name && expense.description && expense.description !== expense.merchant_name) {
    meta.push(expense.merchant_name);
  }
  if (paymentMode) meta.push(paymentMode.name);
  if (account) meta.push(account.account_label || `••${account.account_identifier.slice(-4)}`);

  const showAddCategory = !look && !isCredit && expense.nature !== "forecast" && !!onAddCategory;
  const iconColor = look ? look.color : theme.mutedForeground;

  const dateText = dateOverride
    ?? (expense.nature === "forecast" && expense.due_date
      ? `Due ${formatDateForDisplay(expense.due_date)}`
      : hideDate
        ? null
        : formatDateForDisplay(expense.date));

  return (
    <Pressable
      onPress={onPress}
      onLongPress={onLongPress}
      className="flex-row items-start px-4 py-3 border-b border-border"
      style={selected ? { backgroundColor: theme.alpha("primary", 0.08) } : undefined}
      accessibilityState={selected ? { selected: true } : undefined}
    >
      {/* Category icon, or the credit's type. A tick while selected. */}
      <View
        className="w-10 h-10 rounded-control items-center justify-center mr-3"
        style={{ backgroundColor: selected ? theme.primary : tint(iconColor, 0.12) }}
      >
        <Ionicons
          name={selected ? "checkmark" : look ? (look.icon as keyof typeof Ionicons.glyphMap) : "receipt-outline"}
          size={20}
          color={selected ? theme.primaryForeground : iconColor}
        />
      </View>

      <View className="flex-1" style={{ minWidth: 0 }}>
        {/* Line 1: name and amount */}
        <View className="flex-row items-center">
          <Text className="flex-1 text-body font-semibold text-foreground mr-3" numberOfLines={1}>
            {transactionTitle(expense, look?.name)}
          </Text>
          <View className="items-end shrink-0">
            {isFullRefund ? (
              <Text className="text-body font-bold text-faint-foreground line-through">{formatAmount(expense.amount)}</Text>
            ) : isPartialRefund ? (
              <>
                <Text className="text-body font-bold" style={{ color: tone.fg }}>{formatAmount(effectiveDisplayAmount)}</Text>
                <Text className="text-label text-faint-foreground line-through">{formatAmount(expense.amount)}</Text>
              </>
            ) : (
              <Text className="text-body font-bold" style={{ color: tone.fg }}>
                {isCredit ? "+" : ""}{formatAmount(expense.amount)}
              </Text>
            )}
          </View>
        </View>

        {/* Line 2: category chip · paid by · account and at most one status, then the date on the right.
            The status drops to its own line when it doesn't fit, so it never runs under the date. */}
        <View className="flex-row items-start mt-1" style={{ gap: 8 }}>
        <View className="flex-1 flex-row flex-wrap items-center" style={{ gap: 6, minWidth: 0 }}>
          {(look || showAddCategory || meta.length > 0) && (
          <View className={`flex-row items-center ${look ? "overflow-hidden" : ""}`} style={{ gap: 6, maxWidth: "100%" }}>
          {look ? (
            <Chip variant="category" label={!isCredit && categoryLabel ? categoryLabel : look.name} color={look.color} className="max-w-full" />
          ) : showAddCategory ? (
            <Chip variant="add" label="Add category" onPress={() => onAddCategory?.(expense)} accessibilityLabel={`Add a category to ${transactionTitle(expense)}`} />
          ) : null}
          {meta.length > 0 && (
            <Text className="text-meta text-muted-foreground shrink" numberOfLines={1}>
              {meta.join(" · ")}
            </Text>
          )}
          </View>
          )}
          {status && !actions && <Chip variant="status" tone={status.tone} label={status.label} />}
        </View>
          {/* As tall as a chip, so it stays level with the first line when the status wraps */}
          <View className="flex-row items-center shrink-0" style={{ gap: 6, minHeight: look || showAddCategory || status ? 24 : undefined }}>
            {expense.is_right_spend === 0 && (
              <Ionicons name="pricetag-outline" size={13} color={theme.accent} accessibilityLabel="Discretionary" />
            )}
            {dateText ? (
              <Text className="text-label text-muted-foreground" numberOfLines={1}>
                {dateText}
              </Text>
            ) : null}
          </View>
        </View>

        {splitNote ? (
          <Text className="text-meta text-muted-foreground mt-1" numberOfLines={1}>
            {splitNote}
          </Text>
        ) : null}

        {/* Line 3, only for rows with buttons: the status on the left, the buttons on the right */}
        {actions ? (
          <View className="flex-row items-center justify-between mt-2" style={{ gap: 8 }}>
            <View className="flex-1 flex-row items-center" style={{ minWidth: 0 }}>
              {status && <Chip variant="status" tone={status.tone} label={status.label} className="self-center" />}
            </View>
            {actions}
          </View>
        ) : null}
      </View>
    </Pressable>
  );
}

export const ExpenseListItem = React.memo(ExpenseListItemInner);
