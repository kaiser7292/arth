import React, { useState, useEffect } from 'react';
import { FONT_SIZE } from "@/constants/type-sizes";
import { ActivityIndicator, ScrollView, TextInput, View, Pressable } from 'react-native';
import { router } from 'expo-router';
import Ionicons from "@expo/vector-icons/Ionicons";

import { Card, ScreenContainer, Text } from '@/components/ui';
import { BrokerSetupGuide } from '@/components/broker/BrokerSetupGuide';
import { BrokerTermsCard } from '@/components/broker/BrokerTermsCard';
import { BrokerVaultActions } from '@/components/broker/BrokerVaultActions';
import { acceptBrokerTerms, hasAcceptedBrokerTerms } from '@/services/broker-terms';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { useTheme } from '@/hooks/use-theme';
import { useAlert } from '@/hooks/use-alert';
import { logger } from '@/utils/logger';
import { LoadingState } from "@/components/ui";
import {
  connectZebpay,
  getZebpayCredentials,
  clearZebpayCredentials,
} from '@/services/zebpay-connect';
import { useFontFamily } from "@/hooks/use-app-font";

export default function ZebpayConnectCredentialsScreen() {
  const alert = useAlert();
  const { colors } = useColorScheme();
  const theme = useTheme();
  const fontFamily = useFontFamily();

  const [apiKey, setApiKey]       = useState('');
  const [secretKey, setSecretKey] = useState('');
  const [isLoading, setIsLoading] = useState(true);
  const [isBusy, setIsBusy]       = useState(false);
  const [agreed, setAgreed] = useState(() => hasAcceptedBrokerTerms('zebpay'));
  const [hasExisting, setHasExisting] = useState(false);

  useEffect(() => {
    getZebpayCredentials()
      .then(creds => {
        if (creds) {
          setApiKey(creds.apiKey);
          setSecretKey(creds.secretKey);
          setHasExisting(true);
        }
      })
      .catch(e => logger.error('Failed to load Zebpay credentials:', e))
      .finally(() => setIsLoading(false));
  }, []);

  const handleConnect = async () => {
    if (!apiKey.trim() || !secretKey.trim()) {
      alert('Missing fields', 'Enter both API Key and Secret Key.');
      return;
    }
    if (!agreed) return;
    acceptBrokerTerms('zebpay');
    setIsBusy(true);
    try {
      await connectZebpay(apiKey.trim(), secretKey.trim());
      alert('Connected', 'Zebpay account connected successfully.');
      router.back();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      alert('Connection failed', msg || 'Could not connect. Check your API key and secret.');
    } finally {
      setIsBusy(false);
    }
  };

  const handleClear = () => {
    alert(
      'Remove credentials',
      'This will disconnect your Zebpay account.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Remove',
          style: 'destructive',
          onPress: async () => {
            try {
              await clearZebpayCredentials();
              setApiKey(''); setSecretKey(''); setHasExisting(false);
              router.back();
            } catch (e) {
              logger.error('Failed to clear Zebpay credentials:', e);
              alert('Error', 'Failed to remove credentials.');
            }
          },
        },
      ],
    );
  };

  const inputStyle = {
    color: theme.foreground,
    backgroundColor: theme.card,
    borderColor: theme.border,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: FONT_SIZE.body,
    fontFamily,
  } as const;

  if (isLoading) {
    return (
      <ScreenContainer padTop={false}>
        <LoadingState />
      </ScreenContainer>
    );
  }

  return (
    <ScreenContainer padTop={false}>
      <ScrollView
        className="flex-1"
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingBottom: 40 }}
        keyboardShouldPersistTaps="handled"
      >
        <View className="mx-4 mt-3">
          <BrokerSetupGuide broker="zebpay" connected={hasExisting} />

          <Card className="mb-3">
            <View className="mb-4">
              <Text className="text-label font-semibold text-muted-foreground uppercase tracking-wider mb-2">
                API Key
              </Text>
              <TextInput
                value={apiKey}
                onChangeText={setApiKey}
                placeholder="Your Zebpay API key"
                placeholderTextColor={theme.mutedForeground}
                autoCapitalize="none"
                autoCorrect={false}
                style={inputStyle}
              />
            </View>
            <View>
              <Text className="text-label font-semibold text-muted-foreground uppercase tracking-wider mb-2">
                Secret Key
              </Text>
              <TextInput
                value={secretKey}
                onChangeText={setSecretKey}
                placeholder="Your Zebpay secret key"
                placeholderTextColor={theme.mutedForeground}
                autoCapitalize="none"
                autoCorrect={false}
                secureTextEntry
                style={inputStyle}
              />
            </View>
          </Card>

<BrokerTermsCard broker="zebpay" agreed={agreed} onAgreedChange={setAgreed} />

          <View className="flex-row gap-3 mb-3">
            <Pressable
              onPress={handleConnect}
              disabled={isBusy || !agreed}
              className="flex-1 rounded-control p-3.5 flex-row items-center justify-center"
              style={{ backgroundColor: theme.primary, opacity: isBusy || !agreed ? 0.5 : 1 }}
            >
              {isBusy ? (
                <ActivityIndicator size="small" color="#fff" />
              ) : (
                <>
                  <Ionicons name="link-outline" size={18} color="#fff" />
                  <Text className="text-white font-semibold text-body ml-2">
                    {hasExisting ? 'Update & Reconnect' : 'Connect'}
                  </Text>
                </>
              )}
            </Pressable>

            {hasExisting ? (
              <Pressable
                onPress={handleClear}
                className="flex-1 rounded-control p-3.5 flex-row items-center justify-center"
                style={{ backgroundColor: theme.danger }}
              >
                <Ionicons name="trash-outline" size={18} color="#fff" />
                <Text className="text-white font-semibold text-body ml-2">Remove</Text>
              </Pressable>
            ) : (
              <Pressable
                onPress={() => router.back()}
                className="flex-1 rounded-control p-3.5 items-center justify-center border border-border"
                style={{ backgroundColor: theme.card }}
              >
                <Text className="text-body font-semibold text-foreground">Cancel</Text>
              </Pressable>
            )}
          </View>

          <BrokerVaultActions
            broker="zebpay"
            secrets={{ apiKey, apiSecret: secretKey }}
            onFill={(v) => {
              if (v.apiKey) setApiKey(v.apiKey);
              if (v.apiSecret) setSecretKey(v.apiSecret);
            }}
          />


        </View>
      </ScrollView>
    </ScreenContainer>
  );
}
