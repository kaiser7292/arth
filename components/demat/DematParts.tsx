import type { ReactNode } from "react";
import { Pressable, View } from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import Animated from "react-native-reanimated";
import { drawerEntering, markDrawerOpened } from "@/components/motion/drawer-motion";
import { listLayout } from "@/components/motion/motion";
import { GroupHeading, Text } from "@/components/ui";
import { useTheme } from "@/hooks/use-theme";
import { formatAmount, formatShortAmount } from "@/utils/format";

/** The pieces the demat account's pages share: plain groups and rows, as on Transactions. */

export const TABULAR = { fontVariant: ["tabular-nums" as const] };

export const QUARTERS: { q: 1 | 2 | 3 | 4; label: string }[] = [
  { q: 1, label: "Apr - Jun" },
  { q: 2, label: "Jul - Sep" },
  { q: 3, label: "Oct - Dec" },
  { q: 4, label: "Jan - Mar" },
];
/** Newest quarter of the financial year first. */
export const QUARTERS_DESC = [...QUARTERS].reverse();

const sign = (n: number) => (n > 0 ? "+" : n < 0 ? "−" : "");
export const signedAmount = (n: number) => `${sign(n)}${formatAmount(Math.abs(n))}`;

export function useGainColor() {
  const theme = useTheme();
  return (n: number) => (n > 0 ? theme.success : n < 0 ? theme.danger : theme.foreground);
}

/** A gain or loss in short for a group's heading, or null when there's nothing to show. */
export function useGainTag() {
  const color = useGainColor();
  return (n: number) => (Math.abs(n) >= 0.01 ? { label: `${sign(n)}${formatShortAmount(Math.abs(n))}`, color: color(n) } : null);
}

/** A figure with its name above it, for the plain strips at the top. */
export function Figure({ label, value, color }: { label: string; value: string; color?: string }) {
  return (
    <View style={{ flexGrow: 1, flexShrink: 1, minWidth: 0 }}>
      <Text className="text-label text-muted-foreground" numberOfLines={1}>{label}</Text>
      <Text className="text-meta font-semibold text-foreground mt-0.5" style={[TABULAR, color ? { color } : null]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75}>
        {value}
      </Text>
    </View>
  );
}

/** A group that opens and closes, drawn flat: heading, then its rows. */
export function FlatGroup({
  id,
  label,
  count,
  tag,
  inflow,
  outflow,
  open,
  onToggle,
  children,
}: {
  /** Unique on the page, so only the group just opened fades in. */
  id: string;
  label: string;
  count?: number;
  tag?: { label: string; color?: string } | null;
  inflow?: number;
  outflow?: number;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <>
      <GroupHeading
        flat
        label={label}
        count={count}
        total={0}
        tag={tag}
        inflow={inflow}
        outflow={outflow}
        open={open}
        onToggle={() => {
          if (!open) markDrawerOpened(id);
          onToggle();
        }}
      />
      {open ? (
        <Animated.View entering={drawerEntering(id)} layout={listLayout()}>
          {children}
        </Animated.View>
      ) : null}
    </>
  );
}

/** One line of a summary: what it is, the figure, and an arrow when it opens something. */
export function FigureRow({
  title,
  titleColor,
  subtitle,
  value,
  valueColor,
  note,
  onPress,
}: {
  title: string;
  titleColor?: string;
  subtitle?: string;
  value?: string;
  valueColor?: string;
  note?: string;
  onPress?: () => void;
}) {
  const theme = useTheme();
  return (
    <Pressable
      onPress={onPress}
      disabled={!onPress}
      className="flex-row items-center px-4 py-2.5 border-b border-border"
      style={{ minHeight: 52, gap: 12 }}
      accessibilityRole={onPress ? "link" : undefined}
      accessibilityLabel={[title, subtitle, value, note].filter(Boolean).join(", ")}
    >
      <View className="flex-1" style={{ minWidth: 0 }}>
        <Text className="text-body font-semibold text-foreground" style={titleColor ? { color: titleColor } : undefined}>{title}</Text>
        {subtitle ? <Text className="text-meta text-muted-foreground">{subtitle}</Text> : null}
      </View>
      {value ? (
        <View className="items-end">
          <Text className="text-body font-bold text-foreground" style={[TABULAR, valueColor ? { color: valueColor } : null]}>{value}</Text>
          {note ? <Text className="text-label text-muted-foreground" style={TABULAR}>{note}</Text> : null}
        </View>
      ) : null}
      {onPress ? <Ionicons name="chevron-forward" size={16} color={titleColor ?? theme.mutedForeground} /> : null}
    </Pressable>
  );
}

/** Words that go with the group above: where the figures come from, what's left out. */
export function GroupNote({ children, warn }: { children: ReactNode; warn?: boolean }) {
  const theme = useTheme();
  return (
    <Text className="text-meta text-muted-foreground px-4 pt-2 pb-1" style={warn ? { color: theme.warning } : undefined}>
      {children}
    </Text>
  );
}

/** ‹ FY 2026-27 › */
export function FyStepper({ fy, currentFy, onChange }: { fy: number; currentFy: number; onChange: (fy: number) => void }) {
  const theme = useTheme();
  const last = fy >= currentFy;
  return (
    <View className="flex-row items-center justify-center py-1" style={{ gap: 4 }}>
      <Pressable onPress={() => onChange(fy - 1)} className="w-11 h-11 items-center justify-center" accessibilityRole="button" accessibilityLabel="Previous year">
        <Ionicons name="chevron-back" size={20} color={theme.primary} />
      </Pressable>
      <Text className="text-body font-semibold text-foreground text-center" style={{ minWidth: 110 }}>
        FY {fy}-{String(fy + 1).slice(2)}
      </Text>
      <Pressable
        onPress={() => onChange(fy + 1)}
        disabled={last}
        className="w-11 h-11 items-center justify-center"
        accessibilityRole="button"
        accessibilityLabel="Next year"
        accessibilityState={{ disabled: last }}
      >
        <Ionicons name="chevron-forward" size={20} color={last ? theme.faintForeground : theme.primary} />
      </Pressable>
    </View>
  );
}

/** Money moved in each quarter that had any, newest first: "₹10,000 in" over "₹5,000 out". */
export function MoneyQuarters({ byQuarter }: { byQuarter: Record<1 | 2 | 3 | 4, { added: number; withdrawn: number }> }) {
  return (
    <>
      {QUARTERS_DESC.filter(({ q }) => byQuarter[q].added > 0 || byQuarter[q].withdrawn > 0).map(({ q, label }) => {
        const { added, withdrawn } = byQuarter[q];
        return (
          <FigureRow
            key={q}
            title={label}
            value={added > 0 ? `${formatAmount(added)} in` : `${formatAmount(withdrawn)} out`}
            note={added > 0 && withdrawn > 0 ? `${formatAmount(withdrawn)} out` : undefined}
          />
        );
      })}
    </>
  );
}
