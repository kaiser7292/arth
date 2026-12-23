import { isPartOn } from "@/services/customise";
import { useCustomisation } from "@/hooks/use-customisation";
import { ContextualHeader, ScreenContainer, Text, useToast } from "@/components/ui";
import { GroupLabel, LinkRow } from "@/components/ui/LinkRow";
import { aiReadingBuilt } from "@/services/ai/ai-reading";
import { getNanoStatus } from "@/services/ai/nano";

import { DEFAULT_USER_ID } from "@/constants/app";

import { useAlert } from "@/hooks/use-alert";
import { useColorScheme } from "@/hooks/use-color-scheme";
import { formatLastBackupTime, getLastScheduledBackupAt } from "@/services/backup-schedule";
import { scanAllDuplicatesCached } from "@/services/duplicate-detection";
import { getFlag } from "@/services/feature-flags";
import { getLastBackupAt, getThemePreference, ignoreNeeds, isNeedIgnored, setThemePreference } from "@/services/settings";
import { isSmsDetectionEnabled } from "@/services/sms";
import { countUnrecognisedSms } from "@/services/sms/user-sms-templates";
import { connectionsSummary, getConnections } from "@/services/connections";
import { emailReadingAvailable } from "@/services/email/settings";

import Ionicons from "@expo/vector-icons/Ionicons";
import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Linking, Platform, Pressable, ScrollView, View } from "react-native";
import { PRIVACY_POLICY_URL, TERMS_URL } from "@/components/sms/SmsDisclosure";
import { isDemoBuild, seedDemoData } from "@/services/demo-data";
import { useTheme } from "@/hooks/use-theme";
import { AppUpdateRow } from "@/components/settings/AppUpdateRow";
import { FocusScope, FocusTarget } from "@/components/ui/FocusTarget";
import { FONT_OPTIONS, fontFamilyFor, getAppFont, setAppFont, type AppFont } from "@/services/font-preference";

const THEME_OPTIONS: { value: "system" | "light" | "dark"; label: string; icon: keyof typeof Ionicons.glyphMap }[] = [
  { value: "system", label: "System", icon: "phone-portrait-outline" },
  { value: "light", label: "Light", icon: "sunny-outline" },
  { value: "dark", label: "Dark", icon: "moon-outline" },
];
interface SettingsItem {
  key: string;
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  subtitle?: string;
  /** Extra words the search should find this row by. */
  keywords?: string;
  /** A button on the row itself (Backup and data's Back up). */
  right?: ReactNode;
  onPress: () => void;
}
interface SettingsGroup {
  title: string;
  /** The group's icon colour (board: teal, blue, purple, pink, grey). */
  color?: string;
  items: SettingsItem[];
}

const DAY_MS = 24 * 60 * 60 * 1000;

export default function SettingsScreen() {
  useCustomisation();
  const alert = useAlert();
  const router = useRouter();
  const { colorScheme, setColorScheme } = useColorScheme();
  const uiTheme = useTheme();
  const scrollRef = useRef<ScrollView>(null);
  const [theme, setTheme] = useState(getThemePreference);
  // Status lines for the combined screens.
  const [messagesLine, setMessagesLine] = useState("Scan, templates, your name, duplicates");
  const [backupLine, setBackupLine] = useState("Backups, recycle bin, import, clean up");
  const [connectionsLine, setConnectionsLine] = useState("Brokers and bank emails");
  /** What "Needs a look" shows: only when something does. */
  const [needs, setNeeds] = useState<{ backupDays: number | null; unread: number; dupes: number }>({ backupDays: null, unread: 0, dupes: 0 });
  const toast = useToast();
  // Bumped by Ignore so the list is read again.
  const [, setIgnoreTick] = useState(0);
  // The AI row is on every phone; its line says whether Gemini Nano is here too.
  const [onDeviceAi, setOnDeviceAi] = useState(false);
  useEffect(() => {
    if (!aiReadingBuilt()) return;
    let live = true;
    getNanoStatus()
      .then((s) => live && setOnDeviceAi(s !== "unavailable"))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  useFocusEffect(
    useCallback(() => {
      const manual = getLastBackupAt();
      const auto = getLastScheduledBackupAt();
      const last = !manual ? auto : !auto ? manual : manual > auto ? manual : auto;
      setBackupLine(
        last
          ? `Last backup ${formatLastBackupTime(last).toLowerCase()} · recycle bin, import, clean up`
          : "Not backed up yet · recycle bin, import, clean up",
      );
      const lastMs = last ? new Date(last).getTime() : NaN;
      const backupDays = Number.isFinite(lastMs) ? Math.floor((Date.now() - lastMs) / DAY_MS) : -1;

      getConnections()
        .then((l) => setConnectionsLine(connectionsSummary(l)))
        .catch(() => {});

      const android = Platform.OS === "android";
      const smsOn = android && isSmsDetectionEnabled();
      Promise.all([
        countUnrecognisedSms().catch(() => 0),
        scanAllDuplicatesCached(DEFAULT_USER_ID).then((r) => r.duplicateGroupCount).catch(() => 0),
      ]).then(([unread, dupes]) => {
        const parts: string[] = [];
        if (unread > 0) parts.push(`${unread} unread`);
        if (dupes > 0) parts.push(`${dupes} possible duplicate${dupes === 1 ? "" : "s"}`);
        const base = !android ? "Bank messages via Shortcuts" : smsOn ? "Reading on" : "Reading off";
        setMessagesLine(parts.length > 0 ? `${base} · ${parts.join(" · ")}` : `${base} · scan, templates, your name, duplicates`);
        setNeeds({ backupDays, unread, dupes });
      });
    }, []),
  );

  const handleThemeChange = useCallback(
    (value: "system" | "light" | "dark") => {
      setThemePreference(value);
      setColorScheme(value);
      setTheme(value);
    },
    [setColorScheme],
  );

  const [font, setFont] = useState<AppFont>(getAppFont);
  const handleFontChange = useCallback((value: AppFont) => {
    setAppFont(value);
    setFont(value);
  }, []);

  const activeThemeLabel =
    theme === "system" ? `System (${colorScheme === "dark" ? "Dark" : "Light"})` : theme === "dark" ? "Dark" : "Light";

  const go = (path: string) => () => router.push(path as never);
  // Straight to the password step: from "Not backed up", the row's Back up button and search.
  const backUpNow = () => router.push({ pathname: "/settings/backup-data", params: { start: "backup" } });
  const groups: SettingsGroup[] = [
    {
      title: "Your money",
      color: uiTheme.primary,
      items: [
        { key: "accounts", icon: "business-outline", label: "Accounts", subtitle: "Banks, cards, wallets, loans", keywords: "bank card wallet loan demat", onPress: go("/settings/account-master") },
        { key: "categories", icon: "grid-outline", label: "Categories", subtitle: "Main and sub-categories", onPress: go("/settings/categories") },
        { key: "modes", icon: "card-outline", label: "Payment modes", subtitle: "UPI, cards, wallets", onPress: go("/settings/payment-modes") },
        { key: "tags", icon: "pricetags-outline", label: "Tags", onPress: go("/settings/tags") },
        { key: "budget", icon: "calculator-outline", label: "Budgets", subtitle: "A monthly budget for each category", onPress: go("/settings/budget-config") },
      ],
    },
    {
      title: "How data comes in",
      color: uiTheme.data.series[3],
      items: [
        { key: "messages", icon: "chatbubbles-outline", label: "Transaction messages", subtitle: messagesLine, keywords: "sms scan templates duplicates", onPress: go("/settings/transaction-messages") },
        // Every outside account Arth reads from: brokers and the bank inbox.
        ...(isPartOn("investments") || emailReadingAvailable()
          ? [{ key: "connections", icon: "git-network-outline" as const, label: "Connections", subtitle: connectionsLine, keywords: "broker zerodha kite angel upstox dhan zebpay crypto bank emails integrations", onPress: go("/settings/connections") }]
          : []),
        { key: "merchants", icon: "storefront-outline", label: "Merchants", subtitle: "Names and the category each goes to", onPress: go("/settings/merchants") },
        { key: "rules", icon: "flash-outline", label: "Smart rules", subtitle: "Categorise automatically", onPress: go("/settings/smart-rules") },
        { key: "reminders", icon: "repeat-outline", label: "Reminders", subtitle: "Bills, rent and subscriptions", keywords: "recurring", onPress: go("/settings/recurring-rules") },
      ],
    },
    {
      title: "Helpers and checks",
      color: uiTheme.data.transfer,
      items: [
        {
          key: "ai",
          icon: "sparkles-outline",
          label: "AI",
          subtitle: onDeviceAi ? "On this phone and with your assistant" : "ChatGPT, Gemini or Claude",
          keywords: "on-device ai gemini nano ai-assisted setup chatgpt claude suggestions unrecognised",
          onPress: go("/settings/ai"),
        },
        { key: "fix", icon: "medkit-outline", label: "Data health", subtitle: "What looks wrong, and how to fix it", keywords: "fix my data duplicates transfers balance", onPress: go("/settings/fix-my-data") },
        ...(getFlag("household") && isPartOn("together")
          ? [{ key: "household", icon: "people-outline" as const, label: "Household", subtitle: "Share spending with family", onPress: go("/settings/household") }]
          : []),
        { key: "audit", icon: "list-outline", label: "Audit log", subtitle: "Every change, detected or manual", onPress: go("/settings/audit-log") },
      ],
    },
    {
      title: "App",
      color: uiTheme.mutedForeground,
      items: [
        {
          key: "backup",
          icon: "cloud-upload-outline",
          label: "Backup and data",
          subtitle: backupLine,
          keywords: "restore recycle bin import excel clean up",
          onPress: go("/settings/backup-data"),
          right: (
            <Pressable
              onPress={backUpNow}
              hitSlop={6}
              className="rounded-pill px-3 py-1.5"
              style={{ backgroundColor: uiTheme.alpha("primary", 0.1) }}
              accessibilityRole="button"
              accessibilityLabel="Back up now"
            >
              <Text className="text-meta font-semibold" style={{ color: uiTheme.primary }}>Back up</Text>
            </Pressable>
          ),
        },
        { key: "region", icon: "globe-outline", label: "Region", subtitle: "Currency, dates, financial year", keywords: "timezone", onPress: go("/settings/region") },
        { key: "notif", icon: "notifications-outline", label: "Notifications", subtitle: "Alerts and daily reminders", onPress: go("/settings/notifications") },
        { key: "calendar", icon: "calendar-outline", label: "Calendar sync", subtitle: "Bills and EMIs in your calendar", onPress: go("/settings/calendar-sync") },
        { key: "customise", icon: "options-outline", label: "Customise Arth", subtitle: "Switch off what you don't use", keywords: "tabs features home cards", onPress: go("/settings/customise") },
        { key: "security", icon: "lock-closed-outline", label: "Security", subtitle: "App lock", keywords: "fingerprint passcode", onPress: go("/settings/security") },
      ],
    },
    ...(isDemoBuild()
      ? [
          {
            title: "Demo build",
            items: [
              {
                key: "demo",
                icon: "flask-outline" as const,
                label: "Load sample data",
                subtitle: "Fictional accounts and transactions for screenshots",
                onPress: () =>
                  alert("Load sample data?", "Adds three months of fictional accounts, transactions, budgets, a loan, goals and a family ledger.", [
                    { text: "Cancel", style: "cancel" },
                    {
                      text: "Load",
                      onPress: async () => {
                        try {
                          await seedDemoData();
                          alert("Sample data loaded", "Head to the Arth tab to see it.");
                        } catch (e) {
                          alert("Couldn't load sample data", e instanceof Error ? e.message : String(e));
                        }
                      },
                    },
                  ]),
              },
            ],
          },
        ]
      : []),
    {
      title: "Help and about",
      color: uiTheme.mutedForeground,
      // Privacy, Terms and Licences are the links under the version: one tap each, no rows.
      items: getFlag("v15_help_center")
        ? [{ key: "help", icon: "help-circle-outline", label: "Help center", subtitle: "Ask anything in plain English", onPress: go("/settings/help") }]
        : [],
    },
  ];

  // "Needs a look": only what does, and not what was set aside with Ignore.
  const needItems: SettingsItem[] = [];
  const needValues: Record<string, number> = {};
  if ((needs.backupDays === -1 || (needs.backupDays != null && needs.backupDays > 7)) && !isNeedIgnored("n-backup", 0, true))
    needItems.push({
      key: "n-backup",
      icon: "cloud-upload-outline",
      label: needs.backupDays === -1 ? "Not backed up yet" : `Last backup ${needs.backupDays} days ago`,
      subtitle: "Back up now",
      onPress: backUpNow,
    });
  if (needs.dupes > 0 && !isNeedIgnored("n-dupes", needs.dupes))
    needItems.push({ key: "n-dupes", icon: "copy-outline", label: `${needs.dupes} possible duplicate${needs.dupes === 1 ? "" : "s"}`, subtitle: "Same amount, account, merchant and day", onPress: () => router.push({ pathname: "/expense/review-queue", params: { filter: "duplicates" } }) });
  if (needs.unread > 0 && !isNeedIgnored("n-unread", needs.unread))
    needItems.push({ key: "n-unread", icon: "chatbubbles-outline", label: `${needs.unread} unread bank message${needs.unread === 1 ? "" : "s"}`, subtitle: "Teach Arth to read them", onPress: go("/settings/sms-templates/unrecognised") });

  needValues["n-backup"] = 0;
  needValues["n-dupes"] = needs.dupes;
  needValues["n-unread"] = needs.unread;
  const ignoreAllNeeds = () => {
    ignoreNeeds(Object.fromEntries(needItems.map((i) => [i.key, needValues[i.key] ?? 0])));
    setIgnoreTick((t) => t + 1);
    toast("Hidden until there's something new");
  };

  const card = (items: SettingsItem[], color?: string, extra?: ReactNode) => (
    <View className="rounded-card bg-card border border-border overflow-hidden">
      {items.map((i, idx) => (
        <LinkRow key={i.key} divider={idx > 0} icon={i.icon} color={color} title={i.label} sub={i.subtitle} right={i.right} onPress={i.onPress} />
      ))}
      {extra}
    </View>
  );

  // One row, the choice on the right: Theme without a card of its own.
  const themeRow = (
    <FocusTarget id="theme">
      <View className="flex-row items-center px-3.5 py-2.5 border-t border-border" style={{ minHeight: 56, gap: 12 }}>
        <View className="w-8 h-8 rounded-control items-center justify-center" style={{ backgroundColor: uiTheme.alpha("foreground", 0.06) }}>
          <Ionicons name="contrast-outline" size={17} color={uiTheme.mutedForeground} />
        </View>
        <View className="flex-1" style={{ minWidth: 0 }}>
          <Text className="text-body font-semibold text-foreground" numberOfLines={1}>Theme</Text>
          <Text className="text-meta text-muted-foreground mt-0.5" numberOfLines={1}>{activeThemeLabel}</Text>
        </View>
        <View className="flex-row rounded-control p-0.5" style={{ backgroundColor: uiTheme.alpha("foreground", 0.06), gap: 2 }} accessibilityRole="radiogroup">
          {THEME_OPTIONS.map((o) => {
            const on = theme === o.value;
            return (
              <Pressable
                key={o.value}
                onPress={() => handleThemeChange(o.value)}
                className="items-center justify-center rounded-control"
                style={{ width: 40, height: 34, backgroundColor: on ? uiTheme.card : "transparent", elevation: on ? 1 : 0 }}
                accessibilityRole="radio"
                accessibilityState={{ selected: on }}
                accessibilityLabel={`${o.label} theme`}
              >
                <Ionicons name={o.icon} size={17} color={on ? uiTheme.primary : uiTheme.mutedForeground} />
              </Pressable>
            );
          })}
        </View>
      </View>
    </FocusTarget>
  );

  // Font: each choice is drawn in its own typeface, and the whole app switches the moment you tap.
  const fontRow = (
    <FocusTarget id="font">
      <View className="flex-row items-center px-3.5 py-2.5 border-t border-border" style={{ minHeight: 56, gap: 12 }}>
        <View className="w-8 h-8 rounded-control items-center justify-center" style={{ backgroundColor: uiTheme.alpha("foreground", 0.06) }}>
          <Ionicons name="text-outline" size={17} color={uiTheme.mutedForeground} />
        </View>
        <View className="flex-1" style={{ minWidth: 0 }}>
          <Text className="text-body font-semibold text-foreground" numberOfLines={1}>Font</Text>
          <Text className="text-meta text-muted-foreground mt-0.5" numberOfLines={1}>
            {FONT_OPTIONS.find((o) => o.value === font)?.label} · ₹1,42,500
          </Text>
        </View>
        <View className="flex-row rounded-control p-0.5" style={{ backgroundColor: uiTheme.alpha("foreground", 0.06), gap: 2 }} accessibilityRole="radiogroup">
          {FONT_OPTIONS.map((o) => {
            const on = font === o.value;
            return (
              <Pressable
                key={o.value}
                onPress={() => handleFontChange(o.value)}
                className="items-center justify-center rounded-control"
                style={{ width: 44, height: 34, backgroundColor: on ? uiTheme.card : "transparent", elevation: on ? 1 : 0 }}
                accessibilityRole="radio"
                accessibilityState={{ selected: on }}
                accessibilityLabel={`${o.label} font`}
              >
                <Text className="text-body font-semibold" style={{ fontFamily: fontFamilyFor(o.value), color: on ? uiTheme.primary : uiTheme.mutedForeground }}>Aa</Text>
              </Pressable>
            );
          })}
        </View>
      </View>
    </FocusTarget>
  );

  const version = (() => {
    const v = require("expo-constants").default.expoConfig?.version ?? "-";
    const sha = require("@/constants/build-info").COMMIT_SHA;
    return sha ? `${v} - ${sha}` : v;
  })();
  const aboutLinks: { label: string; onPress: () => void }[] = [
    { label: "Privacy policy", onPress: () => Linking.openURL(PRIVACY_POLICY_URL).catch(() => {}) },
    { label: "Terms of use", onPress: () => Linking.openURL(TERMS_URL).catch(() => {}) },
    { label: "Licences", onPress: go("/settings/licenses") },
  ];

  return (
    <ScreenContainer>
      {/* Settings are found with the header's search icon (owner, Nov 2026): no second search box. */}
      <ContextualHeader title="Settings" searchFrom="settings" />
      <FocusScope scrollRef={scrollRef}>
      <ScrollView ref={scrollRef} className="flex-1" showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: 40 }}>
        <View className="px-4 pt-2" style={{ gap: 16 }}>
              {needItems.length > 0 && (
                <View>
                  <View className="flex-row items-center justify-between">
                    <GroupLabel>Needs a look</GroupLabel>
                    <Pressable onPress={ignoreAllNeeds} hitSlop={10} accessibilityRole="button" accessibilityLabel="Ignore these" className="mb-2">
                      <Text className="text-meta font-semibold" style={{ color: uiTheme.primary }}>Ignore</Text>
                    </Pressable>
                  </View>
                  <View className="rounded-card overflow-hidden" style={{ backgroundColor: uiTheme.alpha("warning", 0.08) }}>
                    {needItems.map((i, idx) => (
                      <LinkRow key={i.key} divider={idx > 0} icon={i.icon} color={uiTheme.warning} title={i.label} sub={i.subtitle} onPress={i.onPress} />
                    ))}
                  </View>
                </View>
              )}
              {groups.map((g) => (
                <View key={g.title}>
                  <GroupLabel>{g.title}</GroupLabel>
                  {g.title === "App" && card(g.items, g.color, <>{themeRow}{fontRow}</>)}
                  {g.title !== "App" && g.items.length > 0 && card(g.items, g.color)}
                  {g.title === "Help and about" && (
                    <View className={`rounded-card bg-card border border-border px-4 ${g.items.length > 0 ? "mt-3" : ""}`}>
                      <View className="flex-row items-center justify-between py-3 border-b border-border">
                        <Text className="text-meta text-muted-foreground">App name</Text>
                        {/* अर्थ in the phone's own font: Inter has no Devanagari, and at semi-bold the
                            owner's phone drew nothing in its place (Nov 2026). Its own colour, drawn anew when
                            the theme changes: inherited, it kept the old theme's (Dec 2026). */}
                        <Text className="text-body font-semibold text-foreground">
                          Arth · <Text key={uiTheme.scheme} style={{ fontFamily: "sans-serif", color: uiTheme.foreground }}>अर्थ</Text>
                        </Text>
                      </View>
                      <AppUpdateRow />
                      <View className="flex-row items-center justify-between py-3 border-b border-border">
                        <Text className="text-meta text-muted-foreground">Version</Text>
                        <Text className="text-body font-semibold text-foreground">{version}</Text>
                      </View>
                      <View className="flex-row flex-wrap items-center py-3" style={{ columnGap: 16, rowGap: 8 }}>
                        {aboutLinks.map((l) => (
                          <Pressable key={l.label} onPress={l.onPress} hitSlop={8} accessibilityRole="link">
                            <Text className="text-meta font-semibold" style={{ color: uiTheme.primary }}>{l.label}</Text>
                          </Pressable>
                        ))}
                      </View>
                    </View>
                  )}
                </View>
              ))}
        </View>
      </ScrollView>
      </FocusScope>
    </ScreenContainer>
  );
}
