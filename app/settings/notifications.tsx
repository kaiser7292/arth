/**
 * Notification Preferences Screen
 *
 * Toggle switches per notification type. Settings persist via MMKV.
 * Requests notification permission on first enable.
 */

import { useState, useCallback, useRef } from "react";
import { emailReadingAvailable, getConnectedAddress } from "@/services/email/settings";

import { View, Switch, ScrollView } from "react-native";
import { isBrokerHistoryOn } from "@/services/broker-history/enabled";
import { isBrokerReminderOn, setBrokerReminderOn, syncBrokerReminders } from "@/services/broker-history/reminders";
import type { ApiBroker } from "@/services/broker-history/types";
import Ionicons from "@expo/vector-icons/Ionicons";
import { useAlert } from "@/hooks/use-alert";
import { Card, ScreenContainer, Text } from "@/components/ui";
import { useColorScheme } from "@/hooks/use-color-scheme";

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
import { drawsOwnDivider } from "@/components/ui/Rows";
import { tint } from "@/constants/brand";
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

function NotifToggle({ icon, iconColor, title, subtitle, category, enabled, onToggle, lastRow }: NotifToggleProps & { lastRow?: boolean }) {
  const { colors } = useColorScheme();
  const theme = useTheme();
  return (
    <View className={`flex-row items-center justify-between py-3 ${lastRow ? "" : "border-b border-border"}`}>
      <View className="flex-row items-center flex-1 mr-3">
        <View
          className="w-7 h-7 rounded-full items-center justify-center mr-3"
          style={{ backgroundColor: tint(iconColor, 0.08) }}
        >
          <Ionicons name={icon} size={16} color={iconColor} />
        </View>
        <View className="flex-1">
          <Text className="text-body font-medium text-foreground">
            {title}
          </Text>
          <Text className="text-label text-muted-foreground mt-0.5">
            {subtitle}
          </Text>
        </View>
      </View>
      <Switch
        value={enabled}
        onValueChange={(val) => onToggle(category, val)}
        trackColor={{ false: theme.border, true: theme.data.series[3] }}
        thumbColor={enabled ? "#FFFFFF" : theme.faintForeground}
      />
    </View>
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

        <Text className="text-label font-semibold uppercase tracking-wider text-muted-foreground mx-4 mb-2">Money</Text>
        <Card className="mx-4 mb-3">
          <FocusTarget id="new-tx" also={emailConnected ? undefined : ["email"]}>
            <NotifToggle
              icon="chatbubble-ellipses-outline"
              iconColor={theme.primary}
              title="New transactions"
              subtitle="Checks bank SMS in the background (about every 30 min) and lets you approve or reject from the notification"
              category="new_transaction"
              enabled={newTransaction}
              onToggle={handleToggle}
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

        </Card>

        {isBrokerHistoryOn() && (
          <>
            <Text className="text-label font-semibold uppercase tracking-wider text-muted-foreground mx-4 mb-2">Brokers · save today's trades</Text>
            <Card className="mx-4 mb-3">
              {BROKER_REMINDERS.map((b, i) => (
                <BrokerReminderRow key={b.broker} broker={b.broker} title={b.title} subtitle={b.subtitle} lastRow={i === BROKER_REMINDERS.length - 1} />
              ))}
            </Card>
          </>
        )}

        <Text className="text-label font-semibold uppercase tracking-wider text-muted-foreground mx-4 mb-2">App</Text>
        <Card className="mx-4 mb-3">
          <FocusTarget id="backup">
            <NotifToggle
              icon="cloud-upload-outline"
              iconColor={theme.primary}
              title="Auto-backup"
              subtitle="When a scheduled backup completes"
              category="scheduled_backup"
              enabled={scheduledBackup}
              onToggle={handleToggle}
            />
          </FocusTarget>
        </Card>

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

drawsOwnDivider(NotifToggle);

const BROKER_REMINDERS: { broker: ApiBroker; title: string; subtitle: string }[] = [
  { broker: "kite", title: "Zerodha", subtitle: "5 PM on weekdays if today isn't saved. Zerodha needs a login each day" },
  { broker: "angel", title: "Angel One", subtitle: "8 PM on weekdays if today isn't saved" },
  { broker: "zebpay", title: "Zebpay", subtitle: "8 PM on weekdays if today isn't saved" },
  { broker: "upstox", title: "Upstox", subtitle: "8 PM on weekdays if today isn't saved" },
  { broker: "dhan", title: "Dhan", subtitle: "8 PM on weekdays if today isn't saved" },
];

/** Each broker's reminder has its own switch: turning one off leaves the others alone. */
function BrokerReminderRow({ broker, title, subtitle, lastRow }: { broker: ApiBroker; title: string; subtitle: string; lastRow: boolean }) {
  const [on, setOn] = useState(() => isBrokerReminderOn(broker));
  return (
    <View className={`flex-row items-center py-3 ${lastRow ? "" : "border-b border-border"}`}>
      <View className="flex-1 mr-3">
        <Text className="text-body font-semibold text-foreground">{title}</Text>
        <Text className="text-label text-muted-foreground mt-0.5">{subtitle}</Text>
      </View>
      <Switch
        value={on}
        onValueChange={(v) => {
          setOn(v);
          setBrokerReminderOn(broker, v);
          syncBrokerReminders().catch(() => {});
        }}
        accessibilityLabel={`${title} reminder`}
      />
    </View>
  );
}
drawsOwnDivider(BrokerReminderRow);
