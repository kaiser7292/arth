import { useEffect, useState } from "react";
import { ScrollView, View } from "react-native";
import { Button, Input, Segmented, Sheet, Text } from "@/components/ui";
import { addCorrectedToCatchUp, digitsInMessage, type CorrectResult, type ScanMessage } from "@/services/sms/correct-reading";
import { logger } from "@/utils/logger";

export interface CorrectReadingTarget {
  message: ScanMessage;
  amount: number | null;
  merchant: string | null;
  /** What Arth read it as ("debit", "upi_credit", "balance_inquiry"...). */
  type: string | null;
}

const DIRECTION = [
  { value: "debit" as const, label: "Money out", icon: "arrow-up-outline" as const },
  { value: "credit" as const, label: "Money in", icon: "arrow-down-outline" as const },
];

/** Arth's reading, as money in or out: anything credit-like is in, everything else out. */
export function directionOf(type: string | null): "debit" | "credit" {
  return type && /credit|refund|received/i.test(type) ? "credit" : "debit";
}

/**
 * Scan history: correct how Arth read a bank message and add it to Catch Up. A full-screen page
 * (a form you type into). The message stays on screen so the numbers can be checked against it.
 */
export function CorrectReadingSheet({
  target,
  onClose,
  onDone,
}: {
  target: CorrectReadingTarget | null;
  onClose: () => void;
  onDone: (result: CorrectResult) => void;
}) {
  const [type, setType] = useState<"debit" | "credit">("debit");
  const [amount, setAmount] = useState("");
  const [merchant, setMerchant] = useState("");
  const [last4, setLast4] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!target) return;
    setType(directionOf(target.type));
    setAmount(target.amount != null && target.amount > 0 ? String(target.amount) : "");
    setMerchant(target.merchant ?? "");
    setLast4(digitsInMessage(target.message.body) ?? "");
    setError(null);
  }, [target]);

  const save = async () => {
    if (!target) return;
    const value = Number(amount.replace(/,/g, ""));
    if (!(value > 0)) {
      setError("Enter the amount from the message.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const res = await addCorrectedToCatchUp(target.message, { type, amount: value, merchant: merchant || null, last4: last4 || null });
      if (res.kind === "not_added") setError(res.note);
      else onDone(res);
    } catch (e) {
      logger.warn("Correcting a reading failed", e);
      setError(e instanceof Error ? e.message : "Couldn't add it. Try again.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Sheet visible={target != null} onClose={onClose} page title="Correct this message">
      <ScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 32 }} keyboardShouldPersistTaps="handled">
        <View className="bg-card rounded-control p-3 mb-4">
          <Text className="text-label text-foreground leading-[18px]" selectable>
            {target?.message.body ?? ""}
          </Text>
        </View>
        <Segmented options={DIRECTION} value={type} onChange={setType} className="mb-4" />
        <Input formula label="Amount" value={amount} onChangeText={setAmount} keyboardType="decimal-pad" prefix="₹" containerClassName="mb-3" />
        <Input label="Merchant or person" value={merchant} onChangeText={setMerchant} placeholder="Who it was paid to or from" containerClassName="mb-3" />
        <Input
          label="Account's last digits (optional)"
          value={last4}
          onChangeText={setLast4}
          keyboardType="number-pad"
          maxLength={6}
          placeholder="Links it to your account"
          containerClassName="mb-2"
        />
        <Text className="text-xs text-muted-foreground mb-4 leading-5">
          It waits in Catch Up for you to approve, like any message Arth reads.
        </Text>
        {error ? <Text className="text-sm text-danger mb-3">{error}</Text> : null}
        <Button title="Add to Catch Up" onPress={() => void save()} loading={saving} />
      </ScrollView>
    </Sheet>
  );
}
