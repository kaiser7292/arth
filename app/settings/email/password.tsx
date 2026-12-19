import { GroupLabel } from "@/components/ui/LinkRow";
import { useEffect, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Button, Card, Input, ScreenContainer, Text, useToast } from "@/components/ui";
import { useTheme } from "@/hooks/use-theme";
import { accountChoicesForSender, preselectedAccount, saveStatementPassword, statementPasswordHint, type AccountChoice } from "@/services/email/passwords";
import { retryStatement } from "@/services/email/email-check";
import { getEmailMessagesByIds, skipStatement, type EmailMessageRow } from "@/services/email/store";
import { logger } from "@/utils/logger";

/**
 * A statement from email that needs you (docs/EMAIL_IMAP_PROPOSAL.md 10.1–10.3): which account it
 * is, and its PDF password. The password goes to the Vault for that account, replacing an old one,
 * and Arth fetches the statement again from the inbox to read it. Full page: it involves typing.
 */
export default function StatementPasswordScreen() {
  const router = useRouter();
  const theme = useTheme();
  const toast = useToast();
  const { emailId } = useLocalSearchParams<{ emailId: string }>();
  const [email, setEmail] = useState<EmailMessageRow | null>(null);
  const [accounts, setAccounts] = useState<AccountChoice[]>([]);
  const [accountId, setAccountId] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      try {
        const rows = await getEmailMessagesByIds(emailId ? [emailId] : []);
        const e = rows.get(emailId ?? "") ?? null;
        setEmail(e);
        const choices = await accountChoicesForSender(e?.sender ?? null);
        setAccounts(choices);
        setAccountId(preselectedAccount(choices, e?.account_id ?? null));
      } catch (e) {
        logger.warn("[email] statement page load failed", e);
        setMessage("Couldn't load this statement. Go back and try again.");
      }
    })();
  }, [emailId]);

  const needsPassword = email?.status === "needs_password";
  const unread = email?.status === "couldnt_read";

  // Why the last try failed, as Arth saved it, so you don't have to dig in Scan history.
  const latestReason = async (fallback: string) => {
    if (!email) return fallback;
    const row = (await getEmailMessagesByIds([email.id]).catch(() => new Map<string, EmailMessageRow>())).get(email.id);
    if (row) setEmail(row);
    return row?.reason ? `${fallback} ${row.reason}` : fallback;
  };

  const save = async () => {
    if (!email || !accountId) return;
    setBusy(true);
    setMessage(null);
    try {
      const account = accounts.find((a) => a.id === accountId);
      if (password.trim()) await saveStatementPassword(accountId, password.trim(), account?.label ?? "Account");
      // The account you picked is used, and remembered by the statement's digits (auto-reconcile saves the mapping).
      const status = await retryStatement(email.id, accountId);
      if (status === "reconciled" || status === "handled") {
        toast("Statement read");
        router.back();
      } else if (status === "needs_password") {
        setMessage(await latestReason("That password didn't open it. Banks explain their password rule in the email."));
      } else if (status === "needs_look") {
        setMessage(await latestReason("Arth still can't tell which account it is."));
      } else if (status === null) {
        setMessage("Arth couldn’t fetch the statement from your inbox. Check the connection on the Bank emails page, then try again. The password is saved.");
      } else {
        setMessage(await latestReason("Arth couldn't read it."));
      }
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Couldn't fetch the statement again. Check the internet connection.");
    } finally {
      setBusy(false);
    }
  };

  const skip = async () => {
    if (!email) return;
    try {
      toast((await skipStatement(email.id)) ? "Statement skipped" : "This statement no longer needs you");
      router.back();
    } catch (e) {
      logger.warn("[email] skipping a statement failed", e);
      setMessage("Couldn't skip it. Try again.");
    }
  };

  return (
    <ScreenContainer padTop={false}>
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40, gap: 12 }} keyboardShouldPersistTaps="handled">
        <Card>
          <Text className="text-body font-semibold text-foreground">{email?.subject ?? "Statement"}</Text>
          <Text className="text-meta text-muted-foreground mt-0.5">{email?.attachment_name ?? ""}</Text>
          {email?.reason ? <Text className="text-meta text-warning mt-1.5 leading-5">{email.reason}</Text> : null}
        </Card>
        <View>
          <GroupLabel>Which account</GroupLabel>
        <Card>
          {!accountId ? <Text className="text-label text-muted-foreground mb-1 leading-5">Choose the account this statement belongs to. Its password is saved for that account.</Text> : null}
          {accounts.map((a, i) => (
            <Pressable
              key={a.id}
              onPress={() => setAccountId(a.id)}
              className="flex-row items-center py-2.5"
              style={i ? { borderTopWidth: 1, borderTopColor: theme.border } : undefined}
              accessibilityRole="radio"
              accessibilityState={{ selected: accountId === a.id }}
            >
              <Ionicons name={accountId === a.id ? "radio-button-on" : "radio-button-off"} size={18} color={accountId === a.id ? theme.primary : theme.mutedForeground} />
              <Text className="text-body text-foreground ml-2 flex-1">
                {a.label}
                {a.digits ? ` ••${a.digits.slice(-4)}` : ""}
              </Text>
            </Pressable>
          ))}
        </Card>
        </View>
        <Card>
          <View style={{ gap: 8 }}>
            <Input
              label={needsPassword ? "Statement password" : "Statement password (if it has one)"}
              value={password}
              onChangeText={setPassword}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="off"
            />
            {(() => {
              const hint = statementPasswordHint(email?.bank ?? null, accounts.find((a) => a.id === accountId)?.type ?? null);
              return hint ? <Text className="text-label text-foreground leading-5">{hint}</Text> : null;
            })()}
            <Text className="text-label text-muted-foreground leading-5">Saved in your Vault for this account, so the next statement opens by itself.</Text>
          </View>
        </Card>
        {message ? <Text className="text-meta text-danger leading-5">{message}</Text> : null}
        <View className="flex-row" style={{ gap: 8 }}>
          <View className="flex-1">
            <Button title="Skip" variant="outline" onPress={() => void skip()} disabled={busy || !email} />
          </View>
          <View className="flex-1">
            <Button title={busy ? "Reading…" : unread && !password.trim() ? "Try again" : "Save and read"} onPress={save} loading={busy} disabled={busy || !accountId || (needsPassword && !password.trim())} />
          </View>
        </View>
        <Text className="text-label text-muted-foreground text-center leading-5">Not an account statement, or not one you want read? It stays in Scan history.</Text>
      </ScrollView>
    </ScreenContainer>
  );
}
