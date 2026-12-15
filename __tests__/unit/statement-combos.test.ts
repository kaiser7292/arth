import { comboKey, suggestCombos, type ComboSide } from "../../services/reconciliation/statement-matcher";
import { formatStmtRange } from "../../services/reconciliation/reconciliation-crud";

jest.mock("../../database", () => ({ getDatabase: () => ({}) }));

/** Many-to-many suggestions: made-up lines and entries. Signed: money in +, money out −. */
const side = (id: string, date: string, signed: number, extra: Partial<ComboSide> = {}): ComboSide => ({ id, date, signed, ...extra });

describe("suggestCombos", () => {
  it("finds the one pair of entries that adds up to a line", () => {
    const out = suggestCombos(
      [side("L1", "2026-10-22", -5000)],
      [side("E1", "2026-10-22", -3000), side("E2", "2026-10-22", -2000), side("E3", "2026-10-23", -900)],
    );
    expect(out).toEqual([{ lineIds: ["L1"], entryIds: ["E1", "E2"] }]);
  });

  it("finds lines that add up to one entry (a refund in two parts), within ₹1", () => {
    const out = suggestCombos(
      [side("L1", "2026-10-25", 700), side("L2", "2026-10-27", 500.5)],
      [side("E1", "2026-10-24", 1200)],
    );
    expect(out).toEqual([{ lineIds: ["L1", "L2"], entryIds: ["E1"] }]);
  });

  it("suggests nothing when two combinations fit, unless the line's payee names only one", () => {
    const entries = [
      side("E1", "2026-10-22", -3000, { text: "Demomart" }),
      side("E2", "2026-10-22", -2000, { text: "Demomart" }),
      side("E3", "2026-10-22", -4000, { text: "Other shop" }),
      side("E4", "2026-10-22", -1000, { text: "Other shop" }),
    ];
    expect(suggestCombos([side("L1", "2026-10-22", -5000)], entries)).toEqual([]);
    expect(suggestCombos([side("L1", "2026-10-22", -5000, { payee: "Demomart" })], entries))
      .toEqual([{ lineIds: ["L1"], entryIds: ["E1", "E2"] }]);
  });

  it("ignores other directions, entries over a week away, and what the owner turned down", () => {
    expect(suggestCombos([side("L1", "2026-10-01", -5000)], [side("E1", "2026-10-01", 3000), side("E2", "2026-10-01", -8000)])).toEqual([]);
    expect(suggestCombos([side("L1", "2026-10-01", -5000)], [side("E1", "2026-10-01", -3000), side("E2", "2026-10-12", -2000)])).toEqual([]);
    const s = { lineIds: ["L1"], entryIds: ["E1", "E2"] };
    expect(suggestCombos([side("L1", "2026-10-01", -5000)], [side("E1", "2026-10-01", -3000), side("E2", "2026-10-02", -2000)], new Set([comboKey(s)]))).toEqual([]);
  });

  it("finds three entries, and uses each entry once", () => {
    const out = suggestCombos(
      [side("L1", "2026-10-10", -600), side("L2", "2026-10-10", -600)],
      [side("E1", "2026-10-10", -100), side("E2", "2026-10-10", -200), side("E3", "2026-10-10", -300)],
    );
    expect(out).toEqual([{ lineIds: ["L1"], entryIds: ["E1", "E2", "E3"] }]);
  });
});

describe("formatStmtRange", () => {
  it("writes a statement's days short", () => {
    expect(formatStmtRange("2026-10-01", "2026-10-31")).toBe("1–31 Oct");
    expect(formatStmtRange("2026-09-15", "2026-10-14")).toBe("15 Sep – 14 Oct");
    expect(formatStmtRange("2025-12-01", "2026-01-31")).toBe("1 Dec 2025 – 31 Jan 2026");
  });
});
