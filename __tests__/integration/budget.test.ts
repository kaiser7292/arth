/**
 * Budget service tests.
 */

let executedRuns: { sql: string; params: unknown[] }[] = [];
let mockRows: Record<string, unknown[]> = {};

const mockDb = {
  getAllAsync: jest.fn(async (sql: string) => mockRows[sql] ?? []),
  getFirstAsync: jest.fn(async (sql: string) => {
    const rows = mockRows[sql] ?? [];
    return rows[0] ?? null;
  }),
  runAsync: jest.fn(async (sql: string, ...params: unknown[]) => {
    executedRuns.push({ sql, params });
    return { changes: 1, lastInsertRowId: 1 };
  }),
  withTransactionAsync: jest.fn(async (cb: () => Promise<void>) => cb()),
};

jest.mock("../../database", () => ({
  getDatabase: () => mockDb,
}));

let mockUuidCounter = 0;
jest.mock("../../utils/uuid", () => ({
  generateUUID: () => `test-budget-uuid-${++mockUuidCounter}`,
}));

import {
  getBudgetsForMonth,
  getBudget,
  upsertBudget,
  getCurrentMonth,
} from "../../services/budget";

beforeEach(() => {
  executedRuns = [];
  mockRows = {};
  mockUuidCounter = 0;
  jest.clearAllMocks();
});

describe("getBudgetsForMonth", () => {
  it("queries budgets for a user and month", async () => {
    await getBudgetsForMonth("user-1", "2026-04");
    expect(mockDb.getAllAsync).toHaveBeenCalledWith(
      expect.stringContaining("WHERE b.user_id = ? AND b.month = ?"),
      "user-1",
      "2026-04",
    );
  });
});

describe("getBudget", () => {
  it("queries by user, category, and month", async () => {
    await getBudget("user-1", "cat-1", "2026-04");
    expect(mockDb.getFirstAsync).toHaveBeenCalledWith(
      expect.stringContaining("WHERE user_id = ? AND category_id = ? AND month = ?"),
      "user-1",
      "cat-1",
      "2026-04",
    );
  });
});

describe("upsertBudget", () => {
  it("inserts new budget when none exists", async () => {
    const id = await upsertBudget({
      user_id: "user-1",
      category_id: "cat-1",
      month: "2026-04",
      amount: 10000,
    });

    expect(id).toBe("test-budget-uuid-1");
    const insert = executedRuns.find((r) => r.sql.includes("INSERT INTO budgets"));
    expect(insert).toBeDefined();
    expect(insert!.params).toEqual([
      "test-budget-uuid-1",
      "user-1",
      "cat-1",
      "2026-04",
      10000,
      null,
    ]);
  });

  it("updates existing budget when one exists", async () => {
    // Mock an existing budget
    mockDb.getFirstAsync.mockResolvedValueOnce({
      id: "existing-budget",
      user_id: "user-1",
      category_id: "cat-1",
      month: "2026-04",
      amount: 5000,
      notes: null,
    });

    const id = await upsertBudget({
      user_id: "user-1",
      category_id: "cat-1",
      month: "2026-04",
      amount: 10000,
      notes: "Updated",
    });

    expect(id).toBe("existing-budget");
    // One atomic upsert (INSERT ... ON CONFLICT DO UPDATE) that reuses the existing row's id.
    const upsert = executedRuns.find((r) => r.sql.includes("INSERT INTO budgets"));
    expect(upsert).toBeDefined();
    expect(upsert!.sql).toContain("ON CONFLICT(user_id, category_id, month)");
    expect(upsert!.params).toEqual(["existing-budget", "user-1", "cat-1", "2026-04", 10000, "Updated"]);
  });
});

describe("getCurrentMonth", () => {
  it("returns current month in YYYY-MM format", () => {
    const result = getCurrentMonth();
    expect(result).toMatch(/^\d{4}-\d{2}$/);
    const now = new Date();
    const expected = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
    expect(result).toBe(expected);
  });
});
