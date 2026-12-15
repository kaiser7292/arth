import { Modal, Pressable, View } from "react-native";
import { useRouter } from "expo-router";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Button, Card, Chip, Text } from "@/components/ui";
import { tint } from "@/constants/brand";
import { Avatar } from "@/components/household/HouseholdBits";
import { useTheme } from "@/hooks/use-theme";
import { formatAmount, formatDateForDisplay } from "@/utils/expense-validation";
import type { CategoryLook } from "@/services/household/category-look";
import type { StatementRow } from "@/services/household/statement";

const SPLIT_LABEL: Record<string, string> = { equal: "split equally", payer_all: "shared, paid in full", custom: "custom split" };

/**
 * One household transaction, laid out like a row in Transactions: category icon, title and details,
 * amount and date. The line under the details says what it means between you ("you owe ₹1,150").
 * Your own rows open their transaction; anyone else's show the read-only view.
 */
export function StatementRowItem({
  row,
  myMemberId,
  category,
  needsAccount,
  hideDate,
  onView,
}: {
  row: StatementRow;
  myMemberId: string | null;
  category?: CategoryLook | null;
  /** Someone else recorded it as paid by me, and I haven't said where the money came from. */
  needsAccount?: boolean;
  /** Under a day heading the row doesn't repeat the date, as on Transactions. */
  hideDate?: boolean;
  onView: (row: StatementRow) => void;
}) {
  const router = useRouter();
  const theme = useTheme();
  const { relation: rel } = row;
  const isSettle = rel.kind === "settle";
  const iconColor = isSettle ? theme.data.transfer : category?.color ?? theme.mutedForeground;
  // It may have come from another phone, so only an icon this build has.
  const own = category && category.icon in Ionicons.glyphMap ? (category.icon as keyof typeof Ionicons.glyphMap) : "receipt-outline";
  const icon = isSettle ? "swap-horizontal-outline" : own;
  const title = row.merchant || row.category || (isSettle ? "Settle-up" : "Shared");
  // The category is a chip, as on Transactions; who paid and how it's split follow it.
  const chipLabel = isSettle ? null : row.category && row.category !== title ? row.category : null;
  const meta = [
    row.member.id === myMemberId ? "You paid" : `${row.member.name} paid`,
    isSettle ? "settle-up" : rel.kind === "personal" ? "personal" : SPLIT_LABEL[row.split ?? "equal"],
  ].join(" · ");
  const status: { label: string; tone: "danger" | "primary" | "warning" } | null =
    rel.kind === "you_owe"
      ? { label: `You owe ${formatAmount(rel.amount)}`, tone: "danger" }
      : rel.kind === "owes_you"
        ? { label: `${rel.with} owes ${formatAmount(rel.amount)}`, tone: "primary" }
        : null;
  const flags = [
    needsAccount ? { label: "Needs an account", color: theme.warning } : null,
    row.editState === "edited" ? { label: "Edited by the head", color: theme.primary } : null,
    row.editState === "waiting" ? { label: "Change waiting for approval", color: theme.warning } : null,
  ].filter((f): f is { label: string; color: string } => f != null);

  return (
    <Pressable
      onPress={() => (row.expenseId ? router.push(`/expense/${row.expenseId}`) : onView(row))}
      accessibilityRole="button"
      className="flex-row items-start px-4 py-3 border-b border-border"
    >
      <View className="w-10 h-10 rounded-control items-center justify-center mr-3" style={{ backgroundColor: tint(iconColor, 0.12) }}>
        <Ionicons name={icon} size={20} color={iconColor} />
      </View>
      <View className="flex-1" style={{ minWidth: 0 }}>
        {/* Line 1: name and amount */}
        <View className="flex-row items-center">
          <Text className="flex-1 text-body font-semibold text-foreground mr-3" numberOfLines={1}>{title}</Text>
          <Text className="text-body font-bold shrink-0" style={{ color: isSettle ? theme.mutedForeground : theme.foreground }}>
            {formatAmount(row.paid)}
          </Text>
        </View>
        {/* Line 2: category chip, who paid and the split, then the date on the right */}
        <View className="flex-row items-center mt-1" style={{ gap: 8 }}>
          <View className="flex-1 flex-row items-center overflow-hidden" style={{ gap: 6, minWidth: 0 }}>
            {chipLabel ? <Chip variant="category" label={chipLabel} color={category?.color ?? theme.mutedForeground} className="shrink" /> : null}
            <Avatar member={row.member} size={16} />
            <Text className="text-meta text-muted-foreground shrink" numberOfLines={1}>{meta}</Text>
          </View>
          {!hideDate ? <Text className="text-label text-muted-foreground shrink-0">{formatDateForDisplay(row.date)}</Text> : null}
        </View>
        {/* Line 3: what it means between you, and anything waiting on someone */}
        {status || flags.length > 0 ? (
          <View className="flex-row flex-wrap items-center mt-1.5" style={{ gap: 6 }}>
            {status ? <Chip variant="status" tone={status.tone} label={status.label} /> : null}
            {flags.map((f) => (
              <Text key={f.label} className="text-label" style={{ color: f.color }} numberOfLines={1}>{f.label}</Text>
            ))}
          </View>
        ) : null}
      </View>
    </Pressable>
  );
}

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <View className="flex-row justify-between py-2 border-b border-border">
      <Text className="text-sm text-muted-foreground mr-3">{label}</Text>
      <Text className="text-sm text-foreground flex-1 text-right">{value}</Text>
    </View>
  );
}

/** A household transaction that isn't yours: everything that was shared, nothing to change. */
export function StatementRowDetail({
  row,
  myMemberId,
  action,
  onClose,
}: {
  row: StatementRow | null;
  myMemberId: string | null;
  /** One thing to do with it from my side, like saying where a bill I paid came from. */
  action?: { label: string; onPress: () => void } | null;
  onClose: () => void;
}) {
  const theme = useTheme();
  const isSettle = row?.relation.kind === "settle";
  return (
    <Modal visible={row !== null} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable
        onPress={onClose}
        style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.65)", justifyContent: "center", paddingHorizontal: 16 }}
      >
        <Pressable onPress={() => {}}>
          {row && (
            <Card>
              <Text className="text-base font-semibold text-foreground" numberOfLines={2}>{row.merchant || row.category || "Shared"}</Text>
              <Text className="text-2xl font-bold text-foreground mt-1 mb-2">{formatAmount(row.paid)}</Text>
              <Detail label="Date" value={formatDateForDisplay(row.date)} />
              <Detail label={isSettle ? "From" : "Paid by"} value={row.member.id === myMemberId ? "You" : row.member.name} />
              {row.category && <Detail label="Category" value={row.category} />}
              {row.paymentMode && <Detail label="Paid with" value={row.paymentMode} />}
              {row.note && <Detail label="Note" value={row.note} />}
              <Detail label="Type" value={isSettle ? "Settle-up" : row.relation.kind === "personal" ? "Personal" : SPLIT_LABEL[row.split ?? "equal"]} />
              {row.shares.map((share) => (
                <Detail key={share.name} label={share.name === "You" ? "You owe" : `${share.name} owes`} value={formatAmount(share.amount)} />
              ))}
              {row.editState && (
                <Text className="text-xs text-muted-foreground mt-3">
                  {row.editState === "waiting" ? "A change to it is waiting for the head to approve." : "The head of the household has corrected it."}
                </Text>
              )}
              {action && <Button title={action.label} onPress={action.onPress} className="mt-3" />}
              <Pressable onPress={onClose} className="mt-3 py-2.5 rounded-lg items-center border border-border" accessibilityRole="button">
                <Text className="text-sm font-semibold" style={{ color: theme.primary }}>Close</Text>
              </Pressable>
            </Card>
          )}
        </Pressable>
      </Pressable>
    </Modal>
  );
}
