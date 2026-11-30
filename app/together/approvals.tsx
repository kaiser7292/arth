import { useCallback, useState } from "react";
import { ScrollView, View } from "react-native";
import { Button, Card, EmptyState, LoadingState, ScreenContainer, Text, useToast } from "@/components/ui";
import { Avatar } from "@/components/household/HouseholdBits";
import { useDataRefresh } from "@/hooks/use-data-refresh";
import { useTheme } from "@/hooks/use-theme";
import { formatError } from "@/utils/error-message";
import { approveEditRequest, declineEditRequest, getEditRequests, type EditChanges, type EditRequest } from "@/services/household/edits";
import { getActiveHousehold, getMembers } from "@/services/household/store";
import type { HouseholdMember } from "@/services/household/types";

const FIELDS: { key: keyof EditChanges; label: string }[] = [
  { key: "category", label: "Category" },
  { key: "merchant", label: "Merchant" },
  { key: "note", label: "Note" },
  { key: "paymentMode", label: "Paid with" },
];

/** The head's list of changes others asked for (canvas screen 6). Approved, a change applies on the owner's phone. */
export default function EditApprovalsScreen() {
  const toast = useToast();
  const theme = useTheme();
  const [requests, setRequests] = useState<EditRequest[] | undefined>(undefined);
  const [members, setMembers] = useState<HouseholdMember[]>([]);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const h = await getActiveHousehold();
      setMembers(h ? await getMembers(h.id) : []);
      setRequests(await getEditRequests());
    } catch (e) {
      setRequests([]); // never an endless spinner
      toast(formatError("Changes", e), { tone: "danger" });
    }
  }, [toast]);
  useDataRefresh(load);

  const answer = async (r: EditRequest, approve: boolean) => {
    setBusy(r.id);
    try {
      if (approve) await approveEditRequest(r);
      else await declineEditRequest(r);
      toast(approve ? `Approved. It changes on ${r.targetName === "You" ? "your" : `${r.targetName}'s`} phone.` : "Declined");
      await load();
    } catch (e) {
      toast(formatError("Change", e), { tone: "danger" });
    } finally {
      setBusy(null);
    }
  };

  if (requests === undefined) {
    return (
      <ScreenContainer padTop={false}>
        <LoadingState />
      </ScreenContainer>
    );
  }

  return (
    <ScreenContainer padTop={false}>
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40, gap: 12 }}>
        {requests.length === 0 ? (
          <EmptyState icon="checkmark-done-outline" title="Nothing to approve" subtitle="When someone suggests a change to a shared expense, it waits here for you." fillScreen={false} />
        ) : (
          requests.map((r) => {
            const from = members.find((m) => m.id === r.from);
            return (
              <Card key={r.id}>
                <View className="flex-row items-center" style={{ gap: 10 }}>
                  {from && <Avatar member={from} size={32} />}
                  <View className="flex-1">
                    <Text className="text-body text-foreground">
                      <Text className="text-body font-bold text-foreground">{r.fromName}</Text> suggests, on{" "}
                      <Text className="text-body font-bold text-foreground">{r.targetName === "You" ? "your" : `${r.targetName}'s`}</Text> expense
                    </Text>
                    {r.label && <Text className="text-meta text-muted-foreground">{r.label}</Text>}
                  </View>
                </View>
                <View className="rounded-control mt-3" style={{ backgroundColor: theme.background }}>
                  {FIELDS.filter((f) => r.changes[f.key] !== undefined).map((f, i) => (
                    <View key={f.key} className="flex-row px-3 py-2.5" style={{ gap: 8, borderTopWidth: i === 0 ? 0 : 1, borderTopColor: theme.border }}>
                      <Text className="text-meta text-muted-foreground" style={{ width: 76 }}>{f.label}</Text>
                      <Text className="text-meta font-semibold text-foreground flex-1">{r.changes[f.key] ?? "None"}</Text>
                    </View>
                  ))}
                </View>
                <View className="flex-row mt-3" style={{ gap: 10 }}>
                  <Button title="Decline" variant="outline" className="flex-1" disabled={busy === r.id} onPress={() => answer(r, false)} />
                  <Button title="Approve" className="flex-1" disabled={busy === r.id} loading={busy === r.id} onPress={() => answer(r, true)} />
                </View>
              </Card>
            );
          })
        )}
        <Text className="text-meta text-muted-foreground text-center">Approved changes save on the owner&apos;s phone at its next sync. Whoever asked sees the answer either way.</Text>
      </ScrollView>
    </ScreenContainer>
  );
}
