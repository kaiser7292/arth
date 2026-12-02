import { useCallback, useState } from "react";
import { Pressable, View } from "react-native";
import Animated from "react-native-reanimated";
import Ionicons from "@expo/vector-icons/Ionicons";
import { listLayout } from "@/components/motion/motion";
import type { MoreAction } from "@/components/expense/MoreActionsSheet";
import { Chip, DrawerCell, EmptyState, GroupHeading, ListToolbar, LoadFailed, LoadFailedBanner, SkeletonList, Text, type ChipTone } from "@/components/ui";
import { DEFAULT_USER_ID } from "@/constants/app";
import { useListTools } from "@/hooks/use-list-tools";
import { useTheme } from "@/hooks/use-theme";
import { BIN_TYPE_LABELS, getOtherBinItems, removeBinItem, type BinItem, type BinType } from "@/services/recycle-bin";
import { deleteAllSmsRecords, getSmsLinkedExpenseInfo } from "@/services/sms";
import { formatDisplayDate } from "@/utils/date";
import { formatAmount } from "@/utils/format";
import type { ListField, ListSort } from "@/utils/list-tools";
import { agoLabel } from "@/utils/recycle-bin";
import { BinMenuButton } from "./BinMenuButton";
import { BinSheet, type BinSheetContent } from "./BinSheet";
import { useBinList } from "./use-bin-list";

const FIELDS: ListField<BinItem>[] = [
  {
    id: "type",
    label: "Type",
    keyOf: (i) => i.type,
    labelOf: (k) => BIN_TYPE_LABELS[k as BinType] ?? k,
    group: true,
    filter: true,
    groupOrder: "first",
  },
];
const SORTS: ListSort<BinItem>[] = [
  { id: "listed", label: "As listed" },
  { id: "name", label: "Name (A–Z)", compare: (a, b) => a.title.localeCompare(b.title) },
];
const search = (i: BinItem) => ({ texts: [i.title, i.subtitle, BIN_TYPE_LABELS[i.type]] });
const STATUS_TONES: Record<string, ChipTone> = { Failed: "danger", Pending: "warning", Processed: "success" };
const items = (n: number) => `${n} ${n === 1 ? "item" : "items"}`;
const transactions = (n: number) => `${n} ${n === 1 ? "transaction" : "transactions"}`;

/** Everything else in the bin, grouped by what it is, with the same toolbar and headings. */
export function BinOther() {
  const theme = useTheme();
  const [rows, setRows] = useState<BinItem[]>([]);
  const [sheet, setSheet] = useState<BinSheetContent | null>(null);
  const { loading, failed, busy, load, run, confirm } = useBinList(
    useCallback(async () => setRows(await getOtherBinItems(DEFAULT_USER_ID)), []),
  );
  const tools = useListTools<BinItem>({
    screen: "recycle_bin_other",
    noun: { one: "item", many: "items" },
    rows,
    fields: FIELDS,
    sorts: SORTS,
    defaultGroup: "type",
    searchPlaceholder: "Search name",
    search,
  });

  const askRemove = async (item: BinItem) => {
    if (item.type === "message") {
      let message = "Arth reads it again on the next scan.";
      if (item.hasTransaction) {
        // Say a transaction goes too even when its details can't be read.
        const info = await getSmsLinkedExpenseInfo(item.id).catch(() => null);
        const what = info
          ? `The ${info.nature === "credit" ? "credit" : "expense"} of ${formatAmount(info.amount)}${info.accountLabel ? ` in ${info.accountLabel}` : ""}`
          : "The transaction";
        message = `${what} made from it is deleted forever too. This can't be undone.`;
      }
      confirm("Delete this message record?", message, "Delete", true, async () => {
        await item.remove();
        return "Message record deleted";
      });
      return;
    }
    confirm(`Delete "${item.title}" forever?`, [item.goesWithIt, "This can't be undone."].filter(Boolean).join(" "), "Delete forever", true, async () =>
      (await removeBinItem(item)) ? `Deleted ${item.title} forever` : `${item.title} is still in use, so it stays`,
    );
  };

  const openRow = (item: BinItem) => {
    const { restore } = item;
    const actions: MoreAction[] = [];
    if (restore) {
      actions.push({
        key: "restore",
        label: "Restore",
        hint: "Puts it back where it was",
        icon: "refresh-outline",
        onPress: () =>
          void run(async () => {
            await restore();
            return `Restored ${item.title}`;
          }),
      });
    }
    actions.push({
      key: "delete",
      label: item.type === "message" ? "Delete record" : "Delete forever",
      hint: item.hasTransaction ? "Deletes the transaction made from it too" : (item.goesWithIt ?? "Can't be undone"),
      icon: "trash-outline",
      danger: true,
      onPress: () => void askRemove(item),
    });
    setSheet({ title: item.title, subtitle: item.subtitle, actions });
  };

  // Message records never go with "all": deleting one deletes the live transaction made from it.
  const deletable = tools.rows.filter((i) => i.type !== "message");
  const messages = rows.filter((i) => i.type === "message");

  const canClearMessages = messages.length > 0 && !tools.narrowed;

  const openMenu = () => {
    const n = deletable.length;
    const which = tools.narrowed ? `the ${n} shown` : `all ${n}`;
    const linked = messages.filter((m) => m.hasTransaction).length;
    const actions: MoreAction[] = [];
    if (n > 0) {
      const alsoGoes = [...new Map(deletable.filter((i) => i.goesWithIt).map((i) => [i.type, `${BIN_TYPE_LABELS[i.type]}: ${i.goesWithIt}`])).values()];
      actions.push(
        {
          key: "restore",
          label: `Restore ${which}`,
          hint: "Puts each back where it was",
          icon: "refresh-outline",
          onPress: () =>
            confirm(`Restore ${items(n)}?`, "Each goes back where it was.", "Restore", false, async () => {
              for (const i of deletable) await i.restore?.();
              return `Restored ${items(n)}`;
            }),
        },
        {
          key: "delete",
          label: `Delete ${which} forever`,
          hint: "Can't be undone. Scanned messages stay",
          icon: "trash-outline",
          danger: true,
          onPress: () =>
            confirm(`Delete ${items(n)} forever?`, [...alsoGoes, "This can't be undone."].join("\n"), "Delete forever", true, async () => {
              let left = 0;
              // One that can't go (still in use) doesn't stop the rest.
              for (const i of deletable) if (!(await removeBinItem(i))) left++;
              return left > 0
                ? `Deleted ${n - left}. ${left} still in use ${left === 1 ? "stays" : "stay"}`
                : `Deleted ${items(n)} forever`;
            }),
        },
      );
    }
    // Clears every record, so not while only some are shown.
    if (canClearMessages) {
      actions.push({
        key: "messages",
        label: `Clear all ${messages.length} scanned messages`,
        hint: linked > 0 ? `Deletes ${transactions(linked)} made from them too` : "Arth reads them again on the next scan",
        icon: "chatbox-outline",
        danger: true,
        onPress: () =>
          confirm(
            "Clear all scanned messages?",
            linked > 0
              ? `${transactions(linked)} made from them will be deleted forever too. This can't be undone.`
              : "Arth reads them again on the next scan.",
            "Clear all",
            true,
            async () => {
              await deleteAllSmsRecords(DEFAULT_USER_ID);
              return "Scanned messages cleared";
            },
          ),
      });
    }
    setSheet({ title: "Other", subtitle: tools.narrowed ? `${tools.rows.length} shown of ${items(rows.length)}` : items(rows.length), actions });
  };

  const menu = <BinMenuButton onPress={(deletable.length > 0 || canClearMessages) && !busy ? openMenu : undefined} />;

  if (loading || rows.length === 0) {
    return (
      <View style={{ flex: 1 }}>
        {menu}
        {loading ? (
          <SkeletonList rows={7} />
        ) : failed ? (
          <LoadFailed onRetry={load} />
        ) : (
          <EmptyState
            icon="trash-bin-outline"
            title="Nothing else here"
            subtitle="Deleted categories, accounts, people, rules, templates and vault entries wait here."
          />
        )}
      </View>
    );
  }

  return (
    <View style={{ flex: 1 }}>
      {menu}
      {failed && <LoadFailedBanner onRetry={load} />}
      <ListToolbar {...tools.toolbar} />
      {tools.filterSheet}
      <Animated.FlatList
        style={{ flex: 1 }}
        itemLayoutAnimation={listLayout()}
        initialNumToRender={14}
        maxToRenderPerBatch={12}
        windowSize={9}
        data={tools.grouped}
        keyExtractor={(row) => (row.type === "heading" ? `heading-${row.key}` : row.item.key)}
        keyboardShouldPersistTaps="handled"
        ListEmptyComponent={<EmptyState icon="search-outline" title="Nothing matches" subtitle="Try another search or fewer filters" />}
        renderItem={({ item: row }) => {
          if (row.type === "heading") {
            return <GroupHeading label={row.label} count={row.count} total={0} open={row.open} onToggle={row.onToggle} noun={row.noun} flat />;
          }
          const item = row.item;
          const when = item.receivedAt ? formatDisplayDate(new Date(item.receivedAt)) : agoLabel("Deleted", item.deletedAt);
          return (
            <DrawerCell row={row} flat>
              <Pressable
                onPress={() => {
                  if (!busy) openRow(item);
                }}
                className="flex-row items-start px-4 py-3 border-b border-border"
                accessibilityRole="button"
                accessibilityLabel={`${item.title}, ${BIN_TYPE_LABELS[item.type]}`}
              >
                <View className="w-10 h-10 rounded-control items-center justify-center mr-3" style={{ backgroundColor: theme.alpha("foreground", 0.06) }}>
                  <Ionicons name={item.icon} size={20} color={theme.mutedForeground} />
                </View>
                <View className="flex-1" style={{ minWidth: 0 }}>
                  <View className="flex-row items-center" style={{ gap: 8 }}>
                    <Text className="flex-1 text-body font-semibold text-foreground" numberOfLines={1}>
                      {item.title}
                    </Text>
                    {item.status ? <Chip variant="status" label={item.status} tone={STATUS_TONES[item.status] ?? "neutral"} /> : null}
                  </View>
                  <View className="flex-row items-end mt-1" style={{ gap: 8 }}>
                    <Text className="flex-1 text-meta text-muted-foreground" numberOfLines={item.type === "message" ? 2 : 1}>
                      {item.subtitle ?? BIN_TYPE_LABELS[item.type]}
                    </Text>
                    {when ? <Text className="text-label text-muted-foreground shrink-0">{when}</Text> : null}
                  </View>
                </View>
              </Pressable>
            </DrawerCell>
          );
        }}
        contentContainerStyle={{ paddingBottom: 48 }}
      />
      <BinSheet content={sheet} onClose={() => setSheet(null)} />
    </View>
  );
}
