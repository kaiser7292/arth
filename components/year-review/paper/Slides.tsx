import { useState, type ReactNode } from "react";
import { useWindowDimensions, View } from "react-native";
import Svg, { Circle, Text as SvgText } from "react-native-svg";
import { Text } from "@/components/ui";
import { formatAmount } from "@/utils/format";
import { hourLabel, topHour, type YearReview } from "@/services/reports/year-review";
import type { SpendingPersonalityReport } from "@/services/reports/spending-personality-report";
import { DrawPath, INKS, Page, Rise, Statement, type Ink } from "./Paper";
import { HourDial } from "./HourDial";
import { ShareLines } from "./ShareLines";
import { YearMandala } from "./YearMandala";

/**
 * The year review's pages in the paper look. Each takes the review and returns one full-screen
 * page; app/insights/year-review.tsx decides which to show (a page with nothing to say is left
 * out) and plays them as a story.
 */

const money = (n: number) => formatAmount(Math.round(n));
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const dayLabel = (iso: string) => `${Number(iso.slice(8, 10))} ${SHORT[Number(iso.slice(5, 7)) - 1]}`;
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-IN")} ${n === 1 ? one : many}`;
/** Days from start to end, both counted. */
export const daysIn = (r: YearReview) => Math.max(1, Math.round((Date.parse(r.endDate) - Date.parse(r.startDate)) / 86_400_000) + 1);
/** "2026" or "FY 2025-26": how the pages name the year. */
export const yearName = (r: YearReview) => (r.calendar ? r.fyLabel : r.fyLabel.startsWith("FY") ? r.fyLabel : `FY ${r.fyLabel}`);

/** Gives its child the width it has, for line-art that is drawn to fit. Also used by the month story. */
export function Fit({ height, children }: { height: number; children: (w: number) => ReactNode }) {
  const [w, setW] = useState(0);
  return (
    <View style={{ height }} onLayout={(e) => setW(Math.round(e.nativeEvent.layout.width))}>
      {w > 0 ? children(w) : null}
    </View>
  );
}

// ── Cover ──

export function CoverSlide({ r }: { r: YearReview }) {
  const ink = INKS.cover;
  const { width } = useWindowDimensions();
  const size = Math.min(width - 48, 340);
  const longest = r.daily.reduce<YearReview["daily"][number] | null>((m, d) => (!m || d.amount > m.amount ? d : m), null);
  return (
    <Page ink={ink} eyebrow="Arth · अर्थ">
      <View style={{ alignItems: "center", marginTop: 4 }}>
        <YearMandala days={r.daily} start={r.startDate} size={size} year={r.calendar ? r.fyLabel : yearName(r).replace("FY ", "")} />
      </View>
      <View style={{ marginTop: 22, gap: 8 }}>
        <Rise delay={1500}>
          <Text style={{ color: ink.ink, fontSize: 32, lineHeight: 38, fontWeight: "600", letterSpacing: -0.6 }}>
            {r.isComplete ? `Your ${yearName(r)},` : `Your ${yearName(r)} so far,`}
            {"\n"}one line a day.
          </Text>
        </Rise>
        <Rise delay={1700}>
          <Text style={{ color: ink.soft, fontSize: 15, lineHeight: 22 }}>
            {longest
              ? `${plural(r.daily.length, "day")} with spending, drawn round the year. The longer the line, the more went out. The longest is ${dayLabel(longest.date)}: ${money(longest.amount)}.`
              : "Every day of the year, drawn round a circle."}
          </Text>
        </Rise>
        {!r.isComplete && (
          <Rise delay={1900}>
            <Text style={{ color: ink.soft, fontSize: 10, fontWeight: "700", letterSpacing: 2, marginTop: 8 }}>
              COUNTED TILL {dayLabel(r.endDate).toUpperCase()} {r.endDate.slice(0, 4)}
            </Text>
          </Rise>
        )}
      </View>
    </Page>
  );
}

// ── Chapter one: money in and out ──

export function SpentSlide({ r }: { r: YearReview }) {
  const ink = INKS.money;
  const big = r.biggestMonth;
  return (
    <Page ink={ink} eyebrow={`Money · ${yearName(r)}`} art={<MonthStrokes r={r} ink={ink} />}>
      <Statement
        ink={ink}
        headline={r.isComplete ? "This year you spent" : "So far this year you've spent"}
        hero={money(r.totals.spent)}
        body={`${plural(r.totals.txCount, "payment")}, about ${money(r.totals.spent / daysIn(r))} a day.${big ? ` ${MONTHS[Number(big.month.slice(5, 7)) - 1]} was the biggest month.` : ""}`}
      />
    </Page>
  );
}

/** One upright stroke per month, as tall as what it spent; the biggest in the chapter's colour. */
function MonthStrokes({ r, ink }: { r: YearReview; ink: Ink }) {
  const H = 190;
  const max = Math.max(1, ...r.months.map((m) => m.total));
  return (
    <Fit height={H}>
      {(w) => {
        const step = w / r.months.length;
        return (
          <Svg width={w} height={H}>
            {r.months.map((m, i) => {
              const x = step * (i + 0.5);
              const h = m.total > 0 ? 6 + (m.total / max) * (H - 40) : 2;
              const top = r.biggestMonth?.month === m.month;
              return <DrawPath key={m.month} d={`M${x} ${H - 22}L${x} ${H - 22 - h}`} len={h + 2} color={top ? ink.accent : ink.line} width={Math.min(14, step * 0.42)} delay={700 + i * 70} duration={700} />;
            })}
            {r.months.map((m, i) => (
              <SvgText key={m.month} x={step * (i + 0.5)} y={H - 4} fill={ink.soft} fontSize={10} fontWeight="600" textAnchor="middle">
                {SHORT[Number(m.month.slice(5, 7)) - 1][0]}
              </SvgText>
            ))}
          </Svg>
        );
      }}
    </Fit>
  );
}

export function SavingsSlide({ r }: { r: YearReview }) {
  const ink = INKS.money;
  const s = r.savings;
  if (!s) return null;
  const pct = Math.round(s.ratePct);
  const bits: string[] = [];
  if (s.targetPct != null) bits.push(pct >= s.targetPct ? `Above your ${Math.round(s.targetPct)}% target.` : `Your target was ${Math.round(s.targetPct)}%.`);
  if (s.prevRatePct != null) bits.push(`Last year: ${Math.round(s.prevRatePct)}%.`);
  if (s.income > 0) {
    const kept = s.saved >= 0 ? `kept ${money(s.saved)}` : `spent ${money(-s.saved)} more than that`;
    bits.unshift(`${s.source === "plan" ? "You earned" : "In came"} ${money(s.income)} and you ${kept}.`);
  }
  return (
    <Page ink={ink} eyebrow={`Money · ${yearName(r)}`} art={<SavedRing pct={pct} ink={ink} />}>
      <Statement
        ink={ink}
        headline={s.source === "plan" ? "Of what you earned, you saved" : "Of the money that came in, you kept"}
        hero={`${pct}%`}
        body={bits.join(" ") || "Money in, less what you spent."}
      />
    </Page>
  );
}

function SavedRing({ pct, ink }: { pct: number; ink: Ink }) {
  const size = 190;
  const c = size / 2;
  const R = 74;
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

export function HourSlide({ r }: { r: YearReview }) {
  const ink = INKS.money;
  const top = topHour(r.hours);
  const { width } = useWindowDimensions();
  if (top == null || !r.hours) return null;
  const share = Math.round((r.hours[top] / Math.max(1, r.hours.reduce((a, b) => a + b, 0))) * 100);
  return (
    <Page ink={ink} eyebrow={`Money · ${yearName(r)}`} art={<HourDial hours={r.hours} top={top} ink={ink} size={Math.min(width - 60, 300)} centre="24 hours" />}>
      <Statement
        ink={ink}
        headline="Your hour was"
        hero={hourLabel(top)}
        body={`More money left between ${hourLabel(top)} and ${hourLabel((top + 1) % 24)} than in any other hour of the day: ${share}% of it.`}
      />
    </Page>
  );
}

export function WeekdaySlide({ r }: { r: YearReview }) {
  const ink = INKS.habits;
  const max = Math.max(...r.weekdays);
  if (!(max > 0)) return null;
  const top = r.weekdays.indexOf(max);
  const H = 180;
  return (
    <Page
      ink={ink}
      eyebrow={`Habits · ${yearName(r)}`}
      art={
        <Fit height={H}>
          {(w) => {
            const step = w / 7;
            return (
              <Svg width={w} height={H}>
                {r.weekdays.map((v, i) => {
                  const x = step * (i + 0.5);
                  const h = 4 + (v / max) * (H - 40);
                  return <DrawPath key={i} d={`M${x} ${H - 22}L${x} ${H - 22 - h}`} len={h + 2} color={i === top ? ink.accent : ink.line} width={Math.min(18, step * 0.36)} delay={700 + i * 90} duration={700} />;
                })}
                {WEEKDAYS.map((d, i) => (
                  <SvgText key={d} x={step * (i + 0.5)} y={H - 4} fill={i === top ? ink.accent : ink.soft} fontSize={11} fontWeight="700" textAnchor="middle">
                    {d.slice(0, 3)}
                  </SvgText>
                ))}
              </Svg>
            );
          }}
        </Fit>
      }
    >
      <Statement
        ink={ink}
        headline="Your busiest day of the week"
        hero={WEEKDAYS[top]}
        body={`Weekends took ${Math.round(r.weekendPct)}% of your spending${r.weekendPct > 2 * (200 / 7) ? ": you live for Saturday and Sunday." : r.weekendPct < 200 / 7 ? ", less than their share of the week." : "."}`}
      />
    </Page>
  );
}

// ── Chapter two: where it went ──

/** Categories that are real ones (not "Everything else"). */
const realCategories = (r: YearReview) => r.categories.filter((c) => c.id !== null || c.name !== "Everything else");

export function WhereCoverSlide({ r }: { r: YearReview }) {
  const ink = INKS.spendingCover;
  const top = realCategories(r)[0];
  if (!top) return null;
  return (
    <Page ink={ink} eyebrow="Chapter · Where it went" art={<ShareLines shares={r.categories.map((c) => c.pct)} color={ink.line} height={300} />}>
      <Rise delay={200}>
        <Text style={{ color: ink.ink, fontSize: 34, lineHeight: 41, fontWeight: "600", letterSpacing: -0.7 }}>
          {top.name} led,{"\n"}with <Text style={{ color: ink.accent, fontWeight: "700" }}>{Math.round(top.pct)}%</Text> of everything.
        </Text>
      </Rise>
      <Rise delay={450}>
        <Text style={{ color: ink.soft, fontSize: 15, lineHeight: 22, marginTop: 10 }}>One line for each of your top categories: the bigger the share, the higher it rises.</Text>
      </Rise>
    </Page>
  );
}

export function CategoriesSlide({ r }: { r: YearReview }) {
  const ink = INKS.spending;
  const max = Math.max(1, ...r.categories.map((c) => c.pct));
  return (
    <Page ink={ink} eyebrow={`Where it went · ${yearName(r)}`}>
      <Rise delay={100}>
        <Text style={{ color: ink.ink, fontSize: 30, lineHeight: 36, fontWeight: "600", letterSpacing: -0.6 }}>Your money, by category</Text>
      </Rise>
      <View style={{ marginTop: 26, gap: 20 }}>
        {r.categories.map((c, i) => (
          <Rise key={`${c.name}-${i}`} delay={300 + i * 140}>
            <View style={{ flexDirection: "row", alignItems: "baseline" }}>
              <Text style={{ flex: 1, color: ink.ink, fontSize: 16, fontWeight: i === 0 ? "700" : "500" }} numberOfLines={1}>
                {c.name}
              </Text>
              <Text style={{ color: i === 0 ? ink.accent : ink.soft, fontSize: 15, fontWeight: "700" }}>{Math.round(c.pct)}%</Text>
            </View>
            <Fit height={8}>
              {(w) => {
                const len = Math.max(4, (c.pct / max) * (w - 4));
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

export function MerchantsSlide({ r }: { r: YearReview }) {
  const ink = INKS.spending;
  const fav = r.merchants.byVisits[0];
  const top = r.merchants.bySpend[0];
  if (!fav && !top) return null;
  if (!fav) {
    return (
      <Page ink={ink} eyebrow={`Where it went · ${yearName(r)}`}>
        <Statement ink={ink} headline="Most of your money went to" hero={top.name} body={`${money(top.amount)} over ${plural(top.count, "payment")}.`} />
      </Page>
    );
  }
  const other = top && top.name.toLowerCase() !== fav.name.toLowerCase() ? ` The most money went to ${top.name}: ${money(top.amount)}.` : "";
  return (
    <Page ink={ink} eyebrow={`Where it went · ${yearName(r)}`} art={<Tally count={fav.count} ink={ink} />}>
      <Statement ink={ink} headline="You kept going back to" hero={fav.name} body={`${plural(fav.count, "visit")} this year, ${money(fav.amount)} in all.${other}`} />
    </Page>
  );
}

/** Visits counted the way a shopkeeper would: four strokes and one across, in fives. */
export function Tally({ count, ink }: { count: number; ink: Ink }) {
  const shown = Math.min(count, 100);
  const H = 150;
  return (
    <Fit height={H}>
      {(w) => {
        const groupW = 34;
        const perRow = Math.max(1, Math.floor(w / groupW));
        const rowH = 34;
        const groups = Math.ceil(shown / 5);
        const strokes: { d: string; len: number; across: boolean; g: number }[] = [];
        for (let g = 0; g < groups; g++) {
          const x0 = (g % perRow) * groupW + 4;
          const y0 = Math.floor(g / perRow) * rowH + 4;
          if (y0 + 24 > H) break;
          const n = Math.min(5, shown - g * 5);
          for (let k = 0; k < Math.min(n, 4); k++) strokes.push({ d: `M${x0 + k * 6} ${y0}L${x0 + k * 6} ${y0 + 22}`, len: 24, across: false, g });
          if (n === 5) strokes.push({ d: `M${x0 - 4} ${y0 + 18}L${x0 + 23} ${y0 + 4}`, len: 32, across: true, g });
        }
        return (
          <Svg width={w} height={H}>
            {strokes.map((s, i) => (
              <DrawPath key={i} d={s.d} len={s.len} color={s.across ? ink.accent : ink.line} width={2} delay={700 + s.g * 60} duration={300} />
            ))}
          </Svg>
        );
      }}
    </Fit>
  );
}

/** "New phone, at Croma, on 8 Nov." · "At Croma, on 8 Nov." · "One payment, on 8 Nov." */
function biggestLine(b: NonNullable<YearReview["biggestPurchase"]>): string {
  const on = `on ${dayLabel(b.date)}`;
  if (b.item && b.name) return `${b.item}, at ${b.name}, ${on}.`;
  if (b.item) return `${b.item}, ${on}.`;
  if (b.name) return `At ${b.name}, ${on}.`;
  return `One payment, ${on}.`;
}

export function BiggestSlide({ r }: { r: YearReview }) {
  const ink = INKS.spending;
  const b = r.biggestPurchase;
  if (!b) return null;
  return (
    <Page ink={ink} eyebrow={`Where it went · ${yearName(r)}`}>
      <Statement ink={ink} headline="Your biggest single spend" hero={money(b.amount)} body={biggestLine(b)} />
    </Page>
  );
}

// ── Chapter three: habits ──

export function NoSpendSlide({ r }: { r: YearReview }) {
  const ink = INKS.habits;
  if (r.noSpend.days === 0) return null;
  return (
    <Page ink={ink} eyebrow={`Habits · ${yearName(r)}`} art={<DayGrid r={r} ink={ink} />}>
      <Statement
        ink={ink}
        headline="Days you spent nothing"
        hero={r.noSpend.days.toLocaleString("en-IN")}
        body={`Your longest quiet stretch: ${plural(r.noSpend.longest, "day")} in a row.`}
      />
    </Page>
  );
}

/** Every day of the year as a short dash: spending days quiet, no-spend days in colour. */
function DayGrid({ r, ink }: { r: YearReview; ink: Ink }) {
  const spent = new Set(r.daily.map((d) => d.date));
  const total = daysIn(r);
  const cols = 21;
  const rows = Math.ceil(total / cols);
  return (
    <Fit height={rows * 11 + 4}>
      {(w) => {
        const step = w / cols;
        const dash = Math.min(10, step * 0.55);
        let on = "";
        let off = "";
        const [y, m, d] = r.startDate.split("-").map(Number);
        for (let i = 0; i < total; i++) {
          const day = new Date(y, m - 1, d + i);
          const iso = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
          const x = (i % cols) * step + (step - dash) / 2;
          const yy = Math.floor(i / cols) * 11 + 6;
          const seg = `M${x.toFixed(1)} ${yy}L${(x + dash).toFixed(1)} ${yy}`;
          if (spent.has(iso)) on += seg;
          else off += seg;
        }
        return (
          <Svg width={w} height={rows * 11 + 4}>
            {on ? <DrawPath d={on} len={dash + 1} color={ink.line} width={3} delay={600} duration={900} /> : null}
            {off ? <DrawPath d={off} len={dash + 1} color={ink.accent} width={3} delay={900} duration={900} /> : null}
          </Svg>
        );
      }}
    </Fit>
  );
}

export function PaySlide({ r }: { r: YearReview }) {
  const ink = INKS.habits;
  const p = r.paySplit;
  if (!p) return null;
  const total = p.upi + p.card + p.other || 1;
  const rows = [
    { label: "UPI", v: p.upi },
    { label: "Cards", v: p.card },
    { label: "Everything else", v: p.other },
  ];
  const lead = p.upi >= p.card ? rows[0] : rows[1];
  const pctOf = (v: number) => Math.round((v / total) * 100);
  return (
    <Page
      ink={ink}
      eyebrow={`Habits · ${yearName(r)}`}
      art={
        <View style={{ gap: 18 }}>
          {rows.map((row, i) => (
            <View key={row.label}>
              <View style={{ flexDirection: "row" }}>
                <Text style={{ flex: 1, color: ink.ink, fontSize: 15, fontWeight: "600" }}>{row.label}</Text>
                <Text style={{ color: row === lead ? ink.accent : ink.soft, fontSize: 15, fontWeight: "700" }}>{pctOf(row.v)}%</Text>
              </View>
              <Fit height={14}>
                {(w) => {
                  const len = Math.max(2, (row.v / total) * (w - 8));
                  return (
                    <Svg width={w} height={14}>
                      <DrawPath d={`M4 7L${4 + len} 7`} len={len + 2} color={row === lead ? ink.accent : ink.line} width={8} delay={700 + i * 200} />
                    </Svg>
                  );
                }}
              </Fit>
            </View>
          ))}
        </View>
      }
    >
      <Statement
        ink={ink}
        headline={lead.label === "UPI" ? "Most of it went by UPI" : "Most of it went on cards"}
        hero={`${pctOf(lead.v)}%`}
        body={`"Everything else" is cash, wallets, bank transfers and payments where the way you paid isn't known.`}
      />
    </Page>
  );
}

// ── Chapter four: growth ──

export function NetWorthSlide({ r }: { r: YearReview }) {
  const ink = INKS.growth;
  const n = r.netWorth;
  if (!n) return null;
  const up = n.change >= 0;
  return (
    <Page ink={ink} eyebrow={`Growth · ${yearName(r)}`} art={<NetWorthLine points={n.points.map((p) => p.netWorth)} ink={ink} />}>
      <Statement ink={ink} headline={up ? "Your net worth grew by" : "Your net worth fell by"} hero={money(Math.abs(n.change))} body={`From ${money(n.start)} to ${money(n.end)}.`} />
    </Page>
  );
}

function NetWorthLine({ points, ink }: { points: number[]; ink: Ink }) {
  const H = 170;
  if (points.length < 2) return null;
  return (
    <Fit height={H}>
      {(w) => {
        const min = Math.min(...points);
        const max = Math.max(...points);
        const span = max - min || 1;
        let d = "";
        let len = 0;
        let px = 0;
        let py = 0;
        points.forEach((v, i) => {
          const x = 6 + (i / (points.length - 1)) * (w - 12);
          const y = 10 + (1 - (v - min) / span) * (H - 30);
          if (i > 0) len += Math.hypot(x - px, y - py);
          d += `${i === 0 ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`;
          px = x;
          py = y;
        });
        return (
          <Svg width={w} height={H}>
            <DrawPath d={`M0 ${H - 6}L${w} ${H - 6}`} len={w} color={ink.line} width={1} delay={500} />
            <DrawPath d={d} len={len + 4} color={ink.accent} width={3} delay={800} duration={1500} />
            <Circle cx={px} cy={py} r={5} fill={ink.accent} />
          </Svg>
        );
      }}
    </Fit>
  );
}

/** Invested, and debt paid down: money put to work for later. */
export function PutToWorkSlide({ r }: { r: YearReview }) {
  const ink = INKS.growth;
  const inv = r.invested;
  const debt = r.debt && r.debt.reduced !== 0 ? r.debt : null;
  if (!(inv && (inv.amount > 0 || inv.fdsOpened > 0)) && !debt) return null;
  const extra: string[] = [];
  if (inv && inv.fdsOpened > 0) extra.push(`${plural(inv.fdsOpened, "fixed deposit")} opened.`);
  if (debt && inv && inv.amount > 0) extra.push(debt.reduced > 0 ? `And ${money(debt.reduced)} of debt paid down.` : `Debt went up by ${money(-debt.reduced)}.`);
  if (inv && inv.amount > 0) {
    return (
      <Page ink={ink} eyebrow={`Growth · ${yearName(r)}`}>
        <Statement ink={ink} headline="You put away for later" hero={money(inv.amount)} body={["Into investments, deposits and goals.", ...extra].join(" ")} />
      </Page>
    );
  }
  if (debt) {
    return (
      <Page ink={ink} eyebrow={`Growth · ${yearName(r)}`}>
        <Statement
          ink={ink}
          headline={debt.reduced > 0 ? "You paid down debt by" : "Your debt went up by"}
          hero={money(Math.abs(debt.reduced))}
          body={[`From ${money(debt.start)} to ${money(debt.end)}.`, ...extra].join(" ")}
        />
      </Page>
    );
  }
  return (
    <Page ink={ink} eyebrow={`Growth · ${yearName(r)}`}>
      <Statement ink={ink} headline="You opened" hero={plural(inv?.fdsOpened ?? 0, "deposit")} body="Fixed deposits started this year." />
    </Page>
  );
}

export function GoalsSlide({ r }: { r: YearReview }) {
  const ink = INKS.growth;
  const goals = r.goals;
  if (goals.length === 0) return null;
  const met = goals.filter((g) => g.status === "met").length;
  const ended = goals.filter((g) => g.status !== "going").length;
  const missedInk = INKS.spending.accent;
  const shown = [...goals].sort((a, b) => order(a.status) - order(b.status)).slice(0, 6);
  const headline = ended === 0 ? "Goals still on the way" : met === ended ? "You met every goal that came due" : "Goals you met";
  const hero = ended === 0 ? plural(goals.length, "goal") : `${met} of ${ended}`;
  return (
    <Page ink={ink} eyebrow={`Goals & milestones · ${yearName(r)}`}>
      <Statement
        ink={ink}
        headline={headline}
        hero={hero}
        body={ended === 0 ? "None came due yet. Where each one stands:" : ended < goals.length ? `${goals.length - ended} more still running.` : "Yearly goals and life milestones."}
      />
      <View style={{ marginTop: 22, gap: 14 }}>
        {shown.map((g, i) => {
          const colour = g.status === "met" ? ink.accent : g.status === "missed" ? missedInk : ink.soft;
          const word = g.status === "met" ? "Met" : g.status === "missed" ? "Missed" : `${Math.round(Math.min(1, g.target > 0 ? g.done / g.target : 0) * 100)}%`;
          return (
            <Rise key={`${g.kind}-${g.name}-${i}`} delay={700 + i * 140}>
              <View style={{ flexDirection: "row", alignItems: "baseline" }}>
                <Text style={{ flex: 1, color: ink.ink, fontSize: 15, fontWeight: "600" }} numberOfLines={1}>
                  {g.name}
                </Text>
                <Text style={{ color: colour, fontSize: 13, fontWeight: "700" }}>{word}</Text>
              </View>
              <Fit height={8}>
                {(w) => {
                  const f = g.target > 0 ? Math.min(1, g.done / g.target) : g.status === "met" ? 1 : 0;
                  const len = Math.max(2, f * (w - 4));
                  return (
                    <Svg width={w} height={8}>
                      <DrawPath d={`M2 4L${w - 2} 4`} len={w} color={ink.line} width={1} opacity={0.6} delay={600} />
                      <DrawPath d={`M2 4L${2 + len} 4`} len={len + 2} color={colour} width={4} delay={900 + i * 140} />
                    </Svg>
                  );
                }}
              </Fit>
              <Text style={{ color: ink.soft, fontSize: 12, marginTop: 2 }}>
                {money(g.done)} of {money(g.target)}
                {g.kind === "milestone" && g.date ? ` · ${g.status === "met" ? "done" : "due"} ${dayLabel(g.date)} ${g.date.slice(0, 4)}` : g.kind === "goal" ? " · this year's goal" : ""}
              </Text>
            </Rise>
          );
        })}
      </View>
    </Page>
  );
}

const order = (s: YearReview["goals"][number]["status"]) => (s === "met" ? 0 : s === "missed" ? 1 : 2);

// ── Chapter five: people ──

export function HisaabSlide({ r }: { r: YearReview }) {
  const ink = INKS.people;
  const h = r.hisaab;
  if (!h || (h.settledAmount <= 0 && h.netAtEnd === 0)) return null;
  const end = h.netAtEnd > 0 ? `At year end, people owe you ${money(h.netAtEnd)}.` : h.netAtEnd < 0 ? `At year end, you owe ${money(-h.netAtEnd)}.` : "All square at year end.";
  if (h.peopleSettled > 0) {
    return (
      <Page ink={ink} eyebrow={`Hisaab · ${yearName(r)}`}>
        <Statement ink={ink} headline="You settled up with" hero={plural(h.peopleSettled, "person", "people")} body={`${money(h.settledAmount)} came back to you. ${end}`} />
      </Page>
    );
  }
  return (
    <Page ink={ink} eyebrow={`Hisaab · ${yearName(r)}`}>
      <Statement ink={ink} headline={h.netAtEnd > 0 ? "People owe you" : "You owe"} hero={money(Math.abs(h.netAtEnd))} body="From your Hisaab, at the end of the year." />
    </Page>
  );
}

export function VsLastYearSlide({ r }: { r: YearReview }) {
  const ink = INKS.money;
  const v = r.vsLastYear;
  if (!v || v.spentChangePct == null) return null;
  const pct = Math.round(v.spentChangePct);
  return (
    <Page ink={ink} eyebrow={`Compared with last year · ${yearName(r)}`}>
      <Statement
        ink={ink}
        headline={pct > 0 ? "You spent more than last year" : pct < 0 ? "You spent less than last year" : "You spent the same as last year"}
        hero={`${pct > 0 ? "+" : ""}${pct}%`}
        body={r.isComplete ? `${money(v.spentPrev)} last year.` : `${money(v.spentPrev)} by this day last year.`}
      />
      <View style={{ marginTop: 26, gap: 12 }}>
        {v.changes.map((c, i) => {
          const d = c.curr - c.prev;
          return (
            <Rise key={c.name} delay={700 + i * 150}>
              <View style={{ flexDirection: "row", borderTopWidth: 1, borderTopColor: ink.line, paddingTop: 10 }}>
                <Text style={{ flex: 1, color: ink.ink, fontSize: 15, fontWeight: "600" }} numberOfLines={1}>
                  {c.name}
                </Text>
                <Text style={{ color: d > 0 ? INKS.spending.accent : ink.accent, fontSize: 15, fontWeight: "700" }}>
                  {d > 0 ? "+" : "−"}
                  {money(Math.abs(d))}
                </Text>
              </View>
            </Rise>
          );
        })}
      </View>
    </Page>
  );
}

// ── Arth did the work ──

export function WorkSlide({ r }: { r: YearReview }) {
  const ink = INKS.work;
  const w = r.work;
  if (w.smsCount === 0 && w.statements === 0) return null;
  const time = w.minutesSaved >= 90 ? `${Math.round(w.minutesSaved / 60)} hours` : plural(Math.max(1, w.minutesSaved), "minute");
  const rows: [string, string][] = [];
  if (w.smsCount > 0) rows.push([w.smsCount.toLocaleString("en-IN"), w.smsCount === 1 ? "payment read from your messages" : "payments read from your messages"]);
  if (w.statements > 0) rows.push([w.statements.toLocaleString("en-IN"), w.statements === 1 ? "statement checked line by line" : "statements checked line by line"]);
  return (
    <Page ink={ink} eyebrow={`Arth did the work · ${yearName(r)}`}>
      <Statement ink={ink} headline="Time you didn't spend typing" hero={time} body="Arth did the dull part, on your phone, without sending your data anywhere." />
      <View style={{ marginTop: 30, gap: 16 }}>
        {rows.map(([n, label], i) => (
          <Rise key={label} delay={800 + i * 180}>
            <View style={{ flexDirection: "row", alignItems: "baseline", gap: 12, borderTopWidth: 1, borderTopColor: "rgba(159,178,255,0.25)", paddingTop: 12 }}>
              <Text style={{ color: ink.accent, fontSize: 26, fontWeight: "700", minWidth: 70 }}>{n}</Text>
              <Text style={{ color: ink.soft, fontSize: 15, flex: 1 }}>{label}</Text>
            </View>
          </Rise>
        ))}
      </View>
    </Page>
  );
}

// ── You ──

export function PersonaSlide({ p, r }: { p: SpendingPersonalityReport; r: YearReview }) {
  const ink = INKS.cover;
  const a = p.archetype;
  return (
    <Page ink={ink} eyebrow={`Your spending personality · ${yearName(r)}`}>
      <Rise delay={100}>
        <Text style={{ fontSize: 60, lineHeight: 72 }}>{a.emoji}</Text>
      </Rise>
      <Rise delay={300}>
        <Text style={{ color: ink.accent, fontSize: 40, lineHeight: 46, fontWeight: "700", letterSpacing: -1, marginTop: 8 }}>{a.name}</Text>
      </Rise>
      <Rise delay={500}>
        <Text style={{ color: ink.soft, fontSize: 15, lineHeight: 22, marginTop: 10 }}>{a.description}</Text>
      </Rise>
      <View style={{ marginTop: 22, gap: 10 }}>
        {a.traits.slice(0, 3).map((t, i) => (
          <Rise key={t} delay={800 + i * 150}>
            <Text style={{ color: ink.ink, fontSize: 15, lineHeight: 21 }}>— {t}</Text>
          </Rise>
        ))}
      </View>
      <Rise delay={1300}>
        <Text style={{ color: ink.soft, fontSize: 12, marginTop: 18 }}>From your last {plural(p.monthsAnalyzed, "month")}.</Text>
      </Rise>
    </Page>
  );
}

/** Shown when there's nothing for the year yet. */
export function EmptySlide({ label }: { label: string }) {
  const ink = INKS.cover;
  return (
    <Page ink={ink} eyebrow="Arth · अर्थ">
      <Statement ink={ink} headline={`Nothing for ${label} yet`} hero="—" body="Once there's spending recorded for this year, your story shows up here." />
    </Page>
  );
}

export interface StoryPage {
  key: string;
  ink: Ink;
  node: ReactNode;
}

/** The pages worth showing for this review, in order: a page with nothing to say is left out. */
export function storyPages(r: YearReview, persona: SpendingPersonalityReport | null): StoryPage[] {
  const out: StoryPage[] = [];
  const add = (key: string, ink: Ink, show: unknown, node: ReactNode) => {
    if (show) out.push({ key, ink, node });
  };
  const inv = r.invested;
  add("cover", INKS.cover, true, <CoverSlide r={r} />);
  add("spent", INKS.money, true, <SpentSlide r={r} />);
  add("savings", INKS.money, r.savings, <SavingsSlide r={r} />);
  add("hour", INKS.money, topHour(r.hours) != null, <HourSlide r={r} />);
  add("where", INKS.spendingCover, realCategories(r).length > 0, <WhereCoverSlide r={r} />);
  add("categories", INKS.spending, r.categories.length > 1, <CategoriesSlide r={r} />);
  add("merchants", INKS.spending, r.merchants.byVisits.length > 0 || r.merchants.bySpend.length > 0, <MerchantsSlide r={r} />);
  add("biggest", INKS.spending, r.biggestPurchase, <BiggestSlide r={r} />);
  add("weekday", INKS.habits, r.weekdays.some((v) => v > 0), <WeekdaySlide r={r} />);
  add("nospend", INKS.habits, r.noSpend.days > 0, <NoSpendSlide r={r} />);
  add("pay", INKS.habits, r.paySplit, <PaySlide r={r} />);
  add("networth", INKS.growth, r.netWorth, <NetWorthSlide r={r} />);
  add("work-money", INKS.growth, (inv && (inv.amount > 0 || inv.fdsOpened > 0)) || (r.debt && r.debt.reduced !== 0), <PutToWorkSlide r={r} />);
  add("goals", INKS.growth, r.goals.length > 0, <GoalsSlide r={r} />);
  add("hisaab", INKS.people, r.hisaab && (r.hisaab.settledAmount > 0 || r.hisaab.netAtEnd !== 0), <HisaabSlide r={r} />);
  add("vs", INKS.money, r.vsLastYear?.spentChangePct != null, <VsLastYearSlide r={r} />);
  add("arth", INKS.work, r.work.smsCount > 0 || r.work.statements > 0, <WorkSlide r={r} />);
  add("persona", INKS.cover, persona, persona ? <PersonaSlide p={persona} r={r} /> : null);
  return out;
}
