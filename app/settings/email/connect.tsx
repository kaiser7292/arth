import { useMemo, useState } from "react";
import { Linking, Pressable, ScrollView, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import * as Clipboard from "expo-clipboard";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Button, Card, DateInput, EmptyState, Input, ScreenContainer, Text, useToast } from "@/components/ui";
import { useTheme } from "@/hooks/use-theme";
import { getStartDate } from "@/services/start-date";
import { todayIso } from "@/utils/local-date";
import { formatDate } from "@/utils/date";
import { gmailFilters } from "@/services/email/senders";
import { testConnection, type ConnectTest } from "@/services/email/connect-test";
import { emailReadingAvailable, getReadFrom, saveConnection, setReadFrom } from "@/services/email/settings";
import { syncEmailCheckTask } from "@/services/email/background";

/**
 * Connecting an inbox (docs/EMAIL_IMAP_PROPOSAL.md 2.2). Full pages, never sheets: it involves
 * typing. Nothing connects before you agree, and nothing is saved until the test passes.
 *
 *  1. What Arth reads and never does (consent).
 *  2. Steps in Google: a separate Gmail, 2-Step Verification, an app password, forwarding and
 *     the three filters.
 *  3. Address and app password.  4. Test.  5. Where to start reading.
 */

type Step = "consent" | "google" | "filters" | "login" | "test";

const GOOGLE_LINKS = [
  { title: "Create a separate Gmail just for bank emails", url: "https://accounts.google.com/signup" },
  { title: "Turn on 2-Step Verification on it", url: "https://myaccount.google.com/signinoptions/twosv" },
  { title: "Create an app password named \"Arth\"", url: "https://myaccount.google.com/apppasswords" },
  { title: "In your main Gmail: add the new address for forwarding", url: "https://mail.google.com/mail/u/0/#settings/fwdandpop" },
];

function shiftDay(day: string, days: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export default function ConnectEmailScreen() {
  const router = useRouter();
  const theme = useTheme();
  const toast = useToast();
  const params = useLocalSearchParams<{ address?: string; step?: string }>();
  const reconnect = !!params.address;
  const [step, setStep] = useState<Step>(params.step === "filters" ? "filters" : reconnect ? "login" : "consent");
  const [address, setAddress] = useState(params.address ?? "");
  const [password, setPassword] = useState("");
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<ConnectTest | null>(null);
  const [startDay, setStartDay] = useState(getReadFrom() ?? getStartDate() ?? shiftDay(todayIso(), -90));
  const filters = useMemo(() => gmailFilters(), []);
  const [showAll, setShowAll] = useState(false);
  const onlyFilters = params.step === "filters";

  if (!emailReadingAvailable()) {
    return (
      <ScreenContainer padTop={false}>
        <EmptyState icon="mail-outline" title="Not in this build" subtitle="Reading bank emails is only in test builds for Android." />
      </ScreenContainer>
    );
  }

  const runTest = async () => {
    setTesting(true);
    setResult(null);
    try {
      const r = await testConnection(address.trim(), password, startDay);
      setResult(r);
      if (r.ok) setStep("test");
    } finally {
      setTesting(false);
    }
  };

  const finish = async () => {
    await saveConnection(address, password);
    setReadFrom(startDay);
    await syncEmailCheckTask();
    toast("Inbox connected");
    router.back();
  };

  const filterList = (
    <Card>
      <Text className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-1">Gmail filters</Text>
      <Text className="text-meta text-muted-foreground leading-5 mb-2">
        In your main Gmail: Settings → Filters → Create a new filter. Paste one into “Has the words”, then choose Forward it to your new address. Make one filter per row. Gmail refuses a filter much longer than these, so the list is split.
      </Text>
      {filters.map((f, i) => (
        <View key={f.name} className="flex-row items-center py-2.5" style={i ? { borderTopWidth: 1, borderTopColor: theme.border } : undefined}>
          <View className="flex-1 mr-2">
            <Text className="text-body font-medium text-foreground">{f.name}</Text>
            <Text className="text-label text-muted-foreground">{f.count} senders</Text>
          </View>
          <Pressable
            onPress={async () => {
              await Clipboard.setStringAsync(f.query);
              toast(`Copied: ${f.name}`);
            }}
            className="flex-row items-center px-3 py-1.5 rounded-control border"
            style={{ borderColor: theme.border }}
            accessibilityRole="button"
            accessibilityLabel={`Copy the ${f.name} filter`}
          >
            <Ionicons name="copy-outline" size={14} color={theme.primary} />
            <Text className="text-label font-medium ml-1" style={{ color: theme.primary }}>Copy</Text>
          </Pressable>
        </View>
      ))}
      <Pressable onPress={() => setShowAll((v) => !v)} className="pt-2" accessibilityRole="button">
        <Text className="text-label font-medium" style={{ color: theme.primary }}>{showAll ? "Hide the senders" : "See all senders"}</Text>
      </Pressable>
      {showAll && (
        <Text className="text-label text-muted-foreground mt-2 leading-5" selectable>
          {filters.map((f) => `${f.name}:\n${f.query}`).join("\n\n")}
        </Text>
      )}
    </Card>
  );

  return (
    <ScreenContainer padTop={false}>
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40, gap: 12 }} keyboardShouldPersistTaps="handled">
        {onlyFilters ? filterList : null}

        {!onlyFilters && step === "consent" && (
          <>
            <Card>
              <View style={{ gap: 10 }}>
                <Text className="text-body font-semibold text-foreground">What Arth reads</Text>
                <Text className="text-meta text-muted-foreground leading-5">
                  Emails from your banks, card companies, NSDL and CDSL in a separate Gmail inbox, and their PDF or Excel attachments.
                </Text>
                <Text className="text-body font-semibold text-foreground">What it never does</Text>
                <Text className="text-meta text-muted-foreground leading-5">
                  Send, delete, move or mark any email, or open links. The inbox is opened read-only.
                </Text>
                <Text className="text-body font-semibold text-foreground">Where your data stays</Text>
                <Text className="text-meta text-muted-foreground leading-5">
                  On this phone. Arth talks to Gmail directly, with no server of ours in between. The app password is kept in the phone’s secure storage, never in backups.
                </Text>
                <Text className="text-body font-semibold text-foreground">How to stop</Text>
                <Text className="text-meta text-muted-foreground leading-5">Disconnect on the Bank emails page, then delete the app password in your Google Account.</Text>
              </View>
            </Card>
            <Button title="Agree and continue" onPress={() => setStep("google")} />
            <Button title="No thanks" variant="ghost" onPress={() => router.back()} />
          </>
        )}

        {!onlyFilters && step === "google" && (
          <>
            <Card>
              <Text className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-1">Steps in Google · 10 to 15 minutes</Text>
              <Text className="text-meta text-muted-foreground leading-5 mb-2">
                A separate inbox keeps the worst case small: if its app password ever leaked, only bank emails would be exposed, never your main mailbox.
              </Text>
              {GOOGLE_LINKS.map((l, i) => (
                <Pressable
                  key={l.url}
                  onPress={() => void Linking.openURL(l.url)}
                  className="flex-row items-center py-3"
                  style={i ? { borderTopWidth: 1, borderTopColor: theme.border } : undefined}
                  accessibilityRole="link"
                >
                  <Text className="text-body font-semibold mr-3" style={{ color: theme.primary }}>{i + 1}</Text>
                  <Text className="text-body text-foreground flex-1">{l.title}</Text>
                  <Ionicons name="open-outline" size={14} color={theme.mutedForeground} />
                </Pressable>
              ))}
              <Text className="text-label text-muted-foreground mt-1 leading-5">
                5. Confirm forwarding from the new inbox (Google emails it a code), then make the three filters below in your main Gmail.
              </Text>
            </Card>
            {filterList}
            <Button title="Done, next" onPress={() => setStep("login")} />
          </>
        )}

        {!onlyFilters && step === "login" && (
          <>
            <Card>
              <View style={{ gap: 12 }}>
                <Text className="text-meta text-muted-foreground leading-5">
                  {reconnect ? `Enter a new app password for ${address}.` : "The separate inbox's address, and the app password Google showed you. Spaces are fine."}
                </Text>
                <Input label="Gmail address" value={address} onChangeText={setAddress} autoCapitalize="none" autoCorrect={false} keyboardType="email-address" autoComplete="off" editable={!reconnect} />
                <Input label="App password" value={password} onChangeText={setPassword} secureTextEntry autoCapitalize="none" autoCorrect={false} autoComplete="off" />
                <DateInput label="Read emails from" value={startDay} onChange={setStartDay} />
                <Text className="text-label text-muted-foreground leading-5">
                  Old emails are checked against Arth like new ones, so reading back does no harm. Default: your start date in Arth.
                </Text>
                {result && !result.ok ? <Text className="text-meta text-danger leading-5">{result.reason}</Text> : null}
                <Button
                  title={testing ? "Testing…" : "Test the connection"}
                  onPress={runTest}
                  loading={testing}
                  disabled={testing || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(address.trim()) || password.replace(/\s+/g, "").length < 16}
                />
              </View>
            </Card>
          </>
        )}

        {!onlyFilters && step === "test" && result?.ok && (
          <>
            <Card>
              <View style={{ gap: 8 }}>
                <View className="flex-row items-center">
                  <Ionicons name="checkmark-circle" size={18} color={theme.success} />
                  <Text className="text-body font-semibold text-foreground ml-1.5">Connected, read-only</Text>
                </View>
                {result.bankEmails > 0 ? (
                  <Text className="text-meta text-muted-foreground leading-5">
                    Found {result.bankEmails} bank email{result.bankEmails === 1 ? "" : "s"} from {result.senders} sender{result.senders === 1 ? "" : "s"} since {formatDate(startDay)}
                    {result.looked >= 300 ? " (in the newest 300)" : ""}. {result.confirmed} of them passed the sender check.
                  </Text>
                ) : (
                  <Text className="text-meta text-warning leading-5">
                    No bank emails yet since {formatDate(startDay)}. That’s normal if forwarding was only just set up: the filters forward new mail from now on. Older mail can be forwarded by hand.
                  </Text>
                )}
                {result.bankEmails > 0 && result.confirmed === 0 ? (
                  <Text className="text-meta text-warning leading-5">
                    None passed the sender check, so Arth would list them but act on none. Forwarding may be breaking the banks’ signatures: tell the developer before relying on it.
                  </Text>
                ) : null}
              </View>
            </Card>
            <Card>
              <Text className="text-meta text-muted-foreground leading-5">
                Statement passwords: Arth uses the ones saved in your Vault for each account. If a statement arrives without one, it asks you then.
              </Text>
            </Card>
            <Button title="Save and start checking" onPress={finish} />
          </>
        )}
      </ScrollView>
    </ScreenContainer>
  );
}
