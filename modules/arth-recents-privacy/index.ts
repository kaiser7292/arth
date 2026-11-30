import { requireOptionalNativeModule } from "expo-modules-core";

const Native = requireOptionalNativeModule<{ setHidden(hidden: boolean): void }>("ArthRecentsPrivacy");

/**
 * Shows a blank card for Arth in the recent-apps view (Android 13+). No-op on iPhone, older
 * Android, and in tests.
 */
export function setHiddenInRecents(hidden: boolean): void {
  try {
    Native?.setHidden(hidden);
  } catch {
    // The preview is a nicety; never let it break the app.
  }
}
