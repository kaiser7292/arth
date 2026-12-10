const mockStore = new Map<string, number>();

jest.mock("react-native-mmkv", () => ({
  MMKV: jest.fn().mockImplementation(() => ({
    getBoolean: () => undefined,
    getNumber: (k: string) => mockStore.get(k),
    getString: () => undefined,
    set: (k: string, v: number) => mockStore.set(k, v),
    delete: (k: string) => mockStore.delete(k),
    getAllKeys: () => [...mockStore.keys()],
  })),
}));

const mockHasAction = jest.fn();
const mockRequestReview = jest.fn();
jest.mock("expo-store-review", () => ({
  hasAction: () => mockHasAction(),
  requestReview: () => mockRequestReview(),
}));

import {
  MAX_ASKS,
  MIN_APPROVED,
  MIN_DAYS_BETWEEN_ASKS,
  MIN_DAYS_IN_USE,
  getReviewPromptState,
  maybeAskForReview,
  noteApproved,
  shouldAskForReview,
} from "../../services/review-prompt";

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.UTC(2026, 11, 1);
const ready = { approved: MIN_APPROVED, firstApprovedAt: T0, asks: 0, lastAskedAt: null };
const later = T0 + MIN_DAYS_IN_USE * DAY;

beforeEach(() => {
  mockStore.clear();
  mockHasAction.mockReset().mockResolvedValue(true);
  mockRequestReview.mockReset().mockResolvedValue(undefined);
});

describe("shouldAskForReview", () => {
  it("asks once Arth has been used enough", () => {
    expect(shouldAskForReview(ready, later)).toBe(true);
  });

  it("waits for enough approvals", () => {
    expect(shouldAskForReview({ ...ready, approved: MIN_APPROVED - 1 }, later)).toBe(false);
  });

  it("never asks in the first days, or before any approval", () => {
    expect(shouldAskForReview(ready, later - 1)).toBe(false);
    expect(shouldAskForReview({ ...ready, firstApprovedAt: null }, later)).toBe(false);
  });

  it("asks at most MAX_ASKS times ever", () => {
    expect(shouldAskForReview({ ...ready, asks: MAX_ASKS }, later + 1000 * DAY)).toBe(false);
  });

  it("leaves MIN_DAYS_BETWEEN_ASKS between asks", () => {
    const asked = { ...ready, asks: 1, lastAskedAt: later };
    expect(shouldAskForReview(asked, later + (MIN_DAYS_BETWEEN_ASKS - 1) * DAY)).toBe(false);
    expect(shouldAskForReview(asked, later + MIN_DAYS_BETWEEN_ASKS * DAY)).toBe(true);
  });
});

describe("noteApproved", () => {
  it("adds up approvals and remembers the first one", () => {
    noteApproved(3, T0);
    noteApproved(2, T0 + DAY);
    noteApproved(0, T0 + 2 * DAY);
    expect(getReviewPromptState()).toEqual({ approved: 5, firstApprovedAt: T0, asks: 0, lastAskedAt: null });
  });
});

describe("maybeAskForReview", () => {
  it("does nothing until the rules allow", async () => {
    noteApproved(MIN_APPROVED - 1, T0);
    expect(await maybeAskForReview(later)).toBe(false);
    expect(mockRequestReview).not.toHaveBeenCalled();
  });

  it("asks, records the ask, and won't ask again soon", async () => {
    noteApproved(MIN_APPROVED, T0);
    expect(await maybeAskForReview(later)).toBe(true);
    expect(mockRequestReview).toHaveBeenCalledTimes(1);
    expect(getReviewPromptState()).toMatchObject({ asks: 1, lastAskedAt: later });
    expect(await maybeAskForReview(later + DAY)).toBe(false);
    expect(mockRequestReview).toHaveBeenCalledTimes(1);
  });

  it("does nothing where Play can't show the sheet", async () => {
    mockHasAction.mockResolvedValue(false);
    noteApproved(MIN_APPROVED, T0);
    expect(await maybeAskForReview(later)).toBe(false);
    expect(getReviewPromptState().asks).toBe(0);
  });

  it("never throws", async () => {
    mockRequestReview.mockRejectedValue(new Error("Play unavailable"));
    noteApproved(MIN_APPROVED, T0);
    await expect(maybeAskForReview(later)).resolves.toBe(false);
  });
});
