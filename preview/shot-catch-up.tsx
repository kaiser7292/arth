import { View } from "react-native";
import { DeckFooter, DeckProgress } from "@/components/check-in/CheckInDeck";
import { CatchUpCardView } from "@/components/expense/catch-up/CatchUpCardView";
import { Frame } from "../preview-kit/Frame";

/** Store screenshot: Catch Up, a bank SMS turned into a transaction to approve. Invented data. */
const noop = () => {};
const FOOD = { id: "food", name: "Food & dining", icon: "restaurant-outline", color: "#F97316", parent_id: null } as any;
const HDFC = { id: "hdfc", name: "HDFC Savings", account_type: "savings", bank_name: "HDFC Bank", account_identifier: "4821" } as any;
const UPI = { id: "upi", name: "UPI" } as any;
const EXPENSE = {
  id: "x1",
  amount: 486,
  date: "2026-12-16",
  merchant_name: "Swiggy",
  description: null,
  category_id: "food",
  account_id: "hdfc",
  payment_mode_id: "upi",
  nature: "realized",
  status: "pending_review",
  source: "sms_auto",
  source_sms_address: "VM-HDFCBK",
  raw_source_text: "Sent Rs.486.00 from HDFC Bank A/c *4821 to SWIGGY on 16-12-26. UPI Ref 634512987721.",
} as any;

export default function ShotCatchUp() {
  return (
    <Frame title="Catch up" back scroll={false}>
      <View style={{ flex: 1 }}>
        <DeckProgress position={1} total={6} context="From your bank SMS" />
        <View className="flex-1 px-4">
          <CatchUpCardView
            card={{ kind: "pending", key: "x1", expense: EXPENSE }}
            categoryMap={new Map([["food", FOOD]])}
            accountMap={new Map([["hdfc", HDFC]])}
            paymentModeMap={new Map([["upi", UPI]])}
            categoryId="food"
            onPickCategory={noop}
            onPickMerchant={noop}
            editingMerchant={false}
            merchantNames={[]}
            onSaveMerchant={noop}
            onCancelMerchant={noop}
            onPickPaymentMode={noop}
            onOpen={noop}
            onEditDescription={noop}
            editingDescription={false}
            savingDescription={false}
            onSaveDescription={noop}
            onDescriptionDraft={noop}
            persons={[]}
            editingSplit={false}
            savingSplit={false}
            onEditSplit={noop}
            onCancelSplit={noop}
            onSaveSplit={noop}
            onRemoveSplit={noop}
            onAddPerson={async () => null}
            actions={[
              { label: "Edit or split", icon: "create-outline", onPress: noop },
              { label: "Original message", icon: "chatbubble-ellipses-outline", onPress: noop },
              { label: "Reject", icon: "close-circle-outline", role: "danger", onPress: noop },
            ]}
          />
        </View>
        <DeckFooter hint="Swipe right to approve · left to skip" onSkip={noop} primaryLabel="Approve" onPrimary={noop} />
      </View>
    </Frame>
  );
}
