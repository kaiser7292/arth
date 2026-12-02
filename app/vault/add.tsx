import { normalizeCustomFields } from "@/services/broker-vault";
import Ionicons from "@expo/vector-icons/Ionicons";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, TextInput, View } from "react-native";
import { Card, ScreenContainer, Text } from "@/components/ui";
import { useAlert } from "@/hooks/use-alert";
import { useColorScheme } from "@/hooks/use-color-scheme";
import { useAccountBalances } from "@/hooks/use-account-balances";
import { withPickerBalance } from "@/services/account-picker-balance";

import {
  LOGIN_METHOD_LABELS,
  LoginMethod,
  VAULT_CATEGORY_GROUPS,
  VAULT_CATEGORY_ICONS,
  VAULT_CATEGORY_LABELS,
  VaultCategory,
  createVaultEntry,
  decryptCustomFields,
  decryptField,
  getVaultEntry,
  removedVaultSecrets,
  updateVaultEntry,
} from "@/services/vault";
import { getActiveAccounts, type FinancialAccount } from "@/services/financial-account";
import { DEFAULT_USER_ID } from "@/constants/app";
import { getErrorMessage } from "@/utils/error-message";
import { isValidTotpSecret } from "@/utils/totp";
import { useTheme } from "@/hooks/use-theme";
import { LoadingState } from "@/components/ui";
import { accountNumberTail } from "@/utils/account-number";

const ALL_CATEGORIES = VAULT_CATEGORY_GROUPS.flatMap((g) => g.categories);

// Which login methods are sensible for each category (card + upi skip this picker)
const CATEGORY_LOGIN_METHODS: Record<VaultCategory, LoginMethod[]> = {
  banking:       ["password", "email_password", "google", "phone_otp", "pin"],
  card:          ["pin", "none"],
  upi:           ["pin"],
  demat:         ["password", "email_password", "google", "apple", "phone_otp"],
  statement_pwd: ["password"],   // legacy — not shown in picker, kept for existing entries
  email:         ["email_password", "google", "apple"],
  gaming:        ["password", "email_password", "google", "apple", "phone_otp"],
  subscription:  ["email_password", "google", "apple", "password", "phone_otp"],
  social:        ["email_password", "google", "apple", "password", "phone_otp"],
  other:         ["password", "email_password", "google", "apple", "phone_otp", "pin", "none"],
};

/** Custom fields this form edits; any other saved field is carried through untouched. */
const FORM_FIELDS = new Set([
  "card_number", "card_holder", "expiry", "cvv", "secondary_password", "mpin", "tpin",
  "totp_secret", "statement_password", "api_key", "api_secret",
]);

export default function VaultAddScreen() {
  const router = useRouter();
  const alert = useAlert();
  const { colors } = useColorScheme();
  const theme = useTheme();
  const params = useLocalSearchParams<{
    id?: string;
    linked_account_id?: string;
    prefill_category?: string;
    prefill_title?: string;
  }>();
  const editId = params.id;
  const prefillLinkedAccountId = params.linked_account_id;

  // Form state
  const [title, setTitle] = useState(
    params.prefill_title ? decodeURIComponent(params.prefill_title) : "",
  );
  const [category, setCategory] = useState<VaultCategory>(
    (params.prefill_category as VaultCategory) ?? "banking",
  );
  const [categoryOpen, setCategoryOpen] = useState(false);
  const [loginMethod, setLoginMethod] = useState<LoginMethod>("password");
  const [linkedAccountId, setLinkedAccountId] = useState<string | undefined>(prefillLinkedAccountId);
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [pin, setPin] = useState("");
  const [url, setUrl] = useState("");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(!!editId);
  const [showPassword, setShowPassword] = useState(false);
  const [showPin, setShowPin] = useState(false);
  const [accounts, setAccounts] = useState<FinancialAccount[]>([]);
  const [accountPickerOpen, setAccountPickerOpen] = useState(false);
  const accountBalances = useAccountBalances(accounts, accountPickerOpen);
  const [showMore, setShowMore] = useState(false);

  // Card-specific custom fields
  const [cardNumber, setCardNumber] = useState("");
  const [cardHolder, setCardHolder] = useState("");
  const [cardExpiry, setCardExpiry] = useState("");
  const [cardCvv, setCardCvv] = useState("");
  const [showCardNumber, setShowCardNumber] = useState(false);
  const [showCvv, setShowCvv] = useState(false);

  // Banking extras
  const [secondaryPassword, setSecondaryPassword] = useState("");
  const [mpin, setMpin] = useState("");
  const [showSecondaryPassword, setShowSecondaryPassword] = useState(false);
  const [showMpin, setShowMpin] = useState(false);
  // Demat extras
  const [tpin, setTpin] = useState("");
  const [showTpin, setShowTpin] = useState(false);
  const [totpSecret, setTotpSecret] = useState("");
  const [showTotpSecret, setShowTotpSecret] = useState(false);
  const [apiKey, setApiKey] = useState("");
  const [apiSecret, setApiSecret] = useState("");
  const [showApiSecret, setShowApiSecret] = useState(false);
  // Custom fields this form has no input for - kept as they are when the entry is saved.
  const [otherFields, setOtherFields] = useState<Record<string, string>>({});
  // Statement PDF password (banking + card + demat)
  const [statementPwd, setStatementPwd] = useState("");
  const [showStatementPwd, setShowStatementPwd] = useState(false);

  // What the entry held when opened, to spot a secret being erased by this edit.
  const savedSecrets = useRef<Record<string, string>>({});
  const renewalDate = useRef<string | null>(null);
  // A saved secret that wouldn't decrypt looks blank here (a restore without the Vault key does this).
  // Blank then has to mean "keep it", or saving would erase something still recoverable.
  const [secretsUnreadable, setSecretsUnreadable] = useState(false);

  useEffect(() => {
    getActiveAccounts(DEFAULT_USER_ID).then(setAccounts).catch(() => {});
  }, []);

  // Load existing entry for edit
  useEffect(() => {
    if (!editId) return;
    (async () => {
      try {
        const entry = await getVaultEntry(editId);
        if (!entry) return;
        setTitle(entry.title);
        setCategory(entry.category as VaultCategory);
        setLoginMethod(entry.login_method as LoginMethod);
        setLinkedAccountId(entry.linked_account_id ?? undefined);
        setUsername(entry.username ?? "");
        setEmail(entry.email ?? "");
        setPhone(entry.phone ?? "");
        setUrl(entry.url ?? "");
        setNotes(entry.notes ?? "");
        renewalDate.current = entry.renewal_date ?? null;
        const saved: Record<string, string> = {};
        let unreadable = false;
        if (entry.password_enc) {
          saved.password = await decryptField(entry.password_enc);
          if (saved.password) setPassword(saved.password);
          else unreadable = true;
        }
        if (entry.pin_enc) {
          saved.pin = await decryptField(entry.pin_enc);
          if (saved.pin) setPin(saved.pin);
          else unreadable = true;
        }
        let expandMore = !!(entry.url || entry.notes);
        if (entry.custom_fields) {
          const fields = normalizeCustomFields(await decryptCustomFields(entry.custom_fields));
          if (Object.keys(fields).length === 0) unreadable = true;
          Object.assign(saved, fields);
          setOtherFields(Object.fromEntries(Object.entries(fields).filter(([k]) => !FORM_FIELDS.has(k))));
          setApiKey(fields.api_key ?? "");
          setApiSecret(fields.api_secret ?? "");
          setCardNumber(fields.card_number ?? "");
          setCardHolder(fields.card_holder ?? "");
          setCardExpiry(fields.expiry ?? "");
          setCardCvv(fields.cvv ?? "");
          setSecondaryPassword(fields.secondary_password ?? "");
          setMpin(fields.mpin ?? "");
          setTpin(fields.tpin ?? "");
          setTotpSecret(fields.totp_secret ?? "");
          setStatementPwd(fields.statement_password ?? "");
          if (fields.secondary_password || fields.mpin || fields.tpin || fields.totp_secret || fields.statement_password
              || fields.api_key || fields.api_secret) {
            expandMore = true;
          }
        }
        if (expandMore) setShowMore(true);
        savedSecrets.current = saved;
        setSecretsUnreadable(unreadable);
      } finally {
        setLoading(false);
      }
    })();
  }, [editId]);

  const handleExpiryChange = useCallback((text: string) => {
    const digits = text.replace(/\D/g, "").slice(0, 4);
    setCardExpiry(digits.length > 2 ? `${digits.slice(0, 2)}/${digits.slice(2)}` : digits);
  }, []);

  const handleCardNumberChange = useCallback((text: string) => {
    const digits = text.replace(/\D/g, "").slice(0, 16);
    const parts: string[] = [];
    for (let i = 0; i < digits.length; i += 4) parts.push(digits.slice(i, i + 4));
    setCardNumber(parts.join("-"));
  }, []);

  // Reset login method when category changes (if current method not available)
  useEffect(() => {
    const available = CATEGORY_LOGIN_METHODS[category];
    if (!available.includes(loginMethod)) {
      setLoginMethod(available[0]);
    }
  }, [category]);

  const handleSave = useCallback(async () => {
    if (!title.trim()) {
      alert("Missing title", "Please enter a title for this entry.");
      return;
    }
    let resolvedMethod: LoginMethod = loginMethod;
    let customFieldsData: Record<string, string> | undefined;

    if (category === "card") {
      resolvedMethod = pin || (secretsUnreadable && loginMethod === "pin") ? "pin" : "none";
      const cf: Record<string, string> = {};
      if (cardNumber.trim()) cf.card_number = cardNumber.trim();
      if (cardHolder.trim()) cf.card_holder = cardHolder.trim();
      if (cardExpiry.trim()) cf.expiry = cardExpiry.trim();
      if (cardCvv.trim()) cf.cvv = cardCvv.trim();
      if (statementPwd.trim()) cf.statement_password = statementPwd.trim();
      customFieldsData = cf;
    } else if (category === "upi") {
      resolvedMethod = "pin";
      customFieldsData = {};
    } else if (category === "banking") {
      const cf: Record<string, string> = {};
      if (secondaryPassword.trim()) cf.secondary_password = secondaryPassword.trim();
      if (mpin.trim()) cf.mpin = mpin.trim();
      if (statementPwd.trim()) cf.statement_password = statementPwd.trim();
      customFieldsData = cf;
    } else if (category === "demat") {
      const cf: Record<string, string> = {};
      if (tpin.trim()) cf.tpin = tpin.trim();
      const secret = totpSecret.replace(/[\s=]/g, "").toUpperCase();
      if (secret) {
        if (!isValidTotpSecret(secret)) {
          alert(
            "Invalid TOTP secret",
            "Paste the text key shown when you set up TOTP (letters A–Z and digits 2–7), not a 6-digit code.",
          );
          return;
        }
        cf.totp_secret = secret;
      }
      if (statementPwd.trim()) cf.statement_password = statementPwd.trim();
      if (apiKey.trim()) cf.api_key = apiKey.trim();
      if (apiSecret.trim()) cf.api_secret = apiSecret.trim();
      customFieldsData = cf;
    }
    // Never drop a saved field the form doesn't show.
    if (Object.keys(otherFields).length > 0) customFieldsData = { ...otherFields, ...(customFieldsData ?? {}) };
    // Nothing was typed over secrets that couldn't be read: leave what's stored alone.
    if (secretsUnreadable && customFieldsData && Object.keys(customFieldsData).length === 0) customFieldsData = undefined;
    // On an edit a blank field means remove; undefined means leave the stored value.
    const eraseBlank = !!editId && !secretsUnreadable;

    const input = {
      title,
      category,
      login_method: resolvedMethod,
      username: username || undefined,
      email: email || undefined,
      phone: phone || undefined,
      password: eraseBlank ? password : password || undefined,
      pin: eraseBlank ? pin : pin || undefined,
      url: url || undefined,
      notes: notes || undefined,
      renewal_date: renewalDate.current ?? undefined,
      linked_account_id: linkedAccountId,
      custom_fields_data: customFieldsData,
    };

    const persist = async () => {
      setSaving(true);
      try {
        if (editId) {
          await updateVaultEntry(editId, input);
        } else {
          await createVaultEntry(input);
        }
        router.back();
      } catch (e) {
        alert("Couldn't save", getErrorMessage(e, "Failed to save entry."));
      } finally {
        setSaving(false);
      }
    };

    const removed = eraseBlank
      ? removedVaultSecrets(savedSecrets.current, { ...(customFieldsData ?? savedSecrets.current), password, pin })
      : [];
    if (removed.length > 0) {
      alert(`Remove ${removed.join(", ")}?`, "Saving erases what's stored. Arth can't bring it back.", [
        { text: "Cancel", style: "cancel" },
        { text: "Remove", style: "destructive", onPress: persist },
      ]);
      return;
    }
    await persist();
  }, [title, category, loginMethod, username, email, phone, password, pin, url, notes,
      cardNumber, cardHolder, cardExpiry, cardCvv, editId, linkedAccountId, secretsUnreadable,
      secondaryPassword, mpin, tpin, totpSecret, statementPwd, apiKey, apiSecret, otherFields]);

  if (loading) {
    return (
      <ScreenContainer padTop={false}>
        <LoadingState />
      </ScreenContainer>
    );
  }

  const isCard = category === "card";
  const isUpi = category === "upi";
  const showLoginMethodPicker = !isCard && !isUpi;

  const availableMethods = CATEGORY_LOGIN_METHODS[category];
  const showUsername = !isCard && !isUpi && loginMethod === "password";
  const showEmail = !isCard && !isUpi && ["email_password", "google", "apple"].includes(loginMethod);
  const showPhone = !isCard && !isUpi && loginMethod === "phone_otp";
  const showPassword_ = !isCard && !isUpi && ["password", "email_password"].includes(loginMethod);
  const showGenericPin = !isCard && !isUpi && loginMethod === "pin";

  return (
    <ScreenContainer padTop={false} keyboardAware>
      <ScrollView
        contentContainerStyle={{ padding: 16, paddingBottom: 40 }}
        keyboardShouldPersistTaps="handled"
      >
        {/* Title */}
        <Text className="text-label font-semibold uppercase tracking-wider text-muted-foreground mb-1.5">
          Title
        </Text>
        <TextInput
          value={title}
          onChangeText={setTitle}
          placeholder="e.g. HDFC NetBanking, Netflix"
          placeholderTextColor={theme.mutedForeground}
          autoFocus={!editId}
          returnKeyType="next"
          className="text-body text-foreground bg-card-light border border-border rounded-card px-4 py-3 mb-5"
        />

        {/* Account Type — dropdown */}
        <Text className="text-label font-semibold uppercase tracking-wider text-muted-foreground mb-2">
          Account Type
        </Text>
        <Pressable
          onPress={() => setCategoryOpen((o) => !o)}
          className="flex-row items-center border border-border rounded-card px-4 py-3 mb-1"
          style={{ backgroundColor: theme.card }}
        >
          <Ionicons
            name={VAULT_CATEGORY_ICONS[category] as any}
            size={16}
            color={theme.primary}
          />
          <Text className="flex-1 text-meta text-foreground ml-2">
            {VAULT_CATEGORY_LABELS[category]}
          </Text>
          <Ionicons
            name={categoryOpen ? "chevron-up" : "chevron-down"}
            size={16}
            color={theme.mutedForeground}
          />
        </Pressable>

        {categoryOpen && (
          <Card className="mb-4 p-0 overflow-hidden">
            {ALL_CATEGORIES.map((cat, idx) => {
              const selected = category === cat;
              return (
                <Pressable
                  key={cat}
                  onPress={() => { setCategory(cat); setCategoryOpen(false); }}
                  className="flex-row items-center px-4 py-3"
                  style={{
                    backgroundColor: selected ? theme.alpha("primary", 0.09) : "transparent",
                    borderTopWidth: idx > 0 ? 1 : 0,
                    borderTopColor: theme.border,
                  }}
                >
                  <Ionicons
                    name={VAULT_CATEGORY_ICONS[cat] as any}
                    size={14}
                    color={selected ? theme.primary : theme.mutedForeground}
                  />
                  <Text
                    className="flex-1 text-meta ml-2.5"
                    style={{ color: selected ? theme.primary : theme.foreground }}
                  >
                    {VAULT_CATEGORY_LABELS[cat]}
                  </Text>
                  {selected && (
                    <Ionicons name="checkmark" size={14} color={theme.primary} />
                  )}
                </Pressable>
              );
            })}
          </Card>
        )}

        {/* Linked Arth account — shown for banking/card/demat/statement_pwd */}
        {(category === "banking" || category === "card" || category === "demat" || category === "statement_pwd") && accounts.length > 0 && (
          <>
            <Text className="text-label font-semibold uppercase tracking-wider text-muted-foreground mt-2 mb-1.5">
              Linked Arth Account (optional)
            </Text>
            <Pressable
              onPress={() => setAccountPickerOpen((o) => !o)}
              className="flex-row items-center border border-border rounded-card px-4 py-3 mb-1"
              style={{ backgroundColor: theme.card }}
            >
              <Ionicons
                name="wallet-outline"
                size={16}
                color={linkedAccountId ? theme.primary : theme.mutedForeground}
              />
              <Text
                className="flex-1 text-meta ml-2"
                style={{ color: linkedAccountId ? theme.foreground : theme.mutedForeground }}
              >
                {linkedAccountId
                  ? (accounts.find((a) => a.id === linkedAccountId)?.account_label ||
                     accounts.find((a) => a.id === linkedAccountId)?.bank_name ||
                     "Unknown account")
                  : "None — tap to link"}
              </Text>
              <Ionicons
                name={accountPickerOpen ? "chevron-up" : "chevron-down"}
                size={16}
                color={theme.mutedForeground}
              />
            </Pressable>
            {accountPickerOpen && (
              <View className="border border-border rounded-card mb-4 overflow-hidden">
                <Pressable
                  onPress={() => { setLinkedAccountId(undefined); setAccountPickerOpen(false); }}
                  className="flex-row items-center px-4 py-3"
                  style={{ borderBottomWidth: 1, borderBottomColor: theme.border }}
                >
                  <Ionicons name="close-circle-outline" size={14} color={theme.mutedForeground} />
                  <Text className="text-meta text-muted-foreground ml-2">
                    None
                  </Text>
                </Pressable>
                {accounts.map((acc, idx) => {
                  const selected = linkedAccountId === acc.id;
                  return (
                    <Pressable
                      key={acc.id}
                      onPress={() => { setLinkedAccountId(acc.id); setAccountPickerOpen(false); }}
                      className="flex-row items-center px-4 py-3"
                      style={{
                        backgroundColor: selected ? theme.alpha("primary", 0.09) : "transparent",
                        borderTopWidth: idx > 0 ? 1 : 0,
                        borderTopColor: theme.border,
                      }}
                    >
                      <Ionicons
                        name="wallet-outline"
                        size={14}
                        color={selected ? theme.primary : theme.mutedForeground}
                      />
                      <View className="flex-1 ml-2.5">
                        <Text
                          className="text-meta"
                          style={{ color: selected ? theme.primary : theme.foreground }}
                        >
                          {acc.account_label || acc.bank_name}
                        </Text>
                        {acc.account_identifier || accountBalances[acc.id] != null ? (
                          <Text className="text-label text-muted-foreground">
                            {withPickerBalance(accountNumberTail(acc.account_identifier, "****"), accountBalances[acc.id])}
                          </Text>
                        ) : null}
                      </View>
                      {selected && (
                        <Ionicons name="checkmark" size={14} color={theme.primary} />
                      )}
                    </Pressable>
                  );
                })}
              </View>
            )}
            <Text className="text-label text-muted-foreground mb-3 -mt-1">
              Link to an account so Arth can auto-fill this password when reconciling statements.
            </Text>
          </>
        )}

        <View className="h-px bg-border my-4" />

        {/* Card-specific fields */}
        {isCard && (
          <>
            <Field label="Cardholder Name (optional)" colors={colors}>
              <TextInput
                value={cardHolder}
                onChangeText={setCardHolder}
                placeholder="Name on card"
                placeholderTextColor={theme.mutedForeground}
                autoCapitalize="words"
                autoCorrect={false}
                className="flex-1 text-meta text-foreground"
              />
            </Field>

            <Field label="Card Number" colors={colors}>
              <TextInput
                value={cardNumber}
                onChangeText={handleCardNumberChange}
                placeholder="XXXX-XXXX-XXXX-XXXX"
                placeholderTextColor={theme.mutedForeground}
                secureTextEntry={!showCardNumber}
                keyboardType="number-pad"
                maxLength={19}
                autoCorrect={false}
                className="flex-1 text-meta text-foreground"
              />
              <Pressable onPress={() => setShowCardNumber((p) => !p)} hitSlop={8}>
                <Ionicons
                  name={showCardNumber ? "eye-off-outline" : "eye-outline"}
                  size={18}
                  color={theme.mutedForeground}
                />
              </Pressable>
            </Field>

            <Field label="Expiry (MM/YY)" colors={colors}>
              <TextInput
                value={cardExpiry}
                onChangeText={handleExpiryChange}
                placeholder="MM/YY"
                placeholderTextColor={theme.mutedForeground}
                keyboardType="number-pad"
                maxLength={5}
                className="flex-1 text-meta text-foreground"
              />
            </Field>

            <Field label="CVV" colors={colors}>
              <TextInput
                value={cardCvv}
                onChangeText={setCardCvv}
                placeholder="CVV"
                placeholderTextColor={theme.mutedForeground}
                secureTextEntry={!showCvv}
                keyboardType="number-pad"
                maxLength={4}
                className="flex-1 text-meta text-foreground"
              />
              <Pressable onPress={() => setShowCvv((p) => !p)} hitSlop={8}>
                <Ionicons
                  name={showCvv ? "eye-off-outline" : "eye-outline"}
                  size={18}
                  color={theme.mutedForeground}
                />
              </Pressable>
            </Field>

            <Field label="ATM / Card PIN (optional)" colors={colors}>
              <TextInput
                value={pin}
                onChangeText={setPin}
                placeholder="PIN"
                placeholderTextColor={theme.mutedForeground}
                secureTextEntry={!showPin}
                keyboardType="number-pad"
                maxLength={8}
                className="flex-1 text-meta text-foreground"
              />
              <Pressable onPress={() => setShowPin((p) => !p)} hitSlop={8}>
                <Ionicons
                  name={showPin ? "eye-off-outline" : "eye-outline"}
                  size={18}
                  color={theme.mutedForeground}
                />
              </Pressable>
            </Field>
          </>
        )}

        {/* UPI-specific fields */}
        {isUpi && (
          <>
            <Field label="UPI ID (optional)" colors={colors}>
              <TextInput
                value={username}
                onChangeText={setUsername}
                placeholder="e.g. name@okicici"
                placeholderTextColor={theme.mutedForeground}
                autoCapitalize="none"
                autoCorrect={false}
                className="flex-1 text-meta text-foreground"
              />
            </Field>

            <Field label="Registered Phone (optional)" colors={colors}>
              <TextInput
                value={phone}
                onChangeText={setPhone}
                placeholder="+91 99999 99999"
                placeholderTextColor={theme.mutedForeground}
                keyboardType="phone-pad"
                className="flex-1 text-meta text-foreground"
              />
            </Field>

            <Field label="UPI PIN" colors={colors}>
              <TextInput
                value={pin}
                onChangeText={setPin}
                placeholder="4 or 6 digit PIN"
                placeholderTextColor={theme.mutedForeground}
                secureTextEntry={!showPin}
                keyboardType="number-pad"
                maxLength={6}
                className="flex-1 text-meta text-foreground"
              />
              <Pressable onPress={() => setShowPin((p) => !p)} hitSlop={8}>
                <Ionicons
                  name={showPin ? "eye-off-outline" : "eye-outline"}
                  size={18}
                  color={theme.mutedForeground}
                />
              </Pressable>
            </Field>
          </>
        )}

        {/* Login method (hidden for card + upi) */}
        {showLoginMethodPicker && (
          <>
            <Text className="text-label font-semibold uppercase tracking-wider text-muted-foreground mb-2">
              How you log in
            </Text>
            <View className="flex-row flex-wrap gap-2 mb-5">
              {availableMethods.map((method) => {
                const selected = loginMethod === method;
                return (
                  <Pressable
                    key={method}
                    onPress={() => setLoginMethod(method)}
                    className="px-3 py-1.5 rounded-full border"
                    style={{
                      backgroundColor: selected ? theme.alpha("primary", 0.1) : "transparent",
                      borderColor: selected ? theme.primary : theme.border,
                    }}
                  >
                    <Text
                      className="text-label font-medium"
                      style={{ color: selected ? theme.primary : theme.mutedForeground }}
                    >
                      {LOGIN_METHOD_LABELS[method]}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </>
        )}

        {/* Standard credential fields (non-card, non-upi) */}
        {showUsername && (
          <Field label="Username / Login ID" colors={colors}>
            <TextInput
              value={username}
              onChangeText={setUsername}
              placeholder="Username"
              placeholderTextColor={theme.mutedForeground}
              autoCapitalize="none"
              autoCorrect={false}
              className="flex-1 text-meta text-foreground"
            />
          </Field>
        )}

        {showEmail && (
          <Field label={loginMethod === "google" ? "Google Account" : loginMethod === "apple" ? "Apple ID" : "Email"} colors={colors}>
            <TextInput
              value={email}
              onChangeText={setEmail}
              placeholder="email@example.com"
              placeholderTextColor={theme.mutedForeground}
              autoCapitalize="none"
              keyboardType="email-address"
              autoCorrect={false}
              className="flex-1 text-meta text-foreground"
            />
          </Field>
        )}

        {showPhone && (
          <Field label="Phone Number" colors={colors}>
            <TextInput
              value={phone}
              onChangeText={setPhone}
              placeholder="+91 99999 99999"
              placeholderTextColor={theme.mutedForeground}
              keyboardType="phone-pad"
              className="flex-1 text-meta text-foreground"
            />
          </Field>
        )}

        {showPassword_ && (
          <Field label="Password" colors={colors}>
            <TextInput
              value={password}
              onChangeText={setPassword}
              placeholder="Password"
              placeholderTextColor={theme.mutedForeground}
              secureTextEntry={!showPassword}
              autoCapitalize="none"
              autoCorrect={false}
              className="flex-1 text-meta text-foreground"
            />
            <Pressable onPress={() => setShowPassword((p) => !p)} hitSlop={8}>
              <Ionicons
                name={showPassword ? "eye-off-outline" : "eye-outline"}
                size={18}
                color={theme.mutedForeground}
              />
            </Pressable>
          </Field>
        )}

        {showGenericPin && (
          <Field
            label="PIN"
            colors={colors}>
            <TextInput
              value={pin}
              onChangeText={setPin}
              placeholder="PIN"
              placeholderTextColor={theme.mutedForeground}
              secureTextEntry={!showPin}
              keyboardType="number-pad"
              maxLength={8}
              className="flex-1 text-meta text-foreground"
            />
            <Pressable onPress={() => setShowPin((p) => !p)} hitSlop={8}>
              <Ionicons
                name={showPin ? "eye-off-outline" : "eye-outline"}
                size={18}
                color={theme.mutedForeground}
              />
            </Pressable>
          </Field>
        )}

        {/* ── More fields toggle ── */}
        <Pressable
          onPress={() => setShowMore((o) => !o)}
          className="flex-row items-center justify-center py-3 my-1"
        >
          <Ionicons
            name={showMore ? "remove-circle-outline" : "add-circle-outline"}
            size={16}
            color={theme.primary}
          />
          <Text className="text-body font-medium ml-1.5" style={{ color: theme.primary }}>
            {showMore ? "Hide extra fields" : "More fields"}
          </Text>
        </Pressable>

        {/* ── Collapsed section ── */}
        {showMore && (
          <>
            {/* Banking extras */}
            {category === "banking" && (
              <>
                <Field label="Transaction / Profile Password (optional)" colors={colors}>
                  <TextInput
                    value={secondaryPassword}
                    onChangeText={setSecondaryPassword}
                    placeholder="Secondary password for transfers / profile changes"
                    placeholderTextColor={theme.mutedForeground}
                    secureTextEntry={!showSecondaryPassword}
                    autoCapitalize="none"
                    autoCorrect={false}
                    className="flex-1 text-meta text-foreground"
                  />
                  <Pressable onPress={() => setShowSecondaryPassword((p) => !p)} hitSlop={8}>
                    <Ionicons name={showSecondaryPassword ? "eye-off-outline" : "eye-outline"} size={18} color={theme.mutedForeground} />
                  </Pressable>
                </Field>

                <Field label="MPIN (optional)" colors={colors}>
                  <TextInput
                    value={mpin}
                    onChangeText={setMpin}
                    placeholder="4–6 digit MPIN for mobile banking app"
                    placeholderTextColor={theme.mutedForeground}
                    secureTextEntry={!showMpin}
                    keyboardType="number-pad"
                    maxLength={6}
                    className="flex-1 text-meta text-foreground"
                  />
                  <Pressable onPress={() => setShowMpin((p) => !p)} hitSlop={8}>
                    <Ionicons name={showMpin ? "eye-off-outline" : "eye-outline"} size={18} color={theme.mutedForeground} />
                  </Pressable>
                </Field>

                <Field label="Statement PDF Password (optional)" colors={colors}>
                  <TextInput
                    value={statementPwd}
                    onChangeText={setStatementPwd}
                    placeholder="Password to open bank PDF statements"
                    placeholderTextColor={theme.mutedForeground}
                    secureTextEntry={!showStatementPwd}
                    autoCapitalize="none"
                    autoCorrect={false}
                    className="flex-1 text-meta text-foreground"
                  />
                  <Pressable onPress={() => setShowStatementPwd((p) => !p)} hitSlop={8}>
                    <Ionicons name={showStatementPwd ? "eye-off-outline" : "eye-outline"} size={18} color={theme.mutedForeground} />
                  </Pressable>
                </Field>
              </>
            )}

            {/* Card statement PDF password */}
            {isCard && (
              <Field label="Statement PDF Password (optional)" colors={colors}>
                <TextInput
                  value={statementPwd}
                  onChangeText={setStatementPwd}
                  placeholder="Password to open bank PDF statements"
                  placeholderTextColor={theme.mutedForeground}
                  secureTextEntry={!showStatementPwd}
                  autoCapitalize="none"
                  autoCorrect={false}
                  className="flex-1 text-meta text-foreground"
                />
                <Pressable onPress={() => setShowStatementPwd((p) => !p)} hitSlop={8}>
                  <Ionicons name={showStatementPwd ? "eye-off-outline" : "eye-outline"} size={18} color={theme.mutedForeground} />
                </Pressable>
              </Field>
            )}

            {/* Demat extras */}
            {category === "demat" && (
              <>
                <Field label="Trading PIN / TPIN (optional)" colors={colors}>
                  <TextInput
                    value={tpin}
                    onChangeText={setTpin}
                    placeholder="PIN for authorising trades / debit"
                    placeholderTextColor={theme.mutedForeground}
                    secureTextEntry={!showTpin}
                    keyboardType="number-pad"
                    maxLength={8}
                    className="flex-1 text-meta text-foreground"
                  />
                  <Pressable onPress={() => setShowTpin((p) => !p)} hitSlop={8}>
                    <Ionicons name={showTpin ? "eye-off-outline" : "eye-outline"} size={18} color={theme.mutedForeground} />
                  </Pressable>
                </Field>

                <Field label="TOTP Secret (optional)" colors={colors}>
                  <TextInput
                    value={totpSecret}
                    onChangeText={setTotpSecret}
                    placeholder="Text key from your broker's TOTP setup"
                    placeholderTextColor={theme.mutedForeground}
                    secureTextEntry={!showTotpSecret}
                    autoCapitalize="characters"
                    autoCorrect={false}
                    className="flex-1 text-meta text-foreground"
                  />
                  <Pressable onPress={() => setShowTotpSecret((p) => !p)} hitSlop={8}>
                    <Ionicons name={showTotpSecret ? "eye-off-outline" : "eye-outline"} size={18} color={theme.mutedForeground} />
                  </Pressable>
                </Field>
                <Text className="text-label text-muted-foreground mb-3 -mt-1">
                  Arth will show the current 6-digit code and can fill it in on the Zerodha Kite login.
                </Text>

                <Field label="API Key (optional)" colors={colors}>
                  <TextInput
                    value={apiKey}
                    onChangeText={setApiKey}
                    placeholder="Broker API key, for portfolio sync"
                    placeholderTextColor={theme.mutedForeground}
                    autoCapitalize="none"
                    autoCorrect={false}
                    className="flex-1 text-meta text-foreground"
                  />
                </Field>

                <Field label="API Secret (optional)" colors={colors}>
                  <TextInput
                    value={apiSecret}
                    onChangeText={setApiSecret}
                    placeholder="Broker API secret"
                    placeholderTextColor={theme.mutedForeground}
                    secureTextEntry={!showApiSecret}
                    autoCapitalize="none"
                    autoCorrect={false}
                    className="flex-1 text-meta text-foreground"
                  />
                  <Pressable onPress={() => setShowApiSecret((p) => !p)} hitSlop={8}>
                    <Ionicons name={showApiSecret ? "eye-off-outline" : "eye-outline"} size={18} color={theme.mutedForeground} />
                  </Pressable>
                </Field>

                <Field label="Statement PDF Password (optional)" colors={colors}>
                  <TextInput
                    value={statementPwd}
                    onChangeText={setStatementPwd}
                    placeholder="Password to open contract notes / P&L PDFs"
                    placeholderTextColor={theme.mutedForeground}
                    secureTextEntry={!showStatementPwd}
                    autoCapitalize="none"
                    autoCorrect={false}
                    className="flex-1 text-meta text-foreground"
                  />
                  <Pressable onPress={() => setShowStatementPwd((p) => !p)} hitSlop={8}>
                    <Ionicons name={showStatementPwd ? "eye-off-outline" : "eye-outline"} size={18} color={theme.mutedForeground} />
                  </Pressable>
                </Field>
              </>
            )}

            <View className="h-px bg-border my-2" />

            {/* URL */}
            {!isCard && !isUpi && (
              <Field label="Website / URL (optional)" colors={colors}>
                <TextInput
                  value={url}
                  onChangeText={setUrl}
                  placeholder="https://"
                  placeholderTextColor={theme.mutedForeground}
                  autoCapitalize="none"
                  keyboardType="url"
                  autoCorrect={false}
                  className="flex-1 text-meta text-foreground"
                />
              </Field>
            )}

            {/* Notes */}
            <Text className="text-label font-semibold uppercase tracking-wider text-muted-foreground mt-4 mb-1.5">
              Notes (optional)
            </Text>
            <TextInput
              value={notes}
              onChangeText={setNotes}
              placeholder="Any extra info — IVR steps, secret questions, etc."
              placeholderTextColor={theme.mutedForeground}
              multiline
              numberOfLines={3}
              textAlignVertical="top"
              className="text-meta text-foreground bg-card-light border border-border rounded-card px-4 py-3 mb-2"
              style={{ minHeight: 80 }}
            />
          </>
        )}

        {/* Save button */}
        <Pressable
          onPress={handleSave}
          disabled={saving}
          className="py-4 rounded-card items-center mt-4"
          style={{ backgroundColor: theme.primary }}
        >
          {saving ? (
            <ActivityIndicator color="#fff" />
          ) : (
            <Text className="text-body font-semibold text-primary-foreground">
              {editId ? "Save changes" : "Save to Vault"}
            </Text>
          )}
        </Pressable>
      </ScrollView>
    </ScreenContainer>
  );
}

function Field({
  label,
  colors,
  children,
}: {
  label: string;
  colors: any;
  children: React.ReactNode;
}) {
  return (
    <View className="mb-3">
      <Text className="text-label font-semibold uppercase tracking-wider text-muted-foreground mb-1.5">
        {label}
      </Text>
      <View
        className="flex-row items-center border border-border rounded-card bg-card px-4 py-3"
      >
        {children}
      </View>
    </View>
  );
}
