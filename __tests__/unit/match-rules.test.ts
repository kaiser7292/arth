/**
 * The owner's matching rules: what's stored, what falls back, and how the matcher and the
 * set-aside rules use them. Made-up values.
 */
const mockKv = new Map<string, unknown>();
jest.mock("react-native-mmkv", () => ({
  MMKV: jest.fn().mockImplementation(() => ({
    getBoolean: (k: string) => mockKv.get(k) as boolean | undefined,
    getNumber: (k: string) => mockKv.get(k) as number | undefined,
    getString: (k: string) => mockKv.get(k) as string | undefined,
    set: (k: string, v: unknown) => void mockKv.set(k, v),
    delete: (k: string) => void mockKv.delete(k),
    contains: (k: string) => mockKv.has(k),
    getAllKeys: () => [...mockKv.keys()],
    addOnValueChangedListener: () => ({ remove: () => {} }),
  })),
}));
jest.mock("@/database", () => ({ getDatabase: () => ({}) }));

import {
  DEFAULT_MATCH_RULES,
  getMatchRules,
  isDefaultMatchRules,
  resetMatchRules,
  setMatchRules,
} from "@/services/reconciliation/match-rules";
import { autoExcludeReason } from "@/services/reconciliation/auto-reconcile";
import { matchStatementRows, type ArthPoolEntry, type StatementRow } from "@/services/reconciliation/statement-matcher";

const row = (date: string, amount: number): StatementRow => ({ date, amount, direction: "debit", narration: "DEMO" });
const entry = (id: string, date: string, amount: number): ArthPoolEntry => ({ id, kind: "expense", date, amount, direction: "debit", description: "demo" });

beforeEach(() => mockKv.clear());

describe("matching rules", () => {
  it("starts with the usual rules", () => {
    expect(getMatchRules()).toEqual(DEFAULT_MATCH_RULES);
    expect(isDefaultMatchRules(getMatchRules())).toBe(true);
  });

  it("keeps what the owner sets, and resets", () => {
    setMatchRules({ amountTolerance: 5, suggestDays: 15, emailMatching: "as_import", skipCashback: true });
    expect(getMatchRules()).toMatchObject({ amountTolerance: 5, suggestDays: 15, emailMatching: "as_import", skipCashback: true, autoDays: 3 });
    expect(isDefaultMatchRules(getMatchRules())).toBe(false);
    expect(resetMatchRules()).toEqual(DEFAULT_MATCH_RULES);
  });

  it("falls back on values it doesn't know, and on a broken setting", () => {
    mockKv.set("recon_match_rules", JSON.stringify({ amountTolerance: 3, autoDays: "x", emailMatching: "wild", skipCharges: 1 }));
    expect(getMatchRules()).toEqual(DEFAULT_MATCH_RULES);
    mockKv.set("recon_match_rules", "{not json");
    expect(getMatchRules()).toEqual(DEFAULT_MATCH_RULES);
  });

  it("never lets the suggestion window end before the sure one", () => {
    setMatchRules({ autoDays: 5, suggestDays: 3 });
    expect(getMatchRules()).toMatchObject({ autoDays: 5, suggestDays: 5 });
  });
});

describe("the matcher under the rules", () => {
  it("matches only exact amounts when asked, or wider ones", () => {
    const pool = [entry("a", "2026-11-10", 500.5)];
    expect(matchStatementRows([row("2026-11-10", 500)], pool, undefined, undefined, { amountTolerance: 0 }).results[0].matched).toBeNull();
    expect(matchStatementRows([row("2026-11-10", 500)], [entry("b", "2026-11-10", 504)], undefined, undefined, { amountTolerance: 5 }).results[0].matched?.id).toBe("b");
  });

  it("uses the owner's day windows", () => {
    const pool = [entry("a", "2026-11-12", 500)];
    const sure = matchStatementRows([row("2026-11-10", 500)], pool, undefined, undefined, { autoDays: 1 }).results[0];
    expect(sure.confidence).toBe("suggested");
    const far = matchStatementRows([row("2026-11-10", 500)], [entry("b", "2026-11-22", 500)], undefined, undefined, { suggestDays: 15 }).results[0];
    expect(far.matched?.id).toBe("b");
    expect(far.confidence).toBe("suggested");
  });
});

describe("setting lines aside", () => {
  const rules = { ...DEFAULT_MATCH_RULES, skipCashback: true, skipCharges: true };
  it("sets aside only the kinds switched on", () => {
    expect(autoExcludeReason("5% FOOD CLUB CB", "credit", rules)).toBe("cashback");
    expect(autoExcludeReason("ANNUAL FEE GST", "debit", rules)).toBe("bank_charge");
    expect(autoExcludeReason("INTEREST CREDIT", "credit", rules)).toBeNull();
    expect(autoExcludeReason("SOME FOOD BANGALORE", "debit", rules)).toBeNull();
    expect(autoExcludeReason("5% FOOD CLUB CB", "credit", DEFAULT_MATCH_RULES)).toBeNull();
  });
  it("names interest as interest, not other", () => {
    expect(autoExcludeReason("INTEREST CREDIT", "credit", { ...DEFAULT_MATCH_RULES, skipInterest: true })).toBe("interest");
  });
});
