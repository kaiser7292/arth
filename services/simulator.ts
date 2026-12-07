/**
 * Cash-flow simulator service (v16.0.0).
 *
 * DB-bound wrapper around the pure engine at services/simulator-engine.ts.
 * Handles:
 *   - Scenario CRUD (create, rename, duplicate, archive, delete)
 *   - Entry CRUD (add, edit, reschedule, duplicate, delete, fulfill, dismiss)
 *   - Default-scenario roll-forward (horizon advances when the month flips)
 *   - Seeding from active reminders + open CC repayment forecasts
 *   - Fulfillment reconciliation (past-date upcoming → stale or auto-linked)
 *   - Retention (30d entry purge, 90d scenario archive, 180d scenario delete)
 *   - Baseline-balance computation (reuses existing account-balance + demat
 *     snapshot helpers)
 *   - `getScenarioOverview` — one-shot fetch for the detail screen
 *
 * Nothing here writes into the `expenses` / `account_transfers` tables.
 * Simulator state is fully isolated.
 */

import { getDatabase } from "@/database";
import type { FinancialAccount } from "@/services/financial-account";
import { getActiveAccounts } from "@/services/financial-account";
import { autoSeedCreditCards, getClosingBalance } from "@/services/account-balance";
import { balanceAtCutoff, getBalanceBook } from "@/services/balance-book";
import { bumpDataVersion } from "@/services/settings";
import { addDays, addMonthsClamped, todayIso } from "@/utils/date";
import { addCycle, cycleDay, MONTHS_PER_CYCLE } from "@/utils/recurrence";
import { generateUUID } from "@/utils/uuid";
import { EMI_PREFIX, entryOrigin, listEmiPrefill, listSalaryPrefill, SALARY_PREFIX, type PrefillItem } from "@/services/simulator-prefill";
import type { RecurringFrequency } from "@/services/recurring-detector";
import {
  hisaabDebitSumExpr,
  hisaabCreditSumExpr,
  hisaabExcludeDeletedLinkSql,
} from "@/services/hisaab";
import {
    findFulfillmentCandidate,
    runSimulation,
    type BaselineAccount,
    type EngineEntry,
    type FulfillmentCandidate,
    type SimulationOutput,
} from "./simulator-engine";

export type {
    BaselineAccount,
    EngineEntry,
    SimulationOutput
} from "./simulator-engine";

// ═══════════════════════════════════════════════════════════════════════
// Types
// ═══════════════════════════════════════════════════════════════════════

export type EntryDirection = "out" | "in";
export type EntrySource = "manual" | "seeded_reminder" | "seeded_forecast";
export type EntryStatus = "upcoming" | "fulfilled" | "stale" | "dismissed";
/** v16.0.5 — hisaab planned entries. `collect` = direction 'in', money
 *  comes from a person who owes you. `payback` = direction 'out', money
 *  goes to a person you owe. Both are tagged so the UI can render
 * "Collect from X" / "Pay back to Y" labels. */
export type HisaabKind = "collect" | "payback";

export interface SimulationScenario {
  id: string;
  user_id: string;
  name: string;
  horizon_date: string;
  is_default: number;
  created_at: string;
  updated_at: string;
  archived_at: string | null;
}

export interface SimulationEntry {
  id: string;
  scenario_id: string;
  direction: EntryDirection;
  amount: number;
  date: string;
  originally_planned_for: string | null;
  account_id: string | null;
  /** v16.0.9 — transfer entries have from and to accounts */
  from_account_id: string | null;
  to_account_id: string | null;
  category_id: string | null;
  merchant_name: string | null;
  description: string | null;
  source: EntrySource;
  seed_source_id: string | null;
  fulfilled_expense_id: string | null;
  status: EntryStatus;
  created_at: string;
  updated_at: string;
  /** v16.0.5 — hisaab planned entries */
  hisaab_person_id: string | null;
  hisaab_kind: HisaabKind | null;
  /**
   * Recurring simulator entries (migration 071). When set, this row is a
   * recurring template — expandRecurringEntries() materialises one child row
   * per cycle (source='manual', seed_source_id=this row's id) up to
   * repeat_until or the scenario horizon, whichever is sooner. Child rows
   * never carry a frequency themselves, so expansion doesn't recurse.
   */
  frequency: RecurringFrequency | null;
  repeat_ordinal: number | null;
  repeat_weekday: number | null;
  repeat_until: string | null;
}

/**
 * v16.0.5 — per-scenario hisaab inclusion.
 *
 * Represents "include Jane Doe's ₹32,500 as money-available in this scenario".
 * `amount` is always positive; direction carried by `amount_sign` so a
 * later sign flip on the underlying hisaab ledger doesn't reclassify the
 * inclusion between asset and liability.
 */
export interface SimulationHisaabInclusion {
  scenario_id: string;
  person_id: string;
  included: number; // 0 | 1
  /**
   * amount/amount_sign are a snapshot written at save time — NOT the source
   * of truth for display. listHisaabInclusions recomputes both live from
   * `pct` × the person's current hisaab balance on every read, so a later
   * change to their real balance is reflected automatically. See migration
   * 074.
   */
  amount: number;
  amount_sign: "positive" | "negative";
  /** Percentage (0-100) of the person's balance to include — the actual source of truth. */
  pct: number;
  created_at: string;
  updated_at: string;
}

/** Helper shape for the UI — inclusion + person context + full balance. */
export interface HisaabInclusionCandidate {
  personId: string;
  personName: string;
  /** Current hisaab balance. Positive = they owe you; negative = you owe them. */
  currentBalance: number;
  /** Existing inclusion row for this (scenario, person) pair, if any. */
  inclusion: SimulationHisaabInclusion | null;
}

export interface CreateScenarioInput {
  name: string;
  horizon_date: string;
  is_default?: boolean;
}

export interface CreateEntryInput {
  direction: EntryDirection;
  amount: number;
  date: string;
  account_id?: string | null;
  /** v16.0.9 — transfer entries have from and to accounts */
  from_account_id?: string | null;
  to_account_id?: string | null;
  category_id?: string | null;
  merchant_name?: string | null;
  description?: string | null;
  source?: EntrySource;
  seed_source_id?: string | null;
  /** v16.0.5 — hisaab entry. When set, `hisaab_kind` must also be set. */
  hisaab_person_id?: string | null;
  hisaab_kind?: HisaabKind | null;
  /** Recurring simulator entries (migration 071). See SimulationEntry.frequency. */
  frequency?: RecurringFrequency | null;
  repeat_ordinal?: number | null;
  repeat_weekday?: number | null;
  repeat_until?: string | null;
}

export interface UpdateEntryInput {
  direction?: EntryDirection;
  amount?: number;
  date?: string;
  account_id?: string | null;
  /** v16.0.9 — transfer entries have from and to accounts */
  from_account_id?: string | null;
  to_account_id?: string | null;
  category_id?: string | null;
  merchant_name?: string | null;
  description?: string | null;
  hisaab_person_id?: string | null;
  hisaab_kind?: HisaabKind | null;
  /** Recurring simulator entries (migration 071). See SimulationEntry.frequency. */
  frequency?: RecurringFrequency | null;
  repeat_ordinal?: number | null;
  repeat_weekday?: number | null;
  repeat_until?: string | null;
}

export interface ScenarioOverview {
  scenario: SimulationScenario;
  baseline: BaselineAccount[];
  entries: {
    upcoming: SimulationEntry[];
    stale: SimulationEntry[];
    fulfilled: SimulationEntry[];
    dismissed: SimulationEntry[];
  };
  simulation: SimulationOutput;
  /** v16.0.5 — active hisaab inclusions for this scenario. UI adds these
   *  to the starting-balance drawer and to the projected totals. */
  hisaabIncluded: SimulationHisaabInclusion[];
}

// ═══════════════════════════════════════════════════════════════════════
// Date helpers — v16.0.1 timezone hardening
//
// Everywhere in Artha uses local-wall-clock dates (YYYY-MM-DD as read by
// the user, not UTC). The simulator was mixing `new Date().toISOString()`
// (UTC-based) with `new Date(Date.UTC(...))` constructions, which could
// drift by a day near local midnight in timezones like IST (UTC+5:30).
// The helpers below read local date fields, ensuring "today" here always
// means the same thing the ledger pages call "today".
// ═══════════════════════════════════════════════════════════════════════

function assertISODate(value: string, field: string): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error(`${field} must be YYYY-MM-DD`);
  }
}

// ═══════════════════════════════════════════════════════════════════════
// Scenario CRUD
// ═══════════════════════════════════════════════════════════════════════

export async function listActiveScenarios(
  userId: string,
): Promise<SimulationScenario[]> {
  const db = getDatabase();
  return db.getAllAsync<SimulationScenario>(
    `SELECT * FROM simulation_scenarios
     WHERE user_id = ? AND archived_at IS NULL
     ORDER BY is_default DESC, created_at ASC;`,
    userId,
  );
}

export async function listArchivedScenarios(
  userId: string,
  withinDays: number = 90,
): Promise<SimulationScenario[]> {
  const db = getDatabase();
  return db.getAllAsync<SimulationScenario>(
    `SELECT * FROM simulation_scenarios
     WHERE user_id = ?
       AND archived_at IS NOT NULL
       AND archived_at >= datetime('now', ?)
     ORDER BY archived_at DESC;`,
    userId,
    `-${Math.max(1, withinDays)} days`,
  );
}

export async function getScenario(id: string): Promise<SimulationScenario | null> {
  const db = getDatabase();
  return db.getFirstAsync<SimulationScenario>(
    `SELECT * FROM simulation_scenarios WHERE id = ?;`,
    id,
  );
}

export async function createScenario(
  userId: string,
  input: CreateScenarioInput,
): Promise<string> {
  assertISODate(input.horizon_date, "horizon_date");
  if (!input.name.trim()) throw new Error("Scenario name is required");
  const db = getDatabase();
  const id = generateUUID();
  await db.runAsync(
    `INSERT INTO simulation_scenarios (id, user_id, name, horizon_date, is_default)
     VALUES (?, ?, ?, ?, ?);`,
    id,
    userId,
    input.name.trim(),
    input.horizon_date,
    input.is_default ? 1 : 0,
  );
  bumpDataVersion();
  return id;
}

export async function updateScenario(
  id: string,
  patch: { name?: string; horizon_date?: string },
): Promise<void> {
  const sets: string[] = [];
  const values: (string | number | null)[] = [];
  if (patch.name !== undefined) {
    const trimmed = patch.name.trim();
    if (!trimmed) throw new Error("Scenario name cannot be empty");
    sets.push("name = ?");
    values.push(trimmed);
  }
  if (patch.horizon_date !== undefined) {
    assertISODate(patch.horizon_date, "horizon_date");
    sets.push("horizon_date = ?");
    values.push(patch.horizon_date);
  }
  if (sets.length === 0) return;
  sets.push("updated_at = datetime('now')");
  values.push(id);
  const db = getDatabase();
  await db.runAsync(
    `UPDATE simulation_scenarios SET ${sets.join(", ")} WHERE id = ?;`,
    ...values,
  );
  // A later horizon means recurring templates should keep generating cycles
  // up to it — expandRecurringEntries is idempotent and horizon-bound, so it's
  // a no-op when the horizon moved earlier or didn't change. Without this, a
  // scenario created with (say) a 1-month horizon and later extended to 6
  // months would silently stop a recurring plan at the original cutoff.
  if (patch.horizon_date !== undefined) {
    await expandRecurringEntries(id);
  }
  bumpDataVersion();
}

/**
 * Shared by all duplicateScenario* variants: copies simulation_entries (either
 * upcoming-only or all, per `includeAll`) and simulation_hisaab_inclusions
 * from `sourceId` into the already-created `newId` scenario. When `shiftMonths`
 * is non-zero, every date-bearing column (date, originally_planned_for,
 * repeat_until) shifts by that many calendar months (utils/date.ts's
 * addMonthsClamped — clamps 31 Jan + 1 month to 28/29 Feb rather than rolling
 * into March) — used by duplicateScenarioWithShiftedDates.
 *
 * Also carries from_account_id/to_account_id, previously missing from this
 * INSERT — a duplicated transfer entry was silently losing its destination
 * account.
 */
async function copyScenarioEntriesAndInclusions(
  sourceId: string,
  newId: string,
  options: { includeAll: boolean; shiftMonths?: number },
): Promise<void> {
  const db = getDatabase();
  const shift = options.shiftMonths ?? 0;
  const shiftDate = (d: string | null): string | null => (d && shift !== 0 ? addMonthsClamped(d, shift) : d);

  const entries = await db.getAllAsync<SimulationEntry>(
    options.includeAll
      ? `SELECT * FROM simulation_entries WHERE scenario_id = ?;`
      : // A series' first entry comes along even when it has passed or is switched off: the rest of
        // the series hangs off it, and refreshing the copy would otherwise add the series again.
        `SELECT * FROM simulation_entries WHERE scenario_id = ? AND (status = 'upcoming' OR frequency IS NOT NULL);`,
    sourceId,
  );
  // Pre-generate ids so a recurring template's already-materialised children
  // can be relinked to the DUPLICATED template (old id -> new id) instead of
  // losing the link — otherwise a later expandRecurringEntries call can't
  // tell they're already covered and inserts a duplicate set of cycles.
  const idMap = new Map<string, string>();
  for (const e of entries) idMap.set(e.id, generateUUID());
  for (const e of entries) {
    const eid = idMap.get(e.id)!;
    // Where an entry came from travels with it: refreshing the copy must not add it again, and the
    // 12-month line counts only what was planned by hand. On a copy moved to other dates the key
    // would block the real item of that month, so only its kind ("salary:") is kept.
    const newSeedSourceId = !e.seed_source_id
      ? null
      : idMap.get(e.seed_source_id)
        ?? (shift === 0
          ? e.seed_source_id
          : [EMI_PREFIX, SALARY_PREFIX].filter((k) => e.seed_source_id!.startsWith(k)).map((k) => `${k}copy:${eid}`)[0] ?? null);
    // "Full setup" starts everything afresh, except what was filled in and then switched off.
    const status = (options.includeAll ? e.status === "dismissed" && e.source !== "manual" : e.status !== "upcoming")
      ? "dismissed"
      : "upcoming";
    await db.runAsync(
      `INSERT INTO simulation_entries
         (id, scenario_id, direction, amount, date, originally_planned_for,
          account_id, from_account_id, to_account_id, category_id, merchant_name, description,
          source, seed_source_id, status, hisaab_person_id, hisaab_kind,
          frequency, repeat_ordinal, repeat_weekday, repeat_until)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
      eid,
      newId,
      e.direction,
      e.amount,
      shiftDate(e.date),
      shiftDate(e.originally_planned_for),
      e.account_id,
      e.from_account_id,
      e.to_account_id,
      e.category_id,
      e.merchant_name,
      e.description,
      e.source,
      newSeedSourceId,
      status,
      e.hisaab_person_id,
      e.hisaab_kind,
      e.frequency,
      e.repeat_ordinal,
      e.repeat_weekday,
      shiftDate(e.repeat_until),
    );
  }
  // v16.0.5 — carry hisaab inclusions over into the new scenario. Users
  // expect "duplicate" to produce a full clone, including who they'd
  // planned to include.
  const inclusions = await db.getAllAsync<SimulationHisaabInclusion>(
    `SELECT scenario_id, person_id, included, amount, amount_sign, pct, created_at, updated_at
     FROM simulation_hisaab_inclusions WHERE scenario_id = ?;`,
    sourceId,
  );
  for (const incl of inclusions) {
    await db.runAsync(
      `INSERT INTO simulation_hisaab_inclusions
         (scenario_id, person_id, included, amount, amount_sign, pct)
       VALUES (?, ?, ?, ?, ?, ?);`,
      newId,
      incl.person_id,
      incl.included,
      incl.amount,
      incl.amount_sign,
      incl.pct,
    );
  }
}

export async function duplicateScenario(id: string): Promise<string> {
  const db = getDatabase();
  const src = await getScenario(id);
  if (!src) throw new Error("Scenario not found");
  const newId = generateUUID();
  await db.runAsync(
    `INSERT INTO simulation_scenarios (id, user_id, name, horizon_date, is_default)
     VALUES (?, ?, ?, ?, 0);`,
    newId,
    src.user_id,
    `${src.name} (copy)`,
    src.horizon_date,
  );
  // Copy upcoming entries only — no point carrying fulfilled/stale/dismissed
  // into a fresh scenario.
  await copyScenarioEntriesAndInclusions(id, newId, { includeAll: false });
  bumpDataVersion();
  return newId;
}

/**
 * Duplicate a scenario copying ALL entries (not just upcoming), resetting
 * them all to 'upcoming'. Used for the "Full setup" duplicate mode.
 */
export async function duplicateScenarioFullSetup(id: string): Promise<string> {
  const db = getDatabase();
  const src = await getScenario(id);
  if (!src) throw new Error("Scenario not found");
  const newId = generateUUID();
  await db.runAsync(
    `INSERT INTO simulation_scenarios (id, user_id, name, horizon_date, is_default)
     VALUES (?, ?, ?, ?, 0);`,
    newId,
    src.user_id,
    `${src.name} (copy)`,
    src.horizon_date,
  );
  await copyScenarioEntriesAndInclusions(id, newId, { includeAll: true });
  bumpDataVersion();
  return newId;
}

/**
 * Duplicate a scenario ("copy over from") but shift every entry's dates by
 * the same calendar-month delta between the source scenario's horizon and
 * `newHorizonDate` — the "copy with updated dates for current month" mode.
 * E.g. copying a scenario horizoned at 2026-05-31 into a new one horizoned at
 * 2026-08-31 shifts every entry (and recurring template's repeat_until) three
 * months forward, so a plan built for one month can be reused for a later
 * one without manually re-dating every entry.
 *
 * Only copies upcoming entries (matches duplicateScenario's default "copy
 * over from" behavior) — shifted dates for stale/fulfilled/dismissed rows
 * wouldn't mean anything in the new scenario anyway.
 */
export async function duplicateScenarioWithShiftedDates(id: string, newHorizonDate: string): Promise<string> {
  assertISODate(newHorizonDate, "newHorizonDate");
  const db = getDatabase();
  const src = await getScenario(id);
  if (!src) throw new Error("Scenario not found");

  const [srcY, srcM] = src.horizon_date.split("-").map(Number);
  const [dstY, dstM] = newHorizonDate.split("-").map(Number);
  const shiftMonths = (dstY - srcY) * 12 + (dstM - srcM);

  const newId = generateUUID();
  await db.runAsync(
    `INSERT INTO simulation_scenarios (id, user_id, name, horizon_date, is_default)
     VALUES (?, ?, ?, ?, 0);`,
    newId,
    src.user_id,
    `${src.name} (copy)`,
    newHorizonDate,
  );
  await copyScenarioEntriesAndInclusions(id, newId, { includeAll: false, shiftMonths });
  // Recurring templates were copied with a shifted repeat_until but no
  // children (upcoming-only copy already excludes them) — generate the new
  // scenario's own cycles up to its horizon.
  await expandRecurringEntries(newId);
  bumpDataVersion();
  return newId;
}

export async function archiveScenario(id: string): Promise<void> {
  const db = getDatabase();
  // v16.0.5 — dropped the is_default guard. v16.0.0 auto-created a
  // default scenario that users now can't remove if we block archive/
  // delete by flag. No auto-creation happens anymore so legacy defaults
  // are fair game.
  await db.runAsync(
    `UPDATE simulation_scenarios
     SET archived_at = datetime('now'), updated_at = datetime('now')
     WHERE id = ?;`,
    id,
  );
  bumpDataVersion();
}

export async function restoreScenario(id: string): Promise<void> {
  const db = getDatabase();
  await db.runAsync(
    `UPDATE simulation_scenarios SET archived_at = NULL, updated_at = datetime('now') WHERE id = ?;`,
    id,
  );
  bumpDataVersion();
}

export async function deleteScenario(id: string): Promise<void> {
  const db = getDatabase();
  // CASCADE deletes entries. v16.0.5 — is_default guard dropped (see
  // archiveScenario note).
  await db.runAsync(
    `DELETE FROM simulation_scenarios WHERE id = ?;`,
    id,
  );
  bumpDataVersion();
}

// ═══════════════════════════════════════════════════════════════════════
// Entry CRUD
// ═══════════════════════════════════════════════════════════════════════

export async function getEntriesForScenario(
  scenarioId: string,
): Promise<SimulationEntry[]> {
  const db = getDatabase();
  return db.getAllAsync<SimulationEntry>(
    `SELECT * FROM simulation_entries
     WHERE scenario_id = ?
     ORDER BY date ASC, created_at ASC;`,
    scenarioId,
  );
}

export async function createEntry(
  scenarioId: string,
  input: CreateEntryInput,
): Promise<string> {
  assertISODate(input.date, "date");
  if (!(Number.isFinite(input.amount) && input.amount > 0)) {
    throw new Error("Entry amount must be a positive number");
  }
  // v16.0.5 — hisaab integrity: person + kind travel together.
  if (input.hisaab_kind != null && !input.hisaab_person_id) {
    throw new Error("hisaab_kind requires hisaab_person_id");
  }
  if (input.hisaab_person_id && !input.hisaab_kind) {
    throw new Error("hisaab_person_id requires hisaab_kind");
  }
  if (input.hisaab_kind && input.hisaab_kind !== "collect" && input.hisaab_kind !== "payback") {
    throw new Error("hisaab_kind must be 'collect' or 'payback'");
  }
  if (input.frequency === "nth_weekday" && (input.repeat_ordinal == null || input.repeat_weekday == null)) {
    throw new Error("nth_weekday frequency requires repeat_ordinal and repeat_weekday");
  }
  if (input.repeat_until) assertISODate(input.repeat_until, "repeat_until");
  const db = getDatabase();
  const id = generateUUID();
  await db.runAsync(
    `INSERT INTO simulation_entries
       (id, scenario_id, direction, amount, date,
        account_id, from_account_id, to_account_id, category_id, merchant_name, description,
        source, seed_source_id, status, hisaab_person_id, hisaab_kind,
        frequency, repeat_ordinal, repeat_weekday, repeat_until)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'upcoming', ?, ?, ?, ?, ?, ?);`,
    id,
    scenarioId,
    input.direction,
    input.amount,
    input.date,
    input.account_id ?? null,
    input.from_account_id ?? null,
    input.to_account_id ?? null,
    input.category_id ?? null,
    input.merchant_name ?? null,
    input.description ?? null,
    input.source ?? "manual",
    input.seed_source_id ?? null,
    input.hisaab_person_id ?? null,
    input.hisaab_kind ?? null,
    input.frequency ?? null,
    input.repeat_ordinal ?? null,
    input.repeat_weekday ?? null,
    input.repeat_until ?? null,
  );
  // Bump parent scenario's updated_at so "sort by recency" flows work.
  await db.runAsync(
    `UPDATE simulation_scenarios SET updated_at = datetime('now') WHERE id = ?;`,
    scenarioId,
  );
  if (input.frequency) {
    await expandRecurringEntries(scenarioId);
  }
  bumpDataVersion();
  return id;
}

/**
 * Materialise concrete child entries for every recurring template
 * (frequency IS NOT NULL) in the scenario, one row per cycle from the
 * template's date through min(repeat_until, scenario.horizon_date).
 * Idempotent: skips a cycle date that already has a child row for that
 * template (seed_source_id = template id). Children never carry a
 * frequency themselves, so they are never treated as templates.
 * Returns the count of newly-created rows.
 */
export async function expandRecurringEntries(scenarioId: string): Promise<number> {
  const db = getDatabase();
  const scenario = await getScenario(scenarioId);
  if (!scenario) return 0;

  const templates = await db.getAllAsync<SimulationEntry>(
    `SELECT * FROM simulation_entries
     WHERE scenario_id = ? AND frequency IS NOT NULL;`,
    scenarioId,
  );

  let added = 0;
  for (const t of templates) {
    const limit = t.repeat_until && t.repeat_until < scenario.horizon_date
      ? t.repeat_until
      : scenario.horizon_date;

    const existing = await db.getAllAsync<{ date: string }>(
      `SELECT date FROM simulation_entries WHERE scenario_id = ? AND seed_source_id = ?;`,
      scenarioId,
      t.id,
    );
    const existingDates = new Set(existing.map((e) => e.date));
    const freq = t.frequency as RecurringFrequency;
    // Month-based series hold one copy per month. Copies stored before cycles were anchored
    // (a 31 Oct series stepped to 1 Dec, 1 Jan…) would otherwise get a second copy beside them
    // (31 Dec, 31 Jan…) and the plan would count rent twice.
    const monthBased = MONTHS_PER_CYCLE[freq] != null;
    const existingMonths = new Set(existing.map((e) => e.date.slice(0, 7)));

    // A reminder's series keeps the reminder's own day: planned from 30 Nov, it goes on to 31 Dec.
    const rule = t.source === "seeded_reminder" && t.seed_source_id
      ? await db.getFirstAsync<{ start_date: string; source_date: string | null }>(
          `SELECT r.start_date, e.date AS source_date
           FROM recurring_expense_rules r LEFT JOIN expenses e ON e.id = r.source_expense_id
           WHERE r.id = ?;`,
          t.seed_source_id,
        )
      : null;
    const day = rule ? cycleDay(rule.start_date, rule.source_date) : cycleDay(t.date);

    let cycle = addCycle(t.date, freq, t.repeat_ordinal, t.repeat_weekday, day);
    let iterations = 0;
    // Safety cap: a malformed frequency (e.g. nth_weekday missing its ordinal/weekday)
    // makes addCycle a no-op, which would otherwise loop forever on the same date.
    while (cycle <= limit && iterations < 1000) {
      iterations++;
      const next: string = addCycle(cycle, freq, t.repeat_ordinal, t.repeat_weekday, day);
      if (!existingDates.has(cycle) && !(monthBased && existingMonths.has(cycle.slice(0, 7)))) {
        const cid = generateUUID();
        await db.runAsync(
          `INSERT INTO simulation_entries
             (id, scenario_id, direction, amount, date,
              account_id, from_account_id, to_account_id, category_id, merchant_name, description,
              source, seed_source_id, status, hisaab_person_id, hisaab_kind)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'upcoming', ?, ?);`,
          cid,
          scenarioId,
          t.direction,
          t.amount,
          cycle,
          t.account_id,
          t.from_account_id,
          t.to_account_id,
          t.category_id,
          t.merchant_name,
          t.description,
          t.source,
          t.id,
          t.hisaab_person_id,
          t.hisaab_kind,
        );
        existingDates.add(cycle);
        existingMonths.add(cycle.slice(0, 7));
        added++;
      }
      if (next <= cycle) break; // stalled cycle math — bail rather than loop forever
      cycle = next;
    }
  }
  if (added > 0) bumpDataVersion();
  return added;
}

export async function updateEntry(
  entryId: string,
  patch: UpdateEntryInput,
): Promise<void> {
  const db = getDatabase();
  const existing = await db.getFirstAsync<SimulationEntry>(
    `SELECT * FROM simulation_entries WHERE id = ?;`,
    entryId,
  );
  if (!existing) throw new Error("Entry not found");

  const sets: string[] = [];
  const values: (string | number | null)[] = [];
  if (patch.direction !== undefined) {
    if (patch.direction !== "out" && patch.direction !== "in") {
      throw new Error("direction must be 'out' or 'in'");
    }
    sets.push("direction = ?");
    values.push(patch.direction);
  }
  if (patch.amount !== undefined) {
    if (!(Number.isFinite(patch.amount) && patch.amount > 0)) {
      throw new Error("Entry amount must be a positive number");
    }
    sets.push("amount = ?");
    values.push(patch.amount);
  }
  if (patch.date !== undefined) {
    assertISODate(patch.date, "date");
    sets.push("date = ?");
    values.push(patch.date);
  }
  if (patch.account_id !== undefined) {
    sets.push("account_id = ?");
    values.push(patch.account_id);
  }
  if (patch.from_account_id !== undefined) {
    sets.push("from_account_id = ?");
    values.push(patch.from_account_id);
  }
  if (patch.to_account_id !== undefined) {
    sets.push("to_account_id = ?");
    values.push(patch.to_account_id);
  }
  if (patch.category_id !== undefined) {
    sets.push("category_id = ?");
    values.push(patch.category_id);
  }
  if (patch.merchant_name !== undefined) {
    sets.push("merchant_name = ?");
    values.push(patch.merchant_name);
  }
  if (patch.description !== undefined) {
    sets.push("description = ?");
    values.push(patch.description);
  }
  // v16.0.5 — hisaab fields update together
  if (patch.hisaab_person_id !== undefined) {
    sets.push("hisaab_person_id = ?");
    values.push(patch.hisaab_person_id);
  }
  if (patch.hisaab_kind !== undefined) {
    if (patch.hisaab_kind !== null && patch.hisaab_kind !== "collect" && patch.hisaab_kind !== "payback") {
      throw new Error("hisaab_kind must be 'collect' | 'payback' | null");
    }
    sets.push("hisaab_kind = ?");
    values.push(patch.hisaab_kind);
  }
  // Recurring template fields (migration 071). Previously declared on
  // UpdateEntryInput but silently ignored here — the manual entry form now
  // sends them, so an edit to a template's cadence must actually persist.
  let frequencyChanged = false;
  if (patch.frequency !== undefined) {
    if (patch.frequency === "nth_weekday" && (patch.repeat_ordinal == null || patch.repeat_weekday == null)) {
      throw new Error("nth_weekday frequency requires repeat_ordinal and repeat_weekday");
    }
    sets.push("frequency = ?");
    values.push(patch.frequency);
    frequencyChanged = patch.frequency !== existing.frequency;
  }
  if (patch.repeat_ordinal !== undefined) {
    sets.push("repeat_ordinal = ?");
    values.push(patch.repeat_ordinal);
  }
  if (patch.repeat_weekday !== undefined) {
    sets.push("repeat_weekday = ?");
    values.push(patch.repeat_weekday);
  }
  if (patch.repeat_until !== undefined) {
    if (patch.repeat_until) assertISODate(patch.repeat_until, "repeat_until");
    sets.push("repeat_until = ?");
    values.push(patch.repeat_until);
    frequencyChanged = frequencyChanged || patch.repeat_until !== existing.repeat_until;
  }
  if (sets.length === 0) return;
  // v16.0.1 — if the user edits the date or amount on a stale entry, it's
  // implicitly a "give this entry another chance" action. Flip back to
  // upcoming so the engine picks it up and reconcileStaleEntries
  // re-evaluates. Mirror of rescheduleEntry's status reset.
  if (patch.date !== undefined || patch.amount !== undefined) {
    sets.push("status = 'upcoming'");
    sets.push("fulfilled_expense_id = NULL");
  }
  sets.push("updated_at = datetime('now')");
  values.push(entryId);
  await db.runAsync(
    `UPDATE simulation_entries SET ${sets.join(", ")} WHERE id = ?;`,
    ...values,
  );
  if (patch.date !== undefined || patch.amount !== undefined) {
    await db.runAsync(
      `DELETE FROM simulation_entry_fulfillments WHERE entry_id = ?;`,
      entryId,
    );
  }

  // The template's own date is cycle 0 — a date edit shifts every future
  // cycle just like a frequency/until edit does. Either way, the previously
  // generated (never-fulfilled) children no longer match the new pattern, so
  // drop them and regenerate from scratch. Fulfilled children are left alone
  // — they're matched to real transactions and editing the plan going
  // forward shouldn't touch history.
  const isOrWasTemplate = existing.frequency != null || patch.frequency != null;
  if (isOrWasTemplate && (frequencyChanged || patch.date !== undefined)) {
    await db.runAsync(
      `DELETE FROM simulation_entries WHERE seed_source_id = ? AND scenario_id = ? AND status != 'fulfilled';`,
      entryId,
      existing.scenario_id,
    );
    if (patch.frequency !== undefined ? patch.frequency != null : existing.frequency != null) {
      await expandRecurringEntries(existing.scenario_id);
    }
  }

  bumpDataVersion();
}

export async function duplicateEntry(entryId: string): Promise<string> {
  const db = getDatabase();
  const src = await db.getFirstAsync<SimulationEntry>(
    `SELECT * FROM simulation_entries WHERE id = ?;`,
    entryId,
  );
  if (!src) throw new Error("Entry not found");
  const id = generateUUID();
  // Carries from_account_id/to_account_id (previously dropped — duplicating a
  // transfer entry silently turned it into a plain in/out entry) and the
  // recurring fields (previously dropped — duplicating a template silently
  // demoted the copy to a one-off). A duplicated template gets its own fresh
  // set of children via expandRecurringEntries below, same as createEntry.
  await db.runAsync(
    `INSERT INTO simulation_entries
       (id, scenario_id, direction, amount, date,
        account_id, from_account_id, to_account_id, category_id, merchant_name, description,
        source, seed_source_id, status, hisaab_person_id, hisaab_kind,
        frequency, repeat_ordinal, repeat_weekday, repeat_until)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'manual', NULL, 'upcoming', ?, ?, ?, ?, ?, ?);`,
    id,
    src.scenario_id,
    src.direction,
    src.amount,
    src.date,
    src.account_id,
    src.from_account_id,
    src.to_account_id,
    src.category_id,
    src.merchant_name,
    src.description,
    src.hisaab_person_id,
    src.hisaab_kind,
    src.frequency,
    src.repeat_ordinal,
    src.repeat_weekday,
    src.repeat_until,
  );
  if (src.frequency) {
    await expandRecurringEntries(src.scenario_id);
  }
  bumpDataVersion();
  return id;
}

/**
 * Move a stale entry to a new future date. Records the original date in
 * `originally_planned_for` (only on the first reschedule — subsequent
 * reschedules preserve the very first original). Status back to 'upcoming'.
 */
export async function rescheduleEntry(
  entryId: string,
  newDate: string,
): Promise<void> {
  assertISODate(newDate, "newDate");
  const db = getDatabase();
  const src = await db.getFirstAsync<SimulationEntry>(
    `SELECT date, originally_planned_for FROM simulation_entries WHERE id = ?;`,
    entryId,
  );
  if (!src) return;
  const origForAudit = src.originally_planned_for ?? src.date;
  await db.runAsync(
    `UPDATE simulation_entries
     SET date = ?,
         originally_planned_for = ?,
         status = 'upcoming',
         fulfilled_expense_id = NULL,
         updated_at = datetime('now')
     WHERE id = ?;`,
    newDate,
    origForAudit,
    entryId,
  );
  await db.runAsync(
    `DELETE FROM simulation_entry_fulfillments WHERE entry_id = ?;`,
    entryId,
  );
  bumpDataVersion();
}

export async function fulfillEntry(
  entryId: string,
  expenseId: string,
): Promise<void> {
  const db = getDatabase();
  await db.withTransactionAsync(async () => {
    await db.runAsync(
      `UPDATE simulation_entries
       SET status = 'fulfilled',
           fulfilled_expense_id = ?,
           updated_at = datetime('now')
       WHERE id = ?;`,
      expenseId,
      entryId,
    );
    const id = generateUUID();
    await db.runAsync(
      `INSERT OR IGNORE INTO simulation_entry_fulfillments (id, entry_id, expense_id)
       VALUES (?, ?, ?);`,
      id, entryId, expenseId,
    );
  });
  bumpDataVersion();
}

export async function fulfillEntryMulti(
  entryId: string,
  expenseIds: string[],
): Promise<void> {
  if (expenseIds.length === 0) return;
  const db = getDatabase();
  await db.withTransactionAsync(async () => {
    for (const expenseId of expenseIds) {
      const id = generateUUID();
      await db.runAsync(
        `INSERT OR IGNORE INTO simulation_entry_fulfillments (id, entry_id, expense_id)
         VALUES (?, ?, ?);`,
        id, entryId, expenseId,
      );
    }
    await db.runAsync(
      `UPDATE simulation_entries
       SET status = 'fulfilled',
           fulfilled_expense_id = ?,
           updated_at = datetime('now')
       WHERE id = ?;`,
      expenseIds[0],
      entryId,
    );
  });
  bumpDataVersion();
}

/**
 * Undo a link between a planned entry and one of the transactions claimed to fulfil it.
 *
 * Linking was one-way: fulfillEntryMulti could attach transactions but nothing could detach
 * them, so a wrong link could only be fixed by deleting the entry and re-entering it.
 *
 * Removing the LAST link un-fulfils the entry rather than leaving it marked fulfilled with
 * nothing behind it. It goes back to the state it would have been in: 'stale' if its date has
 * already passed, 'upcoming' if it has not - the same rule autoMatchEntries uses when it fails
 * to find a match.
 *
 * fulfilled_expense_id is a denormalised pointer to one of the links, so when other links
 * remain it is re-pointed at a surviving one instead of being left dangling.
 */
export async function unlinkEntryFulfillment(
  entryId: string,
  expenseId: string,
): Promise<void> {
  const db = getDatabase();
  await db.withTransactionAsync(async () => {
    await db.runAsync(
      `DELETE FROM simulation_entry_fulfillments WHERE entry_id = ? AND expense_id = ?;`,
      entryId,
      expenseId,
    );
    const remaining = await db.getAllAsync<{ expense_id: string }>(
      `SELECT expense_id FROM simulation_entry_fulfillments WHERE entry_id = ?;`,
      entryId,
    );
    if (remaining.length > 0) {
      await db.runAsync(
        `UPDATE simulation_entries
         SET fulfilled_expense_id = ?, updated_at = datetime('now')
         WHERE id = ?;`,
        remaining[0].expense_id,
        entryId,
      );
      return;
    }
    const entry = await db.getFirstAsync<{ date: string }>(
      `SELECT date FROM simulation_entries WHERE id = ?;`,
      entryId,
    );
    const status = entry && entry.date < todayIso() ? "stale" : "upcoming";
    await db.runAsync(
      `UPDATE simulation_entries
       SET status = ?, fulfilled_expense_id = NULL, updated_at = datetime('now')
       WHERE id = ?;`,
      status,
      entryId,
    );
  });
  bumpDataVersion();
}

export interface EntryFulfillment {
  id: string;
  expense_id: string;
  amount: number;
  date: string;
  description: string | null;
  merchant_name: string | null;
}

export async function getEntryFulfillments(entryId: string): Promise<EntryFulfillment[]> {
  const db = getDatabase();
  const links = await db.getAllAsync<{ id: string; expense_id: string }>(
    `SELECT id, expense_id FROM simulation_entry_fulfillments WHERE entry_id = ?;`,
    entryId,
  );
  if (links.length === 0) {
    const entry = await db.getFirstAsync<{ fulfilled_expense_id: string | null }>(
      `SELECT fulfilled_expense_id FROM simulation_entries WHERE id = ?;`,
      entryId,
    );
    if (!entry?.fulfilled_expense_id) return [];
    const exp = await db.getFirstAsync<{ amount: number; date: string; description: string | null; merchant_name: string | null }>(
      `SELECT amount, date, description, merchant_name FROM expenses WHERE id = ? AND deleted_at IS NULL;`,
      entry.fulfilled_expense_id,
    );
    if (exp) return [{ id: "legacy", expense_id: entry.fulfilled_expense_id, ...exp }];
    return [];
  }
  const results: EntryFulfillment[] = [];
  for (const link of links) {
    const exp = await db.getFirstAsync<{ amount: number; date: string; description: string | null; merchant_name: string | null }>(
      `SELECT amount, date, description, merchant_name FROM expenses WHERE id = ? AND deleted_at IS NULL;`,
      link.expense_id,
    );
    if (exp) {
      results.push({ id: link.id, expense_id: link.expense_id, ...exp });
    }
  }
  return results;
}

export interface FulfilledTotals {
  planned: number;
  actual: number;
  variance: number;
  count: number;
}

/**
 * Planned against actual for one direction. An entry with nothing linked has no actual to compare,
 * so it isn't counted. Money in and money out never share a total: earning ₹500 extra and overspending
 * ₹500 would otherwise look like the same number, or cancel out.
 */
export function fulfilledTotals(entries: { planned: number; actual: number }[]): FulfilledTotals {
  const linked = entries.filter((e) => e.actual > 0);
  const planned = linked.reduce((s, e) => s + e.planned, 0);
  const actual = linked.reduce((s, e) => s + e.actual, 0);
  return { planned, actual, variance: actual - planned, count: linked.length };
}

export interface FulfilledSummary {
  moneyOut: FulfilledTotals;
  moneyIn: FulfilledTotals;
  entries: Array<{
    entryId: string;
    direction: SimulationEntry["direction"];
    planned: number;
    actual: number;
    variance: number;
    description: string | null;
    merchant_name: string | null;
  }>;
}

export async function getFulfilledSummary(scenarioId: string): Promise<FulfilledSummary> {
  const db = getDatabase();
  const fulfilled = await db.getAllAsync<SimulationEntry>(
    `SELECT * FROM simulation_entries WHERE scenario_id = ? AND status = 'fulfilled';`,
    scenarioId,
  );
  const entries: FulfilledSummary["entries"] = [];
  for (const entry of fulfilled) {
    const fulfillments = await getEntryFulfillments(entry.id);
    const actual = fulfillments.reduce((s, f) => s + f.amount, 0);
    entries.push({
      entryId: entry.id,
      direction: entry.direction,
      planned: entry.amount,
      actual,
      variance: actual - entry.amount,
      description: entry.description,
      merchant_name: entry.merchant_name,
    });
  }
  return {
    moneyOut: fulfilledTotals(entries.filter((e) => e.direction === "out")),
    moneyIn: fulfilledTotals(entries.filter((e) => e.direction === "in")),
    entries,
  };
}

export async function dismissEntry(entryId: string): Promise<void> {
  const db = getDatabase();
  await db.runAsync(
    `UPDATE simulation_entries
     SET status = 'dismissed', updated_at = datetime('now')
     WHERE id = ?;`,
    entryId,
  );
  bumpDataVersion();
}

export async function deleteEntry(entryId: string): Promise<void> {
  const db = getDatabase();
  await db.runAsync(
    `DELETE FROM simulation_entries WHERE id = ?;`,
    entryId,
  );
  bumpDataVersion();
}

/**
 * Deletes an entire recurring series — the template plus every child it
 * generated (seed_source_id = templateId). Plain deleteEntry on a template
 * only removes that one row (the first occurrence); every already-generated
 * future cycle would otherwise survive untouched, which reads as "deleting a
 * recurring entry" silently failing to stop the recurrence. Fulfilled
 * children are left alone — they're matched to real transactions.
 *
 * `entryId` may be the template itself or one of its children; either way
 * the whole series (found via seed_source_id, or via the child's own
 * seed_source_id) is removed.
 */
export async function deleteEntrySeries(entryId: string): Promise<void> {
  const db = getDatabase();
  const entry = await db.getFirstAsync<{ id: string; scenario_id: string; seed_source_id: string | null; frequency: string | null }>(
    `SELECT id, scenario_id, seed_source_id, frequency FROM simulation_entries WHERE id = ?;`,
    entryId,
  );
  if (!entry) return;
  const templateId = entry.frequency != null ? entry.id : entry.seed_source_id;
  if (!templateId) {
    // Not part of any series — behave like a plain delete.
    await db.runAsync(`DELETE FROM simulation_entries WHERE id = ?;`, entryId);
    bumpDataVersion();
    return;
  }
  await db.runAsync(
    `DELETE FROM simulation_entries
     WHERE (id = ? OR seed_source_id = ?) AND status != 'fulfilled'
       AND scenario_id = ?;`,
    templateId,
    templateId,
    entry.scenario_id,
  );
  // A first entry that already happened stays as history, but no longer repeats: moving the date or
  // copying the scenario would bring the removed series back.
  await db.runAsync(
    `UPDATE simulation_entries SET frequency = NULL, repeat_ordinal = NULL, repeat_weekday = NULL, repeat_until = NULL
     WHERE id = ? AND scenario_id = ?;`,
    templateId,
    entry.scenario_id,
  );
  bumpDataVersion();
}

// ═══════════════════════════════════════════════════════════════════════
// Seeding
// ═══════════════════════════════════════════════════════════════════════

/**
 * First cycle date of a reminder on or after `today`, stepping from its due date. Returns the
 * due date itself when it is not past yet, or null when the cycle math stalls.
 */
function firstCycleOnOrAfter(
  due: string,
  today: string,
  frequency: RecurringFrequency,
  ordinal: number | null,
  weekday: number | null,
  day: number,
): string | null {
  let d = due;
  for (let i = 1; d < today; i++) {
    const next = addCycle(d, frequency, ordinal, weekday, day);
    if (next <= d || i > 1000) return null;
    d = next;
  }
  return d;
}

/**
 * Populate a scenario with active reminders + open CC repayment forecasts
 * whose target date falls within [today, horizon]. An overdue reminder is
 * planned at its next cycle on or after today; ₹0 rows are skipped. Idempotent — entries
 * with the same (scenario_id, seed_source_id) are skipped.
 * Returns the count of newly-added entries.
 */
export async function seedScenarioFromReminders(
  scenarioId: string,
  userId: string,
): Promise<number> {
  return (await seedScenario(scenarioId, userId)).total;
}

export interface SeedResult {
  reminders: number;
  cardBills: number;
  emis: number;
  salary: number;
  total: number;
}

/**
 * Fills a scenario from everything the app already knows is coming: reminders (every cycle up to
 * the end date), open card bills, loan EMIs and the expected salary. Rows with no account of their
 * own go to the main bank account (the savings account holding the most), because the engine
 * ignores an entry with no account: it would sit in the list without moving the balance.
 */
export async function seedScenario(scenarioId: string, userId: string): Promise<SeedResult> {
  const result: SeedResult = { reminders: 0, cardBills: 0, emis: 0, salary: 0, total: 0 };
  const db = getDatabase();
  const scenario = await getScenario(scenarioId);
  if (!scenario) return result;
  const today = todayIso();
  let added = 0;
  const before = new Set((await getEntriesForScenario(scenarioId)).map((e) => e.id));
  let mainAccount: string | null | undefined;
  const fallbackAccount = async (): Promise<string | null> => {
    if (mainAccount === undefined) mainAccount = await getMainAccountId(userId);
    return mainAccount;
  };

  // 1. Active recurring reminders
  const reminders = await db.getAllAsync<{
    rule_id: string;
    due_date: string;
    amount: number;
    merchant: string | null;
    label: string | null;
    account_id: string | null;
    category_id: string | null;
    frequency: RecurringFrequency;
    repeat_ordinal: number | null;
    repeat_weekday: number | null;
    end_date: string | null;
    start_date: string;
    source_date: string;
    nature: string | null;
  }>(
    `SELECT r.id as rule_id,
            r.next_due_date as due_date,
            COALESCE(r.amount, e.amount) as amount,
            e.nature as nature,
            e.merchant_name as merchant,
            e.description as label,
            e.account_id as account_id,
            e.category_id as category_id,
            r.frequency as frequency,
            r.repeat_ordinal as repeat_ordinal,
            r.repeat_weekday as repeat_weekday,
            r.end_date as end_date,
            r.start_date as start_date,
            e.date as source_date
     FROM recurring_expense_rules r
     INNER JOIN expenses e ON e.id = r.source_expense_id
     WHERE r.user_id = ?
       AND r.is_active = 1
       AND r.next_due_date IS NOT NULL
       AND r.next_due_date <= ?
       AND e.deleted_at IS NULL;`,
    userId,
    scenario.horizon_date,
  );

  for (const r of reminders) {
    // A ₹0 reminder has nothing to plan, and createEntry refuses it. Before this guard one
    // such row threw out of the whole seed: Re-seed did nothing and creating a scenario failed.
    if (!(Number.isFinite(r.amount) && r.amount > 0)) continue;
    if (r.frequency === "nth_weekday" && (r.repeat_ordinal == null || r.repeat_weekday == null)) continue;
    // An overdue reminder (due date passed, not ticked off) still repeats: plan its next cycle
    // from today on, rather than dropping it from the plan altogether.
    const date = firstCycleOnOrAfter(
      r.due_date, today, r.frequency, r.repeat_ordinal, r.repeat_weekday, cycleDay(r.start_date, r.source_date),
    );
    if (!date || date > scenario.horizon_date) continue;
    if (r.end_date && date > r.end_date) continue;
    // Named as on the Reminders screen: what the reminder is for, then who is paid.
    const name = r.label?.trim() || r.merchant?.trim() || "Reminder";
    const existing = await db.getFirstAsync<{ id: string }>(
      `SELECT id FROM simulation_entries
       WHERE scenario_id = ? AND seed_source_id = ? AND source = 'seeded_reminder';`,
      scenarioId,
      r.rule_id,
    );
    if (existing) {
      // Rows planned before 5.6.1 read "<merchant> · planned from reminder". Rename those on
      // Refresh; a name the owner typed in is left alone.
      await db.runAsync(
        `UPDATE simulation_entries SET description = ?
         WHERE scenario_id = ? AND seed_source_id IN (?, ?) AND source = 'seeded_reminder'
           AND description LIKE '%planned from reminder';`,
        name,
        scenarioId,
        r.rule_id,
        existing.id, // the later months are copies of the first row, pointing at its id
      );
      continue;
    }
    // Carrying the rule's own frequency onto the seeded entry (rather than
    // seeding just this one due date) means expandRecurringEntries below
    // fills in every remaining cycle up to the scenario horizon, not only
    // the next one — a "4th Monday" rent reminder should show up every
    // applicable month within the simulation, not just once.
    await createEntry(scenarioId, {
      direction: r.nature === "credit" ? "in" : "out",
      amount: r.amount,
      date,
      account_id: r.account_id ?? (await fallbackAccount()),
      category_id: r.category_id,
      merchant_name: r.merchant,
      description: name,
      source: "seeded_reminder",
      seed_source_id: r.rule_id,
      frequency: r.frequency,
      repeat_ordinal: r.repeat_ordinal,
      repeat_weekday: r.repeat_weekday,
      repeat_until: r.end_date,
    });
    added++;
  }

  // Materialise every remaining cycle (for the reminders just seeded above,
  // and for any manually-created recurring template already in the scenario).
  added += await expandRecurringEntries(scenarioId);
  result.reminders = added;

  // 2. Open CC repayment forecasts within horizon
  const forecasts = await db.getAllAsync<{
    id: string;
    amount: number;
    due_date: string;
    since: string;
    description: string | null;
    account_id: string | null;
    merchant: string | null;
  }>(
    `SELECT id, amount, due_date, MIN(date, date(created_at)) as since, description, account_id, merchant_name as merchant
     FROM expenses
     WHERE user_id = ?
       AND nature = 'forecast'
       AND forecast_type = 'repayment'
       AND status != 'rejected'
       AND deleted_at IS NULL
       AND due_date IS NOT NULL
       AND due_date >= ?
       AND due_date <= ?;`,
    userId,
    today,
    scenario.horizon_date,
  );

  // A bill's account is the card. What is owed on it is already off the starting balance, so paying
  // it moves money from the bank to the card: the bank dips and the total stays. Planned as
  // spending on the card, the same debt was counted twice.
  const cardIds = new Set(
    (await getActiveAccounts(userId)).filter((a) => a.account_type === "credit_card").map((a) => a.id),
  );
  for (const f of forecasts) {
    if (!(Number.isFinite(f.amount) && f.amount > 0)) continue; // a ₹0 bill (card fully paid)
    const card = f.account_id && cardIds.has(f.account_id) ? f.account_id : null;
    const payFrom = await fallbackAccount();
    const existing = await db.getFirstAsync<{ id: string }>(
      `SELECT id FROM simulation_entries
       WHERE scenario_id = ? AND seed_source_id = ? AND source = 'seeded_forecast';`,
      scenarioId,
      f.id,
    );
    if (existing) continue;
    // No bank account to pay it from: nothing to plan, the debt is already in the total.
    if (card && !payFrom) continue;
    // Already paid, though the bill is still marked open (a payment rounded up doesn't match it).
    if (card && (await leftOnBill({ ...f, account_id: card })) === 0) continue;
    await createEntry(scenarioId, {
      direction: "out",
      amount: f.amount,
      date: f.due_date,
      account_id: card ? payFrom : f.account_id ?? payFrom,
      from_account_id: card ? payFrom : null,
      to_account_id: card,
      description: f.merchant ? `CC bill · ${f.merchant}` : "CC bill payment",
      source: "seeded_forecast",
      seed_source_id: f.id,
    });
    added++;
    result.cardBills++;
  }
  await switchOffReminderTwins(scenarioId, before);

  // 3. Loan EMIs and expected salary. One failing source must not stop the others.
  const sources: [keyof SeedResult, () => Promise<PrefillItem[]>][] = [
    ["emis", () => listEmiPrefill(userId, today, scenario.horizon_date)],
    ["salary", () => listSalaryPrefill(userId, today, scenario.horizon_date)],
  ];
  for (const [kind, list] of sources) {
    let items: PrefillItem[] = [];
    try {
      items = await list();
    } catch (e) {
      console.warn(`[simulator] could not read ${kind} to fill in`, e);
      continue;
    }
    for (const item of items) {
      if (!(item.amount > 0)) continue;
      const existing = await db.getFirstAsync<{ id: string }>(
        `SELECT id FROM simulation_entries WHERE scenario_id = ? AND seed_source_id = ?;`,
        scenarioId,
        item.key,
      );
      if (existing) continue;
      if (kind === "emis") {
        // Many people keep a reminder on their EMI debit too. Same amount within 3 days = the
        // same payment, already planned from the reminder.
        const twin = await db.getFirstAsync<{ id: string }>(
          `SELECT id FROM simulation_entries
           WHERE scenario_id = ? AND source = 'seeded_reminder' AND direction = 'out'
             AND ABS(amount - ?) <= ? AND date >= ? AND date <= ?;`,
          scenarioId,
          item.amount,
          Math.max(1, item.amount * 0.01),
          addDays(item.date, -3),
          addDays(item.date, 3),
        );
        if (twin) continue;
      }
      await createEntry(scenarioId, {
        direction: item.direction,
        amount: item.amount,
        date: item.date,
        account_id: item.accountId ?? (await fallbackAccount()),
        description: item.description,
        source: "seeded_forecast",
        seed_source_id: item.key,
      });
      result[kind]++;
      added++;
    }
  }

  result.total = added;
  return result;
}

/**
 * Card bills filled in before they were planned as a payment from the bank: they sat on the card as
 * new spending, so the same debt counted twice. Runs when a scenario is read, so old ones are right
 * without a refresh. An entry the owner turned into money in, or moved to another account, is left.
 */
async function correctCardBills(scenarioIds: string[], userId: string): Promise<void> {
  const db = getDatabase();
  const marks = scenarioIds.map(() => "?").join(",");
  const where = `scenario_id IN (${marks}) AND source = 'seeded_forecast' AND direction = 'out'
       AND COALESCE(seed_source_id, '') NOT LIKE '${EMI_PREFIX}%' AND COALESCE(seed_source_id, '') NOT LIKE '${SALARY_PREFIX}%'
       AND to_account_id IS NULL AND status IN ('upcoming', 'stale', 'dismissed')
       AND account_id IN (SELECT id FROM financial_accounts WHERE user_id = ? AND account_type = 'credit_card')`;
  const any = await db.getFirstAsync<{ id: string }>(
    `SELECT id FROM simulation_entries WHERE ${where} LIMIT 1;`,
    ...scenarioIds,
    userId,
  );
  if (!any) return;
  const payFrom = await getMainAccountId(userId);
  if (!payFrom) return;
  // SQLite reads the old account_id on the right-hand side, so the card moves to to_account_id.
  await db.runAsync(
    `UPDATE simulation_entries
     SET to_account_id = account_id, from_account_id = ?, account_id = ?, updated_at = datetime('now')
     WHERE ${where};`,
    payFrom,
    payFrom,
    ...scenarioIds,
    userId,
  );
}

/**
 * Keeps planned card bills in step with the real ones. Paid before its due date, a bill would still
 * be planned and the bank would drop twice: it is switched off. Part-paid, it drops to what is left.
 */
async function followPaidBills(scenarioIds: string[]): Promise<void> {
  const db = getDatabase();
  const rows = await db.getAllAsync<{
    id: string;
    planned: number;
    amount: number;
    status: string;
    account_id: string;
    since: string;
    description: string | null;
  }>(
    `SELECT se.id, se.amount AS planned, e.amount, e.status, se.to_account_id AS account_id,
            MIN(e.date, date(e.created_at)) AS since, e.description
     FROM simulation_entries se
     INNER JOIN expenses e ON e.id = se.seed_source_id AND e.nature = 'forecast' AND e.forecast_type = 'repayment'
     WHERE se.scenario_id IN (${scenarioIds.map(() => "?").join(",")})
       AND se.source = 'seeded_forecast' AND se.status = 'upcoming' AND se.to_account_id IS NOT NULL;`,
    ...scenarioIds,
  );
  for (const r of rows) {
    const left = r.status === "rejected" ? 0 : await leftOnBill(r);
    if (left === 0) {
      await db.runAsync(
        `UPDATE simulation_entries SET status = 'dismissed', updated_at = datetime('now') WHERE id = ?;`,
        r.id,
      );
    } else if (/still due$/.test(r.description ?? "") && r.planned > left) {
      await db.runAsync(
        `UPDATE simulation_entries SET amount = ?, updated_at = datetime('now') WHERE id = ?;`,
        left,
        r.id,
      );
    }
  }
}

/**
 * A reminder for the same card payment (same amount, within 3 days of the bill) would take it off
 * twice. It is switched off, not removed, so it shows in the list and can be ticked back on: a pair
 * is only looked at when one of the two is new (not in `before`), so that choice sticks.
 */
async function switchOffReminderTwins(scenarioId: string, before: ReadonlySet<string>): Promise<void> {
  const rows = (await getEntriesForScenario(scenarioId)).filter((e) => e.status === "upcoming" && e.direction === "out");
  const bills = rows.filter((e) => entryOrigin(e) === "card_bill" && e.to_account_id);
  for (const r of rows.filter((e) => e.source === "seeded_reminder")) {
    const twin = bills.some(
      (b) =>
        !(before.has(b.id) && before.has(r.id))
        && Math.abs(b.amount - r.amount) <= Math.max(1, b.amount * 0.01)
        && r.date >= addDays(b.date, -3)
        && r.date <= addDays(b.date, 3),
    );
    if (twin) {
      await getDatabase().runAsync(
        `UPDATE simulation_entries SET status = 'dismissed', updated_at = datetime('now') WHERE id = ?;`,
        r.id,
      );
    }
  }
}

/**
 * What is left to pay on an open card bill. A part payment found in a message already cut the bill
 * ("₹8,000 still due", applyPartPaymentToRepaymentForecast), so its amount stands. Otherwise what was
 * paid into the card since the bill arrived comes off: a payment rounded up leaves its bill open.
 */
async function leftOnBill(bill: { account_id: string; amount: number; since: string; description: string | null }): Promise<number> {
  if (/still due$/.test(bill.description ?? "")) return bill.amount;
  const left = bill.amount - (await paidToCardSince(bill.account_id, bill.since));
  return left <= Math.max(1, bill.amount * 0.005) ? 0 : left;
}

/** Spending on a card after `day`, up to today. Counted as the card's own balance counts it. */
async function spentOnCardAfter(cardId: string, day: string): Promise<number> {
  const row = await getDatabase().getFirstAsync<{ spent: number }>(
    `SELECT COALESCE(SUM(COALESCE(split_original_amount, amount)), 0) AS spent FROM expenses
     WHERE account_id = ? AND deleted_at IS NULL AND nature = 'realized' AND status = 'approved'
       AND COALESCE(reclassified_as_transfer, 0) = 0 AND date > ? AND date <= ?;`,
    cardId,
    day,
    todayIso(),
  );
  return row?.spent ?? 0;
}

/** What has been paid into a card from `since` to today: credits on it and transfers to it. */
async function paidToCardSince(cardId: string, since: string): Promise<number> {
  const row = await getDatabase().getFirstAsync<{ paid: number }>(
    `SELECT COALESCE((SELECT SUM(amount) FROM expenses
        WHERE account_id = ? AND nature = 'credit' AND status = 'approved' AND deleted_at IS NULL
          AND COALESCE(reclassified_as_transfer, 0) = 0 AND date >= ? AND date <= ?), 0)
      + COALESCE((SELECT SUM(amount) FROM account_transfers
        WHERE to_account_id = ? AND deleted_at IS NULL AND date >= ? AND date <= ?), 0) AS paid;`,
    cardId,
    since,
    todayIso(),
    cardId,
    since,
    todayIso(),
  );
  return row?.paid ?? 0;
}

/** What the engine needs to know about a planned entry. The list and the open scenario share it. */
function toEngineEntry(e: SimulationEntry): EngineEntry {
  return {
    id: e.id,
    direction: e.direction,
    amount: e.amount,
    date: e.date,
    accountId: e.account_id ?? undefined,
    fromAccountId: e.from_account_id ?? undefined,
    toAccountId: e.to_account_id ?? undefined,
  };
}

/** The savings account holding the most money today, or null when there is none. */
export async function getMainAccountId(userId: string): Promise<string | null> {
  const baseline = await computeBaselineBalances(userId);
  const main = baseline.filter((a) => a.type === "savings").sort((a, b) => b.balance - a.balance)[0];
  return main?.id ?? null;
}

/** Ticks an entry back on after it was switched off (dismissed). A past date comes back as stale. */
export async function restoreEntry(entryId: string): Promise<void> {
  const db = getDatabase();
  await db.runAsync(
    `UPDATE simulation_entries
     SET status = CASE WHEN date < ? THEN 'stale' ELSE 'upcoming' END, updated_at = datetime('now')
     WHERE id = ? AND status = 'dismissed';`,
    todayIso(),
    entryId,
  );
  bumpDataVersion();
}

// ═══════════════════════════════════════════════════════════════════════
// Fulfillment reconciliation
// ═══════════════════════════════════════════════════════════════════════

/**
 * For every past-date entry still in 'upcoming', try to match a real
 * expense / credit within ±3 days, ±5%. Matches → fulfilled with the link;
 * no-match → stale (user resolves via UI).
 */
export async function reconcileStaleEntries(
  scenarioId: string,
  userId: string,
): Promise<{ fulfilled: number; stale: number }> {
  const db = getDatabase();
  const today = todayIso();

  const upcoming = await db.getAllAsync<SimulationEntry>(
    `SELECT * FROM simulation_entries
     WHERE scenario_id = ? AND status = 'upcoming' AND date <= ?;`,
    scenarioId,
    today,
  );

  if (upcoming.length === 0) return { fulfilled: 0, stale: 0 };

  // Candidate real transactions — broad fetch across the widest window
  // we'll need (oldest entry date − 3 days → today). Then filter in-memory
  // via findFulfillmentCandidate.
  const oldestDate = upcoming.reduce(
    (min, e) => (e.date < min ? e.date : min),
    upcoming[0].date,
  );
  // Expand window by 3 days on each side.
  const windowStart = addDays(oldestDate, -3);
  const windowEnd = addDays(today, 3);

  const realRows = await db.getAllAsync<{
    id: string;
    amount: number;
    date: string;
    account_id: string | null;
  }>(
    `SELECT id, amount, date, account_id
     FROM expenses
     WHERE user_id = ?
       AND nature IN ('realized','credit')
       AND deleted_at IS NULL
       AND date >= ?
       AND date <= ?;`,
    userId,
    windowStart,
    windowEnd,
  );
  const transferRows = await db.getAllAsync<{
    id: string;
    amount: number;
    date: string;
    to_account_id: string | null;
    from_account_id: string | null;
  }>(
    `SELECT id, amount, date, to_account_id, from_account_id
     FROM account_transfers
     WHERE user_id = ?
       AND deleted_at IS NULL
       AND date >= ?
       AND date <= ?;`,
    userId,
    windowStart,
    windowEnd,
  );

  // Transfer can serve as either side: from-account is outflow, to-account
  // is inflow. Encode both.
  const candidates: FulfillmentCandidate[] = [
    ...realRows.map((r) => ({
      id: r.id,
      amount: r.amount,
      date: r.date,
      account_id: r.account_id,
    })),
    ...transferRows.flatMap((t) => {
      const rows: FulfillmentCandidate[] = [];
      if (t.from_account_id) {
        rows.push({ id: t.id, amount: t.amount, date: t.date, account_id: t.from_account_id });
      }
      if (t.to_account_id) {
        rows.push({ id: t.id, amount: t.amount, date: t.date, account_id: t.to_account_id });
      }
      return rows;
    }),
  ];

  // v16.0.1 — a real transaction can only fulfill ONE simulator entry. Track
  // claimed ids so two planned entries can't both link to the same
  // transaction (common case: a transfer shows up twice in `candidates`,
  // once per account side; without this guard, both sides could fulfill
  // separate entries).
  const claimedRealIds = new Set<string>();

  let fulfilled = 0;
  let stale = 0;
  for (const entry of upcoming) {
    const eligible = candidates.filter((c) => !claimedRealIds.has(c.id));
    const matchOn = (accountId: string | null) =>
      findFulfillmentCandidate(
        {
          id: entry.id,
          direction: entry.direction,
          amount: entry.amount,
          date: entry.date,
          accountId: accountId ?? undefined,
        },
        eligible,
      );
    // A transfer can show up on its receiving side only: a card bill paid from another account is
    // a credit on the card.
    const match = matchOn(entry.account_id) ?? (entry.to_account_id ? matchOn(entry.to_account_id) : null);
    if (match) {
      claimedRealIds.add(match.id);
      await fulfillEntry(entry.id, match.id);
      fulfilled++;
    } else {
      await db.runAsync(
        `UPDATE simulation_entries
         SET status = 'stale', updated_at = datetime('now')
         WHERE id = ?;`,
        entry.id,
      );
      stale++;
    }
  }

  if (fulfilled + stale > 0) bumpDataVersion();
  return { fulfilled, stale };
}

// ═══════════════════════════════════════════════════════════════════════
// Retention — runs on simulator open
// ═══════════════════════════════════════════════════════════════════════

export async function purgeRetention(userId: string): Promise<void> {
  const db = getDatabase();
  let changes = 0;

  // Pass 1 — hard-delete fulfilled/dismissed entries whose scenario's
  // horizon passed > 30 days ago.
  const pass1 = await db.runAsync(
    `DELETE FROM simulation_entries
     WHERE id IN (
       SELECT se.id FROM simulation_entries se
       INNER JOIN simulation_scenarios ss ON ss.id = se.scenario_id
       WHERE ss.user_id = ?
         AND se.status IN ('fulfilled','dismissed')
         AND ss.horizon_date < date('now','-30 days')
     );`,
    userId,
  );
  changes += pass1.changes ?? 0;

  // Pass 2 — archive scenarios whose horizon is > 90 days old.
  // v16.0.5 — is_default guard dropped; no new defaults are created.
  const pass2 = await db.runAsync(
    `UPDATE simulation_scenarios
     SET archived_at = datetime('now'), updated_at = datetime('now')
     WHERE user_id = ?
       AND archived_at IS NULL
       AND horizon_date < date('now','-90 days');`,
    userId,
  );
  changes += pass2.changes ?? 0;

  // Pass 3 — hard-delete scenarios that have both crossed the
  // 180-day-horizon threshold AND sat in archived state for >= 90 days.
  const pass3 = await db.runAsync(
    `DELETE FROM simulation_scenarios
     WHERE user_id = ?
       AND horizon_date < date('now','-180 days')
       AND archived_at IS NOT NULL
       AND archived_at < datetime('now','-90 days');`,
    userId,
  );
  changes += pass3.changes ?? 0;

  // v16.0.1 — only cascade a data-version bump when something actually
  // changed. Before, this fired on every simulator open and churned every
  // `useDataRefresh` subscriber across the app.
  if (changes > 0) bumpDataVersion();
}

// ═══════════════════════════════════════════════════════════════════════
// Baseline balances
// ═══════════════════════════════════════════════════════════════════════

/**
 * Compute today's balance for every active account the simulator cares
 * about. v16.0.4 — narrowed further:
 *
 *  - savings / wallet / credit_card — month opening + month-to-date
 *    realized activity, stopped at TODAY so future-dated real entries
 *    don't falsely reduce the starting balance.
 *
 * DELIBERATELY EXCLUDED:
 *  - loan — principal doesn't move from cash-flow entries; user feedback
 *    said they don't want loans shaping the starting balance.
 *  - demat — investment asset, no entry-driven flow.
 *  - pension — passive asset.
 *  - hisaab — not an account; it's person-to-person owings.
 */
export async function computeBaselineBalances(
  userId: string,
): Promise<BaselineAccount[]> {
  const accounts = await getActiveAccounts(userId);
  if (accounts.length === 0) return [];

  // Only ask for balances on accounts we actually include. Keeps the query
  // small and avoids computing demat / loan balances we'd ignore anyway.
  const includedAccounts = accounts.filter(
    (a) => a.account_type === "savings"
      || a.account_type === "wallet"
      || a.account_type === "credit_card",
  );
  if (includedAccounts.length === 0) return [];

  const ids = includedAccounts.map((a) => a.id);
  // v16.0.4 — use an as-of-today balance, not the full month close. If the
  // user has a future-dated real expense in the ledger (e.g. a scheduled
  // transaction logged early), the old path counted it against the
  // starting balance even though it hasn't actually happened. Stop at
  // today so the starting balance matches what the Home tab shows.
  const cardIds = includedAccounts.filter((a) => a.account_type === "credit_card").map((a) => a.id);
  // On the first open of a month nothing may have started it yet; a card without its month was left
  // out, and all it owes with it.
  await autoSeedCreditCards(cardIds, todayIso().slice(0, 7));
  const balanceMap = await getComputedBalancesAsOfToday(ids);
  const owedOn = await openCardDebt(userId, cardIds, balanceMap);

  const baseline: BaselineAccount[] = [];

  for (const a of includedAccounts) {
    const label = a.account_label ?? `${a.bank_name} ••${a.account_identifier}`;
    const extra = extraFields(a);
    const bal = owedOn[a.id] ?? balanceMap[a.id];
    if (bal == null) continue; // unseeded (no month_balance yet)
    baseline.push({
      id: a.id,
      label,
      type: a.account_type,
      balance: Math.round(bal * 100) / 100,
      ...extra,
    });
  }

  return baseline;
}

/**
 * What is really owed on each card. A card's month opens at 0 until its ledger is opened (see
 * autoSeedCreditCards), so last month's spending, the very thing the next bill asks for, can be
 * missing from its balance. This carries last month's closing forward the way the ledger does
 * (getOrCreateMonthBalance), without writing anything, and never goes below the card's unpaid bill
 * plus what was spent since it arrived: both are money owed. Cards with neither keep their plain balance.
 */
async function openCardDebt(
  userId: string,
  cardIds: string[],
  balances: Record<string, number | null>,
): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  if (cardIds.length === 0) return out;
  const db = getDatabase();
  const today = todayIso();
  const month = today.slice(0, 7);
  const prevMonth = addMonthsClamped(`${month}-01`, -1).slice(0, 7);
  const marks = cardIds.map(() => "?").join(",");
  const rows = await db.getAllAsync<{
    account_id: string;
    opening_balance: number;
    is_manual_override: number;
    prev_opening: number | null;
    prev_manual: number | null;
  }>(
    `SELECT m.account_id, m.opening_balance, m.is_manual_override,
            p.opening_balance AS prev_opening, p.is_manual_override AS prev_manual
     FROM account_month_balances m
     LEFT JOIN account_month_balances p ON p.account_id = m.account_id AND p.month = ?
     WHERE m.month = ? AND m.account_id IN (${marks});`,
    prevMonth,
    month,
    ...cardIds,
  );
  const bills = await db.getAllAsync<{ account_id: string; amount: number; since: string; description: string | null }>(
    `SELECT account_id, amount, description, MIN(date, date(created_at)) AS since FROM expenses
     WHERE user_id = ? AND account_id IN (${marks})
       AND nature = 'forecast' AND forecast_type = 'repayment'
       AND status != 'rejected' AND deleted_at IS NULL AND due_date >= ?;`,
    userId,
    ...cardIds,
    today,
  );
  const opening = new Map(rows.map((r) => [r.account_id, r]));
  const bill = new Map<string, number>();
  for (const b of bills) {
    const left = await leftOnBill(b);
    // What was spent on the card after the bill arrived is owed on top of it.
    if (left > 0) bill.set(b.account_id, Math.max(bill.get(b.account_id) ?? 0, left + (await spentOnCardAfter(b.account_id, b.since))));
  }
  for (const id of cardIds) {
    let owed = balances[id] ?? null;
    const row = opening.get(id);
    if (row && owed != null && row.is_manual_override === 0) {
      const carried = await getClosingBalance(id, prevMonth);
      if (carried != null) owed += carried - row.opening_balance;
      // Where the chain starts at a 0 the app put there, not a balance the owner gave, paying a bill
      // makes the card look overpaid. That is the missing opening, not money to spend.
      const startsAtAppZero =
        carried != null
          ? row.prev_manual === 0 && Math.abs(row.prev_opening ?? 0) < 0.01
          : Math.abs(row.opening_balance) < 0.01;
      if (startsAtAppZero) owed = Math.max(0, owed);
    }
    const due = bill.get(id) ?? 0;
    if (due > 0) owed = Math.max(owed ?? 0, due);
    if (owed != null) out[id] = Math.round(owed * 100) / 100;
  }
  return out;
}

/**
 * Like getComputedBalances but stops at today's date — excludes any
 * real-ledger entries dated later in the current month. v16.0.4.
 *
 * Performs the same opening + expenses + credits + transfers + adjustments
 * math as the shared helper, but scoped to [startOfMonth, today].
 */
async function getComputedBalancesAsOfToday(
  allIds: string[],
): Promise<Record<string, number | null>> {
  const result: Record<string, number | null> = {};
  if (allIds.length === 0) return result;
  const today = todayIso();
  // Banks and wallets: the balance book, up to today. The rest of this is credit cards.
  const book = await getBalanceBook(today);
  const accountIds = allIds.filter((id) => {
    const a = book.accounts.get(id);
    if (a) result[id] = balanceAtCutoff(book, a);
    return !a;
  });
  if (accountIds.length === 0) return result;
  const db = getDatabase();
  const monthStart = `${today.slice(0, 7)}-01`;
  const placeholders = accountIds.map(() => "?").join(",");

  // Opening balances for current month
  const openings = await db.getAllAsync<{ account_id: string; opening_balance: number }>(
    `SELECT account_id, opening_balance FROM account_month_balances
     WHERE month = ? AND account_id IN (${placeholders});`,
    today.slice(0, 7),
    ...accountIds,
  );
  const openingMap = new Map(openings.map((r) => [r.account_id, r.opening_balance]));

  // Realized expenses MTD (start of month → today)
  const expenseRows = await db.getAllAsync<{ account_id: string; total: number | null }>(
    `SELECT account_id, SUM(COALESCE(split_original_amount, amount)) as total FROM expenses
     WHERE account_id IN (${placeholders}) AND deleted_at IS NULL
       AND nature = 'realized' AND status = 'approved'
       AND (reclassified_as_transfer IS NULL OR reclassified_as_transfer = 0)
       AND date >= ? AND date <= ?
     GROUP BY account_id;`,
    ...accountIds,
    monthStart,
    today,
  );
  const expenseMap = new Map(expenseRows.map((r) => [r.account_id, r.total ?? 0]));

  const creditRows = await db.getAllAsync<{ account_id: string; total: number | null }>(
    `SELECT account_id, SUM(amount) as total FROM expenses
     WHERE account_id IN (${placeholders}) AND deleted_at IS NULL
       AND nature = 'credit' AND status = 'approved'
       AND (reclassified_as_transfer IS NULL OR reclassified_as_transfer = 0)
       AND date >= ? AND date <= ?
     GROUP BY account_id;`,
    ...accountIds,
    monthStart,
    today,
  );
  const creditMap = new Map(creditRows.map((r) => [r.account_id, r.total ?? 0]));

  const transfersOut = await db.getAllAsync<{ from_account_id: string; total: number | null }>(
    `SELECT from_account_id, SUM(amount) as total FROM account_transfers
     WHERE from_account_id IN (${placeholders}) AND deleted_at IS NULL
       AND date >= ? AND date <= ?
     GROUP BY from_account_id;`,
    ...accountIds,
    monthStart,
    today,
  );
  const transfersOutMap = new Map(transfersOut.map((r) => [r.from_account_id, r.total ?? 0]));

  const transfersIn = await db.getAllAsync<{ to_account_id: string; total: number | null }>(
    `SELECT to_account_id, SUM(amount) as total FROM account_transfers
     WHERE to_account_id IN (${placeholders}) AND deleted_at IS NULL
       AND date >= ? AND date <= ?
     GROUP BY to_account_id;`,
    ...accountIds,
    monthStart,
    today,
  );
  const transfersInMap = new Map(transfersIn.map((r) => [r.to_account_id, r.total ?? 0]));

  const adjustmentRows = await db.getAllAsync<{ account_id: string; amount: number; description: string | null }>(
    `SELECT account_id, amount, description FROM expenses
     WHERE account_id IN (${placeholders}) AND deleted_at IS NULL
       AND nature = 'ledger_adjustment' AND status = 'approved'
       AND date >= ? AND date <= ?;`,
    ...accountIds,
    monthStart,
    today,
  );
  const adjustmentMap = new Map<string, number>();
  for (const r of adjustmentRows) {
    const isNeg = (r.description ?? "").includes(" -]");
    const delta = isNeg ? -r.amount : r.amount;
    adjustmentMap.set(r.account_id, (adjustmentMap.get(r.account_id) ?? 0) + delta);
  }

  const types = await db.getAllAsync<{ id: string; account_type: string }>(
    `SELECT id, account_type FROM financial_accounts WHERE id IN (${placeholders});`,
    ...accountIds,
  );
  const typeMap = new Map(types.map((r) => [r.id, r.account_type]));

  for (const id of accountIds) {
    const opening = openingMap.get(id);
    if (opening === undefined) {
      result[id] = null;
      continue;
    }
    const expenses = expenseMap.get(id) ?? 0;
    const credits = creditMap.get(id) ?? 0;
    const tOut = transfersOutMap.get(id) ?? 0;
    const tIn = transfersInMap.get(id) ?? 0;
    const adjNet = adjustmentMap.get(id) ?? 0;
    const isCC = typeMap.get(id) === "credit_card";
    // Mirror of computeClosing in services/account-balance.ts.
    // For CC (utilized model): opening + expenses − credits + tOut − tIn + adjNet
    // For others:              opening − expenses + credits − tOut + tIn + adjNet
    const closing = isCC
      ? opening + expenses - credits + tOut - tIn + adjNet
      : opening - expenses + credits - tOut + tIn + adjNet;
    result[id] = Math.round(closing * 100) / 100;
  }
  return result;
}

function extraFields(a: FinancialAccount): Partial<BaselineAccount> {
  const out: Partial<BaselineAccount> = {};
  if (a.account_type === "savings" && a.min_balance && a.min_balance > 0) {
    out.minBalance = a.min_balance;
  }
  if (a.account_type === "credit_card") out.bankName = a.bank_name;
  if (a.account_type === "credit_card" && a.credit_limit && a.credit_limit > 0) {
    out.creditLimit = a.credit_limit;
  }
  return out;
}

// ═══════════════════════════════════════════════════════════════════════
// Overview — one-shot read for the detail screen
// ═══════════════════════════════════════════════════════════════════════

/**
 * Returns everything the scenario detail screen needs: the scenario row,
 * baseline balances, entries grouped by status, and the full simulation
 * output (trajectory + warnings). Runs `reconcileStaleEntries` first so
 * past-date entries are correctly categorised.
 */
/**
 * v17.5.3 — batch overviews for the scenario list. Computes baseline ONCE
 * (identical across all scenarios) and threads it into per-scenario
 * overview math. Drops fan-out from 4 queries × N scenarios to
 * (3 baseline queries + 2 queries × N scenarios) which is a meaningful
 * speedup once N ≥ 3.
 */
export async function getScenarioOverviewsBatch(
  scenarioIds: string[],
  userId: string,
  options: { skipReconcile?: boolean } = {},
): Promise<Map<string, ScenarioOverview>> {
  const map = new Map<string, ScenarioOverview>();
  if (scenarioIds.length === 0) return map;

  await correctCardBills(scenarioIds, userId);
  await followPaidBills(scenarioIds);

  // Reconcile per-scenario first (unchanged behavior when skipReconcile=false)
  if (!options.skipReconcile) {
    await Promise.all(
      scenarioIds.map((id) => reconcileStaleEntries(id, userId)),
    );
  }

  // Shared baseline — same for every scenario.
  const baseline = await computeBaselineBalances(userId);

  // Per-scenario overview assembly in parallel.
  await Promise.all(
    scenarioIds.map(async (id) => {
      const scenario = await getScenario(id);
      if (!scenario) return;
      const [entries, hisaabIncluded] = await Promise.all([
        getEntriesForScenario(id),
        listHisaabInclusions(id),
      ]);
      const upcoming: SimulationEntry[] = [];
      const stale: SimulationEntry[] = [];
      const fulfilled: SimulationEntry[] = [];
      const dismissed: SimulationEntry[] = [];
      for (const e of entries) {
        if (e.status === "upcoming") upcoming.push(e);
        else if (e.status === "stale") stale.push(e);
        else if (e.status === "fulfilled") fulfilled.push(e);
        else dismissed.push(e);
      }
      const simulation = runSimulation({
        startBalances: baseline,
        entries: upcoming.map(toEngineEntry),
        horizonDate: scenario.horizon_date,
        todayDate: todayIso(),
      });
      map.set(id, {
        scenario,
        baseline,
        entries: { upcoming, stale, fulfilled, dismissed },
        simulation,
        hisaabIncluded,
      });
    }),
  );
  return map;
}

export async function getScenarioOverview(
  scenarioId: string,
  userId: string,
  options: { skipReconcile?: boolean } = {},
): Promise<ScenarioOverview | null> {
  const scenario = await getScenario(scenarioId);
  if (!scenario) return null;

  await correctCardBills([scenarioId], userId);
  await followPaidBills([scenarioId]);

  // v16.0.1 — reconciliation is the expensive part (2 SQL scans over
  // expenses + account_transfers in a ~6-day window). The scenario LIST
  // pre-computes N overviews to render warning pills; forcing reconcile
  // each time means N × 2 scans every list load. For the list we skip it
  // and rely on whatever status each entry already has.
  if (!options.skipReconcile) {
    await reconcileStaleEntries(scenarioId, userId);
  }

  const [baseline, entries] = await Promise.all([
    computeBaselineBalances(userId),
    getEntriesForScenario(scenarioId),
  ]);

  const upcoming: SimulationEntry[] = [];
  const stale: SimulationEntry[] = [];
  const fulfilled: SimulationEntry[] = [];
  const dismissed: SimulationEntry[] = [];
  for (const e of entries) {
    if (e.status === "upcoming") upcoming.push(e);
    else if (e.status === "stale") stale.push(e);
    else if (e.status === "fulfilled") fulfilled.push(e);
    else dismissed.push(e);
  }

  const engineInput = {
    startBalances: baseline,
    entries: upcoming.map(toEngineEntry),
    horizonDate: scenario.horizon_date,
    todayDate: todayIso(),
  };
  const simulation = runSimulation(engineInput);

  // v16.0.5 — hisaab inclusions.
  const hisaabIncluded = await listHisaabInclusions(scenarioId);

  return {
    scenario,
    baseline,
    entries: { upcoming, stale, fulfilled, dismissed },
    simulation,
    hisaabIncluded,
  };
}

// ═══════════════════════════════════════════════════════════════════════
// Hisaab inclusions — v16.0.5
// ═══════════════════════════════════════════════════════════════════════

/**
 * Candidates for the Starting Balance drawer's hisaab section. Returns
 * every active hisaab person whose current balance is non-zero, paired
 * with the existing inclusion row (if any) for this scenario. The UI uses
 * `currentBalance` to cap the rupee input and to default new rows to the
 * full balance.
 */
export async function listHisaabInclusionCandidates(
  scenarioId: string,
  userId: string,
): Promise<HisaabInclusionCandidate[]> {
  const db = getDatabase();
  // Balance formula mirrors hisaab.ts:getPersonsWithBalances exactly —
  // initial_balance + debits − (credits + settlements), excluding entries
  // whose linked expense is soft-deleted.
  const rows = await db.getAllAsync<{
    person_id: string;
    person_name: string;
    balance: number;
    inclusion_included: number | null;
    inclusion_amount: number | null;
    inclusion_sign: string | null;
    inclusion_pct: number | null;
    inclusion_created: string | null;
    inclusion_updated: string | null;
  }>(
    `SELECT
       hp.id as person_id,
       hp.name as person_name,
       COALESCE(hp.initial_balance, 0)
         + COALESCE(${hisaabDebitSumExpr("he")}, 0)
         - COALESCE(${hisaabCreditSumExpr("he")}, 0)
         as balance,
       shi.included as inclusion_included,
       shi.amount as inclusion_amount,
       shi.amount_sign as inclusion_sign,
       shi.pct as inclusion_pct,
       shi.created_at as inclusion_created,
       shi.updated_at as inclusion_updated
     FROM hisaab_persons hp
     LEFT JOIN hisaab_entries he ON hp.id = he.hisaab_person_id
       AND ${hisaabExcludeDeletedLinkSql("he")}
     LEFT JOIN simulation_hisaab_inclusions shi
       ON shi.person_id = hp.id AND shi.scenario_id = ?
     WHERE hp.owner_user_id = ? AND hp.is_active = 1
     GROUP BY hp.id
     ORDER BY ABS(
       COALESCE(hp.initial_balance, 0)
         + COALESCE(${hisaabDebitSumExpr("he")}, 0)
         - COALESCE(${hisaabCreditSumExpr("he")}, 0)
     ) DESC, hp.name ASC;`,
    scenarioId,
    userId,
  );

  return rows
    .filter((r) => Math.abs(r.balance) > 0.01 || r.inclusion_amount != null)
    .map<HisaabInclusionCandidate>((r) => ({
      personId: r.person_id,
      personName: r.person_name,
      currentBalance: Math.round(r.balance * 100) / 100,
      // amount is recomputed live from pct × the balance this same query just
      // computed (not the frozen shi.amount column) — so the sheet seeds its
      // rupee field from the current balance, same as listHisaabInclusions
      // does for the scenario overview. See migration 074.
      inclusion: r.inclusion_amount != null && r.inclusion_sign != null
        ? {
            scenario_id: scenarioId,
            person_id: r.person_id,
            included: r.inclusion_included ?? 1,
            amount: Math.round(Math.abs(r.balance) * ((r.inclusion_pct ?? 100) / 100) * 100) / 100,
            amount_sign: r.balance >= 0 ? "positive" : "negative",
            pct: r.inclusion_pct ?? 100,
            created_at: r.inclusion_created ?? "",
            updated_at: r.inclusion_updated ?? "",
          }
        : null,
    }));
}

/**
 * Fetch just the active (included=1) inclusions for a scenario, with
 * amount/amount_sign recomputed LIVE against each person's current hisaab
 * balance (pct × currentBalance) rather than the frozen values written at
 * save time — so a later change to the real ledger (a new hisaab entry, a
 * settlement) is reflected the next time the scenario is viewed, without the
 * user needing to reopen the inclusion sheet and re-save. See migration 074.
 */
export async function listHisaabInclusions(
  scenarioId: string,
): Promise<SimulationHisaabInclusion[]> {
  const db = getDatabase();
  const rows = await db.getAllAsync<{
    scenario_id: string;
    person_id: string;
    included: number;
    pct: number;
    created_at: string;
    updated_at: string;
    live_balance: number;
  }>(
    `SELECT
       shi.scenario_id, shi.person_id, shi.included, shi.pct,
       shi.created_at, shi.updated_at,
       COALESCE(hp.initial_balance, 0)
         + COALESCE(${hisaabDebitSumExpr("he")}, 0)
         - COALESCE(${hisaabCreditSumExpr("he")}, 0)
         as live_balance
     FROM simulation_hisaab_inclusions shi
     JOIN hisaab_persons hp ON hp.id = shi.person_id
     LEFT JOIN hisaab_entries he ON hp.id = he.hisaab_person_id
       AND ${hisaabExcludeDeletedLinkSql("he")}
     WHERE shi.scenario_id = ? AND shi.included = 1
     GROUP BY shi.person_id;`,
    scenarioId,
  );
  return rows.map((r) => {
    const amount = Math.round(Math.abs(r.live_balance) * (r.pct / 100) * 100) / 100;
    return {
      scenario_id: r.scenario_id,
      person_id: r.person_id,
      included: r.included,
      amount,
      amount_sign: r.live_balance >= 0 ? "positive" : "negative",
      pct: r.pct,
      created_at: r.created_at,
      updated_at: r.updated_at,
    };
  });
}

/**
 * Upsert an inclusion row. `pct` (0-100) is the source of truth — the share
 * of the person's balance to include; amount/amount_sign are written as a
 * same-instant snapshot (display only — listHisaabInclusions always
 * recomputes live from pct on read, see its docstring). If `pct` is 0 or
 * `included = false`, we keep the row but mark it inactive so the user's
 * last-entered value isn't lost when they toggle.
 */
export async function upsertHisaabInclusion(input: {
  scenarioId: string;
  personId: string;
  included: boolean;
  amount: number;
  sign: "positive" | "negative";
  pct: number;
}): Promise<void> {
  if (!Number.isFinite(input.amount) || input.amount < 0) {
    throw new Error("Inclusion amount must be a non-negative number");
  }
  if (input.sign !== "positive" && input.sign !== "negative") {
    throw new Error("sign must be 'positive' or 'negative'");
  }
  if (!Number.isFinite(input.pct) || input.pct < 0 || input.pct > 100) {
    throw new Error("pct must be between 0 and 100");
  }
  const db = getDatabase();
  const existing = await db.getFirstAsync<{ scenario_id: string }>(
    `SELECT scenario_id FROM simulation_hisaab_inclusions
     WHERE scenario_id = ? AND person_id = ?;`,
    input.scenarioId,
    input.personId,
  );
  if (existing) {
    await db.runAsync(
      `UPDATE simulation_hisaab_inclusions
       SET included = ?, amount = ?, amount_sign = ?, pct = ?, updated_at = datetime('now')
       WHERE scenario_id = ? AND person_id = ?;`,
      input.included ? 1 : 0,
      Math.round(input.amount * 100) / 100,
      input.sign,
      input.pct,
      input.scenarioId,
      input.personId,
    );
  } else {
    await db.runAsync(
      `INSERT INTO simulation_hisaab_inclusions
         (scenario_id, person_id, included, amount, amount_sign, pct)
       VALUES (?, ?, ?, ?, ?, ?);`,
      input.scenarioId,
      input.personId,
      input.included ? 1 : 0,
      Math.round(input.amount * 100) / 100,
      input.sign,
      input.pct,
    );
  }
  bumpDataVersion();
}

export async function removeHisaabInclusion(
  scenarioId: string,
  personId: string,
): Promise<void> {
  const db = getDatabase();
  await db.runAsync(
    `DELETE FROM simulation_hisaab_inclusions
     WHERE scenario_id = ? AND person_id = ?;`,
    scenarioId,
    personId,
  );
  bumpDataVersion();
}
