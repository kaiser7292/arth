import { Platform } from "react-native";
import { settingsStorage } from "./storage";

/**
 * Settings → Font: which typeface Arth draws its text in. Mona Sans is the default; Inter is the
 * font Arth used until December 2026, kept for anyone who prefers it.
 *
 * Both are registered natively as one Android family each, with real 400/500/600/700 weights
 * (the expo-font block in app.json). The family names here must match those registrations.
 * iOS finds a font by the name inside the file instead ("Mona Sans", with a space; Inter is
 * "Inter" either way), so draw with fontFamilyFor(), never FONT_FAMILY directly.
 */
export type AppFont = "mona" | "inter";

const KEY = "app_font";

/** The registered family names: Android's expo-font families and the web preview's useFonts keys. */
export const FONT_FAMILY: Record<AppFont, string> = { mona: "MonaSans", inter: "Inter" };

const IOS_FAMILY: Record<AppFont, string> = { mona: "Mona Sans", inter: "Inter" };

/** The fontFamily to draw a font with on this platform. */
export function fontFamilyFor(font: AppFont): string {
  return Platform.OS === "ios" ? IOS_FAMILY[font] : FONT_FAMILY[font];
}

export const FONT_OPTIONS: { value: AppFont; label: string; note: string }[] = [
  { value: "mona", label: "Mona Sans", note: "Default" },
  { value: "inter", label: "Inter", note: "Arth's font before" },
];

export function getAppFont(): AppFont {
  return settingsStorage.getString(KEY) === "inter" ? "inter" : "mona";
}

export function getAppFontFamily(): string {
  return fontFamilyFor(getAppFont());
}

const listeners = new Set<() => void>();

/** Listen for a font change (the root provider does, so every screen redraws at once). */
export function subscribeAppFont(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function setAppFont(font: AppFont): void {
  if (font === "mona") settingsStorage.delete(KEY);
  else settingsStorage.set(KEY, font);
  listeners.forEach((l) => l());
}
