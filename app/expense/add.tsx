import { applyStartDate, isBeforeStartDate } from "@/services/start-date";
import { formatDateForDisplay } from "@/utils/expense-validation";
import { FormFooter } from "@/components/ui/FormParts";
import { isPartOn } from "@/services/customise";
import { CreditSalaryMonth } from "@/components/expense/CreditSalaryMonth";
import { setCreditSalaryMonth } from "@/services/salary-periods";
import { AmountInput } from "@/components/expense/AmountInput";
import {
    AccountPicker,
    FieldButton,
    CategoryPicker,
    DateSelector,
    MerchantPicker,
    PaymentModePicker,
    RightSpendToggle,
} from "@/components/expense/ExpenseFormFields";
import { SplitEditSheet } from "@/components/expense/SplitEditSheet";
import { draftFromConfig, draftToSave, splitModeLabel } from "@/services/split-draft";
import { TagPicker } from "@/components/expense/TagPicker";
import { RefundExpensePickerSheet } from "@/components/expense/RefundExpensePickerSheet";
import {
    CreditKindChips,
    DateQuickChips,
    MoreOptions,
    StickySaveBar,
    TransactionTypeSwitch,
    TYPE_LABEL,
    useTypeColor,
    type TransactionType,
} from "@/components/expense/TransactionFormParts";
import { createTransfer } from "@/services/account-transfer";
import { useAskIfInBalance, type JustSaved } from "@/hooks/use-ask-if-in-balance";
import { DematTransferTargetSheet } from "@/components/expense/DematTransferTargetSheet";
import { handleDematTransferSideEffects, handleDematWithdrawalSideEffects, type DematTarget } from "@/services/demat-transfer";
import { isDematLikeAccountById } from "@/services/investment-accounts";
import type { CreditKind } from "@/services/expense-types";
import { getLastAccount, rememberAccount, type FormAccountSlot } from "@/services/form-memory";
import { categorizeByMerchant } from "@/services/smart-categorizer";
import { inferCreditKind } from "@/services/sms/money-signals";
import { Input, ScreenContainer, SectionTitle, Text, Chip } from "@/components/ui";
import { DEFAULT_USER_ID } from "@/constants/app";
import { useAlert } from "@/hooks/use-alert";
import { getLinkedModesForAccount } from "@/services/account-master";
import type { Category } from "@/services/category";
import { getCategories } from "@/services/category";
import type { SplitConfig } from "@/services/expense";
import {
    computeSplitAmounts,
    createExpense,
    createSplitTender,
    fulfillReminder,
    getActiveRecurringRules,
    getExpenseById,
    MAX_PURCHASE_GROUP_LEGS,
    splitNewExpense,
} from "@/services/expense";
import { adjustSplitAfterRefund } from "@/services/expense-splits";
import type { FinancialAccount } from "@/services/financial-account";
import { getActiveAccounts } from "@/services/financial-account";
import type { HisaabPersonWithBalance } from "@/services/hisaab";
import { getPersonsWithBalances } from "@/services/hisaab";
import { getDistinctMerchantNames } from "@/services/merchant-alias";
import { getMerchantUsage, getPaymentModeUsage, type MerchantUsage } from "@/services/picker-usage";
import type { PaymentMode } from "@/services/payment-mode";
import { getPaymentModes } from "@/services/payment-mode";
import { addTagsToExpense } from "@/services/tags";

import { formatError } from "@/utils/error-message";
import type { ExpenseValidationErrors } from "@/utils/expense-validation";
import {
    formatDateForStorage,
    parseAmount,
    validateExpense,
} from "@/utils/expense-validation";
import { logger } from "@/utils/logger";
import Ionicons from "@expo/vector-icons/Ionicons";
import * as Haptics from "expo-haptics";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { updateItem } from "@/services/reconciliation/reconciliation-crud";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Keyboard, KeyboardAvoidingView, Pressable, ScrollView, View } from "react-native";
import { useTheme } from "@/hooks/use-theme";
import { LoadFailedBanner } from "@/components/ui/ListToolbar";



export default function AddExpenseScreen() {
  const alert = useAlert();
  const router = useRouter();
  const params = useLocalSearchParams<{
    type?: string;
    linkExpenseId?: string;
    copyFromExpenseId?: string;
    fulfillsReminderId?: string;
    refundAccountId?: string;
    prefillAmount?: string;
    prefillMerchant?: string;
    prefillDescription?: string;
    prefillPaymentModeId?: string;
    prefillAccountId?: string;
    prefillCategoryId?: string;
    /** A payment picture's own merchant name, when prefillMerchant is your chosen name for it. */
    prefillRawMerchant?: string;
    /** "1" unavoidable, "0" discretionary: from a picture's category or Smart Rule. */
    prefillRightSpend?: string;
    prefillDate?: string;
    prefillSplitPersonId?: string;
    prefillCreditKind?: string;
    /** Transfer destination, e.g. from a screenshot that names both accounts. */
    prefillToAccountId?: string;
    /** A reconciliation statement row this entry is for: linked to it once saved. */
    reconItemId?: string;
    /** "detail": open the saved transaction afterwards (to link an EMI or SIP to its loan or investment). */
    afterSave?: string;
  }>();
  const isRefund = params.type === "refund";
  const linkedExpenseId = params.linkExpenseId ?? null;
  const copyFromExpenseId = params.copyFromExpenseId ?? null;
  const fulfillsReminderId = params.fulfillsReminderId ?? null;
  const refundAccountId = params.refundAccountId ?? null;
  const theme = useTheme();
  const scrollRef = useRef<ScrollView>(null);
  const [tagPickerOpen, setTagPickerOpen] = useState(false);

  // Form state
  const [amount, setAmount] = useState("");
  const [description, setDescription] = useState("");
  const [merchantName, setMerchantName] = useState("");
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [paymentModeId, setPaymentModeId] = useState<string | null>(null);
  const [date, setDate] = useState(formatDateForStorage(new Date()));
  const [isRightSpend, setIsRightSpend] = useState(true);
  const [errors, setErrors] = useState<ExpenseValidationErrors>({});
  const [saving, setSaving] = useState(false);

  // What this entry records. Refunds, credit duplicates and "Add credit" are money received.
  const [txType, setTxType] = useState<TransactionType>(
    params.type === "transfer" ? "transfer" : params.type === "credit" || isRefund ? "received" : "spent",
  );
  const [creditKind, setCreditKind] = useState<CreditKind | null>(
    isRefund ? "refund" : ((params.prefillCreditKind as CreditKind | undefined) ?? null),
  );
  // Once the user picks a credit type or category, suggestions stop overwriting it.
  const creditKindTouched = useRef(isRefund || !!params.prefillCreditKind);
  const [salaryForMonth, setSalaryForMonth] = useState<string | null>(null);
  const categoryTouched = useRef(false);
  /** The pickers' recents and most-used lists (services/picker-usage). */
  const [merchantUsage, setMerchantUsage] = useState<{ recent: MerchantUsage[]; mostUsed: MerchantUsage[]; byName: Map<string, MerchantUsage> } | null>(null);
  const [modeUsage, setModeUsage] = useState<Map<string, number>>(new Map());
  /** Set by hand: a merchant pick won't overwrite these. */
  const accountTouched = useRef(false);
  const modeTouched = useRef(false);
  /** The merchant whose usual category / account / mode were filled in ("From merchant"). */
  const filledFrom = useRef<string | null>(null);
  const [accountHint, setAccountHint] = useState<string | null>(null);
  const [modeHint, setModeHint] = useState<string | null>(null);
  useEffect(() => {
    getMerchantUsage(DEFAULT_USER_ID).then(setMerchantUsage).catch(() => {});
    getPaymentModeUsage(DEFAULT_USER_ID).then(setModeUsage).catch(() => {});
  }, []);
  const [categoryHint, setCategoryHint] = useState<string | null>(null);
  // "Refund" picked on a plain credit: which expense it refunds.
  const [pickedRefund, setPickedRefund] = useState<{ id: string; summary: string } | null>(null);
  const [refundPickerOpen, setRefundPickerOpen] = useState(false);
  // Transfer destination.
  const [toAccountId, setToAccountId] = useState<string | null>(params.prefillToAccountId ?? null);
  const [showToAccounts, setShowToAccounts] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [noteOpen, setNoteOpen] = useState(false);
  const [tagsOpen, setTagsOpen] = useState(false);
  const [classOpen, setClassOpen] = useState(false);
  const [dateOpen, setDateOpen] = useState(false);

  // Tags state
  const [selectedTagIds, setSelectedTagIds] = useState<string[]>([]);

  // Set when duplicating a credit — so the new row is saved as nature='credit'
  const [isCreditDuplicate, setIsCreditDuplicate] = useState(false);

  // Split state
  const [showSplitSheet, setShowSplitSheet] = useState(false);
  const [splitConfig, setSplitConfig] = useState<SplitConfig | null>(null);
  const [persons, setPersons] = useState<HisaabPersonWithBalance[]>([]);

  // Refund split state — used when the linked expense was split with exact amounts.
  // The user must specify how much of this refund belongs to the other person.
  const [linkedExpenseSplitMode, setLinkedExpenseSplitMode] = useState<string | null>(null);
  const [otherPersonRefundShare, setOtherPersonRefundShare] = useState("");

  // Account state (V4)
  const [accountId, setAccountId] = useState<string | null>(null);
  const [accounts, setAccounts] = useState<FinancialAccount[]>([]);
  // A transfer into a demat account: asked after saving whether it went to idle cash or holdings
  // (and which investment bucket) - the same follow-up the old transfer sheets had.
  const [pendingDematTransfer, setPendingDematTransfer] = useState<{
    transferId: string;
    dematAccountId: string;
    dematAccountLabel: string;
    amount: number;
    date: string;
  } | null>(null);
  const [showAccounts, setShowAccounts] = useState(false);

  // Split-tender state — extra payment legs (primary is the main amount/account
  // above). A 2-leg purchase has 1 extra leg here; cap is 3 total legs, so
  // max 2 extras. Each extra captures its own amount, account, payment mode.
  interface ExtraLeg {
    key: string;
    amount: string;
    accountId: string | null;
    paymentModeId: string | null;
    showAccounts: boolean;
    showPaymentModes: boolean;
  }
  const [extraLegs, setExtraLegs] = useState<ExtraLeg[]>([]);
  const MAX_EXTRA_LEGS = MAX_PURCHASE_GROUP_LEGS - 1;

  // Picker data
  const [categories, setCategories] = useState<Category[]>([]);
  const [paymentModes, setPaymentModes] = useState<PaymentMode[]>([]);
  const [merchantNames, setMerchantNames] = useState<string[]>([]);
  const [showCategories, setShowCategories] = useState(false);
  const [showPaymentModes, setShowPaymentModes] = useState(false);
  const [showMerchants, setShowMerchants] = useState(false);
  const [showDatePicker, setShowDatePicker] = useState(false);

  const [loadFailed, setLoadFailed] = useState(false);
  useEffect(() => {
    async function loadData() {
      try {
        const [cats, pms, ppl, accts, merchants] = await Promise.all([
          getCategories(DEFAULT_USER_ID),
          getPaymentModes(DEFAULT_USER_ID),
          getPersonsWithBalances(DEFAULT_USER_ID),
          getActiveAccounts(DEFAULT_USER_ID),
          getDistinctMerchantNames(DEFAULT_USER_ID),
        ]);
        setCategories(cats);
        setPaymentModes(pms);
        setPersons(ppl);
        setAccounts(accts);
        setMerchantNames(merchants);
        if (params.prefillSplitPersonId) {
          const p = ppl.find((x) => x.id === params.prefillSplitPersonId);
          if (p) setSplitConfig({ paidBy: "me", splitMode: "equal", personId: p.id });
        }
        setLoadFailed(false);
      } catch {
        setLoadFailed(true);
        // Database not ready
      }
    }
    loadData();
  }, []);

  // Prefill form from a linked expense when recording a refund against it.
  // Amount defaults to the linked expense amount but user can override for
  // partial refunds. Account routes from `refundAccountId` URL param (chosen
  // via RefundTargetSheet); falls back to the linked expense's account only
  // when the param isn't set (older entry points).
  useEffect(() => {
    if (!linkedExpenseId) return;
    (async () => {
      try {
        const linked = await getExpenseById(linkedExpenseId);
        if (!linked) return;

        // Calculate remaining refundable amount to prevent exceeding original value
        const originalAmount = linked.split_original_amount ?? linked.amount;
        const { getRefundedAmount } = await import("@/services/expense");
        const alreadyRefunded = await getRefundedAmount(linkedExpenseId);
        const remainingRefundable = Math.max(0, originalAmount - alreadyRefunded);

        setAmount(String(remainingRefundable));
        if (linked.merchant_name) setMerchantName(linked.merchant_name);
        if (linked.description || linked.merchant_name) {
          setDescription(`Refund for: ${linked.description || linked.merchant_name}`);
        }
        if (refundAccountId) {
          setAccountId(refundAccountId);
        } else if (linked.account_id) {
          setAccountId(linked.account_id);
        }
        if (linked.category_id) {
          setCategoryId(linked.category_id);
          categoryTouched.current = true;
        }
        if (linked.payment_mode_id) setPaymentModeId(linked.payment_mode_id);
        // Capture split mode so we know whether to ask for the other person's refund share.
        if (linked.split_original_amount) {
          setLinkedExpenseSplitMode((linked.split_mode as string | null) ?? null);
        }
      } catch (e) {
        logger.warn("Load linked expense failed:", e);
      }
    })();
  }, [linkedExpenseId, refundAccountId]);

  // Fulfill-reminder flow — user tapped "Log new expense" on a pending
  // reminder. Prefill merchant/category/account/PM/description from the
  // rule's source expense, but leave AMOUNT BLANK (utility-based amounts
  // vary, per user feedback). On save, the effect at handleSave bottom
  // calls fulfillReminder to link the new expense to the reminder.
  useEffect(() => {
    if (!fulfillsReminderId) return;
    (async () => {
      try {
        const rules = await getActiveRecurringRules(DEFAULT_USER_ID);
        const rule = rules.find((r) => r.id === fulfillsReminderId);
        if (!rule) return;
        const src = await getExpenseById(rule.source_expense_id);
        if (!src) return;
        // Amount intentionally not prefilled.
        if (src.merchant_name) setMerchantName(src.merchant_name);
        if (src.description) setDescription(src.description);
        if (src.category_id) {
          setCategoryId(src.category_id);
          categoryTouched.current = true;
        }
        if (src.payment_mode_id) setPaymentModeId(src.payment_mode_id);
        if (src.account_id) setAccountId(src.account_id);
        if (src.is_right_spend !== null) setIsRightSpend(src.is_right_spend === 1);
      } catch (e) {
        logger.warn("Load reminder source failed:", e);
      }
    })();
  }, [fulfillsReminderId]);

  // Duplicate flow — prefill from a source expense but leave the date at
  // today (user typically wants "same expense, today"). Inherits merchant,
  // amount, category, account, payment mode, is_right_spend, description.
  // Split + tags NOT copied in v1 — user can re-split after creating; copying
  // a split config would silently put someone in the hisaab ledger without
  // the user noticing. Explicit is safer.
  useEffect(() => {
    if (!copyFromExpenseId) return;
    getExpenseById(copyFromExpenseId)
      .then((src) => {
        if (!src) return;
        const totalAmount = src.split_original_amount ?? src.amount;
        setAmount(String(totalAmount));
        if (src.merchant_name) setMerchantName(src.merchant_name);
        if (src.description) setDescription(src.description);
        if (src.category_id) setCategoryId(src.category_id);
        if (src.payment_mode_id) setPaymentModeId(src.payment_mode_id);
        if (src.account_id) setAccountId(src.account_id);
        if (src.is_right_spend !== null) setIsRightSpend(src.is_right_spend === 1);
        if (src.nature === "credit") {
          setIsCreditDuplicate(true);
          setTxType("received");
          if (src.credit_kind && src.credit_kind !== "settlement") {
            setCreditKind(src.credit_kind);
            creditKindTouched.current = true;
          }
        }
        if (src.category_id) categoryTouched.current = true;
      })
      .catch((e) => logger.warn("Load source expense for duplicate failed:", e));
  }, [copyFromExpenseId]);

  // Voice pre-fill — applied once on mount when navigated from VoiceEntrySheet.
  // IDs are already resolved by VoiceEntrySheet, so direct assignment is safe.
  useEffect(() => {
    const { prefillAmount, prefillMerchant, prefillDescription, prefillDate,
            prefillPaymentModeId, prefillAccountId, prefillCategoryId } = params;
    if (!prefillAmount && !prefillMerchant && !prefillDescription && !prefillDate &&
        !prefillPaymentModeId && !prefillAccountId && !prefillCategoryId &&
        !params.prefillSplitPersonId) return;
    if (prefillAmount) {
      const n = parseFloat(prefillAmount);
      if (!isNaN(n) && n > 0) { setAmount(String(n)); setErrors((e) => ({ ...e, amount: undefined })); }
    }
    if (prefillMerchant) setMerchantName(prefillMerchant);
    if (prefillDescription) setDescription(prefillDescription);
    if (prefillDate) setDate(prefillDate);
    if (prefillPaymentModeId) setPaymentModeId(prefillPaymentModeId);
    if (prefillAccountId) setAccountId(prefillAccountId);
    if (prefillCategoryId) {
      setCategoryId(prefillCategoryId);
      categoryTouched.current = true;
    }
    if (params.prefillRightSpend === "1" || params.prefillRightSpend === "0") setIsRightSpend(params.prefillRightSpend === "1");
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Refresh accounts when returning from account-add screen
  useFocusEffect(
    useCallback(() => {
      getActiveAccounts(DEFAULT_USER_ID).then(setAccounts).catch((e) => logger.warn("Load accounts failed:", e));
    }, []),
  );

  // Start on the account last used for this kind of entry, unless the screen was opened with one.
  const accountDefaulted = useRef(false);
  const pickLastAccount = useCallback(
    (slot: FormAccountSlot) => {
      const id = getLastAccount(slot);
      return id && accounts.some((a) => a.id === id) ? id : null;
    },
    [accounts],
  );
  useEffect(() => {
    if (accountDefaulted.current || accounts.length === 0) return;
    accountDefaulted.current = true;
    if (params.prefillAccountId || refundAccountId || linkedExpenseId || copyFromExpenseId || fulfillsReminderId) return;
    if (txType === "transfer") {
      setAccountId((a) => a ?? pickLastAccount("transfer_from"));
      setToAccountId((t) => t ?? pickLastAccount("transfer_to"));
    } else {
      setAccountId((a) => a ?? pickLastAccount(txType === "received" ? "received" : "spent"));
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accounts]);

  const changeType = useCallback(
    (t: TransactionType) => {
      setTxType(t);
      setMoreOpen(false);
      if (t !== "spent") {
        setSplitConfig(null);
        setExtraLegs([]);
      }
      if (t === "transfer") {
        setAccountId((a) => a ?? pickLastAccount("transfer_from"));
        setToAccountId((x) => x ?? pickLastAccount("transfer_to"));
      } else {
        setAccountId((a) => a ?? pickLastAccount(t === "received" ? "received" : "spent"));
      }
    },
    [pickLastAccount],
  );

  // Suggestions from who you paid / who paid you: a category for spending, a type for credits.
  const categoryIdRef = useRef(categoryId);
  categoryIdRef.current = categoryId;
  useEffect(() => {
    const m = merchantName.trim();
    if (txType === "received") {
      if (!creditKindTouched.current) setCreditKind(inferCreditKind(m));
      return;
    }
    if (txType !== "spent" || categoryTouched.current || m.length < 2) return;
    const timer = setTimeout(() => {
      categorizeByMerchant(DEFAULT_USER_ID, m)
        .then((r) => {
          if (categoryTouched.current || filledFrom.current === m.toLowerCase() || !r.categoryId) return;
          setCategoryId(r.categoryId);
          setCategoryHint(`suggested from ${m}`);
          const cat = categories.find((c) => c.id === r.categoryId);
          if (cat) setIsRightSpend(cat.is_unavoidable === 1);
        })
        .catch(() => {});
    }, 400);
    return () => clearTimeout(timer);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [merchantName, txType, categories]);

  const selectedCategory = categories.find((c) => c.id === categoryId);
  const selectedPaymentMode = paymentModes.find((p) => p.id === paymentModeId);
  const selectedAccount = accounts.find((a) => a.id === accountId);

  // V4: Auto-suggest payment mode when account changes
  const handleAccountSelect = useCallback(
    async (acctId: string | null) => {
      accountTouched.current = true;
      setAccountHint(null);
      setAccountId(acctId);
      setShowAccounts(false);
      if (!acctId) return;
      const linkedModes = await getLinkedModesForAccount(acctId);
      if (linkedModes.length === 1) {
        setPaymentModeId(linkedModes[0].id);
      } else if (linkedModes.length > 1) {
        // Filter payment mode list to show linked modes first — user picks
        setShowPaymentModes(true);
      }
    },
    [],
  );

  const splitPerson = splitConfig ? persons.find((p) => p.id === splitConfig.personId) : null;
  const splitDraft = useMemo(
    () => (splitConfig ? draftFromConfig(parsedAmountForPreview, splitConfig) : null),
    // The sheet resets when this changes, so it follows the split, not each digit typed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [splitConfig],
  );
  const parsedAmountForPreview = parseAmount(amount) ?? 0;
  const splitPreview = splitConfig && parsedAmountForPreview > 0
    ? computeSplitAmounts(parsedAmountForPreview, splitConfig)
    : null;

  // Post-save navigation: Duplicate and Refund were launched from an expense
  // detail screen, so router.back() would return to that stale source. Land
  // the user on the expenses list instead so they see the new row they just
  // created. Refunds additionally pre-filter the list to Refunded expenses.
  /** What was just saved, to check against a balance confirmed the same day. */
  const savedRows = useRef<JustSaved[]>([]);
  const askIfInBalance = useAskIfInBalance();

  const navigateAfterSave = useCallback((createdId?: string) => {
    void askIfInBalance(date, savedRows.current);
    savedRows.current = [];
    if (params.afterSave === "detail" && createdId) {
      router.replace({ pathname: "/expense/[id]", params: { id: createdId } });
      return;
    }
    if (copyFromExpenseId) {
      router.dismissAll();
      if (isCreditDuplicate) {
        router.replace({ pathname: "/(tabs)/expenses", params: { preset: "credits" } });
      } else {
        router.replace("/(tabs)/expenses");
      }
      return;
    }
    if (isRefund) {
      router.dismissAll();
      router.replace({ pathname: "/(tabs)/expenses", params: { preset: "credits" } });
      return;
    }
    router.back();
  }, [router, copyFromExpenseId, isRefund, isCreditDuplicate, params.afterSave, askIfInBalance, date]);

  /** Added from a statement row Arth couldn't match: that row now has its entry. Never blocks the save. */
  const linkReconItem = useCallback(
    async (link: { matched_expense_id: string | null; matched_transfer_id: string | null }) => {
      if (!params.reconItemId) return;
      try {
        await updateItem(params.reconItemId, { ...link, match_confidence: "manual", status: "matched" });
      } catch (e) {
        logger.warn("Link to statement row failed (non-fatal):", e);
      }
    },
    [params.reconItemId],
  );

  const olderDateOk = useRef(false);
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

    if (isBeforeStartDate(date) && !olderDateOk.current) {
      alert("Before your start date", "This is before your start date, so it won't be counted.", [
        { text: "Change date", style: "cancel" },
        {
          text: "Save anyway",
          onPress: () => {
            olderDateOk.current = true;
            void handleSave();
          },
        },
      ]);
      return;
    }
    olderDateOk.current = false;

    // Extra-leg validation
    if (extraLegs.length > 0) {
      for (const leg of extraLegs) {
        const legAmt = parseAmount(leg.amount);
        if (legAmt == null || legAmt <= 0) {
          alert("Check payment sources", "Every extra payment leg needs a positive amount.");
          return;
        }
      }
      if (splitConfig) {
        alert(
          "Can't combine",
          "Split-with-someone and multi-payment sources can't be used together. Remove one before saving.",
        );
        return;
      }
      if (isRefund) {
        alert("Not supported", "Refunds can't be split across multiple payment sources.");
        return;
      }
    }

    // Transfer: two accounts, an amount and a date — nothing else applies.
    if (txType === "transfer") {
      if (!accountId || !toAccountId) {
        alert("Pick both accounts", "Choose the account the money left and the one it went to.");
        return;
      }
      if (accountId === toAccountId) {
        alert("Same account", "Pick two different accounts.");
        return;
      }
      setErrors({});
      setSaving(true);
      try {
        const transferAmount = parseAmount(amount)!;
        const transferId = await createTransfer({
          userId: DEFAULT_USER_ID,
          fromAccountId: accountId,
          toAccountId,
          amount: transferAmount,
          description: description.trim() || undefined,
          date,
          source: "manual",
        });
        savedRows.current = [{ id: transferId, kind: "transfers", accounts: [accountId, toAccountId] }];
        await linkReconItem({ matched_expense_id: null, matched_transfer_id: transferId });
        rememberAccount("transfer_from", accountId);
        rememberAccount("transfer_to", toAccountId);
        if (isBeforeStartDate(date)) await applyStartDate(DEFAULT_USER_ID);
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        // Out of a demat account: comes off its idle cash snapshot.
        const fromAccount = accounts.find((a) => a.id === accountId);
        if (fromAccount && (await isDematLikeAccountById(fromAccount))) {
          try {
            await handleDematWithdrawalSideEffects(transferId, fromAccount.id, transferAmount, date);
          } catch (e) {
            alert("Warning", `Transfer saved but fund snapshot could not be updated: ${e instanceof Error ? e.message : String(e)}`);
          }
        }
        // Into a demat account: ask where it went before leaving.
        const toAccount = accounts.find((a) => a.id === toAccountId);
        if (toAccount && (await isDematLikeAccountById(toAccount))) {
          setPendingDematTransfer({
            transferId,
            dematAccountId: toAccount.id,
            dematAccountLabel: toAccount.account_label || `${toAccount.bank_name} ****${toAccount.account_identifier}`,
            amount: transferAmount,
            date,
          });
          return;
        }
        navigateAfterSave();
      } catch (e) {
        logger.error("Save transfer failed:", e);
        alert("Error", formatError("Save transfer", e));
      } finally {
        setSaving(false);
      }
      return;
    }

    const isCredit = txType === "received";
    // The expense this credit refunds: from the refund flow, or picked on a "Refund" credit.
    const refundOf = isRefund ? linkedExpenseId : isCredit && creditKind === "refund" ? (pickedRefund?.id ?? null) : null;

    setErrors({});
    setSaving(true);

    try {
      const parsedAmount = parseAmount(amount)!;

      // Validate refund amount doesn't exceed remaining refundable amount
      if (refundOf) {
        const linked = await getExpenseById(refundOf);
        if (linked) {
          const originalAmount = linked.split_original_amount ?? linked.amount;
          const { getRefundedAmount } = await import("@/services/expense");
          const alreadyRefunded = await getRefundedAmount(refundOf);
          const remainingRefundable = Math.max(0, originalAmount - alreadyRefunded);
          if (parsedAmount > remainingRefundable) {
            alert("Invalid refund amount", `Refund amount cannot exceed the remaining refundable amount of ₹${remainingRefundable.toLocaleString("en-IN")}.`);
            setSaving(false);
            return;
          }
        }
      }

      // From a picture: keep the name it had, so a merge can be undone (Separate) as for messages.
      // Typed over: it's your merchant now, not the picture's.
      const rawMerchant =
        params.prefillRawMerchant && params.prefillMerchant && merchantName.trim() === params.prefillMerchant.trim()
          ? params.prefillRawMerchant
          : null;
      // Split-tender path: create 2-3 linked expenses sharing a purchase_group_id.
      if (!isCredit && extraLegs.length > 0) {
        const shared = {
          user_id: DEFAULT_USER_ID,
          description: description.trim() || undefined,
          merchant_name: merchantName.trim() || undefined,
          raw_merchant_name: rawMerchant,
          category_id: categoryId ?? undefined,
          date,
          is_right_spend: isRightSpend ? 1 : 0,
        };
        const legs = [
          { amount: parsedAmount, account_id: accountId, payment_mode_id: paymentModeId },
          ...extraLegs.map((l) => ({
            amount: parseAmount(l.amount)!,
            account_id: l.accountId,
            payment_mode_id: l.paymentModeId,
          })),
        ];
        const { expenseIds } = await createSplitTender({ shared, legs });
        savedRows.current = expenseIds.map((id, i) => ({ id, kind: "expenses" as const, accounts: [legs[i]?.account_id] }));
        // The statement shows the leg from its own account: the first.
        if (expenseIds[0]) await linkReconItem({ matched_expense_id: expenseIds[0], matched_transfer_id: null });
        // Apply tags to every leg so list filters behave consistently.
        await Promise.all(
          expenseIds.map((id) => addTagsToExpense(id, selectedTagIds)),
        );
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        navigateAfterSave();
        return;
      }

      // A spend with no payment mode picked takes the account's only linked mode, if it has one.
      let resolvedPaymentModeId = paymentModeId;
      if (!isCredit && !resolvedPaymentModeId && accountId) {
        const linkedModes = await getLinkedModesForAccount(accountId);
        if (linkedModes.length === 1) resolvedPaymentModeId = linkedModes[0].id;
      }

      const expenseInput = isCredit
        ? {
            user_id: DEFAULT_USER_ID,
            amount: parsedAmount,
            description: description.trim() || undefined,
            merchant_name: merchantName.trim() || undefined,
            raw_merchant_name: rawMerchant,
            account_id: accountId,
            date,
            nature: "credit" as const,
            credit_kind: creditKind,
            refund_of_expense_id: refundOf,
          }
        : {
            user_id: DEFAULT_USER_ID,
            amount: parsedAmount,
            description: description.trim() || undefined,
            merchant_name: merchantName.trim() || undefined,
            raw_merchant_name: rawMerchant,
            category_id: categoryId ?? undefined,
            payment_mode_id: resolvedPaymentModeId ?? undefined,
            account_id: accountId,
            date,
            is_right_spend: isRightSpend ? 1 : 0,
          };

      let createdId: string;
      // Credits and refunds don't split — skip splitNewExpense path even if splitConfig exists.
      if (splitConfig && !isCredit) {
        createdId = await splitNewExpense(expenseInput, parsedAmount, splitConfig);
      } else {
        createdId = await createExpense(expenseInput);
      }

      savedRows.current = [{ id: createdId, kind: "expenses", accounts: [accountId] }];

      await linkReconItem({ matched_expense_id: createdId, matched_transfer_id: null });
      // Apply selected tags (batched)
      await addTagsToExpense(createdId, selectedTagIds);

      // Adjust split hisaab if this is a refund against a split expense.
      if (refundOf) {
        try {
          const parsedOtherShare = parseAmount(otherPersonRefundShare) ?? 0;
          await adjustSplitAfterRefund(refundOf, parsedAmount, parsedOtherShare > 0 ? parsedOtherShare : undefined);
        } catch (e) {
          logger.warn("adjustSplitAfterRefund failed (non-fatal):", e);
        }
      }

      // If this save came from a reminder, link the new expense to it. A
      // failure here shouldn't block — the expense still saved; the user
      // can link later from the expense detail suggestion.
      if (fulfillsReminderId) {
        try {
          await fulfillReminder(fulfillsReminderId, createdId);
        } catch (e) {
          logger.warn("Auto-link to reminder failed:", e);
        }
      }

      if (isCredit && creditKind === "salary" && salaryForMonth) await setCreditSalaryMonth(createdId, salaryForMonth);
      rememberAccount(isCredit ? "received" : "spent", accountId);
      if (isBeforeStartDate(date)) await applyStartDate(DEFAULT_USER_ID);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      navigateAfterSave(createdId);
    } catch (e) {
      logger.error("Save expense failed:", e);
      alert("Error", formatError("Save expense", e));
    } finally {
      setSaving(false);
    }
  }, [amount, description, merchantName, categoryId, paymentModeId, accountId, toAccountId, date, isRightSpend, splitConfig, selectedTagIds, extraLegs, isRefund, linkedExpenseId, otherPersonRefundShare, fulfillsReminderId, alert, navigateAfterSave, txType, creditKind, pickedRefund, accounts, linkReconItem]);

  const handleDateShift = useCallback(
    (days: number) => {
      const current = new Date(date + "T00:00:00");
      current.setDate(current.getDate() + days);
      // Don't allow future dates
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      if (current > today) return;
      setDate(formatDateForStorage(current));
    },
    [date],
  );


  const typeColor = useTypeColor(txType);
  const merchantProps = {
    value: merchantName,
    onChangeText: setMerchantName,
    merchantNames,
    showSuggestions: showMerchants,
    onToggleSuggestions: () => {
      setShowMerchants(!showMerchants);
      setShowCategories(false);
      setShowPaymentModes(false);
      setShowAccounts(false);
    },
    onCloseSuggestions: () => setShowMerchants(false),
    usage: txType === "spent" && merchantUsage ? merchantUsage : undefined,
    describe: (u: MerchantUsage) =>
      [
        u.categoryId ? categories.find((c) => c.id === u.categoryId)?.name : null,
        u.paymentModeId ? paymentModes.find((pm) => pm.id === u.paymentModeId)?.name : null,
        `${u.count}×`,
      ]
        .filter(Boolean)
        .join(" · "),
    onPickUsage: (u: MerchantUsage) => {
      if (txType !== "spent") return;
      filledFrom.current = u.name.toLowerCase();
      if (u.categoryId && !categoryTouched.current && categories.some((c) => c.id === u.categoryId)) {
        setCategoryId(u.categoryId);
        setCategoryHint("From merchant");
        const cat = categories.find((c) => c.id === u.categoryId);
        if (cat) setIsRightSpend(cat.is_unavoidable === 1);
      }
      if (u.accountId && !accountTouched.current && accounts.some((a) => a.id === u.accountId)) {
        setAccountId(u.accountId);
        setAccountHint("From merchant");
      }
      if (u.paymentModeId && !modeTouched.current && paymentModes.some((pm) => pm.id === u.paymentModeId)) {
        setPaymentModeId(u.paymentModeId);
        setModeHint("From merchant");
      }
    },
  };
  const usualCategoryId = merchantUsage?.byName.get(merchantName.trim().toLowerCase())?.categoryId ?? null;
  // The type is fixed for a refund of a specific expense and for reminder entries.
  const showTypeSwitch = !isRefund && !fulfillsReminderId;
  const dateField = (
    <>
      <DateQuickChips date={date} onSetDate={setDate} />
      <DateSelector
        date={date}
        showDatePicker={showDatePicker}
        onToggleDatePicker={() => setShowDatePicker(!showDatePicker)}
        onDateShift={handleDateShift}
        onSetDate={setDate}
        onCloseDatePicker={() => setShowDatePicker(false)}
        dateError={errors.date}
      />
    </>
  );
  const addLeg = () =>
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
    ]);
  const saveTitle = isRefund
    ? "Save refund"
    : txType === "spent" && extraLegs.length > 0
      ? "Save purchase"
      : `Save ${TYPE_LABEL[txType].noun}`;
  // The chips under the card: each opens one extra (note, tags, needed or optional, another payment source).
  const extraChip = (key: string, label: string, on: boolean, onPress: () => void) => (
    <Chip key={key} label={label} on={on} onPress={onPress} />
  );
  const noteShown = noteOpen || description.trim() !== "";
  const tagsShown = tagsOpen || selectedTagIds.length > 0;

  return (
    <ScreenContainer>
      {loadFailed && <LoadFailedBanner />}
      <KeyboardAvoidingView behavior="padding" className="flex-1">
        {/* Header: close, and Spent / Received / Transfer (or the fixed type's name) */}
        <View className="flex-row items-center px-4 py-2" style={{ gap: 8 }}>
          <Pressable onPress={() => router.back()} className="w-11 h-11 items-center justify-center -ml-2" accessibilityRole="button" accessibilityLabel="Close">
            <Ionicons name="close" size={24} color={theme.foreground} />
          </Pressable>
          <View className="flex-1">
            {showTypeSwitch ? (
              <TransactionTypeSwitch value={txType} onChange={changeType} />
            ) : (
              <Text className="text-heading font-bold text-foreground text-center">{isRefund ? "New refund" : `New ${TYPE_LABEL[txType].noun}`}</Text>
            )}
          </View>
          {!showTypeSwitch && <View className="w-9" />}
        </View>
        <ScrollView
          ref={scrollRef}
          className="flex-1"
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ paddingBottom: tagPickerOpen ? 320 : 24 }}
        >
          <View className="px-4 pb-4">
            {/* Amount, large */}
            <AmountInput
              value={amount}
              onChangeText={(text) => {
                setAmount(text);
                if (errors.amount) setErrors((e) => ({ ...e, amount: undefined }));
              }}
              error={errors.amount}
              autoFocus={!params.prefillAmount && !params.prefillMerchant && !params.prefillPaymentModeId}
            />
            <Text className="text-label text-center mb-2" style={{ color: typeColor }}>
              {TYPE_LABEL[txType].amountHint}
            </Text>

            {/* Date pill: Today / Yesterday, calendar and the start-date warning open under it */}
            <View className="items-center mb-3">
              <Pressable
                onPress={() => setDateOpen(!dateOpen)}
                className="flex-row items-center rounded-pill border border-border bg-card px-3.5"
                style={{ height: 36, gap: 6 }}
                accessibilityRole="button"
                accessibilityLabel={`Date, ${formatDateForDisplay(date)}`}
              >
                <Ionicons name="calendar-outline" size={15} color={theme.mutedForeground} />
                <Text className="text-meta font-semibold text-foreground">{formatDateForDisplay(date)}</Text>
                <Ionicons name={dateOpen ? "chevron-up" : "chevron-down"} size={14} color={theme.mutedForeground} />
              </Pressable>
              {errors.date && !dateOpen ? <Text className="text-label text-danger mt-1">{errors.date}</Text> : null}
            </View>
            {dateOpen && <View className="mb-3">{dateField}</View>}

            {txType === "received" && (
              <>
                {/* Other person's refund share — only for exact-amount splits */}
                {isRefund && linkedExpenseSplitMode === 'exact' && (
                  <View className="mb-4 p-4 rounded-control border border-border bg-card">
                    <View className="flex-row items-center mb-3">
                      <Ionicons name="people-outline" size={16} color={theme.mutedForeground} />
                      <Text className="ml-2 text-body font-semibold text-foreground">
                        Split refund
                      </Text>
                    </View>
                    <Text className="text-label text-muted-foreground mb-3">
                      This expense was split by exact amount. How much of this refund goes back to the other person?
                    </Text>
                    <Input
                      label="Other person's share of this refund"
                      value={otherPersonRefundShare}
                      onChangeText={setOtherPersonRefundShare}
                      placeholder="0.00"
                      keyboardType="decimal-pad" formula
                    />
                    <Text className="text-label text-faint-foreground mt-1">
                      Leave at 0 if the other person doesn't get any of this refund.
                    </Text>
                  </View>
                )}
              </>
            )}

            {/* One card, one row per pick */}
            <View className="rounded-card bg-card border border-border overflow-hidden mb-3">
              {txType === "spent" && (
                <>
                  <MerchantPicker {...merchantProps} row label="Paid to" placeholder={`Search ${merchantNames.length || ""} merchants`.replace("  ", " ")} />
                  <CategoryPicker
                    row
                    divider
                    categories={categories}
                    categoryId={categoryId}
                    selectedCategory={selectedCategory}
                    showCategories={showCategories}
                    hint={categoryHint}
                    usualId={usualCategoryId}
                    onToggle={() => {
                      setShowCategories(!showCategories);
                      setShowPaymentModes(false);
                    }}
                    onSelect={(catId) => {
                      categoryTouched.current = true;
                      setCategoryHint(null);
                      setCategoryId(catId);
                      setShowCategories(false);
                      // Auto-set unavoidable/discretionary based on category classification
                      const cat = categories.find((c) => c.id === catId);
                      if (cat) setIsRightSpend(cat.is_unavoidable === 1);
                    }}
                  />
                  <AccountPicker
                    row
                    divider
                    accounts={accounts}
                    accountId={accountId}
                    selectedAccount={selectedAccount}
                    showAccounts={showAccounts}
                    label="Paid from"
                    placeholder="Pick an account"
                    hint={accountHint}
                    onToggle={() => {
                      setShowAccounts(!showAccounts);
                      setShowCategories(false);
                      setShowPaymentModes(false);
                    }}
                    onSelect={handleAccountSelect}
                  />
                  <PaymentModePicker
                    row
                    divider
                    label="Paid by"
                    paymentModes={paymentModes}
                    paymentModeId={paymentModeId}
                    usage={modeUsage}
                    hint={modeHint}
                    selectedPaymentMode={selectedPaymentMode}
                    showPaymentModes={showPaymentModes}
                    onToggle={() => {
                      setShowPaymentModes(!showPaymentModes);
                      setShowCategories(false);
                    }}
                    onSelect={(pmId) => {
                      modeTouched.current = true;
                      setModeHint(null);
                      setPaymentModeId(pmId);
                      setShowPaymentModes(false);
                    }}
                  />
                  {/* Split with someone — not for refunds */}
                  {!isRefund && isPartOn("hisaab") && (
                    <FieldButton
                      row={{ label: "Split with", color: theme.data.series[4], divider: true }}
                      icon="people-outline"
                      on={!!splitConfig}
                      text={splitConfig ? `${splitPerson?.name ?? "Someone"} · ${splitModeLabel(splitConfig.splitMode)}` : "Just me"}
                      onPress={() => setShowSplitSheet(true)}
                      accessibilityLabel={splitConfig ? `Split with ${splitPerson?.name ?? "someone"}` : "Split with, just me"}
                      trailing={
                        splitConfig ? (
                          <Pressable onPress={() => setSplitConfig(null)} hitSlop={8} accessibilityRole="button" accessibilityLabel="Remove the split">
                            <Ionicons name="close-circle" size={18} color={theme.faintForeground} />
                          </Pressable>
                        ) : null
                      }
                    />
                  )}
                </>
              )}
              {txType === "received" && (
                <>
                  <MerchantPicker {...merchantProps} row label="Received from" placeholder="Employer, bank, friend" />
                  <CreditKindChips
                    row
                    divider
                    value={creditKind}
                    onChange={(k) => {
                      creditKindTouched.current = true;
                      setCreditKind(k);
                      if (k === "refund" && !isRefund && !pickedRefund) setRefundPickerOpen(true);
                    }}
                  />
                  <AccountPicker
                    row
                    divider
                    accounts={accounts}
                    accountId={accountId}
                    selectedAccount={selectedAccount}
                    showAccounts={showAccounts}
                    label="Into account"
                    placeholder="Pick an account"
                    onToggle={() => setShowAccounts(!showAccounts)}
                    onSelect={(id) => {
                      setAccountId(id);
                      setShowAccounts(false);
                    }}
                  />
                </>
              )}
              {txType === "transfer" && (
                <>
                  <AccountPicker
                    row
                    accounts={accounts}
                    accountId={accountId}
                    selectedAccount={selectedAccount}
                    showAccounts={showAccounts}
                    label="From"
                    placeholder="Account the money left"
                    onToggle={() => {
                      setShowAccounts(!showAccounts);
                      setShowToAccounts(false);
                    }}
                    onSelect={(id) => {
                      setAccountId(id);
                      setShowAccounts(false);
                    }}
                  />
                  <AccountPicker
                    row
                    divider
                    accounts={accounts}
                    accountId={toAccountId}
                    selectedAccount={accounts.find((a) => a.id === toAccountId)}
                    showAccounts={showToAccounts}
                    label="To"
                    placeholder="Account the money went to"
                    onToggle={() => {
                      setShowToAccounts(!showToAccounts);
                      setShowAccounts(false);
                    }}
                    onSelect={(id) => {
                      setToAccountId(id);
                      setShowToAccounts(false);
                    }}
                  />
                </>
              )}
            </View>

            {/* What the split means for your budget and the person's balance */}
            {txType === "spent" && splitConfig && splitPreview && (
              <Text className="text-label text-muted-foreground mb-3 px-1">
                Your budget: {"\u20B9"}{splitPreview.myBudgetAmount.toLocaleString("en-IN")} · {splitPreview.hisaabType === "debit" ? `${splitPerson?.name ?? "They"} owe${splitPerson ? "s" : ""} you` : `you owe ${splitPerson?.name ?? "them"}`} {"\u20B9"}{splitPreview.hisaabAmount.toLocaleString("en-IN")}
              </Text>
            )}

            {txType === "received" && (
              <>
                {creditKind === "refund" && !isRefund && (
                  <Pressable
                    onPress={() => setRefundPickerOpen(true)}
                    className="flex-row items-center rounded-control border border-border bg-card px-4 py-3 mb-4"
                  >
                    <Ionicons name="link-outline" size={18} color={theme.mutedForeground} />
                    <Text className="flex-1 ml-3 text-meta text-foreground" numberOfLines={1}>
                      {pickedRefund ? pickedRefund.summary : "Refund of which expense? (optional)"}
                    </Text>
                    <Ionicons name="chevron-forward" size={16} color={theme.mutedForeground} />
                  </Pressable>
                )}
                {creditKind === "salary" && (
                  <CreditSalaryMonth date={date} override={salaryForMonth} onChange={setSalaryForMonth} className="mb-4" />
                )}
              </>
            )}

            {/* Extras, as chips */}
            <View className="flex-row flex-wrap mb-3" style={{ gap: 8 }}>
              {extraChip("note", txType === "transfer" ? (noteShown ? "What it's for" : "+ What it's for") : noteShown ? "Note" : "+ Note", noteShown, () => setNoteOpen(!noteOpen))}
              {txType !== "transfer" && extraChip("tags", tagsShown ? `Tags${selectedTagIds.length ? ` · ${selectedTagIds.length}` : ""}` : "+ Tags", tagsShown, () => setTagsOpen(!tagsOpen))}
              {txType === "spent" && extraChip("class", isRightSpend ? "Needed" : "Could have been avoided", classOpen, () => setClassOpen(!classOpen))}
              {txType === "spent" && !isRefund && !splitConfig && extraLegs.length < MAX_EXTRA_LEGS &&
                extraChip("leg", "+ Another payment source", false, addLeg)}
              {txType === "transfer" &&
                extraChip("swap", "⇅ Swap", false, () => {
                  setAccountId(toAccountId);
                  setToAccountId(accountId);
                })}
            </View>

            {noteShown && (
              <Input
                label={txType === "transfer" ? "What it's for" : "Note"}
                value={description}
                onChangeText={(t) => {
                  // A note filled in for you stays open when you clear it to type your own.
                  setNoteOpen(true);
                  setDescription(t);
                }}
                placeholder={txType === "spent" ? "What was it for?" : txType === "received" ? "What's this money for?" : "Moving savings, card bill…"}
                maxLength={200}
                containerClassName="mb-4"
              />
            )}
            {txType !== "transfer" && tagsShown && <View className="mb-4"><TagPicker
                    selectedTagIds={selectedTagIds}
                    onSelectionChange={(ids) => {
                      // Removing the last tag added for you shouldn't close the picker.
                      setTagsOpen(true);
                      setSelectedTagIds(ids);
                    }}
                    onOpen={() => {
                      setTagPickerOpen(true);
                      const sub = Keyboard.addListener("keyboardDidShow", () => {
                        scrollRef.current?.scrollToEnd({ animated: true });
                        sub.remove();
                      });
                      setTimeout(() => {
                        scrollRef.current?.scrollToEnd({ animated: true });
                      }, 400);
                    }}
                    onClose={() => setTagPickerOpen(false)}
                  /></View>}
            {txType === "spent" && classOpen && (
              <RightSpendToggle isRightSpend={isRightSpend} onToggle={() => setIsRightSpend(!isRightSpend)} />
            )}
            {txType === "spent" && (
              <>
                {!isRefund && (
                <SplitEditSheet
                  visible={showSplitSheet}
                  onClose={() => setShowSplitSheet(false)}
                  totalAmount={parsedAmountForPreview}
                  initial={splitDraft}
                  onePersonOnly
                  onSave={(draft) => {
                    const save = draftToSave(parsedAmountForPreview, draft);
                    if (save.kind === "single") setSplitConfig(save.config);
                  }}
                  onRemove={splitConfig ? () => { setSplitConfig(null); setShowSplitSheet(false); } : undefined}
                />
                )}
                {/* Split-tender: extra payment legs + "Add another payment source" */}
                {!isRefund && !splitConfig && (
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
                                Extra payment {idx + 1}
                              </Text>
                            </View>
                            <Pressable
                              onPress={() =>
                                setExtraLegs((prev) => prev.filter((l) => l.key !== leg.key))
                              }
                              hitSlop={8}
                              accessibilityLabel="Remove this payment source"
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
                                    ? {
                                        ...l,
                                        showAccounts: !l.showAccounts,
                                        showPaymentModes: false,
                                      }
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
                            usage={modeUsage}
                            selectedPaymentMode={legPM}
                            showPaymentModes={leg.showPaymentModes}
                            onToggle={() =>
                              setExtraLegs((prev) =>
                                prev.map((l) =>
                                  l.key === leg.key
                                    ? {
                                        ...l,
                                        showPaymentModes: !l.showPaymentModes,
                                        showAccounts: false,
                                      }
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

                    {extraLegs.length > 0 && (
                      <View className="p-3 rounded-control bg-card mb-2 flex-row items-center">
                        <Ionicons name="calculator-outline" size={16} color={theme.mutedForeground} />
                        <Text className="ml-2 text-label text-muted-foreground flex-1">
                          Purchase total
                        </Text>
                        <Text className="text-body font-bold text-foreground">
                          {"₹"}
                          {(
                            (parseAmount(amount) ?? 0) +
                            extraLegs.reduce((s, l) => s + (parseAmount(l.amount) ?? 0), 0)
                          ).toLocaleString("en-IN")}
                        </Text>
                      </View>
                    )}

                    {extraLegs.length > 0 && extraLegs.length < MAX_EXTRA_LEGS && (
                      <Pressable onPress={addLeg} className="flex-row items-center justify-center py-3 rounded-control border border-dashed border-border" accessibilityRole="button" accessibilityLabel="Add another payment source">
                        <Ionicons name="add-circle-outline" size={18} color={theme.primary} />
                        <Text className="ml-2 text-body font-medium" style={{ color: theme.primary }}>Add another payment source</Text>
                      </Pressable>
                    )}
                    {extraLegs.length > 0 && (
                      <Text className="text-label text-faint-foreground mt-2">
                        Legs share the same merchant, date, and category. Up to {MAX_PURCHASE_GROUP_LEGS} payment sources per purchase.
                      </Text>
                    )}
                  </View>
                )}
              </>
            )}
          </View>
        </ScrollView>
        <FormFooter primary={saving ? "Saving…" : saveTitle} onPrimary={handleSave} onCancel={() => router.back()} disabled={saving} />
      </KeyboardAvoidingView>
      <RefundExpensePickerSheet
        visible={refundPickerOpen}
        creditAmount={parseAmount(amount) ?? 0}
        onPick={(expenseId, summary) => {
          setPickedRefund({ id: expenseId, summary });
          setRefundPickerOpen(false);
        }}
        onClose={() => setRefundPickerOpen(false)}
      />
      {pendingDematTransfer && (
        <DematTransferTargetSheet
          visible={true}
          dematAccountLabel={pendingDematTransfer.dematAccountLabel}
          amount={pendingDematTransfer.amount}
          date={pendingDematTransfer.date}
          onConfirm={async (target: DematTarget, bucketId: string | null) => {
            try {
              await handleDematTransferSideEffects(
                pendingDematTransfer.transferId,
                pendingDematTransfer.dematAccountId,
                pendingDematTransfer.amount,
                pendingDematTransfer.date,
                { target, bucketId },
              );
            } catch (e) {
              alert("Error", e instanceof Error ? e.message : String(e));
            } finally {
              setPendingDematTransfer(null);
              navigateAfterSave();
            }
          }}
          onClose={() => {
            setPendingDematTransfer(null);
            navigateAfterSave();
          }}
        />
      )}
    </ScreenContainer>
  );
}
