/**
 * Statement matcher: the rules reconciliation relies on, and the stricter
 * unattended mode used when a statement arrives by email
 * (docs/EMAIL_IMAP_PROPOSAL.md, 10.1). All rows are made up.
 */
import {
  matchStatementRows,
  type ArthPoolEntry,
  type StatementRow,
} from "@/services/reconciliation/statement-matcher";

const row = (date: string, amount: number, direction: "debit" | "credit" = "debit"): StatementRow => ({
  date,
  amount,
  direction,
  narration: "DEMO",
});

const entry = (
  id: string,
  date: string,
  amount: number,
  direction: "debit" | "credit" = "debit",
): ArthPoolEntry => ({ id, kind: "expense", date, amount, direction, description: "demo" });

describe("matchStatementRows", () => {
  it("matches same amount and direction within 3 days as auto", () => {
    const { results } = matchStatementRows([row("2026-11-10", 486)], [entry("a", "2026-11-12", 486)]);
    expect(results[0].matched?.id).toBe("a");
    expect(results[0].confidence).toBe("auto");
    expect(results[0].dateDiff).toBe(2);
  });

  it("allows up to ₹1 difference", () => {
    const { results } = matchStatementRows([row("2026-11-10", 486)], [entry("a", "2026-11-10", 486.9)]);
    expect(results[0].matched?.id).toBe("a");
    const { results: off } = matchStatementRows([row("2026-11-10", 486)], [entry("a", "2026-11-10", 487.5)]);
    expect(off[0].matched).toBeNull();
  });

  it("suggests between 4 and 7 days, and leaves anything further unmatched", () => {
    const { results } = matchStatementRows([row("2026-11-10", 100)], [entry("a", "2026-11-15", 100)]);
    expect(results[0].confidence).toBe("suggested");
    const { results: far } = matchStatementRows([row("2026-11-10", 100)], [entry("a", "2026-11-20", 100)]);
    expect(far[0].matched).toBeNull();
  });

  it("never matches across directions", () => {
    const { results } = matchStatementRows([row("2026-11-10", 100, "credit")], [entry("a", "2026-11-10", 100, "debit")]);
    expect(results[0].matched).toBeNull();
  });

  it("uses each Arth entry once, so two equal rows need two entries", () => {
    const { results } = matchStatementRows(
      [row("2026-11-10", 250), row("2026-11-10", 250)],
      [entry("a", "2026-11-10", 250)],
    );
    expect(results[0].matched?.id).toBe("a");
    expect(results[1].matched).toBeNull();
  });

  it("takes the closest date when attended", () => {
    const { results } = matchStatementRows(
      [row("2026-11-10", 250)],
      [entry("far", "2026-11-12", 250), entry("near", "2026-11-10", 250)],
    );
    expect(results[0].matched?.id).toBe("near");
  });

  it("lists only unmatched entries inside the statement dates as extra in Arth", () => {
    const { extraInArth } = matchStatementRows(
      [row("2026-11-10", 100)],
      [entry("m", "2026-11-10", 100), entry("inside", "2026-11-20", 50), entry("before", "2026-10-28", 70)],
      "2026-11-01",
      "2026-11-30",
    );
    expect(extraInArth.map((e) => e.id)).toEqual(["inside"]);
  });

  describe("unattended (statement from email)", () => {
    it("leaves a row unmatched when two entries fit within 3 days", () => {
      const { results, extraInArth } = matchStatementRows(
        [row("2026-11-10", 250)],
        [entry("a", "2026-11-09", 250), entry("b", "2026-11-11", 250)],
        "2026-11-01",
        "2026-11-30",
        { unattended: true },
      );
      expect(results[0].matched).toBeNull();
      expect(extraInArth.map((e) => e.id).sort()).toEqual(["a", "b"]);
    });

    it("still matches when exactly one entry fits", () => {
      const { results } = matchStatementRows(
        [row("2026-11-10", 250)],
        [entry("a", "2026-11-10", 250), entry("old", "2026-11-19", 250)],
        undefined,
        undefined,
        { unattended: true },
      );
      expect(results[0].matched?.id).toBe("a");
      expect(results[0].confidence).toBe("auto");
    });

    it("leaves a row unmatched when two entries are 4 to 7 days off", () => {
      const { results } = matchStatementRows(
        [row("2026-11-10", 500)],
        [entry("a", "2026-11-15", 500), entry("b", "2026-11-16", 500)],
        undefined,
        undefined,
        { unattended: true },
      );
      expect(results[0].matched).toBeNull();
    });

    it("doesn't save a lone 4 to 7 day guess as a match", () => {
      const { results } = matchStatementRows(
        [row("2026-11-10", 500)],
        [entry("a", "2026-11-15", 500)],
        undefined,
        undefined,
        { unattended: true },
      );
      expect(results[0].matched).toBeNull();
    });

    it("resolves two equal rows once each has its own entry", () => {
      const { results } = matchStatementRows(
        [row("2026-11-10", 250), row("2026-11-25", 250)],
        [entry("a", "2026-11-10", 250), entry("b", "2026-11-25", 250)],
        undefined,
        undefined,
        { unattended: true },
      );
      expect(results.map((r) => r.matched?.id)).toEqual(["a", "b"]);
    });
  });

  describe("lines and entries that pick each other", () => {
    // Shaped like a card month with repeat food orders; values made up.
    const lines = [
      row("2026-11-15", 3265),
      row("2026-11-16", 165),
      row("2026-11-16", 316),
      row("2026-11-17", 291),
      row("2026-11-18", 307),
      row("2026-11-18", 165),
      row("2026-11-20", 291),
    ];
    const entries = [
      entry("nykaa", "2026-11-15", 3265),
      entry("s165a", "2026-11-16", 165),
      entry("s316", "2026-11-16", 316),
      entry("s291a", "2026-11-17", 291),
      entry("s307", "2026-11-18", 307),
      entry("s165b", "2026-11-18", 165),
      entry("s291b", "2026-11-20", 291),
    ];

    it("matches repeat amounts by their own day, unattended", () => {
      const { results, extraInArth } = matchStatementRows(lines, entries, "2026-11-15", "2026-12-15", { unattended: true });
      expect(results.map((r) => r.matched?.id)).toEqual(["nykaa", "s165a", "s316", "s291a", "s307", "s165b", "s291b"]);
      expect(results.every((r) => r.confidence === "auto")).toBe(true);
      expect(extraInArth).toEqual([]);
    });

    it("matches one of an entry logged twice and leaves the other as Extra", () => {
      const { results, extraInArth } = matchStatementRows(
        [row("2026-11-15", 3265)],
        [entry("first", "2026-11-15", 3265), entry("again", "2026-11-15", 3265)],
        "2026-11-01",
        "2026-11-30",
        { unattended: true },
      );
      expect(results[0].matched).not.toBeNull();
      expect(extraInArth).toHaveLength(1);
    });

    it("gives an entry to the line on its own day, not the first line that could take it", () => {
      const { results } = matchStatementRows(
        [row("2026-11-10", 500), row("2026-11-12", 500)],
        [entry("a", "2026-11-12", 500)],
        undefined,
        undefined,
        { unattended: true },
      );
      expect(results.map((r) => r.matched?.id ?? null)).toEqual([null, "a"]);
    });

    it("prefers the exact amount over one a rupee off on the same day", () => {
      const { results } = matchStatementRows(
        [row("2026-11-10", 500)],
        [entry("off", "2026-11-10", 500.8), entry("exact", "2026-11-10", 500)],
        undefined,
        undefined,
        { unattended: true },
      );
      expect(results[0].matched?.id).toBe("exact");
    });
  });
});
