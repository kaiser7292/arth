/** merchantMapper (services/merchant-alias.ts): another phone's merchant name, under mine. Made-up names only. */
import { merchantMapper } from "@/services/merchant-alias";

jest.mock("@/database", () => ({ getDatabase: jest.fn() }));
jest.mock("@/services/settings", () => ({ bumpDataVersion: jest.fn() }));

const mine = merchantMapper([
  { sms_name: "SWIGGY", canonical_name: "Swiggy" },
  { sms_name: "Landlord", canonical_name: "Mr Sharma (rent)" },
  { sms_name: "Testmart Retail", canonical_name: "Testmart" },
]);

describe("merchantMapper", () => {
  it("uses my name for a merchant my aliases know, exactly or after cleaning", () => {
    expect(mine("landlord")).toBe("Mr Sharma (rent)");
    expect(mine("PYU*SWIGGY")).toBe("Swiggy");
    expect(mine("Swiggy")).toBe("Swiggy");
  });

  it("matches a close spelling the way new payments are matched", () => {
    expect(mine("Testmart Retail Pvt Ltd")).toBe("Testmart");
  });

  it("keeps their name when I have none for it, and nothing stays nothing", () => {
    expect(mine("Corner Bakery")).toBe("Corner Bakery");
    expect(mine(null)).toBeNull();
    expect(mine("")).toBe("");
  });
});
