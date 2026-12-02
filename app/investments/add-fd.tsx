import { ScrollView } from "react-native";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { ScreenContainer } from "@/components/ui";
import { FDForm } from "@/components/account/FDForm";

/**
 * Investments → Add fixed deposit, and Duplicate from an FD (?duplicateOf=<account id>).
 * The form itself is shared with Add account (components/account/FDForm.tsx).
 */
export default function AddFDScreen() {
  const router = useRouter();
  const { duplicateOf } = useLocalSearchParams<{ duplicateOf?: string }>();
  return (
    <ScreenContainer padTop={false} keyboardAware>
      {duplicateOf ? <Stack.Screen options={{ title: "Duplicate Fixed Deposit" }} /> : null}
      <ScrollView
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ padding: 16, paddingBottom: 40 }}
      >
        {/* Saved: land on Investments, where the new FD shows. back() went to the "Add an
            investment" chooser this was opened from. dismissTo pops back if Investments is already
            in the stack, and opens it if not. */}
        <FDForm duplicateOf={duplicateOf} onSaved={() => router.dismissTo("/investments")} />
      </ScrollView>
    </ScreenContainer>
  );
}
