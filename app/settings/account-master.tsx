import { useState, useCallback, useMemo } from "react";
import { DEFAULT_USER_ID } from "@/constants/app";
import { View, Pressable } from "react-native";
import Animated from "react-native-reanimated";
import { Stack, useFocusEffect, useRouter } from "expo-router";
import { HeaderGlobalActions } from "@/components/ui/HeaderGlobalActions";
import Ionicons from "@expo/vector-icons/Ionicons";
import { listLayout } from "@/components/motion/motion";
import { Chip, DrawerCell, EntryRow, FAB, GroupHeading, ListToolbar, ScreenContainer, Text } from "@/components/ui";
import { tint } from "@/constants/brand";
import { AccountTypeTile } from "@/components/ui/AccountTypeIcon";
import { useListTools } from "@/hooks/use-list-tools";
import type { ListField, ListSort } from "@/utils/list-tools";
import { getAllAccountsWithModes } from "@/services/account-master";
import type { AccountWithModes } from "@/services/account-master";
import { getDematAccountsWithSummary } from "@/services/financial-account";
import type { DematAccountSummary } from "@/services/financial-account";
import { consumeAccountsPreload } from "@/services/home-preload";
import { findTransferCandidates } from "@/services/transfer-detect";
import { keepAccount, listIgnoredAccounts, type IgnoredAccount } from "@/services/account-ignore";
import { findDuplicateAccounts } from "@/services/account-duplicates";
import {
  batchInvestmentProducts,
  isDematLikeAccount,
  isPensionLikeAccount,
  type InvestmentProduct,
} from "@/services/investment-accounts";
import { useTheme } from "@/hooks/use-theme";
import { LoadFailedBanner } from "@/components/ui/ListToolbar";
import { getBalanceSheetColumn } from "@/services/balance-sheet";
import { formatAmount, formatShortAmount } from "@/utils/format";
import { formatLocalDate } from "@/utils/fiscal-year";

const SHORT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const preloaded = consumeAccountsPreload();

const ACCOUNT_TYPE_LABELS: Record<string, string> = {
  savings: "Savings",
  credit_card: "Credit Card",
  loan: "Loan",
  wallet: "Wallet",
  demat: "Demat",
  pension: "Pension",
  fd: "Deposit",
};

/** Headings name the group; a row names the one account. */
const ACCOUNT_GROUP_LABELS: Record<string, string> = {
  savings: "Savings",
  credit_card: "Credit cards",
  loan: "Loans",
  wallet: "Wallets",
  fd: "Deposits",
  investment: "Investments",
  demat: "Demat",
  pension: "Pension",
};
const ACCOUNT_GROUP_ORDER = ["savings", "bank", "credit_card", "loan", "wallet", "fd", "investment", "demat", "pension"];

const ACCOUNT_SORTS: ListSort<AccountWithModes>[] = [
  { id: "default", label: "As listed" },
  { id: "name", label: "Name (A–Z)", compare: (a, b) => (a.account.account_label ?? a.account.bank_name).localeCompare(b.account.account_label ?? b.account.bank_name) },
  { id: "bank", label: "Bank (A–Z)", compare: (a, b) => a.account.bank_name.localeCompare(b.account.bank_name) },
];
const accountSearch = ({ account: a }: AccountWithModes) => ({
  texts: [a.bank_name, a.account_identifier, a.account_label, a.account_number, a.account_type],
});

export default function AccountMasterScreen() {
  const router = useRouter();
  const theme = useTheme();
  const [accounts, setAccounts] = useState<AccountWithModes[]>(preloaded?.accounts ?? []);
  const [dematSummaries, setDematSummaries] = useState<Map<string, DematAccountSummary>>(() => {
    const m = new Map<string, DematAccountSummary>();
    if (preloaded) for (const d of preloaded.dematSummaries) m.set(d.account.id, d);
    return m;
  });
  const [investmentProducts, setInvestmentProducts] = useState<Map<string, InvestmentProduct>>(new Map());
  /** Each account's balance today (what it holds, or what you owe on it), from the Net worth sum. */
  const [balances, setBalances] = useState<Map<string, number> | null>(null);

  /** "demat"/"pension"/"fd" resolved through the Phase-2 alias, else the raw account_type. */
  const resolvedType = useCallback(
    (account: { id: string; account_type: string }): string => {
      const product = investmentProducts.get(account.id);
      if (isDematLikeAccount(account, product)) return "demat";
      if (isPensionLikeAccount(account, product)) return "pension";
      if (account.account_type === "investment" && product?.valuation === "contract") return "fd";
      return account.account_type;
    },
    [investmentProducts],
  );

  const [loadFailed, setLoadFailed] = useState(false);
  const loadData = useCallback(async () => {
    try {
      const [accts, demats] = await Promise.all([
        getAllAccountsWithModes(DEFAULT_USER_ID),
        getDematAccountsWithSummary(DEFAULT_USER_ID),
      ]);
      // Build a lookup for demat snapshot info by account ID
      const dematMap = new Map<string, DematAccountSummary>();
      for (const d of demats) {
        dematMap.set(d.account.id, d);
      }
      // Phase 2 (docs/INVESTMENT_ACCOUNTS_PROPOSAL.md section 4) — needed to
      // tell a converted demat/pension account apart from a plain FD when
      // filtering/labeling by type below (all three share account_type='investment').
      const investmentIds = accts.filter((a) => a.account.account_type === "investment").map((a) => a.account.id);
      const products = await batchInvestmentProducts(investmentIds);
      // Together, so an account never shows under one type and then jumps to another.
      setAccounts(accts);
      setDematSummaries(dematMap);
      setInvestmentProducts(products);
      setLoadFailed(false);
      // Balances are extra: a failure leaves the rows without them, never the list empty.
      try {
        const col = await getBalanceSheetColumn(DEFAULT_USER_ID, formatLocalDate(new Date()), "Today", true, null);
        const m = new Map<string, number>();
        const add = (id: string | undefined, v: number) => {
          if (id) m.set(id, (m.get(id) ?? 0) + v);
        };
        for (const r of col.assets) {
          add(r.accountId, r.amount);
          for (const c of r.children ?? []) add(c.accountId, c.amount);
        }
        for (const r of col.liabilities) add(r.accountId, r.amount);
        setBalances(m);
      } catch (e) {
        console.warn("[accounts] balances failed", e);
      }
    } catch {
      setLoadFailed(true);
      // Database not ready
    }
  }, []);

  // Same card or A/c recorded twice - offered for merging at the top of the list.
  const [duplicateGroups, setDuplicateGroups] = useState(0);
  // Payments counted as spending that went to one of your own accounts or cards.
  const [transferFixes, setTransferFixes] = useState(0);
  const [ignoredAccounts, setIgnoredAccounts] = useState<IgnoredAccount[]>([]);
  useFocusEffect(
    useCallback(() => {
      loadData();
      findDuplicateAccounts()
        .then((g) => setDuplicateGroups(g.length))
        .catch(() => setDuplicateGroups(0));
      listIgnoredAccounts()
        .then(setIgnoredAccounts)
        .catch(() => setIgnoredAccounts([]));
      findTransferCandidates(DEFAULT_USER_ID)
        .then((c) => setTransferFixes(c.length))
        .catch(() => setTransferFixes(0));
    }, [loadData]),
  );

  const accountFields = useMemo<ListField<AccountWithModes>[]>(
    () => [
      {
        id: "type",
        label: "Type",
        keyOf: (item) => resolvedType(item.account),
        labelOf: (k) => ACCOUNT_GROUP_LABELS[k] ?? ACCOUNT_TYPE_LABELS[k] ?? k,
        groupSequence: ACCOUNT_GROUP_ORDER,
        group: true,
        filter: true,
      },
      { id: "bank", label: "Bank", keyOf: (item) => item.account.bank_name, group: true, filter: true, searchable: true },
    ],
    [resolvedType],
  );
  const tools = useListTools<AccountWithModes>({
    screen: "account_master",
    noun: { one: "account", many: "accounts" },
    rows: accounts,
    fields: accountFields,
    search: accountSearch,
    searchPlaceholder: "Search accounts",
    sorts: ACCOUNT_SORTS,
    defaultGroup: "type",
    allClosed: true,
  });
  const nameOf = (item: AccountWithModes) => {
    const { account } = item;
    return account.account_label ?? (dematSummaries.has(account.id) ? account.bank_name : `${account.bank_name} ****${account.account_identifier}`);
  };

  const owes = (type: string) => type === "credit_card" || type === "loan";

  /** A type's total beside its heading, when none is missing. One account is enough: drawers start closed, so the tag is the only figure in view. */
  const groupTag = (type: string): { label: string; color?: string } | null => {
    if (!balances || tools.groupBy !== "type") return null;
    const open = tools.rows.filter((r) => resolvedType(r.account) === type && !r.account.closed_at);
    if (!owes(type) && open.some((r) => !balances.has(r.account.id))) return null;
    // Owed money counts only above zero, as its row does: an overpaid card says "Nothing due".
    const figures = open
      .map((r) => balances.get(r.account.id) ?? 0)
      .filter((v) => (owes(type) ? v >= 1 : Math.abs(v) >= 1));
    if (figures.length === 0) return null;
    const label = formatShortAmount(figures.reduce((a, b) => a + b, 0));
    return owes(type) ? { label: `${label} ${type === "loan" ? "left" : "owed"}`, color: theme.danger } : { label };
  };

  const renderAccount = (item: AccountWithModes) => {
    const { account, linkedModes } = item;
    // dematSummaries is already the alias-aware set (getDematAccountsWithSummary
    // includes Phase-2-converted investment+valuation='market' accounts too —
    // see docs/INVESTMENT_ACCOUNTS_PROPOSAL.md section 4), so membership here
    // is a cheap, correct stand-in for a fresh account_type check.
    const isDemat = dematSummaries.has(account.id);
    const type = resolvedType(account);

    // Type shows only when the list isn't grouped by type; the bank when the name doesn't say it.
    const subtitleParts: string[] = [];
    if (tools.groupBy !== "type") subtitleParts.push(ACCOUNT_TYPE_LABELS[type] ?? account.account_type);
    if (account.account_label && account.account_type !== "wallet" && !isDemat) subtitleParts.push(account.bank_name);

    // The balance on the right, and under it what it is. Balances load after the list: until they
    // do (or if they can't) the right side is blank, never "not set".
    let amount: string | null = null;
    let amountColor: string | undefined;
    let note: string | null = null;
    const bal = balances?.get(account.id);
    if (account.closed_at) {
      const d = new Date(account.closed_at);
      if (!isNaN(d.getTime())) subtitleParts.push(`Closed ${SHORT_MONTHS[d.getMonth()]} ${d.getFullYear()}`);
    } else if (balances) {
      if (owes(type)) {
        if (bal != null && bal >= 1) {
          amount = formatAmount(Math.round(bal));
          amountColor = theme.danger;
          note = type === "loan" ? "left to pay" : "owed";
        } else if (type === "credit_card") note = "Nothing due";
      } else if (bal != null) {
        amount = formatAmount(Math.round(bal));
        note = type === "demat" || type === "fd" ? "value" : "balance";
      } else if (isDemat) {
        const count = dematSummaries.get(account.id)?.snapshotCount ?? 0;
        note = count > 0 ? `${count} snapshot${count !== 1 ? "s" : ""}` : "No snapshot yet";
      } else note = "Balance not set";
    }
    if (linkedModes.length > 0) {
      subtitleParts.push(`${linkedModes.length} mode${linkedModes.length !== 1 ? "s" : ""}`);
    }

    const handleTap = async () => {
      // v17.4.0 — loan accounts route to /loans/[id] when a loan_accounts row exists.
      if (account.account_type === "loan") {
        try {
          const { getLoanByFinancialAccountId } = await import("@/services/loan-accounts");
          const loan = await getLoanByFinancialAccountId(account.id);
          if (loan) {
            router.push({ pathname: "/loans/[id]", params: { id: loan.id } });
            return;
          }
        } catch {
          // Fall through to generic account detail
        }
      }
      router.push({
        pathname: "/settings/account-detail",
        params: { accountId: account.id },
      });
    };

    return (
      <EntryRow
        onPress={handleTap}
        leading={<AccountTypeTile type={type} size={40} radius={10} />}
        title={nameOf(item)}
        subtitle={subtitleParts.join(" · ")}
        amount={amount}
        amountColor={amountColor}
        note={note}
        // Open is the normal case, so only a closed account says so.
        status={account.closed_at ? { label: "Closed" } : null}
        dimmed={!!account.closed_at}
      />
    );
  };

  const banner = (icon: keyof typeof Ionicons.glyphMap, fg: string, bg: string, title: string, sub: string, onPress: () => void) => (
    <Pressable
      onPress={onPress}
      className="flex-row items-center px-4 py-3 border-b border-border"
      style={{ backgroundColor: bg, gap: 12 }}
      accessibilityRole="button"
      accessibilityLabel={`${title}. ${sub}`}
    >
      <Ionicons name={icon} size={20} color={fg} />
      <View className="flex-1">
        <Text className="text-body font-semibold text-foreground">{title}</Text>
        <Text className="text-meta text-muted-foreground">{sub}</Text>
      </View>
      <Ionicons name="chevron-forward" size={16} color={theme.mutedForeground} />
    </Pressable>
  );

  return (
    <ScreenContainer padTop={false}>
      {/* Update balances sits with Search and Hide amounts (owner, Nov 2026); it was a Settings row. */}
      <Stack.Screen
        options={{
          headerRight: () => (
            <HeaderGlobalActions
              leading={
                <Pressable
                  onPress={() => router.push("/settings/update-balances")}
                  hitSlop={8}
                  accessibilityRole="button"
                  accessibilityLabel="Update balances"
                  style={{ padding: 4 }}
                >
                  <Ionicons name="scale-outline" size={20} color={theme.primary} />
                </Pressable>
              }
            />
          ),
        }}
      />
      {loadFailed && <LoadFailedBanner onRetry={loadData} />}
      <ListToolbar {...tools.toolbar} />
      {tools.filterSheet}
      <Animated.FlatList
        itemLayoutAnimation={listLayout()}
        style={{ flex: 1 }}
        data={tools.grouped}
        keyExtractor={(row) => (row.type === "heading" ? `heading-${row.key}` : row.item.account.id)}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        initialNumToRender={14}
        windowSize={7}
        contentContainerStyle={{ paddingBottom: 96 }}
        ListHeaderComponent={
          <>
            {duplicateGroups > 0 &&
              banner(
                "copy-outline",
                theme.warning,
                theme.alpha("warning", 0.08),
                `${duplicateGroups} account${duplicateGroups === 1 ? " looks" : "s look"} recorded twice`,
                "Same bank and last digits · review and merge",
                () => router.push("/settings/duplicate-accounts"),
              )}
            {transferFixes > 0 &&
              banner(
                "swap-horizontal-outline",
                theme.data.transfer,
                tint(theme.data.transfer, 0.08),
                `${transferFixes} payment${transferFixes === 1 ? "" : "s"} between your accounts counted as spending`,
                "Make them transfers",
                () => router.push("/settings/transfer-review"),
              )}
          </>
        }
        ListEmptyComponent={
          <View className="items-center py-16">
            <Ionicons name="business-outline" size={48} color={theme.faintForeground} />
            <Text className="text-heading font-semibold text-foreground mt-4">{accounts.length > 0 ? "Nothing matches" : "No accounts yet"}</Text>
            <Text className="text-meta text-muted-foreground mt-1 text-center px-8">
              {accounts.length > 0
                ? "Try another search or filter."
                : "Tap + Account to add one. Supports savings, credit cards, loans, wallets, and demat accounts."}
            </Text>
          </View>
        }
        renderItem={({ item: row }) =>
          row.type === "heading" ? (
            <GroupHeading label={row.label} count={row.count} total={0} open={row.open} onToggle={row.onToggle} noun={row.noun} flat tag={groupTag(row.key)} />
          ) : (
            <DrawerCell row={row} flat>
              {renderAccount(row.item)}
            </DrawerCell>
          )
        }
        ListFooterComponent={
          ignoredAccounts.length > 0 ? (
            <View className="mt-4">
              <Text className="text-label font-semibold uppercase tracking-wider text-muted-foreground px-4 pb-2 border-b border-border">
                Ignored · {ignoredAccounts.length}
              </Text>
              {ignoredAccounts.map((a) => (
                <View key={a.id} className="flex-row items-center px-4 border-b border-border" style={{ minHeight: 66, gap: 12 }}>
                  <View className="flex-1">
                    <Text className="text-body font-semibold text-foreground">
                      {a.name} ····{a.digits.slice(-4)}
                    </Text>
                    <Text className="text-meta text-muted-foreground">Its messages are skipped</Text>
                  </View>
                  <Chip
                    label="Track again"
                    on
                    onPress={async () => {
                      await keepAccount(a.id);
                      setIgnoredAccounts((list) => list.filter((x) => x.id !== a.id));
                      loadData();
                    }}
                  />
                </View>
              ))}
            </View>
          ) : null
        }
      />

      <FAB icon="add" label="Account" onPress={() => router.push("/settings/account-add")} accessibilityLabel="Add new account" />
    </ScreenContainer>
  );
}
