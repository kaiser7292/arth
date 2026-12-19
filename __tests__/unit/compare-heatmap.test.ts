/** Compare's heat map plan (services/compare-heatmap.ts): both periods, one step finer. */
import { fiscalQuarter, heatGrain, heatPlan, periodName, slotState, sumInto } from "@/services/compare-heatmap";

describe("compare heat map", () => {
  it("cuts a week into its 7 days", () => {
    const p = heatPlan("2026-12-07", "2026-12-13", "2026-12-14", "2026-12-20", 4);
    expect(p.grain).toBe("day");
    expect(p.slots.map((s) => s.header)).toEqual(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]);
    expect(p.slots[6]).toMatchObject({ prev: { start: "2026-12-13" }, cur: { start: "2026-12-20" } });
    expect([p.prevName, p.curName]).toEqual(["Dec W1", "Dec W2"]);
  });

  it("cuts a month into 1–7, 8–14, 15–21 and 22 to the end", () => {
    const p = heatPlan("2026-11-01", "2026-11-30", "2026-12-01", "2026-12-31", 4);
    expect(p.grain).toBe("week");
    expect(p.slots.map((s) => s.header)).toEqual(["1–7", "8–14", "15–21", "22–end"]);
    expect(p.slots[3]).toMatchObject({ prev: { start: "2026-11-22", end: "2026-11-30" }, cur: { start: "2026-12-22", end: "2026-12-31" } });
    expect([p.prevName, p.curName]).toEqual(["Nov", "Dec"]);
  });

  it("this month so far against last month by the same day", () => {
    const p = heatPlan("2026-11-01", "2026-11-19", "2026-12-01", "2026-12-19", 4);
    expect(p.slots.map((s) => s.header)).toEqual(["1–7", "8–14", "15–19"]);
    expect([p.prevName, p.curName]).toEqual(["Nov", "Dec"]);
  });

  it("cuts a quarter into its months and names quarters by the financial year", () => {
    const p = heatPlan("2026-07-01", "2026-09-30", "2026-10-01", "2026-12-31", 4);
    expect(p.grain).toBe("month");
    expect(p.slots.map((s) => [s.prev?.name, s.cur?.name])).toEqual([
      ["Jul", "Oct"],
      ["Aug", "Nov"],
      ["Sep", "Dec"],
    ]);
    expect([p.prevName, p.curName]).toEqual(["Q2", "Q3"]);
    // With a January start the same months are Q3 and Q4.
    const cal = heatPlan("2026-07-01", "2026-09-30", "2026-10-01", "2026-12-31", 1);
    expect([cal.prevName, cal.curName]).toEqual(["Q3", "Q4"]);
  });

  it("cuts a financial year into its quarters", () => {
    const p = heatPlan("2025-04-01", "2026-03-31", "2026-04-01", "2027-03-31", 4);
    expect(p.grain).toBe("quarter");
    expect(p.slots.map((s) => s.header)).toEqual(["Q1", "Q2", "Q3", "Q4"]);
    expect(p.slots[2].cur).toMatchObject({ start: "2026-10-01", end: "2026-12-31" });
    expect([p.prevName, p.curName]).toEqual(["FY25-26", "FY26-27"]);
    expect(heatPlan("2025-01-01", "2025-12-31", "2026-01-01", "2026-12-31", 1).curName).toBe("2026");
  });

  it("picks a step for custom ranges that keeps the grid readable", () => {
    expect(heatGrain("2026-01-01", "2026-01-05", "2026-02-01", "2026-02-05")).toBe("day");
    expect(heatGrain("2026-01-01", "2026-02-04", "2026-03-01", "2026-04-04")).toBe("week");
    expect(heatGrain("2026-08-15", "2026-10-14", "2026-10-15", "2026-12-14")).toBe("month");
    expect(heatGrain("2026-01-01", "2026-05-31", "2026-06-01", "2026-10-31")).toBe("month");
    expect(heatGrain("2022-01-01", "2023-12-31", "2024-01-01", "2025-12-31")).toBe("quarter");
    expect(heatGrain("2016-01-01", "2020-12-31", "2021-01-01", "2025-12-31")).toBe("year");
  });

  it("knows what's done, running and still to come, and adds rows into slots", () => {
    const p = heatPlan("2026-11-01", "2026-11-30", "2026-12-01", "2026-12-31", 4);
    const today = "2026-12-19";
    expect(p.slots.map((s) => slotState(s.cur!, today))).toEqual(["done", "done", "so_far", "to_come"]);
    const sums = sumInto(p.slots.map((s) => s.cur), [
      { date: "2026-12-02", amount: 100 },
      { date: "2026-12-07", amount: 50 },
      { date: "2026-12-08", amount: 30 },
    ]);
    expect(sums.map((s) => s.total)).toEqual([150, 30, 0, 0]);
    expect(fiscalQuarter(2, 4)).toBe("Q4");
    expect(periodName("2026-11-29", "2026-12-05", 4)).toBe("Nov W5");
    expect(periodName("2026-11-29", "2026-12-08", 4)).toBe("29 Nov–8 Dec");
  });

  it("names custom ranges with their years where needed, and weeks of a custom range W1, W2", () => {
    expect(periodName("2023-04-01", "2025-03-31", 4)).toBe("FY23-25");
    expect(periodName("2025-11-15", "2026-01-14", 4)).toBe("15 Nov 25–14 Jan 26");
    const p = heatPlan("2026-11-10", "2026-12-09", "2026-12-10", "2027-01-08", 4);
    expect(p.grain).toBe("week");
    expect(p.slots.map((s) => s.header)).toEqual(["W1", "W2", "W3", "W4"]);
  });
});

describe("ranges that end before they start", () => {
  it("gives an empty plan when both do, instead of an error", () => {
    expect(heatPlan("2026-11-30", "2026-11-01", "2026-12-31", "2026-12-01", 4).slots).toEqual([]);
  });
  it("shows the other period when only one does", () => {
    expect(() => heatPlan("2026-11-30", "2026-11-01", "2026-12-01", "2026-12-31", 4)).not.toThrow();
  });
});
