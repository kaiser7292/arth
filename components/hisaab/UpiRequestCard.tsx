import { forwardRef } from "react";
import { View } from "react-native";
import QRCode from "react-native-qrcode-svg";
import { Text } from "@/components/ui";
import { buildUpiLink, upiAmountText } from "@/services/upi-pay";

/**
 * The picture sent to someone who owes you: scan it with any UPI app. Always black on white, in
 * both themes, because it's read by a camera and leaves the app.
 */
export const UpiRequestCard = forwardRef<View, { upiId: string; amount: number }>(function UpiRequestCard({ upiId, amount }, ref) {
  return (
    <View ref={ref} collapsable={false} className="items-center rounded-card" style={{ backgroundColor: "#FFFFFF", padding: 20 }}>
      <Text className="text-title font-bold" style={{ color: "#111827" }}>
        {upiAmountText(amount)}
      </Text>
      <Text className="text-meta mb-4" style={{ color: "#4B5563" }}>
        Scan with any UPI app
      </Text>
      <QRCode value={buildUpiLink({ upiId, name: upiId.split("@")[0], amount, note: "Hisaab" })} size={210} />
      <Text className="text-body font-semibold mt-4 text-center" style={{ color: "#111827" }} selectable>
        {upiId}
      </Text>
    </View>
  );
});
