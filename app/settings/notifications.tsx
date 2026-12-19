import { LinkRow, RowGroup } from "@/components/ui/LinkRow";
import { Toggle } from "@/components/ui/Toggle";
/**
 * Notification Preferences Screen
 *
 * Toggle switches per notification type. Settings persist via MMKV.
 * Requests notification permission on first enable.
 */

import { useState, useCallback, useRef } from "react";
import { emailReadingAvailable, getConnectedAddress } from "@/services/email/settings";

import { View, ScrollView } from "react-native";
import { isBrokerHistoryOn } from "@/services/broker-history/enabled";
import { isBrokerReminderOn, setBrokerReminderOn, syncBrokerReminders } from "@/services/broker-history/reminders";
import type { ApiBroker } from "@/services/broker-history/types";
import Ionicons from "@expo/vector-icons/Ionicons";
import { useAlert } from "@/hooks/use-alert";
import { ScreenContainer, Text } from "@/components/ui";

import { DEFAULT_USER_ID } from "@/constants/app";
import {
  isNotificationEnabled,
  setNotificationEnabled,
  requestNotificationPermissions,
  hasNotificationPermission,
  type NotificationCategory,
} from "@/services/notifications";
import {
  scheduleSmartDailyDigest,
  syncNotifBackgroundTask,
} from "@/services/notification-scheduler";
import { useTheme } from "@/hooks/use-theme";
import { syncTransactionAlertTasks } from "@/services/transaction-alerts";
import { FocusScope, FocusTarget } from "@/components/ui/FocusTarget";

interface NotifToggleProps {
  icon: keyof typeof Ionicons.glyphMap;
  iconColor: string;
  title: string;
  subtitle: string;
  category: NotificationCategory;
  enabled: boolean;
  onToggle: (category: NotificationCategory, value: boolean) => void;
}

function NotifToggle({ icon, iconColor, title, subtitle, category, enabled, onToggle, first }: NotifToggleProps & { first?: boolean }) {
  return (
    <LinkRow
      divider={!first}
      icon={icon}
      color={iconColor}
      title={title}
      sub={subtitle}
      right={<Toggle value={enabled} onValueChange={(val) => onToggle(category, val)} accessibilityLabel={title} />}
    />
  );
}

export default function NotificationPreferencesScreen() {
  const scrollRef = useRef<ScrollView>(null);
  const alert = useAlert();
  
  const theme = useTheme();
  const [overdue, setOverdue] = useState(() => isNotificationEnabled("overdue_forecast"));
  const [upcoming, setUpcoming] = useState(() => isNotificationEnabled("upcoming_due"));
  const [scheduledBackup, setScheduledBackup] = useState(() => isNotificationEnabled("scheduled_backup"));
  const [newTransaction, setNewTransaction] = useState(() => isNotificationEnabled("new_transaction"));
  const [bankEmails, setBankEmails] = useState(() => isNotificationEnabled("bank_emails"));
  // Shown once an inbox is connected (docs/EMAIL_IMAP_PROPOSAL.md 3.3).
  const [emailConnected] = useState(() => emailReadingAvailable() && getConnectedAddress() != null);
  const [permissionGranted, setPermissionGranted] = useState<boolean | null>(null);

  // Check permission on mount
  useState(() => {
    hasNotificationPermission().then(setPermissionGranted);
  });

  const handleToggle = useCallback(async (category: NotificationCategory, value: boolean) => {
    if (value && permissionGranted !== true) {
      const granted = await requestNotificationPermissions();
      setPermissionGranted(granted);
      if (!granted) {
        alert(
          "Permission required",
          "Notification permission is needed to send alerts. You can enable it in your device settings.",
        );
        return;
      }
    }

    setNotificationEnabled(category, value);
    switch (category) {
      case "overdue_forecast":
        setOverdue(value);
        scheduleSmartDailyDigest(DEFAULT_USER_ID).catch(() => {});
        syncNotifBackgroundTask().catch(() => {});
        break;
      case "upcoming_due":
        setUpcoming(value);
        scheduleSmartDailyDigest(DEFAULT_USER_ID).catch(() => {});
        syncNotifBackgroundTask().catch(() => {});
        break;
      case "scheduled_backup":
        setScheduledBackup(value);
        break;
      case "new_transaction":
        setNewTransaction(value);
        syncTransactionAlertTasks().catch(() => {});
        break;
      case "bank_emails":
        setBankEmails(value);
        break;
    }
  }, [permissionGranted, alert]);

  return (
    <ScreenContainer padTop={false}>
      <FocusScope scrollRef={scrollRef}>
      <ScrollView ref={scrollRef} className="flex-1" showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: 40 }}>
        <View className="px-4 pt-5 pb-3">
          <Text className="text-heading font-bold text-foreground">
            Notification Preferences
          </Text>
          <Text className="text-label text-muted-foreground mt-1">
            Choose which alerts you want to receive
          </Text>
        </View>

        {/* Permission Banner */}
        {permissionGranted === false && (
          <View
            className="mx-4 mb-3 p-3 rounded-card"
            style={{ backgroundColor: theme.alpha("warning", 0.08) }}
          >
            <View className="flex-row items-center">
              <Ionicons name="warning-outline" size={16} color={theme.warning} />
              <Text
                className="text-label font-medium ml-2"
                style={{ color: theme.warning }}
              >
                Notification permission not granted. Enable in device settings.
              </Text>
            </View>
          </View>
        )}

        <View className="mx-4 mb-4">
        <RowGroup label="Money">
          <FocusTarget id="new-tx" also={emailConnected ? undefined : ["email"]}>
            <NotifToggle
              icon="chatbubble-ellipses-outline"
              iconColor={theme.primary}
              title="New transactions"
              subtitle="Checks bank SMS in the background (about every 30 min) and lets you approve or reject from the notification"
              category="new_transaction"
              enabled={newTransaction}
              onToggle={handleToggle}
              first
            />
          </FocusTarget>

          {emailConnected && (
            <FocusTarget id="email">
              <NotifToggle
                icon="mail-outline"
                iconColor={theme.primary}
                title="Bank emails"
                subtitle="Once per email check, only when something needs you: a missing transaction, a statement or details to add"
                category="bank_emails"
                enabled={bankEmails}
                onToggle={handleToggle}
              />
            </FocusTarget>
          )}

          <FocusTarget id="overdue">
            <NotifToggle
              icon="alert-circle-outline"
              iconColor={theme.danger}
              title="Overdue payments"
              subtitle="Daily 9:10 AM digest when payments are overdue"
              category="overdue_forecast"
              enabled={overdue}
              onToggle={handleToggle}
            />
          </FocusTarget>

          <FocusTarget id="upcoming">
            <NotifToggle
              icon="time-outline"
              iconColor={theme.warning}
              title="Upcoming dues"
              subtitle="Daily 9:10 AM digest for payments due within 2 days"
              category="upcoming_due"
              enabled={upcoming}
              onToggle={handleToggle}
            />
          </FocusTarget>

        </RowGroup>
        </View>

        {isBrokerHistoryOn() && (
          <>
            <View className="mx-4 mb-4">
            <RowGroup label="Brokers · save today's trades">
              {BROKER_REMINDERS.map((b, i) => (
                <BrokerReminderRow key={b.broker} broker={b.broker} title={b.title} subtitle={b.subtitle} first={i === 0} />
              ))}
            </RowGroup>
            </View>
          </>
        )}

        <View className="mx-4 mb-4">
        <RowGroup label="App">
          <FocusTarget id="backup">
            <NotifToggle
              icon="cloud-upload-outline"
              iconColor={theme.primary}
              title="Auto-backup"
              subtitle="When a scheduled backup completes"
              category="scheduled_backup"
              enabled={scheduledBackup}
              onToggle={handleToggle}
              first
            />
          </FocusTarget>
        </RowGroup>
        </View>

        <View className="mx-4 px-3 py-2.5 rounded-card" style={{ backgroundColor: theme.alpha("warning", 0.08) }}>
          <Text className="text-label text-muted-foreground">
            The daily digest fires at 9:10 AM via a system alarm — it works even when the app is closed. Content reflects your data as of the last time Arth was open. No notification is sent if nothing needs your attention.
          </Text>
        </View>
      </ScrollView>
      </FocusScope>
    </ScreenContainer>
  );
}


const BROKER_REMINDERS: { broker: ApiBroker; title: string; subtitle: string }[] = [
  { broker: "kite", title: "Zerodha", subtitle: "5 PM on weekdays if today isn't saved. Zerodha needs a login each day" },
  { broker: "angel", title: "Angel One", subtitle: "8 PM on weekdays if today isn't saved" },
  { broker: "zebpay", title: "Zebpay", subtitle: "8 PM on weekdays if today isn't saved" },
  { broker: "upstox", title: "Upstox", subtitle: "8 PM on weekdays if today isn't saved" },
  { broker: "dhan", title: "Dhan", subtitle: "8 PM on weekdays if today isn't saved" },
];

/** Each broker's reminder has its own switch: turning one off leaves the others alone. */
function BrokerReminderRow({ broker, title, subtitle, first }: { broker: ApiBroker; title: string; subtitle: string; first: boolean }) {
  const [on, setOn] = useState(() => isBrokerReminderOn(broker));
  return (
    <LinkRow
      divider={!first}
      icon="trending-up-outline"
      title={title}
      sub={subtitle}
      right={
        <Toggle
          value={on}
          onValueChange={(v) => {
            setOn(v);
            setBrokerReminderOn(broker, v);
            syncBrokerReminders().catch(() => {});
          }}
          accessibilityLabel={`${title} reminder`}
        />
      }
    />
  );
}

