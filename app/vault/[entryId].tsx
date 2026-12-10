import Ionicons from "@expo/vector-icons/Ionicons";

import * as Clipboard from "expo-clipboard";
import { Stack, useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { HeaderPill } from "@/components/ui/LinkRow";
import { getAccountById } from "@/services/financial-account";
import { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { Card, ScreenContainer, Text } from "@/components/ui";
import { useAlert } from "@/hooks/use-alert";
import { useColorScheme } from "@/hooks/use-color-scheme";
import {
  LOGIN_METHOD_LABELS,
  VAULT_CATEGORY_ICONS,
  VAULT_CATEGORY_LABELS,
  VaultEntry,
  decryptCustomFields,
  decryptField,
  deleteVaultEntry,
  getVaultEntry,
} from "@/services/vault";
import { useTheme } from "@/hooks/use-theme";
import { normalizeCustomFields } from "@/services/broker-vault";
import { generateTOTP, totpSecondsRemaining } from "@/utils/totp";
import { LoadingState } from "@/components/ui";

const CLIPBOARD_TTL_MS = 30_000;

export default function VaultEntryScreen() {
  const { entryId } = useLocalSearchParams<{ entryId: string }>();
  const router = useRouter();
  const alert = useAlert();
  const { colors } = useColorScheme();
  const theme = useTheme();

  const [entry, setEntry] = useState<VaultEntry | null>(null);
  const [loading, setLoading] = useState(true);
  const [password, setPassword] = useState<string | null>(null);
  const [pin, setPinVal] = useState<string | null>(null);
  const [showPassword, setShowPassword] = useState(false);
  const [showPin, setShowPin] = useState(false);
  const [showCardNumber, setShowCardNumber] = useState(false);
  const [showCvv, setShowCvv] = useState(false);
  const [showSecondaryPassword, setShowSecondaryPassword] = useState(false);
  const [showMpin, setShowMpin] = useState(false);
  const [showTpin, setShowTpin] = useState(false);
  const [showStatementPwd, setShowStatementPwd] = useState(false);
  const [customFields, setCustomFields] = useState<Record<string, string>>({});
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [clipboardSecsLeft, setClipboardSecsLeft] = useState(0);
  /** The account this entry is linked to, for "Linked to account …" under the name. */
  const [linkedName, setLinkedName] = useState<string | null>(null);
  const linkedId = entry?.linked_account_id ?? null;
  useEffect(() => {
    if (!linkedId) {
      setLinkedName(null);
      return;
    }
    let live = true;
    getAccountById(linkedId)
      .then((a) => live && setLinkedName(a ? a.account_label ?? `${a.bank_name} ··${a.account_identifier}` : null))
      .catch(() => live && setLinkedName(null));
    return () => {
      live = false;
    };
  }, [linkedId]);
  const countdownRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const load = useCallback(async () => {
    if (!entryId) return;
    try {
      const e = await getVaultEntry(entryId);
      setEntry(e);
      // Reloads on return from Edit, so a removed secret has to clear here too.
      setPassword(e?.password_enc ? await decryptField(e.password_enc) : null);
      setPinVal(e?.pin_enc ? await decryptField(e.pin_enc) : null);
      setCustomFields(e?.custom_fields ? normalizeCustomFields(await decryptCustomFields(e.custom_fields)) : {});
    } finally {
      setLoading(false);
    }
  }, [entryId]);

  useFocusEffect(useCallback(() => { load(); }, [load]));

  const startClipboardCountdown = useCallback(() => {
    if (countdownRef.current) clearInterval(countdownRef.current);
    setClipboardSecsLeft(30);
    const start = Date.now();
    countdownRef.current = setInterval(() => {
      const elapsed = Date.now() - start;
      const left = Math.ceil((CLIPBOARD_TTL_MS - elapsed) / 1000);
      if (left <= 0) {
        clearInterval(countdownRef.current!);
        countdownRef.current = null;
        Clipboard.setStringAsync("");
        setCopiedField(null);
        setClipboardSecsLeft(0);
      } else {
        setClipboardSecsLeft(left);
      }
    }, 500);
  }, []);

  const handleCopy = useCallback(async (label: string, value: string) => {
    await Clipboard.setStringAsync(value);
    setCopiedField(label);
    startClipboardCountdown();
  }, [startClipboardCountdown]);

  const handleDelete = useCallback(() => {
    if (!entry) return;
    alert(
      "Delete entry",
      `Delete "${entry.title}" from your vault? This cannot be undone.`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete",
          style: "destructive",
          onPress: async () => {
            await deleteVaultEntry(entry.id);
            router.back();
          },
        },
      ],
    );
  }, [entry, alert, router]);

  if (loading) {
    return (
      <ScreenContainer padTop={false}>
        <LoadingState />
      </ScreenContainer>
    );
  }

  if (!entry) {
    return (
      <ScreenContainer padTop={false}>
        <View className="flex-1 items-center justify-center">
          <Text className="text-muted-foreground">Entry not found.</Text>
        </View>
      </ScreenContainer>
    );
  }

  const isCard = entry.category === "card";
  const isUpi = entry.category === "upi";
  const showUsername = !isCard && !isUpi && entry.login_method === "password";
  const showEmail = !isCard && !isUpi && ["email_password", "google", "apple"].includes(entry.login_method);
  const showPhone = !isCard && !isUpi && entry.login_method === "phone_otp";
  const showPasswordField = !isCard && !isUpi && ["password", "email_password"].includes(entry.login_method);
  const showPinField = !isCard && !isUpi && entry.login_method === "pin";

  return (
    <ScreenContainer padTop={false}>
      {/* Clipboard banner */}
      {copiedField && (
        <View
          className="mx-4 mt-3 px-4 py-2.5 rounded-card flex-row items-center justify-between"
          style={{ backgroundColor: theme.alpha("primary", 0.13) }}
        >
          <Text className="text-body font-medium" style={{ color: theme.primary }}>
            {copiedField} copied — clears in {clipboardSecsLeft}s
          </Text>
          <Pressable
            onPress={() => {
              if (countdownRef.current) clearInterval(countdownRef.current);
              Clipboard.setStringAsync("");
              setCopiedField(null);
            }}
            hitSlop={8}
          >
            <Ionicons name="close" size={16} color={theme.primary} />
          </Pressable>
        </View>
      )}

      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40 }}>
        {/* Hero: what it is and which account it belongs to (board "Vault entry"). Edit is in the header. */}
        <Stack.Screen
          options={{
            headerRight: () => (
              <HeaderPill label="Edit" icon="pencil-outline" onPress={() => router.push({ pathname: "/vault/add", params: { id: entry.id } })} accessibilityLabel={`Edit ${entry.title}`} />
            ),
          }}
        />
        <View className="items-center mb-4" style={{ gap: 6 }}>
          <View className="items-center justify-center" style={{ width: 56, height: 56, borderRadius: 18, backgroundColor: theme.alpha("primary", 0.12) }}>
            <Ionicons name={VAULT_CATEGORY_ICONS[entry.category as keyof typeof VAULT_CATEGORY_ICONS] as any} size={26} color={theme.primary} />
          </View>
          <Text className="text-title font-bold text-foreground text-center">{entry.title}</Text>
          <Text className="text-meta text-muted-foreground text-center">
            {linkedName ? `Linked to account ${linkedName}` : `${VAULT_CATEGORY_LABELS[entry.category as keyof typeof VAULT_CATEGORY_LABELS]} · ${LOGIN_METHOD_LABELS[entry.login_method as keyof typeof LOGIN_METHOD_LABELS]}`}
          </Text>
        </View>

        {/* Card-specific fields */}
        {isCard && customFields.card_holder && (
          <FieldRow
            label="Cardholder Name"
            value={customFields.card_holder}
            onCopy={() => handleCopy("Cardholder Name", customFields.card_holder)}
            copied={copiedField === "Cardholder Name"}
          />
        )}
        {isCard && customFields.card_number && (
          <SecretRow
            label="Card Number"
            value={formatCardNumber(customFields.card_number)}
            show={showCardNumber}
            onToggle={() => setShowCardNumber((p) => !p)}
            onCopy={() => handleCopy("Card Number", cardDigits(customFields.card_number))}
            copied={copiedField === "Card Number"}
            colors={colors}
          />
        )}
        {isCard && customFields.expiry && (
          <FieldRow
            label="Expiry"
            value={customFields.expiry}
            onCopy={() => handleCopy("Expiry", customFields.expiry)}
            copied={copiedField === "Expiry"}
          />
        )}
        {isCard && customFields.cvv && (
          <SecretRow
            label="CVV"
            value={customFields.cvv}
            show={showCvv}
            onToggle={() => setShowCvv((p) => !p)}
            onCopy={() => handleCopy("CVV", customFields.cvv)}
            copied={copiedField === "CVV"}
            colors={colors}
          />
        )}
        {isCard && pin && (
          <SecretRow
            label="ATM / Card PIN"
            value={pin}
            show={showPin}
            onToggle={() => setShowPin((p) => !p)}
            onCopy={() => handleCopy("PIN", pin)}
            copied={copiedField === "PIN"}
            colors={colors}
          />
        )}
        {isCard && customFields.statement_password && (
          <SecretRow
            label="Statement PDF Password"
            value={customFields.statement_password}
            show={showStatementPwd}
            onToggle={() => setShowStatementPwd((p) => !p)}
            onCopy={() => handleCopy("Statement PDF Password", customFields.statement_password)}
            copied={copiedField === "Statement PDF Password"}
            colors={colors}
          />
        )}

        {/* UPI-specific fields */}
        {isUpi && entry.username && (
          <FieldRow
            label="UPI ID"
            value={entry.username}
            onCopy={() => handleCopy("UPI ID", entry.username!)}
            copied={copiedField === "UPI ID"}
          />
        )}
        {isUpi && entry.phone && (
          <FieldRow
            label="Registered Phone"
            value={entry.phone}
            onCopy={() => handleCopy("Phone", entry.phone!)}
            copied={copiedField === "Phone"}
          />
        )}
        {isUpi && pin && (
          <SecretRow
            label="UPI PIN"
            value={pin}
            show={showPin}
            onToggle={() => setShowPin((p) => !p)}
            onCopy={() => handleCopy("UPI PIN", pin)}
            copied={copiedField === "UPI PIN"}
            colors={colors}
          />
        )}

        {/* Standard credential fields */}
        {showUsername && entry.username && (
          <FieldRow
            label="Username"
            value={entry.username}
            onCopy={() => handleCopy("Username", entry.username!)}
            copied={copiedField === "Username"}
          />
        )}

        {showEmail && entry.email && (
          <FieldRow
            label={entry.login_method === "google" ? "Google Account" : entry.login_method === "apple" ? "Apple ID" : "Email"}
            value={entry.email}
            onCopy={() => handleCopy("Email", entry.email!)}
            copied={copiedField === "Email"}
          />
        )}

        {showPhone && entry.phone && (
          <FieldRow
            label="Phone Number"
            value={entry.phone}
            onCopy={() => handleCopy("Phone", entry.phone!)}
            copied={copiedField === "Phone"}
          />
        )}

        {showPasswordField && password && (
          <SecretRow
            label="Password"
            value={password}
            show={showPassword}
            onToggle={() => setShowPassword((p) => !p)}
            onCopy={() => handleCopy("Password", password)}
            copied={copiedField === "Password"}
            colors={colors}
          />
        )}

        {entry.category === "banking" && customFields.secondary_password && (
          <SecretRow
            label="Transaction / Profile Password"
            value={customFields.secondary_password}
            show={showSecondaryPassword}
            onToggle={() => setShowSecondaryPassword((p) => !p)}
            onCopy={() => handleCopy("Transaction / Profile Password", customFields.secondary_password)}
            copied={copiedField === "Transaction / Profile Password"}
            colors={colors}
          />
        )}

        {entry.category === "banking" && customFields.mpin && (
          <SecretRow
            label="MPIN"
            value={customFields.mpin}
            show={showMpin}
            onToggle={() => setShowMpin((p) => !p)}
            onCopy={() => handleCopy("MPIN", customFields.mpin)}
            copied={copiedField === "MPIN"}
            colors={colors}
          />
        )}

        {/* Legacy: demat entries saved with login_method=pin before TPIN moved to extras */}
        {showPinField && pin && (
          <SecretRow
            label={entry.category === "demat" ? "Trading PIN / TPIN" : "PIN"}
            value={pin}
            show={showPin}
            onToggle={() => setShowPin((p) => !p)}
            onCopy={() => handleCopy("PIN", pin)}
            copied={copiedField === "PIN"}
            colors={colors}
          />
        )}

        {/* Demat extras */}
        {entry.category === "demat" && customFields.tpin && (
          <SecretRow
            label="Trading PIN / TPIN"
            value={customFields.tpin}
            show={showTpin}
            onToggle={() => setShowTpin((p) => !p)}
            onCopy={() => handleCopy("Trading PIN / TPIN", customFields.tpin)}
            copied={copiedField === "Trading PIN / TPIN"}
            colors={colors}
          />
        )}

        {entry.category === "demat" && customFields.totp_secret && (
          <TotpRow
            secret={customFields.totp_secret}
            onCopy={(code) => handleCopy("TOTP Code", code)}
            copied={copiedField === "TOTP Code"}
            colors={colors}
          />
        )}

        {/* API credentials (broker "Save to Vault"), the TOTP secret itself, and any other saved
            field - so nothing stored on an entry is ever invisible. */}
        {Object.entries(customFields)
          .filter(([k, v]) => v && !SHOWN_ELSEWHERE.has(k))
          .sort(([a], [b]) => fieldOrder(a) - fieldOrder(b))
          .map(([k, v]) => (
            <ExtraSecretRow
              key={k}
              label={fieldLabel(k)}
              value={v}
              onCopy={() => handleCopy(fieldLabel(k), v)}
              copied={copiedField === fieldLabel(k)}
              colors={colors}
            />
          ))}

        {/* Statement PDF Password — banking and demat */}
        {(entry.category === "banking" || entry.category === "demat") && customFields.statement_password && (
          <SecretRow
            label="Statement PDF Password"
            value={customFields.statement_password}
            show={showStatementPwd}
            onToggle={() => setShowStatementPwd((p) => !p)}
            onCopy={() => handleCopy("Statement PDF Password", customFields.statement_password)}
            copied={copiedField === "Statement PDF Password"}
            colors={colors}
          />
        )}

        {entry.url && (
          <FieldRow
            label="Website"
            value={entry.url}
            onCopy={() => handleCopy("URL", entry.url!)}
            copied={copiedField === "URL"}
          />
        )}

        {entry.notes && (
          <View className="mt-2">
            <View className="flex-row items-center justify-between mb-1.5">
              <Text className="text-label font-semibold uppercase tracking-wider text-muted-foreground">
                Notes
              </Text>
              <Pressable onPress={() => handleCopy("Notes", entry.notes!)} hitSlop={8}>
                <Ionicons
                  name={copiedField === "Notes" ? "checkmark" : "copy-outline"}
                  size={14}
                  color={copiedField === "Notes" ? theme.primary : theme.mutedForeground}
                />
              </Pressable>
            </View>
            <Card>
              <Text selectable className="text-meta text-foreground leading-5">
                {entry.notes}
              </Text>
            </Card>
          </View>
        )}

        <Text className="text-label text-muted-foreground text-center mt-6">Copied values clear from the clipboard after 30 seconds.</Text>
        <Pressable
          onPress={handleDelete}
          className="self-center flex-row items-center rounded-pill px-4 mt-4"
          style={{ height: 40, gap: 6, borderWidth: 1, borderColor: theme.alpha("danger", 0.35) }}
          accessibilityRole="button"
          accessibilityLabel="Delete this entry"
        >
          <Ionicons name="trash-outline" size={15} color={theme.danger} />
          <Text className="text-meta font-semibold" style={{ color: theme.danger }}>Delete entry</Text>
        </Pressable>
        <Text className="text-label text-faint-foreground text-center mt-4">
          Added {new Date(entry.created_at).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}
          {entry.updated_at ? ` · Updated ${new Date(entry.updated_at).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}` : ""}
        </Text>
      </ScrollView>
    </ScreenContainer>
  );
}

function TotpRow({
  secret,
  onCopy,
  copied,
  colors,
}: {
  secret: string;
  onCopy: (code: string) => void;
  copied: boolean;
  colors: any;
}) {
  const theme = useTheme();
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  const code = generateTOTP(secret, now);
  const secsLeft = totpSecondsRemaining(now);
  return (
    <View className="mb-3">
      <Text className="text-label font-semibold uppercase tracking-wider text-muted-foreground mb-1.5">
        TOTP Code
      </Text>
      <View
        className="flex-row items-center border border-border rounded-card px-4 py-3"
        style={{ backgroundColor: theme.card }}
      >
        <Text className="flex-1 text-heading font-bold text-foreground font-mono tracking-widest">
          {code.slice(0, 3)} {code.slice(3)}
        </Text>
        <Text
          className="text-label mr-3"
          style={{ color: secsLeft <= 5 ? theme.danger : theme.mutedForeground, fontVariant: ["tabular-nums"] }}
        >
          {secsLeft}s
        </Text>
        <Pressable onPress={() => onCopy(code)} hitSlop={8}>
          <Ionicons
            name={copied ? "checkmark" : "copy-outline"}
            size={16}
            color={copied ? theme.primary : theme.mutedForeground}
          />
        </Pressable>
      </View>
    </View>
  );
}

/**
 * What the copy button puts on the clipboard: digits only, so it pastes into any payment form.
 * A number saved only in part (such as "XXXX-1234") is copied as saved.
 */
function cardDigits(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  return digits.length >= 12 ? digits : raw;
}

function formatCardNumber(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  if (digits.length !== 16) return raw;
  return `${digits.slice(0, 4)}-${digits.slice(4, 8)}-${digits.slice(8, 12)}-${digits.slice(12)}`;
}

function FieldRow({
  label,
  value,
  onCopy,
  copied,
}: {
  label: string;
  value: string;
  onCopy?: () => void;
  copied?: boolean;
}) {
  const { colors } = useColorScheme();
  const theme = useTheme();
  return (
    <View className="mb-3">
      <Text className="text-label font-semibold uppercase tracking-wider text-muted-foreground mb-1.5">
        {label}
      </Text>
      <View
        className="flex-row items-center border border-border rounded-card px-4 py-3"
        style={{ backgroundColor: theme.card }}
      >
        <Text className="flex-1 text-meta text-foreground" selectable>
          {value}
        </Text>
        {onCopy && (
          <Pressable onPress={onCopy} hitSlop={8}>
            <Ionicons
              name={copied ? "checkmark" : "copy-outline"}
              size={16}
              color={copied ? theme.primary : theme.mutedForeground}
            />
          </Pressable>
        )}
      </View>
    </View>
  );
}

/** Custom fields with their own rows above (per category). Everything else goes through ExtraSecretRow. */
const SHOWN_ELSEWHERE = new Set([
  "card_holder", "card_number", "expiry", "cvv", "statement_password", "secondary_password", "mpin", "tpin",
]);
const FIELD_LABELS: Record<string, string> = {
  api_key: "API Key",
  api_secret: "API Secret",
  totp_secret: "TOTP Secret",
};
const FIELD_ORDER = ["api_key", "api_secret", "totp_secret"];
function fieldLabel(key: string): string {
  return FIELD_LABELS[key] ?? key.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}
function fieldOrder(key: string): number {
  const i = FIELD_ORDER.indexOf(key);
  return i === -1 ? FIELD_ORDER.length : i;
}

function ExtraSecretRow(props: { label: string; value: string; onCopy: () => void; copied: boolean; colors: any }) {
  const [show, setShow] = useState(false);
  return <SecretRow {...props} show={show} onToggle={() => setShow((v) => !v)} />;
}

function SecretRow({
  label,
  value,
  show,
  onToggle,
  onCopy,
  copied,
  colors,
}: {
  label: string;
  value: string;
  show: boolean;
  onToggle: () => void;
  onCopy: () => void;
  copied: boolean;
  colors: any;
}) {
  const theme = useTheme();
  return (
    <View className="mb-3">
      <Text className="text-label font-semibold uppercase tracking-wider text-muted-foreground mb-1.5">
        {label}
      </Text>
      <View
        className="flex-row items-center border border-border rounded-card px-4 py-3"
        style={{ backgroundColor: theme.card }}
      >
        <Text className="flex-1 text-meta text-foreground font-mono tracking-widest">
          {show ? value : "•".repeat(Math.min(value.length, 12))}
        </Text>
        <Pressable onPress={onToggle} hitSlop={8} className="mr-3">
          <Ionicons
            name={show ? "eye-off-outline" : "eye-outline"}
            size={18}
            color={theme.mutedForeground}
          />
        </Pressable>
        <Pressable onPress={onCopy} hitSlop={8}>
          <Ionicons
            name={copied ? "checkmark" : "copy-outline"}
            size={16}
            color={copied ? theme.primary : theme.mutedForeground}
          />
        </Pressable>
      </View>
    </View>
  );
}
