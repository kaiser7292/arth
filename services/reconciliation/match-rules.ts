import { settingsStorage } from "@/services/storage";

/**
 * The owner's rules for matching statement lines to Arth entries (Settings → Reconcile → Matching
 * rules). Kept as one setting, backed up with the rest. Anything missing or out of range falls back
 * to the default, so an old backup or a bad value never stops matching.
 */

export type EmailMatching = "clear_only" | "as_import";

export interface MatchRules {
  /** Most a line and an entry may differ by, in rupees. */
  amountTolerance: number;
  /** Up to this many days apart: a sure match. */
  autoDays: number;
  /** Up to this many days apart: offered as a suggestion (never for emailed statements on "clear_only"). */
  suggestDays: number;
  /** Emailed statements: only clear pairs, or matched the way an import you watch is. */
  emailMatching: EmailMatching;
  /** Lines left unmatched that read as these are set aside as Excluded. */
  skipCashback: boolean;
  skipCharges: boolean;
  skipInterest: boolean;
}

export const DEFAULT_MATCH_RULES: MatchRules = {
  amountTolerance: 1,
  autoDays: 3,
  suggestDays: 7,
  emailMatching: "clear_only",
  skipCashback: false,
  skipCharges: false,
  skipInterest: false,
};

export const AMOUNT_TOLERANCE_CHOICES = [0, 1, 5, 10] as const;
export const AUTO_DAYS_CHOICES = [1, 2, 3, 5] as const;
export const SUGGEST_DAYS_CHOICES = [3, 7, 10, 15] as const;

const KEY = "recon_match_rules";

const pick = <T extends number>(v: unknown, allowed: readonly T[], fallback: T): T =>
  typeof v === "number" && (allowed as readonly number[]).includes(v) ? (v as T) : fallback;
const bool = (v: unknown, fallback: boolean) => (typeof v === "boolean" ? v : fallback);

export function getMatchRules(): MatchRules {
  let raw: Record<string, unknown> = {};
  try {
    const s = settingsStorage.getString(KEY);
    if (s) raw = JSON.parse(s) ?? {};
  } catch {
    raw = {};
  }
  const d = DEFAULT_MATCH_RULES;
  const autoDays = pick(raw.autoDays, AUTO_DAYS_CHOICES, d.autoDays as 3);
  // The suggestion window never ends before the sure one.
  const suggestDays = Math.max(autoDays, pick(raw.suggestDays, SUGGEST_DAYS_CHOICES, d.suggestDays as 7));
  return {
    amountTolerance: pick(raw.amountTolerance, AMOUNT_TOLERANCE_CHOICES, d.amountTolerance as 1),
    autoDays,
    suggestDays,
    emailMatching: raw.emailMatching === "as_import" ? "as_import" : "clear_only",
    skipCashback: bool(raw.skipCashback, d.skipCashback),
    skipCharges: bool(raw.skipCharges, d.skipCharges),
    skipInterest: bool(raw.skipInterest, d.skipInterest),
  };
}

export function setMatchRules(patch: Partial<MatchRules>): MatchRules {
  const next = { ...getMatchRules(), ...patch };
  settingsStorage.set(KEY, JSON.stringify(next));
  return getMatchRules();
}

export function resetMatchRules(): MatchRules {
  settingsStorage.delete(KEY);
  return getMatchRules();
}

export function isDefaultMatchRules(r: MatchRules): boolean {
  return (Object.keys(DEFAULT_MATCH_RULES) as (keyof MatchRules)[]).every((k) => r[k] === DEFAULT_MATCH_RULES[k]);
}
