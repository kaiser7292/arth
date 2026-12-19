import { useEffect, useMemo, useRef, useState } from "react";
import { Linking, Pressable, ScrollView, Switch, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import * as Clipboard from "expo-clipboard";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Button, Card, DateInput, EmptyState, Input, LearnMoreChip, ScreenContainer, Text, useToast } from "@/components/ui";
import { useTheme } from "@/hooks/use-theme";
import { getStartDate } from "@/services/start-date";
import { todayIso } from "@/utils/local-date";
import { formatDate } from "@/utils/date";
import { gmailFilters } from "@/services/email/senders";
import { testConnection, type ConnectTest } from "@/services/email/connect-test";
import { emailReadingAvailable, getConnectedAddress, getReadFrom, saveConnection, setReadFrom } from "@/services/email/settings";
import { syncEmailCheckTask } from "@/services/email/background";
import { getVaultedAppPassword, removeAppPasswordFromVault, saveAppPasswordToVault } from "@/services/email/vault-link";
import { isForwardAddress, shareGmailFilterFile } from "@/services/email/filter-file";
import { logger } from "@/utils/logger";

/**
 * Connecting an inbox (docs/EMAIL_IMAP_PROPOSAL.md 2.2). Full pages, never sheets: it involves
 * typing. Nothing connects before you agree, and nothing is saved until the test passes.
 *
 *  1. What Arth reads and never does (consent).
 *  2. Steps in Google: a separate Gmail, 2-Step Verification, an app password, forwarding and
 *     the filters (one import file, or copied one at a time).
 *  3. Address and app password.  4. Test.  5. Where to start reading.
 *
 * "Save in Vault" (off unless a Vault copy already exists) keeps an encrypted copy in the
 * Vault, so a restored phone can reconnect with it.
 */

type Step = "consent" | "google" | "forward" | "filters" | "login" | "test";

/** The wizard's steps in order, for "Step 2 of 5". "filters" alone is the Gmail filters page. */
const WIZARD: { step: Step; title: string }[] = [
  { step: "consent", title: "What Arth reads" },
  { step: "google", title: "Set up Google" },
  { step: "forward", title: "Forward bank emails" },
  { step: "login", title: "Sign in" },
  { step: "test", title: "Check and start" },
];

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
  const [oneAtATime, setOneAtATime] = useState(false);
  const [forwardTo, setForwardTo] = useState(params.address ?? getConnectedAddress() ?? "");
  const [sharingFile, setSharingFile] = useState(false);
  const onlyFilters = params.step === "filters";
  const [saveToVault, setSaveToVault] = useState(false);
  const [vaulted, setVaulted] = useState<string | null>(null);
  const vaultTouched = useRef(false);

  // A copy in the Vault for this address (saved earlier, or brought back by a restore): offer it,
  // and keep the switch on so a new password updates it.
  const addressKey = address.trim().toLowerCase();
  useEffect(() => {
    let live = true;
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(addressKey)) {
      setVaulted(null);
      if (!vaultTouched.current) setSaveToVault(false);
      return;
    }
    void getVaultedAppPassword(addressKey).then((p) => {
      if (!live) return;
      setVaulted(p);
      // Follows the address until you set the switch yourself.
      if (!vaultTouched.current) setSaveToVault(p != null);
    });
    return () => {
      live = false;
    };
  }, [addressKey]);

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
    let vaultNote = "";
    try {
      if (saveToVault) {
        await saveAppPasswordToVault(address, password);
        vaultNote = ", password saved in Vault";
      } else if (vaulted) {
        // You turned it off: the old copy shouldn't linger in the Vault and in backups.
        if (await removeAppPasswordFromVault(address)) vaultNote = ", Vault copy removed";
      }
    } catch (e) {
      logger.warn("Saving the app password to the Vault failed:", e);
      vaultNote = ", but it couldn't be saved in the Vault";
    }
    await syncEmailCheckTask();
    toast(`Inbox connected${vaultNote}`);
    router.back();
  };

  const shareFilters = async () => {
    setSharingFile(true);
    try {
      await shareGmailFilterFile(forwardTo);
    } catch (e) {
      logger.warn("Gmail filters file share failed:", e);
      toast(e instanceof Error ? e.message : "Couldn't make the filters file");
    } finally {
      setSharingFile(false);
    }
  };

  const filterList = (
    <>
    <Card>
      <Text className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-1">Import them all at once</Text>
      <View style={{ gap: 10 }}>
        <Text className="text-meta text-muted-foreground leading-5">
          Arth makes a Gmail filters file that forwards every bank, card and investment sender to the inbox below. Send it to your computer, then in Gmail on the web: Settings → Filters and Blocked Addresses → Import filters → Create filters.
        </Text>
        <Input label="Forward to (the inbox Arth reads)" value={forwardTo} onChangeText={setForwardTo} placeholder="name@gmail.com" autoCapitalize="none" autoCorrect={false} keyboardType="email-address" autoComplete="off" />
        <Button title="Share filters file" variant="outline" onPress={shareFilters} loading={sharingFile} disabled={sharingFile || !isForwardAddress(forwardTo)} />
        <Text className="text-label text-muted-foreground leading-5">
          Add and confirm this address under Forwarding and POP/IMAP first, or Gmail won’t take the file. Importing adds filters next to yours: your own labels and archiving keep working. Gmail imports filters only on a computer, not in the phone app.
        </Text>
        <Text className="text-label text-muted-foreground leading-5">
          Want to choose the senders yourself? In Gmail, export your filters, add “Forward to” on the ones you want, and import the file back. Or make the file on a computer at souravbaid.com/gmail-filters.
        </Text>
      </View>
    </Card>
    <Card>
      <Pressable onPress={() => setOneAtATime((v) => !v)} className="flex-row items-center" accessibilityRole="button" accessibilityState={{ expanded: oneAtATime }}>
        <Text className="text-xs font-semibold uppercase tracking-wider text-muted-foreground flex-1">Or make them one at a time</Text>
        <Ionicons name={oneAtATime ? "chevron-up" : "chevron-down"} size={16} color={theme.mutedForeground} />
      </Pressable>
      {oneAtATime && (
      <>
      <Text className="text-meta text-muted-foreground leading-5 mb-2 mt-1">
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
      </>
      )}
    </Card>
    </>
  );

  return (
    <ScreenContainer padTop={false}>
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40, gap: 12 }} keyboardShouldPersistTaps="handled">
        {onlyFilters ? filterList : null}

        {!onlyFilters && !reconnect && (() => {
          const at = WIZARD.findIndex((w) => w.step === step);
          if (at < 0) return null;
          return (
            <View style={{ gap: 6 }} accessibilityLabel={`Step ${at + 1} of ${WIZARD.length}: ${WIZARD[at].title}`}>
              <Text className="text-label font-semibold text-muted-foreground">
                Step {at + 1} of {WIZARD.length} · {WIZARD[at].title}
              </Text>
              <View className="flex-row" style={{ gap: 4 }}>
                {WIZARD.map((w, i) => (
                  <View key={w.step} className="flex-1 rounded-full" style={{ height: 4, backgroundColor: i <= at ? theme.primary : theme.border }} />
                ))}
              </View>
            </View>
          );
        })()}

        {!onlyFilters && step === "consent" && (
          <>
            <Card>
              <View style={{ gap: 10 }}>
                <Text className="text-body font-semibold text-foreground">What Arth reads</Text>
                <Text className="text-meta text-muted-foreground leading-5">
                  A separate Gmail inbox you make for Arth, never your main one. It sees the sender, subject, date and attachment names of each email there, and reads only emails from banks, card companies, fund houses, brokers, insurers, depositories, registrars, wallets and pension funds, with their PDF or Excel statements.
                </Text>
                <Text className="text-body font-semibold text-foreground">What it never does</Text>
                <Text className="text-meta text-muted-foreground leading-5">
                  Send, delete, move or mark any email, or open links. The inbox is opened read-only.
                </Text>
                <Text className="text-body font-semibold text-foreground">Where your data stays</Text>
                <Text className="text-meta text-muted-foreground leading-5">
                  On this phone. Arth talks to Gmail directly, with no server of ours in between. The app password is kept in the phone’s secure storage, and in backups only if you choose to save it in your Vault.
                </Text>
                <Text className="text-body font-semibold text-foreground">How to stop</Text>
                <Text className="text-meta text-muted-foreground leading-5">Disconnect on the Bank emails page, then delete the app password in your Google Account.</Text>
                <View className="flex-row" style={{ gap: 8 }}>
                  <LearnMoreChip contextKey="bank-emails" label="How bank emails work" />
                </View>
              </View>
            </Card>
            <View className="flex-row" style={{ gap: 8 }}>
              <View className="flex-1">
                <Button title="No thanks" variant="outline" onPress={() => router.back()} />
              </View>
              <View className="flex-1">
                <Button title="Agree" onPress={() => setStep("google")} />
              </View>
            </View>
          </>
        )}

        {!onlyFilters && step === "google" && (
          <>
            <Card>
              <Text className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-1">About 10 minutes</Text>
              <Text className="text-meta text-muted-foreground leading-5 mb-2">
                A separate inbox keeps the worst case small: if its app password ever leaked, only bank emails would be exposed, never your main mailbox.
              </Text>
              {GOOGLE_LINKS.slice(0, 3).map((l, i) => (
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
            </Card>
            <Button title="Done, next" onPress={() => setStep("forward")} />
          </>
        )}

        {!onlyFilters && step === "forward" && (
          <>
            <Card>
              <Text className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-1">In your main Gmail</Text>
              <Pressable
                onPress={() => void Linking.openURL(GOOGLE_LINKS[3].url)}
                className="flex-row items-center py-3"
                accessibilityRole="link"
              >
                <Text className="text-body font-semibold mr-3" style={{ color: theme.primary }}>1</Text>
                <Text className="text-body text-foreground flex-1">Add the new address for forwarding</Text>
                <Ionicons name="open-outline" size={14} color={theme.mutedForeground} />
              </Pressable>
              <View className="flex-row items-center py-3" style={{ borderTopWidth: 1, borderTopColor: theme.border }}>
                <Text className="text-body font-semibold mr-3" style={{ color: theme.primary }}>2</Text>
                <Text className="text-body text-foreground flex-1">Confirm it with the code Google emails to the new inbox</Text>
              </View>
              <View className="flex-row items-center py-3" style={{ borderTopWidth: 1, borderTopColor: theme.border }}>
                <Text className="text-body font-semibold mr-3" style={{ color: theme.primary }}>3</Text>
                <Text className="text-body text-foreground flex-1">Add the filters below, so bank emails are forwarded</Text>
              </View>
            </Card>
            {filterList}
            <Button
              title="Done, next"
              onPress={() => {
                // The inbox typed for the filters file is the one to sign in to: don't ask twice.
                if (!address.trim() && isForwardAddress(forwardTo)) setAddress(forwardTo.trim());
                setStep("login");
              }}
            />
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
                {vaulted && password.replace(/\s+/g, "") !== vaulted ? (
                  <Button title="Use the password saved in your Vault" variant="outline" onPress={() => setPassword(vaulted)} />
                ) : null}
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
            <Card>
              <View className="flex-row items-center">
                <View className="flex-1 mr-3">
                  <Text className="text-body font-medium text-foreground">Save in Vault</Text>
                  <Text className="text-label text-muted-foreground mt-0.5 leading-5">
                    Keeps an encrypted copy in your Vault, so after restoring a backup you can reconnect without a new app password. The copy is then in your backups too: anyone with a backup file and its passphrase could read this inbox.
                  </Text>
                </View>
                <Switch
                  value={saveToVault}
                  onValueChange={(v) => {
                    vaultTouched.current = true;
                    setSaveToVault(v);
                  }}
                  trackColor={{ false: theme.border, true: theme.primary }}
                  thumbColor={saveToVault ? "#FFFFFF" : theme.faintForeground}
                  accessibilityLabel="Save the app password in your Vault"
                />
              </View>
            </Card>
            <Button title="Save and start checking" onPress={finish} />
          </>
        )}
        {/* Back a step inside the wizard (not from where it started). */}
        {!onlyFilters && step !== "consent" && step !== "test" && !(reconnect && step === "login") && (
          <Button
            title="Back"
            variant="ghost"
            onPress={() => {
              const at = WIZARD.findIndex((w) => w.step === step);
              if (at > 0) setStep(WIZARD[at - 1].step);
            }}
          />
        )}
      </ScrollView>
    </ScreenContainer>
  );
}
