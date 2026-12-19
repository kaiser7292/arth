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
import { Eyebrow, INKS, isDark, Rise, type Ink } from "@/components/year-review/paper/Paper";
import { EmptyMonthPage, MonthShareCard, monthPages, monthTitle } from "@/components/month-story/paper/MonthPages";
import { useDataRefresh } from "@/hooks/use-data-refresh";
import { useAlert } from "@/hooks/use-alert";
import { savedHeadline } from "@/services/ai/tasks/month-note";
import { loadMonthStory, monthLong, monthShareLines, plainHeadline, prevYm, storyFacts, ymOf, type MonthStory } from "@/services/month-story";
import { isAmountsHidden } from "@/services/privacy-mode";
import { shareFile } from "@/services/share-file";
import { settingsStorage } from "@/services/storage";
import { formatAmount } from "@/utils/format";
import { logger } from "@/utils/logger";

/** How long each page plays before moving on. */
const SLIDE_MS = 6500;
/** The same switch and the same music as Year in Review: one choice for both stories. */
const MUSIC_KEY = "year_review_music";
const MUSIC = require("../../assets/audio/year-review-loop.wav");

/** A month from the link, or last month. Never a month still to come. */
function startMonth(param: string | undefined): string {
  const now = ymOf(new Date());
  return param && /^\d{4}-(0[1-9]|1[0-2])$/.test(param) && param <= now ? param : prevYm(now);
}

/**
 * A month told as a story, in Year in Review's paper look (app/insights/year-review.tsx): a cover
 * drawn from the month's own days, then money, where it went, habits and what moved, each page
 * left out when it has nothing to say, and a poster to share at the end. Tap right for the next
 * page, left for the one before, hold to pause. Opened from the "Your month" card on Insights.
 */
export default function MonthStoryScreen() {
  const alert = useAlert();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ month?: string }>();
  const [month, setMonth] = useState(() => startMonth(params.month));
  const [story, setStory] = useState<MonthStory | null>(null);
  const [headline, setHeadline] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const loadSeq = useRef(0);
  const [page, setPage] = useState(0);
  /** Bumped on every arrival so a page's motion replays, even on the same index. */
  const [visit, setVisit] = useState(0);
  const [paused, setPaused] = useState(false);
  const [hideAmounts, setHideAmounts] = useState(true);
  const [sharing, setSharing] = useState(false);
  const shareRef = useRef<View>(null);

  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    setFailed(false);
    try {
      const s = await loadMonthStory(month);
      if (seq !== loadSeq.current) return;
      // The AI headline only when amounts show (it carries numbers) and it was written for these facts.
      const ai = !isAmountsHidden() && s.payments > 0 ? (await savedHeadline(month, storyFacts(s)).catch(() => undefined))?.headline ?? null : null;
      if (seq !== loadSeq.current) return;
      setStory(s);
      setHeadline(ai ?? plainHeadline(s));
    } catch {
      if (seq === loadSeq.current) setFailed(true);
    }
  }, [month]);
  useDataRefresh(load);

  const slides = useMemo(() => {
    if (!story || story.payments === 0) return [];
    return [...monthPages(story, headline ?? plainHeadline(story)), { key: "wrap", ink: INKS.cover as Ink, node: null }];
  }, [story, headline]);
  const last = slides.length - 1;
  const onWrap = slides.length > 0 && page >= last;
  const shareLines = useMemo(() => (story ? monthShareLines(story, hideAmounts, formatAmount) : []), [story, hideAmounts]);

  // ── Playback ──
  const progress = useSharedValue(0);
  const goTo = useCallback(
    (i: number) => {
      if (slides.length === 0) return;
      setPage(Math.max(0, Math.min(last, i)));
      setVisit((v) => v + 1);
      setPaused(false);
      Haptics.selectionAsync().catch(() => {});
    },
    [last, slides.length],
  );
  const advance = useCallback(() => goTo(page + 1), [goTo, page]);
  const run = useCallback(
    (from: number) => {
      if (onWrap) {
        progress.value = 1;
        return;
      }
      progress.value = from;
      progress.value = withTiming(1, { duration: (1 - from) * SLIDE_MS, easing: Easing.linear }, (done) => {
        if (done) runOnJS(advance)();
      });
    },
    [onWrap, progress, advance],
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
    setSharing(true);
    try {
      const uri = await captureRef(shareRef, { format: "png", quality: 1, result: "tmpfile" });
      if (await Sharing.isAvailableAsync()) await shareFile(uri, { mimeType: "image/png", dialogTitle: "Share your month" });
    } catch (e) {
      logger.warn("Month story image share failed:", e);
      alert("Couldn't share", "Something went wrong making the image.");
    } finally {
      setSharing(false);
    }
  };

  const pick = (m: string) => {
    if (m === month) return;
    setMonth(m);
    setStory(null);
    setPage(0);
    setVisit((v) => v + 1);
  };
  const close = () => (router.canGoBack() ? router.back() : router.replace("/"));
  const thisMonth = ymOf(new Date());
  const choices = [prevYm(thisMonth), thisMonth];

  const current = slides[Math.min(page, Math.max(0, last))];
  const ink: Ink = current?.ink ?? INKS.cover;
  const dark = isDark(ink);
  const mark = dark ? "#FFFFFF" : ink.ink;

  // ── Top bar: progress, month, music, close. Light marks on dark pages, ink on paper. ──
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
          {(choices.includes(month) ? choices : [month, ...choices]).map((m) => {
            const active = m === month;
            return (
              <Pressable
                key={m}
                onPress={() => pick(m)}
                style={{ paddingHorizontal: 12, paddingVertical: 6, borderRadius: 999, backgroundColor: active ? mark : dark ? "rgba(255,255,255,0.12)" : "rgba(0,0,0,0.06)" }}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
              >
                <Text style={{ color: active ? ink.bg : mark, fontSize: 12, fontWeight: "700" }}>{m === thisMonth ? `${monthLong(m)} so far` : monthLong(m)}</Text>
              </Pressable>
            );
          })}
        </ScrollView>
        <RoundButton icon={musicOn ? "volume-high" : "volume-mute"} label={musicOn ? "Turn music off" : "Turn music on"} onPress={toggleMusic} glow={!musicOn && page === 0} onDark={dark} color={mark} />
        <RoundButton icon="close" label="Close" onPress={close} onDark={dark} color={mark} />
      </View>
    </View>
  );

  if (failed || !story) {
    return (
      <Backdrop>
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: 32 }}>
          {failed ? (
            <>
              <Text style={{ color: INKS.cover.ink, fontSize: 18, fontWeight: "600", textAlign: "center" }}>{"Couldn't put your month together"}</Text>
              <View style={{ marginTop: 16, width: 160 }}>
                <Button title="Try again" onPress={() => void load()} />
              </View>
            </>
          ) : (
            <>
              <ActivityIndicator color={INKS.cover.accent} size="large" />
              <Text style={{ color: INKS.cover.soft, marginTop: 14, fontSize: 15 }}>Putting your month together…</Text>
            </>
          )}
        </View>
        {topBar}
      </Backdrop>
    );
  }

  if (slides.length === 0) {
    return (
      <Backdrop>
        <EmptyMonthPage s={story} />
        {topBar}
      </Backdrop>
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: ink.bg }}>
      <StatusBar barStyle={dark ? "light-content" : "dark-content"} />
      <View key={`${month}-${current.key}-${visit}`} style={{ flex: 1 }}>
        {current.key === "wrap" ? (
          <WrapPage s={story}>
            <MonthShareCard ref={shareRef} s={story} lines={shareLines} />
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
                  <Button title="Watch again" variant="outline" onPress={() => goTo(0)} />
                </View>
                <View style={{ flex: 1 }}>
                  <Button title="Share image" onPress={shareImage} loading={sharing} disabled={sharing} />
                </View>
              </View>
            </Rise>
          </WrapPage>
        ) : (
          current.node
        )}
      </View>

      {/* Left third goes back, the rest forward; hold to pause. On the share page only a thin left
          edge is a zone, so its buttons stay tappable. */}
      <View pointerEvents="box-none" style={{ position: "absolute", top: insets.top + 64, bottom: 0, left: 0, right: 0, flexDirection: "row" }}>
        <Pressable
          style={{ width: onWrap ? 28 : "33%" }}
          onPress={() => goTo(page - 1)}
          onLongPress={() => setPaused(true)}
          onPressOut={() => setPaused(false)}
          delayLongPress={220}
          accessibilityRole="button"
          accessibilityLabel="Previous page"
        />
        {!onWrap && (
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

/** The last page: the month on one page, to share. */
function WrapPage({ s, children }: { s: MonthStory; children: React.ReactNode }) {
  const insets = useSafeAreaInsets();
  const ink = INKS.cover;
  return (
    <View style={{ flex: 1, backgroundColor: ink.bg }}>
      <ScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingTop: insets.top + 92, paddingBottom: insets.bottom + 28 }}>
        <Rise>
          <Eyebrow color={ink.soft}>{s.isCurrent ? "So far, so good" : "That's the month"}</Eyebrow>
        </Rise>
        <Rise delay={150}>
          <Text style={{ color: ink.ink, fontSize: 30, lineHeight: 36, fontWeight: "600", letterSpacing: -0.6, marginTop: 8, marginBottom: 18 }}>{monthTitle(s)}, on one page</Text>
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
