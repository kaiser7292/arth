import { View, Pressable } from "react-native";
import { Text } from "@/components/ui";
import Ionicons from "@expo/vector-icons/Ionicons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useTheme } from "@/hooks/use-theme";

interface BulkActionBarProps {
  selectedCount: number;
  /** Left out on a list of only credits, which have a type instead. */
  onChangeCategory?: () => void;
  /** On lists with credits. */
  onChangeType?: () => void;
  onChangePaymentMode: () => void;
  onChangeAccount: () => void;
  onChangeMerchant: () => void;
  onChangeDate: () => void;
  onCancel: () => void;
}

export function BulkActionBar({
  selectedCount,
  onChangeCategory,
  onChangeType,
  onChangePaymentMode,
  onChangeAccount,
  onChangeMerchant,
  onChangeDate,
  onCancel,
}: BulkActionBarProps) {
  const actions: BulkAction[] = [
    ...(onChangeCategory ? [{ label: "Category", icon: "grid-outline" as const, onPress: onChangeCategory }] : []),
    ...(onChangeType ? [{ label: "Type", icon: "pricetag-outline" as const, onPress: onChangeType }] : []),
    { label: "Mode", icon: "card-outline" as const, onPress: onChangePaymentMode },
    { label: "Account", icon: "wallet-outline" as const, onPress: onChangeAccount },
    { label: "Merchant", icon: "storefront-outline" as const, onPress: onChangeMerchant },
    { label: "Date", icon: "calendar-outline" as const, onPress: onChangeDate },
  ].map((a) => ({ ...a, accessibilityLabel: `Change ${a.label.toLowerCase()}` }));

  return <BulkBar selectedCount={selectedCount} actions={actions} onCancel={onCancel} />;
}

export interface BulkAction {
  label: string;
  icon: keyof typeof Ionicons.glyphMap;
  onPress: () => void;
  danger?: boolean;
  disabled?: boolean;
  /** Read out instead of the label. */
  accessibilityLabel?: string;
}

/** The bar itself, for any list where rows can be picked: how many, Cancel, and what to do with them. */
export function BulkBar({ selectedCount, actions, onCancel }: { selectedCount: number; actions: BulkAction[]; onCancel: () => void }) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();

  return (
    <View
      className="absolute left-0 right-0 bottom-0 border-t border-border"
      style={{ backgroundColor: theme.card, paddingBottom: Math.max(insets.bottom, 8) }}
    >
      {/* Header row */}
      <View className="flex-row items-center justify-between px-4 pt-3 pb-2">
        <Text className="text-body font-semibold text-foreground">
          {selectedCount} selected
        </Text>
        <Pressable onPress={onCancel} hitSlop={8} accessibilityRole="button">
          <Text className="text-body font-semibold" style={{ color: theme.primary }}>Cancel</Text>
        </Pressable>
      </View>

      {/* Action buttons */}
      <View className="flex-row justify-around px-2 pb-1">
        {actions.map((action) => (
          <Pressable
            key={action.label}
            onPress={action.onPress}
            className="items-center px-2 py-1.5"
            disabled={action.disabled}
            style={{ minHeight: 48, opacity: action.disabled ? 0.5 : 1 }}
            accessibilityRole="button"
            accessibilityState={{ disabled: !!action.disabled }}
            accessibilityLabel={action.accessibilityLabel ?? action.label}
          >
            <Ionicons name={action.icon} size={20} color={action.danger ? theme.danger : theme.primary} />
            <Text className="text-label font-semibold mt-1 text-foreground">
              {action.label}
            </Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}
