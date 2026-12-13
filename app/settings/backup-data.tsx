import { IN_RECYCLE_BIN } from "@/utils/start-date-marker";
import { useCallback, useState } from "react";
import { Pressable, View } from "react-native";
import { useRouter } from "expo-router";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Button, Card, Text } from "@/components/ui";
import { DEFAULT_USER_ID } from "@/constants/app";
import { getDatabase } from "@/database";
import { useDataRefresh } from "@/hooks/use-data-refresh";
import { useTheme } from "@/hooks/use-theme";
import { formatFrequency, formatLastBackupTime, getBackupScheduleSettings, getLastScheduledBackupAt } from "@/services/backup-schedule";
import { getDismissedDuplicateCount } from "@/services/duplicate-detection";
import { getLastBackupAt } from "@/services/settings";
import BackupRestoreScreen from "./backup-restore";
import { getStartDate } from "@/services/start-date";
import { formatDisplayDate } from "@/utils/date";

/**
 * Backups and everything about your data, together: backup status with Back up now and Restore,
 * automatic backup, bringing data in, the recycle bin, duplicates you chose to keep, and the
 * permanent clean-up. Opened with start=backup or start=restore it opens at that step.
 */
export default function BackupDataScreen() {
  const router = useRouter();
  const theme = useTheme();
  const [binCount, setBinCount] = useState(0);
  const [keptDupes, setKeptDupes] = useState(0);
  const [last, setLast] = useState<string | null>(null);
  const [schedule, setSchedule] = useState(getBackupScheduleSettings);
  const [startDate, setStartDate] = useState<string | null>(getStartDate);

  useDataRefresh(
    useCallback(async () => {
      const manual = getLastBackupAt();
      const auto = getLastScheduledBackupAt();
      setLast(!manual ? auto : !auto ? manual : manual > auto ? manual : auto);
      setSchedule(getBackupScheduleSettings());
      setStartDate(getStartDate());
      setKeptDupes(getDismissedDuplicateCount());
      try {
        const row = await getDatabase().getFirstAsync<{ n: number }>(
          `SELECT COUNT(*) AS n FROM expenses WHERE user_id = ? AND ${IN_RECYCLE_BIN};`,
          DEFAULT_USER_ID,
        );
        setBinCount(row?.n ?? 0);
      } catch {
        setBinCount(0);
      }
    }, []),
  );

  const ageDays = last ? (Date.now() - new Date(last).getTime()) / 86_400_000 : null;
  const stale = ageDays == null || ageDays > 7;

  // One screen (board "Backup and data"): the status with Back up now and Restore, automatic
  // backup, then everything else about your data in two groups.
  return (
    <BackupRestoreScreen
      header={({ backUp, restore }) => (
        // When it was last backed up, manual or automatic, and whether automatic backup is on.
        <View className="rounded-card px-3.5 py-3 mt-3" style={{ backgroundColor: stale ? theme.alpha("warning", 0.08) : theme.alpha("success", 0.08) }}>
          <View className="flex-row items-center" style={{ gap: 10 }}>
            <Ionicons name={stale ? "warning-outline" : "shield-checkmark-outline"} size={20} color={stale ? theme.warning : theme.success} />
            <View className="flex-1">
              <Text className="text-body font-semibold text-foreground">
                {last ? `Backed up ${formatLastBackupTime(last).toLowerCase()}` : "Not backed up yet"}
              </Text>
              <Text className="text-meta text-muted-foreground">
                {schedule.enabled ? `Automatic backup ${formatFrequency(schedule.frequencyHours).toLowerCase()}` : "Automatic backup is off"}
              </Text>
            </View>
          </View>
          <View className="flex-row mt-3" style={{ gap: 8 }}>
            <View className="flex-1">
              <Button title="Back up now" onPress={backUp} />
            </View>
            <View className="flex-1">
              <Button title="Restore" variant="outline" onPress={restore} />
            </View>
          </View>
        </View>
      )}
      footer={
      <View className="pt-2">
        <Label>Bring data in</Label>
        <Card>
          <Row icon="download-outline" title="Import from Excel" subtitle="Past transactions from a spreadsheet" onPress={() => router.push("/settings/import-excel")} first />
          <Row icon="checkmark-done-outline" title="Reconcile statements" subtitle="Match a statement against your ledger" onPress={() => router.push("/settings/reconciliation")} />
          <Row
            icon="calendar-clear-outline"
            title="Start date"
            subtitle={startDate ? `Ignoring before ${formatDisplayDate(startDate)}` : "Counting everything"}
            onPress={() => router.push("/settings/start-date")}
          />
        </Card>

        <Label>Deleted and kept</Label>
        <Card>
          <Row
            icon="trash-bin-outline"
            title="Recycle bin"
            subtitle={binCount > 0 ? `${binCount} deleted transaction${binCount === 1 ? "" : "s"}` : "Nothing deleted"}
            onPress={() => router.push("/settings/recycle-bin")}
            first
          />
          <Row
            icon="copy-outline"
            title="Duplicates you kept"
            subtitle={keptDupes > 0 ? `${keptDupes} group${keptDupes === 1 ? "" : "s"} marked "not a duplicate"` : "None yet"}
            onPress={() => router.push("/settings/dismissed-duplicates")}
          />
          <Row
            icon="trash-outline"
            danger
            title="Permanently delete data"
            subtitle="Pick dates and what to remove. Can't be undone."
            onPress={() => router.push("/settings/clean-up")}
          />
        </Card>
      </View>
      }
    />
  );
}

function Label({ children }: { children: string }) {
  return <Text className="text-label font-semibold uppercase tracking-wider text-muted-foreground mt-5 mb-2 px-1">{children}</Text>;
}

function Row({
  icon,
  title,
  subtitle,
  onPress,
  first,
  danger,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  title: string;
  subtitle: string;
  onPress: () => void;
  first?: boolean;
  danger?: boolean;
}) {
  const theme = useTheme();
  return (
    <Pressable
      onPress={onPress}
      className="flex-row items-center py-3"
      style={first ? undefined : { borderTopWidth: 1, borderTopColor: theme.border }}
      accessibilityRole="button"
    >
      <Ionicons name={icon} size={19} color={danger ? theme.danger : theme.mutedForeground} />
      <View className="flex-1 ml-3 mr-2">
        <Text className="text-body font-medium" style={{ color: danger ? theme.danger : theme.foreground }}>{title}</Text>
        <Text className="text-label text-muted-foreground mt-0.5">{subtitle}</Text>
      </View>
      <Ionicons name="chevron-forward" size={14} color={theme.mutedForeground} />
    </Pressable>
  );
}
