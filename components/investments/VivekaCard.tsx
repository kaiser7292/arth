import { useCallback, useState } from "react";
import { View } from "react-native";
import { useFocusEffect, useRouter } from "expo-router";
import { Button, Card, Text } from "@/components/ui";
import { checkUnderWay, dismissCheck, getGrowwLastSynced, openViveka, vivekaStatus } from "@/services/viveka-link";
import { formatRelativeDateTime } from "@/utils/date";

/** Groww's shares, asked from the companion app. Draws nothing unless that app is on this phone. */
export function VivekaCard() {
  const router = useRouter();
  const [status, setStatus] = useState(vivekaStatus);
  const [last, setLast] = useState(getGrowwLastSynced);

  useFocusEffect(
    useCallback(() => {
      setStatus(vivekaStatus());
      setLast(getGrowwLastSynced());
    }, []),
  );

  const check = () => {
    // A tap always asks afresh: an answer from a minute ago may be from before you corrected Viveka.
    if (!checkUnderWay()) dismissCheck();
    router.push({ pathname: "/investments/viveka-check", params: { go: "1" } });
  };

  if (status === "none") return null;
  return (
    <Card className="mx-4 mt-3">
      <Text className="text-body font-semibold text-foreground">Groww from Viveka</Text>
      <Text className="text-label text-muted-foreground mt-0.5">
        {status === "old" ? "Update Viveka to check your Groww shares from here." : last ? `Checked ${formatRelativeDateTime(last)}` : "Not checked yet"}
      </Text>
      <View className="flex-row mt-3" style={{ gap: 8 }}>
        {status === "ready" ? (
          <Button title="Check now" className="flex-1" onPress={check} />
        ) : null}
        <Button title="Open Viveka" variant="outline" className="flex-1" onPress={() => void openViveka()} />
      </View>
    </Card>
  );
}
