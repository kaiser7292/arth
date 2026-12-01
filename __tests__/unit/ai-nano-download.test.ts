/** One model download at a time (services/ai/nano.ts): the queue's automatic one and Settings' button share it. */
let mockFinish: () => void = () => {};
const mockNativeDownload = jest.fn(
  () =>
    new Promise<void>((resolve) => {
      mockFinish = resolve;
    }),
);
jest.mock("../../modules/arth-nano", () => ({
  checkNanoReason: jest.fn(),
  checkNanoStatus: jest.fn(),
  downloadNano: (...args: unknown[]) => mockNativeDownload(...(args as [])),
  generateWithNano: jest.fn(),
  isNanoModulePresent: true,
  warmupNano: jest.fn(),
}));

import { downloadNano } from "../../services/ai/nano";

it("a second caller joins the download already going, and a later one starts afresh", async () => {
  const a = downloadNano();
  const b = downloadNano(() => {});
  expect(b).toBe(a);
  expect(mockNativeDownload).toHaveBeenCalledTimes(1);

  mockFinish();
  await a;
  await Promise.resolve();

  const c = downloadNano();
  expect(c).not.toBe(a);
  expect(mockNativeDownload).toHaveBeenCalledTimes(2);
  mockFinish();
  await c;
});
