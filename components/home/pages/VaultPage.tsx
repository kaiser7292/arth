import Ionicons from "@expo/vector-icons/Ionicons";

import { useRouter } from "expo-router";
import { useCallback, useMemo, useState } from "react";
import { View } from "react-native";
import Animated from "react-native-reanimated";
import { listLayout } from "@/components/motion/motion";
import { DrawerCell, EntryRow, FAB, GroupHeading, LoadingState, Text } from "@/components/ui";
import { useGroupDrawers } from "@/hooks/use-group-drawers";
import { VaultIcon } from "@/components/ui/VaultIcon";
import { useDataRefresh } from "@/hooks/use-data-refresh";

import {
  VAULT_CATEGORY_GROUPS,
  VAULT_CATEGORY_ICONS,
  VAULT_CATEGORY_LABELS,
  VaultCategory,
  VaultEntry,
  getVaultEntries,
  vaultEntryMatches,
} from "@/services/vault";
import { consumeVaultPreload } from "@/services/home-preload";
import { useTheme } from "@/hooks/use-theme";
import { LoadFailed } from "@/components/ui/ListToolbar";
import { ListToolbar } from "@/components/ui/ListToolbar";
import { tint } from "@/constants/brand";

const LINK_CATEGORIES = ["banking", "card", "demat", "statement_pwd"];
type VaultRow = { type: "heading"; category: VaultCategory; count: number } | { type: "item"; item: VaultEntry };

// statement_pwd isn't offered for new entries, but older ones still need to be reachable.
const ALL_CATEGORIES: VaultCategory[] = [...VAULT_CATEGORY_GROUPS.flatMap((g) => g.categories), "statement_pwd"];

/**
 * The Vault list.
 *
 * The single implementation. `app/vault/index.tsx` is a thin route around this, and the Home
 * swipe-pager renders it directly - previously each had its own near-identical 190-line copy, so
 * every change to the vault had to be made twice or the two silently drifted.
 *
 * The route and the pager differ only in chrome: the route wraps this in a ScreenContainer and
 * offers a FAB, while the pager has no room for one and uses an inline add row instead.
 */
export function VaultPage({ showInlineAdd = false }: { showInlineAdd?: boolean } = {}) {
  const router = useRouter();
  const theme = useTheme();
  const [entries, setEntries] = useState<VaultEntry[]>([]);
  const [query, setQuery] = useState("");
  const [loaded, setLoaded] = useState(false);

  const [loadFailed, setLoadFailed] = useState(false);
  const load = useCallback(async () => {
    try {
      const preload = consumeVaultPreload();
      const data = preload ? preload.entries : await getVaultEntries();
      setEntries(data);
      setLoadFailed(false);
    } catch {
      setLoadFailed(true);
      // db not ready
    }
    setLoaded(true);
  }, []);

  useDataRefresh(load);

  // Always grouped by type (owner, Nov 2026), in the order the add form lists them; search keeps
  // only the types with a match.
  const flat = useMemo<VaultRow[]>(
    () =>
      ALL_CATEGORIES.flatMap((category): VaultRow[] => {
        const items = entries.filter((e) => e.category === category && vaultEntryMatches(e, query));
        if (items.length === 0) return [];
        return [{ type: "heading", category, count: items.length }, ...items.map((item): VaultRow => ({ type: "item", item }))];
      }),
    [entries, query],
  );
  const rows = useGroupDrawers(flat, {
    isHeading: (r) => r.type === "heading",
    keyOf: (r) => (r.type === "heading" ? r.category : ""),
    resetKey: "type",
    allClosed: true,
    search: query,
  });

  const renderEntry = (item: VaultEntry) => {
    const needsLink = LINK_CATEGORIES.includes(item.category) && !item.linked_account_id;
    return (
      <EntryRow
        onPress={() => router.push(`/vault/${item.id}`)}
        leading={
          <View className="w-10 h-10 rounded-control items-center justify-center" style={{ backgroundColor: tint(theme.primary, 0.1) }}>
            <Ionicons name={VAULT_CATEGORY_ICONS[item.category] as keyof typeof Ionicons.glyphMap} size={20} color={theme.primary} />
          </View>
        }
        title={item.title}
        subtitle={item.email || item.username || item.phone}
        status={needsLink ? { label: "Not linked", tone: "warning" } : null}
      />
    );
  };

  if (loadFailed) return <LoadFailed onRetry={load} />;
  if (!loaded) return <LoadingState message="Loading vault..." icon="lock-closed-outline" />;

  const empty = entries.length === 0;
  // On the Home tab the page brings its own round add button, the same one Categories and /vault use.
  const addFab = showInlineAdd ? (
    <FAB icon="add" label="Add entry" onPress={() => router.push("/vault/add")} accessibilityLabel="Add a vault entry" />
  ) : null;

  return (
    <View style={{ flex: 1 }}>
      <ListToolbar
        search={{ value: query, onChangeText: setQuery, placeholder: "Search vault", input: { autoCapitalize: "none", autoCorrect: false } }}
      />
      {empty ? (
        <View className="flex-1 items-center justify-center pb-16 px-4">
          <VaultIcon size={48} color={theme.mutedForeground} />
          <Text className="text-heading font-semibold text-foreground mt-4">Vault is empty</Text>
          <Text className="text-meta text-muted-foreground mt-1 text-center px-6">
            Store your banking logins, card PINs, subscriptions, and any other credentials here — all encrypted on your device.
          </Text>
        </View>
      ) : (
        <Animated.FlatList
          itemLayoutAnimation={listLayout()}
          style={{ flex: 1 }}
          data={rows}
          keyExtractor={(row) => (row.type === "heading" ? `heading-${row.category}` : row.item.id)}
          keyboardShouldPersistTaps="handled"
          initialNumToRender={14}
          windowSize={7}
          contentContainerStyle={{ paddingBottom: 96 }}
          ListHeaderComponent={
            <View className="flex-row items-center px-4 pt-1 pb-2" style={{ gap: 6 }}>
              <Ionicons name="lock-closed-outline" size={14} color={theme.primary} />
              <Text className="text-meta text-muted-foreground flex-1">Encrypted and kept only on this phone.</Text>
            </View>
          }
          ListEmptyComponent={<Text className="text-meta text-muted-foreground text-center px-8 py-12">No results for "{query}"</Text>}
          renderItem={({ item: row }) =>
            row.type === "heading" ? (
              <GroupHeading label={VAULT_CATEGORY_LABELS[row.category]} count={row.count} total={0} open={row.open} onToggle={row.onToggle} flat />
            ) : (
              <DrawerCell row={row} flat>
                {renderEntry(row.item)}
              </DrawerCell>
            )
          }
        />
      )}
      {addFab}
    </View>
  );
}
