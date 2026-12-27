/** Sync with Groww through Viveka: no box to type its value, and its differences lead to the check screen. Made-up values. */
import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react-native";

const mockPush = jest.fn();
let mockFocus: (() => void)[] = [];
jest.mock("expo-router", () => ({
  useRouter: () => ({ push: mockPush, dismissTo: jest.fn() }),
  useFocusEffect: (cb: () => void) => require("react").useEffect(() => { mockFocus.push(cb); cb(); }, [cb]),
}));
jest.mock("@/hooks/use-color-scheme", () => ({ useColorScheme: () => ({ colorScheme: "light", colors: {} }) }));
jest.mock("../../components/ui/Sheet", () => ({ Sheet: ({ visible, children }: { visible: boolean; children: unknown }) => (visible ? children : null) }));
let mockLinkedTo: string | null = "g";
jest.mock("@/services/broker-link", () => ({ getBrokerLinkedAccount: () => mockLinkedTo, createBrokerAccount: jest.fn(), linkBrokerAccount: jest.fn() }));
jest.mock("@/services/kite-connect", () => ({ getDematAccountsForPicker: async () => [], isKiteTokenExpired: () => false }));
let mockKept: { saved: boolean } | null = null;
let mockSynced: string | null = null;
const mockSeen = jest.fn();
jest.mock("@/services/viveka-link", () => ({ getGrowwLastSynced: () => mockSynced, growwFills: () => false, lastCheck: () => mockKept, markSeen: (r: unknown) => mockSeen(r) }));
const mockSync = jest.fn();
jest.mock("@/services/broker-sync", () => ({
  SYNC_BROKER_NAMES: { groww: "Groww", kite: "Zerodha" },
  SYNC_BROKER_ROUTES: {},
  growwResult: () => ({ broker: "groww", status: "saved", portfolio: 1, fund: 1 }),
  syncAllBrokers: () => mockSync(),
  syncBroker: jest.fn(),
}));
const move = { current: 100, holdings: 90, funds: 10, lastDate: "2026-07-01", previous: 90, previousDate: "2026-06-30", added: 0, updatedToday: true };
const mockReview = jest.fn();
jest.mock("@/services/investment-sync-review", () => ({
  getSyncAccounts: async () => [{ id: "g", name: "Groww", broker: "groww", asksFunds: true }],
  readAccountMove: async () => move,
  getSyncReview: (...a: unknown[]) => mockReview(...a),
  saveManualValues: jest.fn(),
}));

import SyncReviewScreen from "../../app/investments/sync-review";

it("skips typing, shows the differences, and counts Groww once Arth is updated", async () => {
  mockKept = { saved: false };
  mockSync.mockResolvedValue([{ broker: "groww", status: "differs", count: 2 }]);
  mockReview.mockResolvedValue({ lines: [], change: 0, changePct: null, added: 0, total: 100, since: null, compared: 0 });
  render(<SyncReviewScreen />);
  await screen.findByText(/^2 differences between Arth and Viveka/);
  expect(screen.queryByText("What are these worth today?")).toBeNull();
  expect(mockSeen).toHaveBeenCalledWith(mockKept);
  fireEvent.press(screen.getByText("See"));
  expect(mockPush).toHaveBeenCalledWith({ pathname: "/investments/viveka-check", params: { go: "1" } });

  mockKept = { saved: true };
  mockSynced = "2026-07-01T10:00:00Z";
  await act(async () => { mockFocus.forEach((f) => f()); });
  expect(screen.queryByText(/differences between/)).toBeNull();
  expect(mockReview.mock.calls.at(-1)![1]).toEqual([{ broker: "groww", status: "saved", portfolio: 1, fund: 1 }]);
});
