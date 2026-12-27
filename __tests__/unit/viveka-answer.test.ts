/** Reading and comparing the companion app's answer. All names and figures are made up. */
jest.mock("../../modules/arth-viveka", () => ({ askHoldings: jest.fn(), openViveka: jest.fn(), vivekaStatus: () => "ready" }));
jest.mock("../../database", () => ({ getDatabase: () => ({}) }));

import { compare, readAnswer, totalOf, type GrowwHolding } from "@/services/viveka-link";

const REQ = "11111111-2222-3333-4444-555555555555";
const share = (k: Record<string, unknown> = {}) => ({ symbol: "AAA", name: "Aaa Ltd", qty: 50, avg: 50, price: 81, prev: 80, price_date: "2026-07-01", ...k });
const answer = (k: Record<string, unknown> = {}) =>
  JSON.stringify({ version: 1, broker: "groww", request: REQ, made: "2026-07-01T15:00:00", file_to: "2026-06-30", added_buys: 0, added_sells: 1, holdings: [share()], cash: { amount: 8200, date: "2026-07-01", estimate: true }, ...k });
const err = (raw: string | null) => {
  const r = readAnswer(raw, REQ);
  return r.ok ? null : r.error;
};
const mine = (k: Partial<GrowwHolding> = {}): GrowwHolding => ({ symbol: "AAA", name: "Aaa Ltd", qty: 50, avg: 50, price: 70, prev: null, priceDate: "2026-06-30", ...k });

describe("readAnswer", () => {
  it("reads a good answer", () => {
    const r = readAnswer(answer(), REQ);
    expect(r).toEqual({ ok: true, answer: { fileTo: "2026-06-30", addedBuys: 0, addedSells: 1, cash: { amount: 8200, date: "2026-07-01", estimate: true }, holdings: [mine({ price: 81, prev: 80, priceDate: "2026-07-01" })] } });
  });

  it("says why when there's nothing to use", () => {
    expect(err(null)).toBe("no_answer");
    expect(err("nonsense")).toBe("failed");
    expect(err("null")).toBe("failed");
    expect(err(JSON.stringify({ error: "not_allowed" }))).toBe("not_allowed");
    expect(err(JSON.stringify({ error: "toString" }))).toBe("failed");
    expect(err(answer({ version: 2 }))).toBe("too_old");
  });

  it("refuses an answer to another question, another broker, or anything malformed", () => {
    expect(err(answer({ request: "x" }))).toBe("failed");
    expect(err(answer({ broker: "zerodha" }))).toBe("failed");
    for (const bad of [{ qty: -1 }, { qty: "50" }, { qty: 0 }, { avg: null }, { price: 0 }, { price_date: "yesterday" }, { symbol: "a b" }]) {
      expect(err(answer({ holdings: [share(bad)] }))).toBe("failed");
    }
    expect(err(answer({ holdings: [share(), share()] }))).toBe("failed");
    expect(err(answer({ holdings: Array.from({ length: 501 }, (_, i) => share({ symbol: `S${i}` })) }))).toBe("failed");
    expect(err(answer({ cash: { amount: "lots", date: "2026-07-01" } }))).toBe("failed");
    expect(err(answer({ pad: "x".repeat(200_001) }))).toBe("failed");
  });

  it("keeps a share without a price, and then has no total", () => {
    const r = readAnswer(answer({ holdings: [share(), share({ symbol: "BBB", price: null, price_date: null })] }), REQ);
    expect(r.ok && totalOf(r.answer.holdings)).toBeNull();
  });
});

describe("compare", () => {
  const v = (() => {
    const r = readAnswer(answer(), REQ);
    if (!r.ok) throw new Error();
    return r.answer;
  })();

  it("ignores price moves", () => {
    expect(compare({ holdings: [mine()], value: 3500, cash: 8200.5 }, v)).toEqual([]);
  });

  it("finds changed, new and gone shares, cost and cash", () => {
    const d = compare({ holdings: [mine({ qty: 90 }), mine({ symbol: "OLD", qty: 5 })], value: 1, cash: 5000 }, v);
    expect(d.map((x) => [x.label, x.kind, x.arth, x.viveka])).toEqual([["AAA", "shares", 90, 50], ["OLD", "shares", 5, 0], ["Cash", "cash", 5000, 8200]]);
    expect(compare({ holdings: [mine({ avg: 50.02 })], value: 1, cash: 8200 }, v)[0].kind).toBe("cost");
    expect(compare({ holdings: [mine({ avg: 50.01 })], value: 1, cash: 8200 }, v)).toEqual([]);
  });

  it("puts only the totals side by side the first time", () => {
    expect(compare({ holdings: null, value: 4000, cash: 8200 }, v)).toEqual([{ key: "total", label: "Shares, in all", kind: "total", arth: 4000, viveka: 4050 }]);
  });

  it("leaves cash out when Viveka doesn't know it", () => {
    expect(compare({ holdings: [mine()], value: 1, cash: 5 }, { ...v, cash: null })).toEqual([]);
  });
});
