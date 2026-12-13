import { listLayout } from "@/components/motion/motion";
import Animated from "react-native-reanimated";
import { useState, useCallback, useEffect, useMemo, useRef } from "react";
import { SendSmsToDeveloperSheet } from "@/components/sms/SendSmsToDeveloperSheet";
import { View, FlatList, Pressable, BackHandler, Platform } from "react-native";
import { Stack, useFocusEffect, useRouter } from "expo-router";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Card, Chip, GroupHeading, ListToolbar, LoadingState, ScreenContainer, Segmented, Text, useToast } from "@/components/ui";
import { ResultRow, type RunRow } from "@/components/ai/LabResultRow";
import { addAiReadToCatchUp } from "@/services/ai/add-ai-read";
import { isAiReadingOn } from "@/services/ai/ai-reading";
import { getAiQueueState, runAiQueue } from "@/services/ai/reading-queue";
import { queueForAi, templateSourcesOf, type ScanMessage } from "@/services/sms/correct-reading";
import { CorrectReadingSheet, type CorrectReadingTarget } from "@/components/sms/CorrectReadingSheet";
import { useListTools } from "@/hooks/use-list-tools";
import type { ListField, ListSort } from "@/utils/list-tools";
import { useColorScheme } from "@/hooks/use-color-scheme";

import { DEFAULT_USER_ID } from "@/constants/app";
import {
  getScanRuns,
  getScanRunDetails,
  markScanDetailAdded,
  type ScanRunRow,
  type ScanSource,
  type ScanDetailRow,
  type ScanDetailCategory,
} from "@/services/sms";
import { listRules } from "@/services/smart-rules";
import { getEmailMessagesByIds, isRefusedForGood, type EmailMessageRow } from "@/services/email/store";
import { formatAmount } from "@/utils/format";
import { formatDate } from "@/utils/date";
import { isoDate } from "@/utils/local-date";
import { useTheme } from "@/hooks/use-theme";
import { tint } from "@/constants/brand";

type ViewMode = "list" | "drilldown" | "category";
type SourceFilter = "all" | ScanSource;

const SOURCE_OPTIONS: { value: SourceFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "sms", label: "SMS" },
  { value: "ai", label: "AI" },
];
const EMAIL_OPTION: { value: SourceFilter; label: string } = { value: "email", label: "Email" };

const SMS_CATEGORIES: ScanDetailCategory[] = ["hardcoded", "template", "filtered", "unrecognized", "skipped"];
const AI_CATEGORIES: ScanDetailCategory[] = ["ai_transaction", "ai_not_money", "ai_ignored", "ai_rejected", "ai_error"];
const EMAIL_CATEGORIES: ScanDetailCategory[] = [
  "email_matched",
  "email_suggested",
  "email_missing",
  "email_waiting",
  "email_needs_look",
  "email_statement",
  "email_couldnt_read",
  "email_handled",
  "email_ignored",
  "email_error",
];
const isAiCategory = (c: string) => c.startsWith("ai_");
const isEmailCategory = (c: string) => c.startsWith("email_");

/** created_at is SQLite UTC ("YYYY-MM-DD HH:MM:SS"). The T form parses reliably on Hermes. */
function runCreatedAt(createdAt: string): Date {
  return new Date(createdAt.replace(" ", "T") + "Z");
}

/** Messages per category. SMS runs keep their counts on the run; AI runs count their details. */
function countsOf(run: ScanRunRow): Record<ScanDetailCategory, number> {
  const c = run.category_counts ?? {};
  return {
    hardcoded: run.hardcoded_match_count,
    template: run.template_match_count,
    filtered: run.filtered_count,
    unrecognized: run.unrecognized_count,
    skipped: run.skipped_count,
    ai_transaction: c.ai_transaction ?? 0,
    ai_not_money: c.ai_not_money ?? 0,
    ai_ignored: c.ai_ignored ?? 0,
    ai_rejected: c.ai_rejected ?? 0,
    ai_error: c.ai_error ?? 0,
    email_matched: c.email_matched ?? 0,
    email_suggested: c.email_suggested ?? 0,
    email_missing: c.email_missing ?? 0,
    email_waiting: c.email_waiting ?? 0,
    email_needs_look: c.email_needs_look ?? 0,
    email_statement: c.email_statement ?? 0,
    email_couldnt_read: c.email_couldnt_read ?? 0,
    email_handled: c.email_handled ?? 0,
    email_ignored: c.email_ignored ?? 0,
    email_error: c.email_error ?? 0,
  };
}

/** A saved AI reading, in the shape its result row (components/ai/LabResultRow.tsx) draws. */
function aiRowOf(d: ScanDetailRow): RunRow {
  let outcome: RunRow["outcome"];
  try {
    outcome = d.ai_result ? JSON.parse(d.ai_result) : undefined;
  } catch {
    outcome = undefined;
  }
  return {
    id: d.message_ref ?? d.id,
    sender: d.sms_address ?? "",
    body: d.sms_body_preview ?? "",
    date: d.sms_date ?? undefined,
    outcome: outcome ?? undefined,
    ms: d.ai_ms ?? undefined,
    error: d.category === "ai_error" ? (d.filter_reason ?? "No answer") : undefined,
    added: d.added_expense_id || d.added_note ? { expenseId: d.added_expense_id, note: d.added_note } : undefined,
  };
}

const secs = (ms: number) => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);

const SCAN_FIELDS: ListField<ScanDetailRow>[] = [
  { id: "sender", label: "Sender", keyOf: (d) => d.sms_address, noneLabel: "No sender", filter: true, group: true, searchable: true },
  { id: "merchant", label: "Merchant", keyOf: (d) => d.parsed_merchant?.trim(), noneLabel: "No merchant", filter: true, group: true, searchable: true },
  { id: "type", label: "Transaction type", keyOf: (d) => d.parsed_type, noneLabel: "No type", filter: true, group: true },
];
const SCAN_SORTS: ListSort<ScanDetailRow>[] = [
  { id: "logged", label: "As logged" },
  { id: "newest", label: "Newest first", compare: (a, b) => (b.sms_date ?? 0) - (a.sms_date ?? 0) },
  { id: "oldest", label: "Oldest first", compare: (a, b) => (a.sms_date ?? 0) - (b.sms_date ?? 0) },
  { id: "amount", label: "Amount (highest first)", compare: (a, b) => (b.parsed_amount ?? 0) - (a.parsed_amount ?? 0) },
];
const SCAN_SEARCH = (d: ScanDetailRow) => ({
  texts: [d.sms_body_preview, d.sms_address, d.parsed_merchant],
  amounts: d.parsed_amount != null ? [d.parsed_amount] : [],
});
const SCAN_AMOUNT = (d: ScanDetailRow) => d.parsed_amount ?? 0;

const CATEGORY_META: Record<
  ScanDetailCategory,
  { label: string; icon: string; colorKey: "success" | "warning" | "danger" | "info" }
> = {
  hardcoded: { label: "Bank Pattern Matches", icon: "shield-checkmark-outline", colorKey: "success" },
  template: { label: "Template Matches", icon: "construct-outline", colorKey: "info" },
  filtered: { label: "Filtered Out", icon: "funnel-outline", colorKey: "warning" },
  unrecognized: { label: "Unrecognized", icon: "help-circle-outline", colorKey: "danger" },
  skipped: { label: "Skipped (OTP, etc.)", icon: "close-circle-outline", colorKey: "danger" },
  ai_transaction: { label: "Money messages", icon: "checkmark-circle-outline", colorKey: "success" },
  ai_not_money: { label: "Not money", icon: "remove-circle-outline", colorKey: "info" },
  ai_ignored: { label: "On ignored accounts", icon: "eye-off-outline", colorKey: "warning" },
  ai_rejected: { label: "Couldn't use the reading", icon: "alert-circle-outline", colorKey: "warning" },
  ai_error: { label: "No answer", icon: "close-circle-outline", colorKey: "danger" },
  // Email checks (docs/EMAIL_IMAP_PROPOSAL.md section 12).
  email_matched: { label: "In Arth", icon: "checkmark-circle-outline", colorKey: "success" },
  email_suggested: { label: "Details to add", icon: "create-outline", colorKey: "info" },
  email_missing: { label: "Missing from Arth", icon: "add-circle-outline", colorKey: "warning" },
  email_waiting: { label: "Waiting", icon: "hourglass-outline", colorKey: "info" },
  email_needs_look: { label: "Needs a look", icon: "eye-outline", colorKey: "warning" },
  email_statement: { label: "Statements", icon: "document-text-outline", colorKey: "info" },
  email_couldnt_read: { label: "Couldn't read", icon: "help-circle-outline", colorKey: "danger" },
  email_handled: { label: "Already handled", icon: "checkmark-done-outline", colorKey: "success" },
  email_ignored: { label: "Ignored", icon: "eye-off-outline", colorKey: "warning" },
  email_error: { label: "Error", icon: "close-circle-outline", colorKey: "danger" },
};

export default function SmsScanRunsScreen() {
  const router = useRouter();
  const { colors } = useColorScheme();
  const theme = useTheme();

  const [loading, setLoading] = useState(true);
  const [runs, setRuns] = useState<ScanRunRow[]>([]);
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>("all");
  const shownRuns = useMemo(() => (sourceFilter === "all" ? runs : runs.filter((r) => r.source === sourceFilter)), [runs, sourceFilter]);
  const hasAiRuns = runs.some((r) => r.source === "ai");
  const hasEmailRuns = runs.some((r) => r.source === "email");
  const sourceOptions = useMemo(() => (hasEmailRuns ? [...SOURCE_OPTIONS.slice(0, 2), EMAIL_OPTION, SOURCE_OPTIONS[2]] : SOURCE_OPTIONS), [hasEmailRuns]);
  const [emailRows, setEmailRows] = useState<Map<string, EmailMessageRow>>(new Map());
  const toast = useToast();
  const [openAiId, setOpenAiId] = useState<string | null>(null);
  const [addingId, setAddingId] = useState<string | null>(null);

  const [viewMode, setViewMode] = useState<ViewMode>("list");
  const [selectedRun, setSelectedRun] = useState<ScanRunRow | null>(null);
  const [details, setDetails] = useState<ScanDetailRow[]>([]);
  const [detailsLoading, setDetailsLoading] = useState(false);
  const [selectedCategory, setSelectedCategory] = useState<ScanDetailCategory | null>(null);
  const [reportSms, setReportSms] = useState<{ body: string; address: string } | null>(null);
  const [ruleNameMap, setRuleNameMap] = useState<Record<string, string>>({});
  const [templateSources, setTemplateSources] = useState<Record<string, "user" | "system">>({});
  const [correcting, setCorrecting] = useState<CorrectReadingTarget | null>(null);
  const [aiReadingId, setAiReadingId] = useState<string | null>(null);
  const openRunRef = useRef<string | null>(null);
  const categoryDetails = useMemo(() => details.filter((d) => d.category === selectedCategory), [details, selectedCategory]);
  const tools = useListTools<ScanDetailRow>({
    screen: "sms_scan_details",
    noun: { one: "message", many: "messages" },
    rows: categoryDetails,
    fields: SCAN_FIELDS,
    sorts: SCAN_SORTS,
    searchPlaceholder: "Search SMS, sender, merchant",
    search: SCAN_SEARCH,
    amountOf: SCAN_AMOUNT,
  });

  useEffect(() => {
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      if (viewMode !== "list") {
        handleBack();
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [viewMode]);

  useFocusEffect(
    useCallback(() => {
      loadRuns();
    }, []),
  );

  async function loadRuns() {
    setLoading(true);
    const rows = await getScanRuns(DEFAULT_USER_ID);
    setRuns(rows);
    setLoading(false);
  }

  async function openDrilldown(run: ScanRunRow) {
    openRunRef.current = run.id;
    setTemplateSources({});
    setSelectedRun(run);
    setViewMode("drilldown");
    setDetailsLoading(true);
    const [d, rules] = await Promise.all([getScanRunDetails(run.id), listRules()]);
    setDetails(d);
    if (run.source === "email") {
      const ids = d.map((x) => x.message_ref).filter((x): x is string => !!x);
      const rows = await getEmailMessagesByIds(ids).catch(() => new Map<string, EmailMessageRow>());
      if (openRunRef.current === run.id) setEmailRows(rows);
    }
    const templateIds = d.map((x) => x.matched_template_id).filter((x): x is string => !!x);
    const sources = await templateSourcesOf(templateIds).catch(() => ({}));
    // Another run opened meanwhile: its labels, not these.
    if (openRunRef.current === run.id) setTemplateSources(sources);
    const nameMap: Record<string, string> = {};
    for (const r of rules) nameMap[r.id] = r.name;
    setRuleNameMap(nameMap);
    setDetailsLoading(false);
  }

  function openCategory(cat: ScanDetailCategory) {
    setSelectedCategory(cat);
    setViewMode("category");
  }

  // "Add to Catch Up" on an AI reading, from the history.
  async function addAiDetail(d: ScanDetailRow) {
    const row = aiRowOf(d);
    if (row.outcome?.kind !== "transaction" || row.date == null || !selectedRun) return;
    setAddingId(d.id);
    let added: { expenseId: string | null; note: string | null };
    try {
      const res = await addAiReadToCatchUp(row.id, row.outcome.result, row.body, row.sender, row.date);
      added = {
        expenseId: res.expenseId,
        note: res.expenseId
          ? null
          : res.error
            ? `Couldn't add it: ${res.error}`
            : "Arth didn't add it: it already has this transaction, or the account is ignored or before your start date",
      };
    } catch (e) {
      added = { expenseId: null, note: `Couldn't add it: ${e instanceof Error ? e.message : String(e)}` };
    }
    await markScanDetailAdded(selectedRun.id, row.id, added).catch(() => {});
    setDetails((all) => all.map((x) => (x.id === d.id ? { ...x, added_expense_id: added.expenseId, added_note: added.note } : x)));
    setAddingId(null);
    toast(added.expenseId ? "Added to Catch Up" : "Not added", added.expenseId ? { actionLabel: "Open", onAction: () => router.push("/expense/catch-up") } : undefined);
  }

  // A message from a scan, as the correction tools need it.
  function messageOf(d: ScanDetailRow): ScanMessage | null {
    if (!d.sms_body_preview || d.sms_date == null) return null;
    return { pendingSmsId: d.pending_sms_id, body: d.sms_body_preview, address: d.sms_address, smsDate: d.sms_date };
  }

  // "Let the AI read it": this one message, now.
  async function readWithAi(d: ScanDetailRow) {
    const m = messageOf(d);
    if (!m) return;
    setAiReadingId(d.id);
    try {
      const q = await queueForAi(m);
      if (q.already) {
        const id = q.expenseId;
        if (id) toast("This message is already a transaction", { actionLabel: "Open", onAction: () => router.push(`/expense/${id}`) });
        else toast("Arth already recorded this one (as a transfer, a bounce or a reminder)");
        return;
      }
      // A run already going didn't load this message: let it finish, then read this one.
      while (getAiQueueState().running) await runAiQueue();
      const r = await runAiQueue({ ids: [q.id], label: "From Scan history", jobs: false });
      if (r.unavailable && r.unavailable !== "available") toast("On-device AI isn't ready on this phone");
      else if (r.added > 0) toast("The AI read it: added to Catch Up", { actionLabel: "Open", onAction: () => router.push("/expense/catch-up") });
      else if (r.notMoney > 0) toast("The AI says it isn't a transaction. Correct it yourself if it is.");
      else toast("The AI couldn't read it. Correct it yourself.");
    } catch {
      toast("Couldn't hand it to the AI. Try again.");
    } finally {
      setAiReadingId(null);
    }
  }

  function handleBack() {
    if (viewMode === "category") {
      setViewMode("drilldown");
      setSelectedCategory(null);
      tools.reset();
    } else if (viewMode === "drilldown") {
      setViewMode("list");
      setSelectedRun(null);
      setDetails([]);
      tools.reset();
    } else {
      router.back();
    }
  }

  // ─── List View ───

  function renderRunCard({ item }: { item: ScanRunRow }) {
    if (item.source === "ai") return renderAiRunCard(item);
    if (item.source === "email") return renderEmailRunCard(item);
    const accountLabel = item.account_ids
      ? `${JSON.parse(item.account_ids).length} account${JSON.parse(item.account_ids).length > 1 ? "s" : ""}`
      : "All accounts";
    const dateLabel = item.start_date
      ? `${formatDate(item.start_date)} → ${item.end_date ? formatDate(item.end_date) : "Today"}`
      : "Since last check";
    const createdAt = runCreatedAt(item.created_at);
    const timeStr = createdAt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    // created_at is UTC (datetime('now')): take the day from the local Date, like the time.
    const dateStr = formatDate(isoDate(createdAt));

    const totalExpenses = item.expense_created_count + item.credit_created_count;

    return (
      <Pressable onPress={() => openDrilldown(item)} className="mb-3">
        <Card>
          <View className="flex-row items-center justify-between mb-2">
            <View className="flex-row items-center flex-1 mr-2">
              <View
                className="w-7 h-7 rounded-full items-center justify-center mr-2"
                style={{ backgroundColor: theme.alpha("primary", 0.09) }}
              >
                <Ionicons
                  name={item.is_manual ? "scan-outline" : "time-outline"}
                  size={14}
                  color={theme.primary}
                />
              </View>
              <Text className="text-body font-semibold text-foreground">
                {item.is_manual ? "Manual scan" : "Auto scan"}
              </Text>
              {(hasAiRuns || hasEmailRuns) && <Chip variant="status" tone="neutral" label="SMS" className="ml-1.5" />}
            </View>
            {/* What came of it, at a glance (board "Scan history") */}
            {totalExpenses > 0 ? (
              <View className="rounded-pill px-2 justify-center" style={{ height: 22, backgroundColor: theme.alpha("success", 0.1) }}>
                <Text className="text-label font-semibold" style={{ color: theme.success }}>{totalExpenses} new</Text>
              </View>
            ) : (
              <Text className="text-label text-muted-foreground">Nothing new</Text>
            )}
          </View>

          <View className="flex-row items-center mb-2">
            <Text className="text-label text-faint-foreground flex-1" numberOfLines={2}>
              {dateStr} · {timeStr} · {dateLabel} · {accountLabel}
            </Text>
          </View>

          {/* Funnel summary */}
          <View className="flex-row flex-wrap items-center">
            <FunnelPill label={`${item.sms_read_count} read`} />
            <FunnelArrow />
            <FunnelPill
              label={`${item.hardcoded_match_count + item.template_match_count} parsed`}
              colorKey="success"
            />
            {item.filtered_count > 0 && (
              <>
                <FunnelArrow />
                <FunnelPill label={`${item.filtered_count} filtered`} colorKey="warning" />
              </>
            )}
            <FunnelArrow />
            <FunnelPill
              label={`${totalExpenses} created`}
              colorKey={totalExpenses > 0 ? "success" : undefined}
            />
          </View>

          {item.error && (
            <Text className="text-label text-danger mt-1">{item.error}</Text>
          )}
        </Card>
      </Pressable>
    );
  }

  function renderAiRunCard(item: ScanRunRow) {
    const counts = countsOf(item);
    const createdAt = runCreatedAt(item.created_at);
    const timeStr = createdAt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    // created_at is UTC (datetime('now')): take the day from the local Date, like the time.
    const dateStr = formatDate(isoDate(createdAt));
    return (
      <Pressable onPress={() => openDrilldown(item)} className="mb-3" accessibilityRole="button">
        <Card>
          <View className="flex-row items-center justify-between mb-2">
            <View className="flex-row items-center flex-1">
              <View className="w-7 h-7 rounded-full items-center justify-center mr-2" style={{ backgroundColor: theme.alpha("primary", 0.09) }}>
                <Ionicons name="sparkles-outline" size={14} color={theme.primary} />
              </View>
              <Text className="text-body font-semibold text-foreground">AI scan</Text>
              <Chip variant="status" tone="primary" label="AI" className="ml-1.5" />
            </View>
            {item.added_count > 0 ? (
              <View className="rounded-pill px-2 justify-center" style={{ height: 22, backgroundColor: theme.alpha("success", 0.1) }}>
                <Text className="text-label font-semibold" style={{ color: theme.success }}>{item.added_count} added</Text>
              </View>
            ) : null}
          </View>
          <Text className="text-label text-faint-foreground mb-2" numberOfLines={2}>
            {dateStr} · {timeStr}{item.label ? ` · ${item.label}` : ""}
          </Text>
          <View className="flex-row flex-wrap items-center">
            <FunnelPill label={`${item.sms_read_count} read`} />
            <FunnelArrow />
            <FunnelPill label={`${counts.ai_transaction} money`} colorKey={counts.ai_transaction > 0 ? "success" : undefined} />
            <FunnelArrow />
            <FunnelPill label={`${item.added_count} added`} colorKey={item.added_count > 0 ? "success" : undefined} />
            {counts.ai_error > 0 && (
              <>
                <Text className="text-label text-faint-foreground mx-1">·</Text>
                <FunnelPill label={`${counts.ai_error} no answer`} colorKey="danger" />
              </>
            )}
          </View>
          {item.error && <Text className="text-label text-warning mt-1">{item.error}</Text>}
        </Card>
      </Pressable>
    );
  }

  // An email check: "14 read · 11 in Arth · 2 to review · 1 couldn't read" (section 12).
  function renderEmailRunCard(item: ScanRunRow) {
    const counts = countsOf(item);
    const createdAt = runCreatedAt(item.created_at);
    const timeStr = createdAt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    const dateStr = formatDate(isoDate(createdAt));
    const inArth = counts.email_matched + counts.email_suggested;
    return (
      <Pressable onPress={() => openDrilldown(item)} className="mb-3" accessibilityRole="button">
        <Card>
          <View className="flex-row items-center justify-between mb-2">
            <View className="flex-row items-center flex-1">
              <View className="w-7 h-7 rounded-full items-center justify-center mr-2" style={{ backgroundColor: theme.alpha("primary", 0.09) }}>
                <Ionicons name="mail-outline" size={14} color={theme.primary} />
              </View>
              <Text className="text-body font-semibold text-foreground">{item.is_manual ? "Email check" : "Auto email check"}</Text>
              <Chip variant="status" tone="primary" label="Email" className="ml-1.5" />
            </View>
            {counts.email_missing > 0 ? (
              <View className="rounded-pill px-2 justify-center" style={{ height: 22, backgroundColor: theme.alpha("warning", 0.1) }}>
                <Text className="text-label font-semibold" style={{ color: theme.warning }}>{counts.email_missing} to review</Text>
              </View>
            ) : null}
          </View>
          <Text className="text-label text-faint-foreground mb-2" numberOfLines={2}>
            {dateStr} · {timeStr}
          </Text>
          <View className="flex-row flex-wrap items-center" style={{ gap: 4 }}>
            <FunnelPill label={`${item.sms_read_count} read`} />
            {inArth > 0 && <FunnelPill label={`${inArth} in Arth`} colorKey="success" />}
            {counts.email_suggested > 0 && <FunnelPill label={`${counts.email_suggested} with details`} />}
            {counts.email_statement > 0 && <FunnelPill label={`${counts.email_statement} statement${counts.email_statement === 1 ? "" : "s"}`} />}
            {counts.email_needs_look > 0 && <FunnelPill label={`${counts.email_needs_look} need a look`} colorKey="warning" />}
            {counts.email_couldnt_read > 0 && <FunnelPill label={`${counts.email_couldnt_read} couldn't read`} colorKey="danger" />}
          </View>
          {item.error && <Text className="text-label text-danger mt-1">{item.error}</Text>}
        </Card>
      </Pressable>
    );
  }

  // ─── Drilldown View ───

  function renderDrilldown() {
    if (!selectedRun) return null;

    const ai = selectedRun.source === "ai";
    const email = selectedRun.source === "email";
    const categories = ai ? AI_CATEGORIES : email ? EMAIL_CATEGORIES : SMS_CATEGORIES;
    const counts = countsOf(selectedRun);

    const filterReasons = details
      .filter((d) => d.category === "filtered")
      .reduce<Record<string, number>>((acc, d) => {
        const reason = d.filter_reason ?? "unknown";
        acc[reason] = (acc[reason] ?? 0) + 1;
        return acc;
      }, {});

    return (
      <View className="flex-1 px-4">
        {/* Header summary */}
        <Card className="mb-3">
          <Text className="text-label font-semibold text-faint-foreground uppercase tracking-wider mb-2">
            Pipeline Summary
          </Text>
          <View className="flex-row items-center flex-wrap">
            <Text className="text-title font-bold text-foreground mr-2">
              {selectedRun.sms_read_count}
            </Text>
            <Text className="text-meta text-muted-foreground">
              {ai ? "messages read by on-device AI" : email ? "emails read" : "SMS read"}
            </Text>
          </View>
          {ai && selectedRun.label ? <Text className="text-label text-faint-foreground mt-0.5">{selectedRun.label}</Text> : null}
          {email ? (
            <View className="mt-2 flex-row flex-wrap">
              <MiniStat label="In Arth" value={counts.email_matched + counts.email_suggested} color={theme.success} />
              <MiniStat label="To review" value={counts.email_missing} color={theme.warning} />
              <MiniStat label="Statements" value={counts.email_statement} color={theme.primary} />
            </View>
          ) : ai ? (
            <View className="mt-2 flex-row flex-wrap">
              <MiniStat label="Money" value={counts.ai_transaction} color={theme.success} />
              <MiniStat label="Not money" value={counts.ai_not_money} color={theme.mutedForeground} />
              <MiniStat label="Added" value={details.filter((d) => d.added_expense_id).length} color={theme.primary} />
            </View>
          ) : (
          <View className="mt-2 flex-row flex-wrap">
            <MiniStat
              label="Parsed"
              value={selectedRun.hardcoded_match_count + selectedRun.template_match_count}
              color={theme.success}
            />
            <MiniStat
              label="Filtered"
              value={selectedRun.filtered_count}
              color={theme.warning}
            />
            <MiniStat
              label="Created"
              value={selectedRun.expense_created_count + selectedRun.credit_created_count}
              color={theme.primary}
            />
          </View>
          )}
          {selectedRun.duration_ms != null && (
            <Text className="text-label text-faint-foreground mt-2">
              Completed in {secs(selectedRun.duration_ms)}
            </Text>
          )}
          {(ai || email) && selectedRun.error ? <Text className="text-label text-warning mt-1">{selectedRun.error}</Text> : null}
        </Card>

        {/* Category cards */}
        {detailsLoading ? (
          <LoadingState rows={3} />
        ) : (
          <FlatList
            initialNumToRender={12}
            maxToRenderPerBatch={10}
            windowSize={7}
            data={categories.filter((c) => counts[c] > 0)}
            keyExtractor={(item) => item}
            renderItem={({ item: cat }) => {
              const meta = CATEGORY_META[cat];
              const count = counts[cat];
              const catColor =
                meta.colorKey === "info" ? theme.primary : theme[meta.colorKey];

              return (
                <Pressable
                  onPress={() => openCategory(cat)}
                  className="mb-2"
                >
                  <Card>
                    <View className="flex-row items-center">
                      <View
                        className="w-8 h-8 rounded-full items-center justify-center mr-3"
                        style={{ backgroundColor: tint(catColor, 0.09) }}
                      >
                        <Ionicons name={meta.icon as any} size={16} color={catColor} />
                      </View>
                      <View className="flex-1">
                        <Text className="text-body font-semibold text-foreground">
                          {meta.label} ({count})
                        </Text>
                        {cat === "filtered" && Object.keys(filterReasons).length > 0 && (
                          <View className="mt-1">
                            {Object.entries(filterReasons).map(([reason, cnt]) => (
                              <Text
                                key={reason}
                                className="text-label text-faint-foreground"
                              >
                                • {cnt} - {formatFilterReason(reason)}
                              </Text>
                            ))}
                          </View>
                        )}
                      </View>
                      <Ionicons name="chevron-forward" size={16} color={theme.mutedForeground} />
                    </View>
                  </Card>
                </Pressable>
              );
            }}
            ListEmptyComponent={
              <View className="items-center py-8">
                <Text className="text-meta text-muted-foreground">
                  {ai ? "No messages were read in this run" : email ? "No new emails in this check" : "No SMS in this scan"}
                </Text>
              </View>
            }
            showsVerticalScrollIndicator={false}
            contentContainerStyle={{ paddingBottom: 32 }}
          />
        )}
      </View>
    );
  }

  // ─── Category Detail View ───

  function renderCategoryDetail() {
    if (!selectedCategory) return null;

    const meta = CATEGORY_META[selectedCategory];
    const filtered = tools.rows;
    const narrowed = tools.narrowed;

    return (
      <View className="flex-1 px-4">
        <View className="flex-row items-center mb-2">
          <View
            className="w-8 h-8 rounded-full items-center justify-center mr-2"
            style={{
              backgroundColor: theme.alpha(
                meta.colorKey === "info" ? "primary" : meta.colorKey,
                0.09,
              ),
            }}
          >
            <Ionicons
              name={meta.icon as any}
              size={16}
              color={
                meta.colorKey === "info" ? theme.primary : theme[meta.colorKey]
              }
            />
          </View>
          <Text className="text-body font-bold text-foreground">
            {meta.label} ({filtered.length}{narrowed ? ` of ${categoryDetails.length}` : ""})
          </Text>
        </View>

        <ListToolbar {...tools.toolbar} inset={false} />
        {tools.filterSheet}

        <Animated.FlatList
        itemLayoutAnimation={listLayout()}
          initialNumToRender={12}
          maxToRenderPerBatch={10}
          windowSize={7}
          data={tools.grouped}
          keyExtractor={(row) => (row.type === "heading" ? `heading-${row.key}` : row.item.id)}
          renderItem={({ item: row }) =>
            row.type === "heading" ? (
              <GroupHeading label={row.label} count={row.count} total={row.total} signed={false} inset={false} open={row.open} onToggle={row.onToggle} noun={row.noun} />
            ) : isEmailCategory(row.item.category) ? (
              <EmailDetailCard detail={row.item} />
            ) : isAiCategory(row.item.category) ? (
              <AiDetailCard detail={row.item} />
            ) : (
              <SmsDetailCard detail={row.item} ruleNameMap={ruleNameMap} />
            )
          }
          ListEmptyComponent={
            <View className="items-center py-8">
              <Text className="text-meta text-muted-foreground">
                {narrowed ? "No SMS matching your search" : "No details recorded for this category"}
              </Text>
            </View>
          }
          showsVerticalScrollIndicator={false}
          contentContainerStyle={{ paddingBottom: 32 }}
          keyboardShouldPersistTaps="handled"
        />
      </View>
    );
  }

  function SmsDetailCard({ detail, ruleNameMap }: { detail: ScanDetailRow; ruleNameMap: Record<string, string> }) {
    const dateStr = detail.sms_date
      ? new Date(detail.sms_date).toLocaleString([], {
          month: "short",
          day: "numeric",
          hour: "2-digit",
          minute: "2-digit",
        })
      : null;

    const hasParsedData = detail.parsed_amount != null || detail.parsed_merchant || detail.parsed_type;

    return (
      <View className="mb-2">
        <Card>
          {/* Sender + date header */}
          {(detail.sms_address || dateStr) && (
            <View className="flex-row items-center justify-between mb-1.5">
              {detail.sms_address && (
                <Text className="text-label font-semibold text-muted-foreground uppercase tracking-wider">
                  {detail.sms_address}
                </Text>
              )}
              {dateStr && (
                <Text className="text-label text-faint-foreground">
                  {dateStr}
                </Text>
              )}
            </View>
          )}

          {/* Full raw SMS body */}
          <View className="bg-background rounded-control p-2.5 mb-2">
            <Text className="text-label text-foreground leading-[18px]" selectable>
              {detail.sms_body_preview ?? "No SMS body available"}
            </Text>
          </View>

          {/* Parsed fields table */}
          {hasParsedData && (
            <View className="border-t border-border pt-2">
              <Text className="text-label font-semibold text-faint-foreground uppercase tracking-wider mb-1.5">
                Parsed Values
              </Text>
              {detail.parsed_amount != null && (
                <ParsedRow label="Amount" value={formatAmount(detail.parsed_amount)} />
              )}
              {detail.parsed_merchant && (
                <ParsedRow label="Merchant" value={detail.parsed_merchant} />
              )}
              {detail.parsed_type && (
                <ParsedRow label="Type" value={detail.parsed_type} />
              )}
              {detail.matched_template_id && (
                <ParsedRow
                  label="Read by"
                  value={
                    templateSources[detail.matched_template_id] === "user"
                      ? "Your template"
                      : templateSources[detail.matched_template_id] === "system"
                        ? "Built-in template"
                        : "Template"
                  }
                  isAccent
                />
              )}
              {detail.category === "hardcoded" && <ParsedRow label="Read by" value="Built-in bank pattern" isAccent />}
              {detail.filter_reason && (
                <ParsedRow label="Filter" value={formatFilterReason(detail.filter_reason)} isWarning />
              )}
            </View>
          )}

          {/* Rules applied */}
          {detail.applied_rule_ids && (() => {
            let ruleIds: string[] = [];
            try { ruleIds = JSON.parse(detail.applied_rule_ids); } catch {}
            if (ruleIds.length === 0) return null;
            return (
              <View className="border-t border-border pt-2 mt-1">
                <Text className="text-label font-semibold text-faint-foreground uppercase tracking-wider mb-1.5">
                  Rules Applied
                </Text>
                {ruleIds.map((id) => (
                  <View key={id} className="flex-row items-center py-0.5">
                    <Ionicons name="sparkles" size={10} color={theme.primary} style={{ marginRight: 4 }} />
                    <Text className="text-label font-medium" style={{ color: theme.primary }}>
                      {ruleNameMap[id] ?? id}
                    </Text>
                  </View>
                ))}
              </View>
            );
          })()}

          {/* Read wrongly, or not at all: correct it and add it to Catch Up, or let the AI read it. */}
          {detail.category !== "filtered" && messageOf(detail) && (
            <View className="mt-2 pt-2 border-t border-border">
              <Pressable
                onPress={() =>
                  setCorrecting({
                    message: messageOf(detail)!,
                    amount: detail.parsed_amount,
                    merchant: detail.parsed_merchant,
                    type: detail.parsed_type,
                  })
                }
                className="flex-row items-center py-1.5"
                accessibilityRole="button"
              >
                <Ionicons name="create-outline" size={14} color={theme.primary} />
                <Text className="text-label font-medium ml-1" style={{ color: theme.primary }}>
                  {detail.category === "unrecognized" || detail.category === "skipped" ? "Add it to Catch Up yourself" : "Not right? Correct it and add to Catch Up"}
                </Text>
              </Pressable>
              {isAiReadingOn() && Platform.OS === "android" && (
                <Pressable
                  onPress={() => void readWithAi(detail)}
                  disabled={aiReadingId != null}
                  className="flex-row items-center py-1.5"
                  accessibilityRole="button"
                >
                  <Ionicons name="sparkles-outline" size={14} color={theme.primary} />
                  <Text className="text-label font-medium ml-1" style={{ color: theme.primary }}>
                    {aiReadingId === detail.id ? "The AI is reading it…" : "Let the AI read it"}
                  </Text>
                </Pressable>
              )}
            </View>
          )}

          {/* Teach action for unrecognized */}
          {detail.category === "unrecognized" && detail.sms_body_preview && (
            <Pressable
              onPress={() => {
                router.push({
                  pathname: "/settings/sms-templates/new",
                  params: {
                    prefilledBody: detail.sms_body_preview!,
                    senderAddress: detail.sms_address ?? undefined,
                  },
                });
              }}
              className="flex-row items-center mt-2 pt-2 border-t border-border"
            >
              <Ionicons name="add-circle-outline" size={14} color={theme.primary} />
              <Text className="text-label font-medium ml-1" style={{ color: theme.primary }}>
                Teach this format
              </Text>
            </Pressable>
          )}
          {detail.category === "unrecognized" && detail.sms_body_preview && (
            <Pressable
              onPress={() => setReportSms({ body: detail.sms_body_preview!, address: detail.sms_address ?? "" })}
              className="flex-row items-center mt-2"
              accessibilityRole="button"
            >
              <Ionicons name="mail-outline" size={14} color={theme.mutedForeground} />
              <Text className="text-label font-medium ml-1 text-muted-foreground">Send to developer</Text>
            </Pressable>
          )}
        </Card>
      </View>
    );
  }

  // An AI reading, drawn by its own result row.
  function AiDetailCard({ detail }: { detail: ScanDetailRow }) {
    const row = aiRowOf(detail);
    const open = openAiId === detail.id;
    const canTeach = detail.category === "ai_transaction" && !!detail.sms_body_preview;
    return (
      <View className="mb-2">
        <Card className="py-0">
          <ResultRow
            row={row}
            open={open}
            onToggle={() => setOpenAiId(open ? null : detail.id)}
            last
            onAdd={row.date != null ? () => void addAiDetail(detail) : undefined}
            adding={addingId === detail.id}
            onOpenCatchUp={() => router.push("/expense/catch-up")}
          />
          {canTeach && open ? (
            // Only the AI understood this one: a template makes every scan read it.
            <Pressable
              onPress={() =>
                router.push({
                  pathname: "/settings/sms-templates/new",
                  params: { prefilledBody: detail.sms_body_preview!, senderAddress: detail.sms_address ?? undefined },
                })
              }
              className="flex-row items-center py-3 border-t border-border"
              accessibilityRole="button"
            >
              <Ionicons name="add-circle-outline" size={14} color={theme.primary} />
              <Text className="text-label font-medium ml-1" style={{ color: theme.primary }}>
                Teach this format, so every scan reads it
              </Text>
            </Pressable>
          ) : null}
        </Card>
      </View>
    );
  }

  // One email: what was read, which reader, and what came of it.
  function EmailDetailCard({ detail }: { detail: ScanDetailRow }) {
    const e = detail.message_ref ? emailRows.get(detail.message_ref) : undefined;
    const dateStr = detail.sms_date ? new Date(detail.sms_date).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : null;
    const expenseId = e?.created_expense_id ?? e?.matched_expense_id ?? null;
    return (
      <View className="mb-2">
        <Card>
          <View className="flex-row items-center justify-between mb-1">
            <Text className="text-label font-semibold text-muted-foreground flex-1 mr-2" numberOfLines={1}>
              {detail.sms_address ?? "Unknown sender"}
            </Text>
            {dateStr && <Text className="text-label text-faint-foreground">{dateStr}</Text>}
          </View>
          {e?.subject ? (
            <Text className="text-meta text-foreground mb-1.5" numberOfLines={2}>
              {e.subject}
            </Text>
          ) : null}
          {(detail.parsed_amount != null || e?.account_last4 || e?.reference_no || detail.parsed_merchant) && (
            <View className="border-t border-border pt-2">
              {detail.parsed_amount != null && (
                <ParsedRow label="Amount" value={`${formatAmount(detail.parsed_amount)}${detail.parsed_type ? ` · ${detail.parsed_type}` : ""}`} />
              )}
              {e?.account_last4 && <ParsedRow label="Account" value={`••${e.account_last4}`} />}
              {detail.parsed_merchant && <ParsedRow label="Merchant" value={detail.parsed_merchant} />}
              {e?.reference_no && <ParsedRow label="Reference" value={e.reference_no} />}
              {e?.reader && e.kind === "alert" && <ParsedRow label="Read by" value={e.reader === "pattern" ? "Pattern" : e.reader} isAccent />}
              {e?.attachment_name && <ParsedRow label="File" value={e.attachment_name} />}
              {e?.genuine === "arc_pass" && <ParsedRow label="Sender" value="Confirmed through forwarding" />}
            </View>
          )}
          {detail.filter_reason ? <Text className="text-label text-muted-foreground mt-1.5">{detail.filter_reason}</Text> : null}
          <View className="flex-row flex-wrap mt-1" style={{ gap: 12 }}>
            {expenseId && (
              <Pressable onPress={() => router.push(`/expense/${expenseId}`)} className="py-1.5" accessibilityRole="button">
                <Text className="text-label font-medium" style={{ color: theme.primary }}>Open the transaction</Text>
              </Pressable>
            )}
            {e?.recon_session_id && (
              <Pressable onPress={() => router.push(`/settings/reconciliation/${e.recon_session_id}`)} className="py-1.5" accessibilityRole="button">
                <Text className="text-label font-medium" style={{ color: theme.primary }}>Open the reconciliation</Text>
              </Pressable>
            )}
            {detail.category === "email_suggested" && (
              <Pressable onPress={() => router.push("/settings/email/details")} className="py-1.5" accessibilityRole="button">
                <Text className="text-label font-medium" style={{ color: theme.primary }}>Details from email</Text>
              </Pressable>
            )}
            {(e?.status === "needs_password" || e?.status === "needs_look" || (e?.kind === "statement" && e?.status === "couldnt_read" && !isRefusedForGood(e?.reason))) && (
              <Pressable onPress={() => router.push("/settings/email")} className="py-1.5" accessibilityRole="button">
                <Text className="text-label font-medium" style={{ color: theme.primary }}>Open Bank emails</Text>
              </Pressable>
            )}
            {detail.category === "email_handled" && expenseId == null && e?.kind === "alert" && (
              <Pressable onPress={() => router.push("/settings/recycle-bin")} className="py-1.5" accessibilityRole="button">
                <Text className="text-label font-medium" style={{ color: theme.primary }}>Open the recycle bin</Text>
              </Pressable>
            )}
          </View>
        </Card>
      </View>
    );
  }

  function ParsedRow({ label, value, isWarning, isAccent }: { label: string; value: string; isWarning?: boolean; isAccent?: boolean }) {
    const valueColor = isWarning
      ? theme.warning
      : isAccent
        ? theme.primary
        : undefined;
    return (
      <View className="flex-row items-center justify-between py-0.5">
        <Text className="text-label text-faint-foreground">{label}</Text>
        <Text
          className="text-label font-medium text-foreground"
          style={valueColor ? { color: valueColor } : undefined}
        >
          {value}
        </Text>
      </View>
    );
  }

  // ─── Shared Components ───

  function FunnelPill({
    label,
    colorKey,
  }: {
    label: string;
    colorKey?: "success" | "warning" | "danger";
  }) {
    const pillColor = colorKey ? theme[colorKey] : theme.mutedForeground;

    return (
      <View
        className="rounded-full px-2 py-0.5"
        style={{ backgroundColor: tint(pillColor, 0.09) }}
      >
        <Text className="text-label font-medium" style={{ color: pillColor }}>
          {label}
        </Text>
      </View>
    );
  }

  function FunnelArrow() {
    return (
      <Ionicons
        name="arrow-forward"
        size={10}
        color={theme.mutedForeground}
        style={{ marginHorizontal: 3 }}
      />
    );
  }

  function MiniStat({
    label,
    value,
    color,
  }: {
    label: string;
    value: number;
    color: string;
  }) {
    return (
      <View className="mr-4 mb-1">
        <Text className="text-heading font-bold" style={{ color }}>
          {value}
        </Text>
        <Text className="text-label text-faint-foreground">
          {label}
        </Text>
      </View>
    );
  }

  // ─── Main Render ───

  const showBackButton = viewMode !== "list";
  const title =
    viewMode === "list"
      ? "Scan history"
      : viewMode === "drilldown" && selectedRun
        ? `${selectedRun.source === "email" ? "Email check" : "Scan"} · ${formatDate(isoDate(runCreatedAt(selectedRun.created_at)))}`
        : selectedCategory
          ? CATEGORY_META[selectedCategory].label
          : "Details";

  return (
    <ScreenContainer padTop={false}>
      <Stack.Screen
        options={{
          title,
          headerLeft: showBackButton
            ? () => (
                <Pressable onPress={handleBack} hitSlop={8}>
                  <Ionicons name="chevron-back" size={24} color={theme.primary} />
                </Pressable>
              )
            : undefined,
        }}
      />

      {viewMode === "list" && (
        <>
          {loading ? (
            <LoadingState />
          ) : runs.length === 0 ? (
            <View className="flex-1 items-center justify-center">
              <Ionicons name="scan-outline" size={48} color={theme.mutedForeground} />
              <Text className="text-heading font-medium text-foreground mt-3">
                No scan history
              </Text>
              <Text className="text-meta text-muted-foreground text-center mt-1 px-8">
                Run an SMS scan, or let on-device AI read waiting messages, to see results here.
              </Text>
            </View>
          ) : (
            <FlatList
              initialNumToRender={12}
              maxToRenderPerBatch={10}
              windowSize={7}
              data={shownRuns}
              ListHeaderComponent={
                hasAiRuns || hasEmailRuns ? (
                  <View className="mb-3">
                    <Segmented options={sourceOptions} value={sourceFilter} onChange={setSourceFilter} />
                  </View>
                ) : null
              }
              ListEmptyComponent={
                <View className="items-center py-8">
                  <Text className="text-meta text-muted-foreground">
                    {sourceFilter === "ai" ? "No AI scans yet" : sourceFilter === "email" ? "No email checks yet" : "No SMS scans yet"}
                  </Text>
                </View>
              }
              keyExtractor={(item) => item.id}
              renderItem={renderRunCard}
              showsVerticalScrollIndicator={false}
              contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 32 }}
            />
          )}
        </>
      )}

      {viewMode === "drilldown" && renderDrilldown()}
      {viewMode === "category" && renderCategoryDetail()}
      <CorrectReadingSheet
        target={correcting}
        onClose={() => setCorrecting(null)}
        onDone={(res) => {
          setCorrecting(null);
          if (res.kind === "added") toast("Added to Catch Up", { actionLabel: "Open", onAction: () => router.push("/expense/catch-up") });
          else if (res.kind === "already") {
            const id = res.expenseId;
            if (id) toast("This message is already a transaction: correct it there", { actionLabel: "Open", onAction: () => router.push(`/expense/${id}`) });
            else toast("Arth already recorded this one (as a transfer, a bounce or a reminder)");
          }
        }}
      />
      <SendSmsToDeveloperSheet
        visible={reportSms != null}
        onClose={() => setReportSms(null)}
        body={reportSms?.body ?? ""}
        sender={reportSms?.address ?? ""}
      />
    </ScreenContainer>
  );
}

function formatFilterReason(reason: string): string {
  if (reason.startsWith("account_mismatch:")) {
    const card = reason.split(":")[1];
    return `Account ••••${card} not in selection`;
  }
  switch (reason) {
    case "account_mismatch":
      return "Account not in selection";
    case "no_card_identifier":
      return "No card/account number found";
    default:
      return reason;
  }
}
