/** The Groww check screen: what it says, and that nothing is saved without a tap. All names and figures are made up. */
import React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";

let mockGo: string | undefined = "1";
let mockLinked: string | null = "g";
const mockAlert = jest.fn();
const mockAccounts = jest.fn();
let mockUnder: Promise<unknown> | null = null;
jest.mock("expo-router", () => ({
  useLocalSearchParams: () => ({ go: mockGo }),
  useFocusEffect: (cb: () => void) => require("react").useEffect(cb, [cb]),
}));
jest.mock("@/hooks/use-color-scheme", () => ({ useColorScheme: () => ({ colorScheme: "light", colors: {} }) }));
jest.mock("@/hooks/use-alert", () => ({ useAlert: () => mockAlert }));
jest.mock("@/services/kite-connect", () => ({ getDematAccountsForPicker: () => mockAccounts() }));
const mockCreate = jest.fn(async () => "g");
jest.mock("@/services/broker-link", () => ({ getBrokerLinkedAccount: () => mockLinked, createBrokerAccount: () => mockCreate() }));
const mockCheck = jest.fn();
const mockApply = jest.fn();
let mockHeld: unknown = null;
jest.mock("@/services/viveka-link", () => ({
  ERROR_TEXT: { busy: "Viveka is still busy. Try again in a minute." },
  checkWithViveka: (id: string) => mockCheck(id),
  applyCheck: (r: unknown) => mockApply(r),
  checkUnderWay: () => mockUnder,
  dismissCheck: () => { mockHeld = null; },
  getGrowwLastSynced: () => null,
  lastCheck: () => mockHeld,
  linkGroww: async (id: string) => { mockLinked = id; },
  markSeen: jest.fn(),
  openViveka: jest.fn(),
  filledByOthers: async () => ({ z: "Zerodha" }),
  stopViveka: () => { mockLinked = null; },
  totalOf: (h: { qty: number; price: number | null }[]) => (h.some((x) => x.price == null) ? null : h.reduce((s, x) => s + x.qty * (x.price ?? 0), 0)),
  vivekaStatus: () => "ready",
}));

import VivekaCheckScreen from "../../app/investments/viveka-check";

const answer = { fileTo: "2026-06-30", addedBuys: 0, addedSells: 1, cash: { amount: 820, date: "2026-07-01", estimate: true }, holdings: [{ symbol: "AAA", name: "Aaa", qty: 50, avg: 50, price: 81, prev: 80, priceDate: "2026-07-01" }] };
const result = (k = {}) => ({ at: Date.now(), accountId: "g", error: null, answer, first: false, saved: false, differences: [{ key: "AAA:qty", label: "AAA", kind: "shares", arth: 90, viveka: 50 }], ...k });

beforeEach(() => {
  mockGo = "1";
  mockLinked = "g";
  mockHeld = null;
  mockUnder = null;
  jest.clearAllMocks();
  mockAccounts.mockImplementation(async () => [{ id: "g", label: "Groww" }, { id: "z", label: "Zerodha" }]);
  mockApply.mockImplementation(async (r: object) => ({ ...r, saved: true }));
});

it("asks once, shows each difference, and saves only on Update Arth", async () => {
  mockCheck.mockResolvedValue(result());
  render(<VivekaCheckScreen />);
  await screen.findByText("1 difference");
  expect(mockCheck).toHaveBeenCalledTimes(1);
  expect(screen.getByText("Arth 90")).toBeTruthy();
  expect(screen.getByText("Viveka 50")).toBeTruthy();
  expect(screen.getByText(/^Groww file up to .*30.*, plus 1 sale you typed\. Prices from .*1.*\.$/)).toBeTruthy();
  expect(mockApply).not.toHaveBeenCalled();
  await act(async () => { fireEvent.press(screen.getByText("Update Arth")); });
  await screen.findByText("Arth is updated");
  expect(screen.queryByText("Update Arth")).toBeNull();
});

it("Not now saves nothing", async () => {
  mockCheck.mockResolvedValue(result());
  render(<VivekaCheckScreen />);
  fireEvent.press(await screen.findByText("Not now"));
  await screen.findByText("Check now");
  expect(mockApply).not.toHaveBeenCalled();
});

it("shows a kept answer instead of asking again", async () => {
  mockHeld = result({ saved: true, differences: [] });
  render(<VivekaCheckScreen />);
  await screen.findByText("Everything matches");
  expect(mockCheck).not.toHaveBeenCalled();
});

it("warns when every share is gone, and says why a check failed", async () => {
  mockCheck.mockResolvedValueOnce(result({ answer: { ...answer, holdings: [] } }));
  const { unmount } = render(<VivekaCheckScreen />);
  await screen.findByText(/you hold no Groww shares/);
  unmount();
  mockCheck.mockResolvedValueOnce(result({ answer: null, error: "busy", differences: [] }));
  render(<VivekaCheckScreen />);
  await screen.findByText("Nothing was changed");
  expect(screen.getByText("Viveka is still busy. Try again in a minute.")).toBeTruthy();
  expect(screen.queryByText("Update Arth")).toBeNull();
});

it("first use: picks an account no other broker fills, then checks", async () => {
  mockLinked = null;
  mockCheck.mockResolvedValue(result({ first: true }));
  render(<VivekaCheckScreen />);
  await screen.findByText("Which account is your Groww account?");
  expect(mockCheck).not.toHaveBeenCalled();
  fireEvent.press(screen.getByText("Zerodha"));
  expect(mockLinked).toBeNull();
  await act(async () => { fireEvent.press(screen.getByText("Groww")); });
  await waitFor(() => expect(mockCheck).toHaveBeenCalledWith("g"));
  await screen.findByText("First check");
});

it("says when the accounts couldn't load, instead of offering to create one", async () => {
  mockLinked = null;
  mockAccounts.mockRejectedValueOnce(new Error("locked"));
  render(<VivekaCheckScreen />);
  await screen.findByText("Couldn't load your accounts");
  expect(screen.queryByText("Create a Groww account")).toBeNull();
  fireEvent.press(screen.getByText("Try again"));
  await screen.findByText("Create a Groww account");
});

it("a rebuilt screen still says why the check it joined failed", async () => {
  mockUnder = Promise.reject(new Error("The account is closed"));
  render(<VivekaCheckScreen />);
  await waitFor(() => expect(mockAlert).toHaveBeenCalledWith("Couldn't check", "The account is closed"));
});

it("opening Viveka drops the old answer, so it can't be saved after a correction there", async () => {
  mockCheck.mockResolvedValue(result());
  render(<VivekaCheckScreen />);
  await screen.findByText("Update Arth");
  fireEvent.press(screen.getByText("Open Viveka"));
  await waitFor(() => expect(screen.queryByText("Update Arth")).toBeNull());
  expect(screen.getByText("Check now")).toBeTruthy();
});
