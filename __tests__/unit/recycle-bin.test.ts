import { agoLabel, localDayOf } from "../../utils/recycle-bin";

describe("when something was deleted", () => {
  // Local noon, so the day is the same whatever the zone the tests run in.
  const now = new Date(2026, 10, 20, 12, 0, 0);
  const at = (day: number, month = 10) => new Date(2026, month, day, 12, 0, 0).toISOString();

  it("counts days on this phone's calendar", () => {
    expect(agoLabel("Deleted", at(20), now)).toBe("Deleted today");
    expect(agoLabel("Deleted", at(19), now)).toBe("Deleted yesterday");
    expect(agoLabel("Rejected", at(8), now)).toBe("Rejected 12 days ago");
    expect(agoLabel("Deleted", at(1, 8), now)).toMatch(/^Deleted .*2026/);
    expect(agoLabel("Deleted", null, now)).toBeUndefined();
  });

  it("reads the database's zoneless time as UTC", () => {
    const local = new Date(2026, 10, 20, 0, 30, 0);
    const sqlite = local.toISOString().slice(0, 19).replace("T", " ");
    expect(localDayOf(sqlite)).toBe("2026-11-20");
  });
});
