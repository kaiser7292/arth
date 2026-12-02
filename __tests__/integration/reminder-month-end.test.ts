import { DatabaseSync } from "node:sqlite";

/** Month-end reminders: the date math, the reminder writes on the real schema, and the one-time repair. */
let mockDb: DatabaseSync;
let mockNextId = 0;
const mockAdapter = {
  execAsync: async (sql: string) => {
    mockDb.exec(sql);
  },
  runAsync: async (sql: string, ...params: unknown[]) => {
    const flat = params.length === 1 && Array.isArray(params[0]) ? (params[0] as unknown[]) : params;
    const r = mockDb.prepare(sql).run(...(flat as never[]));
    return { changes: Number(r.changes), lastInsertRowId: Number(r.lastInsertRowid) };
  },
  getAllAsync: async (sql: string, ...params: unknown[]) => mockDb.prepare(sql).all(...(params as never[])),
  getFirstAsync: async (sql: string, ...params: unknown[]) => mockDb.prepare(sql).get(...(params as never[])) ?? null,
  withTransactionAsync: async (fn: () => Promise<void>) => fn(),
};

jest.mock("react-native-mmkv", () => ({
  MMKV: jest.fn().mockImplementation(() => ({
    getBoolean: () => undefined,
    getNumber: () => undefined,
    getString: () => undefined,
    set: () => {},
    delete: () => {},
    getAllKeys: () => [],
  })),
}));
jest.mock("../../database", () => ({ getDatabase: () => mockAdapter }));
jest.mock("../../utils/uuid", () => ({ generateUUID: () => `gen-${++mockNextId}` }));

import { runMigrations } from "../../database/migrations";
import { repairSlidReminderDates, unslidDueDate } from "../../database/reminder-date-repair";
import { restoreFromData } from "../../services/backup";
import type { RecurringFrequency } from "../../services/recurring-detector";
import {
  createRule,
  fulfillReminder,
  skipReminderCycle,
  unfulfillReminder,
  updateRule,
} from "../../services/recurring-rules";
import { createScenario, seedScenario } from "../../services/simulator";
import { addCycle, cycleDay, firstNextDue } from "../../utils/recurrence";

const U = "u1";

function series(start: string, freq: RecurringFrequency, n: number, source?: string): string[] {
  const out = [start];
  while (out.length < n) out.push(addCycle(out[out.length - 1], freq, null, null, cycleDay(start, source)));
  return out;
}

const freezeAt = (y: number, m: number, d: number) =>
  jest.useFakeTimers({ now: new Date(y, m - 1, d, 12), doNotFake: ["nextTick", "setImmediate"] });

afterEach(() => jest.useRealTimers());

describe("month-based cycles", () => {
  it("31st, through short months", () => {
    expect(series("2026-10-31", "monthly", 6)).toEqual([
      "2026-10-31", "2026-11-30", "2026-12-31", "2027-01-31", "2027-02-28", "2027-03-31",
    ]);
  });

  it("the 30th comes back to the 30th, not the 31st", () => {
    expect(series("2027-01-30", "monthly", 4)).toEqual(["2027-01-30", "2027-02-28", "2027-03-30", "2027-04-30"]);
  });

  it("every three months", () => {
    expect(series("2026-08-31", "quarterly", 4)).toEqual(["2026-08-31", "2026-11-30", "2027-02-28", "2027-05-31"]);
  });

  it("yearly from 29 Feb, back on the 29th in the next leap year", () => {
    expect(series("2028-02-29", "yearly", 5)).toEqual([
      "2028-02-29", "2029-02-28", "2030-02-28", "2031-02-28", "2032-02-29",
    ]);
  });

  it("a date moved by hand stays where it was put", () => {
    expect(addCycle("2026-11-15", "monthly", null, null, 31)).toBe("2026-12-15");
  });

  it("a start squeezed by the sheet's suggestion remembers the expense's day", () => {
    const start = addCycle("2027-01-31", "monthly");
    expect(start).toBe("2027-02-28");
    expect(series(start, "monthly", 3, "2027-01-31")).toEqual(["2027-02-28", "2027-03-31", "2027-04-30"]);
  });

  it("the first due date of a reminder that started in the past", () => {
    freezeAt(2026, 12, 2);
    expect(firstNextDue("2026-08-31", "monthly")).toBe("2026-12-31");
  });
});

describe("reminders on the real schema", () => {
  beforeEach(async () => {
    mockNextId = 0;
    mockDb = new DatabaseSync(":memory:");
    await runMigrations(mockAdapter as never);
    mockDb.prepare("INSERT OR IGNORE INTO users (id, name) VALUES (?, 'Test')").run(U);
  });

  const addExpense = (id: string, date: string) =>
    mockDb
      .prepare("INSERT INTO expenses (id, user_id, amount, date, merchant_name) VALUES (?, ?, 900, ?, 'Rent')")
      .run(id, U, date);

  const addRule = (id: string, start: string, due: string, freq = "monthly", active = 1) => {
    addExpense(`e-${id}`, start);
    mockDb
      .prepare(
        `INSERT INTO recurring_expense_rules
           (id, user_id, source_expense_id, frequency, start_date, next_due_date, amount, is_active)
         VALUES (?, ?, ?, ?, ?, ?, 900, ?)`,
      )
      .run(id, U, `e-${id}`, freq, start, due, active);
  };

  const due = (id: string) =>
    (mockDb.prepare("SELECT next_due_date AS d FROM recurring_expense_rules WHERE id = ?").get(id) as { d: string }).d;

  it("paying and skipping keep the month's end", async () => {
    addRule("r", "2099-10-31", "2099-10-31");
    addExpense("paid", "2099-10-31");
    await fulfillReminder("r", "paid");
    expect(due("r")).toBe("2099-11-30");
    await skipReminderCycle("r");
    expect(due("r")).toBe("2099-12-31");
  });

  it("a new reminder started on a squeezed month end goes back to the expense's day", async () => {
    addExpense("src", "2099-01-31");
    const id = await createRule(U, { source_expense_id: "src", frequency: "monthly", start_date: "2099-02-28" });
    await skipReminderCycle(id);
    expect(due(id)).toBe("2099-03-31");
  });

  it("Projections plans the reminder's own day after a short month", async () => {
    freezeAt(2026, 11, 15);
    addRule("r", "2026-08-31", "2026-08-31");
    const s = await createScenario(U, { name: "T", horizon_date: "2027-03-31" });
    await seedScenario(s, U);
    const rows = mockDb
      .prepare("SELECT date FROM simulation_entries WHERE scenario_id = ? ORDER BY date")
      .all(s) as { date: string }[];
    expect(rows.map((r) => r.date)).toEqual(["2026-11-30", "2026-12-31", "2027-01-31", "2027-02-28", "2027-03-31"]);
  });

  it("moves only reminders the old stepping slid, and only once", async () => {
    addRule("slid", "2026-10-31", "2026-12-01");
    addRule("slid-long-ago", "2026-01-31", "2026-12-03");
    addRule("quarterly", "2026-08-31", "2026-12-01", "quarterly");
    addRule("leap", "2024-02-29", "2025-03-01", "yearly");
    addRule("really-the-1st", "2026-10-01", "2026-12-01");
    addRule("other-quarter", "2026-08-31", "2027-01-01", "quarterly");
    addRule("stopped", "2026-10-31", "2026-12-01", "monthly", 0);
    addRule("already-paid", "2026-10-31", "2026-12-01");
    addExpense("p", "2026-11-30");
    mockDb
      .prepare("INSERT INTO reminder_fulfillments (id, rule_id, expense_id, cycle_due_date) VALUES ('f', 'already-paid', 'p', '2026-11-30')")
      .run();

    expect(await repairSlidReminderDates(mockAdapter as never)).toBe(4);
    expect(due("slid")).toBe("2026-11-30");
    expect(due("slid-long-ago")).toBe("2026-11-30");
    expect(due("quarterly")).toBe("2026-11-30");
    expect(due("leap")).toBe("2025-02-28");
    for (const id of ["really-the-1st", "stopped", "already-paid"]) expect(due(id)).toBe("2026-12-01");
    expect(due("other-quarter")).toBe("2027-01-01");
    expect(await repairSlidReminderDates(mockAdapter as never)).toBe(0);
  });

  it("repairs dates an older backup brings back", async () => {
    addRule("slid", "2026-10-31", "2026-12-01");
    const all = (t: string) => mockDb.prepare(`SELECT * FROM ${t}`).all() as unknown[];
    await restoreFromData({
      users: all("users"),
      expenses: all("expenses"),
      recurring_expense_rules: all("recurring_expense_rules"),
    });
    expect(due("slid")).toBe("2026-11-30");
  });

  it("undoing a payment recorded on a slid date goes back to the month's end", async () => {
    addRule("r", "2026-08-31", "2026-11-30");
    addExpense("nov", "2026-11-01");
    mockDb.prepare("UPDATE expenses SET fulfills_rule_id = 'r' WHERE id = 'nov'").run();
    mockDb
      .prepare("INSERT INTO reminder_fulfillments (id, rule_id, expense_id, cycle_due_date) VALUES ('f', 'r', 'nov', '2026-11-01')")
      .run();
    await unfulfillReminder("nov");
    expect(due("r")).toBe("2026-10-31");
    await fulfillReminder("r", "nov");
    expect(due("r")).toBe("2026-11-30");
  });

  it("a due date moved by hand keeps its new day", async () => {
    const next = async (id: string, n: number) => {
      const out: string[] = [];
      for (let i = 0; i < n; i++) {
        await skipReminderCycle(id);
        out.push(due(id));
      }
      return out;
    };
    addRule("later", "2026-01-05", "2026-10-05");
    await updateRule("later", { next_due_date: "2026-10-31" });
    expect(await next("later", 5)).toEqual(["2026-11-30", "2026-12-31", "2027-01-31", "2027-02-28", "2027-03-31"]);

    addRule("earlier", "2026-10-31", "2026-12-31");
    await updateRule("earlier", { next_due_date: "2026-12-30" });
    expect(await next("earlier", 3)).toEqual(["2027-01-30", "2027-02-28", "2027-03-30"]);

    // Moved to the 1st on purpose: a later restore must not "repair" it.
    addRule("first", "2026-10-31", "2026-11-30");
    await updateRule("first", { next_due_date: "2026-12-01" });
    expect(await repairSlidReminderDates(mockAdapter as never)).toBe(0);
  });

  it("saving other details without changing the due date keeps the start", async () => {
    addRule("r", "2026-10-31", "2026-11-30");
    await updateRule("r", { next_due_date: "2026-11-30", notes: "x" });
    await skipReminderCycle("r");
    expect(due("r")).toBe("2026-12-31");
  });

  it("a malformed date is skipped, not thrown", async () => {
    addRule("bad", "2026-10-31T00:00:00", "2026-12-01");
    expect(await repairSlidReminderDates(mockAdapter as never)).toBe(0);
  });

  it("leaves a date the old stepping could not have produced", () => {
    expect(unslidDueDate("2026-10-31", "2026-12-02", "monthly")).toBeNull();
    expect(unslidDueDate("2026-10-31", "2026-12-31", "monthly")).toBeNull();
  });
});
