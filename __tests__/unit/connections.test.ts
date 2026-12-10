/** Settings → Connections: what each row says. Pure; all values made up. */
jest.mock("react-native-mmkv", () => ({
  MMKV: jest.fn().mockImplementation(() => ({
    getBoolean: () => undefined,
    getNumber: () => undefined,
    getString: () => undefined,
    set: () => {},
    delete: () => {},
    contains: () => false,
    getAllKeys: () => [],
  })),
}));

import { brokerConnection, connectionsSummary, emailConnection } from "../../services/connections";

const now = new Date("2026-12-09T12:00:00");

describe("connection rows", () => {
  it("not set up, needs login, needs an account, connected", () => {
    const base = { id: "upstox" as const, connected: true, needsLogin: false, linked: true, lastSynced: "2026-12-09T09:41:00" };
    expect(brokerConnection({ ...base, connected: false }, now)).toMatchObject({ state: "off", badge: "Not set up", route: "/settings/upstox-connect" });
    expect(brokerConnection({ ...base, id: "kite", needsLogin: true }, now)).toMatchObject({ state: "attention", badge: "Needs login" });
    expect(brokerConnection({ ...base, linked: false }, now)).toMatchObject({ state: "attention", badge: "Link an account" });
    const ok = brokerConnection(base, now);
    expect(ok).toMatchObject({ state: "connected", badge: "Connected", name: "Upstox" });
    expect(ok.detail).toMatch(/^Synced today/);
  });

  it("bank emails: off, broken sign-in, connected", () => {
    expect(emailConnection({ address: null, authBroken: false, lastCheck: null }, now).state).toBe("off");
    expect(emailConnection({ address: "a@example.com", authBroken: true, lastCheck: null }, now).badge).toBe("Needs password");
    expect(emailConnection({ address: "a@example.com", authBroken: false, lastCheck: null }, now).detail).toBe("a@example.com · not checked yet");
  });

  it("the Settings line counts what's connected and names the first that needs a hand", () => {
    const off = brokerConnection({ id: "dhan", connected: false, needsLogin: false, linked: false, lastSynced: null }, now);
    const kite = brokerConnection({ id: "kite", connected: true, needsLogin: true, linked: true, lastSynced: null }, now);
    const angel = brokerConnection({ id: "angel", connected: true, needsLogin: false, linked: true, lastSynced: null }, now);
    const email = emailConnection({ address: "a@example.com", authBroken: false, lastCheck: null }, now);
    expect(connectionsSummary({ brokers: [kite, angel, off], email })).toBe("3 connected · Zerodha needs a login");
    expect(connectionsSummary({ brokers: [angel], email: null })).toBe("1 connected");
    expect(connectionsSummary({ brokers: [off], email: null })).toBe("Zerodha, Angel One, Upstox, Dhan, Zebpay");
    expect(connectionsSummary({ brokers: [off], email: emailConnection({ address: null, authBroken: false, lastCheck: null }, now) })).toBe("Brokers and bank emails");
    expect(connectionsSummary({ brokers: [], email: null })).toBe("Bank emails");
  });
});
