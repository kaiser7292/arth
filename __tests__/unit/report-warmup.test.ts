/** Reports got ready in the background, called the way their screens call them. */
let mockVersion = 1;
jest.mock("react-native", () => ({
  AppState: { currentState: "active", addEventListener: jest.fn(() => ({ remove: jest.fn() })) },
  InteractionManager: { runAfterInteractions: (fn: () => void) => fn() },
}));
jest.mock("@/services/settings", () => ({
  getDataVersion: () => mockVersion,
  getFYStartMonth: () => 4,
  subscribeDataVersion: jest.fn(() => ({ remove: jest.fn() })),
}));
jest.mock("@/services/budget", () => ({ getCurrentMonth: () => "2026-11" }));
jest.mock("@/services/my-month", () => ({ getMyMonth: jest.fn(async () => ({})) }));
jest.mock("@/services/insight-engine", () => ({ getInsights: jest.fn(async () => []) }));
jest.mock("@/services/cash-flow", () => ({ getCashFlow: jest.fn(async () => ({})) }));
jest.mock("@/services/month-story", () => ({ loadMonthStory: jest.fn(async () => ({})) }));
jest.mock("@/services/analytics-forecast", () => ({ getAnalyticsForecast: jest.fn(async () => ({})) }));
jest.mock("@/services/regulars", () => ({ loadRegulars: jest.fn(async () => ({})) }));
jest.mock("@/services/financial-cockpit", () => ({ getFinancialCockpit: jest.fn(async () => null) }));
jest.mock("@/services/reports/financial-health-report", () => ({ generateFinancialHealthReport: jest.fn(async () => ({})) }));
jest.mock("@/utils/logger", () => ({ logger: { warn: jest.fn() } }));

import { getCashFlow } from "@/services/cash-flow";
import { getFinancialCockpit } from "@/services/financial-cockpit";
import { getInsights } from "@/services/insight-engine";
import { getMyMonth } from "@/services/my-month";
import { generateFinancialHealthReport } from "@/services/reports/financial-health-report";
import { warmReports } from "@/services/report-warmup";
import { previousMonth, sixMonthsBack } from "@/utils/date";

beforeEach(() => {
  jest.clearAllMocks();
  mockVersion = 1;
});

it("counts six months back for Insights' cash-flow card, across a year end", () => {
  expect(sixMonthsBack("2026-11")).toBe("2026-06");
  expect(sixMonthsBack("2026-03")).toBe("2025-10");
  expect(previousMonth("2026-01")).toBe("2025-12");
});

it("calls each report the way its screen does", async () => {
  expect(await warmReports()).toBe(9);
  expect(getMyMonth).toHaveBeenCalledWith("default-user", "2026-10"); // last month too
  expect(getMyMonth).toHaveBeenCalledWith("default-user", "2026-11");
  expect(getInsights).toHaveBeenCalledWith("default-user");
  expect(getCashFlow).toHaveBeenCalledWith("default-user", "2026-06", "2026-11", "2026-11");
  expect(getFinancialCockpit).toHaveBeenCalledWith("default-user", "2026");
});

it("stops when something is saved part-way, and one failure doesn't stop the rest", async () => {
  (getInsights as jest.Mock).mockRejectedValueOnce(new Error("busy"));
  (getCashFlow as jest.Mock).mockImplementationOnce(async () => {
    mockVersion = 2; // saved while cash flow was being worked out
    return {};
  });
  const done = await warmReports();
  expect(getCashFlow).toHaveBeenCalled();
  expect(done).toBe(3); // My month, last month, then cash flow; Insights failed
  expect(generateFinancialHealthReport).not.toHaveBeenCalled();
});
