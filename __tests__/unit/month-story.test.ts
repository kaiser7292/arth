/** The month story (services/month-story.ts): facts worked out by code. Made-up data only. */
import { buildMonthStory, dayLabel, headlineSet, keptPct, monthShareLines, perDayOf, pickPersona, plainHeadline, prevYm, storyFacts, storyTiles } from "@/services/month-story";

jest.mock("@/utils/format", () => ({
  formatShortAmount: (n: number) => `₹${n >= 1000 ? `${Math.round(n / 100) / 10}K` : n}`,
}));

let seq = 0;
const row = (date: string, amount: number, merchant: string | null = null, cat: string | null = "food") => ({
  id: `r${++seq}`,
  date,
  amount,
  category_id: cat,
  merchant_name: merchant,
  raw_merchant_name: null,
});

const NAMES = new Map([
  ["food", "Food & Dining"],
  ["fuel", "Fuel"],
  ["shop", "Shopping"],
]);

describe("month story", () => {
  it("compares the running month with last month by the same day", () => {
    const now = [row("2026-11-02", 1000), row("2026-11-05", 2000), row("2026-11-20", 9000)];
    const before = [row("2026-10-03", 4000), row("2026-10-09", 3000), row("2026-10-28", 50000)];
    const s = buildMonthStory("2026-11", now, before, NAMES, 0, new Date(2026, 10, 10));
    expect(s.isCurrent).toBe(true);
    expect(s.day).toBe(10);
    expect(s.spent).toBe(3000); // the 20th hasn't happened yet
    expect(s.prevSameDay).toBe(7000);
    expect(s.prevTotal).toBe(57000);
    expect(s.cumulative).toHaveLength(10);
    expect(s.quietDays).toBe(8);
    expect(plainHeadline(s)).toBe("You're ₹4K under October's pace.");
  });

  it("finds the loyal place, the biggest day, and what rose and fell", () => {
    const now = [
      row("2026-10-01", 200, "Testmart Cafe"),
      row("2026-10-04", 220, "Testmart Cafe"),
      row("2026-10-08", 240, "testmart cafe"),
      row("2026-10-12", 6000, "Big Store", "shop"),
      row("2026-10-12", 300, "Testmart Cafe"),
      row("2026-10-15", 800, "Fuel Stop", "fuel"),
    ];
    const before = [row("2026-09-05", 3000, "Fuel Stop", "fuel"), row("2026-09-06", 1000, "Big Store", "shop")];
    const s = buildMonthStory("2026-10", now, before, NAMES, 2, new Date(2026, 10, 27));
    expect(s.isCurrent).toBe(false);
    expect(s.day).toBe(31);
    expect(s.topPlace).toMatchObject({ name: "Testmart Cafe", count: 4 });
    expect(s.biggestDay).toMatchObject({ date: "2026-10-12", amount: 6300, count: 2 });
    expect(s.rise).toMatchObject({ name: "Shopping", pct: 500 });
    expect(s.drop).toMatchObject({ name: "Fuel", pct: -73 });
    expect(s.budgetsOver).toBe(2);
    // One payment is 77% of the month: that's what stands out.
    expect(s.persona.label).toBe("The big-ticket month");
    expect(storyTiles(s).map((t) => t.value)).toEqual(["4 visits", "−73%", "26"]);
    // The AI only words the pace: no places, categories or badges to repeat.
    expect(storyFacts(s)).toEqual(["Spent ₹7.8K in October", "That is ₹3.8K more than September"]);
  });

  it("names the month after what stands out", () => {
    const base = buildMonthStory("2026-10", [row("2026-10-03", 500)], [], NAMES, 0, new Date(2026, 10, 1));
    expect(pickPersona({ ...base, biggestPayment: null, topCategory: { categoryId: "food", name: "Food & Dining", amount: 500, share: 0.6 } }).label).toBe("The foodie month");
    expect(pickPersona({ ...base, prevSameDay: 100, spent: 200, biggestPayment: null }).label).toBe("The big-spend month");
    expect(pickPersona({ ...base, prevSameDay: 1000, spent: 500, quietDays: 20, biggestPayment: null }).label).toBe("The quiet month");
    expect(pickPersona({ ...base, prevSameDay: 0, biggestPayment: null, topCategory: null }).label).toBe("A steady month");
  });

  it("small category changes aren't news", () => {
    const s = buildMonthStory("2026-10", [row("2026-10-03", 1100)], [row("2026-09-03", 1000)], NAMES, 0, new Date(2026, 10, 1));
    expect(s.rise).toBeNull();
    expect(s.drop).toBeNull();
  });

  it("an empty month says so", () => {
    const s = buildMonthStory("2026-11", [], [row("2026-10-03", 1000)], NAMES, 0, new Date(2026, 10, 5));
    expect(s.payments).toBe(0);
    expect(plainHeadline(s)).toBe("A clean slate: nothing spent in November yet.");
    expect(storyTiles(s).map((t) => t.label)).toEqual(["No-spend days"]);
  });

  it("a finished month is compared with all of the month before", () => {
    const s = buildMonthStory("2026-11", [row("2026-11-04", 1000)], [row("2026-10-04", 1000), row("2026-10-31", 5000)], NAMES, 0, new Date(2026, 11, 3));
    expect(s.prevSameDay).toBe(6000);
    expect(s.prevSameDay).toBe(s.prevTotal);
    expect(s.drop).toMatchObject({ name: "Food & Dining", before: 6000 });
  });

  it("dates and months", () => {
    expect(prevYm("2026-01")).toBe("2025-12");
    expect(dayLabel("2026-11-08")).toBe("Sun 8 Nov");
  });

  describe("headlines", () => {
    const NOV_10 = new Date(2026, 10, 10);
    const cafe = [2, 3, 4, 5, 6].map((d) => row(`2026-11-0${d}`, 200, "Corner Cafe"));
    const before = [3, 5, 7].map((d) => row(`2026-10-0${d}`, 3000, "Fuel Stop", "fuel"));

    it("says the pace, why, and the payment that stood out, and never the most-visited place", () => {
      const now = [...cafe, row("2026-11-07", 2000, "Big Store", "shop")];
      const s = buildMonthStory("2026-11", now, before, NAMES, 0, NOV_10);
      expect(s.topPlace?.name).toBe("Corner Cafe");
      expect(headlineSet(s)).toEqual([
        "You're ₹6K under October's pace.",
        "Fuel made the difference: ₹9K less than by this day in October.",
        "One payment is 67% of your month so far: ₹2K to Big Store.",
      ]);
    });

    it("leaves out a big payment in the category just named", () => {
      const now = [...cafe, row("2026-11-07", 20000, "Big Store", "shop")];
      const s = buildMonthStory("2026-11", now, [row("2026-10-03", 1000, "Small Store", "shop"), row("2026-10-09", 1000)], NAMES, 0, NOV_10);
      expect(headlineSet(s)).toEqual(["You're ₹19K ahead of October's pace.", "Shopping made the difference: ₹19K more than by this day in October."]);
    });

    it("leaves out a big payment that comes every month", () => {
      const now = [...cafe, row("2026-11-07", 20000, "Landlord", "shop")];
      const s = buildMonthStory("2026-11", now, [row("2026-10-05", 19500, "landlord", "shop"), row("2026-10-09", 1000)], NAMES, 0, NOV_10);
      expect(headlineSet(s)).toHaveLength(1);
      // ...but not the one-off behind it.
      const withLaptop = buildMonthStory("2026-11", [...now, row("2026-11-08", 15000, "Laptop Shop", null)], [row("2026-10-05", 19500, "landlord", "shop")], NAMES, 0, NOV_10);
      expect(headlineSet(withLaptop)[1]).toBe("One payment is 42% of your month so far: ₹15K to Laptop Shop.");
    });

    it("says only the pace in the first week", () => {
      const now = [...cafe, row("2026-11-06", 2000, "Big Store", "shop")];
      const s = buildMonthStory("2026-11", now, before, NAMES, 0, new Date(2026, 10, 6));
      expect(headlineSet(s)).toEqual([plainHeadline(s)]);
    });

    it("names a category that's new this month over a smaller rise", () => {
      const now = [...[2, 3, 4, 5, 6].map((d) => row(`2026-11-0${d}`, 4000, null, "fuel")), row("2026-11-07", 3000, null, "shop")];
      const s = buildMonthStory("2026-11", now, [row("2026-10-02", 1000, null, "shop"), row("2026-10-03", 5000)], NAMES, 0, NOV_10);
      expect(s.rise?.name).toBe("Shopping");
      expect(headlineSet(s)[1]).toBe("Fuel made the difference: ₹20K more than by this day in October.");
    });

    it("doesn't call a bill that hasn't been paid yet a saving", () => {
      const s = buildMonthStory("2026-11", cafe, [row("2026-10-05", 20000, "Landlord", "shop")], NAMES, 0, NOV_10);
      expect(headlineSet(s)).toEqual([plainHeadline(s)]);
    });

    it("names no category when none is behind half the difference", () => {
      const now = [row("2026-11-02", 2000), row("2026-11-03", 2000, null, "fuel"), row("2026-11-04", 2000, null, "shop")];
      const prev = [row("2026-10-02", 4000), row("2026-10-03", 4000, null, "fuel"), row("2026-10-04", 4000, null, "shop")];
      expect(headlineSet(buildMonthStory("2026-11", now, prev, NAMES, 0, NOV_10))).toEqual(["You're ₹6K under October's pace."]);
    });
  });

  it("puts the phone's own wording in place of the pace, and leaves a clean slate as one headline", () => {
    const before = [row("2026-10-03", 4000)];
    const empty = buildMonthStory("2026-11", [], before, NAMES, 0, new Date(2026, 10, 10));
    expect(headlineSet(empty)).toEqual([plainHeadline(empty)]);
    const s = buildMonthStory("2026-11", [row("2026-11-02", 500, "Corner Cafe")], before, NAMES, 0, new Date(2026, 10, 10));
    const set = headlineSet(s, "Written by the phone.");
    expect(set[0]).toBe("Written by the phone.");
    expect(set).not.toContain(plainHeadline(s));
  });

  it("gives the story pages their days, categories, share kept and share-card lines", () => {
    const now = [row("2026-11-02", 1000, "Testmart Cafe"), row("2026-11-02", 500, "Testmart Cafe"), row("2026-11-05", 3000, "Big Store", "shop")];
    const before = [row("2026-10-03", 5000)];
    const s = buildMonthStory("2026-11", now, before, NAMES, 0, new Date(2026, 10, 6));
    // Six days counted, the rest of November still to come.
    const days = perDayOf(s);
    expect(days).toHaveLength(30);
    expect(days.slice(0, 6)).toEqual([0, 1500, 0, 0, 3000, 0]);
    expect(days[6]).toBeNull();
    expect(s.categories.map((c) => [c.name, Math.round(c.share * 100)])).toEqual([
      ["Shopping", 67],
      ["Food & Dining", 33],
    ]);
    expect(s.biggestPayment).toMatchObject({ id: expect.any(String), name: "Big Store", amount: 3000 });

    expect(keptPct(s)).toBeNull();
    expect(keptPct({ ...s, moneyIn: 18000 })).toBe(75);

    const money = (n: number) => `Rs ${n}`;
    const shown = monthShareLines({ ...s, moneyIn: 18000 }, false, money);
    expect(shown[0]).toEqual({ label: "Spent so far", value: "Rs 4500" });
    expect(shown).toContainEqual({ label: "Kept of what came in", value: "75%" });
    expect(shown).toContainEqual({ label: "Kept going back to", value: "Testmart Cafe · 2×" });
    // Hidden: no rupees anywhere on the card.
    const hidden = monthShareLines(s, true, money);
    expect(hidden[0]).toEqual({ label: "Payments", value: "3" });
    expect(hidden.some((l) => l.value.includes("Rs"))).toBe(false);
  });
});
