import { View } from "react-native";
import { MoreActionRow, type MoreAction } from "@/components/expense/MoreActionsSheet";
import { Sheet, Text } from "@/components/ui";

export interface BinSheetContent {
  title: string;
  subtitle?: string | null;
  actions: MoreAction[];
}

/** What you can do with one thing in the bin, or with the whole list (the header's ⋯). */
export function BinSheet({ content, onClose }: { content: BinSheetContent | null; onClose: () => void }) {
  return (
    <Sheet visible={content != null} onClose={onClose}>
      {content && (
        <View className="px-5 pb-4">
          <Text className="text-title font-bold text-foreground" numberOfLines={2} accessibilityRole="header">
            {content.title}
          </Text>
          {content.subtitle ? (
            <Text className="text-meta text-muted-foreground mt-1" numberOfLines={6}>
              {content.subtitle}
            </Text>
          ) : null}
          <View className="pt-2">
            {content.actions.map((a) => (
              <MoreActionRow key={a.key} action={a} onClose={onClose} />
            ))}
          </View>
        </View>
      )}
    </Sheet>
  );
}
