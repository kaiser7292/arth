import { SearchablePickerList } from "@/components/expense/ExpenseFormFields";
import { RecurringRuleSheet } from "@/components/expense/RecurringRuleSheet";
import { Button, Input, ScreenContainer, Text } from "@/components/ui";
import { CalendarModal } from "@/components/ui/CalendarModal";
import { DEFAULT_USER_ID } from "@/constants/app";
import { useColorScheme } from "@/hooks/use-color-scheme";
import { useAccountBalances } from "@/hooks/use-account-balances";
import { withPickerBalance } from "@/services/account-picker-balance";
import type { Category } from "@/services/category";
import type { FinancialAccount } from "@/services/financial-account";
import type { HisaabPersonWithBalance } from "@/services/hisaab";
import { getPersonsWithBalances } from "@/services/hisaab";
import { getDistinctMerchantNames } from "@/services/merchant-alias";
import type { RecurringFrequency } from "@/services/recurring-detector";
import type {
    EntryDirection,
    HisaabKind,
    SimulationEntry
} from "@/services/simulator";
import {
    createEntry,
    getScenarioOverview,
    updateEntry,
} from "@/services/simulator";

import { todayIso } from "@/utils/date";
import { getCurrentFY } from "@/utils/fiscal-year";
import { getSalaryCreditDay, getSalaryProfileByFY } from "@/services/salary-profile";
import { getFYStartMonth } from "@/services/settings";
import { formatAmount } from "@/utils/format";
import Ionicons from "@expo/vector-icons/Ionicons";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { KeyboardAvoidingView, Pressable, ScrollView, TextInput, View } from "react-native";
import { useTheme } from "@/hooks/use-theme";
import { useAlert } from "@/hooks/use-alert";
import { LoadFailedBanner } from "@/components/ui/ListToolbar";
import { tint } from "@/constants/brand";

const REPEAT_LABELS: Record<RecurringFrequency, string> = {
  monthly: "Monthly",
  weekly: "Weekly",
  quarterly: "Quarterly",
  yearly: "Yearly",
  last_day_of_month: "Last day of month",
  nth_weekday: "Custom weekday",
};

function prettyDate(ymd: string): string {
  if (!ymd) return "";
  const parts = ymd.split("-").map(Number);
  if (parts.length !== 3 || parts.some(isNaN)) return ymd;
  const [y, m, d] = parts;
  const dt = new Date(y, m - 1, d);
  if (isNaN(dt.getTime())) return ymd;
  return dt.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

export default function SimulatorEntryForm() {
  const { id, entryId } = useLocalSearchParams<{ id: string; entryId?: string }>();
  const router = useRouter();
  const { colors } = useColorScheme();
  const theme = useTheme();
  const alert = useAlert();

  type EntryFlavor = "out" | "in" | "collect" | "payback" | "transfer";
  const [flavor, setFlavor] = useState<EntryFlavor>("out");
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(todayIso());
  const [accountId, setAccountId] = useState<string | null>(null);
  const [toAccountId, setToAccountId] = useState<string | null>(null);
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [merchant, setMerchant] = useState("");
  const [description, setDescription] = useState("");
  const [personId, setPersonId] = useState<string | null>(null);
  const [datePickerVisible, setDatePickerVisible] = useState(false);
  const [accountPickerVisible, setAccountPickerVisible] = useState(false);
  const [toAccountPickerVisible, setToAccountPickerVisible] = useState(false);
  const [categoryPickerVisible, setCategoryPickerVisible] = useState(false);
  const [personPickerVisible, setPersonPickerVisible] = useState(false);
  const [saving, setSaving] = useState(false);
  const [persons, setPersons] = useState<HisaabPersonWithBalance[]>([]);
  const [merchantNames, setMerchantNames] = useState<string[]>([]);
  const [merchantFocused, setMerchantFocused] = useState(false);
  const [accounts, setAccounts] = useState<FinancialAccount[]>([]);
  const pickerBalances = useAccountBalances(accounts, accountPickerVisible || toAccountPickerVisible);
  const [categories, setCategories] = useState<Category[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [accountBalances, setAccountBalances] = useState<Record<string, number>>({});
  const [existingEntry, setExistingEntry] = useState<SimulationEntry | null>(null);
  const [repeatFrequency, setRepeatFrequency] = useState<RecurringFrequency | null>(null);
  const [repeatOrdinal, setRepeatOrdinal] = useState<number | null>(null);
  const [repeatWeekday, setRepeatWeekday] = useState<number | null>(null);
  const [repeatUntil, setRepeatUntil] = useState<string | null>(null);
  const [repeatSheetVisible, setRepeatSheetVisible] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [salaryDay, setSalaryDay] = useState<number | null>(null);
  const [addedCount, setAddedCount] = useState(0);
  const scrollRef = useRef<ScrollView>(null);

  // A generated occurrence of a series (seed_source_id set) isn't itself a
  // template — editing its own cadence would create a nested, independent
  // series rather than changing the plan. Repeat editing only applies to the
  // template row (the series' first occurrence) or a brand-new entry.
  const isSeriesChild = !!existingEntry?.seed_source_id && !existingEntry.frequency;

  const scrollToBottom = useCallback(() => {
    setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 150);
  }, []);

  const [loadFailed, setLoadFailed] = useState(false);
  useEffect(() => {
    async function loadData() {
      if (!id) return;
      try {
        const [overview, accts, cats, p, m] = await Promise.all([
          getScenarioOverview(id, DEFAULT_USER_ID),
          Promise.resolve([]), // accounts - will load separately
          Promise.resolve([]), // categories - will load separately
          getPersonsWithBalances(DEFAULT_USER_ID),
          getDistinctMerchantNames(DEFAULT_USER_ID),
        ]);
        
        setPersons(p);
        setMerchantNames(m);
        
        // Load accounts and categories
        const { getActiveAccounts } = require("@/services/financial-account");
        const { getCategories } = require("@/services/category");
        const [activeAccounts, allCategories] = await Promise.all([
          getActiveAccounts(DEFAULT_USER_ID),
          getCategories(DEFAULT_USER_ID),
        ]);
        
        setAccounts(activeAccounts);
        setCategories(allCategories);
        
        // Set account balances from baseline
        const balances: Record<string, number> = {};
        if (overview) {
          overview.baseline.forEach((a) => {
            balances[a.id] = a.balance;
          });
        }
        setAccountBalances(balances);

        // A new entry starts on the bank account holding the most money, so amount + Save is
        // enough. The form used to open with no account and Save stayed greyed out until one
        // was picked further down (owner, Dec 2026: "adding an entry is hard").
        if (!entryId && overview) {
          const main = overview.baseline
            .filter((a) => a.type === "savings")
            .sort((a, b) => b.balance - a.balance)[0];
          if (main) setAccountId(main.id);
        }

        // If editing, load existing entry
        if (entryId && overview) {
          const entry = [...overview.entries.upcoming, ...overview.entries.stale, ...overview.entries.dismissed]
            .find((e) => e.id === entryId);
          if (entry) {
            setExistingEntry(entry);
            const inferredFlavor: EntryFlavor =
              entry.hisaab_kind === "collect"
                ? "collect"
                : entry.hisaab_kind === "payback"
                  ? "payback"
                  : entry.from_account_id && entry.to_account_id
                    ? "transfer"
                    : entry.direction;
            setFlavor(inferredFlavor);
            setToAccountId(entry.to_account_id);
            setAmount(String(entry.amount));
            setDate(entry.date);
            setAccountId(entry.account_id);
            setCategoryId(entry.category_id);
            setMerchant(entry.merchant_name ?? "");
            setDescription(entry.description ?? "");
            setPersonId(entry.hisaab_person_id);
            setRepeatFrequency(entry.frequency);
            setRepeatOrdinal(entry.repeat_ordinal);
            setRepeatWeekday(entry.repeat_weekday);
            setRepeatUntil(entry.repeat_until);
            if (entry.frequency || entry.category_id || entry.description || entry.hisaab_kind || entry.to_account_id) {
              setMoreOpen(true);
            }
          }
        }
        
        try {
          const fy = String(getCurrentFY(getFYStartMonth(), new Date()));
          if (await getSalaryProfileByFY(DEFAULT_USER_ID, fy)) setSalaryDay(await getSalaryCreditDay(DEFAULT_USER_ID, fy));
        } catch {
          // No salary chip, nothing else lost.
        }

        setLoaded(true);
        setLoadFailed(false);
      } catch (e) {
        setLoadFailed(true);
        console.error("Failed to load data:", e);
      }
    }
    loadData();
  }, [id, entryId]);

  const parsedAmount = useMemo(() => {
    const n = parseFloat(amount.replace(/,/g, ""));
    return Number.isFinite(n) && n > 0 ? n : null;
  }, [amount]);

  const isHisaab = flavor === "collect" || flavor === "payback";
  const direction: EntryDirection = (flavor === "in" || flavor === "collect") ? "in" : "out";
  const hisaabKind: HisaabKind | null =
    flavor === "collect" ? "collect" : flavor === "payback" ? "payback" : null;

  const canSave =
    parsedAmount != null
    && !!date
    && !!accountId
    && !saving
    && (!isHisaab || !!personId)
    && (flavor !== "transfer" || !!toAccountId);

  // Said under Save, so a greyed-out button explains itself.
  const missing =
    parsedAmount == null
      ? "Enter an amount"
      : isHisaab && !personId
        ? "Pick a person"
        : !accountId
          ? flavor === "transfer" ? "Pick the account it leaves" : "Pick an account"
          : flavor === "transfer" && !toAccountId
            ? "Pick the account it goes to"
            : null;

  const selectedAccount = accounts.find((a) => a.id === accountId) ?? null;
  const selectedCategory = categories.find((c) => c.id === categoryId) ?? null;
  const selectedPerson = persons.find((p) => p.id === personId) ?? null;

  const quickDates = useMemo(() => {
    const t = new Date();
    const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const list = [
      { label: "Today", iso: todayIso() },
      { label: "Tomorrow", iso: iso(new Date(t.getFullYear(), t.getMonth(), t.getDate() + 1)) },
      { label: "1st of next month", iso: iso(new Date(t.getFullYear(), t.getMonth() + 1, 1)) },
    ];
    if (salaryDay) {
      const last = (y: number, m: number) => new Date(y, m + 1, 0).getDate();
      let pay = new Date(t.getFullYear(), t.getMonth(), Math.min(salaryDay, last(t.getFullYear(), t.getMonth())));
      if (iso(pay) < todayIso()) {
        pay = new Date(t.getFullYear(), t.getMonth() + 1, Math.min(salaryDay, last(t.getFullYear(), t.getMonth() + 1)));
      }
      list.push({ label: "Salary day", iso: iso(pay) });
    }
    // Two chips on the same day would both light up; keep the first.
    return list.filter((q, i) => list.findIndex((o) => o.iso === q.iso) === i);
  }, [salaryDay]);

  const moreSummary = [
    repeatFrequency ? `Repeats ${REPEAT_LABELS[repeatFrequency].toLowerCase()}` : null,
    categoryId ? categories.find((c) => c.id === categoryId)?.name ?? null : null,
    description.trim() ? "Note" : null,
  ].filter(Boolean).join(" · ");

  const merchantSuggestions = useMemo(() => {
    if (!merchantFocused) return [];
    const q = merchant.trim().toLowerCase();
    if (!q) return merchantNames.slice(0, 6);
    const prefix: string[] = [];
    const contains: string[] = [];
    for (const name of merchantNames) {
      const lc = name.toLowerCase();
      if (lc === q) continue;
      if (lc.startsWith(q)) prefix.push(name);
      else if (lc.includes(q)) contains.push(name);
    }
    return [...prefix, ...contains].slice(0, 6);
  }, [merchantNames, merchant, merchantFocused]);

  const handleSave = useCallback(async (addAnother = false) => {
    if (!canSave || parsedAmount == null || !id) return;
    setSaving(true);
    try {
      const payloadCategoryId = isHisaab ? null : (direction === "out" ? categoryId : null);
      const payloadMerchant = isHisaab ? null : (merchant.trim() || null);
      
      // A series child can't itself carry a cadence (see isSeriesChild) — its
      // own frequency/repeat_* stay null regardless of what's in state.
      const repeatPayload = isSeriesChild
        ? { frequency: null, repeat_ordinal: null, repeat_weekday: null, repeat_until: null }
        : {
            frequency: repeatFrequency,
            repeat_ordinal: repeatFrequency === "nth_weekday" ? repeatOrdinal : null,
            repeat_weekday: repeatFrequency === "nth_weekday" ? repeatWeekday : null,
            repeat_until: repeatUntil,
          };

      if (existingEntry) {
        await updateEntry(existingEntry.id, {
          direction,
          amount: parsedAmount,
          date,
          account_id: accountId,
          from_account_id: flavor === "transfer" ? accountId : null,
          to_account_id: flavor === "transfer" ? toAccountId : null,
          category_id: payloadCategoryId,
          merchant_name: payloadMerchant,
          description: description.trim() || null,
          hisaab_person_id: isHisaab ? personId : null,
          hisaab_kind: hisaabKind,
          ...repeatPayload,
        });
      } else {
        await createEntry(id, {
          direction,
          amount: parsedAmount,
          date,
          account_id: accountId,
          from_account_id: flavor === "transfer" ? accountId : null,
          to_account_id: flavor === "transfer" ? toAccountId : null,
          category_id: payloadCategoryId,
          merchant_name: payloadMerchant,
          description: description.trim() || null,
          source: "manual",
          hisaab_person_id: isHisaab ? personId : null,
          hisaab_kind: hisaabKind,
          ...repeatPayload,
        });
      }
      if (addAnother && !existingEntry) {
        // Keep kind, date and account: a batch of entries usually shares them.
        setAmount("");
        setMerchant("");
        setDescription("");
        setAddedCount((n) => n + 1);
      } else {
        router.back();
      }
    } catch (e) {
      console.error("Failed to save entry:", e);
      alert("Couldn't save", e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }, [
    canSave, parsedAmount, existingEntry, id, direction, hisaabKind, isHisaab, personId, date, accountId, toAccountId,
    categoryId, merchant, description, flavor, router, isSeriesChild, repeatFrequency, repeatOrdinal, repeatWeekday, repeatUntil, alert,
  ]);

  if (!loaded) {
    return (
      <ScreenContainer padTop={false}>
        {loadFailed && <LoadFailedBanner />}
        <View className="flex-1 items-center justify-center">
          <Text style={{ color: theme.mutedForeground }}>Loading...</Text>
        </View>
      </ScreenContainer>
    );
  }

  return (
    <ScreenContainer padTop={false}>
      {loadFailed && <LoadFailedBanner />}
      <KeyboardAvoidingView behavior="padding" className="flex-1">
        <ScrollView
          ref={scrollRef}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          contentContainerStyle={{ flexGrow: 1 }}
          className="flex-1"
        >
          <View className="px-4 pt-4 pb-8">
            <Text className="text-label mb-3" style={{ color: theme.mutedForeground }}>
              A plan only. Nothing is added to your real accounts.
            </Text>
          {/* Amount */}
          <View className="px-0 pb-3">
            <Input
              label="Amount"
              value={amount}
              onChangeText={setAmount}
              placeholder="0"
              formula
              autoFocus={!entryId}
              className="text-heading font-semibold"
            />
          </View>

          {/* Money out / Money in: the one choice almost every entry needs */}
          <View className="flex-row pb-3" style={{ gap: 8 }}>
            {([
              { key: "out", label: "Money out", icon: "arrow-up" },
              { key: "in", label: "Money in", icon: "arrow-down" },
            ] as const).map((d) => {
              const active = flavor === d.key;
              return (
                <Pressable
                  key={d.key}
                  onPress={() => {
                    setFlavor(d.key);
                    setPersonId(null);
                  }}
                  className="flex-1 flex-row items-center justify-center rounded-control"
                  style={{
                    height: 44,
                    borderWidth: active ? 2 : 1,
                    borderColor: active ? (d.key === "in" ? theme.success : theme.primary) : theme.border,
                    backgroundColor: active ? tint(d.key === "in" ? theme.success : theme.primary, 0.12) : theme.card,
                  }}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: active }}
                >
                  <Ionicons name={d.icon} size={16} color={active ? theme.foreground : theme.mutedForeground} />
                  <Text className="ml-1.5 text-body font-semibold" style={{ color: active ? theme.foreground : theme.mutedForeground }}>
                    {d.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
          {(isHisaab || flavor === "transfer") && (
            <Text className="text-label pb-3" style={{ color: theme.primary }}>
              {flavor === "collect" ? "Collect from hisaab" : flavor === "payback" ? "Pay back to hisaab" : "Transfer between accounts"} · change under More options
            </Text>
          )}

          {/* Hisaab person */}
          {isHisaab && (
            <View className="px-0 pb-3">
              <Text
                className="text-label font-semibold uppercase tracking-wider mb-2"
                style={{ color: theme.mutedForeground }}
              >
                Hisaab person
              </Text>
              <Pressable
                onPress={() => setPersonPickerVisible(prev => !prev)}
                className="flex-row items-center justify-between border border-border rounded-control px-3 py-3"
                style={{ borderColor: theme.border }}
              >
                <Text className="text-meta flex-1" numberOfLines={1} style={{ color: selectedPerson ? theme.foreground : theme.mutedForeground }}>
                  {selectedPerson ? selectedPerson.name : "Pick a person"}
                </Text>
                <Ionicons name={personPickerVisible ? "chevron-up" : "chevron-down"} size={16} color={theme.mutedForeground} />
              </Pressable>
              {personPickerVisible && (
                <SearchablePickerList
                  items={persons.map((p) => ({
                    id: p.id,
                    label: p.name,
                    subtitle: p.balance !== 0 ? `Balance: ${formatAmount(p.balance)}` : undefined,
                  }))}
                  selectedId={personId}
                  onSelect={(id: string | null) => {
                    setPersonId(id);
                    setPersonPickerVisible(false);
                  }}
                  allowNone
                  searchPlaceholder="Search people..."
                />
              )}
              {!selectedPerson && (
                <Text className="text-label mt-1" style={{ color: theme.mutedForeground }}>
                  {flavor === "collect"
                    ? "Who's paying you back?"
                    : "Who are you paying back?"}
                </Text>
              )}
            </View>
          )}

          {/* Merchant */}
          {!isHisaab && (
            <View className="px-0 pb-3">
              <Text
                className="text-label font-semibold uppercase tracking-wider mb-2"
                style={{ color: theme.mutedForeground }}
              >
                What for
              </Text>
              <TextInput
                value={merchant}
                onChangeText={setMerchant}
                onFocus={() => {
                  setMerchantFocused(true);
                  scrollToBottom();
                }}
                onBlur={() => {
                  setTimeout(() => setMerchantFocused(false), 150);
                }}
                placeholder={direction === "out" ? "e.g. Rent, Goa trip" : "e.g. Bonus"}
                placeholderTextColor={theme.mutedForeground}
                className="border border-border rounded-control px-3 py-2.5 text-meta"
                style={{ color: theme.foreground, borderColor: theme.border }}
              />
              {merchantSuggestions.length > 0 && (
                <View
                  className="mt-1 border rounded-control overflow-hidden"
                  style={{ borderColor: theme.border, backgroundColor: theme.card }}
                >
                  {merchantSuggestions.map((name, i) => (
                    <Pressable
                      key={name}
                      onPress={() => {
                        setMerchant(name);
                        setMerchantFocused(false);
                      }}
                      className="px-3 py-2"
                      style={i > 0 ? { borderTopWidth: 1, borderTopColor: theme.border } : undefined}
                    >
                      <Text className="text-meta" style={{ color: theme.foreground }} numberOfLines={1}>
                        {name}
                      </Text>
                    </Pressable>
                  ))}
                </View>
              )}
            </View>
          )}

          {/* Date: one tap for the usual dates */}
          <View className="px-0 pb-3">
            <Text
              className="text-label font-semibold uppercase tracking-wider mb-2"
              style={{ color: theme.mutedForeground }}
            >
              Date
            </Text>
            <View className="flex-row flex-wrap" style={{ gap: 8 }}>
              {quickDates.map((q) => {
                const active = q.iso === date;
                return (
                  <Pressable
                    key={q.label}
                    onPress={() => setDate(q.iso)}
                    className="rounded-pill px-3 justify-center"
                    style={{
                      height: 32,
                      borderWidth: 1,
                      borderColor: active ? theme.primary : theme.border,
                      backgroundColor: active ? tint(theme.primary, 0.12) : "transparent",
                    }}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                  >
                    <Text className="text-label font-semibold" style={{ color: active ? theme.foreground : theme.mutedForeground }}>
                      {q.label}
                    </Text>
                  </Pressable>
                );
              })}
              <Pressable
                onPress={() => setDatePickerVisible(true)}
                className="flex-row items-center rounded-pill px-3"
                style={{
                  height: 32,
                  borderWidth: 1,
                  borderColor: quickDates.some((q) => q.iso === date) ? theme.border : theme.primary,
                  backgroundColor: quickDates.some((q) => q.iso === date) ? "transparent" : tint(theme.primary, 0.12),
                }}
                accessibilityRole="button"
                accessibilityLabel="Pick a date"
              >
                <Ionicons name="calendar-outline" size={13} color={theme.mutedForeground} style={{ marginRight: 4 }} />
                <Text className="text-label font-semibold" style={{ color: theme.foreground }}>
                  {quickDates.some((q) => q.iso === date) ? "Pick date" : prettyDate(date)}
                </Text>
              </Pressable>
            </View>
          </View>

          {/* Account */}
          <View className="px-0 pb-3">
            <Text
              className="text-label font-semibold uppercase tracking-wider mb-2"
              style={{ color: theme.mutedForeground }}
            >
              {flavor === "transfer" ? "From account" : "Account"}
            </Text>
            <Pressable
              onPress={() => setAccountPickerVisible(prev => !prev)}
              className="flex-row items-center justify-between border border-border rounded-control px-3 py-3"
              style={{ borderColor: theme.border }}
            >
              <Text className="text-meta flex-1" numberOfLines={1} style={{ color: selectedAccount ? theme.foreground : theme.mutedForeground }}>
                {selectedAccount
                  ? selectedAccount.account_label ?? `${selectedAccount.bank_name} ••${selectedAccount.account_identifier}`
                  : "Pick an account"}
              </Text>
              {selectedAccount ? (
                <Pressable
                  onPress={(e) => {
                    e.stopPropagation();
                    setAccountId(null);
                  }}
                  hitSlop={10}
                  className="p-1 ml-1"
                >
                  <Ionicons name="close-circle" size={18} color={theme.mutedForeground} />
                </Pressable>
              ) : null}
              <Ionicons name={accountPickerVisible ? "chevron-up" : "chevron-down"} size={16} color={theme.mutedForeground} />
            </Pressable>
            {accountPickerVisible && (
              <SearchablePickerList
                items={accounts.map((a) => ({
                  id: a.id,
                  label: a.account_label ?? `${a.bank_name} ••${a.account_identifier}`,
                  subtitle: withPickerBalance(`${a.account_type} · ${a.bank_name}`, pickerBalances[a.id]),
                }))}
                selectedId={accountId}
                onSelect={(id: string | null) => {
                  setAccountId(id);
                  setAccountPickerVisible(false);
                }}
                allowNone
                searchPlaceholder="Search accounts..."
              />
            )}
          </View>

          {/* To account */}
          {flavor === "transfer" && (
            <View className="px-0 pb-3">
              <Text
                className="text-label font-semibold uppercase tracking-wider mb-2"
                style={{ color: theme.mutedForeground }}
              >
                To account
              </Text>
              <Pressable
                onPress={() => setToAccountPickerVisible(prev => !prev)}
                className="flex-row items-center justify-between border border-border rounded-control px-3 py-3"
                style={{ borderColor: theme.border }}
              >
                <Text className="text-meta flex-1" numberOfLines={1} style={{ color: toAccountId ? theme.foreground : theme.mutedForeground }}>
                  {toAccountId
                    ? (accounts.find((a) => a.id === toAccountId)?.account_label ?? accounts.find((a) => a.id === toAccountId)?.bank_name ?? "Selected account")
                    : "Pick destination account"}
                </Text>
                {toAccountId ? (
                  <Pressable
                    onPress={(e) => {
                      e.stopPropagation();
                      setToAccountId(null);
                    }}
                    hitSlop={10}
                    className="p-1 ml-1"
                  >
                    <Ionicons name="close-circle" size={18} color={theme.mutedForeground} />
                  </Pressable>
                ) : null}
                <Ionicons name={toAccountPickerVisible ? "chevron-up" : "chevron-down"} size={16} color={theme.mutedForeground} />
              </Pressable>
              {toAccountPickerVisible && (
                <SearchablePickerList
                  items={accounts
                    .filter((a) => a.id !== accountId)
                    .map((a) => ({
                      id: a.id,
                      label: a.account_label ?? `${a.bank_name} ••${a.account_identifier}`,
                      subtitle: withPickerBalance(`${a.account_type} · ${a.bank_name}`, pickerBalances[a.id]),
                    }))}
                  selectedId={toAccountId}
                  onSelect={(id: string | null) => {
                    setToAccountId(id);
                    setToAccountPickerVisible(false);
                  }}
                  searchPlaceholder="Search accounts..."
                />
              )}
            </View>
          )}

          {/* Everything else is optional and folded away */}
          <Pressable
            onPress={() => setMoreOpen((v) => !v)}
            className="flex-row items-center py-3"
            accessibilityRole="button"
            accessibilityState={{ expanded: moreOpen }}
          >
            <Ionicons name={moreOpen ? "chevron-down" : "chevron-forward"} size={14} color={theme.mutedForeground} />
            <Text className="ml-1.5 text-label font-semibold uppercase tracking-wider" style={{ color: theme.mutedForeground }}>
              More options
            </Text>
            {!moreOpen && moreSummary ? (
              <Text className="ml-2 text-label flex-1" style={{ color: theme.mutedForeground }} numberOfLines={1}>
                {moreSummary}
              </Text>
            ) : null}
          </Pressable>
          {moreOpen && (
            <>
          {/* Other kinds: hisaab and transfer */}
          <View className="px-0 pb-3">
            <Text
              className="text-label font-semibold uppercase tracking-wider mb-2"
              style={{ color: theme.mutedForeground }}
            >
              Other kinds
            </Text>
            <View className="flex-row flex-wrap gap-2">
              {(
                [
                  { key: "collect", label: "Collect from hisaab", icon: "people-outline" as const },
                  { key: "payback", label: "Pay back to hisaab", icon: "people-outline" as const },
                  { key: "transfer", label: "Transfer", icon: "swap-horizontal-outline" as const },
                ] as { key: EntryFlavor; label: string; icon: keyof typeof Ionicons.glyphMap }[]
              ).map((f) => {
                const active = flavor === f.key;
                return (
                  <Pressable
                    key={f.key}
                    onPress={() => {
                      // Tapping the picked kind again goes back to plain money out.
                      setFlavor(active ? "out" : f.key);
                      if (f.key !== "collect" && f.key !== "payback") {
                        setPersonId(null);
                      }
                    }}
                    style={{
                      minWidth: "48%",
                      flexGrow: 1,
                      backgroundColor: active
                        ? tint(theme.primary, 0.13)
                        : theme.card,
                      borderWidth: active ? 2 : 1,
                      borderColor: active
                        ? theme.primary
                        : theme.border,
                      borderRadius: 12,
                      paddingVertical: 10,
                      paddingHorizontal: 10,
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    <Ionicons
                      name={f.icon}
                      size={14}
                      color={active ? theme.primary : theme.mutedForeground}
                    />
                    <Text
                      className="ml-1.5 text-label font-semibold"
                      style={{ color: active ? theme.foreground : theme.mutedForeground }}
                      numberOfLines={1}
                    >
                      {f.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>

          {/* Repeat */}
          <View className="px-0 pb-3">
            <Text
              className="text-label font-semibold uppercase tracking-wider mb-2"
              style={{ color: theme.mutedForeground }}
            >
              Repeat
            </Text>
            {isSeriesChild ? (
              <View className="border border-border rounded-control px-3 py-3" style={{ borderColor: theme.border }}>
                <Text className="text-meta" style={{ color: theme.mutedForeground }}>
                  {"Part of a recurring series. Change how it repeats from the series' first entry."}
                </Text>
              </View>
            ) : (
              <Pressable
                onPress={() => setRepeatSheetVisible(true)}
                className="flex-row items-center justify-between border border-border rounded-control px-3 py-3"
                style={{ borderColor: theme.border }}
              >
                <Text className="text-meta flex-1" style={{ color: repeatFrequency ? theme.foreground : theme.mutedForeground }}>
                  {repeatFrequency
                    ? `Repeats ${REPEAT_LABELS[repeatFrequency].toLowerCase()}${repeatUntil ? ` · until ${prettyDate(repeatUntil)}` : ""}`
                    : "Doesn't repeat"}
                </Text>
                {repeatFrequency ? (
                  <Pressable
                    onPress={(e) => {
                      e.stopPropagation();
                      setRepeatFrequency(null);
                      setRepeatOrdinal(null);
                      setRepeatWeekday(null);
                      setRepeatUntil(null);
                    }}
                    hitSlop={10}
                    className="p-1 ml-1"
                  >
                    <Ionicons name="close-circle" size={18} color={theme.mutedForeground} />
                  </Pressable>
                ) : null}
                <Ionicons name="repeat-outline" size={16} color={theme.mutedForeground} />
              </Pressable>
            )}
          </View>

          {/* Category */}
          {direction === "out" && !isHisaab && (
            <View className="px-0 pb-3">
              <Text
                className="text-label font-semibold uppercase tracking-wider mb-2"
                style={{ color: theme.mutedForeground }}
              >
                Category (optional)
              </Text>
              <Pressable
                onPress={() => setCategoryPickerVisible(prev => !prev)}
                className="flex-row items-center justify-between border border-border rounded-control px-3 py-3"
                style={{ borderColor: theme.border }}
              >
                <Text className="text-meta flex-1" numberOfLines={1} style={{ color: selectedCategory ? theme.foreground : theme.mutedForeground }}>
                  {selectedCategory ? selectedCategory.name : "No category"}
                </Text>
                {selectedCategory ? (
                  <Pressable
                    onPress={(e) => {
                      e.stopPropagation();
                      setCategoryId(null);
                    }}
                    hitSlop={10}
                    className="p-1 ml-1"
                  >
                    <Ionicons name="close-circle" size={18} color={theme.mutedForeground} />
                  </Pressable>
                ) : null}
                <Ionicons name={categoryPickerVisible ? "chevron-up" : "chevron-down"} size={16} color={theme.mutedForeground} />
              </Pressable>
              {categoryPickerVisible && (
                <SearchablePickerList
                  items={categories.map((c) => ({
                    id: c.id,
                    label: c.name,
                    icon: c.icon,
                    color: c.color,
                  }))}
                  selectedId={categoryId}
                  onSelect={(id: string | null) => {
                    setCategoryId(id);
                    setCategoryPickerVisible(false);
                  }}
                  allowNone
                  searchPlaceholder="Search categories..."
                />
              )}
            </View>
          )}

          {/* Description */}
          <View className="px-0 pb-3">
            <Text
              className="text-label font-semibold uppercase tracking-wider mb-2"
              style={{ color: theme.mutedForeground }}
            >
              Description (optional)
            </Text>
            <TextInput
              value={description}
              onChangeText={setDescription}
              onFocus={scrollToBottom}
              placeholder="Any note"
              placeholderTextColor={theme.mutedForeground}
              className="border border-border rounded-control px-3 py-2.5 text-meta"
              style={{ color: theme.foreground, borderColor: theme.border, minHeight: 48 }}
              multiline
            />
          </View>

            </>
          )}
        </View>
      </ScrollView>

      {/* Save stays on screen above the keyboard instead of under every optional field. */}
      <View className="px-4 pt-2 pb-3 border-t border-border" style={{ backgroundColor: theme.background }}>
        {missing && !saving && !(addedCount > 0 && parsedAmount == null) && (
          <Text className="text-label text-center mb-2" style={{ color: theme.mutedForeground }}>
            {missing}
          </Text>
        )}
        {addedCount > 0 && !existingEntry && (
          <Text className="text-label text-center mb-2" style={{ color: theme.success }}>
            {addedCount} added. Enter the next one, or tap Done.
          </Text>
        )}
        <View className="flex-row gap-3">
          {existingEntry ? (
            <Button title="Cancel" variant="outline" onPress={() => router.back()} className="flex-1" />
          ) : (
            <Button
              title={addedCount > 0 && parsedAmount == null ? "Done" : "Save & add another"}
              variant="outline"
              onPress={() => (addedCount > 0 && parsedAmount == null ? router.back() : handleSave(true))}
              disabled={!(addedCount > 0 && parsedAmount == null) && !canSave}
              className="flex-1"
            />
          )}
          <Button
            title={existingEntry ? "Save changes" : "Save"}
            onPress={() => handleSave(false)}
            disabled={!canSave}
            loading={saving}
            className="flex-1"
          />
        </View>
      </View>

      <CalendarModal
        visible={datePickerVisible}
        onClose={() => setDatePickerVisible(false)}
        value={date}
        onChange={(d) => {
          setDate(d);
          setDatePickerVisible(false);
        }}
        maximumDate={null}
      />

      <RecurringRuleSheet
        visible={repeatSheetVisible}
        defaultStartDate={date}
        hideNotes
        hideStart
        title="Repeat this entry"
        subtitle="Generates a copy of this entry on every cycle through the scenario's horizon (or the end date below, whichever comes first)."
        confirmLabel="Save"
        initial={
          repeatFrequency
            ? {
                frequency: repeatFrequency,
                repeatOrdinal,
                repeatWeekday,
                endDate: repeatUntil,
                notes: null,
              }
            : undefined
        }
        onConfirm={({ frequency, repeatOrdinal: ord, repeatWeekday: wd, endDate }) => {
          setRepeatFrequency(frequency);
          setRepeatOrdinal(ord);
          setRepeatWeekday(wd);
          setRepeatUntil(endDate);
          setRepeatSheetVisible(false);
        }}
        onClose={() => setRepeatSheetVisible(false)}
      />
      </KeyboardAvoidingView>
    </ScreenContainer>
  );
}
