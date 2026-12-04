import { useState } from "react";
import { ScrollView, View } from "react-native";
import { SafeRow } from "@/components/home/MyMonthCard";
import { SafeToSpendDetail } from "@/components/home/SafeToSpendDetail";
import { Card } from "@/components/ui";
import type { SafeToSpend } from "@/services/safe-to-spend";

/** Safe to spend: the line on Home in each of its states, then the breakdown. Every figure is invented. */
const BASE: SafeToSpend = {
  kind: "salary", date: "2026-11-30", days: 12, inBank: 82400, owedOnCards: 21640, keep: 10000, minimumKeep: 10000,
  bills: [
    { key: "a", name: "Index fund SIP", date: "2026-11-20", amount: 10000, overdue: false, on: true },
    { key: "b", name: "Electricity", date: "2026-11-15", amount: 1850, overdue: true, on: true },
    { key: "c", name: "Phone", date: "2026-11-24", amount: 799, overdue: false, on: true },
    { key: "d", name: "EMI · Car loan", date: "2026-11-25", amount: 13525, overdue: false, on: true },
    { key: "e", name: "House help", date: "2026-11-28", amount: 3000, overdue: false, on: true },
  ],
  suggestion: { merchant: "broadband", name: "Broadband", amount: 1180, date: "2026-11-26", times: 4, lastExpenseId: "x" },
  budgetPerDay: 1238, usualDay: 1500, waitingForReview: 2, stale: false, seen: true,
};
const STATES: Partial<SafeToSpend>[] = [
  {}, { usualDay: 9000 }, { inBank: 50000 }, { kind: "late", days: null }, { kind: "month" }, { stale: true }, { seen: false },
];

export default function SafeToSpendPreview() {
  const [d, setD] = useState(BASE);
  const nothing = () => {};
  return (
    <ScrollView className="flex-1 bg-background" contentContainerStyle={{ padding: 16, gap: 12, maxWidth: 390 }}>
      {STATES.map((s, i) => (
        <Card key={i} className="py-1">
          <SafeRow d={{ ...BASE, ...s }} />
        </Card>
      ))}
      <View className="h-4" />
      <SafeToSpendDetail
        d={d}
        onToggleBill={(key, on) => setD({ ...d, bills: d.bills.map((b) => (b.key === key ? { ...b, on } : b)) })}
        onKeep={(v) => setD({ ...d, keep: v ?? d.minimumKeep })}
        onAdd={() => setD({ ...d, suggestion: null })}
        onDismiss={() => setD({ ...d, suggestion: null })}
        onCheckBalances={nothing}
        onBalancesRight={nothing}
        onReview={nothing}
        onReminders={nothing}
      />
    </ScrollView>
  );
}
