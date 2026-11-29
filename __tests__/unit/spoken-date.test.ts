/** Spoken dates and periods (docs/SPEED_AND_VOICE_PROPOSAL.md §2.2 B4, §2.3). */
import { readSpokenDate } from "@/utils/spoken-date";

// Wednesday 18 November 2026, noon.
const NOW = new Date(2026, 10, 18, 12);

describe("one day for a voice entry", () => {
  it.each([
    ["450 at swiggy today", "2026-11-18"],
    ["450 at swiggy yesterday", "2026-11-17"],
    ["kal 200 chai", "2026-11-17"],
    ["parso 300", "2026-11-16"],
    ["day before yesterday 300", "2026-11-16"],
    ["2 days ago 650", "2026-11-16"],
    ["do din pehle 650", "2026-11-16"],
    ["last friday 800", "2026-11-13"],
    ["on monday 120", "2026-11-16"],
    ["on the 5th 300", "2026-11-05"],
    ["300 on 5th", "2026-11-05"],
    ["on the 25th", "2026-10-25"],
    ["5th november 800", "2026-11-05"],
    ["november 5 800", "2026-11-05"],
    ["2 december", "2025-12-02"],
  ])("%s → %s", (said, day) => {
    expect(readSpokenDate(said, NOW)?.dateIso).toBe(day);
  });

  it("none said: undefined (today)", () => {
    expect(readSpokenDate("450 at swiggy", NOW)).toBeUndefined();
  });

  it("gives back the words, to take out of the sentence", () => {
    expect(readSpokenDate("450 at swiggy yesterday", NOW)?.match).toBe("yesterday");
  });
});

