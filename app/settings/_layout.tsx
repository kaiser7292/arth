import { useStackScreenOptions } from "@/components/ui/stack-options";
import { Stack } from "expo-router";

export default function SettingsStackLayout() {
  const screenOptions = useStackScreenOptions();

  return (
    <Stack
      screenOptions={screenOptions}
    >
      <Stack.Screen name="categories" options={{ title: "Categories" }} />
      <Stack.Screen name="speed" options={{ title: "Speed diagnostics" }} />
      <Stack.Screen name="email-spike" options={{ title: "Email connection test" }} />
      <Stack.Screen name="email/index" options={{ title: "Bank emails" }} />
      <Stack.Screen name="email/connect" options={{ title: "Connect an inbox" }} />
      <Stack.Screen name="email/details" options={{ title: "Details from email" }} />
      <Stack.Screen name="email/password" options={{ title: "Statement from email" }} />
      <Stack.Screen name="category-edit" options={{ title: "Category" }} />
      <Stack.Screen name="category-organise" options={{ title: "Organise categories" }} />
      <Stack.Screen name="payment-modes" options={{ title: "Payment modes" }} />
      <Stack.Screen name="payment-mode-edit" options={{ title: "Payment mode" }} />
      <Stack.Screen name="budget-config" options={{ title: "Monthly budgets" }} />
      <Stack.Screen name="tags" options={{ title: "Tags" }} />
      <Stack.Screen name="ai-request" options={{ title: "Ask your AI assistant" }} />
      <Stack.Screen name="ai-assisted-setup" options={{ title: "Ask your AI assistant" }} />
      <Stack.Screen name="ai-suggestions" options={{ title: "Ask your AI assistant" }} />
      <Stack.Screen name="ai" options={{ title: "AI" }} />
      <Stack.Screen name="ai-history" options={{ title: "What AI changed" }} />
      <Stack.Screen name="on-device-ai" options={{ title: "On this phone" }} />
      <Stack.Screen name="import-excel" options={{ title: "Import from Excel" }} />
      <Stack.Screen name="backup-restore" options={{ title: "Back up and restore" }} />
      <Stack.Screen name="notifications" options={{ title: "Notifications" }} />
      <Stack.Screen name="calendar-sync" options={{ title: "Calendar sync" }} />
      <Stack.Screen name="customise" options={{ title: "Customise Arth" }} />
      <Stack.Screen name="transaction-messages" options={{ title: "Transaction messages" }} />
      <Stack.Screen name="merchants" options={{ title: "Merchants" }} />
      <Stack.Screen name="start-date" options={{ title: "Start date" }} />
      <Stack.Screen name="merchant-detail" options={{ title: "Merchant" }} />
      <Stack.Screen name="backup-data" options={{ title: "Backup and data" }} />
      <Stack.Screen name="clean-up" options={{ title: "Permanently delete data" }} />
      <Stack.Screen name="merchant-categories" options={{ title: "Merchant categories" }} />
      <Stack.Screen name="account-master" options={{ title: "Accounts" }} />
      <Stack.Screen name="account-detail" options={{ title: "Account" }} />
      <Stack.Screen name="account-add" options={{ title: "Add account" }} />
      <Stack.Screen name="duplicate-accounts" options={{ title: "Accounts recorded twice" }} />
      <Stack.Screen name="transfer-review" options={{ title: "Payments between accounts" }} />
      <Stack.Screen name="recycle-bin" options={{ title: "Recycle bin" }} />
      <Stack.Screen name="dismissed-duplicates" options={{ title: "Duplicates you kept" }} />
      <Stack.Screen name="fix-my-data" options={{ title: "Data health" }} />
      <Stack.Screen name="data-health-issue" options={{ title: "Data health" }} />
      <Stack.Screen name="update-balances" options={{ title: "Update balances" }} />
      <Stack.Screen name="recurring-rules" options={{ title: "Reminders" }} />
      <Stack.Screen name="recurring-rule-detail" options={{ title: "Reminder" }} />
      <Stack.Screen name="audit-log" options={{ title: "Audit log" }} />
      <Stack.Screen name="security" options={{ title: "Security" }} />
      <Stack.Screen name="region" options={{ title: "Region" }} />
      <Stack.Screen name="kite-connect" options={{ title: "Kite Connect" }} />
      <Stack.Screen name="kite-connect-api-key" options={{ title: "Kite API key" }} />
      <Stack.Screen name="angel-connect" options={{ title: "Angel One" }} />
      <Stack.Screen name="angel-connect-credentials" options={{ title: "Angel One credentials" }} />
      <Stack.Screen name="zebpay-connect" options={{ title: "Zebpay" }} />
      <Stack.Screen name="zebpay-connect-credentials" options={{ title: "Zebpay credentials" }} />
      <Stack.Screen name="upstox-connect" options={{ title: "Upstox" }} />
      <Stack.Screen name="upstox-connect-credentials" options={{ title: "Upstox credentials" }} />
      <Stack.Screen name="dhan-connect" options={{ title: "Dhan" }} />
      <Stack.Screen name="dhan-connect-credentials" options={{ title: "Dhan credentials" }} />
      <Stack.Screen name="connections" options={{ title: "Connections" }} />
      <Stack.Screen name="smart-rules/index" options={{ title: "Smart rules" }} />
      <Stack.Screen name="smart-rules/[id]" options={{ title: "Rule" }} />
      <Stack.Screen name="sms-templates/index" options={{ title: "Message templates" }} />
      <Stack.Screen name="image-templates" options={{ title: "Picture templates" }} />
      <Stack.Screen name="iphone-bank-messages" options={{ title: "Bank messages" }} />
      <Stack.Screen name="household/index" options={{ title: "Household" }} />
      <Stack.Screen name="household/start" options={{ title: "Start a household" }} />
      <Stack.Screen name="household/invite" options={{ title: "Invite" }} />
      <Stack.Screen name="household/join" options={{ title: "Join a household" }} />
      <Stack.Screen name="household/share" options={{ title: "What you share" }} />
      <Stack.Screen name="household/categories" options={{ title: "Household categories" }} />
      <Stack.Screen name="image-template" options={{ title: "Picture template" }} />
      <Stack.Screen name="sms-templates/new" options={{ title: "Teach Arth" }} />
      <Stack.Screen name="sms-templates/confirm" options={{ title: "Teach Arth" }} />
      <Stack.Screen name="sms-templates/tag" options={{ title: "Tag fields" }} />
      <Stack.Screen name="sms-templates/[id]" options={{ title: "Template" }} />
      <Stack.Screen name="sms-templates/unrecognised" options={{ title: "Unread messages" }} />
      <Stack.Screen name="sms-templates/matches/[id]" options={{ title: "Matched SMS" }} />
      <Stack.Screen name="sms-scan-runs" options={{ title: "Scan history" }} />
      <Stack.Screen name="sms-disclosure" options={{ title: "Read transaction messages" }} />
      <Stack.Screen name="licenses" options={{ title: "Open-source licences" }} />
      <Stack.Screen name="reconciliation/index" options={{ title: "Reconcile accounts" }} />
      <Stack.Screen name="reconciliation/new" options={{ title: "New reconciliation" }} />
      <Stack.Screen name="reconciliation/rules" options={{ title: "Matching rules" }} />
      <Stack.Screen name="reconciliation/[sessionId]" options={{ title: "Reconciliation" }} />
      <Stack.Screen name="reconciliation/manual-link" options={{ title: "Link transaction" }} />
      <Stack.Screen name="help/index" options={{ title: "Help center" }} />
      <Stack.Screen name="help/[slug]" options={{ title: "" }} />
    </Stack>
  );
}
