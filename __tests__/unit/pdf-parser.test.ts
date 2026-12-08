/**
 * The PDF statement reader on rows shaped like the phone's extractor gives them (columns split at
 * gaps). Every name, number and amount here is made up.
 */

jest.mock("expo-pdf-text-extract", () => ({ extractRows: jest.fn(), extractText: jest.fn() }));

import { detectBank, detectSuffix, looksLikeCas, parsePdfStatement, parseStructuredRows, readQuietStatement, statementPeriod } from "@/services/reconciliation/pdf-parser";

// A savings statement: withdrawal | deposit | balance, narrations wrapping, the header repeated per page.
const SAVINGS: string[][] = [
  ["Account Number: 50100012345678", "Some Branch"],
  ["RTGS/NEFT IFSC: HDFC0001234MICR: 500000000"],
  ["Opening Balance: 10,000.00", "Limit", ": 0.00"],
  ["Txn Date", "Narration", "Withdrawals", "Deposits", "Closing Balance"],
  ["01/11/2026", "UPI-ASHA STORES-asha@okbank-", "1,500.00", "0.00", "8,500.00"],
  ["ABCD0000001-400011112222-Payment"],
  ["Value Dt 01/11/2026 Ref 400011112222"],
  ["02/11/2026", "IMPS-400011113333-RAVI KUMAR", "8,500.00", "0.00", "0.00"],
  ["03/11/2026", "INTEREST CREDIT 5000000000", "0.00", "79.00", "79.00"],
  ["Page 2 of 3"],
  ["Account Number: 50100012345678", "Some Branch"],
  ["Opening Balance: 10,000.00", "Limit", ": 0.00"],
  ["Txn Date", "Narration", "Withdrawals", "Deposits", "Closing Balance"],
  ["30/11/2026", "INTEREST CREDIT 5000000000", "0.00", "53.00", "132.00"],
  ["SUMMARY"],
  ["Opening Balance", "Debit Amount", "Credit Amount", "Closing Balance"],
  ["10,000.00", "10,000.00", "132.00", "132.00"],
  // A deposit's details on a later page: a date, but amounts before it.
  ["5000000000", "INR", "1,00,000.00", "30/11/2026", "2.75", "0.00", "1,00,053.00", "YES"],
  ["1,00,000.00", "07/12/2026", "1,00,000.00"],
];

describe("parseStructuredRows on a savings statement", () => {
  const { rows, closing } = parseStructuredRows(SAVINGS);

  it("finds every transaction and nothing from other tables", () => {
    expect(rows.map((r) => [r.date, r.direction, r.amount])).toEqual([
      ["2026-11-01", "debit", 1500],
      ["2026-11-02", "debit", 8500],
      ["2026-11-03", "credit", 79],
      ["2026-11-30", "credit", 53],
    ]);
  });

  it("reads a credit right after the balance reaches zero", () => {
    expect(rows[2].direction).toBe("credit");
  });

  it("doesn't let a page header's opening balance flip the next row", () => {
    expect(rows[3].direction).toBe("credit");
  });

  it("closes on the last transaction's balance, not another table's", () => {
    expect(closing).toBe(132);
  });

  it("joins a narration that wraps, and keeps zeros out of it", () => {
    expect(rows[0].narration).toBe("UPI-ASHA STORES-asha@okbank- ABCD0000001-400011112222-Payment Value Dt 01/11/2026 Ref 400011112222");
    expect(rows[1].narration).not.toContain("0.00");
  });
});

describe("wrapped narrations", () => {
  it("don't take in a footer or the next page's header", () => {
    const { rows } = parseStructuredRows([
      ["01/11/2026", "UPI-ASHA STORES-asha@okbank", "100.00", "0.00", "900.00"],
      ["Payment"],
      ["Closing Balance", "900.00"],
      ["This is a computer generated statement"],
      ["02/11/2026", "NEFT-RAVI KUMAR", "100.00", "0.00", "800.00"],
      ["Page No. 2"],
      ["SOME BANK LTD"],
      ["Statement of Account"],
      ["03/11/2026", "ATM WDL", "100.00", "0.00", "700.00"],
      ["SOME BANK LTD Statement of account for A PERSON"],
      ["04/11/2026", "UPI-PAGE3 CAFE", "100.00", "0.00", "600.00"],
      ["05/11/2026", "IMPS-400011114444-A PERSON", "100.00", "0.00", "500.00"],
      ["CC STATEMENT PAYMENT"],
    ]);
    expect(rows.map((r) => r.narration)).toEqual([
      "UPI-ASHA STORES-asha@okbank Payment",
      "NEFT-RAVI KUMAR",
      "ATM WDL",
      "UPI-PAGE3 CAFE",
      "IMPS-400011114444-A PERSON CC STATEMENT PAYMENT",
    ]);
  });
});

describe("statement details", () => {
  const text = SAVINGS.map((r) => r.join(" ")).join("\n") + "\nIMPS-1-RAVI-SBIN-xxxxxxx9999-Bills IFSC UTIB0000002";

  it("takes the bank from the statement's own IFSC", () => {
    expect(detectBank(text)).toBe("HDFC");
    expect(detectBank("Some text\nIFSC : DCBL0000001")).toBe("DCB");
  });

  it("takes the account digits from the statement's own number, not a narration's", () => {
    expect(detectSuffix(text)).toBe("5678");
    expect(detectSuffix("Account Number Customer Name\n049XXXXXX1234 A PERSON")).toBe("1234");
  });

  it("recognises a CAS", () => {
    expect(looksLikeCas("CONSOLIDATED ACCOUNT STATEMENT (CAS) FOR SECURITIES HELD IN DEMAT\nCAS ID: AB00000000")).toBe(true);
    expect(looksLikeCas("Consolidated Account Statement\nNSDL Demat Account\nISIN Security Value")).toBe(true);
    expect(looksLikeCas("Consolidated Account Statement\nSavings, Fixed Deposit and Demat account 1234")).toBe(false);
    expect(looksLikeCas("Consolidated Account Statement\nFolio No: 1234567 / 89\nSample Equity Fund - Direct Growth ISIN: INF000X00000")).toBe(true);
    expect(looksLikeCas("Consolidated Account Statement\nACH D- SOME MUTUAL FUND SIP")).toBe(false);
    expect(looksLikeCas("CONSOLIDATED STATEMENT OF ACCOUNT  SOME BANK")).toBe(false);
  });
});

describe("a statement with no transactions", () => {
  // Shaped like a bank's summary-table layout; every value made up.
  const SUMMARY_TABLE: string[][] = [
    ["CONSOLIDATED STATEMENT OF ACCOUNT  SOME BANK"],
    ["IFSC", ": DCBL0000001", "Statement Period", ": 01-11-2026 To 30-11-2026"],
    ["Operative Accounts", "Account Number", "Lien", "Opening Balance", "Closing Balance"],
    ["SAVINGS - INR", "049XXXXXX1234", "NO", "5,000.00", "5,000.00"],
    ["Total", "0.00", "5,000.00", "5,000.00"],
  ];
  const text = (rows: string[][]) => rows.map((r) => r.join(" ")).join("\n");

  it("reads the period and closing balance from a summary table", () => {
    expect(readQuietStatement(SUMMARY_TABLE, text(SUMMARY_TABLE))).toEqual({ startDate: "2026-11-01", endDate: "2026-11-30", closing: 5000 });
  });

  it("reads balances written out", () => {
    const rows = [["Statement From: 01/11/2026 To 30/11/2026"], ["Opening Balance: 1,234.50", "Limit", ": 0.00"], ["Closing Balance : 1,234.50"]];
    expect(readQuietStatement(rows, text(rows))).toEqual({ startDate: "2026-11-01", endDate: "2026-11-30", closing: 1234.5 });
  });

  it("refuses when the balances differ: transactions Arth couldn't read", () => {
    const rows = SUMMARY_TABLE.map((r) => r.map((c) => (c === "5,000.00" ? "5,000.00" : c)));
    rows[3] = ["SAVINGS - INR", "049XXXXXX1234", "NO", "5,000.00", "4,200.00"];
    expect(readQuietStatement(rows, text(rows))).toBeNull();
  });

  it("refuses without a period", () => {
    const rows = SUMMARY_TABLE.filter((r) => !r.some((c) => c.includes("Period")));
    expect(readQuietStatement(rows, text(rows))).toBeNull();
  });

  it("reads periods written with month names", () => {
    expect(statementPeriod("Statement period from 01 Nov 2026 to 30 Nov 2026")).toEqual({ startDate: "2026-11-01", endDate: "2026-11-30" });
    expect(statementPeriod("Period: 01-Nov-2026 - 30-Nov-2026")).toEqual({ startDate: "2026-11-01", endDate: "2026-11-30" });
  });

  it("the whole reader returns it with no rows, the bank and the account digits", async () => {
    const { extractRows } = jest.requireMock("expo-pdf-text-extract");
    extractRows.mockResolvedValueOnce(SUMMARY_TABLE);
    const p = await parsePdfStatement("file://x.pdf", "x.pdf");
    expect(p).toMatchObject({ rows: [], startDate: "2026-11-01", endDate: "2026-11-30", closingBalance: 5000, detectedBank: "DCB", detectedAccountSuffix: "1234" });
  });
});

describe("a statement with no transactions: what it must not accept", () => {
  const text = (rows: string[][]) => rows.map((r) => r.join(" ")).join("\n");
  const base = [["Statement From : 01/11/2026 To 30/11/2026"]];

  it("reads a four-column summary by its headers", () => {
    const rows = [...base, ["Opening Balance", "Total Debits", "Total Credits", "Closing Balance"], ["5,000.00", "0.00", "0.00", "5,000.00"]];
    expect(readQuietStatement(rows, text(rows))?.closing).toBe(5000);
  });

  it("refuses a month whose debits and credits cancel out", () => {
    const rows = [...base, ["Opening Balance", "Total Debits", "Total Credits", "Closing Balance"], ["5,000.00", "700.00", "700.00", "5,000.00"]];
    expect(readQuietStatement(rows, text(rows))).toBeNull();
  });

  it("refuses when a line has a date and an amount: a transaction Arth couldn't read", () => {
    const rows = [...base, ["Opening Balance: 5,000.00"], ["03/11/2026 SOMETHING ODD", "700.00"], ["Closing Balance: 5,000.00"]];
    expect(readQuietStatement(rows, text(rows))).toBeNull();
  });
});

describe("a statement with no transactions: summary columns", () => {
  const text = (rows: string[][]) => rows.map((r) => r.join(" ")).join("\n");
  const base = [["Statement From : 01/11/2026 To 30/11/2026"]];

  it("reads the balances by heading, not by position", () => {
    const rows = [...base, ["Total Debits", "Total Credits", "Opening Balance", "Closing Balance"], ["700.00", "700.00", "5,000.00", "5,000.00"]];
    expect(readQuietStatement(rows, text(rows))).toBeNull();
    const quiet = [...base, ["Total Debits", "Total Credits", "Opening Balance", "Closing Balance"], ["0.00", "0.00", "5,000.00", "5,000.00"]];
    expect(readQuietStatement(quiet, text(quiet))?.closing).toBe(5000);
  });

  it("never returns a missing closing balance when the headings share a cell", () => {
    const rows = [...base, ["Opening Balance  Closing Balance"], ["5,000.00", "5,000.00"]];
    const out = readQuietStatement(rows, text(rows));
    expect(out === null || Number.isFinite(out.closing)).toBe(true);
  });
});
