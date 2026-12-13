import { mayNameMember, namesMember, paymentTo } from "../../services/household/payments";
import type { HouseholdItem } from "../../services/household/types";

describe("money paid to a household member", () => {
  it("knows the member's name, not a shop that starts with it", () => {
    expect(namesMember("SOURAV  BAID", "Sourav")).toBe(true);
    expect(namesMember("Mr Sourav Baid", "Sourav Baid")).toBe(true);
    expect(namesMember("SOURAV KUMAR", "Sourav Baid")).toBe(false); // another Sourav
    expect(namesMember("RAJ MEDICAL STORE", "Raj")).toBe(false);
    expect(namesMember("Krishna Sweets", "Krishna")).toBe(false);
    expect(namesMember("Sourav", "Al")).toBe(false);
    expect(namesMember(null, "Sourav")).toBe(false);
  });

  it("for matching one payment on two phones, also takes a first name alone or the surname first", () => {
    expect(mayNameMember("SOURAV", "Sourav Baid")).toBe(true);
    expect(mayNameMember("BAID SOURAV", "Sourav Baid")).toBe(true);
    expect(mayNameMember("SOURAV B", "Sourav Baid")).toBe(true);
    expect(mayNameMember("SOURAV MEDICAL STORE", "Sourav Baid")).toBe(false);
    expect(mayNameMember("Zepto", "Sourav")).toBe(false);
  });

  const tx = (over: Partial<HouseholdItem>, owes: Record<string, number>): HouseholdItem =>
    ({ id: "t1", kind: "tx", member_id: "aastha", merchant: "SOURAV BAID", paid: 5000, payload_json: JSON.stringify({ owes }), ...over }) as HouseholdItem;
  const names = new Map([["aastha", "Aastha"], ["sourav", "Sourav"]]);

  it("is a transfer only when it's on that member in full", () => {
    expect(paymentTo(tx({}, { sourav: 5000 }), names)).toBe("sourav");
    expect(paymentTo(tx({}, { sourav: 2500 }), names)).toBeNull(); // a bill they share
    expect(paymentTo(tx({ merchant: "Zepto" }, { sourav: 5000 }), names)).toBeNull();
    expect(paymentTo(tx({ kind: "ledger" }, { sourav: 5000 }), names)).toBeNull();
  });
});
