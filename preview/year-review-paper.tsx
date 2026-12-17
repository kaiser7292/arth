import Ionicons from "@expo/vector-icons/Ionicons";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Pressable, View } from "react-native";
import { Text } from "@/components/ui";
import { Eyebrow, INKS, Rise, Statement, type Ink } from "@/components/year-review/paper/Paper";
import { HourDial } from "@/components/year-review/paper/HourDial";
import { ShareLines } from "@/components/year-review/paper/ShareLines";
import { YearMandala, type MandalaDay } from "@/components/year-review/paper/YearMandala";

/**
 * Sample cards for the year review's new look, for sign-off: the cover, "your hour", and a chapter
 * cover. Every figure is invented. ?card=cover|hour|chapter picks one; tap to replay.
 */

function inventedYear(): MandalaDay[] {
  const out: MandalaDay[] = [];
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const start = new Date(Date.UTC(2026, 0, 1));
  for (let i = 0; i < 365; i++) {
    const d = new Date(start.getTime() + i * 86_400_000);
    const iso = d.toISOString().slice(0, 10);
    const dow = d.getUTCDay();
    let amt = rnd() < 0.12 ? 0 : 400 + rnd() * 1800 * (dow === 0 || dow === 6 ? 1.8 : 1);
    if (d.getUTCDate() === 1) amt += 18000 + rnd() * 4000; // rent
    if (rnd() < 0.04) amt += 6000 + rnd() * 12000; // a big buy
    if (iso === "2026-11-08") amt = 48200; // Diwali shopping
    if (iso >= "2026-12-18") amt = 0; // not yet
    out.push({ date: iso, amount: Math.round(amt) });
  }
  return out;
}

const HOURS = [2, 1, 0, 0, 0, 1, 3, 9, 22, 31, 26, 24, 38, 41, 29, 24, 27, 33, 46, 61, 88, 72, 39, 12];

function Chrome({ ink, index, count, onReplay, children }: { ink: Ink; index: number; count: number; onReplay: () => void; children: ReactNode }) {
  return (
    <Pressable onPress={onReplay} style={{ width: 390, height: 844, backgroundColor: ink.bg, overflow: "hidden" }}>
      <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: 16, paddingTop: 52, gap: 12 }}>
        <View style={{ flex: 1, flexDirection: "row", gap: 4 }}>
          {Array.from({ length: count }, (_, i) => (
            <View key={i} style={{ flex: 1, height: 2.5, borderRadius: 2, backgroundColor: ink.ink, opacity: i < index ? 0.9 : i === index ? 0.6 : 0.18 }} />
          ))}
        </View>
        <Ionicons name="close" size={22} color={ink.ink} />
      </View>
      <View style={{ flex: 1 }}>{children}</View>
      <View style={{ alignItems: "center", paddingBottom: 34 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 16, paddingVertical: 8, borderRadius: 999, borderWidth: 1, borderColor: ink.soft }}>
          <Text style={{ color: ink.ink, fontSize: 13, fontWeight: "600" }}>Share</Text>
          <Ionicons name="arrow-redo-outline" size={14} color={ink.ink} />
        </View>
      </View>
    </Pressable>
  );
}

function Cover({ days }: { days: MandalaDay[] }) {
  const ink = INKS.cover;
  const longest = days.reduce((m, d) => (d.amount > m.amount ? d : m), days[0]);
  return (
    <View style={{ flex: 1, paddingHorizontal: 24, paddingTop: 28 }}>
      <Rise>
        <Eyebrow color={ink.soft}>Arth · अर्थ</Eyebrow>
      </Rise>
      <View style={{ alignItems: "center", marginTop: 28 }}>
        <YearMandala days={days} size={330} year="2026" />
      </View>
      <View style={{ marginTop: 22, gap: 8 }}>
        <Rise delay={1500}>
          <Text style={{ color: ink.ink, fontSize: 32, lineHeight: 38, fontWeight: "600", letterSpacing: -0.6 }}>Your 2026,{"\n"}in 365 lines.</Text>
        </Rise>
        <Rise delay={1700}>
          <Text style={{ color: ink.soft, fontSize: 15, lineHeight: 22 }}>
            One line for every day; the longer it is, the more you spent. The longest is {Number(longest.date.slice(8))} Nov: ₹{longest.amount.toLocaleString("en-IN")}.
          </Text>
        </Rise>
      </View>
      <View style={{ flex: 1 }} />
      <Text style={{ color: ink.soft, fontSize: 10, fontWeight: "700", letterSpacing: 2, textAlign: "center", marginBottom: 14 }}>COUNTED TILL 17 DEC 2026</Text>
    </View>
  );
}

function Hour() {
  const ink = INKS.money;
  return (
    <View style={{ flex: 1, paddingHorizontal: 24, paddingTop: 28 }}>
      <Rise>
        <Eyebrow color={ink.accent}>Money in, money out · 2026</Eyebrow>
      </Rise>
      <View style={{ marginTop: 10 }}>
        <Statement ink={ink} headline="Your hour to spend." hero="8 – 9 pm" body="More of your money moved in this hour than any other: ₹2.1L across 1,184 payments. Food & dining, mostly." />
      </View>
      <View style={{ flex: 1, justifyContent: "center" }}>
        <HourDial hours={HOURS} top={20} ink={ink} size={310} centre="24 HOURS" />
      </View>
    </View>
  );
}

function Chapter() {
  const ink = INKS.spendingCover;
  return (
    <View style={{ flex: 1 }}>
      <View style={{ marginTop: 30 }}>
        <ShareLines shares={[27, 19, 14, 11, 8, 6, 5, 4, 3, 2, 1, 1]} color={ink.line} height={470} />
      </View>
      <View style={{ flex: 1 }} />
      <View style={{ paddingHorizontal: 24, paddingBottom: 18, gap: 6 }}>
        <Rise delay={900}>
          <Eyebrow color={ink.soft}>Chapter 2 · 2026</Eyebrow>
        </Rise>
        <Rise delay={1100}>
          <Text style={{ color: ink.accent, fontSize: 52, lineHeight: 58, fontWeight: "700", letterSpacing: -1.6 }}>Where it went</Text>
        </Rise>
        <Rise delay={1300}>
          <Text style={{ color: ink.soft, fontSize: 15, lineHeight: 22 }}>Twelve categories, 214 shops and one big buy.</Text>
        </Rise>
      </View>
    </View>
  );
}

export default function YearReviewPaper() {
  const days = useMemo(inventedYear, []);
  const [card, setCard] = useState<"cover" | "hour" | "chapter">("cover");
  const [run, setRun] = useState(0);
  useEffect(() => {
    if (typeof window === "undefined") return;
    const m = window.location.search.match(/card=(\w+)/);
    if (m && (m[1] === "hour" || m[1] === "chapter" || m[1] === "cover")) setCard(m[1]);
  }, []);
  const ink = card === "cover" ? INKS.cover : card === "hour" ? INKS.money : INKS.spendingCover;
  const index = card === "cover" ? 0 : card === "hour" ? 2 : 5;
  return (
    <View style={{ flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: "#000" }}>
      <Chrome key={`${card}-${run}`} ink={ink} index={index} count={14} onReplay={() => setRun((r) => r + 1)}>
        {card === "cover" ? <Cover days={days} /> : card === "hour" ? <Hour /> : <Chapter />}
      </Chrome>
    </View>
  );
}
