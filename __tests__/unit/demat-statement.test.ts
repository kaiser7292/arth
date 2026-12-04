jest.mock("../../database", () => ({ getDatabase: () => ({}) }));

import { buildDematMonths, type DematTransferRow } from "../../services/demat-statement";

const ACC = "demat-1";
const t = (id: string, date: string, amount: number, out = false) => ({
  id,
  date,
  amount,
  from_account_id: out ? ACC : "bank",
  counterparty: "HDFC",
});

type Snap = { date: string; value: number };
const snaps = (kind: string, list: Snap[]) => list.map((s) => ({ id: `${kind}-${s.date}`, ...s }));
const months = (portfolio: Snap[], cash: Snap[], transfers: DematTransferRow[], today: string) =>
  buildDematMonths(ACC, snaps("p", portfolio), snaps("c", cash), transfers, today);
/** One month's days. */
const buildDematDays = (_acc: string, month: string, portfolio: Snap[], cash: Snap[], transfers: DematTransferRow[], today: string) =>
  months(portfolio, cash, transfers, today).find((m) => m.month === month)?.days ?? [];

describe("buildDematMonths", () => {
  it("splits each day's change into your money and the market's, newest first", () => {
    const days = buildDematDays(
      ACC,
      "2026-09",
      [
        { date: "2026-08-31", value: 100000 },
        { date: "2026-09-10", value: 112000 },
        { date: "2026-09-20", value: 105000 },
      ],
      [{ date: "2026-08-31", value: 0 }],
      [t("in1", "2026-09-10", 10000)],
      "2026-09-30",
    );
    expect(days.map((d) => d.date)).toEqual(["2026-09-20", "2026-09-10"]);
    // 10 Sep: 100k → 112k with 10k added = 2k market gain
    expect(days[1]).toMatchObject({ value: 112000, moneyIn: 10000, gain: 2000, gainPct: 1.82 });
    // 20 Sep: 112k → 105k, nothing moved = 7k loss
    expect(days[0]).toMatchObject({ value: 105000, gain: -7000, moneyIn: 0, moneyOut: 0 });
  });

  it("a transfer-only day moves the value, so the next snapshot doesn't count it as gain", () => {
    const days = buildDematDays(
      ACC,
      "2026-09",
      [
        { date: "2026-08-31", value: 50000 },
        { date: "2026-09-15", value: 30500 },
      ],
      [],
      [t("out1", "2026-09-05", 20000, true)],
      "2026-09-30",
    );
    const [snap, withdrawal] = days;
    expect(withdrawal).toMatchObject({ date: "2026-09-05", hasSnapshot: false, value: 30000, moneyOut: 20000, gain: 0 });
    expect(snap).toMatchObject({ date: "2026-09-15", value: 30500, gain: 500 });
  });

  it("ignores days after today", () => {
    const days = buildDematDays(ACC, "2026-10", [{ date: "2026-10-20", value: 1 }], [], [], "2026-10-08");
    expect(days).toEqual([]);
  });

  it("the first snapshot ever is the starting value, not a gain", () => {
    const days = buildDematDays(ACC, "2026-09", [{ date: "2026-09-12", value: 500000 }], [], [], "2026-09-30");
    expect(days).toHaveLength(1);
    expect(days[0]).toMatchObject({ isStart: true, gain: 0, value: 500000 });
  });

  it("a gain after skipped days says where it's measured from", () => {
    const days = buildDematDays(
      ACC,
      "2026-09",
      [
        { date: "2026-08-20", value: 100000 },
        { date: "2026-09-03", value: 101000 },
        { date: "2026-09-04", value: 102000 },
        { date: "2026-09-17", value: 99000 },
      ],
      [],
      [],
      "2026-09-30",
    );
    const byDate = Object.fromEntries(days.map((d) => [d.date, d]));
    expect(byDate["2026-09-03"]).toMatchObject({ gain: 1000, gainSince: "2026-08-20", isStart: false });
    expect(byDate["2026-09-04"]).toMatchObject({ gain: 1000, gainSince: null });
    expect(byDate["2026-09-17"]).toMatchObject({ gain: -3000, gainSince: "2026-09-04" });
  });

  it("gives every month with activity, newest first, with the market's gain for each", () => {
    const list = months(
      [
        { date: "2026-08-31", value: 100000 },
        { date: "2026-09-10", value: 112000 },
        { date: "2026-09-20", value: 105000 },
        { date: "2026-11-02", value: 108000 },
      ],
      [],
      [t("in1", "2026-09-10", 10000)],
      "2026-11-30",
    );
    expect(list.map((m) => [m.month, m.gain, m.days.length])).toEqual([
      ["2026-11", 3000, 1],
      ["2026-09", -5000, 2],
      ["2026-08", 0, 1],
    ]);
  });

  it("gives each day its idle cash and the rows saved that day, to edit", () => {
    const [m] = months(
      [{ date: "2026-09-01", value: 90000 }, { date: "2026-09-02", value: 91000 }],
      [{ date: "2026-09-01", value: 500 }, { date: "2026-09-03", value: 700 }],
      [t("in1", "2026-09-04", 1000)],
      "2026-09-30",
    );
    const byDate = Object.fromEntries(m.days.map((d) => [d.date, d]));
    expect(byDate["2026-09-02"]).toMatchObject({ value: 91500, cash: 500, cashSnap: null, portfolioSnap: { id: "p-2026-09-02", value: 91000 } });
    expect(byDate["2026-09-03"]).toMatchObject({ value: 91700, cash: 700, portfolioSnap: null, cashSnap: { id: "c-2026-09-03" } });
    expect(byDate["2026-09-04"]).toMatchObject({ value: 92700, hasSnapshot: false, portfolioSnap: null, cashSnap: null });
  });

  it("money moved after a month's last snapshot isn't read as the next month's gain", () => {
    const list = months(
      [{ date: "2026-09-10", value: 50000 }, { date: "2026-10-05", value: 61000 }],
      [],
      [t("in1", "2026-09-25", 10000)],
      "2026-10-31",
    );
    expect(list[0]).toMatchObject({ month: "2026-10", gain: 1000 });
  });

  it("measures a gain from the last snapshot, not from a day money moved", () => {
    const list = months(
      [{ date: "2026-09-10", value: 50000 }, { date: "2026-10-05", value: 61000 }],
      [],
      [t("in1", "2026-10-04", 10000)],
      "2026-10-31",
    );
    expect(list[0].days[0]).toMatchObject({ date: "2026-10-05", gain: 1000, gainSince: "2026-09-10" });
  });
});
