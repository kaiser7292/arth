import type { TransactionType } from "@/services/sms/bank-patterns";

/**
 * Per-bank readers for alert emails (docs/EMAIL_IMAP_PROPOSAL.md 7.1). Built from the layouts of
 * real alert emails, 2022–2026; the tests use made-up text in the same layouts.
 *
 * Each layout is one pattern over the email's text with whitespace collapsed. A pattern is exact:
 * it reads only the sentence it was written for, so a changed layout falls back to Arth's SMS
 * readers instead of being misread. Patterns marked `info` recognise emails that look like alerts
 * but aren't transactions (usage settings, reminders, declined attempts), so they're left alone.
 */

export interface BankRead {
  amount: number;
  /** "INR" for rupees. Anything else isn't used: the rupee amount comes later. */
  currency: string;
  direction: "debit" | "credit";
  type: TransactionType;
  last4: string;
  accountType: "credit_card" | "savings" | "wallet";
  date: string;
  time: string | null;
  merchant: string | null;
  referenceNo: string | null;
  payeeVpa: string | null;
  /** Account balance after it (bank accounts). */
  balance: number | null;
  /** Card: available limit after it. */
  availableLimit: number | null;
  paymentMode: "credit_card" | "debit_card" | "upi" | "net_banking" | "wallet" | "auto_debit" | null;
  /** The sentence read, whitespace collapsed: kept while the alert waits, and shown in Arth. */
  sentence: string;
  layout: string;
}

export type BankReadResult = { kind: "read"; read: BankRead } | { kind: "info"; reason: string; layout: string } | { kind: "none" };

// ─── Pieces ──────────────────────────────────────────────────────────────────


/** Collapses whitespace and the odd characters email HTML leaves behind. */
export function normaliseAlertText(text: string): string {
  return text.replace(/[ �​-‍⁠﻿]/g, " ").replace(/\s+/g, " ").trim();
}

export function parseAmount(s: string | undefined | null): number | null {
  if (!s) return null;
  const n = Number(s.replace(/,/g, ""));
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
}

function iso(y: number, m: number, d: number): string | null {
  if (y < 100) y += 2000;
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 2000 || y > 2100) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCMonth() !== m - 1) return null;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

const MONTH_NAMES = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
/** "Dec", "Sept", "December" → 12; anything else (a longer word that only starts like a month) → null. */
function monthOf(word: string): number | null {
  const w = word.toLowerCase();
  const i = MONTH_NAMES.findIndex((n) => n === w || (w.length >= 3 && w.length <= 4 && n.startsWith(w)));
  return i >= 0 ? i + 1 : null;
}

/** Indian alert dates: day first when numeric. "05-12-2026", "05/12/26", "05.12.26", "05-Dec-26", "05 Dec, 2026", "05DEC26", "Dec 05, 2026", "December 5, 2026". */
export function parseDay(s: string): string | null {
  const t = s.trim().replace(/\s+/g, " ");
  let m = /^(\d{1,2})[-/. ](\d{1,2})[-/. ](\d{2}|\d{4})$/.exec(t);
  if (m) return iso(Number(m[3]), Number(m[2]), Number(m[1]));
  m = /^(\d{1,2})[- ]?([A-Za-z]{3,9})\.?,?[- ]?(\d{2}|\d{4})$/.exec(t);
  if (m) {
    const mon = monthOf(m[2]);
    return mon ? iso(Number(m[3]), mon, Number(m[1])) : null;
  }
  m = /^([A-Za-z]{3,9})\.? (\d{1,2}),? ?(\d{4})$/.exec(t);
  if (m) {
    const mon = monthOf(m[1]);
    return mon ? iso(Number(m[3]), mon, Number(m[2])) : null;
  }
  return null;
}

/** "14:05:09", "14:05", "02:05 PM", "2:05:09 p.m" → "14:05:09". */
export function parseTime(s: string | undefined | null): string | null {
  if (!s) return null;
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([ap])?\.?\s*m?\.?$/i.exec(s.trim());
  if (!m) return null;
  let h = Number(m[1]);
  const ap = m[4]?.toLowerCase();
  if ((ap === "p" && h === 0) || (ap === "a" && h > 12)) return null;
  if (ap === "p" && h > 0 && h < 12) h += 12;
  if (ap === "a" && h === 12) h = 0;
  if (h > 23 || Number(m[2]) > 59) return null;
  return `${String(h).padStart(2, "0")}:${m[2]}:${m[3] ?? "00"}`;
}

/** "UPI/P2M/600000000001/DEMO STORE/…", "NEFT/N0000/DEMO", "IMPS/P2A/600000000002/NAME" → reference and name. */
export function splitInfo(info: string): { ref: string | null; name: string | null; mode: BankRead["paymentMode"] } {
  const parts = info.split("/").map((p) => p.trim()).filter(Boolean);
  const head = parts[0]?.toUpperCase() ?? "";
  if (head === "UPI" || head === "IMPS") {
    const ref = parts.find((p) => /^\d{9,}$/.test(p)) ?? null;
    const rest = ref ? parts.slice(parts.indexOf(ref) + 1) : parts.slice(1).filter((p) => !/^(P2[AMP]|DR|CR)$/i.test(p));
    return { ref, name: rest[0] ?? null, mode: head === "UPI" ? "upi" : "net_banking" };
  }
  if (head === "NEFT" || head === "RTGS") return { ref: parts[1] ?? null, name: parts[2] ?? null, mode: "net_banking" };
  return { ref: null, name: info.trim() || null, mode: null };
}

// ─── Layouts ─────────────────────────────────────────────────────────────────

const AMT = String.raw`([\d,]+(?:\.\d{1,2})?)`;

type G = Record<string, string | undefined>;

interface Layout {
  name: string;
  orgs: string[];
  re: RegExp;
  info?: string;
  read?: (g: G) => Omit<BankRead, "sentence" | "layout" | "currency" | "amount" | "date" | "time"> & { currency?: string; amount: string | undefined; date: string | undefined; time?: string | undefined };
}

const cur = (c: string | undefined) => (!c || /^(inr|rs\.?|₹)$/i.test(c) ? "INR" : c.toUpperCase());
const base = { referenceNo: null, payeeVpa: null, balance: null, availableLimit: null } as const;
const cardDebit = (g: G, merchant: string | undefined, limit?: string) => ({
  ...base,
  amount: g.amt,
  currency: cur(g.cur),
  direction: "debit" as const,
  type: "debit" as TransactionType,
  last4: g.card!,
  accountType: "credit_card" as const,
  date: g.day,
  time: g.time,
  merchant: merchant?.trim() || null,
  availableLimit: parseAmount(limit),
  paymentMode: "credit_card" as const,
});
const cardCredit = (g: G, type: TransactionType, merchant?: string) => ({
  ...base,
  amount: g.amt,
  currency: cur(g.cur),
  direction: "credit" as const,
  type,
  last4: g.card!,
  accountType: "credit_card" as const,
  date: g.day,
  time: g.time,
  merchant: merchant?.trim() || null,
  paymentMode: null,
});
const accountMove = (g: G, direction: "debit" | "credit", info: string | undefined) => {
  const s = splitInfo(info ?? "");
  return {
    ...base,
    amount: g.amt,
    currency: cur(g.cur),
    direction,
    type: (direction === "credit" ? (s.mode === "upi" ? "upi_credit" : "credit") : s.mode === "upi" ? "upi_debit" : "debit") as TransactionType,
    last4: g.acct!,
    accountType: "savings" as const,
    date: g.day,
    time: g.time,
    merchant: s.name,
    referenceNo: s.ref,
    balance: parseAmount(g.bal),
    paymentMode: s.mode,
  };
};

const LAYOUTS: Layout[] = [
  // ── ICICI ──
  {
    name: "icici_card_spend",
    orgs: ["icici"],
    re: new RegExp(String.raw`Your ICICI Bank Credit Card XX(?<card>\d{4}) has been used for a transaction of (?<cur>[A-Z]{3}|Rs\.?) (?<amt>${AMT.slice(1, -1)}) on (?<day>[A-Za-z]{3,9} \d{1,2}, \d{4})(?: at|;) (?<time>\d{1,2}:\d{2}:\d{2})\. Info: (?<info>.+?)\.? The Available Credit Limit on your card is (?:INR|Rs\.?) (?<limit>${AMT.slice(1, -1)})`),
    read: (g) => cardDebit(g, g.info?.replace(/[\\.]+$/, ""), g.limit),
  },
  {
    name: "icici_card_payment",
    orgs: ["icici"],
    re: new RegExp(String.raw`received payment of INR (?<amt>${AMT.slice(1, -1)}) on your ICICI Bank Credit Card account \d{4} X{4} X{4} (?<card>\d{4}) on (?<day>\d{1,2}-[A-Za-z]{3}-\d{4})`),
    read: (g) => cardCredit(g, "payment_received"),
  },
  {
    name: "icici_card_payment_old",
    orgs: ["icici"],
    re: new RegExp(String.raw`Payment of INR (?<amt>${AMT.slice(1, -1)}) towards ICICI Bank Credit Card XX(?<card>\d{4}) has been received(?: through [A-Za-z ]+?)? on (?<day>[A-Za-z]{3,9} \d{1,2}, \d{4})`),
    read: (g) => cardCredit(g, "payment_received"),
  },
  {
    name: "icici_card_si_paid",
    orgs: ["icici"],
    re: new RegExp(String.raw`processed your payment of (?<cur>[A-Z]{3}) (?<amt>${AMT.slice(1, -1)}) towards (?<m>.+?), with Standing Instruction \w+, on (?<day>\d{2}/\d{2}/\d{4}), through your ICICI Bank Credit Card (?<card>\d{4})`),
    read: (g) => ({ ...cardDebit(g, g.m), type: "standing_instruction" as TransactionType, paymentMode: "auto_debit" as const }),
  },
  {
    name: "icici_card_refund",
    orgs: ["icici"],
    re: new RegExp(String.raw`received merchant credit refund on your ICICI Bank Credit Card XX(?<card>\d{4}) for INR (?<amt>${AMT.slice(1, -1)}) on (?<day>[A-Za-z]{3,9} \d{1,2}, \d{4}) from (?<m>.+?)\.`),
    read: (g) => cardCredit(g, "refund", g.m),
  },
  {
    name: "icici_card_reversal",
    orgs: ["icici"],
    re: new RegExp(String.raw`reversal of INR (?<amt>${AMT.slice(1, -1)}) has been done on your ICICI Bank Credit Card XX(?<card>\d{4}) on (?<day>[A-Za-z]{3,9} \d{1,2}, \d{4})`),
    read: (g) => cardCredit(g, "refund"),
  },
  {
    name: "icici_imobile_payment",
    orgs: ["icici"],
    re: new RegExp(String.raw`made a payment of ₹ ?(?<amt>${AMT.slice(1, -1)}) using iMobile(?: Pay)? towards (?<m>.+?) from your Account X+(?<acct>\d{3,4}) ?\. The payment was initiated through Transaction ID : (?<ref>\d+) on (?<day>[A-Za-z]{3,9} \d{1,2}, \d{4}) at (?<time>\d{1,2}:\d{2}) hours`),
    read: (g) => ({ ...accountMove(g, "debit", undefined), merchant: g.m!.trim(), referenceNo: g.ref!, paymentMode: "net_banking" as const }),
  },
  {
    name: "icici_imobile_upi",
    orgs: ["icici"],
    re: new RegExp(String.raw`made a UPI payment of ₹ ?(?<amt>${AMT.slice(1, -1)}) using the iMobile app to (?<m>.+?)\. The payment was initiated from your ICICI bank account X+(?<acct>\d{3,4}) through transaction ID (?<ref>\d+) on (?<day>[A-Za-z]{3,9} \d{1,2}, \d{4}) at (?<time>\d{1,2}:\d{2} ?[AP]M)`),
    read: (g) => ({ ...accountMove(g, "debit", undefined), type: "upi_debit" as TransactionType, merchant: g.m!.trim(), referenceNo: g.ref!, paymentMode: "upi" as const }),
  },
  {
    name: "icici_imobile_imps",
    orgs: ["icici"],
    re: new RegExp(String.raw`made an online (?:IMPS|NEFT) payment of Rs\.? (?<amt>${AMT.slice(1, -1)}) towards (?<m>.+?) on (?<day>[A-Za-z]{3,9} \d{1,2}, \d{4}) at (?<time>\d{1,2}:\d{2} ?[ap]\.?m\.?) from your ICICI Bank Savings Account X+(?<acct>\d{3,4})\. The Transaction ID is (?<ref>\d+)`),
    read: (g) => ({ ...accountMove(g, "debit", undefined), merchant: g.m!.trim(), referenceNo: g.ref!, paymentMode: "net_banking" as const }),
  },
  {
    name: "icici_debit_card",
    orgs: ["icici"],
    re: new RegExp(String.raw`A purchase of Rs\.? (?<amt>${AMT.slice(1, -1)}) has been made using your Debit Card linked to ICICI Bank Account XX(?<acct>\d{3,4}) on (?<day>\d{1,2}-[A-Za-z]{3}-\d{2,4})\. Info: (?<m>.+?) ?\. The Available Balance in your account is Rs\.? (?<bal>${AMT.slice(1, -1)})`),
    read: (g) => ({ ...accountMove(g, "debit", undefined), merchant: g.m!.trim(), paymentMode: "debit_card" as const }),
  },
  {
    name: "icici_account_move",
    orgs: ["icici"],
    re: new RegExp(String.raw`Your ICICI Bank Account XX(?<acct>\d{3,4}) has been (?<dir>credited|debited) with INR (?<amt>${AMT.slice(1, -1)}) on (?<day>\d{1,2}-[A-Za-z]{3}-\d{2,4})\. Info: (?<info>.+?)\.(?= |$)`),
    read: (g) => accountMove(g, g.dir === "credited" ? "credit" : "debit", g.info),
  },
  { name: "icici_fastag", orgs: ["icici"], re: /ICICI Bank FASTag (?:\d+ Linked to vehicle|linked to [Vv]ehicle [Nn]o\.)/, info: "A FASTag toll. Arth doesn't keep FASTag balances yet." },
  { name: "icici_info", orgs: ["icici"], re: /applied the (?:U|u)sage (?:S|s)ettings on your ICICI Bank Credit Card|updated the usage settings on your ICICI Bank Credit Card|could not be completed due to security reasons|has been declined on [A-Za-z]{3}|Standing Instruction on your ICICI Bank Credit Card \d{4} has been successfully cancelled|successfully (?:registered|paused) the Standing Instruction|We are unable to reach you to confirm the transaction/, info: "Not a transaction: card settings, a standing instruction change, or a check on a transaction already alerted." },
  { name: "icici_si_due", orgs: ["icici"], re: /Your payment of INR [\d,.]+ towards .+? through Standing Instruction \w+ is due on/, info: "A reminder of a payment due later, not a transaction yet." },

  // ── HDFC ──
  {
    name: "hdfc_card_debit",
    orgs: ["hdfc"],
    re: new RegExp(String.raw`Rs\.? ?(?<amt>${AMT.slice(1, -1)}) (?:is|has been) debited from your HDFC Bank Credit Card ending (?<card>\d{4}) towards (?<m>.+?) on (?<day>\d{1,2} [A-Za-z]{3,9},? \d{4}) at (?<time>\d{1,2}:\d{2}:\d{2})`),
    read: (g) => cardDebit(g, g.m),
  },
  {
    name: "hdfc_card_used",
    orgs: ["hdfc"],
    re: new RegExp(String.raw`using your HDFC Bank Credit Card ending (?<card>\d{4}) for Rs\.? ?(?<amt>${AMT.slice(1, -1)}) at (?<m>.+?) on (?<day>\d{2}-\d{2}-\d{4}) (?<time>\d{1,2}:\d{2}:\d{2})\. Authorization code:-? ?\d+ After the above transaction, the available balance on your card is Rs\.? ?(?<limit>${AMT.slice(1, -1)})`),
    read: (g) => cardDebit(g, g.m, g.limit),
  },
  {
    name: "hdfc_card_made",
    orgs: ["hdfc"],
    re: new RegExp(String.raw`HDFC Bank Credit Card ending in (?<card>\d{4}) ?\.? ?You made a transaction of Rs\.? ?(?<amt>${AMT.slice(1, -1)}) at (?<m>.+?) on (?<day>\d{2}-\d{2}-\d{4}) (?<time>\d{1,2}:\d{2}:\d{2})`),
    read: (g) => cardDebit(g, g.m),
  },
  {
    name: "hdfc_deposit",
    orgs: ["hdfc"],
    re: new RegExp(String.raw`Amount received: INR (?<amt>${AMT.slice(1, -1)}) Account: XX(?<acct>\d{4}) Date: (?<day>\d{1,2}-[A-Za-z]{3}-\d{4}) Reference Details: (?<info>.+?) Available Balance: INR (?<bal>${AMT.slice(1, -1)})`),
    read: (g) => {
      const parts = g.info!.split(" - ").map((p) => p.trim());
      return { ...accountMove(g, "credit", undefined), merchant: (parts[1] ?? parts[0]).slice(0, 80), referenceNo: /^[A-Z0-9]{6,}$/.test(parts[0]) ? parts[0] : null };
    },
  },
  { name: "hdfc_declined", orgs: ["hdfc"], re: /transaction of Rs\.? ?[\d,.]+ on your HDFC Bank Credit Card (?:ending with )?\d{4} (?:has declined|was declined)/, info: "A declined attempt, not a transaction." },

  // ── Axis ──
  {
    name: "axis_card_old",
    orgs: ["axis"],
    re: new RegExp(String.raw`Thank you for using your credit card no\. XX(?<card>\d{4}) for (?<cur>[A-Z]{3}) (?<amt>${AMT.slice(1, -1)}) at (?<m>.+?) on (?<day>\d{2}-\d{2}-\d{4}) (?<time>\d{1,2}:\d{2}:\d{2}) IST\. The total credit limit across all your cards is INR [\d,.]+ while the available limit is now INR (?<limit>${AMT.slice(1, -1)})`),
    read: (g) => cardDebit(g, g.m, g.limit),
  },
  {
    name: "axis_card_older",
    orgs: ["axis"],
    re: new RegExp(String.raw`Thank you for using your Card no\. XX(?<card>\d{4}) for (?<cur>[A-Z]{3}) (?<amt>${AMT.slice(1, -1)}) at (?<m>.+?) on (?<day>\d{2}-\d{2}-\d{2,4}) (?<time>\d{1,2}:\d{2}:\d{2})\. The total credit limit on your card is INR [\d,.]+, while the available limit is INR (?<limit>${AMT.slice(1, -1)})`),
    read: (g) => cardDebit(g, g.m, g.limit),
  },
  {
    name: "axis_card_reversed",
    orgs: ["axis"],
    re: new RegExp(String.raw`the transaction of (?<cur>[A-Z]{3}) ?(?<amt>${AMT.slice(1, -1)}) on Axis Bank Credit Card no\. XX(?<card>\d{4}) on (?<day>\d{2}-\d{2}-\d{2,4}) (?<time>\d{1,2}:\d{2}:\d{2}) IST at (?<m>.+?) has been reversed`),
    read: (g) => cardCredit(g, "refund", g.m),
  },
  {
    name: "axis_card_summary",
    orgs: ["axis"],
    re: new RegExp(String.raw`Transaction Amount: (?<cur>[A-Z]{3}) ?(?<amt>${AMT.slice(1, -1)}) Merchant Name: (?<m>.+?) Axis Bank Credit Card No\. XX(?<card>\d{4}) Date & Time: (?<day>\d{2}-\d{2}-\d{4}), (?<time>\d{1,2}:\d{2}:\d{2}) IST Available Limit\*?: INR (?<limit>${AMT.slice(1, -1)})`),
    read: (g) => cardDebit(g, g.m, g.limit),
  },
  {
    name: "axis_account_old",
    orgs: ["axis"],
    re: new RegExp(String.raw`your A/c no\. XX(?<acct>\d{4}) has been (?<dir>debited|credited) with INR (?<amt>${AMT.slice(1, -1)}) on (?<day>\d{2}-\d{2}-\d{2,4}) (?:at )?(?<time>\d{1,2}:\d{2}:\d{2}) IST by (?<info>.+?)\.? (?:Available balance: INR (?<bal>${AMT.slice(1, -1)})|To check|Should|Please|For)`),
    read: (g) => accountMove(g, g.dir === "credited" ? "credit" : "debit", g.info),
  },
  {
    name: "axis_account_info",
    orgs: ["axis"],
    re: new RegExp(String.raw`INR (?<amt>${AMT.slice(1, -1)}) has been (?<dir>debited|credited) (?:from|to) A/c no\. XX(?<acct>\d{4}) on (?<day>\d{2}-\d{2}-\d{2,4}) at (?<time>\d{1,2}:\d{2}:\d{2}) IST\. (?:Info-|Reference no\. -) ?(?<info>.+?)\.?(?= (?:If|For|To|Should|Please|Not|In case|Regards|Always|Never)\b|$)`),
    read: (g) => accountMove(g, g.dir === "credited" ? "credit" : "debit", g.info),
  },
  {
    name: "axis_account_summary",
    orgs: ["axis"],
    re: new RegExp(String.raw`Amount (?<dir>Debited|Credited): INR (?<amt>${AMT.slice(1, -1)}) Account Number: XX(?<acct>\d{4}) Date & Time: (?<day>\d{2}-\d{2}-\d{2,4}), (?<time>\d{1,2}:\d{2}:\d{2}) IST Transaction Info: (?<info>.+?)\.?(?= (?:If|For|To|Should|Please|Not|In case|Regards|Always|Never)\b|$)`),
    read: (g) => accountMove(g, g.dir === "Credited" ? "credit" : "debit", g.info),
  },
  { name: "axis_info", orgs: ["axis"], re: /will be auto debited via Axis Bank Card|summary of your upcoming AutoPay transaction|has been declined as amount is higher than the limit|Your Axis Bank Credit Card was booked on|transaction attempt for INR [\d,.]+ on your Axis Bank Credit Card no\. XX\d{4} has been declined|credited to your Loan account no\./, info: "Not a card or account transaction: a reminder, a declined attempt, a delivery update or a loan repayment." },

  // ── SBI ──
  {
    name: "sbi_neft_in",
    orgs: ["sbi"],
    re: new RegExp(String.raw`Credited to Your A/c: XX(?<acct>\d{4}) Amount: INR (?<amt>${AMT.slice(1, -1)}) UTR No\.: (?<ref>\w+) Date: (?<day>\d{2}/\d{2}/\d{4}) Sent by: (?<m>.+?) Sender Bank IFSC`),
    read: (g) => ({ ...accountMove(g, "credit", undefined), merchant: g.m!.trim(), referenceNo: g.ref!, paymentMode: "net_banking" as const }),
  },
  {
    name: "sbi_inb",
    orgs: ["sbi"],
    re: new RegExp(String.raw`Thx for INB txn of Rs\.? ?(?<amt>${AMT.slice(1, -1)}) frm A/c X+(?<acct>\d{4}) to (?<m>.+?)\.* ?Ref ?#?(?<ref>\w+) on (?<day>\d{1,2}[A-Za-z]{3}\d{2})`),
    read: (g) => ({ ...accountMove(g, "debit", undefined), merchant: g.m!.replace(/\.{2,}$/, "").trim(), referenceNo: g.ref!, paymentMode: "net_banking" as const }),
  },
  {
    name: "sbi_yono_transfer",
    orgs: ["sbi"],
    re: new RegExp(String.raw`Transaction Status ?Successful Amount ?Rs\.? ?(?<amt>${AMT.slice(1, -1)}) Transaction Number ?(?<ref>\d+) Date of Transaction ?(?<day>\d{2}\.\d{2}\.\d{2,4}) Debit account ?x(?<acct>\d{4}) Beneficiary Name ?(?<m>.+?) Beneficiary`),
    read: (g) => ({ ...accountMove(g, "debit", undefined), merchant: g.m!.trim(), referenceNo: g.ref!, paymentMode: "net_banking" as const }),
  },
  {
    name: "sbi_cbs",
    orgs: ["sbi"],
    re: new RegExp(String.raw`Your A/C X+(?<acct>\d{4,6}) has a (?<dir>debit|credit) by (?<m>[A-Za-z ]+?) of Rs\.? ?(?<amt>${AMT.slice(1, -1)}) on (?<day>\d{2}/\d{2}/\d{2,4})\. Avl Bal Rs\.? ?(?<bal>${AMT.slice(1, -1)})`),
    read: (g) => ({ ...accountMove({ ...g, acct: g.acct!.slice(-4) }, g.dir === "credit" ? "credit" : "debit", undefined), merchant: null }),
  },
  {
    name: "sbi_yono_short",
    orgs: ["sbi"],
    re: new RegExp(String.raw`SBI Ac x(?<acct>\d{4}) debited Rs\.? ?(?<amt>${AMT.slice(1, -1)}) for transfer to (?<m>.+?) Ac x\d+ dt (?<day>\d{2}\.\d{2}\.\d{2,4}) Ref (?<ref>\w+)`),
    read: (g) => ({ ...accountMove(g, "debit", undefined), merchant: g.m!.trim(), referenceNo: g.ref!, paymentMode: "net_banking" as const }),
  },
  {
    name: "sbi_neft_out",
    orgs: ["sbi"],
    re: new RegExp(String.raw`A/c Debited: XX(?<acct>\d{4}) Date: (?<day>\d{2}/\d{2}/\d{4}) UTR No\.: (?<ref>\w+) Beneficiary Name: (?<m>.+?) Beneficiary A/c No\.: \S+ Bank IFSC: \S+ Amount Remitted: INR (?<amt>${AMT.slice(1, -1)})`),
    read: (g) => ({ ...accountMove(g, "debit", undefined), merchant: g.m!.trim(), referenceNo: g.ref!, paymentMode: "net_banking" as const }),
  },
  { name: "sbi_info", orgs: ["sbi"], re: /TDR\/STDR No \S+ dated .+? will be (?:rolled over|credited to)|Your transaction \w+ INR [\d,.]+ failed|hold for (?:Rs\.?|INR) ?[\d,.]+ (?:has been removed|created)|has been closed and proceeds|particulars has been updated|KYC details has been updated|has become Inoperative|fund transfer transaction to .+? is pending/i, info: "Not a transaction: a hold, a deposit notice, an account change or a failed or pending attempt." },

  // ── IDFC FIRST ──
  {
    name: "idfc_card_spend",
    orgs: ["idfcfirst"],
    re: new RegExp(String.raw`(?<cur>INR|USD) (?<amt>${AMT.slice(1, -1)}) spent on your IDFC FIRST BANK Credit Card ending XX(?<card>\d{4}) at (?<m>.+?) on (?<day>\d{1,2}[- ][A-Za-z]{3}[- ]\d{4})(?: at (?<time>\d{1,2}:\d{2} ?[AP]M))? ?\. (?:Available Limit: INR|Avbl\. Credit Limit: Rs\.?) ?(?<limit>${AMT.slice(1, -1)})`, "i"),
    read: (g) => cardDebit(g, g.m, g.limit),
  },
  {
    name: "idfc_card_payment",
    orgs: ["idfcfirst"],
    re: new RegExp(String.raw`Payment of Rs\.? (?<amt>${AMT.slice(1, -1)}) was received on your .{0,40}?Credit Card ending with XX(?<card>\d{4}) on (?<day>\d{1,2}[- ][A-Za-z]{3}[- ]\d{4}|\d{2}-\d{2}-\d{4})`),
    read: (g) => cardCredit(g, "payment_received"),
  },
  { name: "idfc_info", orgs: ["idfcfirst"], re: /updated the daily limit|international usage on your IDFC FIRST Bank Credit Card|card controls and\/or transaction limit settings have been/, info: "Card settings, not a transaction." },

  // ── Kotak ──
  {
    name: "kotak_card_spend",
    orgs: ["kotak"],
    re: new RegExp(String.raw`A Transaction of INR (?<amt>${AMT.slice(1, -1)}) has been done on your Kotak Bank Credit Card No\. ?xx(?<card>\d{4}) at (?<m>.+?) on (?<day>\d{1,2}-[A-Za-z]{3}-\d{4})\. The available Credit Limit in your Card Account is Rs\.? ?(?<limit>${AMT.slice(1, -1)})`, "i"),
    read: (g) => cardDebit(g, g.m, g.limit),
  },
  {
    name: "kotak_card_payment",
    orgs: ["kotak"],
    re: new RegExp(String.raw`Thank you for your payment of Rs\.? ?(?<amt>${AMT.slice(1, -1)}) for your Kotak Credit Card ending with xx(?<card>\d{4}) on (?<day>\d{1,2}-[A-Za-z]{3}-\d{4})`, "i"),
    read: (g) => cardCredit(g, "payment_received"),
  },
  {
    name: "kotak_card_refund",
    orgs: ["kotak"],
    re: new RegExp(String.raw`received merchant credit refund on your Kotak Bank Credit Card ending x(?<card>\d{4}) for INR (?<amt>${AMT.slice(1, -1)}) on (?<day>\d{1,2}-[A-Za-z]{3}-\d{4}) from (?<m>.+?)\.`, "i"),
    read: (g) => cardCredit(g, "refund", g.m),
  },
  {
    name: "kotak_imps",
    orgs: ["kotak"],
    re: new RegExp(String.raw`your account xx(?<acct>\d{4}) is debited for Rs\. ?(?<amt>${AMT.slice(1, -1)}) on (?<day>\d{2}-\d{2}-\d{2,4}) towards IMPS\..{0,400}?Beneficiary Name: (?<m>.{1,80}?) Beneficiary Account No.{0,200}?IMPS Reference No: (?<ref>\d+)`, "i"),
    read: (g) => ({ ...accountMove(g, "debit", undefined), merchant: g.m!.trim(), referenceNo: g.ref!, paymentMode: "net_banking" as const }),
  },
  {
    name: "kotak_nach_credit",
    orgs: ["kotak"],
    re: new RegExp(String.raw`Your account X+(?<acct>\d{4}) has been credited with payment received via NACH/ECS.{0,200}?Remitter ?: (?<m>.{1,120}?) Amount: Rs\. ?(?<amt>${AMT.slice(1, -1)}) Transaction date ?: (?<day>\d{2}/\d{2}/\d{4})`, "i"),
    read: (g) => ({ ...accountMove(g, "credit", undefined), merchant: g.m!.trim() }),
  },

  // ── RBL ──
  {
    name: "rbl_card_spend",
    orgs: ["rbl"],
    re: new RegExp(String.raw`(?<cur>INR|USD) ?(?<amt>${AMT.slice(1, -1)}) spent at (?<m>.+?) on RBL Bank credit card \((?<card>\d{4})\) on (?<day>\d{2}-\d{2}-\d{4})\.? ?AVL limit- INR ?(?<limit>${AMT.slice(1, -1)})`, "i"),
    read: (g) => cardDebit(g, g.m, g.limit),
  },
  {
    name: "rbl_card_charge",
    orgs: ["rbl"],
    re: new RegExp(String.raw`A charge of (?<cur>INR|USD) (?<amt>${AMT.slice(1, -1)}) has been initiated on your RBL Credit card ending with (?<card>\d{4}) at (?<m>.+?) on (?<day>\d{2}-\d{2}-\d{4}) at (?<time>\d{1,2}:\d{2}:\d{2} ?[ap]m) IST\. Your available limit is INR (?<limit>${AMT.slice(1, -1)})`, "i"),
    read: (g) => cardDebit(g, g.m, g.limit),
  },
  { name: "rbl_payment", orgs: ["rbl"], re: /payment of Rs\.? ?[\d,.]+ has been received towards your RBL Bank Credit Card ending with \d{2} |Following are your payment details: Amount: INR [\d,.]+ Date: .+? Card No\.: \(X+\d{2}\)/, info: "A card payment, but RBL gives only two digits of the card, so Arth can't tell which card it is." },
  { name: "rbl_info", orgs: ["rbl"], re: /Transaction settings on your RBL Bank Credit Card/, info: "Card settings, not a transaction." },

  // ── OneCard (cards issued with partner banks) ──
  {
    name: "onecard_spend",
    orgs: ["onecard"],
    re: new RegExp(String.raw`Credit Card ending in (?<card>\d{4}) was used to make a payment\. Amount: (?:₹|INR) ?(?<amt>${AMT.slice(1, -1)}) Merchant: (?<m>.+?) Date: (?<day>\d{2}/\d{2}/\d{4}) Time: (?<time>\d{1,2}:\d{2}:\d{2})`),
    read: (g) => cardDebit(g, g.m),
  },

  { name: "paytm_bill", orgs: ["wallet:paytm.com"], re: /Credit Card Bill (?:Due )?Card Provider/, info: "A bill reminder from Paytm, not a transaction." },

  // ── Pluxee (meal card). The receipt gives the day without a year ("8:11,10 Dec"). ──
  {
    name: "pluxee_spend",
    orgs: ["wallet:pluxee.in"],
    re: new RegExp(String.raw`You(?:’|')ve made a payment of ₹ ?(?<amt>${AMT.slice(1, -1)}) at (?<m>.{1,120}?) ?\. Please call.{0,800}?(?<time>\d{1,2}:\d{2}) ?, ?(?<day>\d{1,2} [A-Za-z]{3,9})\b.{0,800}?\b[A-Za-z]+ \d{6}-x+-(?<card>\d{4})(?:.{0,800}?Updated Account Balance[^\d₹]{0,20}₹ ?(?<bal>${AMT.slice(1, -1)}))?`, "i"),
    read: (g) => ({
      ...base,
      amount: g.amt,
      direction: "debit" as const,
      type: "debit" as TransactionType,
      last4: g.card!,
      accountType: "wallet" as const,
      date: g.day,
      time: g.time,
      merchant: g.m?.trim() || null,
      balance: parseAmount(g.bal),
      paymentMode: "wallet" as const,
    }),
  },
  { name: "pluxee_load", orgs: ["wallet:pluxee.in"], re: /Your Pluxee Card has been successfully loaded with/i, info: "A Pluxee top-up. The email has no card number, so Arth leaves it to the SMS." },

  // ── DCB ──
  {
    name: "dcb_account_move",
    orgs: ["dcb"],
    re: new RegExp(String.raw`Your (?:DCB Account Number|account number) \*+(?<acct>\d{4}) (?:was|is) (?<dir>debited|credited) (?:with|by) INR (?<amt>${AMT.slice(1, -1)}) on (?<day>\d{2}-\d{2}-\d{4}) (?<time>\d{1,2}:\d{2}:\d{2} ?[AP]M) IST ?(?:(?:at|by) (?<info>.+?) )?\. Available Bal is INR (?<bal>${AMT.slice(1, -1)})`),
    read: (g) => {
      const info = (g.info ?? "").trim();
      const name = info.includes("/") ? info.split("/").filter(Boolean).slice(-2, -1)[0] ?? info : info;
      return { ...accountMove(g, g.dir === "credited" ? "credit" : "debit", undefined), merchant: name.trim() || null, paymentMode: info.startsWith("VS/") ? ("debit_card" as const) : null };
    },
  },
];

/** Reads an alert with the layouts for this sender. */
/**
 * A day written without a year ("10 Dec"): the year it was sent in, or the one before for a
 * December payment emailed in January.
 */
function dayWithoutYear(s: string, sentAt: number): string | null {
  const m = /^(\d{1,2}) ([A-Za-z]{3,9})$/.exec(s.trim());
  const mon = m ? monthOf(m[2]) : null;
  if (!m || !mon) return null;
  const sent = new Date(sentAt + 330 * 60_000);
  const year = sent.getUTCFullYear() - (mon > sent.getUTCMonth() + 1 ? 1 : 0);
  return iso(year, mon, Number(m[1]));
}

/** Reads an alert with the layouts for this sender. `sentAt` (ms) dates a day written without a year. */
export function readWithBankLayouts(orgId: string | null | undefined, rawText: string, sentAt: number | null = null): BankReadResult {
  if (!orgId) return { kind: "none" };
  const text = normaliseAlertText(rawText);
  for (const l of LAYOUTS) {
    if (!l.orgs.includes(orgId)) continue;
    const m = l.re.exec(text);
    if (!m) continue;
    if (l.info) return { kind: "info", reason: l.info, layout: l.name };
    const g = (m.groups ?? {}) as G;
    const r = l.read!(g);
    const amount = parseAmount(r.amount);
    const date = r.date ? (parseDay(r.date) ?? dayWithoutYear(r.date, sentAt ?? Date.now())) : null;
    if (amount == null || !date || !/^\d{3,4}$/.test(r.last4 ?? "")) continue;
    return {
      kind: "read",
      read: {
        ...r,
        amount,
        currency: r.currency ?? "INR",
        date,
        time: parseTime(r.time),
        merchant: r.merchant ? r.merchant.replace(/\s+/g, " ").trim().slice(0, 120) || null : null,
        sentence: m[0],
        layout: l.name,
      },
    };
  }
  return { kind: "none" };
}

/** Layout names, for tests: each must have a made-up example. */
export const LAYOUT_NAMES = LAYOUTS.map((l) => l.name);
