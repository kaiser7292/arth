import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";

/** The Payoff plan screen loads once per Generate, and again only when something is saved. */

const mockGenerate = jest.fn();
jest.mock("@/services/reports/loan-payoff-report", () => ({
  DEFAULT_LOAN_PAYOFF_INPUTS: { oneTimeAmount: 0, extraMonthlyAmount: 10000 },
  generateLoanPayoffReport: (...a: unknown[]) => mockGenerate(...a),
}));
jest.mock("@/services/reports/report-pdf-export", () => ({ exportLoanPayoffPDF: jest.fn(), sharePDF: jest.fn() }));
jest.mock("@/hooks/use-color-scheme", () => ({ useColorScheme: () => ({ colorScheme: "light", colors: {} }) }));
jest.mock("expo-router", () => {
  const { useEffect } = jest.requireActual("react");
  return { useRouter: () => ({ push: jest.fn() }), usePathname: () => "/goals/loan-payoff", useFocusEffect: (fn: () => void) => useEffect(() => fn(), [fn]) };
});

import LoanPayoffReportScreen from "@/app/goals/loan-payoff";
import { bumpDataVersion } from "@/services/settings";

const strategy = { name: "Avalanche", description: "", totalInterestPaid: 0, totalMonths: 1, debtFreeDate: "2030-01", interestSaved: 0, monthsSaved: 0, timeline: [], monthlyBreakdown: [] };
const made = () => ({
  generatedAt: "2026-12-03T00:00:00Z", dataAsOf: "2026-12-03", inputs: { oneTimeAmount: 0, extraMonthlyAmount: 10000 },
  loans: [], totalOutstanding: 1, totalMonthlyEMI: 1, weightedAvgRate: 9, lumpSums: [], lumpSumSkipped: [],
  naturalTotalInterest: 1, naturalEndDate: "2031-01-01", naturalMonths: 1, avalanche: strategy, snowball: { ...strategy, name: "Snowball" },
  recommended: "avalanche", interestDifference: 0, bestDebtFreeDate: "", maxInterestSaved: 0, maxMonthsSaved: 0, postDebtFreeMonthlySurplus: 1,
});
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 100)); });

beforeEach(() => mockGenerate.mockReset());

it("works the report out once, then again only after a save, keeping it when that fails", async () => {
  mockGenerate.mockImplementation(async () => made());
  render(<LoanPayoffReportScreen />);
  expect(mockGenerate).not.toHaveBeenCalled();
  fireEvent.press(screen.getByText("Generate report"));
  await waitFor(() => expect(screen.getByText("Reconfigure")).toBeTruthy());
  await settle();
  expect(mockGenerate).toHaveBeenCalledTimes(1);

  mockGenerate.mockImplementation(async () => { throw new Error("no"); });
  act(() => bumpDataVersion());
  await settle();
  expect(mockGenerate).toHaveBeenCalledTimes(2);
  expect(screen.getByText("Reconfigure")).toBeTruthy();
});

it("doesn't call a failure debt-free", async () => {
  mockGenerate.mockImplementation(async () => { throw new Error("no"); });
  render(<LoanPayoffReportScreen />);
  fireEvent.press(screen.getByText("Generate report"));
  await waitFor(() => expect(screen.getByText("Could not generate report")).toBeTruthy());
});
