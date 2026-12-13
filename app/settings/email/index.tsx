import { useCallback, useRef, useState } from "react";
import { ActivityIndicator, Linking, Pressable, ScrollView, Switch, View } from "react-native";
import { useRouter } from "expo-router";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Button, Card, EmptyState, ScreenContainer, Text, useToast } from "@/components/ui";
import { useAlert } from "@/hooks/use-alert";
import { useDataRefresh } from "@/hooks/use-data-refresh";
import { useTheme } from "@/hooks/use-theme";
import { getDatabase } from "@/database";
import { runEmailCheck, type EmailCheckOutcome } from "@/services/email/email-check";
import { forgetAllEmail } from "@/services/email/forget";
import { removeAppPasswordFromVault } from "@/services/email/vault-link";
import { syncEmailCheckTask } from "@/services/email/background";
import { getPendingSuggestionCount } from "@/services/email/suggestions";
import { getEmailAttention, getEmailsNeedingYou, skipStatement, type EmailMessageRow } from "@/services/email/store";
import {
  clearConnection,
  emailReadingAvailable,
  getAppPassword,
  getConnectedAddress,
  getEmailKinds,
  getLastCheckAt,
  isAuthBroken,
  setEmailKinds,
  type EmailKinds,
} from "@/services/email/settings";
import { FocusScope, FocusTarget } from "@/components/ui/FocusTarget";

/**
 * Settings → Transaction messages → Bank emails (docs/EMAIL_IMAP_PROPOSAL.md 2.1). Android only,
 * behind the email_reading flag. Not connected: what it is and Connect. Connected: last check,
 * Check now, the three switches, Details from email, what needs you, and Disconnect.
 */

function ago(ms: number | null): string {
  if (ms == null) return "Not checked yet";
  const mins = Math.round((Date.now() - ms) / 60_000);
  if (mins < 1) return "Checked just now";
  if (mins < 60) return `Checked ${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 48) return `Checked ${hours} hour${hours === 1 ? "" : "s"} ago`;
  return `Checked ${Math.round(hours / 24)} days ago`;
}

function outcomeText(o: EmailCheckOutcome): string {
  if (o.status === "busy") return "A check is already running.";
  if (o.status === "not_connected") return "No inbox connected.";
  if (o.status === "auth" || o.status === "error") return o.error ?? "The check failed.";
  const parts = [`${o.read} new email${o.read === 1 ? "" : "s"}`];
  if (o.needsYou.missing) parts.push(`${o.needsYou.missing} to review`);
  if (o.needsYou.statements) parts.push(`${o.needsYou.statements} statement${o.needsYou.statements === 1 ? "" : "s"}`);
  if (o.needsYou.details) parts.push(`${o.needsYou.details} with details to add`);
  if (o.status === "stopped") parts.push("more next time");
  return parts.join(" · ");
}

export default function BankEmailsScreen() {
  const scrollRef = useRef<ScrollView>(null);
  const router = useRouter();
  const theme = useTheme();
  const alert = useAlert();
  const toast = useToast();
  const [address, setAddress] = useState<string | null>(getConnectedAddress());
  const [hasPassword, setHasPassword] = useState<boolean | null>(null);
  const [kinds, setKinds] = useState<EmailKinds>(getEmailKinds());
  const [lastCheck, setLastCheck] = useState<number | null>(getLastCheckAt());
  const [checking, setChecking] = useState(false);
  const [details, setDetails] = useState(0);
  const [attention, setAttention] = useState({ waiting: 0, needsLook: 0, needsPassword: 0, unreadStatements: 0, statementsToFinish: 0 });
  const [needing, setNeeding] = useState<EmailMessageRow[]>([]);

  useDataRefresh(
    useCallback(async () => {
      setAddress(getConnectedAddress());
      setLastCheck(getLastCheckAt());
      setHasPassword((await getAppPassword()) != null);
      setDetails(await getPendingSuggestionCount());
      try {
        setAttention(await getEmailAttention());
        setNeeding(await getEmailsNeedingYou());
      } catch {
        // Tables come with migration 104; nothing to show before it.
      }
    }, []),
  );

  if (!emailReadingAvailable()) {
    return (
      <ScreenContainer padTop={false}>
        <EmptyState icon="mail-outline" title="Not in this build" subtitle="Reading bank emails is only in test builds for Android." />
      </ScreenContainer>
    );
  }

  if (hasPassword === null) {
    return (
      <ScreenContainer padTop={false}>
        <View className="flex-1 items-center justify-center">
          <ActivityIndicator color={theme.primary} />
        </View>
      </ScreenContainer>
    );
  }

  // ── Not connected ──
  if (!address || !hasPassword) {
    return (
      <ScreenContainer padTop={false}>
        <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40, gap: 12 }}>
          <Card>
            <View style={{ gap: 8 }}>
              <Text className="text-body font-semibold text-foreground">Check Arth against your bank emails</Text>
              <Text className="text-meta text-muted-foreground leading-5">
                Arth reads a separate Gmail inbox that only receives your bank emails. Monthly statements are matched row by row, and alert emails show what SMS missed. Everything stays on this phone, and nothing changes in Arth until you agree.
              </Text>
              {address && !hasPassword ? (
                <Text className="text-meta text-warning leading-5">
                  {address} was connected before. Enter its app password again to carry on: passwords aren’t kept in backups.
                </Text>
              ) : null}
              <Button
                title={address ? "Enter the app password" : "Connect an inbox"}
                onPress={() => router.push({ pathname: "/settings/email/connect", params: address ? { address } : {} })}
              />
            </View>
          </Card>
        </ScrollView>
      </ScreenContainer>
    );
  }

  const checkNow = async () => {
    setChecking(true);
    try {
      const o = await runEmailCheck({ manual: true });
      toast(outcomeText(o));
    } catch (e) {
      toast(e instanceof Error ? e.message : "The check failed.");
    } finally {
      setChecking(false);
      setLastCheck(getLastCheckAt());
      setDetails(await getPendingSuggestionCount());
      setAttention(await getEmailAttention().catch(() => attention));
      setNeeding(await getEmailsNeedingYou().catch(() => needing));
    }
  };

  const toggle = (key: keyof EmailKinds, value: boolean) => {
    const next = { ...kinds, [key]: value };
    setKinds(next);
    setEmailKinds(next);
  };

  const disconnect = () => {
    const done = async (forget: boolean) => {
      const was = address;
      await clearConnection();
      const fromVault = await removeAppPasswordFromVault(was);
      if (forget) await forgetAllEmail(getDatabase());
      await syncEmailCheckTask();
      setAddress(null);
      setHasPassword(false);
      alert(
        "Disconnected",
        `Arth no longer has the app password.${fromVault ? " Its copy in your Vault was removed too." : ""} To be sure, revoke it in your Google Account: Security → App passwords → Arth → Delete.`,
        [
          { text: "Open Google", onPress: () => void Linking.openURL("https://myaccount.google.com/apppasswords") },
          { text: "Done", style: "cancel" },
        ],
      );
    };
    alert(
      "Disconnect the inbox?",
      "Arth deletes the app password and stops checking. Approved transactions, reconciliations and statement passwords stay. Also forget the emails Arth has seen and its open suggestions? Keeping them means reconnecting later won't ask the same questions again.",
      [
        { text: "Disconnect, keep the list", onPress: () => void done(false) },
        { text: "Disconnect and forget", style: "destructive", onPress: () => void done(true) },
        { text: "Cancel", style: "cancel" },
      ],
    );
  };

  const broken = isAuthBroken();
  const needsYouCount = attention.needsLook + attention.needsPassword + attention.unreadStatements;

  // An alert Arth left alone (no such account, or several transactions fit): say why, and let you dismiss it.
  const showAlertEmail = (e: EmailMessageRow) => {
    alert(e.subject ?? "An email", e.reason ?? "Arth left this email alone.", [
      {
        text: "Dismiss",
        onPress: async () => {
          await skipStatement(e.id).catch(() => false);
          setAttention(await getEmailAttention().catch(() => attention));
          setNeeding(await getEmailsNeedingYou().catch(() => needing));
        },
      },
      { text: "Keep", style: "cancel" },
    ]);
  };

  return (
    <ScreenContainer padTop={false}>
      <FocusScope scrollRef={scrollRef}>
      <ScrollView ref={scrollRef} contentContainerStyle={{ padding: 16, paddingBottom: 40, gap: 12 }}>
        <Card>
          <View style={{ gap: 4 }}>
            <Text className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Inbox</Text>
            <Text className="text-body font-semibold text-foreground">{address}</Text>
            <Text className="text-meta text-muted-foreground">
              {ago(lastCheck)}
              {needsYouCount + details > 0 ? ` · ${needsYouCount + details} need you` : ""}
            </Text>
            {broken ? (
              <View style={{ gap: 6 }} className="mt-1">
                <Text className="text-meta text-danger leading-5">Gmail didn’t accept the app password. Google cancels app passwords when you change your Google password.</Text>
                <Button title="Enter a new app password" variant="outline" onPress={() => router.push({ pathname: "/settings/email/connect", params: { address: address ?? "" } })} />
              </View>
            ) : null}
            <View className="mt-2">
              <Button title={checking ? "Checking…" : "Check now"} onPress={checkNow} loading={checking} disabled={checking} />
            </View>
          </View>
        </Card>

        {(details > 0 || needing.length > 0 || attention.statementsToFinish > 0) && (
          <Card>
            <Text className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-1">Needs you</Text>
            {details > 0 && <Row title="Details from email" subtitle={`${details} transaction${details === 1 ? "" : "s"} with details to add`} onPress={() => router.push("/settings/email/details")} first />}
            {attention.statementsToFinish > 0 && (
              <Row title="Statements to finish" subtitle={`${attention.statementsToFinish} reconciliation${attention.statementsToFinish === 1 ? "" : "s"} from email`} onPress={() => router.push("/settings/reconciliation")} first={details === 0} />
            )}
            {needing.map((e, i) => {
              const statement = e.status === "needs_password" || e.kind === "statement";
              const from = e.bank ?? e.sender ?? "bank";
              return (
                <Row
                  key={e.id}
                  title={
                    e.status === "needs_password"
                      ? `Statement password: ${from}`
                      : e.status === "couldnt_read"
                        ? `Statement not read: ${from}`
                        : statement
                          ? `Which account: ${from}`
                          : (e.subject ?? "An email")
                  }
                  subtitle={e.reason ?? undefined}
                  onPress={() => (statement ? router.push({ pathname: "/settings/email/password", params: { emailId: e.id } }) : showAlertEmail(e))}
                  first={i === 0 && details === 0 && attention.statementsToFinish === 0}
                  action={e.status === "needs_password" ? "Enter" : e.status === "couldnt_read" ? "Try again" : statement ? "Choose" : "Look"}
                />
              );
            })}
          </Card>
        )}

        <Card>
          <Text className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-1">What Arth reads</Text>
          <FocusTarget id="alerts">
            <SwitchRow title="Alerts" subtitle="Checks each transaction alert is in Arth, and suggests details the SMS left out" value={kinds.alerts} onChange={(v) => toggle("alerts", v)} first />
          </FocusTarget>
          <FocusTarget id="statements">
            <SwitchRow title="Statements" subtitle="Bank and card statements are matched row by row" value={kinds.statements} onChange={(v) => toggle("statements", v)} />
          </FocusTarget>
          <SwitchRow title="CAS" subtitle="Holdings statements from NSDL and CDSL. Reading them comes in a later version; they're kept until then" value={kinds.cas} onChange={(v) => toggle("cas", v)} />
        </Card>

        <Card>
          <Text className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-1">More</Text>
          {/* With details waiting, the row is under Needs you already. */}
          {details === 0 && <Row title="Details from email" subtitle="Nothing waiting" onPress={() => router.push("/settings/email/details")} first />}
          <Row title="Scan history" subtitle="Every email check, email by email" onPress={() => router.push("/settings/sms-scan-runs")} first={details > 0} />
          <Row title="Gmail filters" subtitle="Forwarding for your main Gmail: one file to import, or copy them one at a time" onPress={() => router.push({ pathname: "/settings/email/connect", params: { step: "filters" } })} />
        </Card>

        <FocusTarget id="disconnect">
          <Button title="Disconnect" variant="outline" onPress={disconnect} />
        </FocusTarget>
      </ScrollView>
      </FocusScope>
    </ScreenContainer>
  );
}

function Row({ title, subtitle, onPress, first, action }: { title: string; subtitle?: string; onPress?: () => void; first?: boolean; action?: string }) {
  const theme = useTheme();
  return (
    <Pressable
      onPress={onPress}
      disabled={!onPress}
      className="flex-row items-center py-3"
      style={first ? undefined : { borderTopWidth: 1, borderTopColor: theme.border }}
      accessibilityRole={onPress ? "button" : undefined}
    >
      <View className="flex-1 mr-2">
        <Text className="text-body font-medium text-foreground" numberOfLines={2}>
          {title}
        </Text>
        {subtitle ? <Text className="text-label text-muted-foreground mt-0.5">{subtitle}</Text> : null}
      </View>
      {action ? <Text className="text-label font-semibold mr-1" style={{ color: theme.primary }}>{action}</Text> : null}
      {onPress ? <Ionicons name="chevron-forward" size={14} color={theme.mutedForeground} /> : null}
    </Pressable>
  );
}

function SwitchRow({ title, subtitle, value, onChange, first }: { title: string; subtitle: string; value: boolean; onChange: (v: boolean) => void; first?: boolean }) {
  const theme = useTheme();
  return (
    <View className="flex-row items-center py-3" style={first ? undefined : { borderTopWidth: 1, borderTopColor: theme.border }}>
      <View className="flex-1 mr-3">
        <Text className="text-body font-medium text-foreground">{title}</Text>
        <Text className="text-label text-muted-foreground mt-0.5">{subtitle}</Text>
      </View>
      <Switch value={value} onValueChange={onChange} trackColor={{ false: theme.border, true: theme.data.series[3] }} thumbColor="#FFFFFF" accessibilityLabel={title} />
    </View>
  );
}
