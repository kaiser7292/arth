
import { Text } from "@/components/ui";
import { useColorScheme } from "@/hooks/use-color-scheme";
import {
    clearAppStartTime,
    consumePendingDeepLink,
    describeBiometricType,
    getBiometricCapability,
    lockScreenShown,
    setAwaitingUnlock,
    promptUnlock,
    setHasLandedOnHome,
    type UnlockResult
} from "@/services/biometric-lock";
import Ionicons from "@expo/vector-icons/Ionicons";
import * as Haptics from "expo-haptics";
import { hrefForIncoming, takeIncoming } from "@/services/incoming-file";
import { useRouter, type Href } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Pressable, View } from "react-native";
import { useTheme } from "@/hooks/use-theme";
import { ArthLoader } from "@/components/ArthLoader";

/**
 * v15.2.0 biometric lock screen.
 *
 * Routed into from app/_layout.tsx when shouldShowLock() is true. Blocks
 * anything downstream (including tab navigator, onboarding redirect, and
 * notification deep-links) until the user authenticates.
 *
 * Auto-triggers the biometric prompt on mount so a repeat user can unlock
 * in one tap. If the user cancels, they stay here with a manual unlock
 * button. After 3 consecutive fails, surfaces a "Try again later" state
 * (but still lets them retry — we don't hard-lock the app).
 */
export default function LockScreen() {
  const router = useRouter();
  
  const theme = useTheme();
  const accentColor = theme.primary;

  const [biometricLabel, setBiometricLabel] = useState<string>("Biometric");
  const [inFlight, setInFlight] = useState(false);
  const [failCount, setFailCount] = useState(0);
  const [lastError, setLastError] = useState<string | null>(null);
  // Until the first prompt has an answer, show the Arth loader behind it, so a cold start reads
  // loader → fingerprint or face check → Home. The buttons below only appear if it's cancelled or fails.
  const [showControls, setShowControls] = useState(false);

  const attemptUnlock = useCallback(async () => {
    if (inFlight) return;
    setInFlight(true);
    setLastError(null);
    let result: UnlockResult;
    try {
      result = await promptUnlock({ promptMessage: "Unlock Arth" });
    } catch {
      // The phone's check itself failed (reading what it supports, say): show the buttons, never
      // leave the loader up with no way forward.
      result = { ok: false, reason: "error" } as UnlockResult;
    }
    setInFlight(false);

    if (result.ok) {
      await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      // Clear app start time and home screen flag to prevent cold start re-lock
      clearAppStartTime();
      setHasLandedOnHome(false);
      setAwaitingUnlock(false);
      const pendingScreen = consumePendingDeepLink();
      // A backup opened with Arth, or a screenshot or message shared to it, while locked: Home first
      // (so Back has somewhere to go), then where it opens.
      const incoming = takeIncoming();
      if (incoming) {
        router.replace("/(tabs)");
        setTimeout(() => router.push(hrefForIncoming(incoming) as Href), 250);
        return;
      }
      // Arrives from a deep link at runtime, so nothing static can describe it.
      router.replace((pendingScreen ?? "/(tabs)") as Href);
      return;
    }

    setShowControls(true);
    await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});

    if (result.reason === "no_hardware") {
      setLastError("This device doesn't support biometric authentication.");
    } else if (result.reason === "not_enrolled") {
      setLastError("No biometric or passcode is set on this device. Please set one in Settings.");
    } else if (result.reason === "cancelled") {
      // Silent — user cancelled; they can tap the button to retry.
    } else {
      setFailCount((c) => c + 1);
      setLastError("Authentication failed. Please try again.");
    }
  }, [inFlight, router]);

  // Auto-prompt on mount
  useEffect(() => {
    getBiometricCapability()
      .then((cap) => setBiometricLabel(describeBiometricType(cap.supportedTypes)))
      .catch(() => {});
    attemptUnlock();
    // If the check never answers (Android can leave it hanging when Arth goes to the background),
    // show the buttons after a while rather than the loader for ever.
    // Also lets the button start a fresh check: the stuck one would keep it disabled.
    const fallback = setTimeout(() => {
      setInFlight(false);
      setShowControls(true);
    }, 20000);
    return () => clearTimeout(fallback);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!showControls) {
    return (
      <View style={{ flex: 1 }} onLayout={() => requestAnimationFrame(() => requestAnimationFrame(lockScreenShown))}>
        <ArthLoader />
      </View>
    );
  }

  return (
    <View
      // Tells the root layout it can take the splash away: the lock screen now covers Home.
      onLayout={() => requestAnimationFrame(() => requestAnimationFrame(lockScreenShown))}
      style={{
        flex: 1,
        backgroundColor: theme.background,
        alignItems: "center",
        justifyContent: "center",
        paddingHorizontal: 32,
      }}
    >
      <View
        style={{
          width: 96,
          height: 96,
          borderRadius: 48,
          backgroundColor: accentColor + "1A",
          alignItems: "center",
          justifyContent: "center",
          marginBottom: 24,
        }}
      >
        <Ionicons name="lock-closed" size={44} color={accentColor} />
      </View>

      <Text
        style={{
          fontSize: 24,
          fontWeight: "700",
          color: theme.foreground,
          marginBottom: 8,
        }}
      >
        Arth is locked
      </Text>
      <Text
        style={{
          fontSize: 14,
          color: theme.mutedForeground,
          textAlign: "center",
          marginBottom: 32,
        }}
      >
        Use {biometricLabel} to unlock.
      </Text>

      <Pressable
        onPress={attemptUnlock}
        disabled={inFlight}
        style={({ pressed }) => ({
          backgroundColor: accentColor,
          paddingHorizontal: 32,
          paddingVertical: 14,
          borderRadius: 12,
          opacity: inFlight ? 0.6 : pressed ? 0.85 : 1,
          flexDirection: "row",
          alignItems: "center",
          gap: 10,
        })}
      >
        {inFlight ? (
          <ActivityIndicator color="#FFFFFF" size="small" />
        ) : (
          <Ionicons name="finger-print" size={20} color="#FFFFFF" />
        )}
        <Text style={{ color: "#FFFFFF", fontWeight: "600", fontSize: 16 }}>
          {inFlight ? "Authenticating..." : `Unlock with ${biometricLabel}`}
        </Text>
      </Pressable>

      {lastError && (
        <Text
          style={{
            color: theme.danger,
            fontSize: 13,
            textAlign: "center",
            marginTop: 16,
            maxWidth: 320,
          }}
        >
          {lastError}
        </Text>
      )}

      {failCount >= 3 && (
        <Text
          style={{
            color: theme.mutedForeground,
            fontSize: 12,
            textAlign: "center",
            marginTop: 24,
            maxWidth: 320,
          }}
        >
          Tip: tap Unlock again and choose "Use Passcode" to authenticate with your device PIN.
        </Text>
      )}
    </View>
  );
}
