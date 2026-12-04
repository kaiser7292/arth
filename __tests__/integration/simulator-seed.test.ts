import { DatabaseSync } from "node:sqlite";

/**
 * seedScenarioFromReminders against the REAL schema (every migration run on a real SQLite
 * engine). Covers what the owner hit on the phone: "Re-seed from reminders" did nothing and
 * creating a scenario showed an error.
 */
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
  withTransactionAsync: async (fn: () => Promise<void>) => {
    mockDb.exec("BEGIN");
    try {
      await fn();
      mockDb.exec("COMMIT");
    } catch (e) {
      mockDb.exec("ROLLBACK");
      throw e;
    }
  },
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
jest.mock("../../services/settings", () => ({ bumpDataVersion: jest.fn(), getFYStartMonth: () => 4 }));
jest.mock("../../utils/uuid", () => ({ generateUUID: () => `gen-${++mockNextId}` }));

import { runMigrations } from "../../database/migrations";
import { applyPartPaymentToRepaymentForecast } from "../../services/expense-forecasts";
import {
  createEntry,
  createScenario,
  deleteEntrySeries,
  dismissEntry,
  duplicateScenario,
  duplicateScenarioFullSetup,
  expandRecurringEntries,
  getScenarioOverview,
  getScenarioOverviewsBatch,
  restoreEntry,
  seedScenario,
  seedScenarioFromReminders,
  updateEntry,
  updateScenario,
} from "../../services/simulator";
import { addDays, addMonthsClamped, todayIso } from "../../utils/date";
import { getCurrentFY } from "../../utils/fiscal-year";

const U = "u1";

beforeEach(async () => {
  mockNextId = 0;
  mockDb = new DatabaseSync(":memory:");
  await runMigrations(mockAdapter as never);
  mockDb.prepare("INSERT OR IGNORE INTO users (id, name) VALUES (?, 'Test')").run(U);
});

function addReminder(id: string, nextDue: string, amount: number, merchant = "Rent", frequency = "monthly") {
  mockDb
    .prepare("INSERT INTO expenses (id, user_id, amount, date, merchant_name) VALUES (?, ?, ?, ?, ?)")
    .run(`exp-${id}`, U, amount, nextDue, merchant);
  mockDb
    .prepare(
      `INSERT INTO recurring_expense_rules (id, user_id, source_expense_id, frequency, start_date, next_due_date, amount)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(id, U, `exp-${id}`, frequency, nextDue, nextDue, amount);
}

function addCcForecast(id: string, due: string, amount: number) {
  mockDb
    .prepare(
      `INSERT INTO expenses (id, user_id, amount, date, due_date, nature, forecast_type, merchant_name)
       VALUES (?, ?, ?, ?, ?, 'forecast', 'repayment', 'HDFC card')`,
    )
    .run(id, U, amount, due, due);
}

function entries(scenarioId: string) {
  return mockDb
    .prepare("SELECT date, amount, source, merchant_name FROM simulation_entries WHERE scenario_id = ? ORDER BY date, merchant_name")
    .all(scenarioId) as { date: string; amount: number; source: string; merchant_name: string | null }[];
}

describe("seedScenarioFromReminders", () => {
  it("adds a reminder due before the horizon", async () => {
    const today = todayIso();
    addReminder("r1", addDays(today, 5), 1200);
    const id = await createScenario(U, { name: "Test", horizon_date: addDays(today, 20) });
    expect(await seedScenarioFromReminders(id, U)).toBe(1);
    expect(entries(id)).toHaveLength(1);
  });

  it("does not stop at a zero-amount CC bill, and still adds the reminders", async () => {
    const today = todayIso();
    addReminder("r1", addDays(today, 5), 1200);
    addCcForecast("f0", addDays(today, 3), 0);
    addCcForecast("f1", addDays(today, 4), 900);
    const id = await createScenario(U, { name: "Test", horizon_date: addDays(today, 20) });
    await expect(seedScenarioFromReminders(id, U)).resolves.toBe(2);
    expect(entries(id).map((e) => e.amount).sort()).toEqual([1200, 900].sort());
  });

  it("does not stop at a zero-amount reminder", async () => {
    const today = todayIso();
    addReminder("r0", addDays(today, 2), 0, "Free trial");
    addReminder("r1", addDays(today, 5), 1200);
    const id = await createScenario(U, { name: "Test", horizon_date: addDays(today, 20) });
    await expect(seedScenarioFromReminders(id, U)).resolves.toBe(1);
  });

  it("rolls an overdue reminder forward to its next cycle inside the window", async () => {
    const today = todayIso();
    // Due 10 days ago and never ticked off: the next payment is 1 month after that.
    addReminder("r1", addDays(today, -10), 1500);
    const id = await createScenario(U, { name: "Test", horizon_date: addDays(today, 40) });
    const added = await seedScenarioFromReminders(id, U);
    expect(added).toBeGreaterThan(0);
    for (const e of entries(id)) expect(e.date >= today).toBe(true);
  });

  it("is idempotent: a second run adds nothing", async () => {
    const today = todayIso();
    addReminder("r1", addDays(today, -10), 1500);
    addCcForecast("f1", addDays(today, 4), 900);
    const id = await createScenario(U, { name: "Test", horizon_date: addDays(today, 70) });
    const first = await seedScenarioFromReminders(id, U);
    expect(first).toBeGreaterThan(0);
    expect(await seedScenarioFromReminders(id, U)).toBe(0);
  });

  it("keeps a month-end reminder on the month's last day instead of sliding to the 1st", async () => {
    const today = todayIso();
    const [y, m] = today.split("-").map(Number);
    // The 31st of a month at least two months back, so it is overdue and has to roll forward.
    const back = new Date(y, m - 3, 31);
    const due = new Date(back.getFullYear(), back.getMonth() + 1, 0); // last day of that month
    const iso = `${due.getFullYear()}-${String(due.getMonth() + 1).padStart(2, "0")}-${String(due.getDate()).padStart(2, "0")}`;
    addReminder("r1", iso, 700);
    const id = await createScenario(U, { name: "Test", horizon_date: addDays(today, 120) });
    await seedScenarioFromReminders(id, U);
    const dates = entries(id).map((e) => e.date);
    expect(dates.length).toBeGreaterThan(1);
    // A month-end anchor stays at month end (28-31), never the 1st.
    for (const d of dates) expect(Number(d.slice(8))).toBeGreaterThanOrEqual(28);
  });

  it("plans a reminder for money coming in as money in", async () => {
    const today = todayIso();
    mockDb
      .prepare("INSERT INTO expenses (id, user_id, amount, date, merchant_name, nature) VALUES ('exp-c', ?, 5000, ?, 'Rent from tenant', 'credit')")
      .run(U, addDays(today, 3));
    mockDb
      .prepare(
        `INSERT INTO recurring_expense_rules (id, user_id, source_expense_id, frequency, start_date, next_due_date, amount)
         VALUES ('rc', ?, 'exp-c', 'monthly', ?, ?, 5000)`,
      )
      .run(U, addDays(today, 3), addDays(today, 3));
    const id = await createScenario(U, { name: "Test", horizon_date: addDays(today, 10) });
    await seedScenarioFromReminders(id, U);
    const row = mockDb.prepare("SELECT direction FROM simulation_entries WHERE scenario_id = ?").get(id) as { direction: string };
    expect(row.direction).toBe("in");
  });

  it("fills in unpaid EMIs of an active loan, once", async () => {
    const today = todayIso();
    mockDb
      .prepare("INSERT INTO financial_accounts (id, user_id, account_identifier, bank_name, account_type) VALUES ('fa-loan', ?, '0000', 'Test Bank', 'loan')")
      .run(U);
    mockDb
      .prepare(
        `INSERT INTO loan_accounts (id, financial_account_id, loan_type, principal_sanctioned, principal_disbursed,
           disbursement_date, emi_start_date, emi_day_of_month, interest_rate_pa, interest_type, tenure_months, emi_amount)
         VALUES ('loan1', 'fa-loan', 'personal', 100000, 100000, '2026-01-01', '2026-02-05', 5, 10, 'fixed', 12, 8800)`,
      )
      .run();
    const sched = mockDb.prepare(
      `INSERT INTO loan_schedule_entries (id, loan_account_id, installment_num, due_date, opening_principal, emi_amount,
         principal_component, interest_component, closing_principal, status)
       VALUES (?, 'loan1', ?, ?, 0, 8800, 0, 0, 0, ?)`,
    );
    sched.run("s1", 1, addDays(today, -20), "paid");
    sched.run("s2", 2, addDays(today, 10), "scheduled");
    sched.run("s3", 3, addDays(today, 200), "scheduled");
    const id = await createScenario(U, { name: "Test", horizon_date: addDays(today, 30) });
    const first = await seedScenario(id, U);
    expect(first.emis).toBe(1);
    expect((await seedScenario(id, U)).emis).toBe(0);
    const row = mockDb.prepare("SELECT amount, seed_source_id FROM simulation_entries WHERE scenario_id = ?").get(id) as { amount: number; seed_source_id: string };
    expect(row).toEqual({ amount: 8800, seed_source_id: "emi:s2" });
  });

  it("switching an entry off and on again restores it", async () => {
    const today = todayIso();
    addReminder("r1", addDays(today, 5), 1200);
    const id = await createScenario(U, { name: "Test", horizon_date: addDays(today, 20) });
    await seedScenarioFromReminders(id, U);
    const { id: entryId } = mockDb.prepare("SELECT id FROM simulation_entries WHERE scenario_id = ?").get(id) as { id: string };
    await dismissEntry(entryId);
    // Filling in again must not bring a switched-off row back as a second copy.
    expect(await seedScenarioFromReminders(id, U)).toBe(0);
    await restoreEntry(entryId);
    const { status } = mockDb.prepare("SELECT status FROM simulation_entries WHERE id = ?").get(entryId) as { status: string };
    expect(status).toBe("upcoming");
  });

  it("does not add a second copy beside month-end copies stored before cycles were anchored", async () => {
    const id = await createScenario(U, { name: "Test", horizon_date: "2027-02-28" });
    const ins = mockDb.prepare(
      `INSERT INTO simulation_entries (id, scenario_id, direction, amount, date, source, seed_source_id, status, frequency)
       VALUES (?, ?, 'out', 900, ?, 'manual', ?, 'upcoming', ?)`,
    );
    ins.run("t1", id, "2026-10-31", null, "monthly");
    // The old stepping overflowed 31 Oct to 1 Dec, then 1 Jan.
    ins.run("c1", id, "2026-12-01", "t1", null);
    ins.run("c2", id, "2027-01-01", "t1", null);
    await expandRecurringEntries(id);
    const dates = (mockDb.prepare("SELECT date FROM simulation_entries WHERE scenario_id = ? ORDER BY date").all(id) as { date: string }[]).map((r) => r.date);
    expect(dates).toEqual(["2026-10-31", "2026-11-30", "2026-12-01", "2027-01-01", "2027-02-28"]);
  });

  it("plans an EMI once when a reminder already covers it", async () => {
    const today = todayIso();
    addReminder("r-emi", addDays(today, 9), 8800, "Home loan EMI");
    mockDb
      .prepare("INSERT INTO financial_accounts (id, user_id, account_identifier, bank_name, account_type) VALUES ('fa-loan', ?, '0000', 'Test Bank', 'loan')")
      .run(U);
    mockDb
      .prepare(
        `INSERT INTO loan_accounts (id, financial_account_id, loan_type, principal_sanctioned, principal_disbursed,
           disbursement_date, emi_start_date, emi_day_of_month, interest_rate_pa, interest_type, tenure_months, emi_amount)
         VALUES ('loan1', 'fa-loan', 'home', 100000, 100000, '2026-01-01', '2026-02-05', 5, 10, 'fixed', 12, 8800)`,
      )
      .run();
    mockDb
      .prepare(
        `INSERT INTO loan_schedule_entries (id, loan_account_id, installment_num, due_date, opening_principal, emi_amount,
           principal_component, interest_component, closing_principal, status)
         VALUES ('s2', 'loan1', 2, ?, 0, 8800, 0, 0, 0, 'scheduled')`,
      )
      .run(addDays(today, 10));
    const id = await createScenario(U, { name: "Test", horizon_date: addDays(today, 20) });
    const r = await seedScenario(id, U);
    expect(r.reminders).toBe(1);
    expect(r.emis).toBe(0);
  });

  describe("card bills", () => {
    /** A bank account holding 50,000 and a card with 20,000 owed, its bill due in 5 days. */
    function bankAndCard(cardOpening: number | null = 20000) {
      const month = todayIso().slice(0, 7);
      const acct = mockDb.prepare(
        "INSERT INTO financial_accounts (id, user_id, account_identifier, bank_name, account_type) VALUES (?, ?, ?, 'Test Bank', ?)",
      );
      acct.run("bank", U, "1111", "savings");
      acct.run("card", U, "2222", "credit_card");
      const open = mockDb.prepare(
        "INSERT INTO account_month_balances (id, account_id, month, opening_balance, is_manual_override) VALUES (?, ?, ?, ?, ?)",
      );
      open.run("ob1", "bank", month, 50000, 1);
      if (cardOpening != null) open.run("ob2", "card", month, cardOpening, 0);
      addCcForecast("bill", addDays(todayIso(), 5), 20000);
      mockDb.prepare("UPDATE expenses SET account_id = 'card' WHERE id = 'bill'").run();
    }

    it("pays the bill from the bank to the card: the bank dips, the total doesn't drop twice", async () => {
      bankAndCard();
      const id = await createScenario(U, { name: "Test", horizon_date: addDays(todayIso(), 20) });
      expect((await seedScenario(id, U)).cardBills).toBe(1);
      const { simulation } = (await getScenarioOverview(id, U))!;
      expect(simulation.netWorthStart).toBe(30000);
      expect(simulation.endBalances).toMatchObject({ bank: 30000, card: 0 });
      expect(simulation.netWorthEnd).toBe(30000);
    });

    it.each([[0], [null]])("owes the bill even when the card's month opens at %s", async (opening) => {
      bankAndCard(opening);
      const id = await createScenario(U, { name: "Test", horizon_date: addDays(todayIso(), 20) });
      await seedScenario(id, U);
      const { simulation } = (await getScenarioOverview(id, U))!;
      expect(simulation.netWorthStart).toBe(30000);
      expect(simulation.endBalances).toMatchObject({ bank: 30000, card: 0 });
    });

    it("carries last month's card spending into what is owed", async () => {
      bankAndCard(0);
      const prev = addMonthsClamped(`${todayIso().slice(0, 7)}-01`, -1);
      mockDb.prepare("INSERT INTO account_month_balances (id, account_id, month, opening_balance) VALUES ('obp', 'card', ?, 0)").run(prev.slice(0, 7));
      mockDb
        .prepare("INSERT INTO expenses (id, user_id, amount, date, account_id, nature, status) VALUES ('old', ?, 26000, ?, 'card', 'realized', 'approved')")
        .run(U, prev);
      const id = await createScenario(U, { name: "Test", horizon_date: addDays(todayIso(), 20) });
      await seedScenario(id, U);
      const { simulation } = (await getScenarioOverview(id, U))!;
      expect(simulation.netWorthStart).toBe(24000);
      expect(simulation.endBalances).toMatchObject({ bank: 30000, card: 6000 });
    });

    it("shows the same total in the list as in the scenario", async () => {
      bankAndCard();
      const id = await createScenario(U, { name: "Test", horizon_date: addDays(todayIso(), 20) });
      await seedScenario(id, U);
      const one = (await getScenarioOverview(id, U))!;
      const listed = (await getScenarioOverviewsBatch([id], U)).get(id)!;
      expect(listed.simulation).toEqual(one.simulation);
    });

    it("switches off a reminder for the same payment", async () => {
      bankAndCard();
      addReminder("r1", addDays(todayIso(), 5), 20000, "Card payment");
      mockDb.prepare("UPDATE expenses SET account_id = 'bank', status = 'pending_review' WHERE id = 'exp-r1'").run();
      const id = await createScenario(U, { name: "Test", horizon_date: addDays(todayIso(), 20) });
      await seedScenario(id, U);
      await seedScenario(id, U);
      const o = (await getScenarioOverview(id, U))!;
      expect(o.simulation.netWorthEnd).toBe(30000);
      expect(o.entries.dismissed).toHaveLength(1);
    });

    it("switches off a reminder added after the bill, unless the owner ticks it back on", async () => {
      bankAndCard();
      const id = await createScenario(U, { name: "Test", horizon_date: addDays(todayIso(), 20) });
      await seedScenario(id, U);
      addReminder("r1", addDays(todayIso(), 5), 20000, "Card payment");
      mockDb.prepare("UPDATE expenses SET account_id = 'bank', status = 'pending_review' WHERE id = 'exp-r1'").run();
      await seedScenario(id, U);
      const o = (await getScenarioOverview(id, U))!;
      expect(o.simulation.netWorthEnd).toBe(30000);
      for (const copy of [await duplicateScenario(id), await duplicateScenarioFullSetup(id)]) {
        await seedScenario(copy, U);
        expect((await getScenarioOverview(copy, U))!.simulation.netWorthEnd).toBe(30000);
      }
      await restoreEntry(o.entries.dismissed[0].id);
      await seedScenario(id, U);
      expect((await getScenarioOverview(id, U))!.entries.dismissed).toHaveLength(0);
    });

    it("a bill paid with a rounded-up amount isn't owed or planned again", async () => {
      bankAndCard();
      mockDb
        .prepare("INSERT INTO account_transfers (id, user_id, from_account_id, to_account_id, amount, date) VALUES ('t1', ?, 'bank', 'card', 21000, ?)")
        .run(U, todayIso());
      const id = await createScenario(U, { name: "Test", horizon_date: addDays(todayIso(), 20) });
      expect((await seedScenario(id, U)).cardBills).toBe(0);
      const { simulation } = (await getScenarioOverview(id, U))!;
      expect(simulation.netWorthStart).toBe(30000);
      expect(simulation.netWorthEnd).toBe(30000);
    });

    it("paying a bill doesn't raise the total when the card's month opened at 0", async () => {
      bankAndCard(0);
      mockDb.prepare("UPDATE expenses SET status = 'rejected' WHERE id = 'bill'").run();
      mockDb
        .prepare("INSERT INTO account_transfers (id, user_id, from_account_id, to_account_id, amount, date) VALUES ('t1', ?, 'bank', 'card', 20000, ?)")
        .run(U, todayIso());
      const id = await createScenario(U, { name: "Test", horizon_date: addDays(todayIso(), 20) });
      expect((await getScenarioOverview(id, U))!.simulation.netWorthStart).toBe(30000);
    });

    const payCard = (amount: number) =>
      mockDb
        .prepare("INSERT INTO account_transfers (id, user_id, from_account_id, to_account_id, amount, date) VALUES ('t1', ?, 'bank', 'card', ?, ?)")
        .run(U, amount, todayIso());

    it.each([["opened at 0", 0], ["opened at the bill", 20000]])("spending after the bill is owed on top of it (%s)", async (_name, opening) => {
      bankAndCard(opening as number);
      mockDb.prepare("UPDATE expenses SET date = ? WHERE id = 'bill'").run(addDays(todayIso(), -1));
      mockDb
        .prepare("INSERT INTO expenses (id, user_id, amount, date, account_id, nature, status) VALUES ('new', ?, 9000, ?, 'card', 'realized', 'approved')")
        .run(U, todayIso());
      const id = await createScenario(U, { name: "Test", horizon_date: addDays(todayIso(), 20) });
      await seedScenario(id, U);
      const { simulation } = (await getScenarioOverview(id, U))!;
      expect(simulation.netWorthStart).toBe(21000);
      expect(simulation.endBalances).toMatchObject({ bank: 30000, card: 9000 });
    });

    it.each([[0], [20000]])("a part-paid bill plans only the rest (month opened at %s)", async (opening) => {
      bankAndCard(opening);
      const id = await createScenario(U, { name: "Before", horizon_date: addDays(todayIso(), 20) });
      await seedScenario(id, U);
      expect(await applyPartPaymentToRepaymentForecast(U, "card", 12000, todayIso())).toBe(8000);
      payCard(12000);
      const later = await createScenario(U, { name: "After", horizon_date: addDays(todayIso(), 20) });
      expect((await seedScenario(later, U)).cardBills).toBe(1);
      for (const sc of [id, later]) {
        const { simulation } = (await getScenarioOverview(sc, U))!;
        expect(simulation.netWorthEnd).toBe(30000);
        expect(simulation.endBalances).toMatchObject({ bank: 30000, card: 0 });
      }
    });

    it("a bill paid before its due date is switched off, so the bank drops once", async () => {
      bankAndCard();
      const id = await createScenario(U, { name: "Test", horizon_date: addDays(todayIso(), 20) });
      await seedScenario(id, U);
      payCard(20000);
      mockDb.prepare("UPDATE expenses SET status = 'rejected' WHERE id = 'bill'").run();
      const listed = (await getScenarioOverviewsBatch([id], U)).get(id)!;
      expect(listed.simulation.endBalances).toMatchObject({ bank: 30000, card: 0 });
      expect((await getScenarioOverview(id, U))!.simulation.netWorthEnd).toBe(30000);
    });

    it("paying a bill doesn't raise the total when last month opened at 0 too", async () => {
      bankAndCard(0);
      const prev = addMonthsClamped(`${todayIso().slice(0, 7)}-01`, -1);
      mockDb.prepare("INSERT INTO account_month_balances (id, account_id, month, opening_balance) VALUES ('obp', 'card', ?, 0)").run(prev.slice(0, 7));
      const row = mockDb.prepare(
        "INSERT INTO expenses (id, user_id, amount, date, account_id, nature, status) VALUES (?, ?, ?, ?, 'card', ?, 'approved')",
      );
      row.run("spent", U, 20000, prev, "realized");
      row.run("paid", U, 18000, prev, "credit");
      const id = await createScenario(U, { name: "Test", horizon_date: addDays(todayIso(), 20) });
      expect((await getScenarioOverview(id, U))!.simulation.netWorthStart).toBe(30000);
      payCard(20000);
      mockDb.prepare("UPDATE expenses SET status = 'rejected' WHERE id = 'bill'").run();
      expect((await getScenarioOverview(id, U))!.simulation.netWorthStart).toBe(30000);
    });

    it("leaves an EMI the owner pays by card as spending on the card", async () => {
      bankAndCard();
      const id = await createScenario(U, { name: "Test", horizon_date: addDays(todayIso(), 20) });
      await createEntry(id, {
        direction: "out", amount: 3000, date: addDays(todayIso(), 6), account_id: "card",
        source: "seeded_forecast", seed_source_id: "emi:s9",
      });
      const o = (await getScenarioOverview(id, U))!;
      expect(o.entries.upcoming[0]).toMatchObject({ account_id: "card", to_account_id: null });
      expect(o.simulation.netWorthEnd).toBe(27000);
    });

    it("leaves a bill the owner turned into money in on the card", async () => {
      bankAndCard();
      const id = await createScenario(U, { name: "Test", horizon_date: addDays(todayIso(), 20) });
      await createEntry(id, {
        direction: "in", amount: 20000, date: addDays(todayIso(), 5), account_id: "card",
        source: "seeded_forecast", seed_source_id: "bill",
      });
      const [e] = (await getScenarioOverview(id, U))!.entries.upcoming;
      expect(e).toMatchObject({ direction: "in", account_id: "card", to_account_id: null });
    });

    it("a copied scenario knows what was filled in, so refreshing it adds nothing", async () => {
      bankAndCard();
      const id = await createScenario(U, { name: "Test", horizon_date: addDays(todayIso(), 20) });
      await seedScenario(id, U);
      const copy = await duplicateScenario(id);
      expect((await seedScenario(copy, U)).total).toBe(0);
      expect(entries(copy).map((e) => e.source)).toEqual(["seeded_forecast"]);
    });

    it("corrects a bill an earlier version filled in as spending on the card", async () => {
      bankAndCard();
      const id = await createScenario(U, { name: "Test", horizon_date: addDays(todayIso(), 20) });
      await createEntry(id, {
        direction: "out", amount: 20000, date: addDays(todayIso(), 5), account_id: "card",
        source: "seeded_forecast", seed_source_id: "bill",
      });
      // Opening it is enough: no refresh needed.
      expect((await getScenarioOverview(id, U))!.simulation.netWorthEnd).toBe(30000);
      expect((await seedScenario(id, U)).total).toBe(0);
    });
  });

  it("fills in the expected salary as money in, once", async () => {
    const today = todayIso();
    const fy = getCurrentFY(4, new Date());
    for (const y of [fy, fy + 1]) {
      mockDb
        .prepare(
          `INSERT INTO salary_profiles (id, user_id, financial_year, input_mode, computed_monthly_in_hand, salary_credit_day)
           VALUES (?, ?, ?, 'direct', 60000, 15)`,
        )
        .run(`sp-${y}`, U, String(y));
    }
    const id = await createScenario(U, { name: "Test", horizon_date: addDays(today, 70) });
    const first = await seedScenario(id, U);
    expect(first.salary).toBeGreaterThanOrEqual(2);
    expect((await seedScenario(id, U)).salary).toBe(0);
    const rows = mockDb
      .prepare("SELECT direction, amount, date FROM simulation_entries WHERE scenario_id = ?")
      .all(id) as { direction: string; amount: number; date: string }[];
    for (const r of rows) {
      expect(r.direction).toBe("in");
      expect(r.amount).toBe(60000);
      expect(r.date.slice(8)).toBe("15");
    }
  });

  describe("a copied series", () => {
    /** A monthly 700 reminder in a scenario, its first entry switched off. */
    async function withSeries() {
      addReminder("r1", addDays(todayIso(), 2), 700);
      const id = await createScenario(U, { name: "Test", horizon_date: addDays(todayIso(), 100) });
      await seedScenario(id, U);
      const first = mockDb.prepare("SELECT id FROM simulation_entries WHERE scenario_id = ? AND frequency IS NOT NULL").get(id) as { id: string };
      await dismissEntry(first.id);
      return { id, first: first.id };
    }
    const rows = (id: string) =>
      mockDb.prepare("SELECT id, date, status, frequency FROM simulation_entries WHERE scenario_id = ? ORDER BY date").all(id) as
        { id: string; date: string; status: string; frequency: string | null }[];

    it("isn't added a second time when the copy is refreshed", async () => {
      const { id } = await withSeries();
      const copy = await duplicateScenario(id);
      expect((await seedScenario(copy, U)).total).toBe(0);
      expect(rows(copy).map((r) => [r.date, r.status])).toEqual(rows(id).map((r) => [r.date, r.status]));
    });

    it("can be removed or moved without touching the original", async () => {
      const { id, first } = await withSeries();
      const copy = await duplicateScenario(id);
      const original = rows(id);
      const copied = rows(copy);
      expect(original.length).toBeGreaterThan(2);
      await deleteEntrySeries(copied[copied.length - 1].id);
      expect(rows(copy)).toHaveLength(0);
      expect(rows(id)).toEqual(original);
      const second = await duplicateScenario(id);
      const before = rows(second);
      await updateEntry(first, { date: addDays(todayIso(), 4) });
      expect(rows(second)).toEqual(before);
    });

    it("stays removed when its first entry already happened", async () => {
      const { id, first } = await withSeries();
      mockDb.prepare("UPDATE simulation_entries SET status = 'fulfilled' WHERE id = ?").run(first);
      await deleteEntrySeries(first);
      expect(rows(id)).toHaveLength(1);
      const copy = await duplicateScenario(id);
      await updateScenario(copy, { horizon_date: addDays(todayIso(), 130) });
      expect(rows(copy)).toHaveLength(0);
    });

    it("rows left pointing at another scenario's series (made by hand) are safe too", async () => {
      const { id, first } = await withSeries();
      const other = await createScenario(U, { name: "Other", horizon_date: addDays(todayIso(), 100) });
      const orphan = await createEntry(other, {
        direction: "out", amount: 700, date: addDays(todayIso(), 33), source: "seeded_reminder", seed_source_id: first,
      });
      const original = rows(id);
      await deleteEntrySeries(orphan);
      expect(rows(other)).toHaveLength(0);
      expect(rows(id)).toEqual(original);
    });
  });
});
