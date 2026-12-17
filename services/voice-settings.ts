import { settingsStorage as storage } from "./storage";

/**
 * Which speech engine listens (docs/SPEED_AND_VOICE_PROPOSAL.md §2.2 A6): Google's online
 * recogniser, or the one on the phone (works offline, needs English (India) installed for offline speech).
 * Chosen in Settings → AI → Voice; used by the Home mic and the Transactions search mic.
 */
export type VoiceEngine = "online" | "device";

export interface VoiceSettings {
  engine: VoiceEngine;
}

/**
 * Stored as JSON. Copies saved by older versions also hold `voiceIdentifier` and `speakBack`
 * from the speak-back feature (removed: Arth no longer talks); they're ignored here and
 * dropped on the next save.
 */
const KEY = "voice_input_settings";
const DEFAULT: VoiceSettings = { engine: "online" };

export function getVoiceSettings(): VoiceSettings {
  const raw = storage.getString(KEY);
  if (!raw) return { ...DEFAULT };
  try {
    const engine = (JSON.parse(raw) as { engine?: unknown } | null)?.engine;
    return { engine: engine === "device" ? "device" : "online" };
  } catch {
    return { ...DEFAULT };
  }
}

export function saveVoiceSettings(s: VoiceSettings): void {
  storage.set(KEY, JSON.stringify({ engine: s.engine }));
}
