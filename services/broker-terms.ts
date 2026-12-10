/**
 * Bring-your-own-key (BYOK) terms for broker connections.
 *
 * Each broker connection uses the user's own API credentials, so the user
 * agrees once per broker to follow that broker's terms before connecting.
 * Links were checked live on 2026-09-26 (Upstox and Dhan on 2026-12-09).
 */
import { settingsStorage } from "@/services/storage";

export type BrokerId = "kite" | "angel" | "zebpay" | "upstox" | "dhan";

export interface BrokerTerms {
  id: BrokerId;
  name: string;
  /** Where the user creates / deletes their API key. */
  consoleLabel: string;
  links: Array<{ label: string; url: string }>;
  /** Broker-specific sentence for "Where your credentials go". */
  credentialsNote: string;
  /** Extra warning shown under the card, if any. */
  warning?: string;
}

export const BROKER_TERMS: Record<BrokerId, BrokerTerms> = {
  kite: {
    id: "kite",
    name: "Zerodha",
    consoleLabel: "Kite Connect developer console",
    links: [
      { label: "Kite Connect terms", url: "https://kite.trade/terms/" },
      { label: "Zerodha privacy policy", url: "https://zerodha.com/privacy-policy/" },
      { label: "Developer console", url: "https://developers.kite.trade/apps" },
    ],
    credentialsNote:
      "Your API key and secret are stored encrypted on this phone. You sign in on Zerodha's own page, and Arth talks to Zerodha directly; your secret itself is never sent, only a one-way checksum made from it.",
    warning:
      "Zerodha advises against keeping an API secret in a mobile app. Arth keeps yours encrypted on this phone so that no server has to hold it, along with your Zerodha login if you add it. Anyone who can unlock your phone and Arth could use them. Keep Arth's app lock on.",
  },
  angel: {
    id: "angel",
    name: "Angel One",
    consoleLabel: "SmartAPI dashboard",
    links: [
      { label: "SmartAPI", url: "https://smartapi.angelone.in/" },
      { label: "Terms & conditions", url: "https://www.angelone.in/disclaimer" },
      { label: "Privacy policy", url: "https://www.angelone.in/privacy-policy" },
    ],
    credentialsNote: "Your credentials are stored encrypted on this phone and sent only to Angel One.",
    warning:
      "Your PIN and 2FA (TOTP) secret are stored encrypted on this phone so Arth can refresh your session. Anyone who can unlock your phone and Arth could use them. Keep Arth's app lock on.",
  },
  upstox: {
    id: "upstox",
    name: "Upstox",
    consoleLabel: "Upstox developer apps page",
    links: [
      { label: "Upstox API docs", url: "https://upstox.com/developer/api-documentation/" },
      { label: "Terms of use and privacy", url: "https://upstox.com/terms-of-use-and-privacy-policy/" },
      { label: "Your apps", url: "https://account.upstox.com/developer/apps" },
    ],
    credentialsNote: "Your API key, PIN and TOTP secret are stored encrypted on this phone and sent only to Upstox.",
    warning:
      "Your Upstox PIN and 2FA (TOTP) secret are stored encrypted on this phone so Arth can log in again after Upstox ends the session each night. Anyone who can unlock your phone and Arth could use them. Keep Arth's app lock on.",
  },
  dhan: {
    id: "dhan",
    name: "Dhan",
    consoleLabel: "Dhan Web",
    links: [
      { label: "DhanHQ API", url: "https://dhanhq.co/" },
      { label: "DhanHQ terms", url: "https://dhan.co/download-centre-pdf/DhanHQ_terms_and_conditions.pdf" },
      { label: "Privacy policy", url: "https://dhan.co/privacy-policy/" },
    ],
    credentialsNote: "Your client ID, PIN and TOTP secret are stored encrypted on this phone and sent only to Dhan.",
    warning:
      "Your Dhan PIN and 2FA (TOTP) secret are stored encrypted on this phone so Arth can log in again when Dhan's 24-hour session ends. Anyone who can unlock your phone and Arth could use them. Keep Arth's app lock on.",
  },
  zebpay: {
    id: "zebpay",
    name: "Zebpay",
    consoleLabel: "Zebpay developer portal",
    links: [
      { label: "Developer portal", url: "https://build.zebpay.com" },
      { label: "Legal & privacy", url: "https://zebpay.com/in/legal-privacy" },
    ],
    credentialsNote: "Your API key and secret are stored encrypted on this phone and sent only to Zebpay.",
  },
};

const ACCEPTED_KEYS: Record<BrokerId, string> = {
  kite: "broker_terms_accepted_kite",
  angel: "broker_terms_accepted_angel",
  zebpay: "broker_terms_accepted_zebpay",
  upstox: "broker_terms_accepted_upstox",
  dhan: "broker_terms_accepted_dhan",
};

export function hasAcceptedBrokerTerms(id: BrokerId): boolean {
  return !!settingsStorage.getString(ACCEPTED_KEYS[id]);
}

export function acceptBrokerTerms(id: BrokerId): void {
  settingsStorage.set(ACCEPTED_KEYS[id], new Date().toISOString());
}
