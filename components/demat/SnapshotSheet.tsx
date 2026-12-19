import { useEffect, useState } from "react";
import { ScrollView, View } from "react-native";
import { Button, DateInput, Input, Text } from "@/components/ui";
import { Sheet } from "@/components/ui/Sheet";
import { useAlert } from "@/hooks/use-alert";
import { useTheme } from "@/hooks/use-theme";
import { addOrUpdateFundSnapshot, addOrUpdateSnapshot, deleteFundSnapshot, deleteSnapshot } from "@/services/financial-account";
import { cashAsOf, type DematDay, type DematMonth } from "@/services/demat-statement";
import { formatDisplayDate } from "@/utils/date";
import { formatAmount } from "@/utils/format";
import { todayIso } from "@/utils/local-date";

export type SnapshotTarget = { kind: "add" } | { kind: "edit"; day: DematDay };

const readAmount = (text: string): number | null => {
  const n = parseFloat(text.replace(/,/g, ""));
  return isNaN(n) ? null : n;
};

/** Add a snapshot, or change or delete the one saved for a day. A full-screen page: it's typed into. */
export function SnapshotSheet({
  accountId,
  target,
  months,
  onClose,
}: {
  accountId: string;
  target: SnapshotTarget | null;
  months: DematMonth[];
  onClose: () => void;
}) {
  const theme = useTheme();
  const alert = useAlert();
  const [date, setDate] = useState("");
  const [holdings, setHoldings] = useState("");
  const [cash, setCash] = useState("");
  const [error, setError] = useState<{ field: "holdings" | "cash" | "save"; text: string } | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!target) return;
    const day = target.kind === "edit" ? target.day : null;
    setDate(day?.date ?? todayIso());
    setHoldings(day?.portfolioSnap ? String(day.portfolioSnap.value) : "");
    setCash(day?.cashSnap ? String(day.cashSnap.value) : "");
    setError(null);
    setSaving(false);
  }, [target]);

  if (!target) return null;
  const day = target.kind === "edit" ? target.day : null;
  // Changing a day covers what was saved for it; a day with only idle cash has no holdings value.
  const hasHoldings = !day || day.portfolioSnap != null;
  const hasCash = !day || day.cashSnap != null;
  const holdingsValue = readAmount(holdings);
  const cashValue = readAmount(cash);
  // What a blank cash box stands for: the cash as it was on the chosen day, not today's.
  const known = cashAsOf(months, date);

  const save = async () => {
    if (saving) return;
    if (hasHoldings && (holdingsValue === null || holdingsValue < 0)) {
      setError({ field: "holdings", text: "Enter what the holdings are worth" });
      return;
    }
    const cashBlank = cash.trim() === "";
    if (hasCash && cashValue === null && (day || !cashBlank)) {
      setError({ field: "cash", text: "Enter the idle cash" });
      return;
    }
    // A withdrawal can leave idle cash below zero (it's taken off cash even when holdings were
    // sold). Carrying that forward would read as a loss on this snapshot - ask instead.
    if (!day && cashBlank && known.value != null && known.value < 0) {
      setError({ field: "cash", text: "Enter that day's idle cash - it went below zero after a withdrawal" });
      return;
    }
    setSaving(true);
    try {
      if (hasHoldings) await addOrUpdateSnapshot(accountId, date, holdingsValue as number);
      // Left blank, the last known cash is carried forward as a saved figure, so it can be edited
      // later. A day that already has its own keeps it.
      const carried = known.savedThatDay ? null : known.value;
      const cashToSave = hasCash ? (cashBlank ? carried : cashValue) : null;
      if (cashToSave != null) await addOrUpdateFundSnapshot(accountId, date, cashToSave);
      onClose();
    } catch {
      setError({ field: "save", text: "Couldn't save. Try again." });
      setSaving(false);
    }
  };

  const remove = () => {
    if (!day) return;
    const { portfolioSnap, cashSnap } = day;
    const run = (both: boolean) => async () => {
      try {
        if (portfolioSnap) await deleteSnapshot(portfolioSnap.id);
        if (cashSnap && (both || !portfolioSnap)) await deleteFundSnapshot(cashSnap.id);
        onClose();
      } catch {
        setError({ field: "save", text: "Couldn't delete. Try again." });
      }
    };
    const when = formatDisplayDate(day.date);
    if (portfolioSnap && cashSnap) {
      alert("Delete snapshot", `Delete what's saved for ${when}? You can keep the idle cash and delete only the holdings value.`, [
        { text: "Cancel", style: "cancel" },
        { text: "Holdings only", onPress: run(false) },
        { text: "Delete both", style: "destructive", onPress: run(true) },
      ]);
      return;
    }
    alert("Delete snapshot", `Delete the ${portfolioSnap ? "holdings value" : "idle cash"} saved for ${when}?`, [
      { text: "Cancel", style: "cancel" },
      { text: "Delete", style: "destructive", onPress: run(true) },
    ]);
  };

  return (
    <Sheet visible onClose={onClose} page title={day ? formatDisplayDate(day.date) : "Add snapshot"}>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, paddingBottom: 32 }} keyboardShouldPersistTaps="handled">
        {!day ? <DateInput label="Date" value={date} onChange={setDate} containerClassName="mb-4" /> : null}
        {hasHoldings ? (
          <Input
            label="Holdings value"
            value={holdings}
            onChangeText={(t) => {
              setHoldings(t);
              setError(null);
            }}
            keyboardType="numeric"
            formula
            autoFocus
            error={error?.field === "holdings" ? error.text : undefined}
            placeholder="e.g. 5,25,000"
            containerClassName="mb-4"
          />
        ) : null}
        {hasCash ? (
          <Input
            label={day ? "Idle cash" : "Idle cash (optional)"}
            value={cash}
            onChangeText={(t) => {
              setCash(t);
              setError(null);
            }}
            keyboardType="numeric"
            formula
            autoFocus={!hasHoldings}
            error={error?.field === "cash" ? error.text : undefined}
            placeholder={
              day || known.value == null ? "e.g. 5,000" : known.value >= 0 ? `Leave blank for ${formatAmount(known.value)}` : "Idle cash that day (needed)"
            }
            containerClassName="mb-4"
          />
        ) : null}
        {hasHoldings && hasCash && holdingsValue !== null && cashValue !== null ? (
          <View className="flex-row justify-between mb-4">
            <Text className="text-body text-muted-foreground">Total</Text>
            <Text className="text-body font-bold text-foreground">{formatAmount(holdingsValue + cashValue)}</Text>
          </View>
        ) : null}
        {error?.field === "save" ? <Text className="text-meta mb-3" style={{ color: theme.danger }}>{error.text}</Text> : null}
        <View className="flex-row" style={{ gap: 8 }}>
          {day && (
            <View className="flex-1">
              <Button title="Delete" variant="outline" onPress={remove} disabled={saving} />
            </View>
          )}
          <View className="flex-1">
            <Button title="Save" onPress={() => void save()} loading={saving} />
          </View>
        </View>
      </ScrollView>
    </Sheet>
  );
}
