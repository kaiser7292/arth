import Ionicons from "@expo/vector-icons/Ionicons";
import { View } from "react-native";
import { EntryRow, FAB, GroupHeading, Text } from "@/components/ui";
import { AccountTypeTile } from "@/components/ui/AccountTypeIcon";
import { useTheme } from "@/hooks/use-theme";
import { Frame } from "../preview-kit/Frame";

type Row = { name: string; sub?: string; amount?: string; note?: string; owed?: boolean; closed?: boolean };

/** Website screenshot: Accounts list with balances and dues. Invented data. */
export default function ShotAccounts() {
  const theme = useTheme();
  const groups: { title: string; type: string; tag?: string; owed?: boolean; rows: Row[] }[] = [
    {
      title: "Savings",
      type: "savings",
      tag: "₹2.3L",
      rows: [
        { name: "HDFC ****4821", sub: "2 modes", amount: "₹1,88,480", note: "balance" },
        { name: "SBI ****2207", sub: "1 mode", amount: "₹38,210", note: "balance" },
        { name: "Joint account", sub: "Axis · Closed Jun 2026", closed: true },
      ],
    },
    {
      title: "Credit cards",
      type: "credit_card",
      rows: [
        { name: "ICICI ****1093", sub: "1 mode", amount: "₹18,240", note: "owed", owed: true },
        { name: "Axis ****6604", note: "Nothing due" },
      ],
    },
    { title: "Loans", type: "loan", rows: [{ name: "Car loan", sub: "HDFC", amount: "₹6,13,662", note: "left to pay", owed: true }] },
    { title: "Pension", type: "pension", rows: [{ name: "EPF", amount: "₹6,84,500", note: "balance" }] },
  ];
  return (
    <Frame title="Accounts" back overlay={<FAB icon="add" label="Account" onPress={() => {}} />}>
      <View className="mx-4 my-2 flex-row items-center" style={{ gap: 6 }}>
        <View className="flex-1 flex-row items-center rounded-control border border-border bg-card px-3" style={{ height: 44, gap: 8 }}>
          <Ionicons name="search-outline" size={18} color={theme.mutedForeground} />
          <Text className="flex-1 text-body text-faint-foreground">Search accounts</Text>
        </View>
        <View className="items-center justify-center rounded-control border" style={{ width: 44, height: 44, borderColor: theme.alpha("foreground", 0.15) }}>
          <Ionicons name="funnel-outline" size={18} color={theme.mutedForeground} />
        </View>
      </View>
      <View className="flex-row items-center px-4 py-3 border-b border-border" style={{ backgroundColor: theme.alpha("warning", 0.08), gap: 12 }}>
        <Ionicons name="copy-outline" size={20} color={theme.warning} />
        <View className="flex-1">
          <Text className="text-body font-semibold text-foreground">1 account looks recorded twice</Text>
          <Text className="text-meta text-muted-foreground">Same bank and last digits · review and merge</Text>
        </View>
        <Ionicons name="chevron-forward" size={16} color={theme.mutedForeground} />
      </View>
      {groups.map((g) => (
        <View key={g.title}>
          <GroupHeading label={g.title} count={g.rows.length} total={0} open onToggle={() => {}} flat tag={g.tag ? { label: g.tag } : null} />
          {g.rows.map((r) => (
            <EntryRow
              key={r.name}
              onPress={() => {}}
              leading={<AccountTypeTile type={g.type} size={40} radius={10} />}
              title={r.name}
              subtitle={r.sub}
              amount={r.amount}
              amountColor={r.owed ? theme.danger : undefined}
              note={r.note}
              status={r.closed ? { label: "Closed" } : null}
              dimmed={r.closed}
            />
          ))}
        </View>
      ))}
    </Frame>
  );
}
