import { tint } from "@/constants/brand";
import { formatDateForDisplay } from "@/utils/expense-validation";
import { isPartOn } from "@/services/customise";
import { CreditSalaryMonth } from "@/components/expense/CreditSalaryMonth";
import { applyRuleToPastTransactions, countPastTransactionsForRule, findRuleForMerchant, keywordForAlwaysFile, setMerchantRule } from "@/services/merchant-categories";
import { AccountPickerSheet } from "@/components/expense/AccountPickerSheet";
import { AmountInput } from "@/components/expense/AmountInput";
import { DematTransferTargetSheet } from "@/components/expense/DematTransferTargetSheet";
import { MarkAsFDSheet } from "@/components/expense/MarkAsFDSheet";
import { InvestmentWithdrawalSheet } from "@/components/expense/InvestmentWithdrawalSheet";
import { MoneyEventPanel } from "@/components/expense/MoneyEventPanel";
import {
  CreditKindChips,
  StickySaveBar,
  TransactionTypeSwitch,
  TYPE_LABEL,
  type TransactionType,
} from "@/components/expense/TransactionFormParts";
import { creditLook, type CreditKind } from "@/services/expense-types";
import { setCreditSalaryMonth } from "@/services/salary-periods";
import {
    AccountPicker,
    CategoryPicker,
    DateSelector,
    MerchantPicker,
    PaymentModePicker,
    RightSpendToggle,
} from "@/components/expense/ExpenseFormFields";
import ExpenseHeroCard from "@/components/expense/ExpenseHeroCard";
import ExpenseMetadata from "@/components/expense/ExpenseMetadata";
import { ForecastActionBar } from "@/components/expense/ForecastActionBar";
import { HisaabSettlementPickerSheet } from "@/components/expense/HisaabSettlementPickerSheet";
import { InvestmentBucketPickerSheet } from "@/components/expense/InvestmentBucketPickerSheet";
import { LoanPaymentPickerSheet } from "@/components/expense/LoanPaymentPickerSheet";
import { RecurringRuleSheet } from "@/components/expense/RecurringRuleSheet";
import { RefundTargetSheet } from "@/components/expense/RefundTargetSheet";
import { RefundExpensePickerSheet } from "@/components/expense/RefundExpensePickerSheet";
import { SharedWithHome } from "@/components/household/SharedWithHome";
import { HouseholdShareLink } from "@/components/household/HouseholdShareLink";
import { SplitCard } from "@/components/expense/SplitCard";
import { SplitEditSheet } from "@/components/expense/SplitEditSheet";
import { TagPicker } from "@/components/expense/TagPicker";
import { ActionRow, Button, Chip, FieldRow, Input, LoadingState, ScreenContainer, SectionTitle, Sheet, Text, useToast, type ActionRowItem } from "@/components/ui";
import { categoryPath } from "@/utils/category-tree";
import { COMPONENTS } from "@/constants/design-tokens";
import { LinkedCard } from "@/components/expense/LinkedCard";
import { MoreActionsSheet, type MoreActionGroup } from "@/components/expense/MoreActionsSheet";
import { DEFAULT_USER_ID } from "@/constants/app";
import { TYPE_ICONS } from "@/constants/icons";


import { useAlert } from "@/hooks/use-alert";
import { useAskIfInBalance } from "@/hooks/use-ask-if-in-balance";
import { getLinkedModesForAccount } from "@/services/account-master";
import { reclassifyCreditAsTransfer, reclassifyExpenseAsTransfer, undoTransfer, getTransferByLinkedExpenseId, type AccountTransfer } from "@/services/account-transfer";
import type { Category } from "@/services/category";
import { getCategories } from "@/services/category";
import type { DematTarget } from "@/services/demat-transfer";
import { handleDematTransferSideEffects, handleDematWithdrawalSideEffects } from "@/services/demat-transfer";
import {
  isDematLikeAccountById,
  isFDIncomplete,
  getInvestmentProduct,
  undoMarkAsFD,
  INSTRUMENT_LABELS,
  type InvestmentProduct,
} from "@/services/investment-accounts";
import type { Expense, RecurringFrequency, RecurringRule, SplitConfig } from "@/services/expense";
import { MAX_PURCHASE_GROUP_LEGS, addLegToExistingGroup, adjustmentToCredit, approveExpense, changeTransactionNature, convertToSplitTender, createRecurringRule, deleteExpense, deleteSplitExpense, fulfillReminder, getActiveRecurringRules, getExpenseById, getGroupSiblings, getRecurringRuleForExpense, markForecastAsPaid, markForecastPaidExternally, markRepaymentAsPaid, propagateSharedEdit, realizeForecast, rejectExpense, removeSplit, restoreExpense, splitExistingExpense, stopRecurringRule, suggestReminderForExpense, unfulfillReminder, unlinkFromGroup, updateExpense } from "@/services/expense";
import {
    getLinkForExpense,
    InvestmentLinkError,
    linkExpenseToBucket,
    unlinkExpenseFromBucket,
    type ExpenseInvestmentLink,
} from "@/services/expense-investment-link";
import {
    getLoanLinkForExpense,
    linkExpenseAsEMI,
    linkExpenseAsPrepayment,
    LoanLinkError,
    unlinkExpenseFromLoan,
    type ExpenseLoanLink,
} from "@/services/expense-loan-link";
import type { MultiSplitSummary } from "@/services/expense-multi-split";
import { draftFromView, draftToSave, splitViewOf, type SplitDraft } from "@/services/split-draft";
import { getEntryById } from "@/services/hisaab";
import {
    applyMultiSplit,
    getMultiSplitSummary,
    removeMultiSplit,
} from "@/services/expense-multi-split";
import { V15_FLAGS } from "@/services/feature-flags";
import type { FinancialAccount } from "@/services/financial-account";
import { getActiveAccounts } from "@/services/financial-account";
import {
    getPerson,
    getSettlementForCredit,
    linkCreditAsSettlement,
    unlinkCreditSettlement,
} from "@/services/hisaab";
import { getLoanById, type LoanAccount } from "@/services/loan-accounts";
import { getDistinctMerchantNames } from "@/services/merchant-alias";
import type { PaymentMode, PaymentModeType } from "@/services/payment-mode";
import { getPaymentModes } from "@/services/payment-mode";
import {
    extractMerchantFromDescription,
    recordCategoryCorrection,
} from "@/services/smart-categorizer";
import { getInvestmentBucketById } from "@/services/yearly-plan";

import { getMonthDateRange } from "@/utils/budget-helpers";
import { formatError } from "@/utils/error-message";
import type { ExpenseValidationErrors } from "@/utils/expense-validation";
import {
    formatDateForStorage,
    parseAmount,
    validateExpense,
} from "@/utils/expense-validation";
import { formatAmount } from "@/utils/format";
import { formatDate } from "@/utils/date";
import { ruleFrequencyLabel } from "@/utils/recurrence";
import { logger } from "@/utils/logger";
import Ionicons from "@expo/vector-icons/Ionicons";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Keyboard, KeyboardAvoidingView, Modal, Pressable, ScrollView, View } from "react-native";
import { listRules, applyRuleActionsToExpense } from "@/services/smart-rules";
import type { SmartRule } from "@/services/smart-rules";
import { useTheme } from "@/hooks/use-theme";
import { Rows } from "@/components/ui/Rows";
import { todayIso } from "@/utils/local-date";



/**
 * The hidden direction marker on a balance adjustment's description ("[Balance Adjustment +] Found
 * cash"), split from the reason typed with it. Null for anything else.
 */
function adjustmentMarker(description: string | null | undefined): { kind: "Balance" | "Opening"; sign: "+" | "-"; reason: string } | null {
  const m = (description ?? "").match(/^\[(Balance|Opening) Adjustment\s*([+-])\]\s*(.*)$/);
  if (!m) return null;
  const reason = m[3].trim();
  return { kind: m[1] as "Balance" | "Opening", sign: m[2] as "+" | "-", reason: reason.toLowerCase() === "balance adjustment" ? "" : reason };
}

export default function ExpenseDetailScreen() {
  const alert = useAlert();
  const router = useRouter();
  const theme = useTheme();
  const toast = useToast();
  const askIfInBalance = useAskIfInBalance();
  // act=money: opened from a money-event card (Catch Up / review queue) — jump straight to its action.
  const { id, act } = useLocalSearchParams<{ id: string; act?: string }>();
  const scrollRef = useRef<ScrollView>(null);
  const tagsSectionRef = useRef<View>(null);

  /**
   * Scroll so the Tags section sits near the top of the viewport.
   *
   * measureLayout against the ScrollView's inner content node gives the section's offset within
   * the scrollable content, which a plain onLayout cannot - the section is nested several views
   * deep, so its layout.y is relative to its parent, not to the scroll content.
   */
  const scrollTagsIntoView = useCallback(() => {
    const run = () => {
      const inner = scrollRef.current?.getInnerViewNode?.();
      if (!inner || !tagsSectionRef.current) return;
      tagsSectionRef.current.measureLayout(
        inner,
        (_x: number, y: number) => {
          scrollRef.current?.scrollTo({ y: Math.max(0, y - 12), animated: true });
        },
        () => {},
      );
    };
    // Once for the layout the picker just added, once after the keyboard settles.
    requestAnimationFrame(run);
    const sub = Keyboard.addListener("keyboardDidShow", () => {
      run();
      sub.remove();
    });
  }, []);

  // Expense data
  const [expense, setExpense] = useState<Expense | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [transfer, setTransfer] = useState<AccountTransfer | null>(null);
  const [fdProduct, setFdProduct] = useState<InvestmentProduct | null>(null);
  const [fdBucketName, setFdBucketName] = useState<string | null>(null);

  // Apply rule sheet
  const [rulePickerVisible, setRulePickerVisible] = useState(false);
  const [availableRules, setAvailableRules] = useState<SmartRule[]>([]);
  const [applyingRuleId, setApplyingRuleId] = useState<string | null>(null);

  // Edit mode
  const [editing, setEditing] = useState(false);
  /** The date's calendar, open under the date pill (as on the add form). */
  const [editDateOpen, setEditDateOpen] = useState(false);

  // Form state (only used when editing)
  const [amount, setAmount] = useState("");
  const [description, setDescription] = useState("");
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [paymentModeId, setPaymentModeId] = useState<string | null>(null);
  const [date, setDate] = useState("");
  const [merchantName, setMerchantName] = useState("");
  const [isRightSpend, setIsRightSpend] = useState(true);
  const [errors, setErrors] = useState<ExpenseValidationErrors>({});
  const [saving, setSaving] = useState(false);

  // Original expense (for detecting category corrections on SMS-sourced expenses)
  const [originalExpense, setOriginalExpense] = useState<Expense | null>(null);

  // Split-tender siblings (other legs of the same purchase group, if any)
  const [siblings, setSiblings] = useState<Expense[]>([]);

  // Extra legs to add on save (edit-screen split-tender flow). Works for both:
  //   - Standalone expenses (purchase_group_id == null): converts to split-tender
  //   - Already-grouped expenses: appends legs to the existing group (up to cap)
  // Each extra leg is a staged "about to be created" row until the user saves.
  interface ExtraLeg {
    key: string;
    amount: string;
    accountId: string | null;
    paymentModeId: string | null;
    showAccounts: boolean;
    showPaymentModes: boolean;
  }
  const [extraLegs, setExtraLegs] = useState<ExtraLeg[]>([]);

  // Account state (V4)
  const [accountId, setAccountId] = useState<string | null>(null);
  const [accounts, setAccounts] = useState<FinancialAccount[]>([]);
  const [showAccounts, setShowAccounts] = useState(false);

  // Picker data
  const [categories, setCategories] = useState<Category[]>([]);
  const [paymentModes, setPaymentModes] = useState<PaymentMode[]>([]);
  const [merchantNames, setMerchantNames] = useState<string[]>([]);
  const [showCategories, setShowCategories] = useState(false);
  const [showPaymentModes, setShowPaymentModes] = useState(false);
  const [showMerchants, setShowMerchants] = useState(false);
  const [showDatePicker, setShowDatePicker] = useState(false);
  const [showSplitEdit, setShowSplitEdit] = useState(false);
  const [splitPersonName, setSplitPersonName] = useState<string | null>(null);
  const [splitEntry, setSplitEntry] = useState<{ type: string; amount: number } | null>(null);
  const [tagPickerOpen, setTagPickerOpen] = useState(false);


  // Multi-split state
  const [multiSplitSummary, setMultiSplitSummary] = useState<MultiSplitSummary | null>(null);

  useEffect(() => {
    // `retried`: one more try before giving up. A one-off native error on load (seen as
    // "NativeDatabase.prepareAsync ... NullPointerException" right after saving) shouldn't throw
    // the user out of the screen; a real failure still fails twice and is reported.
    async function loadData(retried = false) {
      try {
        const [exp, cats, pms, accts, merchants] = await Promise.all([
          getExpenseById(id),
          getCategories(DEFAULT_USER_ID),
          getPaymentModes(DEFAULT_USER_ID),
          getActiveAccounts(DEFAULT_USER_ID),
          getDistinctMerchantNames(DEFAULT_USER_ID),
        ]);
        setCategories(cats);
        setPaymentModes(pms);
        setAccounts(accts);
        setMerchantNames(merchants);

        if (exp) {
          setExpense(exp);
          setOriginalExpense(exp);
          populateForm(exp, accts.find((a) => a.id === exp.account_id)?.account_type);
          
          // Load transfer data if expense is reclassified
          if (exp.linked_transfer_id) {
            try {
              const transferData = await getTransferByLinkedExpenseId(exp.id);
              setTransfer(transferData);
              // If this transfer's destination is a fixed deposit (Mark as
              // Fixed Deposit reclassifies the expense into the FD's funding
              // transfer), load its details for the FD-specific card below.
              const toAcct = accts.find((a) => a.id === transferData?.to_account_id);
              if (transferData && toAcct?.account_type === "investment") {
                const product = await getInvestmentProduct(toAcct.id);
                if (product?.valuation === "contract") {
                  setFdProduct(product);
                  if (product.investment_bucket_id) {
                    const bucket = await getInvestmentBucketById(product.investment_bucket_id);
                    setFdBucketName(bucket?.name ?? null);
                  } else {
                    setFdBucketName(null);
                  }
                } else {
                  setFdProduct(null);
                  setFdBucketName(null);
                }
              } else {
                setFdProduct(null);
                setFdBucketName(null);
              }
            } catch {
              setTransfer(null);
              setFdProduct(null);
              setFdBucketName(null);
            }
          }
          
          // Load active recurring rule (if any) for this expense. Shown as a
          // badge + swaps "Make Recurring" → "Stop Recurring" action.
          try {
            const rule = await getRecurringRuleForExpense(exp.id);
            setRecurringRule(rule);
          } catch {
            setRecurringRule(null);
          }

          // If this expense already fulfills a reminder, load the rule for
          // the "Fulfilled Reminder" badge. Otherwise check for a pending
          // reminder that matches (merchant + date window) — those become
          // the "Link to Rent reminder?" suggestion.
          if (exp.fulfills_rule_id) {
            try {
              const rules = await getActiveRecurringRules(DEFAULT_USER_ID);
              const match = rules.find((r) => r.id === exp.fulfills_rule_id);
              setFulfilledRule(match ?? null);
              setSuggestedReminder(null);
            } catch {
              setFulfilledRule(null);
            }
          } else if (exp.nature === "realized") {
            try {
              const suggestion = await suggestReminderForExpense(exp);
              setSuggestedReminder(suggestion);
            } catch {
              setSuggestedReminder(null);
            }
            setFulfilledRule(null);
          } else {
            setSuggestedReminder(null);
            setFulfilledRule(null);
          }
          if (exp.split_person_id) {
            const person = await getPerson(exp.split_person_id);
            setSplitPersonName(person?.name ?? null);
          }
          if (exp.split_hisaab_entry_id) setSplitEntry(await getEntryById(exp.split_hisaab_entry_id));
          const msSummary = await getMultiSplitSummary(exp.id);
          setMultiSplitSummary(msSummary);
          if (exp.purchase_group_id) {
            const sibs = await getGroupSiblings(exp.id);
            setSiblings(sibs);
          }
          setLoaded(true);
        } else {
          alert("Error", "Expense not found.");
          router.back();
        }
      } catch (e) {
        if (!retried) {
          logger.warn("Load expense failed, retrying once:", e);
          await new Promise((r) => setTimeout(r, 200));
          return loadData(true);
        }
        logger.error("Load expense failed:", e);
        alert("Error", formatError("Load expense", e));
        router.back();
      }
    }
    void loadData();
  }, [id, router]);

  // Refresh accounts + refund data when returning from any sub-screen
  useFocusEffect(
    useCallback(() => {
      getActiveAccounts(DEFAULT_USER_ID).then(setAccounts).catch((e) => logger.warn("Load accounts failed:", e));
      // Re-check refund total + list whenever screen gains focus (e.g. after deleting a refund)
      if (!expense?.id || expense.nature !== "realized") return;
      (async () => {
        try {
          const { getRefundedAmount, getRefundsForExpense } = await import("@/services/expense");
          const [amount, list] = await Promise.all([
            getRefundedAmount(expense.id),
            getRefundsForExpense(expense.id),
          ]);
          setRefundedAmount(amount);
          setRefunds(list);
        } catch {
          // non-fatal — stale values are better than a crash
        }
      })();
    }, [expense?.id, expense?.nature]),
  );

  // Edit form's Spent / Received switch and credit type (credits and expenses only).
  const [editType, setEditType] = useState<TransactionType>("spent");
  const [editCreditKind, setEditCreditKind] = useState<CreditKind | null>(null);
  const [editSalaryMonth, setEditSalaryMonth] = useState<string | null>(null);

  function populateForm(exp: Expense, accountType?: string | null) {
    // A balance adjustment that put money in edits as money in, with credit types; saving makes it a
    // credit. "+" raises the closing: money in on a bank or wallet, more owed on a card (a debit).
    const adj = exp.nature === "ledger_adjustment" ? adjustmentMarker(exp.description) : null;
    const adjIn = adj != null && adj.sign === (accountType === "credit_card" ? "-" : "+");
    setEditType(exp.nature === "credit" || adjIn ? "received" : "spent");
    setEditCreditKind(exp.credit_kind ?? null);
    setEditSalaryMonth(exp.salary_for_month ?? null);
    // For split expenses, show the original total amount (not the post-split budget amount)
    const displayAmount = exp.split_original_amount ?? exp.amount;
    setAmount(String(displayAmount));
    // An adjustment's hidden "[Balance Adjustment +]" marker isn't for typing over: show the reason.
    setDescription(adj ? adj.reason : exp.description ?? "");
    setMerchantName(exp.merchant_name ?? "");
    setCategoryId(exp.category_id);
    setPaymentModeId(exp.payment_mode_id);
    setAccountId(exp.account_id);
    setDate(exp.date);
    setIsRightSpend(exp.is_right_spend !== 0);
  }

  const selectedCategory = categories.find((c) => c.id === categoryId);
  const selectedPaymentMode = paymentModes.find((p) => p.id === paymentModeId);
  const selectedAccount = accounts.find((a) => a.id === accountId);

  // V4: Auto-suggest payment mode when account changes
  const handleAccountSelect = useCallback(
    async (acctId: string | null) => {
      setAccountId(acctId);
      setShowAccounts(false);
      if (!acctId) return;
      const linkedModes = await getLinkedModesForAccount(acctId);
      if (linkedModes.length === 1) {
        setPaymentModeId(linkedModes[0].id);
      } else if (linkedModes.length > 1) {
        setShowPaymentModes(true);
      }
    },
    [],
  );

  // Category and payment mode looked up from the expense (for read-only view)
  const expenseCategory = expense?.nature === "credit"
    ? creditLook(expense.credit_kind)
    : expense
    ? categories.find((c) => c.id === expense.category_id)
    : null;
  // "Food › Groceries" for a sub-category (095). Credits have a type, not a category.
  const realCategory = expense && expense.nature !== "credit" ? categories.find((c) => c.id === expense.category_id) : undefined;
  const expenseCategoryLabel = realCategory ? categoryPath(realCategory, new Map(categories.map((c) => [c.id, c]))) : null;
  const expensePaymentMode = expense
    ? paymentModes.find((p) => p.id === expense.payment_mode_id)
    : null;
  const expenseAccount = expense
    ? accounts.find((a) => a.id === expense.account_id)
    : null;

  const handleEdit = useCallback(() => {
    if (expense) populateForm(expense, expenseAccount?.account_type);
    setEditing(true);
  }, [expense, expenseAccount?.account_type]);

  const handleCancelEdit = useCallback(() => {
    setEditing(false);
    setErrors({});
    setShowCategories(false);
    setShowPaymentModes(false);
    setShowMerchants(false);
    setShowDatePicker(false);
    setExtraLegs([]);
  }, []);

  const handleSave = useCallback(async () => {
    const validationErrors = validateExpense({
      amount,
      description,
      category_id: categoryId,
      payment_mode_id: paymentModeId,
      date,
      is_right_spend: isRightSpend,
    });

    if (validationErrors) {
      setErrors(validationErrors);
      return;
    }

    setErrors({});
    setSaving(true);

    try {
      const parsedAmount = parseAmount(amount)!;
      // Spent ↔ Received on a manual entry: switch the row's type before saving its fields.
      const wasCredit = expense?.nature === "credit";
      const isCreditNow = expense?.nature === "forecast" ? false : editType === "received";
      const adj = expense?.nature === "ledger_adjustment" ? adjustmentMarker(expense.description) : null;
      if (adj) {
        // A positive balance adjustment is saved as a credit with its type; others stay adjustments.
        const adjIn = adj.sign === (expenseAccount?.account_type === "credit_card" ? "-" : "+");
        if (isCreditNow && adjIn && adj.kind === "Balance") await adjustmentToCredit(id);
      } else if (expense && expense.nature !== "forecast" && wasCredit !== isCreditNow) {
        await changeTransactionNature(id, isCreditNow ? "credit" : "realized", isCreditNow ? editCreditKind : null);
      }
      // An adjustment that stays one keeps its marker: the balance reads its direction from it.
      const savedDescription =
        adj && !(isCreditNow && adj.sign === "+" && adj.kind === "Balance")
          ? `[${adj.kind} Adjustment ${adj.sign}]${description.trim() ? ` ${description.trim()}` : ""}`
          : description.trim() || null;
      const isSingleSplit = expense?.split_person_id != null && expense?.split_pct != null;
      const isMultiSplit = multiSplitSummary != null && multiSplitSummary.splits.length > 0;

      if (isSingleSplit) {
        // v15.13.1: reconstruct the split intent precisely.
        //   - splitMode comes from the persisted column (migration 024). Legacy
        //     rows without it fall back to "percentage" — the pre-v15.13.1
        //     behaviour (imperfect but not a regression for existing data).
        //   - paidBy is reconstructed from the linked hisaab entry's type
        //     (debit = me paid, credit = they paid). Hardcoding "me" was
        //     flipping hisaab direction on every edit of "they paid" splits.
        //   - exactAmount comes from the persisted column for exact-mode
        //     splits; preserves the rupee amount across total edits.
        const storedMode = expense!.split_mode ?? "percentage";
        let paidBy: "me" | "them" = "me";
        if (expense!.split_hisaab_entry_id) {
          const hisaabEntry = await getEntryById(expense!.split_hisaab_entry_id);
          if (hisaabEntry?.type === "credit") paidBy = "them";
        }

        // Skip the expensive rebuild when NO split-affecting field changed.
        // Amount, person, and split intent drive the hisaab entry; the other
        // fields (merchant, category, date, account, payment mode, description,
        // is_right_spend) only touch the expense row itself.
        const originalTotalAmount = expense!.split_original_amount ?? expense!.amount;
        const splitAffectingFieldsChanged = parsedAmount !== originalTotalAmount;

        if (!splitAffectingFieldsChanged) {
          // Lightweight path — update only the fields the user actually
          // changed. The stored amount = myBudgetAmount stays correct because
          // the total didn't change; we must NOT overwrite it with the
          // displayed total.
          await updateExpense(id, {
            description: description.trim() || null,
            merchant_name: merchantName.trim() || null,
            category_id: categoryId,
            payment_mode_id: paymentModeId,
            account_id: accountId,
            date,
            is_right_spend: isRightSpend ? 1 : 0,
          });
        } else {
          // Full rebuild required because the total changed.
          const splitConfig: SplitConfig =
            storedMode === "exact" && expense!.split_exact_amount != null
              ? {
                  paidBy,
                  splitMode: "exact",
                  personId: expense!.split_person_id!,
                  exactAmount: expense!.split_exact_amount,
                }
              : storedMode === "equal"
                ? { paidBy, splitMode: "equal", personId: expense!.split_person_id! }
                : storedMode === "they_owe_full"
                  ? { paidBy, splitMode: "they_owe_full", personId: expense!.split_person_id! }
                  : storedMode === "i_owe_full"
                    ? { paidBy, splitMode: "i_owe_full", personId: expense!.split_person_id! }
                    : {
                        // percentage (explicit or legacy fallback): derive the
                        // other person's percentage from split_pct.
                        paidBy,
                        splitMode: "percentage",
                        personId: expense!.split_person_id!,
                        percentage: 100 - expense!.split_pct!,
                      };
          await removeSplit(id);
          await updateExpense(id, {
            amount: parsedAmount,
            description: description.trim() || null,
            merchant_name: merchantName.trim() || null,
            category_id: categoryId,
            payment_mode_id: paymentModeId,
            account_id: accountId,
            date,
            is_right_spend: isRightSpend ? 1 : 0,
          });
          await splitExistingExpense(id, splitConfig);
        }
      } else if (isMultiSplit) {
        // v15.13.1: only rebuild the hisaab entries when the TOTAL amount
        // changed. The per-split rupee amounts are already stored in
        // `expense_splits`; on a no-total change, the hisaab amounts stay
        // valid and rebuilding just churns UUIDs without changing anything.
        const originalTotalAmount = multiSplitSummary.originalAmount;
        const totalChanged = parsedAmount !== originalTotalAmount;

        if (!totalChanged) {
          await updateExpense(id, {
            description: description.trim() || null,
            merchant_name: merchantName.trim() || null,
            category_id: categoryId,
            payment_mode_id: paymentModeId,
            account_id: accountId,
            date,
            is_right_spend: isRightSpend ? 1 : 0,
          });
        } else {
          const currentSplits = multiSplitSummary.splits.map((s) => ({
            personId: s.hisaab_person_id,
            description: s.description ?? "",
            amount: s.amount,
          }));
          await removeMultiSplit(id);
          await updateExpense(id, {
            amount: parsedAmount,
            description: description.trim() || null,
            merchant_name: merchantName.trim() || null,
            category_id: categoryId,
            payment_mode_id: paymentModeId,
            account_id: accountId,
            date,
            is_right_spend: isRightSpend ? 1 : 0,
          });
          await applyMultiSplit(id, {
            splits: currentSplits,
            feeAbsorbed: multiSplitSummary.feeAbsorbed,
          });
          const msSummary = await getMultiSplitSummary(id);
          setMultiSplitSummary(msSummary);
        }
      } else if (isCreditNow) {
        // Credits have a type instead of a category.
        await updateExpense(id, {
          amount: parsedAmount,
          description: savedDescription,
          merchant_name: merchantName.trim() || null,
          account_id: accountId,
          date,
          credit_kind: editCreditKind,
        });
        if (editCreditKind === "salary" && editSalaryMonth !== (expense?.salary_for_month ?? null)) {
          await setCreditSalaryMonth(id, editSalaryMonth);
        }
      } else {
        await updateExpense(id, {
          amount: parsedAmount,
          description: savedDescription,
          merchant_name: merchantName.trim() || null,
          category_id: categoryId,
          payment_mode_id: paymentModeId,
          account_id: accountId,
          date,
          is_right_spend: isRightSpend ? 1 : 0,
        });
      }

      // Offer to make a category change permanent for this merchant (Merchant categories).
      let alwaysFile: { keyword: string; categoryName: string } | null = null;
      if (!isCreditNow && originalExpense && categoryId && categoryId !== originalExpense.category_id) {
        const merchantForRule =
          merchantName.trim() ||
          (originalExpense.description ? extractMerchantFromDescription(originalExpense.description) : "");
        const categoryName = categories.find((c) => c.id === categoryId)?.name;
        if (merchantForRule && merchantForRule !== "Bank transaction" && categoryName) {
          // Change the rule that covers this merchant today ("swiggy"), not a one-off spelling of it.
          const current = await findRuleForMerchant(merchantForRule).catch(() => null);
          if (!current || !current.isActive || current.categoryName !== categoryName) {
            const keyword = current?.keyword ?? (await keywordForAlwaysFile(merchantForRule));
            if (keyword.length >= 2) alwaysFile = { keyword, categoryName };
          }
        }
      }

      // Record category correction for SMS-sourced expenses (smart categorization learning)
      if (
        originalExpense &&
        (originalExpense.source === "sms_auto" || originalExpense.source === "email_auto") &&
        categoryId &&
        categoryId !== originalExpense.category_id &&
        originalExpense.description
      ) {
        const merchant = extractMerchantFromDescription(originalExpense.description);
        if (merchant && merchant !== "Bank transaction") {
          await recordCategoryCorrection(DEFAULT_USER_ID, merchant, categoryId);
        }
      }

      // Propagate shared fields (merchant, date, category, description,
      // is_right_spend) to split-tender siblings. Per-leg fields — amount,
      // account, payment mode — stay local to the leg being edited.
      if (expense?.purchase_group_id) {
        await propagateSharedEdit(id, {
          merchant_name: merchantName.trim() || null,
          date,
          category_id: categoryId,
          description: description.trim() || null,
          is_right_spend: isRightSpend ? 1 : 0,
        });
      }

      // Create any newly-staged extra legs. Two paths:
      //   - Expense is already a leg → append each new leg to the existing group
      //   - Expense is standalone → convert to split-tender with the new legs
      if (extraLegs.length > 0) {
        const legInputs = extraLegs.map((l) => ({
          amount: parseAmount(l.amount)!,
          account_id: l.accountId,
          payment_mode_id: l.paymentModeId,
        }));
        const bad = legInputs.find((l) => !(l.amount > 0));
        if (bad) {
          throw new Error("Every extra payment leg needs a positive amount.");
        }
        if (expense?.purchase_group_id) {
          for (const leg of legInputs) {
            await addLegToExistingGroup(id, leg);
          }
        } else {
          await convertToSplitTender(id, legInputs);
        }
      }

      // Reload expense data to reflect changes
      const updated = await getExpenseById(id);
      if (updated) {
        setExpense(updated);
        setOriginalExpense(updated);
        if (updated.purchase_group_id) {
          const sibs = await getGroupSiblings(updated.id);
          setSiblings(sibs);
        }
      }
      setExtraLegs([]);
      setEditing(false);

      if (alwaysFile) {
        const { keyword, categoryName } = alwaysFile;
        const label = keyword.replace(/\b\w/g, (c) => c.toUpperCase());
        alert(`Always file ${label} as ${categoryName}?`, `Future transactions from merchants matching "${keyword}" will go straight to ${categoryName}. You can change it any time in Settings → Merchant categories.`, [
          { text: "Not now", style: "cancel" },
          {
            text: "Always",
            onPress: async () => {
              try {
                await setMerchantRule(keyword, categoryName);
                const past = await countPastTransactionsForRule(keyword, categoryName);
                if (past > 0) {
                  alert(`Move ${past} earlier ${past === 1 ? "transaction" : "transactions"} too?`, `${past} past ${label} ${past === 1 ? "transaction is" : "transactions are"} in another category.`, [
                    { text: "Leave them", style: "cancel" },
                    {
                      text: "Move",
                      onPress: () => {
                        applyRuleToPastTransactions(keyword, categoryName).catch((err) =>
                          alert("Couldn't move them", formatError("Move transactions", err)),
                        );
                      },
                    },
                  ]);
                }
              } catch (err) {
                alert("Couldn't save", formatError("Save merchant rule", err));
              }
            },
          },
        ]);
      }
    } catch (e) {
      logger.error("Update expense failed:", e);
      alert("Error", formatError("Save expense", e));
    } finally {
      setSaving(false);
    }
  }, [amount, description, merchantName, categoryId, paymentModeId, accountId, date, isRightSpend, id, expense, originalExpense, multiSplitSummary, extraLegs, categories, editType, editCreditKind]);

  const [moreOpen, setMoreOpen] = useState(false);

  const openRulePicker = useCallback(async () => {
    try {
      const rules = await listRules();
      setAvailableRules(rules.filter((r) => r.is_active === 1));
      setRulePickerVisible(true);
    } catch (e) {
      alert("Error", formatError("Load rules", e));
    }
  }, [alert]);

  const handleApplyRule = useCallback(async (rule: SmartRule) => {
    if (!expense) return;
    const hasSplit = rule.actions.some((a) => a.type === "split_with_person");
    const doApply = async () => {
      setApplyingRuleId(rule.id);
      try {
        await applyRuleActionsToExpense(rule.id, expense.id);
        setRulePickerVisible(false);
        const updated = await getExpenseById(expense.id);
        if (updated) {
          setExpense(updated);
          // A rule can split the expense: the split card reads the person and entry from these.
          setSplitPersonName(updated.split_person_id ? ((await getPerson(updated.split_person_id))?.name ?? null) : null);
          setSplitEntry(updated.split_hisaab_entry_id ? await getEntryById(updated.split_hisaab_entry_id) : null);
          setMultiSplitSummary(await getMultiSplitSummary(expense.id));
        }
      } catch (e) {
        alert("Couldn't apply rule", formatError("Apply rule", e));
      } finally {
        setApplyingRuleId(null);
      }
    };
    if (hasSplit) {
      alert(
        "Apply split?",
        `"${rule.name}" will split this expense. This creates a hisaab entry. Continue?`,
        [{ text: "Cancel", style: "cancel" }, { text: "Apply", onPress: doApply }],
      );
    } else {
      await doApply();
    }
  }, [expense, alert]);

  const handleDelete = useCallback(() => {
    const isSplit = expense?.split_hisaab_entry_id != null;
    alert(
      "Delete expense",
      isSplit
        ? "This is a split expense. Deleting it will also remove the linked hisaab entry. Continue?"
        : "This expense will be moved to the Recycle bin. You can restore it from Settings.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete",
          style: "destructive",
          onPress: async () => {
            try {
              if (isSplit) {
                await deleteSplitExpense(id);
              } else {
                await deleteExpense(id);
              }
              router.back();

              // Soft delete, so it is recoverable - but the Recycle bin is buried in Settings.
              // Split expenses are excluded: restoreExpense does not put the hisaab entry back,
              // so an Undo there would restore half the record.
              if (!isSplit) {
                toast("Expense deleted", {
                  actionLabel: "Undo",
                  onAction: () => {
                    restoreExpense(id).catch((err: unknown) =>
                      logger.error("Restore expense failed:", err),
                    );
                  },
                });
              } else {
                toast("Expense deleted");
              }
            } catch (e) {
              logger.error("Delete expense failed:", e);
              alert("Error", formatError("Delete expense", e));
            }
          },
        },
      ],
    );
  }, [id, expense, router]);

  // What the split card shows comes from these; re-read them after any change to the split.
  const reloadSplit = useCallback(async () => {
    const updated = await getExpenseById(id);
    if (updated) {
      setExpense(updated);
      setOriginalExpense(updated);
      setSplitPersonName(updated.split_person_id ? ((await getPerson(updated.split_person_id))?.name ?? null) : null);
      setSplitEntry(updated.split_hisaab_entry_id ? await getEntryById(updated.split_hisaab_entry_id) : null);
    }
    setMultiSplitSummary(await getMultiSplitSummary(id));
  }, [id]);

  const handleSplitRemove = useCallback(() => {
    alert(
      "Remove split",
      "This puts the expense back to its full amount and deletes what it added to Hisaab. Continue?",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Remove split",
          style: "destructive",
          onPress: async () => {
            if (multiSplitSummary) await removeMultiSplit(id);
            else await removeSplit(id);
            setShowSplitEdit(false);
            await reloadSplit();
          },
        },
      ],
    );
  }, [id, multiSplitSummary, reloadSplit]);

  const handleSplitSave = useCallback(
    async (draft: SplitDraft) => {
      if (!expense) return;
      try {
        const save = draftToSave(expense.split_original_amount ?? expense.amount, draft);
        if (save.kind === "multi") {
          await applyMultiSplit(id, save.config);
        } else {
          // One person is stored on the expense; clear a split among several first.
          if (multiSplitSummary) await removeMultiSplit(id);
          const result = await splitExistingExpense(id, save.config);
          if (result.householdBill) {
            toast(`${result.householdBill.from} already recorded this. Linked to their entry: they owe you ${formatAmount(result.householdBill.owed)}`);
          }
        }
        await reloadSplit();
      } catch (e) {
        logger.error("Apply split failed:", e);
        alert("Error", formatError("Apply split", e));
      }
    },
    [id, expense, multiSplitSummary, reloadSplit, toast],
  );

  // Forecast lifecycle actions
  const [repaymentPickerVisible, setRepaymentPickerVisible] = useState(false);
  const [transferPickerVisible, setTransferPickerVisible] = useState(false);
  // Mark as fixed deposit — reclassify a savings debit directly into a new FD's funding transfer.
  const [markAsFDVisible, setMarkAsFDVisible] = useState(false);
  // Credit → transfer reclassification (incoming money that was actually a self-transfer or CC bill payment).
  const [creditTransferPickerVisible, setCreditTransferPickerVisible] = useState(false);
  const [withdrawalSheetVisible, setWithdrawalSheetVisible] = useState(false);
  /** "FD matured or closed" was tapped: the money-event card opens "Which FD closed?" straight away. */
  const [openFdPicker, setOpenFdPicker] = useState(false);

  // Pending demat-transfer follow-up: after Mark-as-Transfer lands in a demat
  // account, we stage this and open the DematTransferTargetSheet. If the user
  // skips it, no side-effects apply (transfer still exists as a plain ledger
  // row). Cleared on confirm or close.
  const [pendingDematTransfer, setPendingDematTransfer] = useState<
    | {
        transferId: string;
        dematAccountId: string;
        dematAccountLabel: string;
        amount: number;
        date: string;
      }
    | null
  >(null);

  // Recurring rule state — loaded alongside the expense, refreshed after
  // create/stop so the action row reflects the latest state.
  const [recurringRule, setRecurringRule] = useState<RecurringRule | null>(null);
  const [recurringSheetVisible, setRecurringSheetVisible] = useState(false);
  // Suggested reminder — for realized expenses NOT yet linked, matching a
  // pending rule by merchant + date. Rendered as a small banner at the top
  // of the expense detail with "Link" / "Dismiss" actions.
  const [suggestedReminder, setSuggestedReminder] = useState<RecurringRule | null>(null);
  // If this expense is already linked to a reminder (fulfills_rule_id set),
  // render a "Fulfilled Reminder" badge + Undo action.
  const [fulfilledRule, setFulfilledRule] = useState<RecurringRule | null>(null);

  // v15.12.0: hisaab-settlement state — for credits that the user wants to
  // mark as "settlement from [person]". Loaded on mount; the picker sheet is
  // shown when the user taps the "Mark as settlement" action row.
  const [hisaabSettlementSheetVisible, setHisaabSettlementSheetVisible] = useState(false);
  const [linkedSettlement, setLinkedSettlement] = useState<{
    entryId: string;
    personId: string;
    personName: string;
    amount: number;
    date: string;
  } | null>(null);

  // Refund target sheet — asks whether the refund credited back to the same
  // account or a different one, then routes to add-expense with the chosen
  // account locked.
  const [refundTargetSheetVisible, setRefundTargetSheetVisible] = useState(false);

  // Refunded amount + list of refund credits linked back to this expense.
  const [refundedAmount, setRefundedAmount] = useState<number>(0);
  const splitView = useMemo(
    () => (expense ? splitViewOf(expense, splitPersonName, splitEntry, multiSplitSummary, refundedAmount) : null),
    [expense, splitPersonName, splitEntry, multiSplitSummary, refundedAmount],
  );
  const splitDraft = useMemo(() => (splitView ? draftFromView(splitView) : null), [splitView]);
  const [refunds, setRefunds] = useState<{ id: string; amount: number; date: string; description: string | null }[]>([]);
  useEffect(() => {
    if (!expense?.id || expense.nature !== "realized") {
      setRefundedAmount(0);
      setRefunds([]);
      return;
    }
    (async () => {
      try {
        const { getRefundedAmount, getRefundsForExpense } = await import("@/services/expense");
        const [amount, list] = await Promise.all([
          getRefundedAmount(expense.id),
          getRefundsForExpense(expense.id),
        ]);
        setRefundedAmount(amount);
        setRefunds(list);
      } catch {
        setRefundedAmount(0);
        setRefunds([]);
      }
    })();
  }, [expense?.id, expense?.nature, expense?.updated_at]);

  // "Tag as refund" — for credits that already exist and should be linked to an expense.
  const [refundExpensePickerVisible, setRefundExpensePickerVisible] = useState(false);
  // Expense name shown in the badge when this credit is already linked as a refund.
  const [linkedExpenseSummary, setLinkedExpenseSummary] = useState<string | null>(null);
  useEffect(() => {
    if (!expense?.id || expense.nature !== "credit" || !expense.refund_of_expense_id) {
      setLinkedExpenseSummary(null);
      return;
    }
    (async () => {
      try {
        const { getExpenseById } = await import("@/services/expense");
        const linked = await getExpenseById(expense.refund_of_expense_id!);
        setLinkedExpenseSummary(linked?.description || linked?.merchant_name || linked?.date || null);
      } catch {
        setLinkedExpenseSummary(null);
      }
    })();
  }, [expense?.id, expense?.nature, expense?.refund_of_expense_id]);

  const handleLinkAsRefund = useCallback(
    async (expenseId: string, expenseSummary: string) => {
      setRefundExpensePickerVisible(false);
      if (!expense) return;
      try {
        const { linkCreditAsRefund } = await import("@/services/expense");
        await linkCreditAsRefund(expense.id, expenseId);
        setLinkedExpenseSummary(expenseSummary);
        // Reload the expense so expense.refund_of_expense_id is current
        const { getExpenseById } = await import("@/services/expense");
        const updated = await getExpenseById(expense.id);
        if (updated) setExpense(updated);
      } catch (e) {
        logger.error("Tag as refund failed:", e);
        alert("Couldn't link refund", formatError("Tag as refund", e));
      }
    },
    [expense, alert],
  );

  const handleUnlinkCreditAsRefund = useCallback(async () => {
    if (!expense) return;
    try {
      const { unlinkCreditAsRefund } = await import("@/services/expense");
      await unlinkCreditAsRefund(expense.id);
      setLinkedExpenseSummary(null);
      const { getExpenseById } = await import("@/services/expense");
      const updated = await getExpenseById(expense.id);
      if (updated) setExpense(updated);
    } catch (e) {
      logger.error("Unlink credit as refund failed:", e);
      alert("Error", formatError("Unlink refund", e));
    }
  }, [expense, alert]);

  // v15.12.0: load any existing hisaab-settlement link for this credit so we
  // can render the badge + Undo action instead of the "Mark as settlement" row.
  useEffect(() => {
    if (!expense?.id || expense.nature !== "credit") {
      setLinkedSettlement(null);
      return;
    }
    (async () => {
      try {
        const s = await getSettlementForCredit(expense.id);
        setLinkedSettlement(s);
      } catch {
        setLinkedSettlement(null);
      }
    })();
  }, [expense?.id, expense?.nature, expense?.updated_at]);

  const handleHisaabSettlementPersonSelected = useCallback(
    async (personId: string) => {
      setHisaabSettlementSheetVisible(false);
      if (!expense) return;
      try {
        await linkCreditAsSettlement(expense.id, personId);
        const s = await getSettlementForCredit(expense.id);
        setLinkedSettlement(s);
        const updated = await getExpenseById(expense.id);
        if (updated) setExpense(updated);
      } catch (e) {
        logger.error("Link credit as settlement failed:", e);
        alert("Couldn't mark as settlement", formatError("Mark as settlement", e));
      }
    },
    [expense, alert],
  );

  // v17.0.0: expense-investment-bucket link state. A realized non-split,
  // non-credit, non-refund expense can be "promoted" to an investment
  // contribution that credits any active bucket.
  const [investmentSheetVisible, setInvestmentSheetVisible] = useState(false);
  const [investmentLink, setInvestmentLink] = useState<ExpenseInvestmentLink | null>(null);
  const [investmentBucketName, setInvestmentBucketName] = useState<string | null>(null);

  useEffect(() => {
    if (!expense?.id || !V15_FLAGS.v17_expense_investment_link) {
      setInvestmentLink(null);
      setInvestmentBucketName(null);
      return;
    }
    (async () => {
      try {
        const l = await getLinkForExpense(expense.id);
        setInvestmentLink(l);
        if (l) {
          const bucket = await getInvestmentBucketById(l.investment_bucket_id);
          setInvestmentBucketName(bucket?.name ?? null);
        } else {
          setInvestmentBucketName(null);
        }
      } catch {
        setInvestmentLink(null);
        setInvestmentBucketName(null);
      }
    })();
  }, [expense?.id, expense?.updated_at]);

  const handleInvestmentBucketSelected = useCallback(
    async (bucketId: string) => {
      setInvestmentSheetVisible(false);
      if (!expense) return;
      try {
        await linkExpenseToBucket(expense.id, bucketId);
        const l = await getLinkForExpense(expense.id);
        setInvestmentLink(l);
        if (l) {
          const bucket = await getInvestmentBucketById(l.investment_bucket_id);
          setInvestmentBucketName(bucket?.name ?? null);
        }
      } catch (e) {
        const msg =
          e instanceof InvestmentLinkError
            ? e.message
            : formatError("Mark as investment", e);
        alert("Couldn't mark as investment", msg);
      }
    },
    [expense, alert],
  );

  const handleUnlinkInvestment = useCallback(() => {
    if (!expense || !investmentLink) return;
    alert(
      "Unlink investment?",
      `This will keep the ${formatAmount(expense.amount)} expense but remove it from the ${investmentBucketName ?? "bucket"}. Your budget for that month will re-include it.`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Unlink",
          style: "destructive",
          onPress: async () => {
            try {
              await unlinkExpenseFromBucket(expense.id);
              setInvestmentLink(null);
              setInvestmentBucketName(null);
            } catch (e) {
              alert("Couldn't unlink", formatError("Unlink investment", e));
            }
          },
        },
      ],
    );
  }, [expense, investmentLink, investmentBucketName, alert]);

  // v17.4.0 — Loan payment linking state
  const [loanSheetVisible, setLoanSheetVisible] = useState(false);
  const [loanLink, setLoanLink] = useState<ExpenseLoanLink | null>(null);
  const [linkedLoan, setLinkedLoan] = useState<LoanAccount | null>(null);
  const [linkedLoanBankName, setLinkedLoanBankName] = useState<string | null>(null);

  useEffect(() => {
    if (!expense?.id || !V15_FLAGS.v17_loans_v1) {
      setLoanLink(null);
      setLinkedLoan(null);
      setLinkedLoanBankName(null);
      return;
    }
    (async () => {
      try {
        const l = await getLoanLinkForExpense(expense.id);
        setLoanLink(l);
        if (l) {
          const loan = await getLoanById(l.loan_account_id);
          setLinkedLoan(loan);
          if (loan) {
            const { getDatabase } = await import("@/database");
            const db = getDatabase();
            const fa = await db.getFirstAsync<{ bank_name: string }>(
              "SELECT bank_name FROM financial_accounts WHERE id = ?;",
              loan.financial_account_id,
            );
            setLinkedLoanBankName(fa?.bank_name ?? null);
          }
        } else {
          setLinkedLoan(null);
          setLinkedLoanBankName(null);
        }
      } catch {
        setLoanLink(null);
        setLinkedLoan(null);
        setLinkedLoanBankName(null);
      }
    })();
  }, [expense?.id, expense?.updated_at]);

  const handleLoanPaymentSubmit = useCallback(
    async (payload: {
      loan_account_id: string;
      kind: "emi" | "prepayment";
      schedule_entry_id?: string;
      strategy?: "reduce_tenure" | "reduce_emi";
      prepayment_kind?: "part_payment" | "foreclosure";
      prepayment_charge?: number;
      gst_on_charge?: number;
    }) => {
      setLoanSheetVisible(false);
      if (!expense) return;
      try {
        if (payload.kind === "emi" && payload.schedule_entry_id) {
          await linkExpenseAsEMI(expense.id, payload.loan_account_id, payload.schedule_entry_id);
        } else if (payload.kind === "prepayment" && payload.strategy) {
          // v17.5.11 — forward kind + charge + GST so the linked prepayment
          // row carries the same metadata as one created via the standalone
          // PrepaymentSheet. Previously these were silently defaulted.
          await linkExpenseAsPrepayment(expense.id, payload.loan_account_id, {
            strategy: payload.strategy,
            kind: payload.prepayment_kind,
            prepayment_charge: payload.prepayment_charge,
            gst_on_charge: payload.gst_on_charge,
          });
        }
        const l = await getLoanLinkForExpense(expense.id);
        setLoanLink(l);
        if (l) {
          const loan = await getLoanById(l.loan_account_id);
          setLinkedLoan(loan);
        }
      } catch (e) {
        const msg =
          e instanceof LoanLinkError
            ? e.message
            : formatError("Mark as loan payment", e);
        alert("Couldn't mark as loan payment", msg);
      }
    },
    [expense, alert],
  );

  const handleUnlinkLoan = useCallback(() => {
    if (!expense || !loanLink) return;
    const warning =
      loanLink.link_kind === "emi"
        ? `The linked EMI installment will revert to scheduled.`
        : `The prepayment will be removed from the loan and the schedule recalculated as if it never happened. The expense itself stays; you can re-link it if needed.`;
    alert("Unlink loan payment?", warning, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Unlink",
        style: "destructive",
        onPress: async () => {
          try {
            await unlinkExpenseFromLoan(expense.id);
            setLoanLink(null);
            setLinkedLoan(null);
            setLinkedLoanBankName(null);
          } catch (e) {
            alert("Couldn't unlink", formatError("Unlink loan", e));
          }
        },
      },
    ]);
  }, [expense, loanLink, alert]);

  const handleUnlinkSettlement = useCallback(() => {
    if (!expense || !linkedSettlement) return;
    alert(
      "Unlink settlement?",
      `This will keep the ${formatAmount(linkedSettlement.amount)} credit but remove the hisaab link to ${linkedSettlement.personName}.`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Unlink",
          style: "destructive",
          onPress: async () => {
            try {
              await unlinkCreditSettlement(expense.id);
              setLinkedSettlement(null);
            } catch (e) {
              alert("Couldn't unlink", formatError("Unlink settlement", e));
            }
          },
        },
      ],
    );
  }, [expense, linkedSettlement, alert]);

  // v15.2: If this expense was auto-categorized by a smart rule, fetch the
  // rule's display name for the "Processed by rule" badge.
  const [appliedRuleSummary, setAppliedRuleSummary] = useState<string | null>(null);
  useEffect(() => {
    if (!expense?.applied_rule_id) {
      setAppliedRuleSummary(null);
      return;
    }
    (async () => {
      try {
        const { getRule } = await import("@/services/smart-rules");
        // Several rules can fire on one expense — name them all, not just
        // the primary applied_rule_id.
        let ids: string[] = [expense.applied_rule_id!];
        try {
          const parsed = JSON.parse(expense.applied_rule_ids ?? "null");
          if (Array.isArray(parsed) && parsed.length > 0) ids = parsed;
        } catch {}
        const rules = await Promise.all(ids.map((id) => getRule(id)));
        setAppliedRuleSummary(rules.map((r) => r?.name ?? "Deleted rule").join(", "));
      } catch {
        setAppliedRuleSummary(null);
      }
    })();
  }, [expense?.applied_rule_id, expense?.applied_rule_ids]);

  const handleForecastMarkPaid = useCallback(async (forecastId: string) => {
    try {
      const result = await markForecastAsPaid(forecastId);
      alert(
        "Marked as paid",
        result.linked
          ? "Forecast dismissed and linked to a matching transaction."
          : "Forecast dismissed. No matching transaction was found.",
      );
      router.back();
    } catch (e) {
      logger.error("Mark forecast as paid failed:", e);
      alert("Error", formatError("Mark as paid", e));
    }
  }, [router]);

  const handleForecastRepaymentPaid = useCallback((_id: string) => {
    setRepaymentPickerVisible(true);
  }, []);

  const handleRepaymentAccountSelected = useCallback(async (fromAccountId: string) => {
    setRepaymentPickerVisible(false);
    try {
      const { transferId } = await markRepaymentAsPaid(id, fromAccountId);
      // Cross-link to the new transfer on the CC account's ledger so the user
      // can see the payment land and reduce the CC dues directly.
      if (expenseAccount?.id && transferId) {
        router.replace({
          pathname: "/reconciliation/account-ledger",
          params: { accountId: expenseAccount.id, transferId },
        });
        return;
      }
      router.back();
    } catch (e) {
      logger.error("Mark repayment as paid failed:", e);
      alert("Error", formatError("Pay bill", e));
    }
  }, [id, router, expenseAccount]);

  const handleForecastPaidExternally = useCallback(async (forecastId: string) => {
    try {
      await markForecastPaidExternally(forecastId);
      alert("Paid externally", "Forecast dismissed. No savings account was debited.");
      router.back();
    } catch (e) {
      logger.error("Mark forecast paid externally failed:", e);
      alert("Error", formatError("Paid externally", e));
    }
  }, [router]);

  const handleForecastRealise = useCallback(async (forecastId: string) => {
    try {
      const today = todayIso();
      const account = await realizeForecast(forecastId, today);
      toast("Counted as spent. It's in your budget now", { tone: "success" });
      const updated = await getExpenseById(forecastId);
      if (updated) {
        setExpense(updated);
        setOriginalExpense(updated);
      }
      await askIfInBalance(today, [{ id: forecastId, kind: "expenses", accounts: [account] }]);
    } catch (e) {
      logger.error("Realise forecast failed:", e);
      alert("Error", formatError("Realise forecast", e));
    }
  }, [alert, askIfInBalance, toast]);

  const handleForecastDelete = useCallback(async (forecastId: string) => {
    try {
      await rejectExpense(forecastId);
      router.back();
    } catch (e) {
      logger.error("Delete forecast failed:", e);
      alert("Error", formatError("Delete forecast", e));
    }
  }, [router]);

  // Mark as transfer — reclassify a savings debit as inter-account transfer.
  // If the destination is a demat account, pause before navigating back so
  // the user can declare fund/portfolio + optional bucket.
  const handleTransferAccountSelected = useCallback(async (toAccountId: string) => {
    setTransferPickerVisible(false);
    try {
      const transferId = await reclassifyExpenseAsTransfer(id, toAccountId, expense?.updated_at);
      const toAcct = accounts.find((a) => a.id === toAccountId);
      if (toAcct && expense && (await isDematLikeAccountById(toAcct))) {
        const label =
          toAcct.account_label ||
          `${toAcct.bank_name} ****${toAcct.account_identifier}`;
        setPendingDematTransfer({
          transferId,
          dematAccountId: toAcct.id,
          dematAccountLabel: label,
          amount: expense.amount,
          date: expense.date,
        });
        // Stay on this screen; router.back() will run after the sheet resolves.
        return;
      }
      alert("Reclassified", "This expense has been converted to an inter-account transfer.");
      router.back();
    } catch (e) {
      logger.error("Reclassify as transfer failed:", e);
      alert("Error", formatError("Mark as transfer", e));
    }
  }, [id, router, accounts, expense]);

  // Mark as fixed deposit — the sheet itself creates the FD account and
  // reclassifies this expense into its funding transfer; this just closes
  // the sheet and leaves the screen once it reports success.
  const handleFDCreated = useCallback(() => {
    setMarkAsFDVisible(false);
    alert("Fixed deposit created", "This expense is now the deposit into your new FD account.");
    router.back();
  }, [router, alert]);

  const handleConfirmDematTarget = useCallback(
    async (target: DematTarget, bucketId: string | null) => {
      if (!pendingDematTransfer) return;
      try {
        await handleDematTransferSideEffects(
          pendingDematTransfer.transferId,
          pendingDematTransfer.dematAccountId,
          pendingDematTransfer.amount,
          pendingDematTransfer.date,
          { target, bucketId },
        );
        setPendingDematTransfer(null);
        router.back();
      } catch (e) {
        logger.error("Apply demat transfer side-effects failed:", e);
        alert("Error", formatError("Apply demat transfer", e));
        setPendingDematTransfer(null);
      }
    },
    [pendingDematTransfer, router],
  );

  const handleSkipDematTarget = useCallback(() => {
    // User chose not to categorize — the transfer still exists as a plain
    // ledger row. Navigate away; the account's demat numbers just won't
    // reflect this transfer until they edit it later.
    setPendingDematTransfer(null);
    router.back();
  }, [router]);

  // Recurring — create a new rule from the sheet's result.
  const handleCreateRecurring = useCallback(
    async (input: {
      frequency: RecurringFrequency;
      repeatOrdinal: number | null;
      repeatWeekday: number | null;
      startDate: string;
      endDate: string | null;
      notes: string | null;
    }) => {
      if (!expense) return;
      try {
        await createRecurringRule(DEFAULT_USER_ID, {
          source_expense_id: expense.id,
          frequency: input.frequency,
          repeat_ordinal: input.repeatOrdinal,
          repeat_weekday: input.repeatWeekday,
          start_date: input.startDate,
          end_date: input.endDate,
          notes: input.notes,
        });
        const rule = await getRecurringRuleForExpense(expense.id);
        setRecurringRule(rule);
        setRecurringSheetVisible(false);
      } catch (e) {
        alert("Couldn't save reminder", formatError("Save reminder", e));
      }
    },
    [expense, alert],
  );

  const handleStopRecurring = useCallback(() => {
    if (!recurringRule) return;
    alert(
      "Stop reminder?",
      "Future cycles won't be created. Already-materialized upcoming reminders stay - you can delete them individually if needed.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Stop",
          style: "destructive",
          onPress: async () => {
            try {
              await stopRecurringRule(recurringRule.id);
              setRecurringRule(null);
            } catch (e) {
              alert("Couldn't stop reminder", formatError("Stop reminder", e));
            }
          },
        },
      ],
    );
  }, [recurringRule, alert]);

  // Mark a credit as transfer — the picked account is the SOURCE the money
  // came from. The destination is the credit's own account. For a CC credit
  // this is typically savings; for a demat credit (money sent to the broker,
  // arrived as an SMS credit on the demat account) the destination is demat
  // and we open the follow-up sheet to categorize.
  const handleCreditTransferSourceSelected = useCallback(async (fromAccountId: string) => {
    setCreditTransferPickerVisible(false);
    try {
      const transferId = await reclassifyCreditAsTransfer(id, fromAccountId, expense?.updated_at);
      if (expenseAccount && expense && (await isDematLikeAccountById(expenseAccount))) {
        const label =
          expenseAccount.account_label ||
          `${expenseAccount.bank_name} ****${expenseAccount.account_identifier}`;
        setPendingDematTransfer({
          transferId,
          dematAccountId: expenseAccount.id,
          dematAccountLabel: label,
          amount: expense.amount,
          date: expense.date,
        });
        return;
      }
      // If the source account is demat (e.g. a fund redemption arriving as a savings credit),
      // automatically subtract from the fund snapshot — matches the pattern used in manual transfers.
      const fromAccount = accounts.find((a) => a.id === fromAccountId);
      if (fromAccount && expense && (await isDematLikeAccountById(fromAccount))) {
        try {
          await handleDematWithdrawalSideEffects(transferId, fromAccount.id, expense.amount, expense.date);
        } catch (e) {
          alert("Warning", `Transfer saved but fund snapshot could not be updated: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
      // Cross-link to the resulting transfer so the user can see the payment
      // land. For CC bill payments, land on the CC account's ledger (the
      // destination account — "where did my bill payment go?"). For plain
      // self-transfers, do the same — the credit's own account is the landing
      // side the user was viewing a moment ago, just now with the payment
      // properly classified as a transfer.
      if (expenseAccount?.id && transferId) {
        router.replace({
          pathname: "/reconciliation/account-ledger",
          params: { accountId: expenseAccount.id, transferId },
        });
        return;
      }
      router.back();
    } catch (e) {
      logger.error("Reclassify credit as transfer failed:", e);
      alert("Error", formatError("Mark as transfer", e));
    }
  }, [id, router, expenseAccount, expense, accounts]);

  // Undo transfer reclassification
  const handleUndoTransfer = useCallback(async () => {
    if (!transfer) return;
    try {
      await undoTransfer(transfer.id);
      alert("Success", "Transfer has been undone. The expense/credit is restored.");
      router.back();
    } catch (e) {
      logger.error("Undo transfer failed:", e);
      alert("Error", formatError("Undo transfer", e));
    }
  }, [transfer, alert, router]);

  // Undo "Mark as fixed deposit" — reverses the deposit transfer (restores
  // this expense) and then removes the FD account it created.
  const handleUndoFD = useCallback(async () => {
    if (!transfer || !fdProduct) return;
    try {
      await undoTransfer(transfer.id);
      await undoMarkAsFD(fdProduct.financial_account_id);
      alert("Success", "Fixed deposit has been undone. The expense is restored.");
      router.back();
    } catch (e) {
      logger.error("Undo fixed deposit failed:", e);
      alert("Error", formatError("Undo fixed deposit", e));
    }
  }, [transfer, fdProduct, alert, router]);

  // Undo a single refund credit
  const handleUndoRefund = useCallback(async (refundCreditId: string) => {
    try {
      const { undoRefund } = await import("@/services/expense");
      await undoRefund(refundCreditId);
      // Refresh refund state inline — no need to navigate away
      const { getRefundedAmount, getRefundsForExpense } = await import("@/services/expense");
      const [amount, list] = await Promise.all([
        getRefundedAmount(id),
        getRefundsForExpense(id),
      ]);
      setRefundedAmount(amount);
      setRefunds(list);
    } catch (e) {
      logger.error("Undo refund failed:", e);
      alert("Error", formatError("Undo refund", e));
    }
  }, [id, alert]);

  // Navigate to account ledger
  const navigateToAccountLedger = useCallback((accountId: string) => {
    router.push({
      pathname: "/reconciliation/account-ledger",
      params: { accountId }
    });
  }, [router]);

  const navigateToTransferAccountLedger = useCallback((accountId: string) => {
    if (!transfer) {
      router.push({ pathname: "/reconciliation/account-ledger", params: { accountId } });
      return;
    }
    router.push({
      pathname: "/reconciliation/account-ledger",
      params: {
        accountId,
        month: transfer.date.slice(0, 7),
        transferId: transfer.id,
        filterMode: "transfers",
      },
    });
  }, [router, transfer]);

  // Pending review actions (approve/reject from detail page)
  const handleApprove = useCallback(async () => {
    try {
      await approveExpense(id);
      const updated = await getExpenseById(id);
      if (updated) {
        setExpense(updated);
        setOriginalExpense(updated);
      }
    } catch (e) {
      logger.error("Approve expense failed:", e);
      alert("Error", formatError("Approve expense", e));
    }
  }, [id]);

  const handleReject = useCallback(() => {
    alert(
      "Reject expense",
      "This will reject the auto-detected expense. You can find it in the Review Queue if needed.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Reject",
          style: "destructive",
          onPress: async () => {
            try {
              await rejectExpense(id);
              router.back();
            } catch (e) {
              logger.error("Reject expense failed:", e);
              alert("Error", formatError("Reject expense", e));
            }
          },
        },
      ],
    );
  }, [id, router]);

  const handleDateShift = useCallback(
    (days: number) => {
      const current = new Date(date + "T00:00:00");
      current.setDate(current.getDate() + days);
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      if (current > today) return;
      setDate(formatDateForStorage(current));
    },
    [date],
  );

  // Edit form: is this being saved as a credit, and may its type be switched?
  const editIsCredit = expense?.nature !== "forecast" && editType === "received";
  const canSwitchType =
    !!expense &&
    expense.source === "manual" &&
    (expense.nature === "realized" || expense.nature === "credit") &&
    !expense.split_person_id &&
    !expense.purchase_group_id &&
    !expense.refund_of_expense_id &&
    !(multiSplitSummary && multiSplitSummary.splits.length > 0);

  // Opened from a money-event card: go straight to the action it promised (once).
  const moneyActDone = useRef(false);
  useEffect(() => {
    if (act !== "money" || moneyActDone.current || !loaded || !expense?.money_event) return;
    moneyActDone.current = true;
    if (expense.money_event === "fd_open" && expense.account_id) setMarkAsFDVisible(true);
    else if (expense.money_event === "self_transfer") {
      if (expense.nature === "credit") setCreditTransferPickerVisible(true);
      else setTransferPickerVisible(true);
    } else if (expense.money_event === "sip" || expense.money_event === "investment") setInvestmentSheetVisible(true);
    else if (expense.money_event === "investment_withdrawal" && expense.account_id) setWithdrawalSheetVisible(true);
  }, [act, loaded, expense]);

  // act=recurring / loan / invest / transfer: Catch Up's on-device AI suggestion about what a
  // payment was (services/ai/tasks/payment-context.ts) opens the action it named.
  // Only when the screen itself would offer that action: the same conditions as its buttons
  // (linkable, canCreditTransfer below), and no reminder twice.
  useEffect(() => {
    if (moneyActDone.current || !loaded || !expense) return;
    if (act !== "recurring" && act !== "loan" && act !== "invest" && act !== "transfer") return;
    moneyActDone.current = true;
    const linkableNow =
      expense.nature === "realized" && !expense.refund_of_expense_id && !expense.purchase_group_id && !investmentLink && !loanLink && !transfer;
    if (act === "recurring") {
      if (!recurringRule) setRecurringSheetVisible(true);
    } else if (act === "loan") {
      if (V15_FLAGS.v17_loans_v1 && linkableNow) setLoanSheetVisible(true);
    } else if (act === "invest") {
      if (V15_FLAGS.v17_expense_investment_link && linkableNow) setInvestmentSheetVisible(true);
    } else if (!transfer && !expense.reclassified_as_transfer) {
      if (expense.nature === "credit") {
        if (expense.account_id && !linkedSettlement) setCreditTransferPickerVisible(true);
      } else setTransferPickerVisible(true);
    }
  }, [act, loaded, expense, investmentLink, loanLink, transfer, recurringRule, linkedSettlement]);

  // act=withdraw: Catch Up's "Money back from an investment" on a plain credit.
  useEffect(() => {
    if (act !== "withdraw" || moneyActDone.current || !loaded || !expense) return;
    moneyActDone.current = true;
    if (expense.nature === "credit" && expense.account_id) setWithdrawalSheetVisible(true);
  }, [act, loaded, expense]);

  if (!loaded || !expense) {
    return (
      <ScreenContainer>
        <LoadingState message="Loading expense..." icon="receipt-outline" />
      </ScreenContainer>
    );
  }

  // ── Actions on this transaction ──
  // Each action keeps the exact condition it had as its own row on this page; they are just
  // grouped now: four likely next steps under the hero, the rest in the More sheet.
  const originalAmount = expense.split_original_amount ?? expense.amount;
  const isSavingsDebit = !transfer && !investmentLink && !loanLink && expense.nature === "realized" && !!expense.account_id && expenseAccount?.account_type === "savings";
  const canCreditTransfer = !transfer && expense.nature === "credit" && !!expense.account_id && !linkedSettlement;
  const plainCredit = !transfer && expense.nature === "credit" && !!expense.account_id && !linkedSettlement
    && expenseAccount?.account_type !== "credit_card"
    && !expense.split_person_id && !expense.split_mode && !expense.fulfills_rule_id;
  const canFdClosure = plainCredit && !expense.money_event && expense.reclassified_as_transfer !== 1;
  const canWithdrawal = plainCredit && expense.money_event !== "investment_withdrawal";
  const canSettlement = expense.nature === "credit" && !!expense.account_id && expenseAccount?.account_type !== "credit_card" && !linkedSettlement;
  const canTagRefund = expense.nature === "credit" && !expense.refund_of_expense_id && !linkedSettlement && !transfer;
  const linkable = expense.nature === "realized" && !expense.refund_of_expense_id && !expense.purchase_group_id && !investmentLink && !loanLink && !transfer;
  const canInvest = V15_FLAGS.v17_expense_investment_link && linkable;
  const canLoan = V15_FLAGS.v17_loans_v1 && linkable;
  // Money out that is an investment, with no bucket needed: tagged Investment, kept out of spending.
  const canMarkInvestment = linkable && !expense.money_event && expense.reclassified_as_transfer !== 1;
  const canRecordRefund = expense.nature === "realized" && refundedAmount < originalAmount;
  const canSplit = expense.nature !== "credit" && expense.nature !== "forecast" && !expense.household_ref && isPartOn("hisaab");
  const canDuplicate = expense.nature === "realized" || expense.nature === "credit";
  const isCC = expenseAccount?.account_type === "credit_card";

  const markFdClosure = async () => {
    try {
      const { setMoneyEvent } = await import("@/services/money-events");
      await setMoneyEvent(expense.id, "fd_closure");
      const fresh = await getExpenseById(id);
      if (fresh) setExpense(fresh);
      setOpenFdPicker(true);
    } catch (e) {
      alert("Couldn't do that", e instanceof Error ? e.message : String(e));
    }
  };
  const markInvestment = async () => {
    try {
      const { setMoneyEvent } = await import("@/services/money-events");
      await setMoneyEvent(expense.id, "investment");
      const fresh = await getExpenseById(id);
      if (fresh) setExpense(fresh);
    } catch (e) {
      alert("Couldn't do that", e instanceof Error ? e.message : String(e));
    }
  };
  const duplicate = () => router.push({ pathname: "/expense/add", params: { copyFromExpenseId: expense.id } });
  const more: ActionRowItem = { key: "more", label: "More", icon: "ellipsis-horizontal", onPress: () => setMoreOpen(true) };
  const repeat: ActionRowItem | false = expense.nature === "realized" && (recurringRule
    ? { key: "reminder", label: "Stop repeat", icon: "pause-circle-outline", onPress: handleStopRecurring }
    : { key: "reminder", label: "Repeat", icon: "repeat-outline", onPress: () => setRecurringSheetVisible(true) });
  const duplicateAction: ActionRowItem = { key: "duplicate", label: "Duplicate", icon: "copy-outline", onPress: duplicate };

  const primary: (ActionRowItem | false)[] =
    expense.status === "pending_review" && !transfer
      ? [
          { key: "approve", label: "Approve", icon: "checkmark", onPress: handleApprove, primary: true },
          { key: "reject", label: "Reject", icon: "close", onPress: handleReject, danger: true },
          canSplit ? { key: "split", label: "Split", icon: "people-outline", onPress: () => setShowSplitEdit(true) } : canDuplicate && duplicateAction,
          more,
        ]
      : transfer
        ? [!fdProduct && { key: "undo-transfer", label: "Undo transfer", icon: "arrow-undo-outline", onPress: handleUndoTransfer }, canDuplicate && duplicateAction, more]
        : expense.nature === "credit"
          ? [
              canTagRefund && { key: "link-refund", label: "Link refund", icon: "return-up-back-outline", onPress: () => setRefundExpensePickerVisible(true) },
              canCreditTransfer && { key: "credit-transfer", label: isCC ? "Bill payment" : "Transfer", icon: "swap-horizontal-outline", onPress: () => setCreditTransferPickerVisible(true) },
              duplicateAction,
              more,
            ]
          : expense.nature === "forecast"
            ? [{ key: "delete", label: "Delete", icon: "trash-outline", onPress: handleDelete, danger: true }, more]
            : [
                canSplit && { key: "split", label: splitView ? "Edit split" : "Split", icon: "people-outline", onPress: () => setShowSplitEdit(true) },
                canRecordRefund && { key: "refund", label: "Refund", icon: "return-down-back-outline", onPress: () => setRefundTargetSheetVisible(true) },
                repeat,
                more,
              ];
  const primaryActions = primary.filter((a): a is ActionRowItem => !!a);
  const inRow = new Set(primaryActions.map((a) => a.key));

  const moreGroups: MoreActionGroup[] = [
    {
      key: "organise",
      title: "Organise",
      icon: "pricetags-outline",
      items: [
        { key: "tags", label: "Tags", hint: "Add or change tags", icon: "pricetag-outline", onPress: scrollTagsIntoView },
        { key: "rule", label: "Apply a smart rule", hint: "Run one of your rules on this", icon: "flash-outline", onPress: openRulePicker },
        ...(expense.nature === "realized" && !inRow.has("reminder")
          ? [
              recurringRule
                ? { key: "reminder", label: "Stop reminder", hint: `${ruleFrequencyLabel(recurringRule.frequency, recurringRule.repeat_ordinal, recurringRule.repeat_weekday)}${recurringRule.end_date ? ` · until ${formatDate(recurringRule.end_date)}` : ""}`, icon: "pause-circle-outline" as const, onPress: handleStopRecurring }
                : { key: "reminder", label: "Set reminder", hint: "Get reminded on a schedule", icon: "repeat-outline" as const, onPress: () => setRecurringSheetVisible(true) },
            ]
          : []),
      ],
    },
    {
      key: "moved",
      title: "Money moved",
      icon: "swap-horizontal-outline",
      items: [
        ...(isSavingsDebit
          ? [
              { key: "transfer", label: "Mark as transfer", hint: "This was a transfer, not spending", icon: "swap-horizontal-outline" as const, onPress: () => setTransferPickerVisible(true) },
              { key: "fd", label: "Mark as fixed deposit", hint: "This debit opened a new FD", icon: "cash-outline" as const, onPress: () => setMarkAsFDVisible(true) },
            ]
          : []),
        ...(canCreditTransfer && !inRow.has("credit-transfer")
          ? [{ key: "credit-transfer", label: isCC ? "Mark as CC bill payment" : "Mark as transfer", hint: isCC ? "This was your bill paid from another account" : "This money came from another account of yours", icon: "swap-horizontal-outline" as const, onPress: () => setCreditTransferPickerVisible(true) }]
          : []),
        ...(canMarkInvestment ? [{ key: "mark-investment", label: "Mark as investment", hint: "Money out, tagged Investment, left out of spending. No bucket needed", icon: "trending-up-outline" as const, onPress: markInvestment }] : []),
        ...(canFdClosure ? [{ key: "fd-closure", label: "FD matured or closed", hint: "This money came back from a fixed deposit", icon: "lock-open-outline" as const, onPress: markFdClosure }] : []),
        ...(canWithdrawal ? [{ key: "withdrawal", label: "Investment withdrawal", hint: "Money out of a fund, stocks, PPF, NPS or similar", icon: "trending-down-outline" as const, onPress: () => setWithdrawalSheetVisible(true) }] : []),
      ],
    },
    {
      key: "link",
      title: "Link it to",
      icon: "link-outline",
      items: [
        ...(canInvest ? [{ key: "invest", label: "An investment", hint: "Credits an investment bucket instead of counting as spend", icon: "trending-up-outline" as const, onPress: () => setInvestmentSheetVisible(true) }] : []),
        ...(canLoan ? [{ key: "loan", label: "A loan payment", hint: "EMI or prepayment. Left out of the budget", icon: "cash-outline" as const, onPress: () => setLoanSheetVisible(true) }] : []),
        ...(canSettlement ? [{ key: "settlement", label: "A hisaab settlement", hint: "Someone paid you back", icon: "people-outline" as const, onPress: () => setHisaabSettlementSheetVisible(true) }] : []),
        ...(canTagRefund && !inRow.has("link-refund") ? [{ key: "link-refund", label: "The expense it refunds", hint: "Link to the expense this money came back for", icon: "return-up-back-outline" as const, onPress: () => setRefundExpensePickerVisible(true) }] : []),
        ...(canSplit && !inRow.has("split") ? [{ key: "split", label: splitView ? "Edit the split" : "Split with someone", hint: "Equally, by percentage or by amount", icon: "people-outline" as const, onPress: () => setShowSplitEdit(true) }] : []),
        ...(canRecordRefund && !inRow.has("refund") ? [{ key: "refund", label: "A refund", hint: "Money came back for this expense", icon: "return-down-back-outline" as const, onPress: () => setRefundTargetSheetVisible(true) }] : []),
      ],
    },
    {
      key: "copy",
      title: "Copy and remove",
      icon: "copy-outline",
      items: [
        ...(canDuplicate && !inRow.has("duplicate") ? [{ key: "duplicate", label: "Duplicate", hint: expense.nature === "credit" ? "Start a new credit filled in from this one" : "Start a new expense filled in from this one", icon: "copy-outline" as const, onPress: duplicate }] : []),
        ...(!inRow.has("delete") ? [{ key: "delete", label: "Delete", hint: "Moves it to the recycle bin", icon: "trash-outline" as const, onPress: handleDelete, danger: true }] : []),
      ],
    },
  ];

  return (
    <ScreenContainer>
      <KeyboardAvoidingView
        behavior="padding"
        className="flex-1"
      >
        {/* Header */}
        <View className="flex-row items-center justify-between px-4 py-3 border-b border-border">
          <View className="flex-row items-center -ml-2">
            <Pressable onPress={() => router.back()} className="p-2">
              <Ionicons name="arrow-back" size={24} color={theme.mutedForeground} />
            </Pressable>
            <Pressable onPress={() => router.replace("/(tabs)")} className="p-2" hitSlop={8} accessibilityLabel="Go to home">
              <Ionicons name="home-outline" size={20} color={theme.primary} />
            </Pressable>
          </View>
          <Text className="text-heading font-semibold text-foreground">
            {editing
              ? expense.nature === "forecast"
                ? "Edit forecast"
                : `Edit ${TYPE_LABEL[editType].noun}`
              : expense.nature === "credit"
                ? "Credit"
                : expense.nature === "forecast"
                  ? "Forecast"
                  : "Expense"}
          </Text>
          {editing ? (
            <Pressable onPress={handleCancelEdit} className="p-2 -mr-2">
              <Text className="text-body font-medium" style={{ color: theme.primary }}>Cancel</Text>
            </Pressable>
          ) : (
            <Pressable
              onPress={handleEdit}
              className="rounded-pill border border-border bg-card px-3.5 justify-center"
              style={{ height: 36 }}
              accessibilityRole="button"
              accessibilityLabel="Edit"
            >
              <Text className="text-meta font-semibold text-foreground">Edit</Text>
            </Pressable>
          )}
        </View>

        <ScrollView
          ref={scrollRef}
          className="flex-1"
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ paddingBottom: tagPickerOpen ? 320 : 40 }}
        >
          {editing ? (
            /* ========== EDIT MODE ========== */
            <View className="p-4">
              {/* Spent / Received / Transfer — manual entries switch freely; bank-detected ones keep
                  the bank's type, and Transfer goes through the usual (undoable) transfer picker. */}
              {canSwitchType && (
                <TransactionTypeSwitch
                  value={editType}
                  onChange={(t) => {
                    if (t === "transfer") {
                      if (expense.nature === "credit") setCreditTransferPickerVisible(true);
                      else setTransferPickerVisible(true);
                      return;
                    }
                    setEditType(t);
                  }}
                />
              )}
              {/* Amount, then the date pill, then one card of picks: the same form as adding one
                  (board "TxnForm": edit opens the same form, filled in). */}
              <AmountInput
                value={amount}
                onChangeText={(text) => {
                  setAmount(text);
                  if (errors.amount) setErrors((e) => ({ ...e, amount: undefined }));
                }}
                error={errors.amount}
              />
              <View className="items-center mb-3">
                <Pressable
                  onPress={() => setEditDateOpen(!editDateOpen)}
                  className="flex-row items-center rounded-pill border border-border bg-card px-3.5"
                  style={{ height: 36, gap: 6 }}
                  accessibilityRole="button"
                  accessibilityLabel={`Date, ${formatDateForDisplay(date)}`}
                >
                  <Ionicons name="calendar-outline" size={15} color={theme.mutedForeground} />
                  <Text className="text-meta font-semibold text-foreground">{formatDateForDisplay(date)}</Text>
                  <Ionicons name={editDateOpen ? "chevron-up" : "chevron-down"} size={14} color={theme.mutedForeground} />
                </Pressable>
                {errors.date && !editDateOpen ? <Text className="text-label text-danger mt-1">{errors.date}</Text> : null}
              </View>
              {editDateOpen && (
                <View className="mb-3">
                  <DateSelector
                    date={date}
                    showDatePicker={showDatePicker}
                    onToggleDatePicker={() => setShowDatePicker(!showDatePicker)}
                    onDateShift={handleDateShift}
                    onSetDate={setDate}
                    onCloseDatePicker={() => setShowDatePicker(false)}
                    dateError={errors.date}
                  />
                </View>
              )}

              <View className="rounded-card bg-card border border-border overflow-hidden mb-3">
                <MerchantPicker
                  row
                  label={editIsCredit ? "Received from" : "Paid to"}
                  placeholder={editIsCredit ? "Employer, bank, friend" : "Swiggy, rent, electricity bill"}
                  value={merchantName}
                  onChangeText={setMerchantName}
                  merchantNames={merchantNames}
                  showSuggestions={showMerchants}
                  onToggleSuggestions={() => {
                    setShowMerchants(!showMerchants);
                    setShowCategories(false);
                    setShowPaymentModes(false);
                    setShowAccounts(false);
                  }}
                  onCloseSuggestions={() => setShowMerchants(false)}
                />

                {editIsCredit &&
                  (editCreditKind === "settlement" ? (
                    <View className="px-4 py-3 border-t border-border">
                      <Text className="text-label font-semibold text-muted-foreground">Type</Text>
                      <Text className="text-body font-semibold text-foreground">Hisaab settlement</Text>
                      <Text className="text-label text-muted-foreground mt-0.5">It comes from the link to Hisaab. Unlink it to choose another type.</Text>
                    </View>
                  ) : (
                    <CreditKindChips row divider value={editCreditKind} onChange={setEditCreditKind} />
                  ))}

                {/* Category: credits have a type instead. */}
                {!editIsCredit && (
                  <CategoryPicker
                    row
                    divider
                    categories={categories}
                    categoryId={categoryId}
                    selectedCategory={selectedCategory}
                    showCategories={showCategories}
                    allowNone
                    onToggle={() => {
                      setShowCategories(!showCategories);
                      setShowPaymentModes(false);
                    }}
                    onSelect={(catId) => {
                      setCategoryId(catId);
                      setShowCategories(false);
                      // Auto-set unavoidable/discretionary based on category classification
                      const cat = categories.find((c) => c.id === catId);
                      if (cat) setIsRightSpend(cat.is_unavoidable === 1);
                    }}
                  />
                )}

                <AccountPicker
                  row
                  divider
                  label={editIsCredit ? "Into account" : "Paid from"}
                  accounts={accounts}
                  accountId={accountId}
                  selectedAccount={selectedAccount}
                  showAccounts={showAccounts}
                  onToggle={() => {
                    setShowAccounts(!showAccounts);
                    setShowCategories(false);
                    setShowPaymentModes(false);
                  }}
                  onSelect={handleAccountSelect}
                />

                {!editIsCredit && (
                  <PaymentModePicker
                    row
                    divider
                    label="Paid by"
                    paymentModes={paymentModes}
                    paymentModeId={paymentModeId}
                    selectedPaymentMode={selectedPaymentMode}
                    showPaymentModes={showPaymentModes}
                    allowNone
                    onToggle={() => {
                      setShowPaymentModes(!showPaymentModes);
                      setShowCategories(false);
                    }}
                    onSelect={(pmId) => {
                      setPaymentModeId(pmId);
                      setShowPaymentModes(false);
                    }}
                  />
                )}
              </View>

              {editIsCredit && editCreditKind === "salary" && (
                <CreditSalaryMonth date={date} override={editSalaryMonth} onChange={setEditSalaryMonth} className="mb-4" />
              )}

              {!editIsCredit && <RightSpendToggle isRightSpend={isRightSpend} onToggle={() => setIsRightSpend(!isRightSpend)} />}

              <Input
                label="Note"
                value={description}
                onChangeText={setDescription}
                placeholder={editIsCredit ? "What's this money for?" : "What was it for?"}
                maxLength={200}
                containerClassName="mb-4"
              />

              {expense.transaction_time && expense.transaction_time !== "00:00:00" && (
              <SectionTitle icon="chatbubble-outline" title="Source" className="mb-3 mt-1" />
              )}
              {/* Transaction Time (read-only — from SMS, not editable) */}
              {expense.transaction_time && expense.transaction_time !== "00:00:00" && (
                <View className="mb-4">
                  <Text className="text-label font-semibold text-muted-foreground mb-1.5">
                    Transaction Time
                  </Text>
                  <View className="flex-row items-center rounded-control border border-border bg-card px-4 py-3">
                    <Ionicons name="time-outline" size={18} color={theme.mutedForeground} />
                    <Text className="text-body text-muted-foreground ml-3">
                      {(() => {
                        const [h, m] = expense.transaction_time.split(":").map(Number);
                        const ampm = h >= 12 ? "PM" : "AM";
                        const hour12 = h % 12 || 12;
                        return `${hour12}:${String(m).padStart(2, "0")} ${ampm}`;
                      })()}
                    </Text>
                    <Text className="text-label text-muted-foreground ml-auto">
                      Read-only
                    </Text>
                  </View>
                </View>
              )}


              {/* ───── Split-tender management ─────
                  - Standalone expenses can be converted to split-tender
                  - Existing legs can add siblings (up to cap) or unlink from the group
                  Split-tender is not offered for credits or forecasts. */}
              {!editIsCredit && expense.nature !== "forecast" && (
                <View className="mb-4">
                  {extraLegs.map((leg, idx) => {
                    const legAccount = accounts.find((a) => a.id === leg.accountId);
                    const legPM = paymentModes.find((p) => p.id === leg.paymentModeId);
                    const legAmt = parseAmount(leg.amount);
                    const legValid = legAmt != null && legAmt > 0;
                    return (
                      <View
                        key={leg.key}
                        className="rounded-control border border-border p-3 mb-2"
                        style={{ backgroundColor: theme.alpha("primary", 0.1) }}
                      >
                        <View className="flex-row items-center justify-between mb-2">
                          <View className="flex-row items-center">
                            <Ionicons name="card-outline" size={16} color={theme.primary} />
                            <Text
                              className="ml-2 text-label font-semibold uppercase tracking-wider"
                              style={{ color: theme.primary }}
                            >
                              New payment source {idx + 1}
                            </Text>
                          </View>
                          <Pressable
                            onPress={() =>
                              setExtraLegs((prev) => prev.filter((l) => l.key !== leg.key))
                            }
                            hitSlop={8}
                            accessibilityLabel="Remove this new payment source"
                            accessibilityRole="button"
                          >
                            <Ionicons name="close-circle" size={18} color={theme.mutedForeground} />
                          </Pressable>
                        </View>

                        <Input formula
                          label="Amount"
                          value={leg.amount}
                          onChangeText={(text) =>
                            setExtraLegs((prev) =>
                              prev.map((l) => (l.key === leg.key ? { ...l, amount: text } : l)),
                            )
                          }
                          placeholder="0.00"
                          keyboardType="decimal-pad"
                          error={!legValid && leg.amount.length > 0 ? "Enter a positive amount" : undefined}
                          containerClassName="mb-3"
                        />

                        <AccountPicker
                          accounts={accounts}
                          accountId={leg.accountId}
                          selectedAccount={legAccount}
                          showAccounts={leg.showAccounts}
                          onToggle={() =>
                            setExtraLegs((prev) =>
                              prev.map((l) =>
                                l.key === leg.key
                                  ? { ...l, showAccounts: !l.showAccounts, showPaymentModes: false }
                                  : { ...l, showAccounts: false, showPaymentModes: false },
                              ),
                            )
                          }
                          onSelect={(acctId) =>
                            setExtraLegs((prev) =>
                              prev.map((l) =>
                                l.key === leg.key
                                  ? { ...l, accountId: acctId, showAccounts: false }
                                  : l,
                              ),
                            )
                          }
                        />

                        <PaymentModePicker
                          paymentModes={paymentModes}
                          paymentModeId={leg.paymentModeId}
                          selectedPaymentMode={legPM}
                          showPaymentModes={leg.showPaymentModes}
                          onToggle={() =>
                            setExtraLegs((prev) =>
                              prev.map((l) =>
                                l.key === leg.key
                                  ? { ...l, showPaymentModes: !l.showPaymentModes, showAccounts: false }
                                  : { ...l, showAccounts: false, showPaymentModes: false },
                              ),
                            )
                          }
                          onSelect={(pmId) =>
                            setExtraLegs((prev) =>
                              prev.map((l) =>
                                l.key === leg.key
                                  ? { ...l, paymentModeId: pmId, showPaymentModes: false }
                                  : l,
                              ),
                            )
                          }
                        />
                      </View>
                    );
                  })}

                  {/* Add-another button — only if under the cap */}
                  {siblings.length + 1 + extraLegs.length < MAX_PURCHASE_GROUP_LEGS && (
                    <Pressable
                      onPress={() =>
                        setExtraLegs((prev) => [
                          ...prev,
                          {
                            key: `leg-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                            amount: "",
                            accountId: null,
                            paymentModeId: null,
                            showAccounts: false,
                            showPaymentModes: false,
                          },
                        ])
                      }
                      className="flex-row items-center justify-center py-3 rounded-control border border-dashed border-border"
                      accessibilityRole="button"
                      accessibilityLabel="Add another payment source"
                    >
                      <Ionicons
                        name="add-circle-outline"
                        size={18}
                        color={theme.primary}
                      />
                      <Text
                        className="ml-2 text-body font-medium"
                        style={{ color: theme.primary }}
                      >
                        Add another payment source
                      </Text>
                    </Pressable>
                  )}

                  {/* Remove from group (only when this expense is already a leg) */}
                  {expense.purchase_group_id && extraLegs.length === 0 && (
                    <Pressable
                      onPress={() => {
                        alert(
                          "Remove from split purchase?",
                          "This leg will become a standalone expense. The other legs of the purchase will remain grouped (unless this leaves only one - in which case the remaining leg becomes standalone too).",
                          [
                            { text: "Cancel", style: "cancel" },
                            {
                              text: "Remove",
                              style: "destructive",
                              onPress: async () => {
                                try {
                                  await unlinkFromGroup(expense.id);
                                  const updated = await getExpenseById(expense.id);
                                  if (updated) {
                                    setExpense(updated);
                                    setOriginalExpense(updated);
                                    setSiblings([]);
                                  }
                                } catch (e) {
                                  alert("Error", formatError("Remove from group", e));
                                }
                              },
                            },
                          ],
                        );
                      }}
                      className="flex-row items-center justify-center py-3 mt-2 rounded-control"
                      style={{ backgroundColor: tint(theme.danger, 0.08) }}
                      accessibilityRole="button"
                      accessibilityLabel="Remove this leg from the split purchase"
                    >
                      <Ionicons
                        name="unlink-outline"
                        size={16}
                        color={theme.danger}
                      />
                      <Text
                        className="ml-2 text-body font-medium"
                        style={{ color: theme.danger }}
                      >
                        Remove from split purchase
                      </Text>
                    </Pressable>
                  )}

                  {extraLegs.length > 0 && (
                    <Text className="text-label text-faint-foreground mt-2">
                      New legs inherit the merchant, date, category, and description of this expense. Up to {MAX_PURCHASE_GROUP_LEGS} payment sources per purchase.
                    </Text>
                  )}
                </View>
              )}

            </View>
          ) : (
            /* ========== READ-ONLY MODE (Axio-inspired) ========== */
            /* For credits, hide sections that don't apply (splits, right-spend,
               forecast actions, mark-as-transfer). Credits show amount, date,
               account, merchant/payer, category, and notes. */
            <View className="pb-8">
              {/* 1. Hero Card */}
              <ExpenseHeroCard
                merchantName={expense.merchant_name}
                description={expense.description}
                amount={expense.amount}
                categoryName={expenseCategory?.name ?? null}
                categoryColor={expenseCategory?.color ?? null}
                categoryIcon={expenseCategory?.icon ?? null}
                date={expense.date}
                dueDate={expense.due_date}
                transactionTime={expense.transaction_time}
                source={expense.source}
                nature={expense.nature}
                status={expense.status}
                refundedAmount={refundedAmount}
                splitOriginalAmount={expense.split_original_amount}
                isTransfer={!!transfer}
              />

              {/* The likely next steps, by state; everything else is behind More. */}
              <ActionRow className="mx-4 mb-1" items={primaryActions} />

              {expense.nature === "credit" && expense.credit_kind === "salary" && (
                <CreditSalaryMonth expenseId={expense.id} date={expense.date} override={expense.salary_for_month} />
              )}

              {/* 1a. Money event — FD deposit / FD closure / own-account transfer / SIP */}
              {expense.money_event && (
                <MoneyEventPanel
                  expense={expense}
                  bankName={expenseAccount?.bank_name ?? null}
                  onSetUpFD={() => setMarkAsFDVisible(true)}
                  onPickTransferAccount={() =>
                    expense.nature === "credit" ? setCreditTransferPickerVisible(true) : setTransferPickerVisible(true)
                  }
                  onLinkBucket={() => setInvestmentSheetVisible(true)}
                  onRecordWithdrawal={() => setWithdrawalSheetVisible(true)}
                  onChanged={() => {
                    getExpenseById(id).then((e) => e && setExpense(e)).catch(() => {});
                  }}
                  openFdPicker={openFdPicker}
                  onFdPickerOpened={() => setOpenFdPicker(false)}
                />
              )}

              {/* 1b. Split-tender siblings (if this expense is one leg of a split purchase) */}
              {siblings.length > 0 && (
                <LinkedCard
                  heading="Split payment"
                  icon="git-branch-outline"
                  title={`Paid with ${siblings.length + 1} payment sources`}
                  subtitle="Tap one to open it"
                  right={<Text className="text-body font-bold text-foreground">{formatAmount(expense.amount + siblings.reduce((s, sib) => s + sib.amount, 0))}</Text>}
                >
                  {siblings.map((sib) => {
                    const sibAccount = accounts.find((a) => a.id === sib.account_id);
                    const sibPM = paymentModes.find((p) => p.id === sib.payment_mode_id);
                    const label =
                      sibAccount?.account_label ||
                      (sibAccount ? `${sibAccount.bank_name} ••${sibAccount.account_identifier.slice(-4)}` : sibPM?.name ?? "Unknown source");
                    return (
                      <FieldRow
                        key={sib.id}
                        label={label}
                        value={formatAmount(sib.amount)}
                        onPress={() => router.push(`/expense/${sib.id}`)}
                        accessibilityLabel={`Open the payment from ${label}`}
                      />
                    );
                  })}
                </LinkedCard>
              )}

              {/* 2a. Timeline — detection + due + payment dates (forecasts only) */}
              {expense.nature === "forecast" && (() => {
                const fmt = (d: Date) => d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
                const detected = fmt(new Date(expense.created_at));
                const due = expense.due_date ? fmt(new Date(expense.due_date + "T00:00:00")) : null;
                const isPaid = expense.status === "rejected" && expense.paid_from_account_id;
                const paidOn = isPaid ? fmt(new Date(expense.updated_at)) : null;
                return (
                  <View className="mx-4 mt-3 rounded-card bg-card border border-border px-4 pb-1">
                    <Text className={COMPONENTS.cardHeading} accessibilityRole="header">Timeline</Text>
                    <FieldRow divider={false} label="Detected" value={detected} />
                    {due && <FieldRow label="Due" value={due} />}
                    {paidOn && <FieldRow label="Paid on" value={paidOn} valueColor={theme.success} />}
                  </View>
                );
              })()}

              {/* 2. What and Where */}
              <View className="mx-4 mt-3 rounded-card bg-card border border-border px-4 pb-1">
                <Text className={COMPONENTS.cardHeading} accessibilityRole="header">What</Text>
                <FieldRow
                  divider={false}
                  label={expense.nature === "credit" ? "Type" : "Category"}
                  onPress={handleEdit}
                  accessibilityLabel={`${expense.nature === "credit" ? "Type" : "Category"}: ${expenseCategory?.name ?? "not set"}. Edit`}
                >
                  {expenseCategory ? (
                    <Chip variant="category" icon={expenseCategory.icon as keyof typeof Ionicons.glyphMap} color={expenseCategory.color} label={expenseCategoryLabel ?? expenseCategory.name} />
                  ) : expense.nature === "credit" ? (
                    <Text className="text-body text-muted-foreground">Not set</Text>
                  ) : (
                    <Chip variant="add" label="Add category" />
                  )}
                </FieldRow>
                {expense.nature !== "credit" && (
                  <FieldRow label="Spend" value={expense.is_right_spend !== 0 ? "Unavoidable" : "Discretionary"} />
                )}
                <View className="py-3 border-t border-border" ref={tagsSectionRef} collapsable={false}>
                  <Text className={`${COMPONENTS.fieldRow.label} mb-2`}>Tags</Text>
                  <TagPicker
                    expenseId={expense.id}
                    onOpen={() => {
                      setTagPickerOpen(true);
                      /*
                        Bring the Tags section to the top of the viewport, not the bottom of the
                        form. This was scrollToEnd, but Tags is followed by several more sections
                        on this screen (forecast actions, group legs, investment link, danger
                        zone), so ending up at the end scrolled far past the picker that just
                        opened - the "form goes up way too much" report.
                      */
                      scrollTagsIntoView();
                    }}
                    onClose={() => setTagPickerOpen(false)}
                  />
                </View>
                {expense.description ? <FieldRow label="Note" value={expense.description} multiline /> : null}
              </View>

              <View className="mx-4 mt-3 rounded-card bg-card border border-border px-4 pb-1">
                <Text className={COMPONENTS.cardHeading} accessibilityRole="header">Where</Text>
                <FieldRow
                  divider={false}
                  label="Account"
                  value={
                    expenseAccount
                      ? expenseAccount.account_label || `${expenseAccount.bank_name} ••${expenseAccount.account_identifier.slice(-4)}`
                      : "Not set"
                  }
                  valueColor={expenseAccount ? undefined : theme.mutedForeground}
                  onPress={expenseAccount ? () => navigateToTransferAccountLedger(expenseAccount.id) : undefined}
                />
                <FieldRow label={expense.nature === "credit" ? "From" : "Merchant"} value={expense.merchant_name || "Not set"} valueColor={expense.merchant_name ? undefined : theme.mutedForeground} />
                <FieldRow label="Paid by" value={expensePaymentMode?.name ?? "Not set"} valueColor={expensePaymentMode ? undefined : theme.mutedForeground}>
                  {expensePaymentMode ? (
                    <Ionicons name={TYPE_ICONS[expensePaymentMode.type as PaymentModeType]} size={14} color={theme.mutedForeground} style={{ marginLeft: 6 }} />
                  ) : null}
                </FieldRow>
              </View>

              {/* 4. Split Section — not applicable for credits, nor my share of a household member's
                  bill (Together keeps that one; its split is theirs) */}
              {expense.nature !== "credit" && !expense.household_ref && splitView && (
              <View>
                <SplitCard
                    view={splitView}
                    onEdit={() => setShowSplitEdit(true)}
                    onOpenPerson={(p) => {
                      const { startDate, endDate } = getMonthDateRange(expense.date.substring(0, 7));
                      router.push({
                        pathname: "/hisaab/ledger",
                        params: { personId: p.personId, personName: p.name, fromDate: startDate, toDate: endDate },
                      });
                    }}
                  />
              </View>
              )}

              {/* Together: shared with the household and how it's split (not on my share of someone else's bill). */}
              {expense && expense.nature === "realized" && !expense.household_ref && !expense.deleted_at && (
                <View className="mx-4">
                  <SharedWithHome
                    // Re-read when the split changes: it says how the bill is shared.
                    key={`${expense.split_hisaab_entry_id ?? ""}:${expense.split_original_amount ?? ""}`}
                    expenseId={expense.id}
                    categoryId={expense.category_id}
                    total={expense.split_original_amount ?? expense.amount}
                  />
                </View>
              )}
              {expense?.household_ref ? (
                <View className="mx-4">
                  <HouseholdShareLink householdRef={expense.household_ref} />
                </View>
              ) : null}

              {/* 4c. Forecast Actions (only for forecasts) */}
              {expense.nature === "forecast" && (
                <View className="mx-4 mt-3 rounded-card bg-card border border-border overflow-hidden">
                  <Text className={`${COMPONENTS.cardHeading} px-4`} accessibilityRole="header">Forecast</Text>
                  <ForecastActionBar
                    forecastId={expense.id}
                    forecastType={expense.forecast_type}
                    onMarkAsPaid={handleForecastMarkPaid}
                    onRealiseNow={handleForecastRealise}
                    onDelete={handleForecastDelete}
                    onRepaymentPaid={handleForecastRepaymentPaid}
                    onPaidExternally={handleForecastPaidExternally}
                  />
                </View>
              )}

              {/* 4d. Transfer Details (shown when expense is reclassified as transfer, but NOT when the destination is a fixed deposit — that gets its own card below). */}
              {transfer && !fdProduct && (
                <LinkedCard
                  heading="Transfer"
                  icon="swap-horizontal"
                  color={theme.data.transfer}
                  title={`Moved ${formatAmount(transfer.amount)} between your accounts`}
                  subtitle={formatDate(transfer.date)}
                  actions={[{ label: "Undo transfer", icon: "arrow-undo-outline", onPress: handleUndoTransfer }]}
                  note="Undo turns it back into an expense."
                >
                  <FieldRow label="From" value={(() => { const a = accounts.find((x) => x.id === transfer.from_account_id); return a ? (a.account_label || `${a.bank_name} ••${a.account_identifier.slice(-4)}`) : "Unknown account"; })()} onPress={() => navigateToTransferAccountLedger(transfer.from_account_id)} />
                  <FieldRow label="To" value={(() => { const a = accounts.find((x) => x.id === transfer.to_account_id); return a ? (a.account_label || `${a.bank_name} ••${a.account_identifier.slice(-4)}`) : "Unknown account"; })()} onPress={() => navigateToTransferAccountLedger(transfer.to_account_id)} />
                </LinkedCard>
              )}

              {/* 4d-ii. Fixed Deposit Details (shown when this expense is the deposit
                  transfer for an FD created via "Mark as fixed deposit"). */}
              {transfer && fdProduct && (
                <LinkedCard
                  heading="Fixed deposit"
                  icon="cash-outline"
                  title={
                    accounts.find((a) => a.id === fdProduct.financial_account_id)?.account_label ??
                    accounts.find((a) => a.id === fdProduct.financial_account_id)?.bank_name ??
                    "Fixed deposit"
                  }
                  subtitle={`${INSTRUMENT_LABELS[fdProduct.instrument]} · tap to edit`}
                  onPressTitle={() => router.push({ pathname: "/settings/account-detail", params: { accountId: fdProduct.financial_account_id } })}
                  actions={fdProduct.status === "active" ? [{ label: "Undo fixed deposit", icon: "arrow-undo-outline", onPress: handleUndoFD }] : []}
                  note={fdProduct.status === "active" ? "Undo turns it back into an expense." : "This fixed deposit has matured, so it can no longer be undone."}
                >
                  <FieldRow label="Principal" value={fdProduct.principal != null ? formatAmount(fdProduct.principal) : "—"} />
                  {isFDIncomplete(fdProduct) ? (
                    <FieldRow label="Interest & maturity" value="Not set yet" valueColor={theme.mutedForeground} />
                  ) : (
                    <>
                      <FieldRow label="Interest" value={`${fdProduct.interest_rate_pa}% a year (${fdProduct.interest_method})`} />
                      <FieldRow label="Matures" value={fdProduct.maturity_date ? formatDate(fdProduct.maturity_date) : "—"} />
                      {fdProduct.maturity_amount_override != null && (
                        <FieldRow label="Corrected maturity" value={formatAmount(fdProduct.maturity_amount_override)} />
                      )}
                    </>
                  )}
                  <FieldRow label="Status" value={fdProduct.status.charAt(0).toUpperCase() + fdProduct.status.slice(1)} />
                  {fdBucketName ? <FieldRow label="Investment bucket" value={fdBucketName} /> : null}
                </LinkedCard>
              )}

              {/* v15.12.0: Linked-to-hisaab — this credit is a settlement. Unlink keeps the credit. */}
              {expense.nature === "credit" && linkedSettlement && (
                <LinkedCard
                  heading="Hisaab settlement"
                  icon="people"
                  title={`Settlement from ${linkedSettlement.personName}`}
                  subtitle="Applied against their hisaab balance"
                  onPressTitle={() => router.push(`/hisaab/ledger?personId=${linkedSettlement.personId}`)}
                  actions={[
                    { label: "View ledger", primary: true, onPress: () => router.push(`/hisaab/ledger?personId=${linkedSettlement.personId}`) },
                    { label: "Unlink", onPress: handleUnlinkSettlement },
                  ]}
                />
              )}

              {/* This credit is a refund of an expense. Unlink keeps the credit in the ledger. */}
              {expense.nature === "credit" && expense.refund_of_expense_id && (
                <LinkedCard
                  heading="Refund"
                  icon="return-up-back"
                  color={theme.success}
                  title={`Refund for ${linkedExpenseSummary ?? "an expense"}`}
                  subtitle="Takes this off that expense in budgets and insights"
                  onPressTitle={() => router.push(`/expense/${expense.refund_of_expense_id}`)}
                  actions={[
                    { label: "View expense", primary: true, onPress: () => router.push(`/expense/${expense.refund_of_expense_id}`) },
                    { label: "Unlink", onPress: handleUnlinkCreditAsRefund },
                  ]}
                />
              )}

              {/* v17.0.0: Investment-linked */}
              {investmentLink && (
                <LinkedCard
                  heading="Investment"
                  icon="trending-up"
                  title={investmentBucketName ?? "Investment bucket"}
                  subtitle="Credited to the bucket, left out of this month's budget"
                  onPressTitle={() => router.push({ pathname: "/goals/investment-detail", params: { bucketId: investmentLink.investment_bucket_id } })}
                  actions={[
                    { label: "View bucket", primary: true, onPress: () => router.push({ pathname: "/goals/investment-detail", params: { bucketId: investmentLink.investment_bucket_id } }) },
                    { label: "Unlink", onPress: handleUnlinkInvestment },
                  ]}
                />
              )}

              {/* v17.4.0: Loan-linked */}
              {loanLink && (
                <LinkedCard
                  heading="Loan payment"
                  icon={loanLink.link_kind === "emi" ? "calendar" : "trending-down"}
                  title={`${loanLink.link_kind === "emi" ? "EMI" : "Prepayment"}${linkedLoanBankName ? ` · ${linkedLoanBankName}` : ""}${linkedLoan ? ` ${linkedLoan.loan_type}` : ""}`}
                  subtitle={loanLink.link_kind === "emi" ? "Logged against the scheduled instalment" : "Principal reduced, left out of the budget"}
                  onPressTitle={() => router.push({ pathname: "/loans/[id]", params: { id: loanLink.loan_account_id } })}
                  actions={[
                    { label: "View loan", primary: true, onPress: () => router.push({ pathname: "/loans/[id]", params: { id: loanLink.loan_account_id } }) },
                    { label: "Unlink", onPress: handleUnlinkLoan },
                  ]}
                />
              )}

              {/* v14.7.0: Recurring-reminder suggestion. Shown only when this realized expense isn't
                  already linked and a pending rule matches by merchant + date window. "Link"
                  fulfils the reminder; "Not this one" hides it for this session only. */}
              {expense.nature === "realized" && suggestedReminder && (
                <LinkedCard
                  heading="Suggestion"
                  icon="repeat-outline"
                  title="Link to a reminder?"
                  subtitle={`This looks like the payment for a reminder due ${suggestedReminder.next_due_date}.`}
                  actions={[
                    {
                      label: "Link",
                      primary: true,
                      onPress: async () => {
                        try {
                          await fulfillReminder(suggestedReminder.id, expense.id);
                          const rules = await getActiveRecurringRules(DEFAULT_USER_ID);
                          const match = rules.find((r) => r.id === suggestedReminder.id);
                          setFulfilledRule(match ?? suggestedReminder);
                          setSuggestedReminder(null);
                        } catch (e) {
                          alert("Couldn't link", formatError("Link reminder", e));
                        }
                      },
                    },
                    { label: "Not this one", onPress: () => setSuggestedReminder(null) },
                  ]}
                />
              )}

              {/* Refunds recorded against this expense, each with its own Undo */}
              {expense.nature === "realized" && refunds.length > 0 && (
                <LinkedCard
                  heading="Refunds"
                  icon="return-down-back-outline"
                  color={theme.success}
                  title={refunds.length > 1 ? `${refunds.length} refunds` : "Refunded"}
                  subtitle={`${formatAmount(refunds.reduce((sum, r) => sum + r.amount, 0))} back so far`}
                >
                  {refunds.map((refund, idx) => (
                    <FieldRow key={refund.id} label={refunds.length > 1 ? `Refund ${idx + 1} · ${refund.date}` : refund.date} value={formatAmount(refund.amount)}>
                      <Pressable
                        onPress={() => handleUndoRefund(refund.id)}
                        hitSlop={8}
                        className="ml-3"
                        accessibilityRole="button"
                        accessibilityLabel={`Undo the refund of ${formatAmount(refund.amount)}`}
                      >
                        <Text className="text-meta font-semibold" style={{ color: theme.primary }}>Undo</Text>
                      </Pressable>
                    </FieldRow>
                  ))}
                </LinkedCard>
              )}

              {/* 5. Source: how it got here, with what a rule or reminder did to it */}
              <ExpenseMetadata expense={expense}>
                {expense.applied_rule_id && appliedRuleSummary ? (
                  <FieldRow
                    label={expense.applied_rule_manually ? "Rule applied by you" : "Changed by a rule"}
                    value={appliedRuleSummary}
                    onPress={() => router.push(`/settings/smart-rules/${expense.applied_rule_id}`)}
                  />
                ) : null}
                {expense.nature === "realized" && fulfilledRule ? (
                  <FieldRow
                    label="Reminder"
                    value={fulfilledRule.notes || `Paid · ${ruleFrequencyLabel(fulfilledRule.frequency, fulfilledRule.repeat_ordinal, fulfilledRule.repeat_weekday)}`}
                    onPress={() => router.push(`/settings/recurring-rule-detail?ruleId=${fulfilledRule.id}`)}
                  >
                    <Pressable
                      onPress={async () => {
                        try {
                          await unfulfillReminder(expense.id, { revert: true });
                          setFulfilledRule(null);
                          toast("Reminder unlinked, and what it changed put back");
                        } catch (err) {
                          alert("Couldn't unlink", formatError("Unlink reminder", err));
                        }
                      }}
                      accessibilityRole="button"
                      accessibilityLabel="Unlink this reminder"
                      hitSlop={8}
                      className="ml-3"
                    >
                      <Text className="text-meta font-semibold" style={{ color: theme.primary }}>Undo</Text>
                    </Pressable>
                  </FieldRow>
                ) : null}
              </ExpenseMetadata>
            </View>
          )}
        </ScrollView>
        {editing && <StickySaveBar title="Save changes" onPress={handleSave} loading={saving} />}
      </KeyboardAvoidingView>

      <MoreActionsSheet visible={moreOpen} onClose={() => setMoreOpen(false)} groups={moreGroups} />

      {expense && (
        <SplitEditSheet
          visible={showSplitEdit}
          onClose={() => setShowSplitEdit(false)}
          totalAmount={expense.split_original_amount ?? expense.amount}
          initial={splitDraft}
          onSave={handleSplitSave}
          onRemove={splitView ? handleSplitRemove : undefined}
        />
      )}

      <AccountPickerSheet
        visible={repaymentPickerVisible}
        onSelect={handleRepaymentAccountSelected}
        onClose={() => setRepaymentPickerVisible(false)}
        title="Pay from which account?"
      />

      <AccountPickerSheet
        visible={transferPickerVisible}
        onSelect={handleTransferAccountSelected}
        onClose={() => setTransferPickerVisible(false)}
        title="Transfer to which account?"
        filterTypes={["savings", "credit_card", "wallet", "demat"]}
      />

      {expense && expense.account_id && (
        <MarkAsFDSheet
          visible={markAsFDVisible}
          expenseId={id}
          expenseUpdatedAt={expense.updated_at}
          sourceAccountId={expense.account_id}
          amount={expense.amount}
          date={expense.date}
          suggestedBankName={expense.merchant_name ?? expenseAccount?.bank_name ?? ""}
          onDone={handleFDCreated}
          onClose={() => setMarkAsFDVisible(false)}
        />
      )}

      {expense.nature === "credit" && expense.account_id && (
        <InvestmentWithdrawalSheet
          visible={withdrawalSheetVisible}
          creditId={expense.id}
          amount={expense.amount}
          suggestedName={expense.merchant_name ?? ""}
          onDone={() => {
            setWithdrawalSheetVisible(false);
            toast("Recorded as a withdrawal from your investment", { tone: "success" });
            router.back();
          }}
          onClose={() => setWithdrawalSheetVisible(false)}
        />
      )}

      <AccountPickerSheet
        visible={creditTransferPickerVisible}
        onSelect={handleCreditTransferSourceSelected}
        onClose={() => setCreditTransferPickerVisible(false)}
        title={
          expenseAccount?.account_type === "credit_card"
            ? "Pay from which account?"
            : "Money came from which account?"
        }
        filterTypes={["savings", "wallet", "demat"]}
        excludeAccountId={expense?.account_id ?? undefined}
      />

      {/* Demat fund/portfolio + optional bucket follow-up. Rendered only when
          a Mark-as-Transfer lands in a demat account; dismissible via Skip. */}
      {pendingDematTransfer && (
        <DematTransferTargetSheet
          visible={true}
          dematAccountLabel={pendingDematTransfer.dematAccountLabel}
          amount={pendingDematTransfer.amount}
          date={pendingDematTransfer.date}
          onConfirm={handleConfirmDematTarget}
          onClose={handleSkipDematTarget}
        />
      )}

      {/* Reminder sheet — opens from the "Set reminder" action row above. */}
      {expense && (
        <RecurringRuleSheet
          visible={recurringSheetVisible}
          defaultStartDate={expense.date}
          onConfirm={handleCreateRecurring}
          onClose={() => setRecurringSheetVisible(false)}
        />
      )}

      {/* v15.12.0: Hisaab settlement person picker. */}
      {expense && (
        <HisaabSettlementPickerSheet
          visible={hisaabSettlementSheetVisible}
          creditAmount={expense.amount}
          onPick={handleHisaabSettlementPersonSelected}
          onClose={() => setHisaabSettlementSheetVisible(false)}
        />
      )}

      {/* Tag as refund — expense picker for existing credits. */}
      {expense && (
        <RefundExpensePickerSheet
          visible={refundExpensePickerVisible}
          creditAmount={expense.amount}
          onPick={handleLinkAsRefund}
          onClose={() => setRefundExpensePickerVisible(false)}
        />
      )}

      {/* v17.0.0: Investment Bucket picker. */}
      {expense && V15_FLAGS.v17_expense_investment_link && (
        <InvestmentBucketPickerSheet
          visible={investmentSheetVisible}
          expenseAmount={expense.amount}
          onPick={handleInvestmentBucketSelected}
          onClose={() => setInvestmentSheetVisible(false)}
        />
      )}

      {/* v17.4.0: Loan payment picker (EMI or prepayment). */}
      {expense && V15_FLAGS.v17_loans_v1 && (
        <LoanPaymentPickerSheet
          visible={loanSheetVisible}
          expenseAmount={expense.amount}
          expenseDate={expense.date}
          onSubmit={handleLoanPaymentSubmit}
          onClose={() => setLoanSheetVisible(false)}
        />
      )}

      {/* Refund target picker — same account or a different one. */}
      {expense && (
        <RefundTargetSheet
          visible={refundTargetSheetVisible}
          sourceAccountId={expense.account_id}
          onPick={(accountId) => {
            setRefundTargetSheetVisible(false);
            router.push({
              pathname: "/expense/add",
              params: {
                type: "refund",
                linkExpenseId: expense.id,
                ...(accountId ? { refundAccountId: accountId } : {}),
              },
            });
          }}
          onClose={() => setRefundTargetSheetVisible(false)}
        />
      )}

      {/* Rule picker sheet */}
      <Sheet visible={rulePickerVisible} onClose={() => setRulePickerVisible(false)} maxHeightPct={70}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 20, paddingBottom: 12 }}>
            <Text className="text-heading font-bold text-foreground">Apply rule</Text>
            <Pressable onPress={() => setRulePickerVisible(false)} hitSlop={8}>
              <Ionicons name="close" size={20} color={theme.mutedForeground} />
            </Pressable>
          </View>
          {availableRules.length === 0 ? (
            <View style={{ alignItems: "center", padding: 32 }}>
              <Text className="text-meta text-muted-foreground">No active rules found.</Text>
            </View>
          ) : (
            <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
              {availableRules.map((rule) => (
                <Pressable
                  key={rule.id}
                  onPress={() => handleApplyRule(rule)}
                  disabled={applyingRuleId === rule.id}
                  style={{
                    flexDirection: "row", alignItems: "center",
                    paddingHorizontal: 20, paddingVertical: 14,
                    opacity: applyingRuleId === rule.id ? 0.5 : 1,
                  }}
                  accessibilityRole="button"
                  accessibilityLabel={`Apply rule: ${rule.name}`}
                >
                  <View
                    className="rounded-control"
                    style={{
                      width: 36, height: 36,
                      backgroundColor: theme.alpha("primary", 0.09),
                      alignItems: "center", justifyContent: "center", marginRight: 12,
                    }}
                  >
                    <Ionicons name="flash-outline" size={17} color={theme.primary} />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text className="text-body font-semibold text-foreground">{rule.name}</Text>
                    <Text className="text-meta text-muted-foreground mt-0.5">
                      {rule.actions.map((a) => a.type.replace(/_/g, " ")).join(" · ")}
                    </Text>
                  </View>
                  {applyingRuleId === rule.id ? (
                    <Text className="text-meta text-muted-foreground">Applying…</Text>
                  ) : (
                    <Ionicons name="chevron-forward" size={16} color={theme.mutedForeground} />
                  )}
                </Pressable>
              ))}
            </ScrollView>
          )}
      </Sheet>

    </ScreenContainer>
  );
}
