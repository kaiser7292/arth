import {
  parseDate,
  parseAmount,
} from "@/services/excel-import";

// ---------------------------------------------------------------------------
// parseDate
// ---------------------------------------------------------------------------

describe("parseDate", () => {
  it("parses YYYY-MM-DD format", () => {
    expect(parseDate("2025-04-12")).toBe("2025-04-12");
  });

  it("parses DD-MM-YYYY Indian format", () => {
    expect(parseDate("12-04-2025")).toBe("2025-04-12");
  });

  it("parses DD/MM/YYYY with slashes", () => {
    expect(parseDate("12/04/2025")).toBe("2025-04-12");
  });

  it("parses DD.MM.YYYY with dots", () => {
    expect(parseDate("12.04.2025")).toBe("2025-04-12");
  });

  it("parses Date object", () => {
    const date = new Date(2025, 3, 12); // April 12, 2025
    expect(parseDate(date)).toBe("2025-04-12");
  });

  it("parses Excel serial date number", () => {
    // 45759 = April 12, 2025 in Excel serial
    const result = parseDate(45759);
    expect(result).toBeTruthy();
    // Just verify it produces a valid date string
    expect(result).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("handles ambiguous dates — defaults to DD-MM (Indian format)", () => {
    // 05-06-2025 → June 5 (not May 6) — Indian default
    expect(parseDate("05-06-2025")).toBe("2025-06-05");
  });

  it("detects MM-DD when month > 12", () => {
    // 05-15-2025 → 15 can't be a month, so it's month=5, day=15
    expect(parseDate("05-15-2025")).toBe("2025-05-15");
  });

  it("returns null for empty/null/undefined", () => {
    expect(parseDate(null)).toBeNull();
    expect(parseDate(undefined)).toBeNull();
    expect(parseDate("")).toBeNull();
  });

  it("returns null for invalid date", () => {
    expect(parseDate("not-a-date")).toBeNull();
  });

  it("pads single-digit month and day", () => {
    expect(parseDate("2025-4-2")).toBe("2025-04-02");
  });
});

// ---------------------------------------------------------------------------
// parseAmount
// ---------------------------------------------------------------------------

describe("parseAmount", () => {
  it("parses plain number", () => {
    expect(parseAmount(1500)).toBe(1500);
  });

  it("parses string number", () => {
    expect(parseAmount("1500")).toBe(1500);
  });

  it("parses string with commas", () => {
    expect(parseAmount("1,500")).toBe(1500);
  });

  it("parses string with Rs prefix", () => {
    expect(parseAmount("Rs 1500")).toBe(1500);
  });

  it("parses string with ₹ symbol", () => {
    expect(parseAmount("₹1,500")).toBe(1500);
  });

  it("parses decimal amounts", () => {
    expect(parseAmount("1500.50")).toBe(1500.5);
  });

  it("returns null for zero or negative", () => {
    expect(parseAmount(0)).toBeNull();
    expect(parseAmount(-100)).toBeNull();
  });

  it("returns null for empty/null", () => {
    expect(parseAmount(null)).toBeNull();
    expect(parseAmount("")).toBeNull();
    expect(parseAmount(undefined)).toBeNull();
  });

  it("returns null for non-numeric string", () => {
    expect(parseAmount("abc")).toBeNull();
  });
});

