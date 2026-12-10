import { statementFileKind, type MimePart } from "./mime";
import type { SenderOrg } from "./senders";

/**
 * What kind of email is it (docs/EMAIL_IMAP_PROPOSAL.md 6.3)? Decided from the sender, the subject
 * and the list of parts, before anything but the headers is downloaded.
 *
 * The subject words are general on purpose: exact per-bank subjects come from the owner's real
 * emails (Appendix A.13). An email from a known bank that fits nothing is "other" with a reason,
 * so new layouts show up in Scan history instead of disappearing.
 */

export type EmailKind = "alert" | "bill" | "statement" | "cas" | "link_only" | "other";

export interface Classified {
  kind: EmailKind;
  /** For statements and CAS: the file to read. */
  file: MimePart | null;
  /** For "other": why it was left alone. */
  reason: string | null;
}

/** Files larger than this aren't downloaded (5.4). */
export const MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024;

const OTP = /\b(otp|one[\s-]?time\s+password|verification\s+code|login\s+alert|log-?in\s+(attempt|from)|password\s+(reset|change))\b/i;
const MARKETING = /\b(offer|cashback\s+offer|pre-?approved|congratulations|win\b|reward\s+points\s+expir|webinar|newsletter|upgrade\s+your|apply\s+now|exclusive|festive|sale\b|invite|survey|feedback)\b/i;
const CAS = /\b(consolidated\s+account\s+statement|\bcas\b)/i;
const STATEMENT = /\b(e-?statement|statement\s+of\s+account|account\s+statement|card\s+statement|monthly\s+statement|statement\s+for|your\s+statement|statement\s+(is\s+)?(ready|attached|generated))/i;
const BILL = /\b(payment\s+due|due\s+date|bill\s+(is\s+)?(generated|due|summary)|minimum\s+(amount\s+)?due|total\s+(amount\s+)?due)\b/i;
const ALERT = /\b(debit(ed)?|credit(ed)?|spent|transaction|txn|upi|imps|neft|rtgs|withdraw(n|al)|purchase|payment\s+(of|received|successful|made)|received|transferred|alert|refund|autopay|mandate|e-?mandate|nach|ecs|emi)\b/i;

/**
 * Whose statements Arth reads: banks, card companies and wallets keep accounts it reconciles. A
 * broker's margin statement or contract note, a fund house's or an insurer's statement isn't an
 * account statement, so it's set aside rather than offered against a bank account.
 */
export const STATEMENT_KINDS = new Set(["bank", "card", "wallet"]);
export const NOT_READ_STATEMENT = "A statement from a broker, fund house or insurer. Arth reads only bank, card and wallet statements.";

export function classifyEmail(org: SenderOrg | null, subject: string, parts: MimePart[]): Classified {
  if (!org) return { kind: "other", file: null, reason: "Not from a known bank or financial sender." };
  const s = subject.replace(/\s+/g, " ").trim();
  const files = parts.filter((p) => statementFileKind(p) != null);
  const pdf = files.find((p) => statementFileKind(p) === "pdf") ?? null;

  if (OTP.test(s)) return { kind: "other", file: null, reason: "A login or one-time-password email." };

  if ((org.kind === "depository" || org.kind === "registrar") && (CAS.test(s) || (org.kind === "depository" && pdf))) {
    if (!pdf) return { kind: "link_only", file: null, reason: "CAS sent without a PDF." };
    return { kind: "cas", file: pdf, reason: null };
  }

  if (STATEMENT.test(s) || (files.length > 0 && /\bstatement\b/i.test(s))) {
    if (!STATEMENT_KINDS.has(org.kind)) return { kind: "other", file: null, reason: NOT_READ_STATEMENT };
    const file = pdf ?? files[0] ?? null;
    if (!file) return { kind: "link_only", file: null, reason: "Statement sent as a link, download it yourself." };
    if (file.size > MAX_ATTACHMENT_BYTES) return { kind: "other", file: null, reason: "The statement file is larger than 15 MB." };
    return { kind: "statement", file, reason: null };
  }

  if ((org.kind === "bank" || org.kind === "card") && BILL.test(s)) return { kind: "bill", file: null, reason: null };

  if (MARKETING.test(s)) return { kind: "other", file: null, reason: "Looks like an offer or newsletter." };

  if ((org.kind === "bank" || org.kind === "card" || org.kind === "wallet") && ALERT.test(s)) {
    return { kind: "alert", file: null, reason: null };
  }

  return { kind: "other", file: null, reason: "From a known sender, but not an alert, bill or statement Arth recognises." };
}
