/**
 * Statement rows Arth can't match: what code reads, and which model answers are kept.
 * All narrations are made up.
 */

jest.mock("@/database", () => ({ getDatabase: jest.fn() }));
jest.mock("@/services/ai/ai-reading", () => ({ isAiJobOn: jest.fn(() => false) }));
jest.mock("@/services/ai/nano", () => ({
  askNano: jest.fn(),
  extractJsonObject: (t: string) => {
    const s = t.indexOf("{");
    const e = t.lastIndexOf("}");
    try {
      return s >= 0 && e > s ? JSON.parse(t.slice(s, e + 1)) : null;
    } catch {
      return null;
    }
  },
}));

import { buildStatementRowsPrompt, checkStatementRowsAnswer, readNarration } from "@/services/ai/tasks/statement-rows";

describe("readNarration", () => {
  it("finds the payee in a dash-separated UPI row", () => {
    const h = readNarration("UPI-RAVI KUMAR-ravik@okbank-ABCD0001234-400011112222-LUNCH", "debit");
    expect(h).toMatchObject({ payee: "Ravi Kumar", method: "UPI", kind: null, by: "rules" });
  });

  it("skips the reference, generic notes and the bank in a slash-separated UPI row", () => {
    const h = readNarration("UPI/400011112222/Payment/sharma.stores@okbank/Sample Bank", "debit");
    expect(h?.payee).toBe("sharma.stores");
  });

  it("reads the name in an SBI-style UPI row", () => {
    expect(readNarration("UPI/DR/400011112222/MEERA S/ABCD/meera@okbank/UPI", "debit")?.payee).toBe("Meera S");
  });

  it("reads the remitter of a NEFT credit, not the IFSC", () => {
    const h = readNarration("NEFT CR-ABCD0001234-EXAMPLE PAYROLL LTD-RAVI-N000000000", "credit");
    expect(h?.payee).toBe("Example Payroll Ltd");
    expect(h?.method).toBe("NEFT");
  });

  it("doesn't take a phone-number UPI ID as a name", () => {
    expect(readNarration("UPI/400011112222/9800000000@okbank", "debit")).toBeNull();
  });

  it("spots bank charges on money out only", () => {
    expect(readNarration("SMS CHGS QTR ENDED 30-09", "debit")).toMatchObject({ kind: "charge", payee: null });
    expect(readNarration("DEBIT CARD ANNUAL FEE + GST", "debit")?.kind).toBe("charge");
    expect(readNarration("SMS CHGS QTR ENDED 30-09", "credit")).toBeNull();
  });

  it("doesn't call a UPI payment with 'fee' in its note a bank charge", () => {
    const h = readNarration("UPI-EXAMPLE SCHOOL-school@okbank-ABCD0001234-400011112222-FEE", "debit");
    expect(h?.kind).toBeNull();
    expect(h?.payee).toBe("Example School");
  });

  it("spots interest, cashback and refunds on money in", () => {
    expect(readNarration("SB INT.PD 01-07 TO 30-09", "credit")?.kind).toBe("interest");
    expect(readNarration("CASHBACK FOR CARD SPENDS", "credit")?.kind).toBe("cashback");
    expect(readNarration("REV-ATM WDL FAILED", "credit")?.kind).toBe("refund");
    expect(readNarration("SB INT.PD 01-07 TO 30-09", "debit")).toBeNull();
  });

  it("spots a transfer to your own account", () => {
    expect(readNarration("IMPS/P2A/400011112222/TO SELF", "debit")?.kind).toBe("own_transfer");
  });

  it("gives nothing for an empty or unreadable row", () => {
    expect(readNarration("", "debit")).toBeNull();
    expect(readNarration(null, "debit")).toBeNull();
    expect(readNarration("POS 400011XXXXXX1234 SOMEWHERE", "debit")).toBeNull();
  });
});

describe("checkStatementRowsAnswer", () => {
  const rows = [
    { narration: "POS 400011XXXXXX1234 EXAMPLE MART BLR", direction: "debit" as const },
    { narration: "ACH D- SAMPLE INSURANCE CO-000123", direction: "debit" as const },
    { narration: "MISC DR 400011112222", direction: "debit" as const },
  ];

  it("keeps a payee written in the line", () => {
    const out = checkStatementRowsAnswer('{"1":{"payee":"EXAMPLE MART","kind":"payment"},"2":{"payee":"Sample Insurance Co","kind":"payment"}}', rows);
    expect(out.get(0)).toMatchObject({ payee: "Example Mart", kind: null, method: "Card", by: "ai" });
    expect(out.get(1)?.payee).toBe("Sample Insurance Co");
  });

  it("drops a payee the model made up", () => {
    const out = checkStatementRowsAnswer('{"1":{"payee":"Big Bazaar","kind":"payment"},"3":{"payee":"Flipkart","kind":"payment"}}', rows);
    expect(out.size).toBe(0);
  });

  it("drops a kind with no word for it in the line", () => {
    const out = checkStatementRowsAnswer('{"3":{"payee":"","kind":"charge"}}', rows);
    expect(out.has(2)).toBe(false);
  });

  it("keeps a kind whose word is there, and drops a number as payee", () => {
    const r = [{ narration: "CHRG REVERSAL GST 400011112222", direction: "credit" as const }];
    const out = checkStatementRowsAnswer('{"1":{"payee":"400011112222","kind":"refund"}}', r);
    expect(out.get(0)).toMatchObject({ kind: "refund", payee: null });
  });

  it("ignores a kind that goes the wrong way", () => {
    const r = [{ narration: "SB INT.PD", direction: "debit" as const }];
    expect(checkStatementRowsAnswer('{"1":{"payee":"","kind":"interest"}}', r).size).toBe(0);
  });

  it("survives answers that aren't JSON", () => {
    expect(checkStatementRowsAnswer("I can't tell", rows).size).toBe(0);
  });

  it("numbers the lines and says which way the money went", () => {
    const p = buildStatementRowsPrompt(rows);
    expect(p).toContain("1. (money out) POS 400011XXXXXX1234 EXAMPLE MART BLR");
    expect(p).toContain("3. (money out)");
  });
});
