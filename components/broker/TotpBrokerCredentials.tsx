import React, { useEffect, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, TextInput, View } from "react-native";
import { router } from "expo-router";
import Ionicons from "@expo/vector-icons/Ionicons";

import { FONT_SIZE } from "@/constants/type-sizes";
import { Card, LoadingState, ScreenContainer, Text } from "@/components/ui";
import { BrokerSetupGuide } from "@/components/broker/BrokerSetupGuide";
import { BrokerTermsCard } from "@/components/broker/BrokerTermsCard";
import { BrokerVaultActions } from "@/components/broker/BrokerVaultActions";
import { acceptBrokerTerms, hasAcceptedBrokerTerms } from "@/services/broker-terms";
import { isValidTotpSecret } from "@/utils/totp";
import { useTheme } from "@/hooks/use-theme";
import { useAlert } from "@/hooks/use-alert";
import { logger } from "@/utils/logger";
import { useFontFamily } from "@/hooks/use-app-font";

/**
 * The details screen for a broker that logs in with an ID or key, a PIN and a TOTP secret (Upstox,
 * Dhan). The first field is the API key (Upstox) or client ID (Dhan); Vault actions map it to match.
 */
export interface TotpCredentialsConfig {
  broker: "upstox" | "dhan";
  name: string;
  idField: { label: string; placeholder: string; hint: string; vaultAs: "apiKey" | "clientId" };
  pinHint: string;
  /** Upstox's PIN is exactly 6 digits; Dhan only says numeric. */
  pinDigits?: number;
  load: () => Promise<{ id: string; pin: string; totpSecret: string } | null>;
  connect: (id: string, pin: string, totpSecret: string) => Promise<void>;
  clear: () => Promise<void>;
}

function Field({ label, value, onChange, placeholder, hint, secure, numeric }: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  hint?: string;
  secure?: boolean;
  numeric?: boolean;
}) {
  const theme = useTheme();
  const fontFamily = useFontFamily();
  return (
    <View className="mb-4">
      <Text className="text-label font-semibold text-muted-foreground uppercase tracking-wider mb-2">{label}</Text>
      <TextInput
        value={value}
        onChangeText={onChange}
        placeholder={placeholder}
        placeholderTextColor={theme.mutedForeground}
        autoCapitalize="none"
        autoCorrect={false}
        secureTextEntry={secure}
        keyboardType={numeric ? "number-pad" : "default"}
        accessibilityLabel={label}
        style={{
          color: theme.foreground,
          backgroundColor: theme.card,
          borderColor: theme.border,
          borderWidth: 1,
          borderRadius: 8,
          paddingHorizontal: 12,
          paddingVertical: 10,
          fontSize: FONT_SIZE.body,
          fontFamily,
        }}
      />
      {hint ? <Text className="text-label text-muted-foreground mt-1.5">{hint}</Text> : null}
    </View>
  );
}

export function TotpBrokerCredentials({ config }: { config: TotpCredentialsConfig }) {
  const alert = useAlert();
  const theme = useTheme();
  const [id, setId] = useState("");
  const [pin, setPin] = useState("");
  const [totpSecret, setTotpSecret] = useState("");
  const [hadSaved, setHadSaved] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [agreed, setAgreed] = useState(() => hasAcceptedBrokerTerms(config.broker));

  useEffect(() => {
    config
      .load()
      .then((c) => {
        if (!c) return;
        setId(c.id);
        setPin(c.pin);
        setTotpSecret(c.totpSecret);
        setHadSaved(true);
      })
      .catch((e) => logger.error(`Error loading ${config.broker} details:`, e))
      .finally(() => setIsLoading(false));
  }, [config]);

  const handleConnect = async () => {
    const pinClean = pin.trim();
    if (!id.trim() || !pinClean || !totpSecret.trim()) {
      alert("Missing details", "Fill in all three fields before connecting.");
      return;
    }
    if (!/^\d+$/.test(pinClean) || (config.pinDigits != null && pinClean.length !== config.pinDigits)) {
      alert("Check the PIN", config.pinDigits ? `Your ${config.name} PIN is ${config.pinDigits} digits.` : `Your ${config.name} PIN is digits only.`);
      return;
    }
    if (!isValidTotpSecret(totpSecret)) {
      alert("Check the TOTP secret", "Paste the long text key shown with the QR code, not a 6-digit code.");
      return;
    }
    if (!agreed) return;
    acceptBrokerTerms(config.broker);
    setIsSaving(true);
    try {
      await config.connect(id, pinClean, totpSecret);
      alert("Connected", `${config.name} is connected. Tap Sync to bring in your holdings.`);
      router.back();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      alert("Couldn't connect", msg || `${config.name} didn't accept these details. Check them and try again.`);
    } finally {
      setIsSaving(false);
    }
  };

  const handleClear = () => {
    alert("Remove details", `This disconnects ${config.name} and removes the saved details from this phone.`, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Remove",
        style: "destructive",
        onPress: async () => {
          try {
            await config.clear();
            router.back();
          } catch (e) {
            logger.error(`Failed to clear ${config.broker} details:`, e);
            alert("Couldn't remove", "Try again.");
          }
        },
      },
    ]);
  };

  if (isLoading) {
    return (
      <ScreenContainer padTop={false}>
        <LoadingState />
      </ScreenContainer>
    );
  }

  const vaultSecrets = config.idField.vaultAs === "apiKey" ? { apiKey: id, password: pin, totpSecret } : { clientId: id, password: pin, totpSecret };

  return (
    <ScreenContainer padTop={false}>
      <ScrollView className="flex-1" showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
        <View className="mx-4 mt-3">
          <BrokerSetupGuide broker={config.broker} connected={hadSaved} />

          <Card className="mb-3">
            <Field label={config.idField.label} value={id} onChange={setId} placeholder={config.idField.placeholder} hint={config.idField.hint} />
            <Field label="PIN" value={pin} onChange={setPin} placeholder={`Your ${config.name} PIN`} hint={config.pinHint} secure numeric />
            <Field
              label="TOTP secret"
              value={totpSecret}
              onChange={setTotpSecret}
              placeholder="Long text key, letters and numbers"
              hint="The text key shown with the QR code when you turned on TOTP. Arth makes the 6-digit code from it."
              secure
            />
          </Card>

          <BrokerTermsCard broker={config.broker} agreed={agreed} onAgreedChange={setAgreed} />

          <View className="flex-row gap-3 mb-3">
            <Pressable
              onPress={handleConnect}
              disabled={isSaving || !agreed}
              className="flex-1 rounded-control p-3.5 flex-row items-center justify-center"
              style={{ backgroundColor: theme.primary, opacity: isSaving || !agreed ? 0.5 : 1 }}
              accessibilityRole="button"
            >
              {isSaving ? (
                <ActivityIndicator size="small" color={theme.primaryForeground} />
              ) : (
                <>
                  <Ionicons name="link-outline" size={18} color={theme.primaryForeground} />
                  <Text className="text-primary-foreground font-semibold text-body ml-2">Connect</Text>
                </>
              )}
            </Pressable>
            {hadSaved ? (
              <Pressable
                onPress={handleClear}
                className="flex-1 rounded-control p-3.5 flex-row items-center justify-center"
                style={{ backgroundColor: theme.danger }}
                accessibilityRole="button"
              >
                <Ionicons name="trash-outline" size={18} color="#fff" />
                <Text className="text-white font-semibold text-body ml-2">Remove</Text>
              </Pressable>
            ) : (
              <Pressable
                onPress={() => router.back()}
                className="flex-1 rounded-control p-3.5 items-center justify-center border border-border"
                style={{ backgroundColor: theme.card }}
                accessibilityRole="button"
              >
                <Text className="text-body font-semibold text-foreground">Cancel</Text>
              </Pressable>
            )}
          </View>

          <BrokerVaultActions
            broker={config.broker}
            secrets={vaultSecrets}
            onFill={(v) => {
              const fromVault = config.idField.vaultAs === "apiKey" ? v.apiKey : v.clientId;
              if (fromVault) setId(fromVault);
              if (v.password) setPin(v.password);
              if (v.totpSecret) setTotpSecret(v.totpSecret);
            }}
          />
        </View>
      </ScrollView>
    </ScreenContainer>
  );
}
