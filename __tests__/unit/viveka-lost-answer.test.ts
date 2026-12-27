/** Android can lose the companion app's answer. The check must end anyway, and never before the answer had its chance. */
let mockChange: (s: string) => void = () => {};
const mockRemove = jest.fn();
let mockSend: (v: string | null) => void = () => {};
jest.mock("react-native", () => ({ AppState: { addEventListener: (_: string, cb: (s: string) => void) => { mockChange = cb; return { remove: mockRemove }; } } }));
jest.mock("expo-modules-core", () => ({ requireOptionalNativeModule: () => ({ askHoldings: () => new Promise((done) => { mockSend = done; }) }) }));

import { askHoldings } from "../../modules/arth-viveka";

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

it("waits as long as Viveka is in front, then gives up soon after Arth is back", async () => {
  const done = jest.fn();
  void askHoldings("r").then(done);
  mockChange("background");
  await jest.advanceTimersByTimeAsync(10 * 60_000);
  expect(done).not.toHaveBeenCalled();
  mockChange("active");
  await jest.advanceTimersByTimeAsync(6_000);
  expect(done).toHaveBeenCalledWith(null);
  expect(mockRemove).toHaveBeenCalled();
});

it("passes the answer on", async () => {
  const going = askHoldings("r");
  mockChange("background");
  mockSend("{}");
  await expect(going).resolves.toBe("{}");
});
