import { useCallback, useRef, useState } from "react";
import { Pressable, RefreshControl, ScrollView, View } from "react-native";
import { useRouter } from "expo-router";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Button, Card, PeriodNavigator, ScreenContainer, Text, useToast } from "@/components/ui";
import { ago } from "@/components/household/HouseholdBits";
import { StatementRowItem } from "@/components/household/StatementList";
import { DEFAULT_USER_ID } from "@/constants/app";
import { getCategories, type Category } from "@/services/category";
import { categoryLook } from "@/services/household/category-look";
import { formatMonthLabel } from "@/utils/date";
import { NOT_SET, NOT_SET_LABELS } from "@/services/expense-types";
import { PaidBillsNudge } from "@/components/household/PaidBillsCard";
import { useDataRefresh } from "@/hooks/use-data-refresh";
import { useTheme } from "@/hooks/use-theme";
import { formatAmount } from "@/utils/format";
import { formatError } from "@/utils/error-message";
import { getStatement, type Statement } from "@/services/household/statement";
import { ensureMemberLinks, linkMember, linkMemberToNewPerson, type LinkSuggestion } from "@/services/household/shares";
import { syncHousehold, requestSync } from "@/services/household/sync";
import { getBudgetState, getGoals, type BudgetState, type Goal } from "@/services/household/plans";
import { getTheirCategories } from "@/services/household/their-categories";
import { getChangesToMyExpenses, getEditRequests, undoHouseholdEdit, type ChangeToMyExpense } from "@/services/household/edits";
import { setSharingChoices } from "@/services/household/household";
import { choicesOf } from "@/services/household/store";
import { NOTES_NOTICE_KEY } from "@/services/household/types";
import { settingsStorage } from "@/services/storage";

import { LoadingState } from "@/components/ui";

const monthBefore = (month: string) => {
  const [y, m] = month.split("-").map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
};

/** A small card to start something the household hasn't set up yet. */
function StartTile({ icon, title, sub, onPress }: { icon: keyof typeof Ionicons.glyphMap; title: string; sub: string; onPress: () => void }) {
  const theme = useTheme();
  return (
    // Equal halves whatever the text: basis 0 so a longer subtitle wraps instead of widening its tile.
    <Pressable onPress={onPress} style={{ flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0 }} accessibilityRole="button" accessibilityLabel={`${title}: ${sub}`}>
      <Card className="flex-1">
        <View className="rounded-control items-center justify-center mb-2" style={{ width: 34, height: 34, backgroundColor: theme.alpha("primary", 0.1) }}>
          <Ionicons name={icon} size={18} color={theme.primary} />
        </View>
        <Text className="text-body font-semibold text-foreground">{title}</Text>
        <Text className="text-meta text-muted-foreground mt-0.5" numberOfLines={2}>{sub}</Text>
      </Card>
    </Pressable>
  );
}

const thisMonth = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
};

/**
 * Together: the household's shared money in one statement (Together rework). Who paid what, what
 * it means between you, your balance with each person and whether both phones agree, and settling
 * up. Personal spending appears only if its owner shares every transaction.
 */
export default function TogetherScreen() {
  const router = useRouter();
  const theme = useTheme();
  const toast = useToast();
  const [month, setMonth] = useState(thisMonth());
  const [s, setS] = useState<Statement | null | undefined>(undefined);
  const [suggestions, setSuggestions] = useState<LinkSuggestion[]>([]);
  const [budget, setBudget] = useState<BudgetState | null>(null);
  const [goals, setGoals] = useState<Goal[]>([]);
  const [theirCount, setTheirCount] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const [requestCount, setRequestCount] = useState(0);
  const [changes, setChanges] = useState<ChangeToMyExpense[]>([]);
  const [previous, setPrevious] = useState<{ month: string; total: number } | null>(null);
  const [myCategories, setMyCategories] = useState<Category[]>([]);
  const [noticeSeen, setNoticeSeen] = useState(() => settingsStorage.getBoolean(NOTES_NOTICE_KEY) ?? false);

  const load = useCallback(async () => {
    const st = await getStatement(month);
    setS(st);
    if (st) {
      setSuggestions(await ensureMemberLinks(st.household).catch(() => []));
      setBudget(await getBudgetState(st.household, month).catch(() => null));
      setGoals(await getGoals(st.household).catch(() => []));
      setTheirCount((await getTheirCategories(st.household).catch(() => [])).filter((t) => t.needsChoice).length);
      setRequestCount((await getEditRequests().catch(() => [])).length);
      setChanges(await getChangesToMyExpenses(5).catch(() => []));
    }
    // Only the trend and the category colours depend on these, so neither can stop the page loading.
    // Kept with its month, so a late answer for another month is never shown against this one.
    const before = monthBefore(month);
    getStatement(before).then((p) => setPrevious(p ? { month: before, total: p.together } : null)).catch(() => setPrevious(null));
    getCategories(DEFAULT_USER_ID).then(setMyCategories).catch(() => {});
  }, [month]);
  useDataRefresh(load);
  // The month can change while a sync runs: reload the one on screen then, not the one it started on.
  const latestLoad = useRef(load);
  latestLoad.current = load;

  const syncNow = async () => {
    setSyncing(true);
    try {
      const r = await syncHousehold();
      if (r.error) toast(r.error === "offline" ? "You're offline. It'll sync when you're back." : `Couldn't sync (${r.error})`, { tone: "danger" });
      // A sync that brought nothing new doesn't mark a change, so show "Synced just now" here.
      await latestLoad.current();
    } finally {
      setSyncing(false);
    }
  };

  if (s === undefined) {
    return (
      <ScreenContainer padTop={false}>
        <LoadingState />
      </ScreenContainer>
    );
  }

  if (s === null) {
    return (
      <ScreenContainer padTop={false}>
        <View className="p-4">
          <Card>
            <Text className="text-base font-semibold text-foreground">See your household&apos;s money together</Text>
            <Text className="text-sm text-muted-foreground mt-2 leading-5">
              Start a household or join one, and shared spending, who paid and who owes whom appear here.
            </Text>
            <Button title="Set up a household" className="mt-4" onPress={() => router.push("/settings/household")} />
          </Card>
        </View>
      </ScreenContainer>
    );
  }

  const h = s.household;
  const total = s.together;
  const shared = s.rows.filter((r) => r.relation.kind !== "settle" && r.relation.kind !== "personal");
  const byCategory = new Map<string, { key: string; name: string; total: number; color: string | null }>();
  for (const r of shared) {
    const key = r.category ?? NOT_SET;
    const c = byCategory.get(key) ?? { key, name: r.category ?? NOT_SET_LABELS.category, total: 0, color: categoryLook(r.look, r.category, myCategories)?.color ?? null };
    c.total += r.paid;
    byCategory.set(key, c);
  }
  const topCategories = [...byCategory.values()].filter((c) => c.total > 0).sort((a, b) => b.total - a.total).slice(0, 4);
  const recent = shared.slice(0, 3);
  const previousTotal = previous && previous.month === monthBefore(month) ? previous.total : null;
  const change = previousTotal != null && previousTotal > 0 && total > 0 ? Math.round(((total - previousTotal) / previousTotal) * 100) : 0;
  const trend = change !== 0 ? change : null;
  const previousLabel = formatMonthLabel(monthBefore(month), "short");
  const budgetInUse = !!budget?.active || !!budget?.pending;

  return (
    <ScreenContainer padTop={false}>
      <PeriodNavigator mode="month" value={month} onChange={setMonth} />
      <ScrollView
        contentContainerStyle={{ paddingTop: 12, paddingBottom: 40 }}
        refreshControl={<RefreshControl refreshing={syncing} onRefresh={syncNow} />}
      >
        <View className="px-4">
          {!noticeSeen && !!h.share_notes_payment && (
            <Card className="mb-3">
              <Text className="text-body font-bold" style={{ color: theme.primary }}>Now shared: notes and payment mode</Text>
              <Text className="text-meta text-foreground mt-1">
                Your shared transactions now include their note and how you paid, so the household sees the whole story and the head can correct them. Turn it off if you&apos;d rather not.
              </Text>
              <View className="flex-row mt-3" style={{ gap: 10 }}>
                <Button
                  title="Keep sharing"
                  className="flex-1"
                  onPress={() => {
                    settingsStorage.set(NOTES_NOTICE_KEY, true);
                    setNoticeSeen(true);
                  }}
                />
                <Button
                  title="Turn off"
                  variant="outline"
                  className="flex-1"
                  onPress={async () => {
                    try {
                      await setSharingChoices({ ...choicesOf(h), notesAndPaymentMode: false });
                      settingsStorage.set(NOTES_NOTICE_KEY, true);
                      setNoticeSeen(true);
                      toast("Notes and payment mode won't be shared");
                      await load();
                    } catch (e) {
                      toast(formatError("Sharing", e), { tone: "danger" });
                    }
                  }}
                />
              </View>
            </Card>
          )}
          {requestCount > 0 && (
            <Pressable onPress={() => router.push("/together/approvals")} accessibilityRole="button" className="mb-3">
              <Card>
                <Text className="text-label font-semibold uppercase tracking-wider" style={{ color: theme.warning }}>Needs you</Text>
                <View className="flex-row items-center mt-2" style={{ gap: 12 }}>
                  <View className="rounded-control items-center justify-center" style={{ width: 38, height: 38, backgroundColor: theme.alpha("warning", 0.1) }}>
                    <Ionicons name="create-outline" size={18} color={theme.warning} />
                  </View>
                  <View className="flex-1">
                    <Text className="text-body font-semibold text-foreground">{requestCount} change{requestCount === 1 ? "" : "s"} to approve</Text>
                    <Text className="text-meta text-muted-foreground">Suggested on shared expenses</Text>
                  </View>
                  <Ionicons name="chevron-forward" size={18} color={theme.mutedForeground} />
                </View>
              </Card>
            </Pressable>
          )}
          {suggestions.map((sg) => (
            <Card key={sg.member.id} className="mb-3">
              <Text className="text-sm font-semibold text-foreground">Is &quot;{sg.person.name}&quot; in your Hisaab the same {sg.member.name}?</Text>
              <Text className="text-xs text-muted-foreground mt-1 leading-4">
                Shared bills between you two will go into that Hisaab, on both phones.
              </Text>
              <View className="flex-row gap-2 mt-3">
                <Button
                  title="Keep separate"
                  variant="outline"
                  className="flex-1"
                  onPress={async () => {
                    await linkMemberToNewPerson(h, sg.member);
                    requestSync(500);
                    await load();
                  }}
                />
                <Button
                  title="Same person"
                  className="flex-1"
                  onPress={async () => {
                    await linkMember(h.id, sg.member.id, sg.person.id);
                    requestSync(500);
                    await load();
                  }}
                />
              </View>
            </Card>
          ))}

          {/* Where you stand with each person: all months, so it comes first, apart from the month below. */}
          {s.balances.length > 0 && (
            <Card className="mb-3">
              <Text className="text-meta text-muted-foreground">Overall, all months</Text>
              {s.balances.map((b, i) => {
                const agree = b.theirs == null || Math.abs(b.theirs - b.amount) < 1;
                const open = Math.abs(b.amount) > 0.5;
                return (
                  <View key={b.memberId} className={i > 0 ? "mt-4 pt-4 border-t border-border" : "mt-1"}>
                    <Text className="text-title font-bold text-foreground">
                      {b.amount < -0.5
                        ? `You owe ${b.name} ${formatAmount(-b.amount)}`
                        : b.amount > 0.5
                          ? `${b.name} owes you ${formatAmount(b.amount)}`
                          : `All square with ${b.name}`}
                    </Text>
                    <View className="flex-row items-start mt-1" style={{ gap: 6 }}>
                      <Ionicons
                        name={b.theirs == null ? "time-outline" : agree ? "checkmark-circle" : "alert-circle"}
                        size={14}
                        color={b.theirs == null ? theme.mutedForeground : agree ? theme.success : theme.warning}
                        style={{ marginTop: 2 }}
                      />
                      <Text className="text-meta flex-1" style={{ color: b.theirs == null ? theme.mutedForeground : agree ? theme.success : theme.warning }}>
                        {b.theirs == null
                          ? "Waiting for their phone to sync"
                          : agree
                            ? `Both phones agree · synced ${ago(h.last_sync_at)}`
                            : `${b.name}'s phone says ${b.theirs < 0 ? `you owe ${formatAmount(-b.theirs)}` : `they owe ${formatAmount(b.theirs)}`}, ${formatAmount(Math.abs(b.theirs - b.amount))} apart. One of you has an entry the other doesn't.`}
                      </Text>
                    </View>
                    <View className="flex-row mt-3" style={{ gap: 10 }}>
                      {open && (
                        <Button
                          title="Settle up"
                          className="flex-1"
                          onPress={() => router.push({ pathname: "/together/settle", params: { memberId: b.memberId } })}
                        />
                      )}
                      <Button
                        title="Open Hisaab"
                        variant="outline"
                        className="flex-1"
                        onPress={() => router.push({ pathname: "/hisaab/ledger", params: { personId: b.personId, personName: b.name } })}
                      />
                    </View>
                  </View>
                );
              })}
            </Card>
          )}

          {/* This month: what you spent together and who paid it. Tap a person for their bills. */}
          <Card className="mb-3">
            {/* The way to household settings: on this card, which always shows. */}
            <View className="flex-row items-center justify-between">
              <Text className="text-xs font-semibold uppercase tracking-wider text-muted-foreground flex-1 mr-3" numberOfLines={1}>{h.name} · spent together</Text>
              <Pressable onPress={() => router.push("/settings/household")} hitSlop={10} accessibilityRole="button" accessibilityLabel="Household settings">
                <Ionicons name="settings-outline" size={18} color={theme.mutedForeground} />
              </Pressable>
            </View>
            <View className="flex-row items-baseline mt-1" style={{ gap: 8 }}>
              <Text className="text-2xl font-bold text-foreground">{formatAmount(total)}</Text>
              {trend != null && (
                <Text className="text-meta" style={{ color: trend > 0 ? theme.danger : theme.success }}>
                  {trend > 0 ? "↑" : "↓"} {Math.abs(trend)}% vs {previousLabel}
                </Text>
              )}
            </View>
            {total > 0 && (
              <View className="flex-row h-2 rounded-full overflow-hidden mt-2 mb-1" style={{ backgroundColor: theme.alpha("primary", 0.1) }}>
                {s.byMember.map((b) => (
                  <View key={b.member.id} style={{ flex: b.paid, backgroundColor: b.member.colour ?? theme.primary }} />
                ))}
              </View>
            )}
            {s.byMember.map((b) => {
              const count = s.rows.filter((r) => r.member.id === b.member.id && r.relation.kind !== "settle" && r.relation.kind !== "personal").length;
              return (
                <Pressable
                  key={b.member.id}
                  onPress={() => router.push({ pathname: "/together/transactions", params: { month, member: b.member.id } })}
                  className="flex-row items-center py-2.5 border-b border-border"
                  accessibilityRole="button"
                >
                  <View className="rounded-full mr-3" style={{ width: 10, height: 10, backgroundColor: b.member.colour ?? theme.primary }} />
                  <Text className="text-body text-foreground flex-1">
                    {b.member.id === h.my_member_id ? "You" : b.member.name}
                    <Text className="text-meta text-muted-foreground"> · {count} bill{count === 1 ? "" : "s"}</Text>
                  </Text>
                  <Text className="text-body font-semibold text-foreground mr-1">{formatAmount(b.paid)}</Text>
                  <Ionicons name="chevron-forward" size={14} color={theme.mutedForeground} />
                </Pressable>
              );
            })}
            <Pressable
              onPress={() => router.push({ pathname: "/together/transactions", params: { month } })}
              className="flex-row items-center pt-2.5"
              accessibilityRole="button"
            >
              <Text className="text-body flex-1" style={{ color: theme.primary }}>All transactions</Text>
              <Ionicons name="chevron-forward" size={14} color={theme.primary} />
            </Pressable>
          </Card>

          {/* Where it went: the biggest shared categories this month. Tap one for its bills. */}
          {topCategories.length > 0 && (
            <Card className="mb-3">
              <Text className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-1">Where it went</Text>
              {topCategories.map((c) => (
                <Pressable
                  key={c.key}
                  onPress={() => router.push({ pathname: "/together/transactions", params: { month, category: c.key } })}
                  className="py-2"
                  accessibilityRole="button"
                >
                  <View className="flex-row justify-between">
                    <Text className="text-body text-foreground flex-1 mr-2" numberOfLines={1}>{c.name}</Text>
                    <Text className="text-body font-semibold text-foreground">{formatAmount(c.total)}</Text>
                  </View>
                  <View className="h-1.5 rounded-full overflow-hidden mt-1.5" style={{ backgroundColor: theme.alpha("primary", 0.1) }}>
                    <View style={{ width: `${Math.max(2, (c.total / topCategories[0].total) * 100)}%`, height: "100%", backgroundColor: c.color ?? theme.primary }} />
                  </View>
                </Pressable>
              ))}
            </Card>
          )}

          {/* The latest shared bills, as rows like Transactions; the full list is a tap away. */}
          {recent.length > 0 && (
            <Card className="mb-3">
              <View className="flex-row items-center justify-between mb-1">
                <Text className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Recent</Text>
                <Pressable onPress={() => router.push({ pathname: "/together/transactions", params: { month } })} hitSlop={8}>
                  <Text className="text-meta" style={{ color: theme.primary }}>See all</Text>
                </Pressable>
              </View>
              {/* Rows run to the card's edges, as in a list (the card pads 20). */}
              <View style={{ marginHorizontal: -20, marginBottom: -20 }}>
              {recent.map((r) => (
                <StatementRowItem
                  key={r.id}
                  row={r}
                  myMemberId={h.my_member_id}
                  category={categoryLook(r.look, r.category, myCategories)}
                  onView={() => router.push({ pathname: "/together/transactions", params: { month } })}
                />
              ))}
              </View>
            </Card>
          )}

          <PaidBillsNudge household={h} reloadKey={s} />

          {/* Household budget: agreed together; spent counts every shared bill, whoever paid. */}
          {budgetInUse && (
          <Card className="mb-3">
            <View className="flex-row items-center justify-between mb-1">
              <Text className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Household budget</Text>
              {budget?.active && !budget.pending && (
                <Pressable onPress={() => router.push("/together/budget")} hitSlop={8}>
                  <Text className="text-xs" style={{ color: theme.primary }}>Change</Text>
                </Pressable>
              )}
            </View>
            {budget?.pending && budget.pending.by.id !== h.my_member_id && (
              <Pressable
                onPress={() => router.push({ pathname: "/together/budget", params: { review: budget.pending!.id } })}
                className="flex-row items-center justify-between py-2"
              >
                <Text className="text-sm text-foreground flex-1 mr-2">
                  {budget.pending.by.name} proposed a budget of {formatAmount(Object.values(budget.pending.amounts).reduce((a, v) => a + v, 0))} a month
                </Text>
                <Text className="text-xs font-semibold" style={{ color: theme.primary }}>Review</Text>
              </Pressable>
            )}
            {budget?.pending && budget.pending.by.id === h.my_member_id && (
              <Text className="text-sm text-muted-foreground py-1">
                Waiting for {budget.pending.waitingFor.map((m) => m.name).join(", ")} to accept your budget.
              </Text>
            )}
            {budget?.active ? (
              <>
                {budget.lines.map((l) => {
                  const ratio = l.budget > 0 ? l.spent / l.budget : 1;
                  return (
                    <View key={l.category} className="py-1.5">
                      <View className="flex-row justify-between">
                        <Text className="text-sm text-foreground">{l.category}</Text>
                        <Text className="text-xs" style={{ color: ratio > 1 ? theme.danger : ratio > 0.85 ? theme.warning : theme.mutedForeground }}>
                          {formatAmount(l.spent)} of {formatAmount(l.budget)}
                        </Text>
                      </View>
                      <View className="h-1.5 rounded-full overflow-hidden mt-1" style={{ backgroundColor: theme.alpha("primary", 0.1) }}>
                        <View style={{ width: `${Math.min(100, ratio * 100)}%`, height: "100%", backgroundColor: ratio > 1 ? theme.danger : ratio > 0.85 ? theme.warning : theme.primary }} />
                      </View>
                    </View>
                  );
                })}
                <Text className="text-xs text-muted-foreground mt-1">
                  {formatAmount(budget.total.spent)} of {formatAmount(budget.total.budget)} together this month
                </Text>
              </>
            ) : (
              !budget?.pending && (
                <Pressable onPress={() => router.push("/together/budget")} className="py-1">
                  <Text className="text-sm" style={{ color: theme.primary }}>Agree a budget together</Text>
                </Pressable>
              )
            )}
          </Card>
          )}

          {/* Shared goals: each person saves their own part. */}
          {goals.length > 0 && (
          <Card className="mb-3">
            <View className="flex-row items-center justify-between mb-1">
              <Text className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Goals together</Text>
              <Pressable onPress={() => router.push("/together/goal")} hitSlop={8}>
                <Text className="text-xs" style={{ color: theme.primary }}>New goal</Text>
              </Pressable>
            </View>
            {goals.length === 0 ? (
              <Text className="text-sm text-muted-foreground py-1">A trip, a house, a wedding: start one and each of you adds your part.</Text>
            ) : (
              goals.map((g) => (
                <Pressable key={g.id} onPress={() => router.push({ pathname: "/together/goal", params: { id: g.id } })} className="py-2">
                  <View className="flex-row justify-between">
                    <Text className="text-sm text-foreground">{g.name}</Text>
                    <Text className="text-xs text-muted-foreground">
                      {formatAmount(g.total)} of {formatAmount(g.target)}
                    </Text>
                  </View>
                  <View className="flex-row h-1.5 rounded-full overflow-hidden mt-1" style={{ backgroundColor: theme.alpha("primary", 0.1) }}>
                    {g.parts.map((p) => (
                      <View key={p.member.id} style={{ width: `${g.target > 0 ? Math.min(100, (p.amount / g.target) * 100) : 0}%`, backgroundColor: p.member.colour ?? theme.primary }} />
                    ))}
                  </View>
                  {g.perMonthNeeded ? (
                    <Text className="text-xs text-muted-foreground mt-1">{formatAmount(g.perMonthNeeded)} a month together to make it by {g.by}</Text>
                  ) : null}
                </Pressable>
              ))
            )}
          </Card>
          )}

          {/* Nothing agreed yet: a small tile each, not a card of empty space. */}
          {(!budgetInUse || goals.length === 0) && (
            <View className="flex-row mb-3" style={{ gap: 12 }}>
              {!budgetInUse && (
                <StartTile icon="wallet-outline" title="Budget" sub="Agree one together" onPress={() => router.push("/together/budget")} />
              )}
              {goals.length === 0 && (
                <StartTile icon="flag-outline" title="Goals" sub="Save for one together" onPress={() => router.push("/together/goal")} />
              )}
            </View>
          )}

          {theirCount > 0 && (
            <Pressable onPress={() => router.push("/settings/household/categories")}>
              <Card className="mb-3">
                <View className="flex-row items-center">
                  <Ionicons name="pricetags-outline" size={18} color={theme.warning} />
                  <Text className="text-sm text-foreground flex-1 ml-2">
                    {theirCount} categor{theirCount === 1 ? "y" : "ies"} from your household you don&apos;t have. Map or create them.
                  </Text>
                  <Ionicons name="chevron-forward" size={16} color={theme.mutedForeground} />
                </View>
              </Card>
            </Pressable>
          )}

          {changes.length > 0 && (
            <Card className="mb-3">
              <Text className="text-label font-semibold uppercase tracking-wider text-muted-foreground">Changes to your expenses</Text>
              {changes.map((ch) => (
                <View key={ch.eventId} className="flex-row items-center mt-3" style={{ gap: 10 }}>
                  <View className="flex-1">
                    <Text className="text-body text-foreground">
                      <Text className="text-body font-semibold text-foreground">{ch.byName}</Text> changed {ch.fields.toLowerCase()}
                    </Text>
                    <Text className="text-meta text-muted-foreground">{ch.label ?? "A shared expense"} · {ago(ch.at)}</Text>
                  </View>
                  {ch.undone ? (
                    <Text className="text-meta text-muted-foreground">Undone</Text>
                  ) : (
                    <Button
                      title="Undo"
                      variant="outline"
                      onPress={async () => {
                        try {
                          toast((await undoHouseholdEdit(ch.eventId)) ? "Put back as it was" : "Nothing to undo: it was already put back, or the expense is gone");
                          await load();
                        } catch (e) {
                          toast(formatError("Undo", e), { tone: "danger" });
                        }
                      }}
                    />
                  )}
                </View>
              ))}
            </Card>
          )}
          <Text className="text-xs text-muted-foreground text-center mt-4">
            {h.last_sync_error
              ? h.last_sync_error === "offline"
                ? "Offline · it'll sync when you're back"
                : "Couldn't sync · pull down to try again"
              : `Synced ${ago(h.last_sync_at)}`}
          </Text>
        </View>
      </ScrollView>
    </ScreenContainer>
  );
}
