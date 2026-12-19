import { LinkRow, RowGroup } from "@/components/ui/LinkRow";
import { Toggle } from "@/components/ui/Toggle";
/**
 * Calendar sync settings — see docs/CALENDAR_SYNC_PROPOSAL.md.
 */

import Ionicons from "@expo/vector-icons/Ionicons";
import type * as CalendarTypes from "expo-calendar";
import { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { Button, ScreenContainer, Text, useToast } from "@/components/ui";
import { DEFAULT_USER_ID } from "@/constants/app";
import { useAlert } from "@/hooks/use-alert";
import { useTheme } from "@/hooks/use-theme";
import type { CalendarItemKind, CalendarPrefs, SyncResult } from "@/services/calendar-sync";
import { drawsOwnDivider } from "@/components/ui/Rows";
import {
  ensureArthCalendar,
  getCalendarPrefs,
  getLastSync,
  getWritableCalendars,
  hasCalendarPermission,
  idOf,
  isArthCalendar,
  removeArthEvents,
  requestCalendarPermission,
  setCalendarPrefs,
  syncCalendar,
} from "@/services/calendar-sync";
import { FocusScope, FocusTarget } from "@/components/ui/FocusTarget";

const ARTH_OPTION = "__arth_local__";

const KIND_ROWS: { kind: CalendarItemKind; title: string; subtitle: string; icon: keyof typeof Ionicons.glyphMap }[] = [
  { kind: "due", title: "Dues & card bills", subtitle: "Forecasted payments and credit card bills", icon: "card-outline" },
  { kind: "emi", title: "Loan EMIs", subtitle: "Scheduled instalments on active loans", icon: "home-outline" },
  { kind: "reminder", title: "Reminders", subtitle: "Your recurring payment reminders", icon: "alarm-outline" },
  { kind: "fd", title: "FD maturities", subtitle: "When a fixed deposit matures", icon: "trending-up-outline" },
];

function ago(ms: number): string {
  const min = Math.round((Date.now() - ms) / 60000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  return h < 24 ? `${h} h ago` : `${Math.round(h / 24)} d ago`;
}

function describeResult(r: SyncResult | null): string {
  if (!r) return "Not synced yet";
  if (r.ok) {
    const where = r.calendarTitle ? ` in "${r.calendarTitle}"` : "";
    const k = r.byKind;
    const parts = k
      ? [
          k.due ? `${k.due} bill${k.due !== 1 ? "s" : ""} & dues` : "",
          k.emi ? `${k.emi} EMI${k.emi !== 1 ? "s" : ""}` : "",
          k.reminder ? `${k.reminder} reminder${k.reminder !== 1 ? "s" : ""}` : "",
          k.fd ? `${k.fd} FD maturit${k.fd !== 1 ? "ies" : "y"}` : "",
        ].filter(Boolean)
      : [];
    const what =
      r.total > 0
        ? `${r.total} event${r.total !== 1 ? "s" : ""}${where}${parts.length ? `: ${parts.join(", ")}` : ""}.`
        : "Nothing to add: no bills, EMIs, reminders or FD maturities in the next 90 days.";
    const overdue = r.overdueDues
      ? ` ${r.overdueDues} overdue due${r.overdueDues !== 1 ? "s aren't" : " isn't"} added - calendar reminders only work for dates still ahead.`
      : "";
    return `Last synced ${ago(r.at)} · ${what}${overdue}`;
  }
  if (r.error === "no_permission") return "Calendar permission is off. Turn it on in Android settings.";
  if (r.error === "no_calendar") return "The chosen calendar isn't available any more. Pick one below.";
  return `Last sync failed ${ago(r.at)}${r.errorMessage ? `: ${r.errorMessage}` : ""}`;
}

/** A LinkRow with a switch in place of the chevron. */
function Row({
  icon,
  title,
  subtitle,
  value,
  onChange,
  disabled,
  first,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  title: string;
  subtitle?: string;
  value: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
  first?: boolean;
}) {
  return <LinkRow divider={!first} icon={icon} title={title} sub={subtitle} right={<Toggle value={value} disabled={disabled} onValueChange={onChange} accessibilityLabel={title} />} />;
}

export default function CalendarSyncScreen() {
  const scrollRef = useRef<ScrollView>(null);
  const theme = useTheme();
  const toast = useToast();
  const alert = useAlert();
  const [prefs, setPrefs] = useState<CalendarPrefs>(() => getCalendarPrefs());
  const [calendars, setCalendars] = useState<CalendarTypes.Calendar[]>([]);
  const [last, setLast] = useState<SyncResult | null>(() => getLastSync());
  const [syncing, setSyncing] = useState(false);

  const loadCalendars = useCallback(async () => {
    if (!(await hasCalendarPermission())) return;
    try {
      setCalendars(await getWritableCalendars());
    } catch {
      setCalendars([]);
    }
  }, []);

  useEffect(() => {
    void loadCalendars();
  }, [loadCalendars]);

  const runSync = useCallback(async () => {
    setSyncing(true);
    try {
      const r = await syncCalendar(DEFAULT_USER_ID);
      setLast(getLastSync() ?? r);
      if (r.ok) toast(`Calendar updated · ${r.total} event${r.total !== 1 ? "s" : ""}`, { tone: "success" });
    } finally {
      setSyncing(false);
    }
  }, [toast]);

  const update = useCallback(
    async (patch: Partial<CalendarPrefs>, resync = true) => {
      const next = setCalendarPrefs(patch);
      setPrefs(next);
      if (resync && next.enabled && next.calendarId) await runSync();
    },
    [runSync],
  );

  const toggleEnabled = useCallback(
    async (on: boolean) => {
      if (on) {
        const granted = (await hasCalendarPermission()) || (await requestCalendarPermission());
        if (!granted) {
          alert("Permission needed", "Arth needs calendar access to add events. You can allow it in Android settings.");
          return;
        }
        await loadCalendars();
        await update({ enabled: true });
        return;
      }
      const removed = await removeArthEvents();
      await update({ enabled: false }, false);
      setLast(null);
      toast(removed > 0 ? `Removed ${removed} upcoming event${removed !== 1 ? "s" : ""}` : "Calendar sync off");
    },
    [alert, loadCalendars, update, toast],
  );

  const pickCalendar = useCallback(
    async (choice: string) => {
      const id = choice === ARTH_OPTION ? await ensureArthCalendar() : choice;
      if (idOf(id) === prefs.calendarId) return;
      // Moving calendars: take Arth's events out of the old one first, so nothing is left behind.
      if (prefs.calendarId) await removeArthEvents();
      await update({ calendarId: id });
      await loadCalendars();
    },
    [prefs.calendarId, update, loadCalendars],
  );

  // Group writable calendars by account; the phone-only Arth calendar is offered separately.
  const others = calendars.filter((c) => !isArthCalendar(c));
  const groups = new Map<string, CalendarTypes.Calendar[]>();
  for (const c of others) {
    const acct = c.source?.name ?? "Other";
    groups.set(acct, [...(groups.get(acct) ?? []), c]);
  }
  const arthCal = calendars.find(isArthCalendar);
  const selectedIsArth = arthCal != null && prefs.calendarId === idOf(arthCal.id);
  const selected = calendars.find((c) => idOf(c.id) === prefs.calendarId);
  const syncsToCloud = selected != null && !selected.source?.isLocalAccount;

  const option = (key: string, title: string, subtitle: string | null, isSelected: boolean, color?: string, first = false) => (
    <Pressable
      key={key}
      onPress={() => void pickCalendar(key)}
      className={`flex-row items-center px-3.5 py-3 ${first ? "" : "border-t border-border"}`}
      style={{ minHeight: 52 }}
      accessibilityRole="radio"
      accessibilityState={{ selected: isSelected }}
    >
      <View className="w-3 h-3 rounded-full mr-3" style={{ backgroundColor: color ?? theme.primary }} />
      <View className="flex-1">
        <Text className="text-body font-medium text-foreground">{title}</Text>
        {subtitle ? <Text className="text-label text-muted-foreground mt-0.5">{subtitle}</Text> : null}
      </View>
      <Ionicons
        name={isSelected ? "radio-button-on" : "radio-button-off"}
        size={20}
        color={isSelected ? theme.primary : theme.mutedForeground}
      />
    </Pressable>
  );

  return (
    <ScreenContainer padTop={false}>
      <FocusScope scrollRef={scrollRef}>
      <ScrollView ref={scrollRef} className="flex-1" contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 40, gap: 16 }}>
        <View className="pt-4">
          <Text className="text-heading font-bold text-foreground">Calendar sync</Text>
          <Text className="text-label text-muted-foreground mt-1">
            Adds upcoming bills, EMIs, reminders and FD maturities to your calendar, with an alert the day before.
          </Text>
        </View>

        <FocusTarget id="sync" also={prefs.enabled ? undefined : ["amounts"]}>
          <RowGroup>
            <Row first icon="calendar-outline" title="Sync to calendar" subtitle={prefs.enabled ? describeResult(last) : undefined} value={prefs.enabled} onChange={(v) => void toggleEnabled(v)} />
          </RowGroup>
        </FocusTarget>

        {prefs.enabled && (
          <>
            <RowGroup label="Calendar">
              {option(
                ARTH_OPTION,
                "Arth (this phone only)",
                "Never leaves the phone. Shows in any calendar app here.",
                selectedIsArth,
                undefined,
                true,
              )}
              {[...groups.entries()].map(([acct, cals]) => (
                <View key={acct}>
                  <Text className="text-label font-semibold text-muted-foreground px-3.5 pt-3 pb-1 border-t border-border">{acct}</Text>
                  {cals.map((c) => option(idOf(c.id), c.title, null, idOf(c.id) === prefs.calendarId, c.color))}
                </View>
              ))}
              {!prefs.calendarId && (
                <Text className="text-label px-3.5 py-3 border-t border-border" style={{ color: theme.warning }}>
                  Pick a calendar to start syncing.
                </Text>
              )}
            </RowGroup>
            {syncsToCloud && (
              <View className="px-3 py-2.5 rounded-card" style={{ backgroundColor: theme.alpha("primary", 0.08) }}>
                <Text className="text-label text-muted-foreground">
                  This calendar syncs to {selected?.source?.name ?? "your account"} through Android, so events will also
                  appear on your other devices{prefs.showAmounts ? ", amounts included" : ""}. Arth itself never
                  connects to Google.
                </Text>
              </View>
            )}

            <RowGroup label="What to add">
              {KIND_ROWS.map((r, i) => (
                <Row
                  key={r.kind}
                  first={i === 0}
                  icon={r.icon}
                  title={r.title}
                  subtitle={r.subtitle}
                  value={prefs.kinds[r.kind]}
                  onChange={(v) => void update({ kinds: { ...prefs.kinds, [r.kind]: v } })}
                />
              ))}
              <FocusTarget id="amounts">
                <Row
                  icon="cash-outline"
                  title="Show amounts"
                  subtitle="Off shows only the name, e.g. “HDFC card bill”"
                  value={prefs.showAmounts}
                  onChange={(v) => void update({ showAmounts: v })}
                />
              </FocusTarget>
            </RowGroup>

            <View>
              <Button title="Sync now" onPress={() => void runSync()} loading={syncing} disabled={!prefs.calendarId} />
            </View>
            <Text className="text-label text-muted-foreground -mt-2">
              Covers the next 90 days. Arth updates the calendar when you open or leave the app. Mark things paid in
              Arth; edits made in the calendar get overwritten. Past events stay in your calendar as history.
            </Text>
          </>
        )}
      </ScrollView>
      </FocusScope>
    </ScreenContainer>
  );
}

drawsOwnDivider(Row);
