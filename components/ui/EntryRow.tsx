import type { ReactNode } from "react";
import { Pressable, View } from "react-native";
import { Chip, type ChipTone } from "./Chip";
import { Text } from "./Text";
import { useTheme } from "@/hooks/use-theme";

export interface EntryRowProps {
  /** The icon tile or date leaf, 36 to 46px. */
  leading: ReactNode;
  title: string;
  subtitle?: string | null;
  subtitleLines?: number;
  /** Already formatted, so hidden amounts stay hidden. */
  amount?: string | null;
  amountColor?: string;
  /** What the amount is, or when: "owed", "tomorrow". */
  note?: string | null;
  noteColor?: string;
  status?: { label: string; tone?: ChipTone } | null;
  dimmed?: boolean;
  onPress: () => void;
}

/**
 * One thing you keep in Arth (an account, a reminder, a Vault entry), drawn like a transaction:
 * edge to edge with a hairline under it, no card. The figure that matters is on the right in bold
 * and says what it is underneath (owner, Dec 2026).
 */
export function EntryRow({
  leading,
  title,
  subtitle,
  subtitleLines = 1,
  amount,
  amountColor,
  note,
  noteColor,
  status,
  dimmed,
  onPress,
}: EntryRowProps) {
  const theme = useTheme();
  return (
    <Pressable
      onPress={onPress}
      className="flex-row items-center px-4 py-3 border-b border-border"
      style={{ minHeight: 66, gap: 12, opacity: dimmed ? 0.7 : 1 }}
      accessibilityRole="button"
      accessibilityLabel={[title, subtitle, amount, note, status?.label].filter(Boolean).join(", ")}
    >
      {leading}
      <View className="flex-1" style={{ minWidth: 0 }}>
        <Text className="text-body font-semibold text-foreground" numberOfLines={1}>
          {title}
        </Text>
        {subtitle ? (
          <Text className="text-meta text-muted-foreground mt-0.5" numberOfLines={subtitleLines}>
            {subtitle}
          </Text>
        ) : null}
      </View>
      {amount || note ? (
        <View className="items-end shrink-0">
          {amount ? (
            <Text className="text-body font-bold" style={{ color: amountColor ?? theme.foreground }} numberOfLines={1}>
              {amount}
            </Text>
          ) : null}
          {note ? (
            <Text className={`text-label ${amount ? "mt-0.5" : ""}`} style={{ color: noteColor ?? theme.mutedForeground }} numberOfLines={1}>
              {note}
            </Text>
          ) : null}
        </View>
      ) : null}
      {status ? <Chip variant="status" className="self-center" tone={status.tone ?? "neutral"} label={status.label} /> : null}
    </Pressable>
  );
}
