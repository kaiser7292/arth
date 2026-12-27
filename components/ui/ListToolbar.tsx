import { useState, type ReactNode } from "react";
import { Pressable, TextInput, View, type TextInputProps } from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import { useTheme } from "@/hooks/use-theme";
import { SelectSheet, type SelectOption } from "./SelectSheet";
import { Text } from "./Text";
import { Chip } from "./Chip";
import { COMPONENTS } from "@/constants/design-tokens";

export interface ToolbarChip {
  key: string;
  label: string;
  onRemove: () => void;
}

export interface ToolbarChoice<K extends string> {
  value: K;
  defaultValue: K;
  options: SelectOption<K>[];
  onChange: (value: K) => void;
  /**
   * Set inside the filter sheet (its first sections, as on the Transactions tab) rather than by a
   * button of its own. The toolbar then shows one button for filter, sort and group together, and
   * still lists a changed sort or group as a chip.
   */
  inSheet?: boolean;
}

export interface ListToolbarProps<S extends string = string, G extends string = string> {
  search?: {
    value: string;
    onChangeText: (text: string) => void;
    /** Clears differently from typing, when the screen needs it to. */
    onClear?: () => void;
    placeholder?: string;
    /** Extra buttons inside the field, such as voice search. */
    accessory?: ReactNode;
    input?: TextInputProps;
  };
  /** A list that picks its own dates: this opens that screen's date sheet. */
  dates?: { onPress: () => void; active: boolean };
  /** showCount: a number on the button (how many filters are on) rather than a dot. */
  filter?: { onPress: () => void; activeCount: number; showCount?: boolean };
  sort?: ToolbarChoice<S>;
  group?: ToolbarChoice<G>;
  /** A list that comes from a broker: fetches it again. Last in the row, beside sort. */
  sync?: { label: string; onPress: () => void };
  /** What's on, each with its own ×. A changed sort and group are added to these. */
  chips?: ToolbarChip[];
  onClearAll?: () => void;
  /** One more action at the end of the status line, such as "Save view". */
  action?: { label: string; onPress: () => void };
  /** False when the list's container already has side padding. */
  inset?: boolean;
}

function ToolButton({ icon, activeIcon, label, active, onPress, count }: {
  icon: keyof typeof Ionicons.glyphMap;
  activeIcon?: keyof typeof Ionicons.glyphMap;
  label: string;
  active: boolean;
  onPress: () => void;
  /** Shown as a number badge instead of the dot. */
  count?: number;
}) {
  const theme = useTheme();
  return (
    <Pressable
      onPress={onPress}
      className="items-center justify-center rounded-control border"
      style={{
        width: 44,
        height: 44,
        borderColor: active ? theme.primary : theme.alpha("foreground", 0.15),
        backgroundColor: active ? theme.alpha("primary", 0.1) : "transparent",
      }}
      accessibilityRole="button"
      accessibilityLabel={count ? `${label}, ${count} on` : active ? `${label}, on` : label}
    >
      <Ionicons name={active ? (activeIcon ?? icon) : icon} size={18} color={active ? theme.primary : theme.mutedForeground} />
      {count != null && count > 0 ? (
        <View
          className="absolute items-center justify-center rounded-pill"
          style={{
            top: -6,
            right: -6,
            minWidth: 20,
            height: 20,
            paddingHorizontal: 4,
            backgroundColor: theme.primary,
            borderWidth: 2,
            borderColor: theme.background,
          }}
        >
          <Text className="text-label font-bold" style={{ color: theme.primaryForeground, lineHeight: 14 }}>{count}</Text>
        </View>
      ) : active && (
        <View className="absolute rounded-pill" style={{ top: 5, right: 5, width: 6, height: 6, backgroundColor: theme.primary }} />
      )}
    </Pressable>
  );
}

/** Up to this many chips show as they are; more fold into one summary line. */
const FOLD_AFTER = 3;

/**
 * The same four tools in the same place on every list: search, filter, sort, group by, then a line
 * saying what's on. A tool a list has no use for is left out and the rest keep their order.
 */
export function ListToolbar<S extends string = string, G extends string = string>({
  search,
  dates,
  filter,
  sort,
  group,
  sync,
  chips = [],
  onClearAll,
  action,
  inset = true,
}: ListToolbarProps<S, G>) {
  const theme = useTheme();
  const [sheet, setSheet] = useState<"sort" | "group" | null>(null);
  /** Past a few chips the line folds into one summary; this opens it (owner, Dec 2026). */
  const [showAllChips, setShowAllChips] = useState(false);
  // A screen's own "Grouped: …" chip (Transactions) isn't a filter.
  const filterChipCount = chips.filter((c) => !c.label.startsWith("Grouped:")).length;

  const sortOn = !!sort && sort.value !== sort.defaultValue;
  const groupOn = !!group && group.value !== group.defaultValue;
  const nameOf = <K extends string>(choice: ToolbarChoice<K>) => choice.options.find((o) => o.value === choice.value)?.label ?? "";
  const all: ToolbarChip[] = [
    ...chips,
    ...(sortOn ? [{ key: "__sort", label: `Sorted: ${nameOf(sort!)}`, onRemove: () => sort!.onChange(sort!.defaultValue) }] : []),
    ...(groupOn ? [{ key: "__group", label: `Grouped: ${nameOf(group!)}`, onRemove: () => group!.onChange(group!.defaultValue) }] : []),
  ];

  // One count on the one button: filters, plus a changed sort or group when they live in the sheet.
  const filterCount =
    (filter?.activeCount ?? 0) + (sort?.inSheet && sortOn ? 1 : 0) + (group?.inSheet && groupOn ? 1 : 0);

  const clearAll = () => {
    onClearAll?.();
    if (sortOn) sort!.onChange(sort!.defaultValue);
    if (groupOn) group!.onChange(group!.defaultValue);
  };

  return (
    <View className={`pt-2 pb-1 ${inset ? "px-4" : ""}`}>
      <View className="flex-row items-center" style={{ gap: 6 }}>
        {search ? (
          <View
            className={`flex-1 ${COMPONENTS.search.base}`}
            style={{ height: COMPONENTS.search.minHeightLg, minWidth: 0 }}
          >
            <Ionicons name="search-outline" size={18} color={theme.mutedForeground} />
            <TextInput
              value={search.value}
              onChangeText={search.onChangeText}
              placeholder={search.placeholder ?? "Search"}
              placeholderTextColor={theme.mutedForeground}
              className={`${COMPONENTS.search.input} ${COMPONENTS.search.inputSizeLg}`}
              style={{ paddingVertical: 0 }}
              maxLength={100}
              numberOfLines={1}
              accessibilityLabel="Search"
              {...search.input}
            />
            {search.value !== "" && (
              <Pressable
                onPress={() => (search.onClear ? search.onClear() : search.onChangeText(""))}
                hitSlop={8}
                className="ml-1"
                accessibilityRole="button"
                accessibilityLabel="Clear search"
              >
                <Ionicons name="close-circle" size={18} color={theme.mutedForeground} />
              </Pressable>
            )}
            {search.accessory}
          </View>
        ) : (
          <View className="flex-1" />
        )}
        {dates && <ToolButton icon="calendar-outline" label="Dates" active={dates.active} onPress={dates.onPress} />}
        {filter && (
          <ToolButton
            icon="funnel-outline"
            activeIcon="funnel"
            label={sort?.inSheet || group?.inSheet ? "Filter, sort and group" : "Filter"}
            active={filterCount > 0}
            onPress={filter.onPress}
            count={filter.showCount || sort?.inSheet || group?.inSheet ? filterCount : undefined}
          />
        )}
        {sort && !(filter && sort.inSheet) && <ToolButton icon="swap-vertical-outline" label="Sort" active={sortOn} onPress={() => setSheet("sort")} />}
        {group && !(filter && group.inSheet) && <ToolButton icon="layers-outline" label="Group by" active={groupOn} onPress={() => setSheet("group")} />}
        {sync && <ToolButton icon="sync-outline" label={sync.label} active={false} onPress={sync.onPress} />}
      </View>

      {(all.length > 0 || action) &&
        (all.length > FOLD_AFTER ? (
          // Many filters: one tinted line saying what's on, opening to the chips.
          <View className="mt-2.5 mb-1 rounded-control px-3 py-2.5" style={{ backgroundColor: theme.alpha("primary", 0.08), gap: 8 }}>
            <View className="flex-row items-center" style={{ gap: 8 }}>
              <Text className="flex-1 text-meta" numberOfLines={1}>
                <Text className="text-meta font-semibold text-foreground">
                  {filterChipCount} {filterChipCount === 1 ? "filter" : "filters"}
                </Text>
                {chips.length > 0 ? <Text className="text-meta text-muted-foreground"> · {chips.map((c) => c.label).join(", ")}</Text> : null}
              </Text>
              <Pressable
                onPress={() => setShowAllChips((v) => !v)}
                hitSlop={8}
                style={{ minHeight: 32, justifyContent: "center" }}
                accessibilityRole="button"
                accessibilityState={{ expanded: showAllChips }}
                accessibilityLabel={showAllChips ? "Hide the filters" : "Show all filters"}
              >
                <Text className="text-meta font-semibold" style={{ color: theme.primary }}>{showAllChips ? "Hide" : "Show all"}</Text>
              </Pressable>
            </View>
            {showAllChips && (
              <View className="flex-row flex-wrap">
                {all.map((chip) => (
                  <View key={chip.key} className="mr-2 mb-2">
                    <Chip variant="removable" label={chip.label} onPress={chip.onRemove} />
                  </View>
                ))}
              </View>
            )}
            <View className="flex-row items-center" style={{ gap: 16 }}>
              <Pressable onPress={clearAll} hitSlop={8} style={{ minHeight: 32, justifyContent: "center" }} accessibilityRole="button">
                <Text className="text-meta font-semibold" style={{ color: theme.primary }}>Clear all</Text>
              </Pressable>
              {action && (
                <Pressable onPress={action.onPress} hitSlop={8} style={{ minHeight: 32, justifyContent: "center" }} accessibilityRole="button">
                  <Text className="text-meta font-semibold" style={{ color: theme.primary }}>{action.label}</Text>
                </Pressable>
              )}
              {!showAllChips && (sortOn || groupOn) ? (
                <Text className="flex-1 text-meta text-muted-foreground text-right" numberOfLines={1}>
                  {[sortOn ? `Sorted: ${nameOf(sort!)}` : null, groupOn ? `Grouped: ${nameOf(group!)}` : null].filter(Boolean).join(" · ")}
                </Text>
              ) : null}
            </View>
          </View>
        ) : (
          <View className="flex-row flex-wrap items-center pt-2.5">
            {all.map((chip) => (
              <View key={chip.key} className="mr-2 mb-2">
                <Chip variant="removable" label={chip.label} onPress={chip.onRemove} />
              </View>
            ))}
            {/* One thing on: its own × already clears it. */}
            {all.length > 1 && (
              <Pressable onPress={clearAll} hitSlop={8} className="mr-3 mb-2 justify-center" style={{ minHeight: 36 }} accessibilityRole="button">
                <Text className="text-meta font-semibold" style={{ color: theme.primary }}>Clear all</Text>
              </Pressable>
            )}
            {action && (
              <Pressable onPress={action.onPress} hitSlop={8} className="mb-2 justify-center" style={{ minHeight: 36 }} accessibilityRole="button">
                <Text className="text-meta font-semibold" style={{ color: theme.primary }}>{action.label}</Text>
              </Pressable>
            )}
          </View>
        ))}

      {sort && (
        <SelectSheet<S>
          visible={sheet === "sort"}
          title="Sort by"
          options={sort.options}
          value={sort.value}
          onChange={sort.onChange}
          onClose={() => setSheet(null)}
        />
      )}
      {group && (
        <SelectSheet<G>
          visible={sheet === "group"}
          title="Group by"
          options={group.options}
          value={group.value}
          onChange={group.onChange}
          onClose={() => setSheet(null)}
        />
      )}
    </View>
  );
}

/** At the end of a list that hit the most we load at once. */
export function ListCapNote({ limit }: { limit: number }) {
  return (
    <Text className="text-meta text-muted-foreground text-center px-6 py-4">
      Showing the first {limit.toLocaleString("en-IN")}. Narrow the dates or filters to see the rest.
    </Text>
  );
}

/** A list that couldn't load: not the same as having nothing in it. */
export function LoadFailed({ onRetry }: { onRetry: () => void }) {
  const theme = useTheme();
  return (
    <View className="items-center px-8 py-12">
      <Ionicons name="alert-circle-outline" size={40} color={theme.mutedForeground} />
      <Text className="text-body font-semibold text-foreground mt-3">Couldn&apos;t load this</Text>
      <Text className="text-meta text-muted-foreground text-center mt-1">Your data is safe. This is a problem showing it.</Text>
      <Pressable onPress={onRetry} hitSlop={8} className="mt-3" accessibilityRole="button">
        <Text className="text-body font-semibold" style={{ color: theme.primary }}>Try again</Text>
      </Pressable>
    </View>
  );
}

/** At the top of a screen that couldn't load everything, above whatever it could. */
export function LoadFailedBanner({ onRetry }: { onRetry?: () => void }) {
  const theme = useTheme();
  return (
    <View className="flex-row items-center mx-4 mt-3 mb-1 px-3 py-2.5 rounded-control" style={{ backgroundColor: theme.alpha("warning", 0.12) }} accessibilityRole="alert">
      <Ionicons name="alert-circle-outline" size={16} color={theme.warning} />
      <Text className="flex-1 text-meta text-foreground ml-2">
        Couldn&apos;t load everything here, so this may be incomplete. Your data is safe.
      </Text>
      {onRetry && (
        <Pressable onPress={onRetry} hitSlop={8} className="ml-3" accessibilityRole="button">
          <Text className="text-meta font-semibold" style={{ color: theme.primary }}>Try again</Text>
        </Pressable>
      )}
    </View>
  );
}
