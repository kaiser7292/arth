import { useCallback, useMemo, useState } from "react";
import { View } from "react-native";
import { useRouter } from "expo-router";
import Animated from "react-native-reanimated";
import { listLayout } from "@/components/motion/motion";
import { BulkBar } from "@/components/expense/BulkActionBar";
import { ExpenseListItem } from "@/components/expense/ExpenseListItem";
import type { MoreAction } from "@/components/expense/MoreActionsSheet";
import { DrawerCell, EmptyState, GroupHeading, ListToolbar, LoadFailed, LoadFailedBanner, SkeletonList, Text } from "@/components/ui";
import { DEFAULT_USER_ID } from "@/constants/app";
import { useListTools } from "@/hooks/use-list-tools";
import { getAllCategories, type Category } from "@/services/category";
import {
  approveExpenses,
  deleteExpense,
  getDeletedExpenses,
  getRejectedExpenses,
  permanentlyDeleteExpenses,
  restoreExpenses,
  type Expense,
} from "@/services/expense";
import { creditLook } from "@/services/expense-types";
import { getAllAccounts, type FinancialAccount } from "@/services/financial-account";
import { getAllPaymentModes, type PaymentMode } from "@/services/payment-mode";
import { categoryPath } from "@/utils/category-tree";
import { formatMonthLabel } from "@/utils/date";
import { expenseFields, signedAmount, type ExpenseGroupBy } from "@/utils/expense-grouping";
import { formatAmount, formatDateForDisplay } from "@/utils/expense-validation";
import type { ListField, ListSort } from "@/utils/list-tools";
import { agoLabel, localDayOf } from "@/utils/recycle-bin";
import { transactionTitle } from "@/utils/transaction-title";
import { BinMenuButton } from "./BinMenuButton";
import { BinSheet, type BinSheetContent } from "./BinSheet";
import { useBinList } from "./use-bin-list";

const FIELDS: readonly ExpenseGroupBy[] = ["category", "merchant", "account", "payment_mode"];
const count = (n: number) => `${n} ${n === 1 ? "transaction" : "transactions"}`;

/**
 * Deleted or rejected transactions, money in and out together, as the Transactions tab draws them:
 * the same toolbar, month headings and rows. Months are by when it was deleted or rejected. Tap a
 * row for what you can do with it; hold one to pick several.
 */
export function BinTransactions({ mode }: { mode: "deleted" | "rejected" }) {
  const router = useRouter();
  const deleted = mode === "deleted";
  const [rows, setRows] = useState<Expense[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [paymentModes, setPaymentModes] = useState<PaymentMode[]>([]);
  const [accounts, setAccounts] = useState<FinancialAccount[]>([]);
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const [sheet, setSheet] = useState<BinSheetContent | null>(null);

  const { loading, failed, busy, load, run, confirm } = useBinList(
    useCallback(async () => {
      // Hidden categories and closed accounts too: something deleted long ago may be filed under one.
      const [list, cats, modes, accts] = await Promise.all([
        deleted ? getDeletedExpenses(DEFAULT_USER_ID) : getRejectedExpenses(DEFAULT_USER_ID),
        getAllCategories(DEFAULT_USER_ID),
        getAllPaymentModes(DEFAULT_USER_ID),
        getAllAccounts(DEFAULT_USER_ID),
      ]);
      setRows(list);
      setCategories(cats);
      setPaymentModes(modes);
      setAccounts(accts);
    }, [deleted]),
  );

  const categoryMap = useMemo(() => new Map(categories.map((c) => [c.id, c])), [categories]);
  const paymentModeMap = useMemo(() => new Map(paymentModes.map((p) => [p.id, p])), [paymentModes]);
  const accountMap = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);

  const whenOf = useCallback((e: Expense) => (deleted ? e.deleted_at : e.updated_at), [deleted]);
  const fields = useMemo<ListField<Expense>[]>(
    () => [
      {
        id: "month",
        label: deleted ? "Month deleted" : "Month rejected",
        keyOf: (e) => localDayOf(whenOf(e))?.slice(0, 7),
        labelOf: (k) => formatMonthLabel(k, "short"),
        noneLabel: "No date",
        group: true,
        groupOrder: "first",
      },
      {
        id: "direction",
        label: "Debits or credits",
        keyOf: (e) => (e.nature === "credit" ? "credit" : "debit"),
        labelOf: (k) => (k === "credit" ? "Credits" : "Debits"),
        group: true,
        filter: true,
      },
      ...expenseFields("all", FIELDS, { categoryMap, accountMap, paymentModeMap }),
    ],
    [deleted, whenOf, categoryMap, accountMap, paymentModeMap],
  );
  const sorts = useMemo<ListSort<Expense>[]>(() => {
    const when = (e: Expense) => whenOf(e) ?? "";
    const verb = deleted ? "Deleted" : "Rejected";
    return [
      { id: "newest", label: `${verb} (newest first)`, compare: (a, b) => when(b).localeCompare(when(a)) },
      { id: "oldest", label: `${verb} (oldest first)`, compare: (a, b) => when(a).localeCompare(when(b)) },
      { id: "date", label: "Transaction date (newest first)", compare: (a, b) => (b.date ?? "").localeCompare(a.date ?? "") },
      { id: "amount", label: "Amount (highest first)", compare: (a, b) => b.amount - a.amount },
      { id: "amount_asc", label: "Amount (lowest first)", compare: (a, b) => a.amount - b.amount },
    ];
  }, [deleted, whenOf]);

  const nameOf = useCallback(
    (e: Expense) =>
      e.nature === "credit" ? creditLook(e.credit_kind).name : e.category_id ? categoryMap.get(e.category_id)?.name : null,
    [categoryMap],
  );
  const search = useCallback(
    (e: Expense) => ({
      texts: [e.merchant_name, e.description, nameOf(e)],
      amounts: [e.amount, ...(e.split_original_amount != null ? [e.split_original_amount] : [])],
    }),
    [nameOf],
  );
  const tools = useListTools<Expense>({
    screen: `recycle_bin_${mode}`,
    noun: { one: "transaction", many: "transactions" },
    rows,
    fields,
    sorts,
    defaultGroup: "month",
    amountOf: signedAmount,
    searchPlaceholder: "Search name or >5000",
    search,
  });

  // Only what's on the list: a filter turned on after picking leaves the hidden ones out.
  const pickedIds = picked ? tools.rows.filter((e) => picked.has(e.id)).map((e) => e.id) : [];
  const allPicked = pickedIds.length > 0 && pickedIds.length === tools.rows.length;
  const toggle = (id: string) =>
    setPicked((prev) => {
      const next = new Set(prev ?? []);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const bringBack = async (ids: string[]) => {
    let done = ids.length;
    if (deleted) done = await restoreExpenses(ids);
    else await approveExpenses(ids);
    setPicked(null);
    return `${deleted ? "Restored" : "Approved"} ${count(done)}`;
  };
  const remove = async (ids: string[]) => {
    let done = ids.length;
    if (deleted) done = await permanentlyDeleteExpenses(ids);
    // One at a time: each undoes its own links (a loan EMI, a bucket, a reminder).
    else for (const id of ids) await deleteExpense(id);
    setPicked(null);
    return deleted ? `Deleted ${count(done)} forever` : `Moved ${count(done)} to Deleted`;
  };
  const askBringBack = (ids: string[]) =>
    confirm(
      `${deleted ? "Restore" : "Approve"} ${count(ids.length)}?`,
      deleted ? "Each goes back where it was." : "They count in your totals and balances from now on.",
      deleted ? "Restore" : "Approve",
      false,
      () => bringBack(ids),
    );
  const askRemove = (ids: string[]) =>
    deleted
      ? confirm(`Delete ${count(ids.length)} forever?`, "This can't be undone.", "Delete forever", true, () => remove(ids))
      : confirm(`Move ${count(ids.length)} to Deleted?`, "You can still restore them from there.", "Move", true, () => remove(ids));

  const openRow = (e: Expense) => {
    const account = e.account_id ? accountMap.get(e.account_id) : null;
    const view: MoreAction = {
      key: "view",
      label: "View details",
      hint: "Opens the transaction",
      icon: "document-text-outline",
      onPress: () => router.push(`/expense/${e.id}`),
    };
    const actions: MoreAction[] = deleted
      ? [
          {
            key: "restore",
            label: "Restore",
            hint: e.status === "rejected" ? "Goes back to Rejected" : "Goes back where it was and counts again",
            icon: "refresh-outline",
            onPress: () => void run(() => bringBack([e.id])),
          },
          view,
          { key: "delete", label: "Delete forever", hint: "Can't be undone", icon: "trash-outline", danger: true, onPress: () => askRemove([e.id]) },
        ]
      : [
          {
            key: "approve",
            label: "Approve",
            hint: "Counts in your totals and balances",
            icon: "checkmark-circle-outline",
            onPress: () => void run(() => bringBack([e.id])),
          },
          view,
          { key: "delete", label: "Delete", hint: "Moves it to Deleted", icon: "trash-outline", danger: true, onPress: () => void run(() => remove([e.id])) },
        ];
    setSheet({
      title: transactionTitle(e, nameOf(e)),
      subtitle: [
        `${e.nature === "credit" ? "+" : ""}${formatAmount(e.amount)}`,
        formatDateForDisplay(e.date),
        account ? account.account_label || account.bank_name : null,
      ]
        .filter(Boolean)
        .join(" · "),
      actions,
    });
  };

  const openMenu = () => {
    const ids = tools.rows.map((e) => e.id);
    const which = tools.narrowed ? `the ${ids.length} shown` : `all ${ids.length}`;
    const actions: MoreAction[] = [
      { key: "pick", label: "Select several", hint: "Or hold any row", icon: "checkbox-outline", onPress: () => setPicked(new Set()) },
    ];
    if (ids.length > 0) {
      actions.push(
        {
          key: "back",
          label: `${deleted ? "Restore" : "Approve"} ${which}`,
          hint: "Debits and credits both",
          icon: deleted ? "refresh-outline" : "checkmark-circle-outline",
          onPress: () => askBringBack(ids),
        },
        {
          key: "delete",
          label: deleted ? `Delete ${which} forever` : `Move ${which} to Deleted`,
          hint: deleted ? "Debits and credits both. Can't be undone" : "You can restore them from there",
          icon: "trash-outline",
          danger: true,
          onPress: () => askRemove(ids),
        },
      );
    }
    setSheet({
      title: deleted ? "Deleted" : "Rejected",
      subtitle: tools.narrowed ? `${ids.length} shown of ${count(rows.length)}` : count(rows.length),
      actions,
    });
  };

  const menu = <BinMenuButton onPress={rows.length > 0 && !picked && !busy ? openMenu : undefined} />;

  if (loading || rows.length === 0) {
    return (
      <View style={{ flex: 1 }}>
        {menu}
        {loading ? (
          <SkeletonList rows={7} />
        ) : failed ? (
          <LoadFailed onRetry={load} />
        ) : (
          <EmptyState
            icon={deleted ? "trash-bin-outline" : "close-circle-outline"}
            title={deleted ? "Nothing deleted" : "Nothing rejected"}
            subtitle={
              deleted
                ? "Transactions you delete wait here until you restore them or delete them forever."
                : "Transactions you turn down in Catch Up or review wait here."
            }
          />
        )}
      </View>
    );
  }

  return (
    <View style={{ flex: 1 }}>
      {menu}
      {failed && <LoadFailedBanner onRetry={load} />}
      <ListToolbar {...tools.toolbar} />
      {tools.filterSheet}
      <Animated.FlatList
        style={{ flex: 1 }}
        itemLayoutAnimation={listLayout()}
        initialNumToRender={14}
        maxToRenderPerBatch={12}
        windowSize={9}
        data={tools.grouped}
        extraData={picked}
        keyExtractor={(row) => (row.type === "heading" ? `heading-${row.key}` : row.item.id)}
        keyboardShouldPersistTaps="handled"
        ListEmptyComponent={<EmptyState icon="search-outline" title="Nothing matches" subtitle="Try another search or fewer filters" />}
        renderItem={({ item: row }) => {
          if (row.type === "heading") {
            return (
              <GroupHeading
                label={row.label}
                count={row.count}
                total={row.total}
                open={row.open}
                onToggle={row.onToggle}
                noun={row.noun}
                flat
                inflow={row.inflow}
                outflow={row.outflow}
              />
            );
          }
          const e = row.item;
          const category = e.category_id ? categoryMap.get(e.category_id) : undefined;
          return (
            <DrawerCell row={row} flat>
              <ExpenseListItem
                expense={e}
                category={category}
                categoryLabel={category ? categoryPath(category, categoryMap) : undefined}
                paymentMode={e.payment_mode_id ? paymentModeMap.get(e.payment_mode_id) : undefined}
                account={e.account_id ? accountMap.get(e.account_id) : undefined}
                dateOverride={agoLabel(deleted ? "Deleted" : "Rejected", whenOf(e))}
                selected={!!picked?.has(e.id)}
                onPress={() => {
                  if (busy) return;
                  if (picked) toggle(e.id);
                  else openRow(e);
                }}
                onLongPress={() => {
                  if (!busy && !picked) setPicked(new Set([e.id]));
                }}
              />
            </DrawerCell>
          );
        }}
        ListFooterComponent={
          deleted && tools.rows.length > 0 ? (
            <Text className="text-meta text-muted-foreground text-center px-8 pt-5">
              These stay here until you restore them or delete them forever.
            </Text>
          ) : null
        }
        contentContainerStyle={{ paddingBottom: picked ? 160 : 48 }}
      />
      {picked && (
        <BulkBar
          selectedCount={pickedIds.length}
          onCancel={() => setPicked(null)}
          actions={[
            {
              label: allPicked ? "Select none" : "Select all",
              icon: "checkmark-done-outline",
              accessibilityLabel: allPicked ? "Select none" : `Select all ${tools.rows.length}`,
              onPress: () => setPicked(allPicked ? new Set() : new Set(tools.rows.map((e) => e.id))),
            },
            {
              label: deleted ? "Restore" : "Approve",
              icon: deleted ? "refresh-outline" : "checkmark-circle-outline",
              disabled: busy || pickedIds.length === 0,
              onPress: () => askBringBack(pickedIds),
            },
            {
              label: deleted ? "Delete forever" : "Delete",
              icon: "trash-outline",
              danger: true,
              disabled: busy || pickedIds.length === 0,
              onPress: () => askRemove(pickedIds),
            },
          ]}
        />
      )}
      <BinSheet content={sheet} onClose={() => setSheet(null)} />
    </View>
  );
}
