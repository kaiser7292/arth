import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";
import { isMailConnectionAvailable } from "../../modules/arth-mail";
import { getFlag } from "@/services/feature-flags";
import { settingsStorage } from "@/services/storage";

/**
 * Bank email settings (docs/EMAIL_IMAP_PROPOSAL.md 13.5) and the app password.
 *
 * The app password lives in secure storage: never in MMKV, logs or exports. Only if you turn on
 * "Save in Vault" is an encrypted copy kept in the Vault, and so in backups (vault-link.ts). It's stored without the fingerprint-lock option, which would block background checks
 * (and a fingerprint change would silently delete it). A restored phone keeps the address and
 * switches, and asks for the password again.
 */

const PASSWORD_KEY = "email_app_password";
const ADDRESS = "email_connected_address";
const KINDS = "email_kinds";
const READ_FROM = "email_read_from";
const LAST_CHECK = "email_last_check_at";
const AUTH_BROKEN = "email_auth_broken";

/** The one server this version connects to (the native module refuses any other). */
export const IMAP_HOST = "imap.gmail.com";
export const IMAP_PORT = 993;

export interface EmailKinds {
  alerts: boolean;
  statements: boolean;
  cas: boolean;
}

const DEFAULT_KINDS: EmailKinds = { alerts: true, statements: true, cas: true };

/** Built into this build, on Android, with the native connection present. */
export function emailReadingAvailable(): boolean {
  return getFlag("email_reading") && Platform.OS === "android" && isMailConnectionAvailable;
}

export function getConnectedAddress(): string | null {
  return settingsStorage.getString(ADDRESS) ?? null;
}

export async function getAppPassword(): Promise<string | null> {
  try {
    return await SecureStore.getItemAsync(PASSWORD_KEY);
  } catch {
    return null;
  }
}

/** Connected = an address saved and its app password on this phone. */
export async function isEmailConnected(): Promise<boolean> {
  return getConnectedAddress() != null && (await getAppPassword()) != null;
}

export async function saveConnection(address: string, appPassword: string): Promise<void> {
  await SecureStore.setItemAsync(PASSWORD_KEY, appPassword.replace(/\s+/g, ""));
  settingsStorage.set(ADDRESS, address.trim().toLowerCase());
  settingsStorage.delete(AUTH_BROKEN);
}

/** Forgets the password and stops checks. The address is kept only when `keepAddress`. */
export async function clearConnection(keepAddress = false): Promise<void> {
  try {
    await SecureStore.deleteItemAsync(PASSWORD_KEY);
  } catch {
    // Nothing saved.
  }
  if (!keepAddress) settingsStorage.delete(ADDRESS);
  settingsStorage.delete(AUTH_BROKEN);
  settingsStorage.delete(LAST_CHECK);
}

export function getEmailKinds(): EmailKinds {
  try {
    const raw = settingsStorage.getString(KINDS);
    return raw ? { ...DEFAULT_KINDS, ...(JSON.parse(raw) as Partial<EmailKinds>) } : DEFAULT_KINDS;
  } catch {
    return DEFAULT_KINDS;
  }
}

export function setEmailKinds(kinds: EmailKinds): void {
  settingsStorage.set(KINDS, JSON.stringify(kinds));
}

/** The day reading starts from (YYYY-MM-DD); null = Arth's start date. */
export function getReadFrom(): string | null {
  return settingsStorage.getString(READ_FROM) ?? null;
}

export function setReadFrom(day: string | null): void {
  if (day) settingsStorage.set(READ_FROM, day);
  else settingsStorage.delete(READ_FROM);
}

export function getLastCheckAt(): number | null {
  return settingsStorage.getNumber(LAST_CHECK) ?? null;
}

export function setLastCheckAt(ms: number): void {
  settingsStorage.set(LAST_CHECK, ms);
}

/** Gmail refused the app password: background checks stop and Arth notifies once. */
export function isAuthBroken(): boolean {
  return settingsStorage.getBoolean(AUTH_BROKEN) === true;
}

export function setAuthBroken(broken: boolean): void {
  if (broken) settingsStorage.set(AUTH_BROKEN, true);
  else settingsStorage.delete(AUTH_BROKEN);
}
