import { extractText, extractRows } from "expo-pdf-text-extract";
import type { ImportFormat } from "./reconciliation-crud";
import type { StatementRow } from "./statement-matcher";
import { type ParsedStatement, ParseError } from "./xls-parser";

// ─── Password error ────────────────────────────────────────────────────────────

export class PdfPasswordError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PdfPasswordError";
  }
}

// ─── Text / row extraction ────────────────────────────────────────────────────

export async function extractPdfText(
  fileUri: string,
  password?: string,
): Promise<string> {
  try {
    return await extractText(fileUri, password);
  } catch (err: any) {
    throw mapNativeError(err, password);
  }
}

async function extractPdfRows(
  fileUri: string,
  password?: string,
): Promise<string[][]> {
  try {
    return await extractRows(fileUri, password);
  } catch (err: any) {
    throw mapNativeError(err, password);
  }
}

function mapNativeError(err: any, password?: string): Error {
  const code: string | undefined = err?.code;
  if (code === "PASSWORD_REQUIRED") return new PdfPasswordError("This PDF is password-protected.");
  if (code === "INCORRECT_PASSWORD") return new PdfPasswordError("Wrong password — please try again.");
  if (code === "FILE_NOT_FOUND") return new ParseError("Could not find the PDF file. Please try picking it again.");
  if (code === "CORRUPT_PDF") return new ParseError("This PDF appears to be corrupted or in an unsupported format.");
  return new ParseError("Could not open the PDF file. It may be corrupted or in an unsupported format.");
}

// ─── Date parsing ─────────────────────────────────────────────────────────────

const MONTH_MAP: Record<string, string> = {
  jan:"01", feb:"02", mar:"03", apr:"04", may:"05", jun:"06",
  jul:"07", aug:"08", sep:"09", oct:"10", nov:"11", dec:"12",
};

function parsePdfDate(raw: string): string | null {
  const s = raw.trim();
  // dd/mm/yyyy or dd-mm-yyyy
  const dmy4 = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
  if (dmy4) return `${dmy4[3]}-${dmy4[2].padStart(2,"0")}-${dmy4[1].padStart(2,"0")}`;
  // dd.mm.yyyy (ICICI savings)
  const dDot = s.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/);
  if (dDot) return `${dDot[3]}-${dDot[2].padStart(2,"0")}-${dDot[1].padStart(2,"0")}`;
  // dd/mm/yy or dd-mm-yy
  const dmy2 = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2})$/);
  if (dmy2) return `${2000 + parseInt(dmy2[3])}-${dmy2[2].padStart(2,"0")}-${dmy2[1].padStart(2,"0")}`;
  // dd Mon yyyy  e.g. "02 Apr 2026"
  const dMonY = s.match(/^(\d{1,2})\s+([A-Za-z]{3})\s+(\d{4})$/);
  if (dMonY) {
    const m = MONTH_MAP[dMonY[2].toLowerCase()];
    if (m) return `${dMonY[3]}-${m}-${dMonY[1].padStart(2,"0")}`;
  }
  // dd Mon yy  e.g. "02 May 26"
  const dMonYY = s.match(/^(\d{1,2})\s+([A-Za-z]{3})\s+(\d{2})$/);
  if (dMonYY) {
    const m = MONTH_MAP[dMonYY[2].toLowerCase()];
    if (m) return `${2000 + parseInt(dMonYY[3])}-${m}-${dMonYY[1].padStart(2,"0")}`;
  }
  // dd-Mon-yy or dd-Mon-yyyy  e.g. "25-Apr-2026"
  const dMonDash = s.match(/^(\d{1,2})-([A-Za-z]{3})-(\d{2,4})$/);
  if (dMonDash) {
    const m = MONTH_MAP[dMonDash[2].toLowerCase()];
    const yr = dMonDash[3].length === 2 ? 2000 + parseInt(dMonDash[3]) : parseInt(dMonDash[3]);
    if (m) return `${yr}-${m}-${dMonDash[1].padStart(2,"0")}`;
  }
  // ISO already
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  return null;
}

// ─── Amount parsing ───────────────────────────────────────────────────────────

function parsePdfAmount(s: string): number | null {
  // Extract the first decimal number from the string (handles "C 937.05", "9,144.68 CR", etc.)
  const match = s.replace(/[₹\s]/g, "").match(/([\d,]+\.\d{2})/);
  if (!match) return null;
  const n = parseFloat(match[1].replace(/,/g, ""));
  return isNaN(n) || n < 0 ? null : n;
}

// ─── Direction helpers ────────────────────────────────────────────────────────

function balanceDelta(prev: number | null, next: number): "debit" | "credit" | null {
  if (prev === null) return null;
  return next > prev ? "credit" : "debit";
}

/** Taking back money given earlier (a cashback or a refund): money out, though the words say otherwise. */
const CLAWBACK = /\b(cash ?back|cb|rewards?|refund)\s+(rev|rvsl|reversal|reversed|recovery|clawback)\b|\breversal of (cash ?back|cb|rewards?|refund)\b/;

function directionFromText(text: string): "debit" | "credit" | null {
  const n = text.toLowerCase();
  if (CLAWBACK.test(n)) return "debit";
  const creditKw = [
    // Payments received / bill payments
    "payment received", "bill payment received", "bbps payment received",
    "pymnt rcvd", "pmt rcvd",
    // Refunds / reversals / corrections
    "refund", "reversal", "chargeback", "dispute credit", "disputed amount",
    "correction credit", "excess charged", "waiver",
    // Cashback / rewards
    "cashback", "cash back", "reward", "loyalty credit", "bonus credit",
    // Interest / dividends
    "interest credit", "credit interest", "savings interest", "interest earned",
    "interest on deposit", "int cr", "int. cr", "interest paid",
    "dividend", "div credit", "div cr",
    // Salary / pension / stipend
    "salary", "sal cr", "payroll", "stipend", "pension credit", "epf credit",
    // Bank transfers inward (NEFT / IMPS / RTGS / UPI)
    "neft credit", "neft cr", "neft transfer from", "transfer from",
    "imps credit", "imps cr",
    "rtgs credit", "rtgs cr",
    "upi/cr/", "upi/p2p/", "upi/p2a/", "upi credit",
    "by transfer", "by clearing", "by order",
    "incoming", "inward", "credited by", "credit by",
    // ACH / NACH / ECS inward (dividends, pension, mutual fund redemptions)
    "ach/", "nach credit", "achcr", "ecs credit", "ecs cr",
    "mutual fund", "mf redemption", "redemption credit",
    // Insurance / claim credits
    "claim credit", "insurance credit", "maturity credit",
    // Miscellaneous bank credits
    "forex refund", "tds refund", "gst refund", "income tax refund",
    "sweep in", "fd maturity", "rd maturity", "od transfer in",
  ];
  const debitKw = [
    // Point-of-sale / purchases
    "purchase", "pos ", "pos/", "merchant payment",
    // ATM / cash
    "atm ", "atm/", "cash withdrawal", "withdrawal",
    // Bank transfers outward
    "neft debit", "neft dr", "imps debit", "imps dr",
    "rtgs debit", "rtgs dr",
    "upi/dr/", "upi/p2m/", "upi debit",
    "to transfer", "outward", "transfer to",
    // EMI / loan
    "emi ", "emi/", "loan a/c payment", "mb/part loan", "loan repayment",
    // Bill payments from account
    "payment to", "bill pay", "utility payment",
    // CC payment from savings is a debit on savings side
    "creditcard payment", "credit card payment", "cc payment",
    // NACH / ECS outward
    "nach debit", "nach dr", "ecs debit", "ecs dr",
    // Charges / fees
    "annual fee", "late fee", "overlimit fee", "processing fee",
    "service charge", "bank charge", "gst charge",
    // Sweep / FD booking
    "sweep out", "fd booking", "od transfer out",
  ];
  if (creditKw.some((k) => n.includes(k))) return "credit";
  if (debitKw.some((k) => n.includes(k))) return "debit";
  return null;
}

/**
 * A card statement's line with no Dr/Cr, no sign and no balance: purchases are the rule, so only
 * words that only a credit has make it one. A payment towards the card ("BPPY PYMT", "PAYMENT
 * THANK YOU", "BBPS"), cashback written short ("CB"). Never used on a line with a balance: there the
 * balance says which way the money went, and on a bank account a card payment is money out.
 */
const CARD_CREDIT = /\b(pymt|pmt|bbps|thank you)\b|\bpayment\s*(-\s*)?(received|recd|rcvd|thank)|\bcb\b/;

/**
 * The statement is a credit card's: only then do CARD_CREDIT's words mean money in. A bank PDF with
 * no balance column has lines like "BBPS ELECTRICITY" or "UPI PYMT TO SHOP" that are money out.
 */
// Only what a card statement's summary has. Not "credit card" or "card no" alone: a bank's footer
// offers credit cards, and a debit card's POS lines say "card no".
const CARD_STATEMENT = /minimum\s*((amount|payment)\s*)?due|total\s*((amount|payment)\s*)?due|payment\s*due\s*date|credit\s*limit/i;
export function looksLikeCardStatement(text: string): boolean {
  // Only the statement's own headings, not its transactions: a bank line "CREDIT CARD PAYMENT"
  // doesn't make the bank's statement a card's.
  const outside = text
    .split("\n")
    .filter((l) => !/^\s*\d{1,2}[-\/. ](\d{1,2}|[A-Za-z]{3})[-\/. ]\d{2,4}/.test(l))
    .join("\n");
  return CARD_STATEMENT.test(outside);
}

function lineDirection(text: string, card: boolean): "debit" | "credit" {
  const kw = directionFromText(text);
  if (kw) return kw;
  return card && CARD_CREDIT.test(text.toLowerCase()) ? "credit" : "debit";
}

// ─── Universal structured-row parser ─────────────────────────────────────────
//
// Works on the coordinate-extracted rows from extractRows().
// Each row is an array of column strings, split by 15pt X-gaps in the PDF.
//
// Algorithm per row:
//  1. Find the leftmost column that parses as a date (up to col 4)
//  2. Scan from right for decimal amounts (ignoring DR/CR/+ markers)
//     – 1 decimal amount  → that's the transaction amount (CC, no balance)
//     – 2 decimal amounts → first = tx amount, second = running balance
//     – 3+ decimals       → treat last as balance, find non-zero of the two before it
//  3. Direction: CR/DR markers → +/- sign column → balance delta → narration keywords
//  4. Narration: columns between date and first amount, excluding time, markers, serials

const GLUED_DATE = /^(\d{1,2}[-\/.]\d{1,2}[-\/.](?:\d{4}|\d{2}))(?=[A-Za-z])(.+)$/;
const AMOUNT = "\\d{1,3}(?:,\\d{2,3})*\\.\\d{2}";
const GLUED_AMOUNTS = new RegExp(`^(${AMOUNT})(${AMOUNT})$`);

/**
 * Some statements (SBI and Axis savings) set their columns so close that the 15pt gap rule keeps
 * the date and the narration in one cell ("11-11-26UPI/DR/…"), and Axis the amount and the balance
 * ("1,234.5612,345.67"). Split them back. Amounts always have two decimals, so a pair splits one way.
 */
export function splitGluedCells(cols: string[]): string[] {
  return cols.flatMap((c) => {
    const d = c.match(GLUED_DATE);
    if (d) return [d[1], d[2]];
    const two = c.trim().match(GLUED_AMOUNTS);
    if (two) return [two[1], two[2]];
    return [c];
  });
}

export function parseStructuredRows(
  rawRows: string[][],
  /** A credit card's statement. Left out, the statement's own text says (looksLikeCardStatement). */
  opts: { card?: boolean } = {},
): { rows: StatementRow[]; closing: number | null } {
  const allRows = rawRows.map(splitGluedCells);
  const card = opts.card ?? looksLikeCardStatement(allRows.map((r) => r.join(" ")).join("\n"));
  const results: StatementRow[] = [];
  let prevBalance: number | null = null;
  let closing: number | null = null;
  /** Lines a narration may still wrap onto (the last row's, until a dated row or something else). */
  let wrapLeft = 0;
  /** The table has a cashback or points column (Axis cards): the amount after the spend isn't a balance. */
  let rewardColumn = false;

  const isTime = (s: string) => /^\d{2}:\d{2}$/.test(s.trim());
  const isSign = (s: string) => /^[+\-]$/.test(s.trim());
  const isDirMark = (s: string) => /^(DR|CR)$/i.test(s.trim());
  const isTinyGlyph = (s: string) => s.trim().length <= 1;
  const isLongSerial = (s: string) => /^\d{7,}$/.test(s.trim()); // 7+ digit serial/ref numbers

  for (const cols of allRows) {
    const rowFlat = cols.join(" ");

    // A page footer, a page's header or a summary ends the narration above it.
    const flatTrim = rowFlat.trim();
    if (/\bamount\b/i.test(rowFlat) && /\b(cashback|reward|points)\b/i.test(rowFlat)) rewardColumn = true;
    if (/^page\s*(no\.?\s*)?\d+/i.test(flatTrim) || /\bpage\s*\d+\s*(of|\/)\s*\d+/i.test(flatTrim) || /^\**\s*(summary|end of statement)/i.test(flatTrim)) {
      wrapLeft = 0;
      continue;
    }
    // A page header's lines ("Customer ID : …", "Statement of Account", "SOME BANK LTD"), not a
    // narration wrapping ("CC STATEMENT PAYMENT", "XYZ BRANCH").
    if (
      /^\s*(statement|customer|branch|generated|address|ifsc|account\s*(no|number|type))\b/i.test(rowFlat) ||
      /\bstatement of account\b|\bbank\s+(ltd|limited)\b/i.test(rowFlat)
    ) wrapLeft = 0;

    // ── Opening/closing balance marker rows (no transaction to extract) ──
    // B/F (Balance Forward) — ICICI Savings: date | "B/F" | opening_balance
    // Opening Balance — Axis Bank: "Opening Balance" | amount
    // Your Opening Balance — SBI: "Your Opening Balance on DD-MM-YY: amount"
    if (/\bB[\/\.]F\b/i.test(rowFlat) || /(?:your\s+)?opening\s+balance/i.test(rowFlat)) {
      // Banks repeat it in every page's header: only the first, before any transaction, is the opening.
      if (results.length === 0) {
        for (const c of cols) {
          const n = parsePdfAmount(c);
          if (n !== null) { prevBalance = n; break; }
        }
      }
      wrapLeft = 0;
      continue;
    }
    // Closing balance rows — skip but capture balance (last real txn already captured it)
    if (/(?:your\s+)?closing\s+balance/i.test(rowFlat)) {
      wrapLeft = 0;
      for (let i = cols.length - 1; i >= 0; i--) {
        const n = parsePdfAmount(cols[i]);
        if (n !== null && n >= 0) { closing = n; break; }
      }
      continue;
    }

    // ── 1. Date ──
    let dateIdx = -1;
    let parsedDate: string | null = null;
    for (let i = 0; i < Math.min(cols.length, 6); i++) {
      // HDFC CC puts "02/04/2026|" with a pipe — strip everything from | onward
      const raw = cols[i].split("|")[0].trim();
      const d = parsePdfDate(raw);
      if (d) { dateIdx = i; parsedDate = d; break; }
    }
    if (dateIdx === -1 || !parsedDate) {
      // A narration wrapped onto the next line: one column of text, no amount.
      const last = results[results.length - 1];
      if (wrapLeft > 0 && last && cols.length === 1 && parsePdfAmount(cols[0]) === null) {
        last.narration = `${last.narration} ${cols[0].trim()}`.replace(/\s{2,}/g, " ").trim();
        wrapLeft--;
      } else {
        wrapLeft = 0;
      }
      continue;
    }
    wrapLeft = 0;

    // An amount before the date: another table (a deposit's details, a summary), not a transaction.
    if (cols.slice(0, dateIdx).some((c) => parsePdfAmount(c) !== null)) continue;

    // ── 2. Amounts ──
    // Zeros are kept: "0.00" in the other column still says where the balance column is.
    const allAmts: Array<{ idx: number; val: number }> = [];
    for (let i = dateIdx + 1; i < cols.length; i++) {
      const c = cols[i].trim();
      if (isDirMark(c) || isSign(c) || isTinyGlyph(c)) continue;
      const n = parsePdfAmount(c);
      if (n !== null) allAmts.push({ idx: i, val: n });
    }
    const decimalAmts = allAmts.filter((a) => a.val > 0);
    if (!decimalAmts.length) continue;

    let txAmount: number;
    let balance: number | null = null;

    if (allAmts.length >= 3) {
      // Savings style: withdrawal | deposit | balance. The balance may be 0.00.
      balance = allAmts[allAmts.length - 1].val;
      const d = allAmts[allAmts.length - 3].val;
      const c2 = allAmts[allAmts.length - 2].val;
      txAmount = d > 0 ? d : c2;
    } else if (decimalAmts.length === 1) {
      txAmount = decimalAmts[0].val;
    } else {
      txAmount = decimalAmts[0].val;
      balance = decimalAmts[1].val;
    }

    // ── 3. Direction ──
    const rowText = cols.join(" ");
    const hasCR = /\bCR\b/i.test(rowText);
    // Exclude "0.00 Dr" / "1,234.56 Dr" balance suffixes — only match DR when
    // NOT immediately preceded by a decimal amount (e.g. "0.00 Dr" is a balance
    // annotation, not a direction marker).
    const hasDR = /(?<![\d,]\s*)\bDR\b/i.test(rowText);
    // "+" alone in a column, or written onto the amount ("+ ₹4,117.00", "+4,117.00"): money in.
    const hasPlus = cols.some((c) => isSign(c) && c.trim() === "+") || /^\+/.test(cols[decimalAmts[0].idx].trim());
    const kwDirection = directionFromText(rowText);

    // Card statements that mark the amount itself ("1,234.56 Dr" | cashback "12.34 Cr"): that
    // mark is the direction. Under a cashback or points column the amount after it isn't a balance.
    const ownMark = allAmts.length <= 2 ? cols[decimalAmts[0].idx].trim().match(/\d\s*(Dr|Cr)\.?$/i) : null;
    if (ownMark && rewardColumn) balance = null;

    let direction: "debit" | "credit";
    if (ownMark) {
      direction = ownMark[1].toLowerCase() === "cr" ? "credit" : "debit";
    } else if (hasCR && !hasDR) {
      direction = "credit";
    } else if (hasDR) {
      // Keyword match (e.g. "cashback", "refund") overrides the DR marker —
      // handles narrations like "CASHBACK CREDIT ... 0.00 Dr" where "Dr" is a
      // balance suffix rather than a true debit indicator.
      direction = kwDirection === "credit" ? "credit" : "debit";
    } else if (hasPlus) {
      direction = "credit";
    } else if (balance !== null) {
      direction = balanceDelta(prevBalance, balance) ?? kwDirection ?? "debit";
    } else {
      direction = lineDirection(rowText, card);
    }

    // ── 4. Narration ──
    const amtSet = new Set(allAmts.map((a) => a.idx));
    const narration = cols
      .slice(dateIdx + 1)
      .filter((c, ri) => {
        const absIdx = dateIdx + 1 + ri;
        if (amtSet.has(absIdx)) return false;
        const v = c.trim();
        if (isTime(v)) return false;
        if (isSign(v)) return false;
        if (isDirMark(v)) return false;
        if (isTinyGlyph(v)) return false;
        if (isLongSerial(v)) return false;
        return true;
      })
      .join(" ")
      .trim()
      .replace(/\s{2,}/g, " ");

    if (txAmount > 0) {
      results.push({ date: parsedDate, amount: txAmount, direction, narration });
      wrapLeft = 3;
    }
    if (balance !== null) { prevBalance = balance; closing = balance; }
  }

  return { rows: results, closing };
}

// ─── Fallback: raw-text regex parser (used if extractRows fails) ───────────────
//
// Kept as a safety net for PDFs where coordinate extraction is unreliable
// (scanned-to-text, oddly ordered glyphs, etc.).

function parseRawTextFallback(
  rawText: string
): { rows: StatementRow[]; closing: number | null } {
  const card = looksLikeCardStatement(rawText);
  const rows: StatementRow[] = [];
  let prevBalance: number | null = null;
  let closing: number | null = null;

  // Strip (cid:N) PDF encoding artifacts (Axis Bank statements)
  rawText = rawText.replace(/\(cid:\d+\)/g, " ").replace(/\s{2,}/g, " ");

  const lines = rawText.split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 3 && !l.startsWith("--- PAGE ---"));

  // Primary: anchored — date at start of line (optionally preceded by digits)
  const dateReAnchored = /^(?:\d+\s+)?(\d{1,2}[\/\-\.]\d{1,2}[\/\-\.]\d{2,4}|\d{1,2}\s+[A-Za-z]{3}\s+\d{2,4})\|?(?:\s+\d{2}:\d{2})?\s+(.+)$/;
  // Fallback: relaxed — date anywhere in the line (handles ICICI CC where sidebar
  // marketing text like "8%", "Others-84% Dining-1%" precedes the transaction date)
  const dateReRelaxed = /(?:^|\s)(\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4})\|?(?:\s+\d{2}:\d{2})?\s+(.+)$/;

  for (const line of lines) {
    // Opening/closing balance header lines — seed prevBalance, don't emit a row
    if (/(?:your\s+)?opening\s+balance|\bB\/F\b/i.test(line)) {
      const nums = (line.match(/([\d,]+\.\d{2})/g) ?? []).map((s) => parseFloat(s.replace(/,/g, ""))).filter((n) => !isNaN(n));
      if (nums.length) prevBalance = nums[0];
      continue;
    }
    if (/(?:your\s+)?closing\s+balance/i.test(line)) {
      const nums = (line.match(/([\d,]+\.\d{2})/g) ?? []).map((s) => parseFloat(s.replace(/,/g, ""))).filter((n) => !isNaN(n));
      if (nums.length) closing = nums[nums.length - 1];
      continue;
    }

    const dm = line.match(dateReAnchored) ?? line.match(dateReRelaxed);
    if (!dm) continue;
    const date = parsePdfDate(dm[1]);
    if (!date) continue;
    const rest = dm[2];
    const amounts = (rest.match(/([\d,]+\.\d{2})/g) ?? [])
      .map((m) => parseFloat(m.replace(/,/g, "")))
      .filter((n) => !isNaN(n) && n > 0);
    if (!amounts.length) continue;

    const balance = amounts.length >= 2 ? amounts[amounts.length - 1] : null;
    const txAmt = amounts.length >= 2 ? amounts[amounts.length - 2] : amounts[0];
    const narration = rest.replace(/([\d,]+\.\d{2})/g, "").replace(/\b(DR|CR)\b/gi, "").trim().replace(/\s{2,}/g, " ");

    const hasCR = /\bCR\b/i.test(rest);
    const hasDR = /(?<![\d,]\s*)\bDR\b/i.test(rest);
    const hasPlus = /\+\s*(?:[^\d]|$)/.test(rest);
    const kwDir = directionFromText(narration);

    let direction: "debit" | "credit";
    if (hasCR && !hasDR) direction = "credit";
    else if (hasDR) direction = kwDir === "credit" ? "credit" : "debit";
    else if (hasPlus) direction = "credit";
    else if (balance !== null) direction = balanceDelta(prevBalance, balance) ?? kwDir ?? "debit";
    else direction = lineDirection(narration, card);

    if (txAmt > 0) rows.push({ date, amount: txAmt, direction, narration });
    if (balance !== null) { prevBalance = balance; closing = balance; }
  }

  return { rows, closing };
}

// ─── Bank / account detection ─────────────────────────────────────────────────

// ─── A statement with no transactions ─────────────────────────────────────────

const DATE_TOKEN = String.raw`(\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4}|\d{1,2}[\s\-][A-Za-z]{3}[\s\-]\d{2,4})`;

/** "Statement Period : 01-11-2026 To 30-11-2026", "Statement From: 01/11/2026 To 30/11/2026". */
export function statementPeriod(text: string): { startDate: string; endDate: string } | null {
  const m = text.match(new RegExp(String.raw`(?:period|from)\s*:?\s*(?:from\s*)?${DATE_TOKEN}\s*(?:to|-|–)\s*${DATE_TOKEN}`, "i"));
  if (!m) return null;
  const startDate = parsePdfDate(m[1].replace(/[\s-](?=[A-Za-z])|(?<=[A-Za-z])[\s-]/g, " "));
  const endDate = parsePdfDate(m[2].replace(/[\s-](?=[A-Za-z])|(?<=[A-Za-z])[\s-]/g, " "));
  return startDate && endDate && startDate <= endDate ? { startDate, endDate } : null;
}

/** A summary header's money columns, in order. */
type SummaryCol = "opening" | "closing" | "moved" | null;
function summaryCol(cell: string): SummaryCol {
  if (/opening\s+balance/i.test(cell)) return "opening";
  if (/closing\s+balance/i.test(cell)) return "closing";
  if (/\b(debits?|credits?|withdrawals?|deposits?)\b/i.test(cell)) return "moved";
  return null;
}

/**
 * A statement whose period had no transactions: its period and closing balance. Kept only when:
 *  - its opening and closing balances are both there and equal, as they must be when nothing happened;
 *  - a summary's debit and credit totals, if it shows them, are zero;
 *  - no line anywhere has a date and an amount together, which would be a transaction Arth
 *    couldn't read (a month whose transactions cancel out also leaves the balance unchanged).
 */
export function readQuietStatement(rows: string[][], text: string): { startDate: string; endDate: string; closing: number } | null {
  const period = statementPeriod(text);
  if (!period) return null;

  // A transaction-shaped line: a cell that starts with a date, and an amount on the same line.
  const startsWithDate = new RegExp(String.raw`^\s*${DATE_TOKEN}(?![\d/.\-])`);
  const dated = rows.some(
    (r) => r.some((c) => startsWithDate.test(c)) && r.some((c) => parsePdfAmount(c) !== null),
  );
  if (dated) return null;

  let opening: number | null = null;
  let closing: number | null = null;

  // A summary table: "Opening Balance | [Debits | Credits |] Closing Balance" with the figures on
  // a row below. The header's money columns are matched, in order, to the row's last figures.
  const headerIdx = rows.findIndex((r) => r.some((c) => /opening\s+balance/i.test(c)) && r.some((c) => /closing\s+balance/i.test(c)));
  const cols = headerIdx >= 0 ? rows[headerIdx].map(summaryCol).filter((c): c is Exclude<SummaryCol, null> => c !== null) : [];
  // Both headings in cells of their own; merged into one cell, the figures can't be told apart.
  if (cols.includes("opening") && cols.includes("closing")) {
    for (const r of rows.slice(headerIdx + 1, headerIdx + 4)) {
      const amts = r.map(parsePdfAmount).filter((n): n is number => n !== null);
      if (amts.length < cols.length) continue;
      const vals = amts.slice(amts.length - cols.length);
      if (vals.some((v, i) => cols[i] === "moved" && v !== 0)) return null;
      opening = vals[cols.indexOf("opening")];
      closing = vals[cols.lastIndexOf("closing")];
      break;
    }
  }
  // Or written out: "Opening Balance: 5,000.00" … "Closing Balance: 5,000.00".
  if (opening === null || closing === null) {
    const o = text.match(/opening\s+balance\s*[:\-]?\s*(?:₹|rs\.?|inr)?\s*([\d,]+\.\d{2})/i);
    const c = text.match(/closing\s+balance\s*[:\-]?\s*(?:₹|rs\.?|inr)?\s*([\d,]+\.\d{2})/i);
    if (o && c) {
      opening = parsePdfAmount(o[1]);
      closing = parsePdfAmount(c[1]);
    }
  }
  if (opening == null || closing == null || !Number.isFinite(opening) || !Number.isFinite(closing) || Math.abs(opening - closing) > 0.005) return null;
  return { ...period, closing };
}

/** A depository's or registrar's holdings statement, not a bank's. */
export function looksLikeCas(text: string): boolean {
  const t = text.toLowerCase();
  if (/cas id\s*:/.test(t)) return true;
  // A depository's statement lists holdings by ISIN under an NSDL or CDSL header; a bank's
  // combined statement (savings, FD and a linked demat) may share the title but not those.
  // A registrar's mutual fund CAS (CAMS, KFintech) lists folios and ISINs without a depository header.
  if (!t.includes("consolidated account statement") || !/\bisin\b/.test(t)) return false;
  return /\b(nsdl|cdsl|cams|kfintech|karvy)\b/.test(t) || /\bfolio/.test(t);
}

/** Banks by the first four letters of their IFSC. */
const IFSC_BANKS: Record<string, string> = {
  HDFC: "HDFC", ICIC: "ICICI", UTIB: "Axis", SBIN: "SBI", IDFB: "IDFC FIRST", KKBK: "Kotak", YESB: "Yes Bank",
  INDB: "IndusInd", FDRL: "Federal", PUNB: "PNB", BARB: "BOB", DCBL: "DCB",
};

export function detectBank(text: string): string | null {
  // Transaction lines name other banks ("NEFT FROM … (HDFC BANK)"): look past them first.
  const outside = text
    .split("\n")
    .filter((l) => !/^\s*\d{1,2}[-\/. ](\d{1,2}|[A-Za-z]{3})[-\/. ]\d{2,4}/.test(l))
    .join("\n");
  if (outside !== text) {
    const own = detectBankIn(outside);
    if (own) return own;
  }
  return detectBankIn(text);
}

function detectBankIn(text: string): string | null {
  const t = text.toLowerCase();
  if (t.includes("hdfc bank")) return "HDFC";
  if (t.includes("icici bank")) return "ICICI";
  if (t.includes("axis bank")) return "Axis";
  if (t.includes("state bank of india") || (t.includes(" sbi ") && t.includes("account statement"))) return "SBI";
  if (t.includes("idfc first bank") || t.includes("idfcfirst")) return "IDFC FIRST";
  if (t.includes("kotak mahindra")) return "Kotak";
  if (t.includes("yes bank")) return "Yes Bank";
  if (t.includes("indusind bank")) return "IndusInd";
  if (t.includes("federal bank")) return "Federal";
  if (t.includes("punjab national bank")) return "PNB";
  if (t.includes("bank of baroda")) return "BOB";
  if (t.includes("dcb bank")) return "DCB";
  // The statement's own IFSC, labelled as such (narrations carry other banks' IFSCs).
  const ifsc = text.match(/IFSC(?:\s*code)?\s*[:\-]?\s*([A-Z]{4})0[A-Z0-9]{6}/i);
  if (ifsc) return IFSC_BANKS[ifsc[1].toUpperCase()] ?? null;
  return null;
}

export function detectSuffix(text: string): string | null {
  // The statement's own number, labelled ("Account Number: 50100012345678"), before any masked
  // number: narrations carry other people's masked accounts.
  const own = text.match(/account\s*(?:no|number)\.?\s*[:\-]\s*([0-9Xx*]{6,})/i);
  if (own && /\d{4}$/.test(own[1])) return own[1].slice(-4);
  // Standard fully-masked: XXXXXXXX4593, XXXXXXX2604 (4+ X's then 4–6 digits)
  let m = text.match(/[Xx]{4,}(\d{4,6})\b/);
  if (m) return m[1].slice(-4);
  // Axis-style mixed: 91234XXXXX17158 (digits, then 3+ X's, then digits)
  m = text.match(/\b\d{3,}[Xx]{3,}(\d{4,6})\b/);
  if (m) return m[1].slice(-4);
  // Star-masked: ****4593
  m = text.match(/\*{4}(\d{4})/);
  if (m) return m[1];
  // "card no. ...4593" / "account no. ...4593"
  m = text.match(/(?:card|account)\s+(?:no|number)[.\s:]+[\dX\s\-*]+?(\d{4})\b/i);
  if (m) return m[1];
  return null;
}

function dateRangeFromRows(rows: StatementRow[]): { startDate: string | null; endDate: string | null } {
  if (!rows.length) return { startDate: null, endDate: null };
  const dates = rows.map((r) => r.date).sort();
  return { startDate: dates[0], endDate: dates[dates.length - 1] };
}

// ─── Main entry point ──────────────────────────────────────────────────────────

export async function parsePdfStatement(
  fileUri: string,
  filename: string,
  password?: string,
): Promise<ParsedStatement> {

  // Primary path: coordinate-based structured extraction
  let result: { rows: StatementRow[]; closing: number | null } | null = null;
  let fullText = "";
  let extracted: string[][] = [];

  try {
    const rows = await extractPdfRows(fileUri, password);
    extracted = rows;

    // Flatten to text for bank/suffix detection
    fullText = rows.map((r) => r.join(" ")).join("\n");

    if (looksLikeCas(fullText)) {
      throw new ParseError(
        "This is a CAS (your demat and mutual fund holdings), not a bank or card statement. " +
        "Reconciliation needs a statement with transactions from your bank.",
      );
    }

    if (fullText.replace(/\s/g, "").length < 50) {
      throw new ParseError(
        "This PDF appears to be a scanned image with no extractable text. " +
        "Please export a digital statement from your bank's internet banking portal.",
      );
    }

    result = parseStructuredRows(rows);
  } catch (e) {
    // Re-throw password and parse errors immediately — no fallback possible
    if (e instanceof PdfPasswordError || e instanceof ParseError) throw e;
    // Unexpected native failure — fall through to raw-text fallback
  }

  // Fallback: raw text + generic regex (handles weird PDF coordinate layouts)
  if (!result || result.rows.length === 0) {
    try {
      fullText = fullText || await extractPdfText(fileUri, password);

      if (fullText.replace(/\s/g, "").length < 50) {
        throw new ParseError(
          "This PDF appears to be a scanned image with no extractable text. " +
          "Please export a digital statement from your bank's internet banking portal.",
        );
      }

      result = parseRawTextFallback(fullText);
    } catch (e) {
      if (e instanceof PdfPasswordError || e instanceof ParseError) throw e;
      throw new ParseError("Could not open the PDF file. It may be corrupted or in an unsupported format.");
    }
  }

  if (!result.rows.length) {
    // A month with nothing in it: still worth having, to confirm the balance.
    const quiet = readQuietStatement(extracted, fullText);
    if (quiet) {
      return {
        rows: [],
        detectedBank: detectBank(fullText),
        detectedAccountSuffix: detectSuffix(fullText),
        startDate: quiet.startDate,
        endDate: quiet.endDate,
        closingBalance: quiet.closing,
        format: "pdf" as ImportFormat,
      };
    }
    throw new ParseError(
      "Could not find any transactions in this PDF. " +
      "Please check that it is a digital bank statement with a transaction table.",
    );
  }

  const bank = detectBank(fullText);
  const suffix = detectSuffix(fullText);
  const { startDate, endDate } = dateRangeFromRows(result.rows);

  return {
    rows: result.rows,
    detectedBank: bank,
    detectedAccountSuffix: suffix,
    startDate,
    endDate,
    closingBalance: result.closing,
    format: "pdf" as ImportFormat,
  };
}
