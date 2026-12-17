import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StatusBar, Switch, View } from "react-native";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Ionicons from "@expo/vector-icons/Ionicons";
import * as Haptics from "expo-haptics";
import * as Sharing from "expo-sharing";
import { captureRef } from "react-native-view-shot";
import { setAudioModeAsync, useAudioPlayer } from "expo-audio";
import Animated, { cancelAnimation, Easing, runOnJS, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { Button, Text } from "@/components/ui";
import { ShareCard } from "@/components/year-review/ShareCard";
import { Eyebrow, INKS, isDark, Rise, type Ink } from "@/components/year-review/paper/Paper";
import { EmptySlide, storyPages, yearName } from "@/components/year-review/paper/Slides";
import { DEFAULT_USER_ID } from "@/constants/app";
import { useDataRefresh } from "@/hooks/use-data-refresh";
import { exportYearReviewPDF, sharePDF } from "@/services/reports/report-pdf-export";
import {
  buildShareLines,
  defaultReviewPeriod,
  getReviewableFYs,
  getReviewableYears,
  getYearReview,
  type YearReview,
} from "@/services/reports/year-review";
import { getFYStartMonth } from "@/services/settings";
import { generateSpendingPersonalityReport, type SpendingPersonalityReport } from "@/services/reports/spending-personality-report";
import { settingsStorage } from "@/services/storage";
import { getCurrentFY, getFYLabel } from "@/utils/fiscal-year";
import { formatAmount } from "@/utils/format";
import { logger } from "@/utils/logger";
import { shareFile } from "@/services/share-file";
import { useAlert } from "@/hooks/use-alert";

/** How long each slide plays before moving on. */
const SLIDE_MS = 7000;
const MUSIC_KEY = "year_review_music";
const MUSIC = require("../../assets/audio/year-review-loop.wav");

/**
 * Year in Review, told as a story: full-screen slides that play one after another with progress
 * bars on top. Tap the right side for the next slide, the left for the one before, hold anywhere
 * to pause. The last slide is the share card and waits for you.
 *
 * Background music (an original loop made for Arth - scripts/make-year-review-music.py) plays
 * once you turn it on with the speaker button; the choice is remembered. It stops when you leave.
 */
export default function YearReviewScreen() {
  const alert = useAlert();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ fy?: string; year?: string }>();
  const startMonth = getFYStartMonth();
  // `fy` and `calendar` together name the period: a financial year by its first year, or Jan–Dec.
  const [period, setPeriod] = useState<{ year: number; calendar: boolean }>(() => {
    const f = Number(params.fy);
    if (Number.isFinite(f) && f > 0) return { year: f, calendar: false };
    const y = Number(params.year);
    if (Number.isFinite(y) && y > 0) return { year: y, calendar: true };
    return defaultReviewPeriod();
  });
  const fy = period.year;
  const calendar = period.calendar;
  const [years, setYears] = useState<number[]>([]);
  const [review, setReview] = useState<YearReview | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const loadSeq = useRef(0);
  const [page, setPage] = useState(0);
  /** Bumped on every arrival so a slide's motion replays even when it's the same index. */
  const [visit, setVisit] = useState(0);
  const [paused, setPaused] = useState(false);
  const [hideAmounts, setHideAmounts] = useState(true);
  const [sharing, setSharing] = useState<"image" | "pdf" | null>(null);
  const shareRef = useRef<View>(null);

  // ── Data ──
  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    setLoading(true);
    setFailed(false);
    try {
      const [list, r] = await Promise.all([
        calendar ? getReviewableYears(DEFAULT_USER_ID) : getReviewableFYs(DEFAULT_USER_ID),
        getYearReview(DEFAULT_USER_ID, fy, calendar),
      ]);
      if (seq !== loadSeq.current) return; // a newer year is already loading
      setYears(list.includes(fy) ? list : [fy, ...list].sort((a, b) => b - a));
      setReview(r);
    } catch {
      if (seq === loadSeq.current) setFailed(true);
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, [fy, calendar]);
  // Cached by data version inside getYearReview, so coming back with nothing changed is instant.
  useDataRefresh(load);

  // Your spending personality: its own slide, left out when it can't be worked out.
  // It reads recent months, so it belongs only to the year still running. Undefined while it loads:
  // the story waits, so no slide appears under someone mid-way through it.
  const [persona, setPersona] = useState<SpendingPersonalityReport | null | undefined>(undefined);
  const isCurrentFy = calendar ? fy === new Date().getFullYear() : fy === getCurrentFY(startMonth);
  useEffect(() => {
    if (!isCurrentFy) {
      setPersona(null);
      return;
    }
    let live = true;
    setPersona(undefined);
    generateSpendingPersonalityReport(DEFAULT_USER_ID)
      .then((p) => live && setPersona(p.monthsAnalyzed > 0 ? p : null))
      .catch(() => live && setPersona(null));
    return () => {
      live = false;
    };
  }, [isCurrentFy]);

  // Pages with nothing to say are left out (no loans → no loans page). The last is the share page.
  const slides = useMemo(() => {
    if (!review || review.totals.txCount === 0 || persona === undefined) return [];
    return [...storyPages(review, persona), { key: "wrap", ink: INKS.cover as Ink, node: null }];
  }, [review, persona]);
  const last = slides.length - 1;
  const onShareSlide = page === last && slides.length > 0;

  const shareLines = useMemo(() => (review ? buildShareLines(review, hideAmounts, formatAmount) : []), [review, hideAmounts]);

  // ── Playback ──
  const progress = useSharedValue(0);
  const goTo = useCallback(
    (i: number) => {
      if (slides.length === 0) return;
      const next = Math.max(0, Math.min(last, i));
      setPage(next);
      setVisit((v) => v + 1);
      setPaused(false);
      Haptics.selectionAsync().catch(() => {});
    },
    [last, slides.length],
  );
  const advance = useCallback(() => goTo(page + 1), [goTo, page]);

  // Run the current slide's bar; at the end, move on (the share slide waits).
  const run = useCallback(
    (from: number) => {
      if (onShareSlide) {
        progress.value = 1;
        return;
      }
      progress.value = from;
      progress.value = withTiming(1, { duration: (1 - from) * SLIDE_MS, easing: Easing.linear }, (done) => {
        if (done) runOnJS(advance)();
      });
    },
    [onShareSlide, progress, advance],
  );
  useEffect(() => {
    if (slides.length === 0) return;
    run(0);
    return () => cancelAnimation(progress);
    // A new arrival (visit) restarts the bar; pausing is handled below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visit, slides.length]);
  useEffect(() => {
    if (slides.length === 0) return;
    if (paused) cancelAnimation(progress);
    else if (progress.value < 1) run(progress.value);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paused]);

  const pick = (next: { year: number; calendar: boolean }) => {
    if (next.year === fy && next.calendar === calendar) return;
    setPeriod(next);
    setPage(0);
    setVisit((v) => v + 1);
  };
  // Switching between Jan–Dec and the financial year keeps you near the same time: the latest year.
  const switchKind = () =>
    pick(calendar ? { year: getCurrentFY(startMonth) - 1, calendar: false } : { year: new Date().getFullYear(), calendar: true });

  // ── Music ──
  const [musicOn, setMusicOn] = useState(() => settingsStorage.getBoolean(MUSIC_KEY) ?? false);
  const [focused, setFocused] = useState(true);
  const player = useAudioPlayer(MUSIC);
  useEffect(() => {
    player.loop = true;
    player.volume = 0.6;
    setAudioModeAsync({ playsInSilentMode: false, shouldPlayInBackground: false, interruptionMode: "mixWithOthers" }).catch(() => {});
  }, [player]);
  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      return () => setFocused(false);
    }, []),
  );
  useEffect(() => {
    try {
      if (musicOn && focused && slides.length > 0) player.play();
      else player.pause();
    } catch {
      // The player may already be released while leaving the screen.
    }
  }, [musicOn, focused, slides.length, player]);
  const toggleMusic = () => {
    const next = !musicOn;
    setMusicOn(next);
    settingsStorage.set(MUSIC_KEY, next);
  };

  // ── Sharing ──
  const shareImage = async () => {
    if (!shareRef.current) return;
    setSharing("image");
    try {
      const uri = await captureRef(shareRef, { format: "png", quality: 1, result: "tmpfile" });
      if (await Sharing.isAvailableAsync()) {
        await shareFile(uri, { mimeType: "image/png", dialogTitle: "Share your year" });
      }
    } catch (e) {
      logger.warn("Year review image share failed:", e);
      alert("Couldn't share", "Something went wrong making the image. Try the PDF instead.");
    } finally {
      setSharing(null);
    }
  };
  const sharePdf = async () => {
    if (!review) return;
    setSharing("pdf");
    try {
      const uri = await exportYearReviewPDF(review, hideAmounts);
      await sharePDF(uri);
    } catch (e) {
      logger.warn("Year review PDF share failed:", e);
      alert("Couldn't share", "Something went wrong making the PDF.");
    } finally {
      setSharing(null);
    }
  };

  const close = () => (router.canGoBack() ? router.back() : router.replace("/"));

  const current = slides[Math.min(page, Math.max(0, last))];
  const ink: Ink = current?.ink ?? INKS.cover;
  const dark = isDark(ink);
  const mark = dark ? "#FFFFFF" : ink.ink;
  const label = (y: number) => {
    if (calendar) return y === new Date().getFullYear() ? `${y} so far` : String(y);
    return y === getCurrentFY(startMonth) ? `${getFYLabel(y, startMonth)} so far` : getFYLabel(y, startMonth);
  };

  // ── Top bar: progress, period, music, close. Its marks are light on dark pages, ink on paper. ──
  const topBar = (
    <View pointerEvents="box-none" style={{ position: "absolute", top: 0, left: 0, right: 0, paddingTop: insets.top + 8, paddingHorizontal: 12 }}>
      {slides.length > 0 && (
        <View style={{ flexDirection: "row", gap: 4 }} accessibilityLabel={`Page ${page + 1} of ${slides.length}`}>
          {slides.map((s, i) => (
            <ProgressBar key={s.key} state={i < page ? "done" : i > page ? "todo" : "now"} progress={progress} color={mark} />
          ))}
        </View>
      )}
      <View style={{ flexDirection: "row", alignItems: "center", marginTop: 10 }} pointerEvents="box-none">
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flex: 1 }} contentContainerStyle={{ gap: 6, alignItems: "center" }}>
          <Pressable
            onPress={switchKind}
            style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 999, borderWidth: 1, borderColor: dark ? "rgba(255,255,255,0.35)" : ink.line }}
            accessibilityRole="button"
            accessibilityLabel={calendar ? "Show financial years instead" : "Show calendar years instead"}
          >
            <Ionicons name="swap-horizontal" size={13} color={mark} />
            <Text style={{ color: mark, fontSize: 12, fontWeight: "600" }}>{calendar ? "Jan–Dec" : "Financial year"}</Text>
          </Pressable>
          {(years.length > 1 ? years : [fy]).map((y) => {
            const active = y === fy;
            return (
              <Pressable
                key={y}
                onPress={() => pick({ year: y, calendar })}
                style={{
                  paddingHorizontal: 12,
                  paddingVertical: 6,
                  borderRadius: 999,
                  backgroundColor: active ? mark : dark ? "rgba(255,255,255,0.12)" : "rgba(0,0,0,0.06)",
                }}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
              >
                <Text style={{ color: active ? ink.bg : mark, fontSize: 12, fontWeight: "700" }}>{label(y)}</Text>
              </Pressable>
            );
          })}
        </ScrollView>
        <RoundButton icon={musicOn ? "volume-high" : "volume-mute"} label={musicOn ? "Turn music off" : "Turn music on"} onPress={toggleMusic} glow={!musicOn && page === 0} onDark={dark} color={mark} />
        <RoundButton icon="close" label="Close" onPress={close} onDark={dark} color={mark} />
      </View>
    </View>
  );

  // ── Screens ──
  if (failed && !review) {
    return (
      <Backdrop>
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: 32 }}>
          <Text style={{ color: INKS.cover.ink, fontSize: 18, fontWeight: "600", textAlign: "center" }}>{"Couldn't put your year together"}</Text>
          <View style={{ marginTop: 16, width: 160 }}>
            <Button title="Try again" onPress={() => void load()} />
          </View>
        </View>
        {topBar}
      </Backdrop>
    );
  }

  if (!review || ((loading || persona === undefined) && slides.length === 0)) {
    return (
      <Backdrop>
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
          <ActivityIndicator color={INKS.cover.accent} size="large" />
          <Text style={{ color: INKS.cover.soft, marginTop: 14, fontSize: 15 }}>Putting your year together…</Text>
        </View>
        {topBar}
      </Backdrop>
    );
  }

  if (slides.length === 0) {
    return (
      <Backdrop>
        <EmptySlide label={label(fy).replace(" so far", "")} />
        {topBar}
      </Backdrop>
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: ink.bg }}>
      <StatusBar barStyle={dark ? "light-content" : "dark-content"} />
      <View key={`${current.key}-${visit}`} style={{ flex: 1, opacity: loading ? 0.6 : 1 }}>
        {current.key === "wrap" ? (
          <WrapSlide review={review}>
            <ShareCard
              ref={shareRef}
              label={yearName(review)}
              lines={shareLines}
              isComplete={review.isComplete}
              days={review.daily}
              start={review.startDate}
              year={review.calendar ? review.fyLabel : yearName(review).replace("FY ", "")}
            />
            <Rise delay={500}>
              <View style={{ flexDirection: "row", alignItems: "center", backgroundColor: "rgba(244,237,225,0.07)", borderRadius: 14, padding: 14, marginTop: 14 }}>
                <View style={{ flex: 1, marginRight: 12 }}>
                  <Text style={{ color: INKS.cover.ink, fontSize: 14, fontWeight: "600" }}>Hide amounts</Text>
                  <Text style={{ color: INKS.cover.soft, fontSize: 12, marginTop: 2 }}>Shows percentages, counts and names instead of rupees.</Text>
                </View>
                <Switch value={hideAmounts} onValueChange={setHideAmounts} accessibilityLabel="Hide amounts" />
              </View>
            </Rise>
            <Rise delay={700}>
              <View style={{ flexDirection: "row", gap: 10, marginTop: 14 }}>
                <View style={{ flex: 1 }}>
                  <Button title="Share image" onPress={shareImage} loading={sharing === "image"} disabled={sharing != null} />
                </View>
                <View style={{ flex: 1 }}>
                  <Button title="Share PDF" variant="outline" onPress={sharePdf} loading={sharing === "pdf"} disabled={sharing != null} />
                </View>
              </View>
              <Pressable onPress={() => goTo(0)} style={{ alignSelf: "center", marginTop: 16, padding: 8 }} accessibilityRole="button">
                <Text style={{ color: INKS.cover.soft, fontSize: 14, fontWeight: "600" }}>Watch again</Text>
              </Pressable>
            </Rise>
          </WrapSlide>
        ) : (
          current.node
        )}
      </View>

      {/* Tap zones: left third goes back, the rest goes forward; hold anywhere to pause. On the
          share page only the left edge is a zone, so its buttons stay tappable. */}
      <View pointerEvents="box-none" style={{ position: "absolute", top: insets.top + 64, bottom: 0, left: 0, right: 0, flexDirection: "row" }}>
        <Pressable
          style={{ width: onShareSlide ? 28 : "33%" }}
          onPress={() => goTo(page - 1)}
          onLongPress={() => setPaused(true)}
          onPressOut={() => setPaused(false)}
          delayLongPress={220}
          accessibilityRole="button"
          accessibilityLabel="Previous page"
        />
        {!onShareSlide && (
          <Pressable
            style={{ flex: 1 }}
            onPress={() => goTo(page + 1)}
            onLongPress={() => setPaused(true)}
            onPressOut={() => setPaused(false)}
            delayLongPress={220}
            accessibilityRole="button"
            accessibilityLabel="Next page"
          />
        )}
      </View>

      {paused && (
        <View pointerEvents="none" style={{ position: "absolute", bottom: insets.bottom + 24, alignSelf: "center", backgroundColor: dark ? "rgba(255,255,255,0.14)" : "rgba(0,0,0,0.08)", borderRadius: 999, paddingHorizontal: 14, paddingVertical: 6 }}>
          <Text style={{ color: mark, fontSize: 12, fontWeight: "700" }}>Paused</Text>
        </View>
      )}
      {topBar}
    </View>
  );
}

function Backdrop({ children }: { children: React.ReactNode }) {
  return (
    <View style={{ flex: 1, backgroundColor: INKS.cover.bg }}>
      <StatusBar barStyle="light-content" />
      {children}
    </View>
  );
}

/** The last page: "That's the year", the poster and the share buttons. */
function WrapSlide({ review, children }: { review: YearReview; children: React.ReactNode }) {
  const insets = useSafeAreaInsets();
  const ink = INKS.cover;
  return (
    <View style={{ flex: 1, backgroundColor: ink.bg }}>
      <ScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingTop: insets.top + 92, paddingBottom: insets.bottom + 28 }}>
        <Rise>
          <Eyebrow color={ink.soft}>{review.isComplete ? "That's the year" : "So far, so good"}</Eyebrow>
        </Rise>
        <Rise delay={150}>
          <Text style={{ color: ink.ink, fontSize: 30, lineHeight: 36, fontWeight: "600", letterSpacing: -0.6, marginTop: 8, marginBottom: 18 }}>
            {yearName(review)}, on one page
          </Text>
        </Rise>
        <Rise delay={300}>{children}</Rise>
      </ScrollView>
    </View>
  );
}

function ProgressBar({ state, progress, color }: { state: "done" | "now" | "todo"; progress: { value: number }; color: string }) {
  const a = useAnimatedStyle(() => ({ width: `${(state === "done" ? 1 : state === "todo" ? 0 : progress.value) * 100}%` }));
  return (
    <View style={{ flex: 1, height: 2.5, borderRadius: 2, overflow: "hidden" }}>
      <View style={{ position: "absolute", top: 0, bottom: 0, left: 0, right: 0, backgroundColor: color, opacity: 0.22 }} />
      <Animated.View style={[{ height: "100%", backgroundColor: color }, a]} />
    </View>
  );
}

function RoundButton({
  icon,
  label,
  onPress,
  glow,
  onDark,
  color,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  onPress: () => void;
  glow?: boolean;
  onDark: boolean;
  color: string;
}) {
  const base = onDark ? "255,255,255" : "0,0,0";
  return (
    <Pressable
      onPress={onPress}
      hitSlop={8}
      style={{ width: 38, height: 38, borderRadius: 19, alignItems: "center", justifyContent: "center", marginLeft: 8, backgroundColor: `rgba(${base},${glow ? 0.24 : onDark ? 0.12 : 0.06})` }}
      accessibilityRole="button"
      accessibilityLabel={label}
    >
      <Ionicons name={icon} size={19} color={color} />
    </Pressable>
  );
}
