import { forwardRef, type ReactNode } from "react";
import { useWindowDimensions, View } from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import Svg, { Circle, Path, Text as SvgText } from "react-native-svg";
import { Text } from "@/components/ui";
import { DrawPath, INKS, Page, Rise, Statement, type Ink } from "@/components/year-review/paper/Paper";
import { Fit, Tally } from "@/components/year-review/paper/Slides";
import { ShareLines } from "@/components/year-review/paper/ShareLines";
import { dayLabel, keptPct, monthLong, perDayOf, type MonthStory } from "@/services/month-story";
import { formatAmount } from "@/utils/format";
import { MonthRing } from "./MonthRing";

/**
 * The month story in Year in Review's paper look (components/year-review/paper): one ink per
 * chapter, line-art that draws itself in, a dark cover made from the month's own days. Each page
 * takes the story and returns one full-screen page; monthPages() leaves out the ones with nothing
 * to say. Every figure comes from services/month-story.ts.
 */

const money = (n: number) => formatAmount(Math.round(n));
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-IN")} ${n === 1 ? one : many}`;
/** "November" or "December so far". */
export const monthTitle = (s: MonthStory) => `${monthLong(s.month)}${s.isCurrent ? " so far" : ""}`;
const short = (ym: string) => `${monthLong(ym).slice(0, 3)} ${ym.slice(2, 4)}`;

// ── Cover ──

function CoverPage({ s }: { s: MonthStory }) {
  const ink = INKS.cover;
  const { width } = useWindowDimensions();
  const size = Math.min(width - 48, 320);
  const big = s.biggestDay;
  const withSpend = s.day - s.quietDays;
  return (
    <Page ink={ink} eyebrow={`Arth · ${monthTitle(s)}`}>
      <View style={{ alignItems: "center", marginTop: 4 }}>
        <MonthRing perDay={perDayOf(s)} daysInMonth={s.daysInMonth} label={short(s.month)} size={size} />
      </View>
      <View style={{ marginTop: 22, gap: 8 }}>
        <Rise delay={1700}>
          <Text style={{ color: ink.ink, fontSize: 32, lineHeight: 38, fontWeight: "600", letterSpacing: -0.6 }}>
            Your {monthTitle(s)},{"\n"}one line a day.
          </Text>
        </Rise>
        <Rise delay={1900}>
          <Text style={{ color: ink.soft, fontSize: 15, lineHeight: 22 }}>
            {big
              ? `${plural(withSpend, "day")} with spending, drawn round the month. The longer the line, the more went out. The longest is ${dayLabel(big.date)}: ${money(big.amount)}.`
              : "Every day of the month, drawn round a circle."}
          </Text>
        </Rise>
        {s.isCurrent && (
          <Rise delay={2100}>
            <Text style={{ color: ink.soft, fontSize: 10, fontWeight: "700", letterSpacing: 2, marginTop: 8 }}>
              DAY {s.day} OF {s.daysInMonth}
            </Text>
          </Rise>
        )}
      </View>
    </Page>
  );
}

// ── Money ──

function SpentPage({ s }: { s: MonthStory }) {
  const ink = INKS.money;
  return (
    <Page ink={ink} eyebrow={`Money · ${monthTitle(s)}`} art={<DayStrokes s={s} ink={ink} />}>
      <Statement
        ink={ink}
        headline={s.isCurrent ? `So far in ${monthLong(s.month)} you've spent` : `In ${monthLong(s.month)} you spent`}
        hero={money(s.spent)}
        body={`${plural(s.payments, "payment")}, about ${money(s.spent / Math.max(1, s.day))} a day.${s.topCategory ? ` Most of it on ${s.topCategory.name}.` : ""}`}
      />
    </Page>
  );
}

/** One upright stroke per day, as tall as what it spent; the biggest in the chapter's colour, days to come as dots. */
function DayStrokes({ s, ink }: { s: MonthStory; ink: Ink }) {
  const H = 190;
  const days = perDayOf(s);
  const max = Math.max(1, ...days.map((v) => v ?? 0));
  const top = s.biggestDay ? Number(s.biggestDay.date.slice(8, 10)) - 1 : -1;
  return (
    <Fit height={H}>
      {(w) => {
        const step = w / s.daysInMonth;
        const base = H - 22;
        return (
          <Svg width={w} height={H}>
            {days.map((v, i) => {
              const x = step * (i + 0.5);
              if (v == null) return <Circle key={i} cx={x} cy={base - 2} r={1.6} fill={ink.line} />;
              const h = v > 0 ? 6 + (v / max) * (H - 44) : 2;
              return <DrawPath key={i} d={`M${x} ${base}L${x} ${base - h}`} len={h + 2} color={i === top ? ink.accent : ink.line} width={Math.min(7, step * 0.5)} delay={600 + i * 35} duration={600} />;
            })}
            {[1, 8, 15, 22, 29]
              .filter((d) => d <= s.daysInMonth)
              .map((d) => (
                <SvgText key={d} x={step * (d - 0.5)} y={H - 4} fill={ink.soft} fontSize={10} fontWeight="600" textAnchor="middle">
                  {d}
                </SvgText>
              ))}
          </Svg>
        );
      }}
    </Fit>
  );
}

function PacePage({ s }: { s: MonthStory }) {
  const ink = INKS.money;
  const prev = monthLong(s.prevMonth);
  const diff = s.spent - s.prevSameDay;
  const level = Math.abs(diff) < Math.max(500, s.prevSameDay * 0.03);
  return (
    <Page ink={ink} eyebrow={`The race against ${prev}`} art={<PaceLines s={s} ink={ink} />}>
      <Statement
        ink={ink}
        headline={level ? `Neck and neck with ${prev}` : diff < 0 ? `Less than ${prev}${s.isCurrent ? ", by this day" : ""}` : `More than ${prev}${s.isCurrent ? ", by this day" : ""}`}
        hero={level ? "Level" : `${diff < 0 ? "−" : "+"}${money(Math.abs(diff))}`}
        body={
          s.isCurrent
            ? `By day ${s.day}, ${prev} was at ${money(s.prevSameDay)}. You're at ${money(s.spent)}. All of ${prev} came to ${money(s.prevTotal)}.`
            : `${prev} came to ${money(s.prevTotal)}. ${monthLong(s.month)} came to ${money(s.spent)}.`
        }
      />
    </Page>
  );
}

/** Both months on one scale, adding up day by day: last month dashed, this one drawing over it. */
function PaceLines({ s, ink }: { s: MonthStory; ink: Ink }) {
  const H = 180;
  return (
    <Fit height={H + 26}>
      {(w) => {
        const days = Math.max(s.daysInMonth, s.prevCumulative.length);
        const top = Math.max(1, s.cumulative[s.cumulative.length - 1] ?? 0, s.prevCumulative[s.prevCumulative.length - 1] ?? 0);
        const pt = (v: number, i: number) => ({ x: 6 + (days <= 1 ? 0 : (i / (days - 1)) * (w - 12)), y: H - 6 - (v / top) * (H - 20) });
        const d = (vals: number[]) => vals.map((v, i) => pt(v, i)).map((q, i) => `${i ? "L" : "M"}${q.x.toFixed(1)} ${q.y.toFixed(1)}`).join("");
        const now = s.cumulative.map((v, i) => pt(v, i));
        let len = 0;
        for (let i = 1; i < now.length; i++) len += Math.hypot(now[i].x - now[i - 1].x, now[i].y - now[i - 1].y);
        const end = now[now.length - 1];
        return (
          <View>
            <Svg width={w} height={H}>
              <Path d={d(s.prevCumulative)} stroke={ink.line} strokeWidth={2} strokeDasharray="5 6" fill="none" />
              {len > 0 && <DrawPath d={d(s.cumulative)} len={len + 4} color={ink.accent} width={4} delay={600} duration={1600} />}
              {end && <Circle cx={end.x} cy={end.y} r={5} fill={ink.accent} />}
            </Svg>
            <View style={{ flexDirection: "row", gap: 18, marginTop: 8 }}>
              <Key color={ink.accent} label={monthLong(s.month)} />
              <Key color={ink.line} dashed label={monthLong(s.prevMonth)} />
            </View>
          </View>
        );
      }}
    </Fit>
  );
}

function Key({ color, label, dashed }: { color: string; label: string; dashed?: boolean }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center" }}>
      <View style={{ width: 18, height: 0, borderTopWidth: 3, borderColor: color, borderStyle: dashed ? "dashed" : "solid" }} />
      <Text style={{ color, fontSize: 13, fontWeight: "600", marginLeft: 8 }}>{label}</Text>
    </View>
  );
}

function KeptPage({ s }: { s: MonthStory }) {
  const ink = INKS.money;
  const pct = keptPct(s);
  if (pct == null || !s.moneyIn) return null;
  const kept = s.moneyIn - s.spent;
  return (
    <Page ink={ink} eyebrow={`Money · ${monthTitle(s)}`} art={<KeptRing pct={pct} ink={ink} />}>
      <Statement
        ink={ink}
        headline={kept >= 0 ? "Of the money that came in, you kept" : "You spent more than came in"}
        hero={`${pct}%`}
        body={`In came ${money(s.moneyIn)}${s.isCurrent ? " so far" : ""} and you ${kept >= 0 ? `kept ${money(kept)}` : `spent ${money(-kept)} more than that`}.`}
      />
    </Page>
  );
}

function KeptRing({ pct, ink }: { pct: number; ink: Ink }) {
  const size = 180;
  const c = size / 2;
  const R = 70;
  const f = Math.max(0, Math.min(0.999, pct / 100));
  const a = -Math.PI / 2 + f * Math.PI * 2;
  const arc = `M${c} ${c - R}A${R} ${R} 0 ${f > 0.5 ? 1 : 0} 1 ${(c + Math.cos(a) * R).toFixed(1)} ${(c + Math.sin(a) * R).toFixed(1)}`;
  return (
    <View style={{ alignItems: "center" }}>
      <Svg width={size} height={size}>
        <Circle cx={c} cy={c} r={R} stroke={ink.line} strokeWidth={1} strokeDasharray="1 5" strokeLinecap="round" fill="none" />
        {f > 0 && <DrawPath d={arc} len={2 * Math.PI * R} color={ink.accent} width={10} delay={700} duration={1400} />}
      </Svg>
    </View>
  );
}

// ── Where it went ──

function WherePage({ s }: { s: MonthStory }) {
  const ink = INKS.spendingCover;
  const top = s.categories[0];
  if (!top) return null;
  return (
    <Page ink={ink} eyebrow={`Where it went · ${monthTitle(s)}`} art={<ShareLines shares={s.categories.map((c) => c.share * 100)} color={ink.line} height={280} />}>
      <Rise delay={200}>
        <Text style={{ color: ink.ink, fontSize: 34, lineHeight: 41, fontWeight: "600", letterSpacing: -0.7 }}>
          {top.name} led,{"\n"}with <Text style={{ color: ink.accent, fontWeight: "700" }}>{Math.round(top.share * 100)}%</Text> of the month.
        </Text>
      </Rise>
      <Rise delay={450}>
        <Text style={{ color: ink.soft, fontSize: 15, lineHeight: 22, marginTop: 10 }}>One line for each of your top categories: the bigger the share, the higher it rises.</Text>
      </Rise>
    </Page>
  );
}

function CategoriesPage({ s }: { s: MonthStory }) {
  const ink = INKS.spending;
  const max = Math.max(0.01, ...s.categories.map((c) => c.share));
  return (
    <Page ink={ink} eyebrow={`Where it went · ${monthTitle(s)}`}>
      <Rise delay={100}>
        <Text style={{ color: ink.ink, fontSize: 30, lineHeight: 36, fontWeight: "600", letterSpacing: -0.6 }}>Your month, by category</Text>
      </Rise>
      <View style={{ marginTop: 26, gap: 20 }}>
        {s.categories.map((c, i) => (
          <Rise key={c.categoryId} delay={300 + i * 140}>
            <View style={{ flexDirection: "row", alignItems: "baseline" }}>
              <Text style={{ flex: 1, color: ink.ink, fontSize: 16, fontWeight: i === 0 ? "700" : "500" }} numberOfLines={1}>
                {c.name}
              </Text>
              <Text style={{ color: i === 0 ? ink.accent : ink.soft, fontSize: 15, fontWeight: "700" }}>{Math.round(c.share * 100)}%</Text>
            </View>
            <Fit height={8}>
              {(w) => {
                const len = Math.max(4, (c.share / max) * (w - 4));
                return (
                  <Svg width={w} height={8}>
                    <DrawPath d={`M2 4L${2 + len} 4`} len={len + 2} color={i === 0 ? ink.accent : ink.line} width={4} delay={500 + i * 140} />
                  </Svg>
                );
              }}
            </Fit>
            <Text style={{ color: ink.soft, fontSize: 12, marginTop: 2 }}>{money(c.amount)}</Text>
          </Rise>
        ))}
      </View>
    </Page>
  );
}

function PlacePage({ s }: { s: MonthStory }) {
  const ink = INKS.spending;
  const p = s.topPlace;
  if (!p) return null;
  const every = p.count >= 3 ? s.day / p.count : null;
  return (
    <Page ink={ink} eyebrow={`Where it went · ${monthTitle(s)}`} art={<Tally count={p.count} ink={ink} />}>
      <Statement
        ink={ink}
        headline="You kept going back to"
        hero={p.name}
        body={`${plural(p.count, "visit")}, ${money(p.amount)} in all.${every != null && every <= 10 ? ` About one every ${every < 1.5 ? "day" : `${Math.round(every)} days`}.` : ""}`}
      />
    </Page>
  );
}

/** "New phone, at Croma, on Sat 8 Nov." · "At Croma, on Sat 8 Nov." · "One payment, on Sat 8 Nov." */
function biggestLine(b: NonNullable<MonthStory["biggestPayment"]>): string {
  const on = `on ${dayLabel(b.date)}`;
  if (b.item && b.name) return `${b.item}, at ${b.name}, ${on}.`;
  if (b.item) return `${b.item}, ${on}.`;
  if (b.name) return `At ${b.name}, ${on}.`;
  return `One payment, ${on}.`;
}

function BiggestPage({ s }: { s: MonthStory }) {
  const ink = INKS.spending;
  const b = s.biggestPayment;
  if (!b) return null;
  const share = s.spent > 0 ? Math.round((b.amount / s.spent) * 100) : 0;
  return (
    <Page ink={ink} eyebrow={`Where it went · ${monthTitle(s)}`}>
      <Statement ink={ink} headline="Your biggest single spend" hero={money(b.amount)} body={`${biggestLine(b)}${share >= 10 ? ` That's ${share}% of the month${s.isCurrent ? " so far" : ""}.` : ""}`} />
    </Page>
  );
}

// ── Habits ──

function QuietPage({ s }: { s: MonthStory }) {
  const ink = INKS.habits;
  if (s.quietDays === 0) return null;
  const big = s.biggestDay;
  return (
    <Page ink={ink} eyebrow={`Habits · ${monthTitle(s)}`} art={<Calendar s={s} ink={ink} />}>
      <Statement
        ink={ink}
        headline="Days you spent nothing"
        hero={String(s.quietDays)}
        body={`Out of ${s.day}.${big && s.payments > 1 ? ` Your biggest day was ${dayLabel(big.date)}: ${money(big.amount)} over ${plural(big.count, "payment")}.` : ""}`}
      />
    </Page>
  );
}

/** The month's days in weeks, Monday first: spending days as quiet dashes, no-spend days in colour, the biggest day ringed. */
function Calendar({ s, ink }: { s: MonthStory; ink: Ink }) {
  const days = perDayOf(s);
  const [y, m] = s.month.split("-").map(Number);
  const lead = (new Date(y, m - 1, 1).getDay() + 6) % 7;
  const rows = Math.ceil((lead + s.daysInMonth) / 7);
  const rowH = 26;
  const top = s.biggestDay ? Number(s.biggestDay.date.slice(8, 10)) - 1 : -1;
  return (
    <Fit height={rows * rowH + 22}>
      {(w) => {
        const step = w / 7;
        const dash = Math.min(22, step * 0.6);
        let on = "";
        let off = "";
        const dots: { x: number; y: number }[] = [];
        let ring: { x: number; y: number } | null = null;
        days.forEach((v, i) => {
          const k = lead + i;
          const x = (k % 7) * step + step / 2;
          const yy = 22 + Math.floor(k / 7) * rowH + rowH / 2;
          if (v == null) dots.push({ x, y: yy });
          else if (v > 0) on += `M${(x - dash / 2).toFixed(1)} ${yy}L${(x + dash / 2).toFixed(1)} ${yy}`;
          else off += `M${(x - dash / 2).toFixed(1)} ${yy}L${(x + dash / 2).toFixed(1)} ${yy}`;
          if (i === top) ring = { x, y: yy };
        });
        const r = ring as { x: number; y: number } | null;
        return (
          <Svg width={w} height={rows * rowH + 22}>
            {["M", "T", "W", "T", "F", "S", "S"].map((l, i) => (
              <SvgText key={i} x={i * step + step / 2} y={10} fill={ink.soft} fontSize={10} fontWeight="600" textAnchor="middle">
                {l}
              </SvgText>
            ))}
            {on ? <DrawPath d={on} len={dash + 1} color={ink.line} width={5} delay={600} duration={800} /> : null}
            {off ? <DrawPath d={off} len={dash + 1} color={ink.accent} width={5} delay={900} duration={800} /> : null}
            {dots.map((d, i) => (
              <Circle key={i} cx={d.x} cy={d.y} r={1.8} fill={ink.line} />
            ))}
            {r && <Circle cx={r.x} cy={r.y} r={dash / 2 + 4} stroke={ink.ink} strokeWidth={1.2} fill="none" />}
          </Svg>
        );
      }}
    </Fit>
  );
}

function MovedPage({ s }: { s: MonthStory }) {
  const ink = INKS.growth;
  const prev = monthLong(s.prevMonth);
  const by = s.isCurrent ? ` by this day in ${prev}` : ` in ${prev}`;
  const lead = s.drop ?? s.rise;
  if (!lead) return null;
  const down = lead === s.drop;
  const rows: { name: string; text: string; good: boolean }[] = [];
  if (s.drop && s.rise) rows.push({ name: s.rise.name, text: `+${s.rise.pct}% · ${money(s.rise.now - s.rise.before)} more`, good: false });
  if (s.budgetsOver > 0) rows.push({ name: "Budgets", text: `${s.budgetsOver} over`, good: false });
  return (
    <Page ink={ink} eyebrow={`What moved · ${monthTitle(s)}`}>
      <Statement
        ink={ink}
        headline={down ? `${lead.name} fell` : `${lead.name} went up`}
        hero={`${down ? "−" : "+"}${Math.abs(lead.pct)}%`}
        body={`${money(lead.now)} against ${money(lead.before)}${by}.${down ? ` That's ${money(lead.before - lead.now)} still with you.` : ""}`}
      />
      <View style={{ marginTop: 26, gap: 12 }}>
        {rows.map((r, i) => (
          <Rise key={r.name} delay={800 + i * 150}>
            <View style={{ flexDirection: "row", borderTopWidth: 1, borderTopColor: ink.line, paddingTop: 10 }}>
              <Text style={{ flex: 1, color: ink.ink, fontSize: 15, fontWeight: "600" }} numberOfLines={1}>
                {r.name}
              </Text>
              <Text style={{ color: r.good ? ink.accent : INKS.spending.accent, fontSize: 15, fontWeight: "700" }}>{r.text}</Text>
            </View>
          </Rise>
        ))}
      </View>
    </Page>
  );
}

// ── You ──

function BadgePage({ s, headline }: { s: MonthStory; headline: string }) {
  const ink = INKS.cover;
  return (
    <Page ink={ink} eyebrow={`Your month · ${monthTitle(s)}`}>
      <Rise delay={100}>
        <View style={{ width: 92, height: 92, borderRadius: 30, borderWidth: 1, borderColor: "rgba(233,184,114,0.4)", alignItems: "center", justifyContent: "center" }}>
          <Ionicons name={s.persona.icon as keyof typeof Ionicons.glyphMap} size={44} color={ink.accent} />
        </View>
      </Rise>
      <Rise delay={300}>
        <Text style={{ color: ink.accent, fontSize: 40, lineHeight: 46, fontWeight: "700", letterSpacing: -1, marginTop: 18 }}>{s.persona.label}</Text>
      </Rise>
      <Rise delay={550}>
        <Text style={{ color: ink.ink, fontSize: 19, lineHeight: 27, fontWeight: "500", marginTop: 12 }}>{headline}</Text>
      </Rise>
    </Page>
  );
}

/** Shown when nothing was spent in the month. */
export function EmptyMonthPage({ s }: { s: MonthStory }) {
  const ink = INKS.cover;
  return (
    <Page ink={ink} eyebrow={`Arth · ${monthTitle(s)}`}>
      <Statement
        ink={ink}
        headline={`Nothing spent in ${monthLong(s.month)}${s.isCurrent ? " yet" : ""}`}
        hero="—"
        body={s.isCurrent ? "A clean slate. Come back once the month gets going." : "No approved spending that month."}
      />
    </Page>
  );
}

// ── Share ──

/**
 * The image that gets shared: the month's ring as a poster with the headline lines under it.
 * Fixed colours, the same in light and dark mode. Captured with react-native-view-shot.
 */
export const MonthShareCard = forwardRef<View, { s: MonthStory; lines: { label: string; value: string }[] }>(function MonthShareCard({ s, lines }, ref) {
  const ink = INKS.cover;
  return (
    <View ref={ref} collapsable={false} style={{ backgroundColor: ink.bg, borderRadius: 20, padding: 22, borderWidth: 1, borderColor: "rgba(233,184,114,0.25)" }}>
      <Text style={{ color: ink.soft, fontSize: 11, fontWeight: "700", letterSpacing: 2 }}>{s.isCurrent ? "MY MONTH SO FAR" : "MY MONTH WITH ARTH"}</Text>
      <Text style={{ color: ink.ink, fontSize: 26, fontWeight: "600", marginTop: 4, letterSpacing: -0.5 }}>
        {monthLong(s.month)} {s.month.slice(0, 4)} · {s.persona.label.replace(/^The /, "").replace(/^A /, "")}
      </Text>
      <View style={{ alignItems: "center", marginVertical: 8 }}>
        <MonthRing perDay={perDayOf(s)} daysInMonth={s.daysInMonth} label={short(s.month)} size={220} />
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", marginHorizontal: -6 }}>
        {lines.map((l) => (
          <View key={l.label} style={{ width: "50%", paddingHorizontal: 6, paddingVertical: 8 }}>
            <View style={{ borderTopWidth: 1, borderTopColor: "rgba(233,184,114,0.3)", paddingTop: 8 }}>
              <Text style={{ color: ink.soft, fontSize: 11 }}>{l.label}</Text>
              <Text style={{ color: ink.accent, fontSize: 16, fontWeight: "700", marginTop: 2 }} numberOfLines={2}>
                {l.value}
              </Text>
            </View>
          </View>
        ))}
      </View>
      <Text style={{ color: ink.soft, fontSize: 11, marginTop: 12 }}>One line a day. Tracked privately on my phone with Arth.</Text>
    </View>
  );
});

export interface MonthPage {
  key: string;
  ink: Ink;
  node: ReactNode;
}

/** The pages to play, in order; a page with nothing to say is left out. The share page is added by the player. */
export function monthPages(s: MonthStory, headline: string): MonthPage[] {
  const out: MonthPage[] = [];
  const add = (key: string, ink: Ink, show: unknown, node: ReactNode) => {
    if (show) out.push({ key, ink, node });
  };
  add("cover", INKS.cover, true, <CoverPage s={s} />);
  add("spent", INKS.money, true, <SpentPage s={s} />);
  add("pace", INKS.money, s.prevTotal > 0, <PacePage s={s} />);
  add("kept", INKS.money, keptPct(s) != null, <KeptPage s={s} />);
  add("where", INKS.spendingCover, s.categories.length > 0, <WherePage s={s} />);
  add("categories", INKS.spending, s.categories.length > 1, <CategoriesPage s={s} />);
  add("place", INKS.spending, s.topPlace, <PlacePage s={s} />);
  add("biggest", INKS.spending, s.biggestPayment && s.payments > 1, <BiggestPage s={s} />);
  add("quiet", INKS.habits, s.quietDays > 0, <QuietPage s={s} />);
  add("moved", INKS.growth, s.drop || s.rise, <MovedPage s={s} />);
  add("badge", INKS.cover, true, <BadgePage s={s} headline={headline} />);
  return out;
}
