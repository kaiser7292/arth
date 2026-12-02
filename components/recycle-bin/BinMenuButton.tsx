import Ionicons from "@expo/vector-icons/Ionicons";
import { Stack } from "expo-router";
import { Pressable } from "react-native";
import { HeaderGlobalActions } from "@/components/ui/HeaderGlobalActions";
import { useTheme } from "@/hooks/use-theme";

/** The header's ⋯, for what applies to the whole list. Not there when there's nothing to act on. */
export function BinMenuButton({ onPress }: { onPress?: () => void }) {
  const theme = useTheme();
  return (
    <Stack.Screen
      options={{
        headerRight: () => (
          <HeaderGlobalActions
            trailing={
              onPress ? (
                <Pressable
                  onPress={onPress}
                  hitSlop={8}
                  style={{ padding: 4 }}
                  accessibilityRole="button"
                  accessibilityLabel="More for this list"
                >
                  <Ionicons name="ellipsis-vertical" size={20} color={theme.primary} />
                </Pressable>
              ) : undefined
            }
          />
        ),
      }}
    />
  );
}
