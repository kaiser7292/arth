import { useCallback, useRef, useState } from "react";
import { ScrollView, View } from "react-native";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { Button, Chip, ChipWrap, Input, LoadingState, ScreenContainer, Text, useToast } from "@/components/ui";
import { useDataRefresh } from "@/hooks/use-data-refresh";
import { useTheme } from "@/hooks/use-theme";
import { formatError } from "@/utils/error-message";
import { editHouseholdExpense, getEditForm, type EditChanges, type EditForm } from "@/services/household/edits";

/**
 * Correcting a household member's shared expense (docs: the "Arth Together redesign" canvas, screens
 * 4 and 5). The head's change applies on the owner's phone; anyone else's goes to the head to approve.
 * Full screen, not a sheet: it has typing.
 */
export default function EditSharedExpenseScreen() {
  const router = useRouter();
  const toast = useToast();
  const theme = useTheme();
  const { itemId } = useLocalSearchParams<{ itemId: string }>();
  const [form, setForm] = useState<EditForm | null | undefined>(undefined);
  const [category, setCategory] = useState<string | null>(null);
  const [merchant, setMerchant] = useState("");
  const [note, setNote] = useState("");
  const [paymentMode, setPaymentMode] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // Fill the fields once: a sync while the page is open reloads the form, and must not wipe what's typed.
  const filled = useRef(false);

  const load = useCallback(async () => {
    let f: EditForm | null;
    try {
      f = await getEditForm(String(itemId ?? ""));
    } catch {
      f = null; // shown as "can't be changed from here", never an endless spinner
    }
    setForm(f);
    if (f && !filled.current) {
      filled.current = true;
      setCategory(f.current.category);
      setMerchant(f.current.merchant ?? "");
      setNote(f.current.note ?? "");
      setPaymentMode(f.current.paymentMode);
    }
  }, [itemId]);
  useDataRefresh(load);

  if (form === undefined) {
    return (
      <ScreenContainer padTop={false}>
        <LoadingState />
      </ScreenContainer>
    );
  }
  if (form === null) {
    return (
      <ScreenContainer padTop={false}>
        <View className="p-4">
          <Text className="text-body text-muted-foreground">This expense isn&apos;t shared any more, so it can&apos;t be changed from here.</Text>
        </View>
      </ScreenContainer>
    );
  }

  const changes: EditChanges = {};
  if (category && category !== form.current.category) changes.category = category;
  if (merchant.trim() !== (form.current.merchant ?? "")) changes.merchant = merchant;
  if (note.trim() !== (form.current.note ?? "")) changes.note = note;
  if (paymentMode && paymentMode !== form.current.paymentMode) changes.paymentMode = paymentMode;
  const changed = Object.keys(changes).length > 0;
  const owner = form.ownerName === "You" ? "your" : `${form.ownerName}'s`;

  const save = async () => {
    setSaving(true);
    try {
      const r = await editHouseholdExpense(form.ownerId, String(itemId), changes, form.label);
      toast(r === "applied" ? (form.ownerName === "You" ? "Saved" : `Saved. It changes on ${form.ownerName}'s phone when Arth there next syncs (5.2.5 or later).`) : `Sent to ${form.headName} to approve`);
      router.back();
    } catch (e) {
      toast(formatError("Change", e), { tone: "danger" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <ScreenContainer padTop={false}>
      <Stack.Screen options={{ title: form.isHead ? `Edit ${owner} expense` : "Suggest a change" }} />
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40, gap: 20 }} keyboardShouldPersistTaps="handled">
        <Text className="text-meta text-muted-foreground">{form.label}</Text>
        {!form.isHead && (
          <View className="rounded-control p-3" style={{ backgroundColor: theme.alpha("warning", 0.08) }}>
            <Text className="text-meta" style={{ color: theme.warning }}>
              {form.headName === "You" ? "You" : form.headName}, the head of the household, approves or declines it. Approved, it changes on {form.ownerName}&apos;s phone.
            </Text>
          </View>
        )}

        <View style={{ gap: 8 }}>
          <Text className="text-heading font-bold text-foreground">Category</Text>
          <ChipWrap>
            {form.categories.map((c) => (
              <Chip key={c} variant="choice" label={c} on={category === c} onPress={() => setCategory(c)} />
            ))}
          </ChipWrap>
          {form.current.category && category !== form.current.category && <Text className="text-meta text-muted-foreground">Was {form.current.category}.</Text>}
        </View>

        <Input label="Merchant" value={merchant} onChangeText={setMerchant} formula={false} maxLength={80} />
        {form.notesShared && <Input label="Note" value={note} onChangeText={setNote} formula={false} maxLength={300} placeholder="What it was for" />}

        {form.notesShared && form.paymentModes.length > 0 && (
          <View style={{ gap: 8 }}>
            <Text className="text-heading font-bold text-foreground">Paid with</Text>
            <ChipWrap>
              {form.paymentModes.map((m) => (
                <Chip key={m} variant="choice" label={m} on={paymentMode === m} onPress={() => setPaymentMode(m)} />
              ))}
            </ChipWrap>
            <Text className="text-meta text-muted-foreground">{form.ownerName === "You" ? "Your" : `${form.ownerName}'s`} own payment modes, from what they share.</Text>
          </View>
        )}

        {form.isHead && form.ownerName !== "You" && (
          <View className="rounded-control p-3" style={{ backgroundColor: theme.alpha("primary", 0.08) }}>
            <Text className="text-meta" style={{ color: theme.primary }}>
              Saves on {form.ownerName}&apos;s phone the next time it syncs. They see that you changed it, and can undo it.
            </Text>
          </View>
        )}
        <View className="flex-row" style={{ gap: 10 }}>
          <Button title="Cancel" variant="outline" className="flex-1" onPress={() => router.back()} />
          <Button
            title={form.isHead ? "Save change" : "Send for approval"}
            className="flex-1"
            disabled={!changed || saving}
            loading={saving}
            onPress={save}
          />
        </View>
      </ScrollView>
    </ScreenContainer>
  );
}
