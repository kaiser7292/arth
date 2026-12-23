import { createContext, useContext, useSyncExternalStore, type ReactNode } from "react";
import { fontFamilyFor, getAppFont, getAppFontFamily, subscribeAppFont } from "@/services/font-preference";

const FontFamilyContext = createContext<string | null>(null);

/**
 * Holds the chosen font family at the root, so changing Settings → Font redraws every screen at
 * once. One subscription here rather than one per Text.
 */
export function AppFontProvider({ children }: { children: ReactNode }) {
  const font = useSyncExternalStore(subscribeAppFont, getAppFont, getAppFont);
  return <FontFamilyContext.Provider value={fontFamilyFor(font)}>{children}</FontFamilyContext.Provider>;
}

/** The font family to draw text in. Outside the provider (tests, previews) it reads the setting. */
export function useFontFamily(): string {
  return useContext(FontFamilyContext) ?? getAppFontFamily();
}
