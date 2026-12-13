import { useCallback, useEffect, useRef, useState } from "react";
import { Text } from "@/components/ui";
import { View, Pressable, Switch, ScrollView, ActivityIndicator } from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import { useRouter } from "expo-router";
import { ScreenContainer } from "@/components/ui/ScreenContainer";
import { Card } from "@/components/ui/Card";
import { useColorScheme } from "@/hooks/use-color-scheme";
import {
  isLockEnabled,
  setLockEnabled,
  getLockTimeout,
  setLockTimeout,
  promptUnlock,
  getBiometricCapability,
  describeBiometricType,
  LOCK_TIMEOUT_OPTIONS,
  LOCK_TIMEOUT_LABELS,
  type LockTimeoutOption,
} from "@/services/biometric-lock";
import { useAlert } from "@/hooks/use-alert";
import { useTheme } from "@/hooks/use-theme";
import { FocusScope, FocusTarget } from "@/components/ui/FocusTarget";

export default function SecuritySettingsScreen() {
  const scrollRef = useRef<ScrollView>(null);
  
  const theme = useTheme();
  const accentColor = theme.primary;
  const router = useRouter();
  const alert = useAlert();

  const [enabled, setEnabled] = useState(isLockEnabled());
  const [timeout, setTimeoutState] = useState<LockTimeoutOption>(getLockTimeout());
  const [biometricLabel, setBiometricLabel] = useState("Biometric");
  const [hasHardware, setHasHardware] = useState(true);
  const [isEnrolled, setIsEnrolled] = useState(true);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    getBiometricCapability().then((cap) => {
      setHasHardware(cap.hasHardware);
      setIsEnrolled(cap.isEnrolled);
      setBiometricLabel(describeBiometricType(cap.supportedTypes));
    });
  }, []);

  const onToggle = useCallback(
    async (next: boolean) => {
      if (busy) return;
      setBusy(true);
      try {
        if (next) {
          // Verify the user can actually authenticate before turning on.
          const result = await promptUnlock({
            promptMessage: "Confirm to enable app lock",
            allowDeviceCredentials: true,
          });
          if (!result.ok) {
            if (result.reason === "no_hardware") {
              alert("Not supported", "Your device doesn't support biometric authentication.");
            } else if (result.reason === "not_enrolled") {
              alert(
                "No biometric set up",
                "Please set up fingerprint, Face ID, or a device passcode in your phone's Settings first.",
              );
            } else if (result.reason !== "cancelled") {
              alert("Authentication failed", "Please try again.");
            }
            return;
          }
          setLockEnabled(true);
          setEnabled(true);
        } else {
          // Require authentication BEFORE disabling so an attacker can't just
          // toggle it off from within an unlocked session.
          const result = await promptUnlock({
            promptMessage: "Confirm to disable app lock",
            allowDeviceCredentials: true,
          });
          if (!result.ok) {
            if (result.reason !== "cancelled") {
              alert("Authentication failed", "App lock remains enabled.");
            }
            return;
          }
          setLockEnabled(false);
          setEnabled(false);
        }
      } finally {
        setBusy(false);
      }
    },
    [busy, alert],
  );

  const onSelectTimeout = useCallback((opt: LockTimeoutOption) => {
    setLockTimeout(opt);
    setTimeoutState(opt);
  }, []);

  const onLockNow = useCallback(() => {
    alert("Lock Arth now?", "You'll need to unlock with biometric to continue.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Lock",
        style: "destructive",
        onPress: () => {
          router.replace("/(lock)/lock");
        },
      },
    ]);
  }, [alert, router]);

  const canEnable = hasHardware && isEnrolled;

  return (
    <ScreenContainer padTop={false}>
      <FocusScope scrollRef={scrollRef}>
      <ScrollView ref={scrollRef} className="flex-1" showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: 40 }}>
        <View className="px-4 py-4">
          <FocusTarget id="app-lock" also={enabled ? undefined : ["lock-when"]}>
            <Card className="mb-4">
              <View className="flex-row items-center py-3">
                <View className="w-10 h-10 rounded-control items-center justify-center" style={{ backgroundColor: theme.alpha("primary", 0.1) }}>
                  <Ionicons name="finger-print-outline" size={20} color={accentColor} />
                </View>
                <View className="flex-1 ml-3">
                  <Text className="text-body text-foreground font-semibold">
                    App lock
                  </Text>
                  <Text className="text-label text-faint-foreground mt-0.5">
                    {canEnable
                      ? `Use ${biometricLabel} to unlock Arth`
                      : !hasHardware
                      ? "This device has no biometric hardware"
                      : "Set up biometric or passcode on your device first"}
                  </Text>
                </View>
                {busy ? (
                  <ActivityIndicator size="small" color={accentColor} />
                ) : (
                  <Switch
                    value={enabled}
                    onValueChange={onToggle}
                    disabled={!canEnable && !enabled}
                    trackColor={{ false: theme.border, true: accentColor }}
                  />
                )}
              </View>
            </Card>
          </FocusTarget>

          {enabled && (
            <>
              <FocusTarget id="lock-when">
                <Card title="Lock when you leave Arth" className="mb-4">
                  {LOCK_TIMEOUT_OPTIONS.map((opt) => (
                    <Pressable
                      key={opt}
                      onPress={() => onSelectTimeout(opt)}
                      className="flex-row items-center py-3 border-b border-border last:border-b-0"
                      accessibilityRole="radio"
                      accessibilityState={{ selected: timeout === opt }}
                    >
                      <Ionicons name={timeout === opt ? "radio-button-on" : "radio-button-off"} size={20} color={timeout === opt ? accentColor : theme.mutedForeground} style={{ marginRight: 12 }} />
                      <View className="flex-1">
                        <Text className="text-body text-foreground">
                          {LOCK_TIMEOUT_LABELS[opt]}
                        </Text>
                      </View>
                    </Pressable>
                  ))}
                  <Text className="text-label text-faint-foreground mt-3">
                    "Never" means Arth only locks on cold start (after closing the app completely).
                    Any other option also locks when the app is backgrounded for that long.
                  </Text>
                </Card>
              </FocusTarget>

              <Card className="mb-4">
                <Pressable onPress={onLockNow} className="flex-row items-center py-3">
                  <Ionicons name="log-out-outline" size={20} color={theme.foreground} />
                  <View className="flex-1 ml-3">
                    <Text className="text-body text-foreground font-semibold">
                      Lock now
                    </Text>
                    <Text className="text-label text-faint-foreground mt-0.5">
                      Immediately lock Arth
                    </Text>
                  </View>
                  <Ionicons name="chevron-forward" size={18} color={theme.mutedForeground} />
                </Pressable>
              </Card>
            </>
          )}

          <Text className="text-label text-faint-foreground px-2">
            App lock preferences are stored on this device only. Uninstalling Arth or restoring from
            a backup on another device will start with the lock off - you can turn it on again from
            this screen.
          </Text>
        </View>
      </ScrollView>
      </FocusScope>
    </ScreenContainer>
  );
}
