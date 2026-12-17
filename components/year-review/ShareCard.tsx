import { forwardRef } from "react";
import { View } from "react-native";
import { Text } from "@/components/ui";
import { INKS } from "@/components/year-review/paper/Paper";
import { YearMandala, type MandalaDay } from "@/components/year-review/paper/YearMandala";
import type { ShareLine } from "@/services/reports/year-review";

/**
 * The image that gets shared: the year's mandala as a poster, with the headline lines under it.
 * Fixed colours (not the theme) so it looks the same in light and dark mode. The mandala shows
 * only the shape of the year, never an amount. Captured with react-native-view-shot in
 * app/insights/year-review.tsx.
 */
export const ShareCard = forwardRef<
  View,
  { label: string; lines: ShareLine[]; isComplete: boolean; days: MandalaDay[]; start: string; year: string }
>(function ShareCard({ label, lines, isComplete, days, start, year }, ref) {
  const ink = INKS.cover;
  return (
    <View ref={ref} collapsable={false} style={{ backgroundColor: ink.bg, borderRadius: 20, padding: 22, borderWidth: 1, borderColor: "rgba(233,184,114,0.25)" }}>
      <Text style={{ color: ink.soft, fontSize: 11, fontWeight: "700", letterSpacing: 2 }}>{isComplete ? "MY YEAR WITH ARTH" : "MY YEAR SO FAR"}</Text>
      <Text style={{ color: ink.ink, fontSize: 26, fontWeight: "600", marginTop: 4, letterSpacing: -0.5 }}>{label}</Text>
      <View style={{ alignItems: "center", marginVertical: 8 }}>
        <YearMandala days={days} start={start} size={230} year={year} />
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
