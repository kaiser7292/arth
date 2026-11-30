/**
 * v15.2.0 — Biometric app lock.
 *
 * Gates the app behind FaceID / fingerprint / device passcode. Opt-in per
 * device via Settings → Security. Timeout configurable (Immediate / 1 /
 * 5 / 15 min / Never). Lock prefs live in MMKV — device-local only, never
 * part of backup/restore.
 *
 * Lock triggers (owned by app/_layout.tsx):
 *   1. Cold start while enabled → always locked
 *   2. App returns from background after > timeout → locked
 *   3. Manual lock from Settings → locked
 *
 * Unlock flow (app/(lock)/lock.tsx):
 *   LocalAuthentication.authenticateAsync({ fallbackLabel: 'Use Passcode' })
 *   success → markUnlocked() → router.replace('/(tabs)')
 *   fail    → stay on lock screen, allow retry
 */

import * as LocalAuthentication from "expo-local-authentication";
import { settingsStorage as storage } from "./storage";
import { setHiddenInRecents } from "../modules/arth-recents-privacy";

const KEYS = {
  LOCK_ENABLED: "biometric_lock_enabled",
  LOCK_TIMEOUT: "biometric_lock_timeout_seconds",
  LAST_UNLOCK_AT: "biometric_last_unlock_at",
  APP_START_TIME: "biometric_app_start_time",
  HOME_SCREEN_LANDED: "biometric_home_screen_landed",
  PENDING_DEEP_LINK: "biometric_pending_deep_link",
} as const;

export type LockTimeoutOption = "immediate" | "1m" | "5m" | "15m" | "never";

const TIMEOUT_SECONDS: Record<LockTimeoutOption, number> = {
  immediate: 0,
  "1m": 60,
  "5m": 300,
  "15m": 900,
  never: Number.POSITIVE_INFINITY,
};

export const LOCK_TIMEOUT_LABELS: Record<LockTimeoutOption, string> = {
  immediate: "Immediately",
  "1m": "After 1 minute",
  "5m": "After 5 minutes",
  "15m": "After 15 minutes",
  never: "Never (only on cold start)",
};

export const LOCK_TIMEOUT_OPTIONS: LockTimeoutOption[] = [
  "immediate",
  "1m",
  "5m",
  "15m",
  "never",
];

// ─── Settings getters/setters ───

export function isLockEnabled(): boolean {
  return storage.getBoolean(KEYS.LOCK_ENABLED) ?? false;
}

export function setLockEnabled(enabled: boolean): void {
  storage.set(KEYS.LOCK_ENABLED, enabled);
  if (enabled) {
    // Starting fresh — mark now so the next app-state check doesn't immediately
    // demand unlock right after the user just authenticated during enablement.
    markUnlocked();
  } else {
    storage.delete(KEYS.LAST_UNLOCK_AT);
  }
  applyRecentsPrivacy();
}

/**
 * While the app lock is on, Arth shows as a blank card in recent apps (Android 13+), so the lock
 * isn't undone by the preview of your last screen. Called on start-up and when the lock is switched.
 */
export function applyRecentsPrivacy(): void {
  setHiddenInRecents(isLockEnabled());
}

export function getLockTimeout(): LockTimeoutOption {
  const secs = storage.getNumber(KEYS.LOCK_TIMEOUT);
  if (secs === undefined) return "5m";
  for (const opt of LOCK_TIMEOUT_OPTIONS) {
    if (TIMEOUT_SECONDS[opt] === secs) return opt;
  }
  return "5m";
}

export function setLockTimeout(option: LockTimeoutOption): void {
  storage.set(KEYS.LOCK_TIMEOUT, TIMEOUT_SECONDS[option]);
}

// ─── Unlock tracking ───

export function markUnlocked(): void {
  storage.set(KEYS.LAST_UNLOCK_AT, Date.now());
}

export function getLastUnlockAt(): number | null {
  return storage.getNumber(KEYS.LAST_UNLOCK_AT) ?? null;
}

export function setAppStartTime(): void {
  storage.set(KEYS.APP_START_TIME, Date.now());
}

export function getAppStartTime(): number | null {
  return storage.getNumber(KEYS.APP_START_TIME) ?? null;
}

export function clearAppStartTime(): void {
  storage.delete(KEYS.APP_START_TIME);
}

// ─── Waiting for unlock ───
// Set from the moment a cold start decides to lock until the person has unlocked. While it is
// set, nothing behind the lock screen draws Home: the tab area shows the Arth loader instead, so
// no timing can let Home show before the fingerprint or face check.

let awaitingUnlock = false;
const awaitingListeners = new Set<() => void>();

export function isAwaitingUnlock(): boolean {
  return awaitingUnlock;
}

export function setAwaitingUnlock(value: boolean): void {
  if (awaitingUnlock === value) return;
  awaitingUnlock = value;
  for (const l of awaitingListeners) l();
}

export function subscribeAwaitingUnlock(listener: () => void): () => void {
  awaitingListeners.add(listener);
  return () => {
    awaitingListeners.delete(listener);
  };
}

let lockShownListener: (() => void) | null = null;

/** The root layout waits on this to take its cover away only once the lock screen is drawn. */
export function onLockScreenShown(listener: (() => void) | null): void {
  lockShownListener = listener;
}

/** Called by the lock screen when it has laid out. */
export function lockScreenShown(): void {
  const l = lockShownListener;
  lockShownListener = null;
  l?.();
}

export function setHasLandedOnHome(value: boolean): void {
  storage.set(KEYS.HOME_SCREEN_LANDED, value);
}

export function getHasLandedOnHome(): boolean {
  return storage.getBoolean(KEYS.HOME_SCREEN_LANDED) ?? false;
}

/**
 * Remembers a notification's deep-link target while the lock screen is
 * shown, so the unlock flow can finish the navigation the notification tap
 * started instead of just dropping it.
 */
export function setPendingDeepLink(screen: string): void {
  storage.set(KEYS.PENDING_DEEP_LINK, screen);
}

/** Returns and clears the pending deep-link target, if any. */
export function consumePendingDeepLink(): string | null {
  const screen = storage.getString(KEYS.PENDING_DEEP_LINK) ?? null;
  if (screen) storage.delete(KEYS.PENDING_DEEP_LINK);
  return screen;
}

/**
 * Should the app show the lock screen right now?
 *
 * Decision tree:
 *   1. Lock disabled           → false
 *   2. Cold start              → true (app start time > last unlock)
 *   3. No prior unlock         → true (first time ever)
 *   4. Timeout = "never"       → false (once unlocked, stays unlocked this session)
 *   5. Immediate timeout      → true after 1s grace period
 *   6. Seconds since unlock >= timeout → true
 *   7. Otherwise               → false
 */
export function shouldShowLock(now: number = Date.now()): boolean {
  if (!isLockEnabled()) return false;

  const lastUnlock = getLastUnlockAt();

  // Cold start: Arth started after the last unlock, so it always locks, whatever the timeout.
  // (Unlocking clears the start time, so this doesn't repeat within the session.) There used to be
  // a 10-second grace plus a "reached Home" check here; opening from a notification, unlocking and
  // closing Arth without passing Home let the next start skip the lock.
  const appStartTime = getAppStartTime();
  if (appStartTime && lastUnlock && appStartTime > lastUnlock) return true;

  // No prior unlock (first time ever) → lock
  if (lastUnlock === null) return true;

  const option = getLockTimeout();
  const timeoutMs = TIMEOUT_SECONDS[option] * 1000;

  // "never" timeout → only lock on cold start (handled above)
  if (!Number.isFinite(timeoutMs)) return false;

  // For "immediate", add grace period to prevent loop
  if (option === "immediate") {
    const gracePeriodMs = 1000; // 1 second grace period
    return now - lastUnlock >= gracePeriodMs;
  }

  // Other timeouts (1m, 5m, 15m)
  return now - lastUnlock >= timeoutMs;
}

// ─── Hardware capability + biometric prompt ───

export interface BiometricCapability {
  hasHardware: boolean;
  isEnrolled: boolean;
  supportedTypes: LocalAuthentication.AuthenticationType[];
}

export async function getBiometricCapability(): Promise<BiometricCapability> {
  const [hasHardware, isEnrolled, supportedTypes] = await Promise.all([
    LocalAuthentication.hasHardwareAsync(),
    LocalAuthentication.isEnrolledAsync(),
    LocalAuthentication.supportedAuthenticationTypesAsync(),
  ]);
  return { hasHardware, isEnrolled, supportedTypes };
}

export type UnlockResult =
  | { ok: true }
  | { ok: false; reason: "no_hardware" | "not_enrolled" | "cancelled" | "failed" | "error"; detail?: string };

/**
 * Prompt the user to authenticate. Used both during enablement (verify the
 * user can authenticate before turning the feature on) and during unlock.
 */
export async function promptUnlock(options?: {
  promptMessage?: string;
  allowDeviceCredentials?: boolean;
}): Promise<UnlockResult> {
  const capability = await getBiometricCapability();
  if (!capability.hasHardware) {
    return { ok: false, reason: "no_hardware" };
  }
  if (!capability.isEnrolled) {
    return { ok: false, reason: "not_enrolled" };
  }

  try {
    const result = await LocalAuthentication.authenticateAsync({
      promptMessage: options?.promptMessage ?? "Unlock Arth",
      fallbackLabel: "Use Passcode",
      disableDeviceFallback: options?.allowDeviceCredentials === false,
      cancelLabel: "Cancel",
    });
    if (result.success) {
      markUnlocked();
      return { ok: true };
    }
    if (result.error === "user_cancel" || result.error === "system_cancel") {
      return { ok: false, reason: "cancelled" };
    }
    return { ok: false, reason: "failed", detail: result.error };
  } catch (e) {
    return { ok: false, reason: "error", detail: e instanceof Error ? e.message : String(e) };
  }
}

export function describeBiometricType(types: LocalAuthentication.AuthenticationType[]): string {
  if (types.includes(LocalAuthentication.AuthenticationType.FACIAL_RECOGNITION)) {
    return "Face ID";
  }
  if (types.includes(LocalAuthentication.AuthenticationType.FINGERPRINT)) {
    return "Fingerprint";
  }
  if (types.includes(LocalAuthentication.AuthenticationType.IRIS)) {
    return "Iris";
  }
  return "Biometric";
}
