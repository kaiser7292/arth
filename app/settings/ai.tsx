import { useCallback, useRef, useState } from "react";
import { Platform, Pressable, ScrollView, View } from "react-native";
import { useRouter } from "expo-router";
import { ScreenContainer, Segmented, StatusPill, Text } from "@/components/ui";
import { FocusScope, FocusTarget } from "@/components/ui/FocusTarget";
import { Toggle } from "@/components/ui/Toggle";
import { GroupLabel, LinkRow } from "@/components/ui/LinkRow";
import { LearnMoreChip } from "@/components/ui/LearnMoreChip";
import { historyLine, useFixUndo } from "@/components/ai/useFixUndo";
import { useDataRefresh } from "@/hooks/use-data-refresh";
import { useTheme } from "@/hooks/use-theme";
import { isAiSetupPending } from "@/services/ai-share";
import { aiReadingBuilt, isAiReadingSwitchOn, setAiReadingSwitch } from "@/services/ai/ai-reading";
import { getNanoStatus, getOnDeviceReason, ON_DEVICE_MODEL_NAME, onDeviceReasonText, type NanoStatus, type OnDeviceReason } from "@/services/ai/nano";
import { countQueued, stopAiQueue } from "@/services/ai/reading-queue";
import { countAiItems, loadCatchUpAiItems } from "@/services/catch-up-ai";
import { getVoiceSettings, saveVoiceSettings, type VoiceEngine } from "@/services/voice-settings";

const STATUS: Record<NanoStatus, { label: string; tone: "success" | "warning" | "mutedForeground" }> = {
  available: { label: "Ready", tone: "success" },
  // On iPhone the person turns Apple Intelligence on in Settings, and the iPhone fetches it.
  downloadable: { label: Platform.OS === "ios" ? "Turned off" : "Needs a download", tone: "warning" },
  downloading: { label: Platform.OS === "ios" ? "Getting ready" : "Downloading", tone: "warning" },
  unavailable: { label: "Not on this phone", tone: "mutedForeground" },
};

/**
 * Settings → AI (docs/AI_HUB_PROPOSAL.md §7): the two kinds of AI, each under the name it has
 * everywhere in the app. On this phone is Gemini Nano: private and automatic, on some phones
 * only. With your AI assistant is ChatGPT, Gemini or Claude: you share a file and paste the reply
 * back. Settings only: what waits for a decision is in Catch Up, and this screen points there.
 * Voice: which speech engine the mics use, online or on this phone (it had its own Voice Input
 * page until the speak-back options went).
 */
export default function AiScreen() {
  const router = useRouter();
  const theme = useTheme();
  const built = aiReadingBuilt();
  const [status, setStatus] = useState<NanoStatus | null>(built ? null : "unavailable");
  /** iPhone: why Apple Intelligence isn't available, exactly; null on Android. */
  const [reason, setReason] = useState<OnDeviceReason | null>(null);
  const [reading, setReading] = useState(isAiReadingSwitchOn);
  const [queued, setQueued] = useState<number | null>(null);
  const [waiting, setWaiting] = useState(0);
  const [replyWaiting, setReplyWaiting] = useState(isAiSetupPending);
  const { history, undoable, undoing, undo } = useFixUndo();
  const scrollRef = useRef<ScrollView>(null);
  const [engine, setEngine] = useState<VoiceEngine>(() => getVoiceSettings().engine);

  const changeEngine = (v: VoiceEngine) => {
    setEngine(v);
    saveVoiceSettings({ engine: v });
  };

  useDataRefresh(
    useCallback(async () => {
      setReplyWaiting(isAiSetupPending());
      const [s, q, items] = await Promise.all([
        built ? getNanoStatus().catch((): NanoStatus => "unavailable") : Promise.resolve<NanoStatus>("unavailable"),
        built ? countQueued().catch(() => null) : Promise.resolve(null),
        loadCatchUpAiItems(),
      ]);
      setStatus(s);
      setQueued(q);
      setWaiting(countAiItems(items));
      // With on-device AI switched off in Arth, only a build missing the module has a reason to give.
      const r = await getOnDeviceReason();
      setReason(built || r === "not-in-build" ? r : null);
    }, [built]),
    // The on-device model downloads on the phone side, outside Arth: read its status every visit.
    { reloadOnFocus: true },
  );

  const toggleReading = (v: boolean) => {
    setReading(v);
    setAiReadingSwitch(v);
    // Off means off: don't carry on adding to Catch Up.
    if (!v) stopAiQueue();
  };

  const onPhone = status != null && status !== "unavailable";
  const meta = status ? STATUS[status] : null;
  const go = (path: string) => () => router.push(path as never);

  return (
    <ScreenContainer padTop={false}>
      <FocusScope scrollRef={scrollRef}>
      <ScrollView ref={scrollRef} showsVerticalScrollIndicator={false} contentContainerStyle={{ padding: 16, paddingBottom: 40, gap: 20 }}>
        {waiting > 0 && (
          <View className="rounded-card bg-card border border-border overflow-hidden">
            <LinkRow
              divider={false}
              icon="albums-outline"
              color={theme.primary}
              title={`${waiting} from AI waiting for you`}
              sub="In Catch Up, with your transactions"
              onPress={go("/expense/catch-up")}
            />
          </View>
        )}

        <View>
          <GroupLabel>On this phone</GroupLabel>
          <View className="rounded-card bg-card border border-border overflow-hidden">
            {status === "unavailable" ? (
              <LinkRow
                divider={false}
                icon="phone-portrait-outline"
                title={ON_DEVICE_MODEL_NAME}
                sub={
                  reason && reason !== "ready"
                    ? onDeviceReasonText(reason)
                    : `This phone doesn't have ${ON_DEVICE_MODEL_NAME}, so Arth works as before.`
                }
                right={meta ? <StatusPill label={meta.label} color={theme[meta.tone]} /> : undefined}
              />
            ) : (
              <>
                <LinkRow
                  divider={false}
                  icon="phone-portrait-outline"
                  color={theme.primary}
                  title={ON_DEVICE_MODEL_NAME}
                  sub={
                    reason && reason !== "ready" && status !== "available"
                      ? onDeviceReasonText(reason)
                      : "Private and automatic. Nothing leaves the phone."
                  }
                  right={meta ? <StatusPill label={meta.label} color={theme[meta.tone]} /> : undefined}
                  onPress={go("/settings/on-device-ai")}
                />
                <LinkRow
                  icon="chatbubbles-outline"
                  color={theme.primary}
                  title="Read messages Arth doesn't know"
                  sub={
                    !reading
                      ? "Off"
                      : queued == null
                        ? "What it finds waits in Catch Up"
                        : queued === 0
                          ? "Nothing waiting"
                          : `${queued.toLocaleString("en-IN")} waiting`
                  }
                  right={<Toggle value={reading} onValueChange={toggleReading} accessibilityLabel="Read messages Arth doesn't know with on-device AI" />}
                />
                {onPhone && reading && (
                  <LinkRow
                    icon="options-outline"
                    color={theme.primary}
                    title="What else it does"
                    sub="Categories, same-place names, formats, voice and more"
                    onPress={go("/settings/on-device-ai")}
                  />
                )}
              </>
            )}
          </View>
        </View>

        <View>
          <GroupLabel>With your AI assistant</GroupLabel>
          <View className="rounded-card bg-card border border-border overflow-hidden">
            {replyWaiting && (
              <LinkRow
                divider={false}
                icon="clipboard-outline"
                color={theme.primary}
                title="Paste your assistant's reply"
                sub="You shared a file. Copy the reply there, then tap here."
                onPress={go("/settings/ai-request?paste=1")}
              />
            )}
            <LinkRow
              divider={replyWaiting}
              icon="color-wand-outline"
              color={theme.data.series[3]}
              title="Ask your AI assistant"
              sub="Set up, tidy, budget, or fix your whole history. With Undo."
              onPress={go("/settings/ai-request")}
            />
            <LinkRow
              icon="chatbox-ellipses-outline"
              color={theme.data.series[3]}
              title="Ask about my money"
              sub="A file to chat about. Nothing comes back."
              onPress={go("/insights/export-for-ai")}
            />
          </View>
          <Text className="text-meta text-muted-foreground mt-2 px-1 leading-5">
            ChatGPT, Gemini, Claude or any chat app. What you share goes to that company&apos;s servers. Arth never sends anything by itself.
          </Text>
        </View>

        <View>
          <GroupLabel
            right={
              history.length > 0 ? (
                <Pressable onPress={go("/settings/ai-history")} hitSlop={10} accessibilityRole="button" className="mb-2.5">
                  <Text className="text-meta font-semibold" style={{ color: theme.primary }}>
                    See all
                  </Text>
                </Pressable>
              ) : undefined
            }
          >
            What AI changed
          </GroupLabel>
          <View className="rounded-card bg-card border border-border overflow-hidden">
            {history.length === 0 ? (
              <LinkRow divider={false} icon="time-outline" title="Nothing yet" sub="Fixes from your assistant show here, with Undo." />
            ) : (
              history.slice(0, 3).map((e, i) => {
                const canUndo = undoable?.id === e.id;
                return (
                  <LinkRow
                    key={e.id}
                    divider={i > 0}
                    icon={e.kind === "match" ? "swap-horizontal-outline" : "sparkles-outline"}
                    color={e.undoneAt ? undefined : theme.primary}
                    title={e.title}
                    sub={historyLine(e, canUndo)}
                    right={
                      canUndo ? (
                        <Pressable onPress={() => void undo()} hitSlop={8} disabled={undoing} accessibilityRole="button" accessibilityLabel={`Undo ${e.title}`}>
                          <Text className="text-body font-semibold" style={{ color: theme.primary }}>
                            {undoing ? "Undoing…" : "Undo"}
                          </Text>
                        </Pressable>
                      ) : undefined
                    }
                    onPress={go("/settings/ai-history")}
                  />
                );
              })
            )}
          </View>
        </View>

        <FocusTarget id="voice">
          <View>
            <GroupLabel>Voice</GroupLabel>
            <View className="rounded-card bg-card border border-border p-4">
              <Text className="text-body font-semibold text-foreground mb-2">Listening</Text>
              <Segmented
                value={engine}
                options={[
                  { value: "online", label: "Online" },
                  { value: "device", label: "On this phone" },
                ]}
                onChange={changeEngine}
              />
              <Text className="text-label text-muted-foreground mt-2 leading-5">
                {engine === "online"
                  ? "Google's online speech: usually the most accurate. Needs a connection."
                  : "Speech on the phone: works offline and nothing leaves the phone. Needs English (India) installed for offline speech in the phone's settings."}
              </Text>
            </View>
            <Text className="text-meta text-muted-foreground mt-2 px-1 leading-5">
              For the mic on Home and in Transactions search.
            </Text>
          </View>
        </FocusTarget>

        <View className="items-start">
          <LearnMoreChip contextKey="ai" label="How AI works in Arth" />
        </View>
      </ScrollView>
      </FocusScope>
    </ScreenContainer>
  );
}
