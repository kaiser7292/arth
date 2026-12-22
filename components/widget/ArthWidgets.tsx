import { FlexWidget, SvgWidget, TextWidget } from "react-native-android-widget";
import type { ColorProp } from "react-native-android-widget";
import { SEMANTIC } from "@/constants/design-tokens";
import type { Scheme, SemanticRole } from "@/constants/design-tokens";
import type { MonthPace, WidgetDueItem, WidgetReviewItem } from "@/services/home-widget";

/**
 * Arth's home-screen widgets (Android). Widgets render natively from a snapshot, not through
 * NativeWind, so colours come straight from the design tokens and icons are inline SVG. Data and
 * the rules for what shows (masking, pace) live in services/home-widget.ts.
 */

export interface WidgetData {
  /** Amounts are masked: "Hide amounts" is on in Arth. */
  masked: boolean;
  /** App lock on: Approve / Reject open Catch Up, to unlock first, instead of acting. */
  locked: boolean;
  toCatchUp: number;
  /** What the money-out items waiting for review add up to; null when nothing (or masked as ₹••••). */
  waiting: string | null;
  spent: string;
  budget: string;
  /** Budget minus spent, as a positive amount: what's left, or how far over. */
  left: string;
  perDay: string;
  pace: MonthPace;
  review: WidgetReviewItem[];
  due: WidgetDueItem[];
  updatedAt: string;
}

interface Props {
  data: WidgetData | null;
  scheme: Scheme;
}

/** clickAction values for the review widget's buttons (handled in services/home-widget-task.ts); clickActionData is { expenseId }. */
export const WIDGET_APPROVE = "APPROVE";
export const WIDGET_REJECT = "REJECT";

const LINK = {
  home: "artha://",
  add: "artha://expense/add",
  voice: "artha://?voice=1",
  picture: "artha://expense/from-screenshot",
  catchUp: "artha://expense/catch-up",
  budget: "artha://budget",
};

const ICON = {
  plus: '<path d="M12 5v14M5 12h14"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
  picture: '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="8.5" cy="10" r="1.5"/><path d="M21 16l-5-5-8 8"/>',
  check: '<path d="M5 12l5 5L20 7"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  eyeOff: '<path d="M3 3l18 18M10.6 10.6a2 2 0 0 0 2.8 2.8M9.9 5.1A9.5 9.5 0 0 1 12 5c5 0 9 5 10 7a17 17 0 0 1-3.2 4M6.6 6.6C4.4 8 2.8 10.2 2 12c1 2 5 7 10 7a9.6 9.6 0 0 0 5.4-1.6"/>',
};

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function palette(scheme: Scheme) {
  const ch = (role: SemanticRole) => SEMANTIC[scheme][role].split(/\s+/).map(Number);
  const rgba = (role: SemanticRole, a = 1): ColorProp => {
    const [r, g, b] = ch(role);
    return `rgba(${r}, ${g}, ${b}, ${a})`;
  };
  const hex = (role: SemanticRole) => `#${ch(role).map((v) => v.toString(16).padStart(2, "0")).join("")}`;
  /** Text on a filled primary button: near-black on dark's bright teal, white on light's deep teal. */
  const onPrimary: ColorProp = scheme === "dark" ? "#06201d" : "#ffffff";
  /** The अ mark: Arth's deep teal in both schemes, with white letter. */
  const mark: ColorProp = "#0f766e";
  return { rgba, hex, onPrimary, mark };
}

type Palette = ReturnType<typeof palette>;

function Icon({ name, color, size = 18, weight = 2 }: { name: keyof typeof ICON; color: string; size?: number; weight?: number }) {
  return (
    <SvgWidget
      style={{ width: size, height: size }}
      svg={`<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="${weight}" stroke-linecap="round" stroke-linejoin="round">${ICON[name]}</svg>`}
    />
  );
}

/** The card every widget sits on. Tapping anywhere outside a button opens `uri`. */
function Frame({ p, uri, label, children, padding = 14 }: { p: Palette; uri: string; label: string; children: any; padding?: number }) {
  return (
    <FlexWidget
      clickAction="OPEN_URI"
      clickActionData={{ uri }}
      accessibilityLabel={label}
      style={{ height: "match_parent", width: "match_parent", backgroundColor: p.rgba("card"), borderRadius: 24, padding, flexDirection: "column" }}
    >
      {children}
    </FlexWidget>
  );
}

/** अ in a small round tile, then the widget's title, and anything to sit on the right. */
function Header({ p, title, right }: { p: Palette; title: string; right?: any }) {
  return (
    <FlexWidget style={{ flexDirection: "row", alignItems: "center", width: "match_parent" }}>
      <FlexWidget style={{ width: 18, height: 18, borderRadius: 9, backgroundColor: p.mark, justifyContent: "center", alignItems: "center" }}>
        <TextWidget text="अ" style={{ fontSize: 11, fontWeight: "700", color: "#ffffff" }} />
      </FlexWidget>
      <FlexWidget style={{ flex: 1, marginLeft: 6 }}>
        <TextWidget text={title} maxLines={1} truncate="END" style={{ fontSize: 12, fontWeight: "600", color: p.rgba("mutedForeground") }} />
      </FlexWidget>
      {right ?? null}
    </FlexWidget>
  );
}

/** A rounded button: tinted, or filled for the one that matters most. Icon, label and count are each optional. */
function Pill({
  p,
  uri,
  label,
  text,
  icon,
  filled = false,
  count,
  flex = 1,
  height = 34,
}: {
  p: Palette;
  uri: string;
  label: string;
  text?: string;
  icon?: keyof typeof ICON;
  filled?: boolean;
  count?: string;
  flex?: number;
  height?: number;
}) {
  const fg = filled ? p.onPrimary : p.rgba("primary");
  const iconColor = filled ? (p.onPrimary as string) : p.hex("primary");
  return (
    <FlexWidget
      clickAction="OPEN_URI"
      clickActionData={{ uri }}
      accessibilityLabel={label}
      style={{
        // flex 0: a round button, as wide as it is tall.
        ...(flex === 0 ? { width: height } : { flex }),
        height,
        borderRadius: height / 2,
        backgroundColor: filled ? p.rgba("primary") : p.rgba("primary", 0.14),
        flexDirection: "row",
        justifyContent: "center",
        alignItems: "center",
      }}
    >
      {icon ? <Icon name={icon} color={iconColor} size={text ? 14 : 17} weight={icon === "plus" ? 2.4 : 2} /> : null}
      {text ? <TextWidget text={text} style={{ fontSize: 12, fontWeight: "700", color: fg, marginLeft: icon ? 4 : 0 }} /> : null}
      {count ? (
        <FlexWidget style={{ marginLeft: 5, paddingHorizontal: 6, paddingVertical: 1, borderRadius: 9, backgroundColor: p.onPrimary }}>
          <TextWidget text={count} style={{ fontSize: 11, fontWeight: "700", color: p.rgba("primary") }} />
        </FlexWidget>
      ) : null}
    </FlexWidget>
  );
}

function countText(n: number): string {
  return n > 99 ? "99+" : String(n);
}

/** Add, Voice, Bill, and one filled button at the end, along the bottom of the larger widgets. */
function QuickActions({ p, end }: { p: Palette; end: any }) {
  return (
    <FlexWidget style={{ flexDirection: "row", width: "match_parent", flexGap: 6 }}>
      <Pill p={p} icon="plus" text="Add" uri={LINK.add} label="Add an expense" />
      <Pill p={p} icon="mic" text="Voice" uri={LINK.voice} label="Add by voice" />
      <Pill p={p} icon="picture" text="Bill" uri={LINK.picture} label="Add from a picture of a bill" />
      {end}
    </FlexWidget>
  );
}

function ReviewPill({ p, toCatchUp }: { p: Palette; toCatchUp: number }) {
  const has = toCatchUp > 0;
  return (
    <Pill
      p={p}
      text="Review"
      icon={has ? undefined : "check"}
      filled={has}
      count={has ? countText(toCatchUp) : undefined}
      flex={1.25}
      uri={LINK.catchUp}
      label={has ? `Review ${toCatchUp} in Catch up` : "Catch up: all caught up"}
    />
  );
}

type PaceTone = "primary" | "warning" | "danger" | "success";

/** Amber once spending runs ahead of the month, red once the budget is gone. */
function paceTone(pace: MonthPace["pace"]): PaceTone {
  if (pace === "exceeded") return "danger";
  if (pace === "over") return "warning";
  return "primary";
}

function paceChip(pace: MonthPace["pace"]): { text: string; tone: PaceTone } | null {
  switch (pace) {
    case "exceeded":
      return { text: "Over budget", tone: "danger" };
    case "over":
      return { text: "Ahead of pace", tone: "warning" };
    case "on":
      return { text: "On pace", tone: "primary" };
    case "under":
      return { text: "Under pace", tone: "success" };
    default:
      return null;
  }
}

function Chip({ p, text, tone }: { p: Palette; text: string; tone: PaceTone }) {
  return (
    <FlexWidget style={{ paddingHorizontal: 8, paddingVertical: 3, borderRadius: 10, backgroundColor: p.rgba(tone, 0.14) }}>
      <TextWidget text={text} style={{ fontSize: 11, fontWeight: "700", color: p.rgba(tone) }} />
    </FlexWidget>
  );
}

/** The budget bar, with a line at today: where an even spread would be by now. */
function PaceBar({ p, pace, width, height = 8 }: { p: Palette; pace: MonthPace; width: number; height?: number }) {
  const w = Math.max(40, Math.round(width));
  const h = height + 6;
  const fill = Math.min(1, pace.used) * w;
  const color = p.hex(paceTone(pace.pace));
  const mark = Math.min(w - 2, Math.max(0, pace.elapsed * w - 1));
  return (
    <SvgWidget
      style={{ width: w, height: h }}
      svg={`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
        <rect x="0" y="3" width="${w}" height="${height}" rx="${height / 2}" fill="${p.hex("border")}"/>
        ${fill > 0 ? `<rect x="0" y="3" width="${Math.max(height, fill)}" height="${height}" rx="${height / 2}" fill="${color}"/>` : ""}
        <rect x="${mark}" y="0" width="2" height="${h}" rx="1" fill="${p.hex("foreground")}"/>
      </svg>`}
    />
  );
}

function Spacer() {
  return <FlexWidget style={{ flex: 1 }} />;
}

function NotLoaded({ p }: { p: Palette }) {
  return (
    <Frame p={p} uri={LINK.home} label="Arth">
      <Header p={p} title="Arth" />
      <Spacer />
      <TextWidget text="Open Arth to load" style={{ fontSize: 13, color: p.rgba("mutedForeground") }} />
      <Spacer />
    </Frame>
  );
}

function catchUpLine(n: number): string {
  return n > 0 ? `${n} to review` : "All caught up";
}

function daysToGo(n: number): string {
  return `${n} day${n === 1 ? "" : "s"} to go`;
}

function TickBadge({ p, size = 32 }: { p: Palette; size?: number }) {
  return (
    <FlexWidget style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: p.rgba("success", 0.14), justifyContent: "center", alignItems: "center" }}>
      <Icon name="check" color={p.hex("success")} size={Math.round(size * 0.56)} weight={2.6} />
    </FlexWidget>
  );
}

// ─── Small (2×2): Catch up ───

export function CatchUpWidget({ data, scheme }: Props) {
  const p = palette(scheme);
  if (!data) return <NotLoaded p={p} />;
  const has = data.toCatchUp > 0;
  const sub = data.waiting ? `to review · ${data.waiting}` : "to review";
  return (
    <Frame p={p} uri={has ? LINK.catchUp : LINK.home} label={`Arth: ${catchUpLine(data.toCatchUp)}`}>
      <Header p={p} title="Catch up" />
      <Spacer />
      {has ? (
        <FlexWidget style={{ flexDirection: "column" }}>
          <TextWidget text={countText(data.toCatchUp)} style={{ fontSize: 40, fontWeight: "800", color: p.rgba("foreground") }} />
          <TextWidget text={sub} maxLines={1} truncate="END" style={{ fontSize: 12, color: p.rgba("mutedForeground") }} />
        </FlexWidget>
      ) : (
        <FlexWidget style={{ flexDirection: "column" }}>
          <TickBadge p={p} />
          <TextWidget text="All caught up" style={{ fontSize: 15, fontWeight: "700", color: p.rgba("foreground"), marginTop: 6 }} />
        </FlexWidget>
      )}
      <Spacer />
      <FlexWidget style={{ flexDirection: "row", width: "match_parent", flexGap: 8 }}>
        <Pill p={p} icon="plus" text="Add" filled={has} height={36} uri={LINK.add} label="Add an expense" />
        <Pill p={p} icon="mic" flex={0} height={36} uri={LINK.voice} label="Add by voice" />
      </FlexWidget>
    </Frame>
  );
}

// ─── Medium (4×2): this month ───

export function MonthWidget({ data, scheme, compact, width }: Props & { compact: boolean; width: number }) {
  const p = palette(scheme);
  if (!data) return <NotLoaded p={p} />;
  const { pace } = data.pace;
  const hasBudget = pace !== "none";
  const over = pace === "exceeded";
  const headline = !hasBudget ? `${data.spent} spent` : over ? `${data.left} over` : `${data.left} left`;
  const label = `Arth: ${hasBudget ? headline : `${data.spent} spent this month`}, ${catchUpLine(data.toCatchUp)}`;

  if (compact) {
    return (
      <Frame p={p} uri={data.toCatchUp > 0 ? LINK.catchUp : LINK.home} label={label} padding={12}>
        <FlexWidget style={{ flexDirection: "row", alignItems: "center", height: "match_parent", width: "match_parent" }}>
          <FlexWidget style={{ flex: 1, flexDirection: "column" }}>
            <TextWidget
              text={hasBudget ? `${headline} · ${daysToGo(data.pace.daysLeft)}` : `${data.spent} spent this month`}
              maxLines={1}
              truncate="END"
              style={{ fontSize: 15, fontWeight: "700", color: over ? p.rgba("danger") : p.rgba("foreground") }}
            />
            <TextWidget text={catchUpLine(data.toCatchUp)} style={{ fontSize: 12, marginTop: 2, color: p.rgba("mutedForeground") }} />
          </FlexWidget>
          <Pill p={p} icon="plus" flex={0} height={36} filled uri={LINK.add} label="Add an expense" />
        </FlexWidget>
      </Frame>
    );
  }

  const chip = paceChip(pace);
  const line = !hasBudget
    ? "Set a budget in Arth to see what's left"
    : data.masked
      ? `${Math.round(data.pace.used * 100)}% used · ${daysToGo(data.pace.daysLeft)}`
      : over
        ? `Budget ${data.budget} · ${daysToGo(data.pace.daysLeft)}`
        : `${data.perDay} a day keeps you in budget · ${daysToGo(data.pace.daysLeft)}`;
  return (
    <Frame p={p} uri={hasBudget ? LINK.budget : LINK.home} label={label} padding={14}>
      <Header
        p={p}
        title={MONTHS[new Date().getMonth()]}
        right={data.masked ? <Icon name="eyeOff" color={p.hex("mutedForeground")} size={14} /> : chip ? <Chip p={p} text={chip.text} tone={chip.tone} /> : null}
      />
      <FlexWidget style={{ flexDirection: "row", alignItems: "flex-end", width: "match_parent", marginTop: 6 }}>
        <TextWidget text={headline} maxLines={1} style={{ fontSize: 26, fontWeight: "800", color: over ? p.rgba("danger") : p.rgba("foreground") }} />
        {hasBudget && !data.masked && !over ? (
          <TextWidget text={`of ${data.budget}`} maxLines={1} style={{ fontSize: 12, color: p.rgba("mutedForeground"), marginLeft: 8, marginBottom: 4 }} />
        ) : null}
      </FlexWidget>
      {hasBudget ? <PaceBar p={p} pace={data.pace} width={width - 28} /> : null}
      <TextWidget text={line} maxLines={1} truncate="END" style={{ fontSize: 12, marginTop: 4, color: p.rgba("mutedForeground") }} />
      <Spacer />
      <QuickActions p={p} end={<ReviewPill p={p} toCatchUp={data.toCatchUp} />} />
    </Frame>
  );
}

// ─── Large (4×4): review and dues ───

function RoundAction({ p, icon, role, action, expenseId, label, locked }: { p: Palette; icon: "check" | "x"; role: "success" | "danger"; action: string; expenseId: string; label: string; locked: boolean }) {
  return (
    <FlexWidget
      clickAction={locked ? "OPEN_URI" : action}
      clickActionData={locked ? { uri: LINK.catchUp } : { expenseId }}
      accessibilityLabel={label}
      style={{ width: 32, height: 32, borderRadius: 16, backgroundColor: p.rgba(role, 0.14), justifyContent: "center", alignItems: "center", marginLeft: 8 }}
    >
      <Icon name={icon} color={p.hex(role)} size={15} weight={2.6} />
    </FlexWidget>
  );
}

function initialOf(title: string): string {
  const m = title.match(/[A-Za-z0-9\u0900-\u097F]/);
  return m ? m[0].toUpperCase() : "₹";
}

export function ReviewWidget({ data, scheme }: Props) {
  const p = palette(scheme);
  if (!data) return <NotLoaded p={p} />;
  const has = data.toCatchUp > 0;

  return (
    <Frame p={p} uri={has ? LINK.catchUp : LINK.home} label={`Arth: ${catchUpLine(data.toCatchUp)}`} padding={14}>
      <Header p={p} title={catchUpLine(data.toCatchUp)} right={<TextWidget text={data.updatedAt} style={{ fontSize: 11, color: p.rgba("mutedForeground") }} />} />

      {data.review.length === 0 ? (
        <FlexWidget style={{ flexDirection: "row", alignItems: "center", paddingVertical: 14 }}>
          <TickBadge p={p} size={28} />
          <TextWidget text="Nothing waiting for review" style={{ fontSize: 14, fontWeight: "700", marginLeft: 10, color: p.rgba("foreground") }} />
        </FlexWidget>
      ) : (
        data.review.map((r) => (
          <FlexWidget key={r.id} style={{ flexDirection: "column", width: "match_parent" }}>
            <FlexWidget style={{ flexDirection: "row", alignItems: "center", paddingVertical: 8, width: "match_parent" }}>
              <FlexWidget
                clickAction="OPEN_URI"
                clickActionData={{ uri: LINK.catchUp }}
                style={{ width: 32, height: 32, borderRadius: 10, backgroundColor: p.rgba("primary", 0.14), justifyContent: "center", alignItems: "center" }}
              >
                <TextWidget text={initialOf(r.title)} style={{ fontSize: 13, fontWeight: "700", color: p.rgba("primary") }} />
              </FlexWidget>
              <FlexWidget clickAction="OPEN_URI" clickActionData={{ uri: LINK.catchUp }} style={{ flex: 1, flexDirection: "column", marginLeft: 10 }}>
                <FlexWidget style={{ flexDirection: "row", width: "match_parent", alignItems: "center" }}>
                  <FlexWidget style={{ flex: 1 }}>
                    <TextWidget text={r.title} maxLines={1} truncate="END" style={{ fontSize: 14, fontWeight: "700", color: p.rgba("foreground") }} />
                  </FlexWidget>
                  <TextWidget
                    text={r.amount}
                    style={{ fontSize: 14, fontWeight: "700", marginLeft: 6, color: r.isCredit ? p.rgba("success") : p.rgba("foreground") }}
                  />
                </FlexWidget>
                {r.detail ? <TextWidget text={r.detail} maxLines={1} truncate="END" style={{ fontSize: 11, marginTop: 1, color: p.rgba("mutedForeground") }} /> : null}
              </FlexWidget>
              <RoundAction p={p} icon="x" role="danger" action={WIDGET_REJECT} expenseId={r.id} label={`Reject ${r.title}`} locked={data.locked} />
              <RoundAction p={p} icon="check" role="success" action={WIDGET_APPROVE} expenseId={r.id} label={`Approve ${r.title}`} locked={data.locked} />
            </FlexWidget>
            <FlexWidget style={{ height: 1, width: "match_parent", backgroundColor: p.rgba("border") }} />
          </FlexWidget>
        ))
      )}

      {data.due.length > 0 && (
        <FlexWidget style={{ flexDirection: "column", width: "match_parent", marginTop: 10 }}>
          <TextWidget text="DUE SOON" style={{ fontSize: 11, fontWeight: "700", letterSpacing: 0.06, color: p.rgba("mutedForeground") }} />
          <FlexWidget style={{ flexDirection: "row", width: "match_parent", marginTop: 6, flexGap: 6 }}>
            {data.due.map((d, i) => (
              <FlexWidget
                key={`${d.title}-${i}`}
                style={{ flex: 1, flexDirection: "column", borderRadius: 12, padding: 8, backgroundColor: p.rgba("foreground", 0.05) }}
              >
                <TextWidget
                  text={d.when}
                  maxLines={1}
                  style={{ fontSize: 11, fontWeight: "700", color: d.overdue ? p.rgba("danger") : d.soon ? p.rgba("warning") : p.rgba("mutedForeground") }}
                />
                <TextWidget text={d.title} maxLines={1} truncate="END" style={{ fontSize: 12, fontWeight: "600", marginTop: 1, color: p.rgba("foreground") }} />
                <TextWidget text={d.amount} maxLines={1} style={{ fontSize: 12, color: p.rgba("mutedForeground") }} />
              </FlexWidget>
            ))}
          </FlexWidget>
        </FlexWidget>
      )}

      <Spacer />
      <QuickActions p={p} end={<Pill p={p} text="Open Arth" filled flex={1.25} uri={LINK.home} label="Open Arth" />} />
    </Frame>
  );
}
