import { useState } from "react";
import { Platform, ScrollView, View } from "react-native";
import * as Clipboard from "expo-clipboard";
import { Button, Card, EmptyState, Input, ScreenContainer, Text } from "@/components/ui";
import { getFlag } from "@/services/feature-flags";
import { isMailConnectionAvailable } from "../../modules/arth-mail";
import { runImapSpike, spikeSummary, type SpikeEmail, type SpikeReport, type SpikeStep } from "@/services/email/imap-spike";

/**
 * Settings → Email connection test (Search "imap"): the IMAP spike, docs/EMAIL_IMAP_PROPOSAL.md
 * section 17. Behind the email_reading flag, Android only. It reads the newest emails' headers
 * from a Gmail inbox and checks what stage 2 depends on. Nothing is saved: the address and app
 * password live only in this screen while it's open.
 */

const VERDICT_WORDS: Record<SpikeEmail["facts"]["verdict"], string> = {
  signed: "Signed",
  signed_before_forwarding: "Signed before forwarding (ARC)",
  not_confirmed: "Not confirmed",
};

function StepRow({ step }: { step: SpikeStep }) {
  return (
    <View className="py-2 border-b border-border" accessibilityLabel={`${step.name}: ${step.ok ? "passed" : "failed"}. ${step.detail}`}>
      <Text className={`text-body font-semibold ${step.ok ? "text-success" : "text-danger"}`}>
        {step.ok ? "✓" : "✗"} {step.name}
      </Text>
      <Text className="text-meta text-muted-foreground leading-5">{step.detail}</Text>
    </View>
  );
}

function EmailRow({ email }: { email: SpikeEmail }) {
  const f = email.facts;
  const sigs = (list: typeof f.dkim) => (list.length ? list.map((s) => `${s.result} (${s.domain ?? "no domain"})`).join(", ") : "none");
  return (
    <View className="py-2 border-b border-border">
      <Text className="text-body text-foreground" numberOfLines={1}>
        {email.subject || "(no subject)"}
      </Text>
      <Text className="text-meta text-muted-foreground">
        From {f.fromDomain ?? "?"} · UID {email.uid}
      </Text>
      <Text className={`text-meta font-semibold ${f.verdict === "not_confirmed" ? "text-warning" : "text-success"}`}>{VERDICT_WORDS[f.verdict]}</Text>
      <Text className="text-label text-muted-foreground leading-5">
        {f.why}
        {"\n"}Top check by {f.topAuthBy ?? "nobody"} · DKIM {sigs(f.dkim)} · ARC {f.arc ?? "none"}
        {f.arcSets.map((s) => `\nARC i=${s.instance}: sealed by ${s.sealedBy ?? "?"} (cv=${s.cv ?? "?"}), DKIM ${sigs(s.dkim)} recorded by ${s.recordedBy ?? "?"}`).join("")}
      </Text>
    </View>
  );
}

export default function EmailSpikeScreen() {
  const [address, setAddress] = useState("");
  const [password, setPassword] = useState("");
  const [count, setCount] = useState("20");
  const [running, setRunning] = useState(false);
  const [steps, setSteps] = useState<SpikeStep[]>([]);
  const [report, setReport] = useState<SpikeReport | null>(null);
  const [showLog, setShowLog] = useState(false);
  const [copied, setCopied] = useState(false);

  if (!getFlag("email_reading") || Platform.OS !== "android" || !isMailConnectionAvailable) {
    return (
      <ScreenContainer padTop={false}>
        <EmptyState icon="mail-outline" title="Not in this build" subtitle="The email connection test is only in test builds for Android." />
      </ScreenContainer>
    );
  }

  const run = async () => {
    setRunning(true);
    setSteps([]);
    setReport(null);
    setCopied(false);
    try {
      const r = await runImapSpike({
        address,
        appPassword: password,
        count: Number(count) || 20,
        onStep: (s) => setSteps((prev) => [...prev, s]),
      });
      setReport(r);
    } finally {
      setRunning(false);
    }
  };

  return (
    <ScreenContainer padTop={false}>
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40, gap: 12 }} keyboardShouldPersistTaps="handled">
        <Text className="text-meta text-muted-foreground leading-5">
          Checks that Arth can read a Gmail inbox safely: an encrypted connection to Gmail only, read-only, and whether each email's sender can be confirmed.
          Use the separate inbox you'd give Arth, with an app password (Google Account → Security → App passwords). Nothing here is saved.
        </Text>
        <Card>
          <View style={{ gap: 12 }}>
            <Input label="Gmail address" value={address} onChangeText={setAddress} autoCapitalize="none" autoCorrect={false} keyboardType="email-address" autoComplete="off" />
            <Input label="App password" value={password} onChangeText={setPassword} secureTextEntry autoCapitalize="none" autoCorrect={false} autoComplete="off" />
            <Input label="How many of the newest emails" value={count} onChangeText={setCount} keyboardType="number-pad" />
            <Button title={running ? "Checking…" : "Run the test"} onPress={run} loading={running} disabled={running || !address.includes("@") || password.replace(/\s+/g, "").length < 8} />
          </View>
        </Card>

        {steps.length > 0 && (
          <Card>
            {steps.map((s, i) => (
              <StepRow key={i} step={s} />
            ))}
          </Card>
        )}

        {report && report.emails.length > 0 && (
          <Card>
            <Text className="text-xs font-semibold uppercase tracking-wider text-muted-foreground pb-1">Emails, newest first</Text>
            {report.emails.map((e) => (
              <EmailRow key={e.uid} email={e} />
            ))}
          </Card>
        )}

        {report && (
          <>
            <Button
              title={copied ? "Copied" : "Copy summary for Claude"}
              variant="outline"
              onPress={async () => {
                await Clipboard.setStringAsync(spikeSummary(report));
                setCopied(true);
              }}
            />
            <Text className="text-label text-muted-foreground leading-5">The summary has the steps and, for each email, only domains and check results. No addresses, subjects or passwords.</Text>
            <Button title={showLog ? "Hide what was sent" : "Show what was sent"} variant="ghost" onPress={() => setShowLog((v) => !v)} />
            {showLog && (
              <Card>
                <Text className="text-label text-muted-foreground font-mono">{report.log.join("\n")}</Text>
              </Card>
            )}
          </>
        )}
      </ScrollView>
    </ScreenContainer>
  );
}
