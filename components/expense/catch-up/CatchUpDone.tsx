import { useEffect } from "react";
import { View } from "react-native";
import { Button, EmptyState, Text } from "@/components/ui";
import { AnimatedNumber, Appear } from "@/components/motion";
import type { CatchUpStats } from "@/services/catch-up";
import { maybeAskForReview } from "@/services/review-prompt";
import { formatAmount } from "@/utils/format";

interface CatchUpDoneProps {
  stats: CatchUpStats;
  onViewSpending: () => void;
  onClose: () => void;
}

export function CatchUpDone({ stats, onViewSpending, onClose }: CatchUpDoneProps) {
  // A good moment to ask for a Play rating: the queue is clear and something was approved.
  // maybeAskForReview decides whether to (rarely), after the screen has settled.
  const approvedAny = stats.approved > 0;
  useEffect(() => {
    if (!approvedAny) return;
    const timer = setTimeout(() => void maybeAskForReview(), 1200);
    return () => clearTimeout(timer);
  }, [approvedAny]);

  const lines: string[] = [];
  if (stats.approved > 0) {
    lines.push(
      `Approved ${stats.approved}${stats.approvedSpend > 0 ? ` (${formatAmount(stats.approvedSpend)} spent)` : ""}`,
    );
  }
  if (stats.resolved > 0) lines.push(`Sorted out ${stats.resolved}`);
  if (stats.rejected > 0) lines.push(`Rejected ${stats.rejected}`);
  if (stats.skipped > 0) lines.push(`Skipped ${stats.skipped}`);

  const subtitle = [
    lines.join(" · "),
    stats.skipped > 0
      ? `${stats.skipped} skipped item${stats.skipped !== 1 ? "s are" : " is"} still in your review queue.`
      : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    // flex: 1 - EmptyState fills the screen to centre itself; without it the wrapper collapsed to
    // its content and the summary and buttons ended up pushed to the top, partly hidden.
    <Appear style={{ flex: 1 }}>
    <EmptyState
      icon="checkmark-done-outline"
      title="You're all caught up"
      subtitle={subtitle || undefined}
      action={
        <View className="w-full px-4 mt-4 gap-3">
          {stats.approvedSpend > 0 && (
            <View className="items-center mb-2">
              <Text className="text-label font-semibold uppercase tracking-wider text-muted-foreground">Spending approved</Text>
              {/* Counts up to what was just approved. */}
              <AnimatedNumber value={stats.approvedSpend} className="text-title font-bold text-foreground mt-1" />
              {/* Split bills count only your share; say so, or the total looks short of the cards. */}
              {stats.approvedPaid > stats.approvedSpend + 0.5 && (
                <Text className="text-label text-muted-foreground mt-1">
                  Your share of {formatAmount(stats.approvedPaid)} paid
                </Text>
              )}
            </View>
          )}
          <View className="flex-row" style={{ gap: 8 }}>
            <View className="flex-1">
              <Button title="Done" variant="outline" onPress={onClose} />
            </View>
            <View className="flex-1">
              <Button title="See spending" onPress={onViewSpending} />
            </View>
          </View>
        </View>
      }
    />
    </Appear>
  );
}
