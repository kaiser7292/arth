import { useCallback, useRef, useState } from "react";
import { KeyboardAvoidingView, Linking, Pressable, ScrollView, View } from "react-native";
import { Stack, useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import * as Clipboard from "expo-clipboard";
import Ionicons from "@expo/vector-icons/Ionicons";
import { AccountPickerSheet } from "@/components/expense/AccountPickerSheet";
import { Button, Card, Chip, Input, LoadingState, ScreenContainer, Text, useToast } from "@/components/ui";
import { FormFooter, FormGroup } from "@/components/ui/FormParts";
import { LoadFailed } from "@/components/ui/ListToolbar";
import { useAlert } from "@/hooks/use-alert";
import { useTheme } from "@/hooks/use-theme";
import { normaliseUpiId } from "@/services/account-upi";
import { getAccountById } from "@/services/financial-account";
import { getPerson, getPersonBalance, updatePerson, type HisaabPerson } from "@/services/hisaab";
import {
  buildUpiLink,
  clearUpiPayment,
  confirmUpiPayment,
  getPendingUpiPayment,
  parseUpiAmount,
  startUpiPayment,
  type PendingUpiPayment,
} from "@/services/upi-pay";
import { formatError } from "@/utils/error-message";
import { formatAmount } from "@/utils/format";

/**
 * Pay someone back over UPI: opens GPay, PhonePe, Paytm… with them and the amount filled in, then
 * asks whether it went through and records it. UPI apps sometimes refuse a payment to a person that
 * was started from another app, so the details can also be copied.
 */
export default function UpiPayScreen() {
  const { personId } = useLocalSearchParams<{ personId: string }>();
  const router = useRouter();
  const alert = useAlert();
  const toast = useToast();
  const theme = useTheme();

  const [person, setPerson] = useState<HisaabPerson | null>(null);
  const [owed, setOwed] = useState(0);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [pending, setPending] = useState<PendingUpiPayment | null>(null);
  const [amount, setAmount] = useState("");
  const [upiId, setUpiId] = useState("");
  const [accountId, setAccountId] = useState<string | null>(null);
  const [accountLabel, setAccountLabel] = useState("");
  const [picking, setPicking] = useState(false);
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  const filled = useRef(false);

  const load = useCallback(async () => {
    try {
      const [p, balance] = await Promise.all([getPerson(personId), getPersonBalance(personId)]);
      const owe = Math.max(0, Math.round(-balance * 100) / 100);
      setPerson(p);
      setOwed(owe);
      setPending(getPendingUpiPayment(personId));
      // Only the first time: coming back from the UPI app must not undo what was typed.
      if (!filled.current) {
        filled.current = true;
        setAmount(owe > 0 ? String(owe) : "");
        setUpiId(p?.upi_id ?? "");
      }
      setState(p ? "ready" : "failed");
    } catch {
      setState("failed");
    }
  }, [personId]);
  useFocusEffect(useCallback(() => void load(), [load]));

  if (state === "loading") {
    return (
      <ScreenContainer padTop={false}>
        <LoadingState message="Loading..." icon="people-outline" />
      </ScreenContainer>
    );
  }
  if (state === "failed" || !person) {
    return (
      <ScreenContainer padTop={false}>
        <LoadFailed onRetry={load} />
      </ScreenContainer>
    );
  }

  const firstName = person.name.trim().split(/\s+/)[0] || person.name;
  const value = parseUpiAmount(amount);
  const payee = normaliseUpiId(upiId);
  const valid = value > 0 && !!payee;

  /** Remember their UPI ID and that a payment is under way, so the answer is asked for even if Arth gets closed. */
  const begin = async (to: string) => {
    if (to !== person.upi_id) {
      await updatePerson(person.id, { upi_id: to });
      setPerson({ ...person, upi_id: to });
    }
    setPending(startUpiPayment({ personId: person.id, upiId: to, amount: value, accountId }));
  };

  const pay = async () => {
    if (!payee || value <= 0 || busy.current) return;
    busy.current = true;
    try {
      const link = buildUpiLink({ upiId: payee, name: person.name, amount: value, note: "Hisaab" });
      await begin(payee);
      try {
        await Linking.openURL(link);
      } catch {
        clearUpiPayment(person.id);
        setPending(null);
        alert("Couldn't open a UPI app", "No app on this phone took the payment. You can copy the UPI ID and pay from your UPI app yourself.");
      }
    } catch (e) {
      alert("Couldn't start the payment", formatError("Pay", e));
    } finally {
      busy.current = false;
    }
  };

  const copy = async (text: string, what: string) => {
    await Clipboard.setStringAsync(text);
    toast(`${what} copied`);
  };

  const payMyself = async () => {
    if (!payee || value <= 0 || busy.current) return;
    busy.current = true;
    try {
      await begin(payee);
      await copy(payee, "UPI ID");
    } catch (e) {
      alert("Couldn't copy", formatError("Copy", e));
    } finally {
      busy.current = false;
    }
  };

  const record = async () => {
    if (!pending || busy.current) return;
    busy.current = true;
    setSaving(true);
    try {
      if (!(await confirmUpiPayment(pending))) {
        setPending(getPendingUpiPayment(person.id));
        busy.current = false;
        setSaving(false);
        alert("Nothing recorded", `This payment was already answered, or it's more than three days old. Check ${firstName}'s ledger; if it's missing, add it with Settle.`);
        return;
      }
      toast(`Recorded ${formatAmount(pending.amount)} to ${firstName}`);
      // Stays busy: the buttons must not come back to life while the screen closes.
      router.back();
    } catch (e) {
      alert("Couldn't record it", formatError("Record", e));
      busy.current = false;
      setSaving(false);
    }
  };

  if (pending) {
    return (
      <ScreenContainer padTop={false}>
        <Stack.Screen options={{ title: `Pay ${firstName}` }} />
        <ScrollView className="flex-1" contentContainerStyle={{ padding: 16, paddingBottom: 40, gap: 12 }}>
          <Card>
            <View className="items-center">
              <View className="w-14 h-14 rounded-pill items-center justify-center mb-3" style={{ backgroundColor: theme.alpha("primary", 0.1) }}>
                <Ionicons name="paper-plane-outline" size={26} color={theme.primary} />
              </View>
              <Text className="text-heading font-semibold text-foreground text-center">Did the payment go through?</Text>
              <Text className="text-body text-muted-foreground text-center mt-1">
                {formatAmount(pending.amount)} to {person.name}
              </Text>
            </View>
            <View className="flex-row mt-5" style={{ gap: 8 }}>
              <View className="flex-1">
                <Button
                  title="No, it didn't"
                  variant="outline"
                  disabled={saving}
                  onPress={() => {
                    clearUpiPayment(person.id);
                    setPending(null);
                  }}
                />
              </View>
              <View className="flex-1">
                <Button title="Yes, record it" loading={saving} onPress={() => void record()} />
              </View>
            </View>
            <Text className="text-label text-muted-foreground text-center mt-3">
              It counts as spending, like any other payment. Your bank&apos;s SMS about it won&apos;t be added twice.
            </Text>
          </Card>
          {person.upi_id ? (
            <Card>
              <Text className="text-body font-semibold text-foreground">The app wouldn&apos;t pay?</Text>
              <Text className="text-meta text-muted-foreground mt-1">
                Some UPI apps block payments to a person when another app starts them. Copy these, pay in your UPI app, then come back here.
              </Text>
              <View className="flex-row mt-3" style={{ gap: 8 }}>
                <Button title="Copy UPI ID" variant="outline" className="flex-1" onPress={() => void copy(person.upi_id!, "UPI ID")} />
                <Button title="Copy amount" variant="outline" className="flex-1" onPress={() => void copy(String(pending.amount), "Amount")} />
              </View>
            </Card>
          ) : null}
        </ScrollView>
      </ScreenContainer>
    );
  }

  return (
    <ScreenContainer padTop={false}>
      <Stack.Screen options={{ title: `Pay ${firstName}` }} />
      <KeyboardAvoidingView behavior="padding" className="flex-1">
        <ScrollView className="flex-1" keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 16, paddingBottom: 24 }}>
          <FormGroup icon="paper-plane-outline" title="Pay by UPI" hint={owed > 0 ? `You owe ${firstName} ${formatAmount(owed)}` : `You don't owe ${firstName} anything right now`}>
            <Input label="Amount" prefix="₹" value={amount} onChangeText={setAmount} keyboardType="numeric" formula placeholder="0" />
            {owed > 0 && (
              <View className="flex-row">
                <Chip label={`Full ${formatAmount(owed)}`} on={value === owed} onPress={() => setAmount(String(owed))} />
              </View>
            )}
            <Input
              label={`${firstName}'s UPI ID`}
              value={upiId}
              onChangeText={setUpiId}
              autoCapitalize="none"
              autoCorrect={false}
              placeholder="e.g. name@okicici"
              error={upiId.trim() && !payee ? "It should look like name@okicici" : undefined}
              maxLength={100}
            />
            <View>
              <Text className="text-label font-semibold text-muted-foreground mb-1.5">Paid from (optional)</Text>
              <Pressable
                onPress={() => setPicking(true)}
                className="flex-row items-center rounded-control border bg-card px-3"
                style={{ height: 52, gap: 10, borderColor: accountId ? theme.primary : theme.border }}
                accessibilityRole="button"
                accessibilityLabel={accountLabel ? `Paid from ${accountLabel}` : "Choose the account you pay from"}
              >
                <Ionicons name="wallet-outline" size={18} color={accountId ? theme.primary : theme.mutedForeground} />
                <Text className="flex-1 text-body" style={{ color: accountId ? theme.foreground : theme.mutedForeground }} numberOfLines={1}>
                  {accountLabel || "From the bank's SMS"}
                </Text>
                {accountId ? (
                  <Pressable
                    onPress={() => {
                      setAccountId(null);
                      setAccountLabel("");
                    }}
                    hitSlop={8}
                    accessibilityRole="button"
                    accessibilityLabel="Clear the account"
                  >
                    <Ionicons name="close-circle" size={18} color={theme.mutedForeground} />
                  </Pressable>
                ) : (
                  <Ionicons name="chevron-forward" size={16} color={theme.faintForeground} />
                )}
              </Pressable>
            </View>
            <Text className="text-label text-muted-foreground">
              Arth opens your UPI app with this filled in. You check the name and pay there; Arth never moves money itself.
            </Text>
            <Button title="Copy the UPI ID and pay myself" variant="ghost" disabled={!valid} onPress={() => void payMyself()} />
          </FormGroup>
        </ScrollView>
        <FormFooter primary={value > 0 ? `Pay ${formatAmount(value)}` : "Pay"} onPrimary={() => void pay()} onCancel={() => router.back()} disabled={!valid} />
      </KeyboardAvoidingView>
      <AccountPickerSheet
        visible={picking}
        title="Paid from which account?"
        filterTypes={["savings", "wallet"]}
        onClose={() => setPicking(false)}
        onSelect={(id) => {
          setPicking(false);
          setAccountId(id);
          setAccountLabel("Selected account");
          getAccountById(id)
            .then((a) => a && setAccountLabel(a.account_label || `${a.bank_name} ****${a.account_identifier}`))
            .catch(() => {});
        }}
      />
    </ScreenContainer>
  );
}
