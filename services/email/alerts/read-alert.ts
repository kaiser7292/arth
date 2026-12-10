import { parseBankSMS, type ParsedSMS } from "@/services/sms/bank-patterns";
import { enrichParsedSms } from "@/services/sms/sms-parser";
import { readWithBankLayouts, type BankRead } from "./bank-readers";

/**
 * Reading a transaction alert email (docs/EMAIL_IMAP_PROPOSAL.md 7.1).
 *
 * First the sender's own layouts (bank-readers.ts). An email no layout knows goes through Arth's SMS
 * readers: many banks write alert emails in the words of their SMS. The reading must have every
 * required detail, or the email isn't used.
 */

export type Direction = "debit" | "credit";

export interface AlertReading {
  /** The SMS-shaped reading, so a missing transaction can go through createExpenseFromSms. */
  parsed: ParsedSMS;
  amount: number;
  direction: Direction;
  accountLast4: string;
  /** YYYY-MM-DD, Indian time. */
  date: string;
  time: string | null;
  merchant: string | null;
  /** Trimmed, capitals, no spaces. */
  referenceNo: string | null;
  payeeVpa: string | null;
  balance: number | null;
  /** The paragraph read: kept while the alert waits for its SMS (section 7.3). */
  paragraph: string;
  /** Which reader: "bank" (the sender's own layout) or "pattern" (Arth's SMS readers). */
  reader: "bank" | "pattern";
}

export type AlertRead = { ok: true; reading: AlertReading } | { ok: false; reason: string };

const CREDIT_TYPES = new Set(["credit", "upi_credit", "refund", "payment_received"]);
const DEBIT_TYPES = new Set(["debit", "upi_debit", "emi", "standing_instruction", "nach_debit"]);

const MONEY = /(?:rs\.?|inr|₹)\s*[\d,]+(?:\.\d{1,2})?/i;
const MOVE = /\b(debit(ed)?|credit(ed)?|spent|paid|received|withdrawn|transferred|deposited|refund(ed)?|charged|purchase)\b/i;
const BOILERPLATE = /\b(if you have not done this|not you\?|do not share|never asks?|call us|customer care|this is a system[- ]generated|disclaimer|unsubscribe|copyright)\b/i;

/**
 * The part of an alert that carries the transaction: the line with an amount and a movement word,
 * plus the lines right around it, without the footer. Short, like an SMS.
 */
export function alertParagraph(text: string): string | null {
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  const hit = lines.findIndex((l) => MONEY.test(l) && MOVE.test(l));
  if (hit < 0) {
    // Some layouts put the amount and the words in separate table cells on separate lines.
    const money = lines.findIndex((l) => MONEY.test(l));
    if (money < 0) return null;
    const around = lines.slice(Math.max(0, money - 3), money + 4).filter((l) => !BOILERPLATE.test(l));
    return MOVE.test(around.join(" ")) ? around.join(" ").slice(0, 800) : null;
  }
  const around: string[] = [];
  for (let i = Math.max(0, hit - 2); i < Math.min(lines.length, hit + 4); i++) {
    if (BOILERPLATE.test(lines[i])) {
      if (i > hit) break;
      continue;
    }
    around.push(lines[i]);
  }
  return around.join(" ").replace(/\s+/g, " ").slice(0, 800);
}

/** UPI / UTR / IMPS reference numbers: trimmed, capitals, no spaces (13.2). */
export function normaliseReference(ref: string | null | undefined): string | null {
  if (!ref) return null;
  const r = ref.replace(/\s+/g, "").toUpperCase();
  return /^[A-Z0-9]{6,30}$/.test(r) ? r : null;
}

const REF = /\b(?:upi\s*(?:ref(?:erence)?|txn|transaction)?\.?\s*(?:no|id|number)?|utr\s*(?:no|number)?|ref(?:erence)?\s*(?:no|number|id)?|imps\s*ref(?:\s*no)?|rrn|txn\s*(?:id|no))\.?\s*[:\-#]?\s*([A-Z0-9]{6,30})\b/i;
const VPA = /\b([a-z0-9][a-z0-9._-]{1,255}@[a-z][a-z0-9]{1,63})\b(?!\.[a-z])/i;

function istDate(ms: number): { date: string; time: string } {
  const d = new Date(ms + 330 * 60_000);
  const iso = d.toISOString();
  return { date: iso.slice(0, 10), time: iso.slice(11, 19) };
}

/**
 * Reads one alert's text. `sentAt` (the email's own time, ms) is used only when the text has no
 * date, converted to Indian time: a payment at 00:30 would otherwise fall on the day before.
 */
export function readAlert(text: string, sentAt: number | null, ctx: { orgId?: string | null; bank?: string | null } = {}): AlertRead {
  const byBank = readWithBankLayouts(ctx.orgId, text, sentAt);
  if (byBank.kind === "info") return { ok: false, reason: byBank.reason };
  if (byBank.kind === "read") return fromBankRead(byBank.read, ctx.bank ?? null);

  const paragraph = alertParagraph(text);
  if (!paragraph) return { ok: false, reason: "No amount with a debit or credit in the email." };
  const raw = parseBankSMS(paragraph);
  if (!raw) return { ok: false, reason: "Arth doesn't know this alert's layout yet." };
  if (raw.skip) return { ok: false, reason: "Not a transaction (an OTP, a balance or a reminder)." };
  const parsed = enrichParsedSms({ ...raw }, paragraph);

  const direction: Direction | null = CREDIT_TYPES.has(parsed.type) ? "credit" : DEBIT_TYPES.has(parsed.type) ? "debit" : null;
  if (!direction) return { ok: false, reason: `Not a debit or credit (${parsed.type}).` };
  if (!(parsed.amount > 0)) return { ok: false, reason: "No clear amount." };
  const digits = parsed.cardLast4?.replace(/\D/g, "") ?? "";
  if (digits.length < 3) return { ok: false, reason: "No account or card digits." };

  let date = parsed.date;
  let time = parsed.transactionTime ?? null;
  if (!date) {
    if (sentAt == null) return { ok: false, reason: "No date." };
    const ist = istDate(sentAt);
    date = ist.date;
    time = time ?? ist.time;
    parsed.date = date;
  }

  const referenceNo = normaliseReference(parsed.upiRef ?? REF.exec(paragraph)?.[1] ?? null);
  const vpa = VPA.exec(paragraph)?.[1]?.toLowerCase() ?? null;

  return {
    ok: true,
    reading: {
      parsed,
      amount: Math.round(parsed.amount * 100) / 100,
      direction,
      accountLast4: digits,
      date,
      time,
      merchant: parsed.merchant?.trim() || null,
      referenceNo,
      payeeVpa: vpa,
      balance: parsed.availableBalance ?? null,
      paragraph,
      reader: "pattern",
    },
  };
}

/** A bank layout's reading in the shape the rest of Arth uses (an SMS reading). */
function fromBankRead(r: BankRead, bank: string | null): AlertRead {
  if (r.currency !== "INR") {
    return { ok: false, reason: `In ${r.currency}: the rupee amount isn't in the alert, so it's taken from the SMS or statement.` };
  }
  const parsed: ParsedSMS = {
    amount: r.amount,
    merchant: r.merchant,
    cardLast4: r.last4,
    date: r.date,
    bank: bank ?? "Unknown",
    type: r.type,
    skip: false,
    confidence: 0.95,
    dueDate: null,
    isForecast: false,
    upiRef: r.referenceNo,
    availableBalance: r.accountType === "credit_card" ? null : r.balance,
    availableCreditLimit: r.accountType === "credit_card" ? r.availableLimit : null,
    accountType: r.accountType,
    paymentMode: r.paymentMode,
    transactionTime: r.time,
  };
  return {
    ok: true,
    reading: {
      parsed,
      amount: r.amount,
      direction: r.direction,
      accountLast4: r.last4,
      date: r.date,
      time: r.time,
      merchant: r.merchant,
      referenceNo: normaliseReference(r.referenceNo),
      payeeVpa: r.payeeVpa,
      balance: parsed.availableBalance ?? null,
      paragraph: r.sentence,
      reader: "bank",
    },
  };
}
