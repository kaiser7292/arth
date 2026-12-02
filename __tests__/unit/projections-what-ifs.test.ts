/** Which of a scenario's entries move the 12-month line (services/projections.ts). Made-up data. */
const mockEntries: Record<string, unknown>[] = [];
jest.mock("../../services/financial-account", () => ({ getActiveAccounts: async () => [{ id: "bank", account_type: "savings" }] }));
jest.mock("../../services/account-balance", () => ({ getComputedBalances: async () => ({ bank: 10000 }), computeUnseededBalance: jest.fn() }));
jest.mock("../../services/my-month", () => ({ getMyMonth: async () => ({ moneyIn: 50000, spent: 45000, leftOver: 5000 }) }));
jest.mock("../../services/budget", () => ({ getCurrentMonth: () => jest.requireActual("../../utils/date").todayIso().slice(0, 7) }));
jest.mock("../../services/simulator", () => ({
  listActiveScenarios: async () => [{ id: "s1", name: "Test" }],
  getEntriesForScenario: async () => mockEntries,
}));

import { getProjection } from "../../services/projections";
import { todayIso } from "../../utils/date";

it("adds only what you planned yourself: the filled-in salary and EMIs are already in the average", async () => {
  const e = { status: "upcoming", date: todayIso(), from_account_id: null, to_account_id: null };
  mockEntries.push(
    { ...e, source: "seeded_forecast", direction: "in", amount: 50000 },
    { ...e, source: "seeded_reminder", direction: "out", amount: 9000 },
    { ...e, source: "manual", direction: "out", amount: 3000 },
  );
  const p = await getProjection("u1", new Set(["s1"]));
  const end = p.months[p.months.length - 1];
  expect(end.withWhatIfs - end.baseline).toBe(-3000);
  expect(p.scenarios[0]).toMatchObject({ plannedIn: 0, plannedOut: 3000, count: 1 });
});
