import { useCallback, useRef, useState } from "react";
import { KeyboardAvoidingView, ScrollView, Share, View } from "react-native";
import { Stack, useFocusEffect, useLocalSearchParams } from "expo-router";
import { captureRef } from "react-native-view-shot";
import { UpiRequestCard } from "@/components/hisaab/UpiRequestCard";
import { Button, Chip, Input, LoadingState, ScreenContainer, Text } from "@/components/ui";
import { FormGroup } from "@/components/ui/FormParts";
import { LoadFailed } from "@/components/ui/ListToolbar";
import { DEFAULT_USER_ID } from "@/constants/app";
import { useAlert } from "@/hooks/use-alert";
import { normaliseUpiId } from "@/services/account-upi";
import { getPerson, getPersonBalance } from "@/services/hisaab";
import { markReminded } from "@/services/settle-up-check";
import { shareFile } from "@/services/share-file";
import { getMyUpiIds, parseUpiAmount, setReceiveUpiId, upiAmountText } from "@/services/upi-pay";
import { logger } from "@/utils/logger";

/** Ask someone who owes you to pay over UPI: a QR code with your UPI ID and the amount, to show or send. */
export default function UpiRequestScreen() {
  const { personId } = useLocalSearchParams<{ personId: string }>();
  const alert = useAlert();
  const card = useRef<View>(null);
  const filled = useRef(false);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [name, setName] = useState("");
  const [amount, setAmount] = useState("");
  const [ids, setIds] = useState<string[]>([]);
  const [upiId, setUpiId] = useState("");
  const [sharing, setSharing] = useState(false);

  const load = useCallback(async () => {
    try {
      const [person, balance, mine] = await Promise.all([getPerson(personId), getPersonBalance(personId), getMyUpiIds(DEFAULT_USER_ID)]);
      setName(person?.name ?? "");
      setIds(mine);
      if (!filled.current) {
        filled.current = true;
        setAmount(balance > 0 ? String(Math.round(balance * 100) / 100) : "");
        setUpiId(mine[0] ?? "");
      }
      setState(person ? "ready" : "failed");
    } catch {
      setState("failed");
    }
  }, [personId]);
  useFocusEffect(useCallback(() => void load(), [load]));

  if (state !== "ready") {
    return (
      <ScreenContainer padTop={false}>
        {state === "loading" ? <LoadingState message="Loading..." icon="people-outline" /> : <LoadFailed onRetry={load} />}
      </ScreenContainer>
    );
  }

  const firstName = name.trim().split(/\s+/)[0] || name;
  const value = parseUpiAmount(amount);
  const payTo = normaliseUpiId(upiId);
  const ready = value > 0 && !!payTo;

  const sharePicture = async () => {
    if (!payTo) return;
    setSharing(true);
    try {
      setReceiveUpiId(payTo);
      const uri = await captureRef(card, { format: "png", quality: 1, result: "tmpfile" });
      await shareFile(uri, { mimeType: "image/png", dialogTitle: `Send to ${firstName}` });
      markReminded(personId);
    } catch (e) {
      logger.warn("UPI QR share failed:", e);
      alert("Couldn't share the picture", "Send it as a message instead, or let them scan it from your screen.");
    } finally {
      setSharing(false);
    }
  };

  const shareMessage = async () => {
    if (!payTo) return;
    try {
      setReceiveUpiId(payTo);
      await Share.share({ message: `Hi ${firstName}, ${upiAmountText(value)} is pending on our hisaab. You can pay me on UPI: ${payTo}. Thanks!` });
      markReminded(personId);
    } catch (e) {
      logger.warn("UPI request message failed:", e);
    }
  };

  return (
    <ScreenContainer padTop={false}>
      <Stack.Screen options={{ title: `Ask ${firstName}` }} />
      <KeyboardAvoidingView behavior="padding" className="flex-1">
        <ScrollView className="flex-1" keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 16, paddingBottom: 40, gap: 12 }}>
          {ready ? (
            <>
              <UpiRequestCard ref={card} upiId={payTo} amount={value} />
              <View className="flex-row" style={{ gap: 8 }}>
                <Button title="Send picture" className="flex-1" loading={sharing} onPress={() => void sharePicture()} />
                <Button title="Send message" variant="outline" className="flex-1" onPress={() => void shareMessage()} />
              </View>
            </>
          ) : null}
          <FormGroup icon="qr-code-outline" title="Ask by UPI" hint={`${firstName} scans the code, or pays your UPI ID`}>
            <Input label="Amount" prefix="₹" value={amount} onChangeText={setAmount} keyboardType="numeric" formula placeholder="0" />
            <Input
              label="Your UPI ID"
              value={upiId}
              onChangeText={setUpiId}
              autoCapitalize="none"
              autoCorrect={false}
              placeholder="e.g. name@okicici"
              error={upiId.trim() && !payTo ? "It should look like name@okicici" : undefined}
              maxLength={100}
            />
            {ids.length > 1 && (
              <View className="flex-row flex-wrap" style={{ gap: 8 }}>
                {ids.map((id) => (
                  <Chip key={id} label={id} on={payTo === id} onPress={() => setUpiId(id)} />
                ))}
              </View>
            )}
            <Text className="text-label text-muted-foreground">
              When the money arrives, open that credit and tap Mark as settlement to clear it from {firstName}&apos;s hisaab.
            </Text>
          </FormGroup>
        </ScrollView>
      </KeyboardAvoidingView>
    </ScreenContainer>
  );
}
