/**
 * The PDF statement reader on rows shaped like the phone's extractor gives them (columns split at
 * gaps). Every name, number and amount here is made up.
 */

jest.mock("expo-pdf-text-extract", () => ({ extractRows: jest.fn(), extractText: jest.fn() }));

import { detectBank, detectSuffix, looksLikeCas, parsePdfStatement, parseStructuredRows, readQuietStatement, splitGluedCells, statementPeriod } from "@/services/reconciliation/pdf-parser";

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

// Statements whose columns sit so close that the date sticks to the narration, and (Axis) the
// amount to the balance. Made-up rows in the shape SBI and Axis savings PDFs come out in.
describe("cells stuck together", () => {
  it("splits a date from its narration, and two amounts", () => {
    expect(splitGluedCells(["11-11-26UPI/DR/123456789012/ASHA STORES", "-", "0", "250.00", "9,750.00"])).toEqual([
      "11-11-26", "UPI/DR/123456789012/ASHA STORES", "-", "0", "250.00", "9,750.00",
    ]);
    expect(splitGluedCells(["05-11-2026NEFT TRANSFER FROM RAVI", "12,000.0021,500.00"])).toEqual([
      "05-11-2026", "NEFT TRANSFER FROM RAVI", "12,000.00", "21,500.00",
    ]);
    expect(splitGluedCells(["9,99,999.991,00,000.00"])).toEqual(["9,99,999.99", "1,00,000.00"]);
    // Left alone: a plain date, a plain amount, a date then a space.
    expect(splitGluedCells(["05-11-2026", "1,234.56", "05-11-2026 NEFT"])).toEqual(["05-11-2026", "1,234.56", "05-11-2026 NEFT"]);
  });

  it("reads an SBI-style statement: Credit before Debit, date stuck to the narration", () => {
    const rows = [
      ["Date", "Transaction Details", "Ref.No./Chq.No.", "Credit", "Debit", "Balance"],
      ["Your Opening Balance on 01-11-26:", "10000.00", "", "", "", ""],
      ["01-11-26UPI/DR/123456789012/ASHA STORES/YESB/asha@ok", "-", "0", "250.00", "9750.00"],
      ["02-11-26UPI/CR/123456789013/RAVI KUMAR/SBIN/ravi@ok", "-", "1000.00", "0", "10750.00"],
      ["03-11-26DEP TFR", "-", "500.00", "0", "11250.00"],
    ];
    const { rows: out, closing } = parseStructuredRows(rows);
    expect(out.map((r) => [r.date, r.amount, r.direction])).toEqual([
      ["2026-11-01", 250, "debit"],
      ["2026-11-02", 1000, "credit"],
      ["2026-11-03", 500, "credit"],
    ]);
    expect(out[0].narration).toContain("ASHA STORES");
    expect(closing).toBe(11250);
  });

  it("reads an Axis-savings-style statement: amount and balance stuck together", () => {
    const rows = [
      ["Date", "Transaction Details", "Chq", "Withdrawal", "Deposits", "Balance"],
      ["Opening Balance", "1,000.00"],
      ["01-11-2026NEFT TRANSFER FROM RAVI KUMAR(SOME BANK)", "12,000.0013,000.00"],
      ["(ABCD00000000001)"],
      ["03-11-2026LOAN_EMI_03-11-2026", "2,500.00", "10,500.00"],
      ["Closing Balance", "10,500.00"],
      ["Total14,500.0012,000.00"],
    ];
    const { rows: out, closing } = parseStructuredRows(rows);
    expect(out.map((r) => [r.date, r.amount, r.direction])).toEqual([
      ["2026-11-01", 12000, "credit"],
      ["2026-11-03", 2500, "debit"],
    ]);
    expect(closing).toBe(10500);
  });
});

describe("card statements that mark the amount itself", () => {
  // Axis card: AMOUNT (Rs.) "1,234.56 Dr" | CASHBACK EARNED "12.34 Cr".
  const rows = [
    ["DATE", "TRANSACTION DETAILS", "MERCHANT CATEGORY", "AMOUNT (Rs.)", "CASHBACK EARNED"],
    ["01/11/2026", "SOME SHOP,BENGALURU", "DEPT STORES", "1,234.56 Dr", "12.34 Cr"],
    ["05/11/2026", "CASHBACK CREDIT OCT26", "", "300.00 Cr", "0.00 Dr"],
    ["07/11/2026", "MB PAYMENT #ABC123", "", "2,000.00 Cr", "0.00 Dr"],
  ];
  it("takes the direction from the amount, not the cashback", () => {
    const { rows: out } = parseStructuredRows(rows);
    expect(out.map((r) => [r.amount, r.direction])).toEqual([
      [1234.56, "debit"],
      [300, "credit"],
      [2000, "credit"],
    ]);
  });
  it("doesn't take the cashback for a closing balance", () => {
    expect(parseStructuredRows(rows).closing).toBeNull();
  });
});

describe("card statements with no Dr/Cr and no balance", () => {
  // Shaped like a card statement whose credits carry a "+" or only their words; values made up.
  const rows = [
    ["DATE & TIME", "TRANSACTION DESCRIPTION", "AMOUNT"],
    ["15/11/2026| 10:12", "EMIPYU*SOME SHOP MUMBAI", "C 3,265.00"],
    ["17/11/2026| 09:00", "BPPY PYMT DP0000000000 (Ref# 00000000)", "+ C 4,117.00"],
    ["17/11/2026| 20:15", "SOME FOOD BANGALORE", "C 291.00"],
    ["18/11/2026| 23:59", "5% FOOD CLUB CB", "C 163.25"],
    ["19/11/2026| 23:59", "10% FOOD CLUB Cashback Reversal", "C 43.90"],
    ["20/11/2026| 11:00", "PAYMENT RECEIVED - THANK YOU", "+5,000.00"],
  ];
  it("reads payments and cashback as money in, a cashback taken back as money out", () => {
    const { rows: out } = parseStructuredRows([["Credit Card Statement", "Payment Due Date 05/12/2026"], ...rows]);
    expect(out.map((r) => [r.amount, r.direction])).toEqual([
      [3265, "debit"],
      [4117, "credit"],
      [291, "debit"],
      [163.25, "credit"],
      [43.9, "debit"],
      [5000, "credit"],
    ]);
  });

  it("leaves card-payment words as money out on a bank statement with no balance column", () => {
    const bank = [
      ["Date", "Narration", "Amount"],
      ["10/11/2026", "BBPS ELECTRICITY BOARD", "1,200.00"],
      ["11/11/2026", "UPI PYMT TO SOME SHOP", "500.00"],
      ["12/11/2026", "SALARY CREDIT", "50,000.00 Cr"],
      ["13/11/2026", "CREDIT CARD PAYMENT BBPS", "4,000.00"],
    ];
    expect(parseStructuredRows(bank).rows.map((r) => r.direction)).toEqual(["debit", "debit", "credit", "debit"]);
  });
  it("isn't taken for a card's by a credit card offer in the bank's footer", () => {
    const bank = [
      ["Date", "Narration", "Amount"],
      ["10/11/2026", "BBPS ELECTRICITY BOARD", "1,200.00"],
      ["Apply for a credit card today. Card No. on request."],
    ];
    expect(parseStructuredRows(bank).rows.map((r) => r.direction)).toEqual(["debit"]);
  });
  it("can be told the statement is a card's", () => {
    const { rows: out } = parseStructuredRows([["Date", "Narration", "Amount"], ["10/11/2026", "BBPS PYMT RECEIVED", "1,200.00"]], { card: true });
    expect(out.map((r) => r.direction)).toEqual(["credit"]);
  });

  it("leaves a card payment from a bank account as money out: its balance says so", () => {
    const bank = [
      ["Date", "Narration", "Withdrawal", "Deposit", "Balance"],
      ["Opening Balance", "10,000.00"],
      ["17/11/2026", "CC PYMT 0000XXXX0027", "4,117.00", "0.00", "5,883.00"],
    ];
    expect(parseStructuredRows(bank).rows.map((r) => r.direction)).toEqual(["debit"]);
  });
});

describe("which bank a statement is from", () => {
  it("isn't swayed by another bank named in a transaction", () => {
    const text = [
      "Statement of Axis Bank Account No : XXXXXXXX1234",
      "05-11-2026 NEFT TRANSFER FROM RAVI KUMAR(HDFC BANK) 12,000.00 13,000.00",
      "Please note: charges on Axis Bank Savings Accounts",
    ].join("\n");
    expect(detectBank(text)).toBe("Axis");
  });
  it("still uses a transaction line when nothing else names a bank", () => {
    expect(detectBank("05-11-2026 NEFT FROM HDFC BANK 100.00")).toBe("HDFC");
  });
});

describe("marked amounts with a real balance column", () => {
  it("keeps the balance when there's no cashback or points column", () => {
    const rows = [
      ["Date", "Particulars", "Amount", "Balance"],
      ["01/11/2026", "SOME SHOP", "500.00 Dr", "9,500.00 Cr"],
      ["02/11/2026", "REFUND SOME SHOP", "200.00 Cr", "9,700.00 Cr"],
    ];
    const { rows: out, closing } = parseStructuredRows(rows);
    expect(out.map((r) => [r.amount, r.direction])).toEqual([[500, "debit"], [200, "credit"]]);
    expect(closing).toBe(9700);
  });
});
