import { toIsoDate as formatDate } from "@/utils/date";
import * as DocumentPicker from "expo-document-picker";
import { File } from "expo-file-system";
import type * as XLSXType from "xlsx";
import type { PaymentModeType } from "./payment-mode";

let _xlsx: typeof XLSXType | null = null;
function loadXLSX(): typeof XLSXType {
  if (!_xlsx) _xlsx = require("xlsx") as typeof XLSXType;
  return _xlsx;
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** A single sheet detected in the workbook. */
export interface DetectedSheet {
  name: string;
  rowCount: number;
  columns: string[];
  sampleRows: Record<string, string | number | null>[];
  sheetType: SheetType;
}

export type SheetType =
  | "daily_expenses"
  | "forecast"
  | "actuals"
  | "non_personal"
  | "summary"
  | "unknown";

// ---------------------------------------------------------------------------
// File picking
// ---------------------------------------------------------------------------

/** Max file size for Excel/CSV imports: 10 MB. */
const MAX_IMPORT_FILE_SIZE = 10 * 1024 * 1024;

/** Allowed extensions for Excel/CSV imports. */
const ALLOWED_IMPORT_EXTENSIONS = [".xlsx", ".xls", ".csv"];

/**
 * Opens the document picker and returns file URI + name, or null if cancelled.
 * Validates file extension and size (max 10 MB).
 */
export async function pickExcelFile(): Promise<{
  uri: string;
  name: string;
} | null> {
  const result = await DocumentPicker.getDocumentAsync({
    type: [
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "application/vnd.ms-excel",
      "text/csv",
      "text/comma-separated-values",
      "application/csv",
    ],
    copyToCacheDirectory: true,
  });

  if (result.canceled || !result.assets?.length) {
    return null;
  }

  const asset = result.assets[0];

  // Validate extension
  const ext = asset.name.toLowerCase().match(/\.[^.]+$/)?.[0] ?? "";
  if (!ALLOWED_IMPORT_EXTENSIONS.includes(ext)) {
    throw new Error(`Unsupported file type "${ext}". Use .xlsx, .xls, or .csv files.`);
  }

  // Validate file size
  if (asset.size && asset.size > MAX_IMPORT_FILE_SIZE) {
    const sizeMB = (asset.size / (1024 * 1024)).toFixed(1);
    throw new Error(`File is too large (${sizeMB} MB). Maximum allowed size is 10 MB.`);
  }

  return { uri: asset.uri, name: asset.name };
}

// ---------------------------------------------------------------------------
// Workbook parsing
// ---------------------------------------------------------------------------

/**
 * Read an Excel or CSV file from URI and return the XLSX workbook.
 * CSV files are parsed as a single-sheet workbook.
 */
export async function readWorkbook(uri: string): Promise<XLSXType.WorkBook> {
  const XLSX = loadXLSX();
  const file = new File(uri);
  const base64 = await file.base64();
  // XLSX.read handles both .xlsx and .csv formats automatically
  return XLSX.read(base64, { type: "base64", cellDates: true });
}

/**
 * Detect sheets in a workbook and classify them by type.
 */
export function detectSheets(workbook: XLSXType.WorkBook): DetectedSheet[] {
  const XLSX = loadXLSX();
  return workbook.SheetNames.map((name) => {
    const sheet = workbook.Sheets[name];
    const json = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, {
      defval: null,
    });

    const columns =
      json.length > 0 ? Object.keys(json[0] as Record<string, unknown>) : [];

    // Take first 3 rows as sample
    const sampleRows = json.slice(0, 3).map((row) => {
      const mapped: Record<string, string | number | null> = {};
      for (const col of columns) {
        const val = (row as Record<string, unknown>)[col];
        mapped[col] =
          val === null || val === undefined
            ? null
            : val instanceof Date
              ? formatDateForDisplay(val)
              : String(val);
      }
      return mapped;
    });

    return {
      name,
      rowCount: json.length,
      columns,
      sampleRows,
      sheetType: classifySheet(name, columns),
    };
  });
}

/**
 * Classify a sheet based on its name and column headers.
 */
function classifySheet(name: string, columns: string[]): SheetType {
  const lower = name.toLowerCase();
  const colsLower = columns.map((c) => c.toLowerCase());

  // Daily Expenses: has Date, Amount columns
  if (
    (lower.includes("daily") || lower.includes("expense")) &&
    colsLower.some((c) => c.includes("date")) &&
    colsLower.some((c) => c.includes("amount"))
  ) {
    return "daily_expenses";
  }

  // Forecast sheets
  if (lower.includes("forecast")) {
    return "forecast";
  }

  // Actuals sheets
  if (lower.includes("actual")) {
    return "actuals";
  }

  // Non Personal Expenses
  if (lower.includes("non personal") || lower.includes("hisaab")) {
    return "non_personal";
  }

  // Summary sheet
  if (lower.includes("summary")) {
    return "summary";
  }

  // Fallback: try to detect by columns
  if (
    colsLower.some((c) => c.includes("date")) &&
    colsLower.some((c) => c.includes("amount"))
  ) {
    return "daily_expenses";
  }

  return "unknown";
}

// ---------------------------------------------------------------------------
// Date parsing
// ---------------------------------------------------------------------------

/**
 * Parse various date formats into YYYY-MM-DD.
 * Handles: DD-MM-YYYY, DD/MM/YYYY, MM/DD/YYYY, YYYY-MM-DD, Date objects, Excel serial dates.
 */
export function parseDate(value: unknown): string | null {
  if (!value) return null;

  // Already a Date object (xlsx cellDates: true)
  if (value instanceof Date) {
    if (isNaN(value.getTime())) return null;
    return formatDate(value);
  }

  // Excel serial date number
  if (typeof value === "number") {
    const date = excelSerialToDate(value);
    return date ? formatDate(date) : null;
  }

  const str = String(value).trim();
  if (!str) return null;

  // Try YYYY-MM-DD
  const isoMatch = str.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (isoMatch) {
    const [, y, m, d] = isoMatch;
    return `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
  }

  // Try DD-MM-YYYY or DD/MM/YYYY (Indian format — day first)
  const dmyMatch = str.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})/);
  if (dmyMatch) {
    const [, d, m, y] = dmyMatch;
    const day = parseInt(d, 10);
    const month = parseInt(m, 10);
    // If day > 12, it's definitely DD-MM-YYYY
    // If month > 12, it's MM-DD-YYYY
    // Default to DD-MM-YYYY (Indian format)
    if (month > 12 && day <= 12) {
      // Actually MM/DD/YYYY
      return `${y}-${d.padStart(2, "0")}-${m.padStart(2, "0")}`;
    }
    return `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
  }

  // Try parsing as a general date string
  const parsed = new Date(str);
  if (!isNaN(parsed.getTime())) {
    return formatDate(parsed);
  }

  return null;
}

function excelSerialToDate(serial: number): Date | null {
  if (serial < 1) return null;
  // Excel epoch: Jan 1, 1900 (with the Lotus 1-2-3 bug)
  const utcDays = serial - 25569; // days from Unix epoch
  const date = new Date(utcDays * 86400 * 1000);
  return isNaN(date.getTime()) ? null : date;
}

function formatDateForDisplay(date: Date): string {
  return formatDate(date);
}

// ---------------------------------------------------------------------------
// Amount parsing
// ---------------------------------------------------------------------------

/**
 * Parse an amount value — handles strings with commas, Rs prefix, etc.
 */
export function parseAmount(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number") return value > 0 ? value : null;

  const str = String(value)
    .replace(/[₹Rs.,\s]/gi, (match) => (match === "." ? "." : ""))
    .replace(/,/g, "")
    .trim();

  const num = parseFloat(str);
  return isNaN(num) || num <= 0 ? null : num;
}

// ---------------------------------------------------------------------------
// Right Spend parsing
// ---------------------------------------------------------------------------

export function parseRightSpend(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const str = String(value).toLowerCase().trim();
  if (str === "yes" || str === "y" || str === "1" || str === "true") return 1;
  if (str === "no" || str === "n" || str === "0" || str === "false") return 0;
  return null;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Fuzzy match a category name against existing categories.
 * Matches: substring containment, trailing "s" variance, "&" vs "and".
 */
export function fuzzyFindCategory(
  needle: string,
  categoryMap: Map<string, string>,
): string | null {
  // Normalize: remove extra spaces, & → and
  const normalize = (s: string) =>
    s
      .replace(/&/g, "and")
      .replace(/\s+/g, " ")
      .trim();

  const normalizedNeedle = normalize(needle);

  for (const [existingName, id] of categoryMap) {
    const normalizedExisting = normalize(existingName);

    // Check: one contains the other
    if (
      normalizedExisting.includes(normalizedNeedle) ||
      normalizedNeedle.includes(normalizedExisting)
    ) {
      return id;
    }

    // Check: trailing "s" difference (e.g., "Subscription" vs "Subscriptions")
    if (
      normalizedNeedle + "s" === normalizedExisting ||
      normalizedNeedle === normalizedExisting + "s"
    ) {
      return id;
    }
  }

  return null;
}

/**
 * Guess payment mode type from the name.
 */
export function guessPaymentModeType(name: string): PaymentModeType {
  const lower = name.toLowerCase();
  if (lower.includes("cc") || lower.includes("credit")) return "credit_card";
  if (lower.includes("debit")) return "debit_card";
  if (
    lower.includes("upi") ||
    lower.includes("gpay") ||
    lower.includes("phonepe") ||
    lower.includes("paytm")
  )
    return "upi";
  if (lower.includes("cash")) return "cash";
  if (
    lower.includes("wallet") ||
    lower.includes("amazon") ||
    lower.includes("pay")
  )
    return "wallet";
  return "bank_transfer";
}
