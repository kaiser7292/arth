import { rolledUpCategorySql } from "@/services/category-rollup";
import { parseAmountQuery } from "@/utils/amount-search";
import { getDatabase } from "@/database";
import type { Expense, ExpenseFilters, CategoryActual, MonthlyTotal } from "./expense-types";
import { NOT_SET } from "./expense-types";
import { amountPartsSql, effectiveAmountSql } from "./expense-effective-amount";
import { creditKindsMatching } from "@/services/expense-types";
import { isoDate } from "@/utils/local-date";

/**
 * v17.0.0 / v17.4.0: SQL fragment to exclude expenses that are linked to an
 * investment bucket OR a loan payment. Both types are NOT discretionary
 * spending — they belong in their respective buckets/loans, not in the
 * budget or spending insights.
 *
 * Safe for all builds: migrations run before any consumer query.
 * Safe for flag-off: when the linking UI is gated off, no link rows exist,
 * so the NOT EXISTS clauses always pass.
 */
const NOT_INVESTMENT_LINKED = `
  AND NOT EXISTS (
    SELECT 1 FROM expense_investment_links l
    WHERE l.expense_id = expenses.id
  ) AND COALESCE(expenses.money_event, '') NOT IN ('fd_open', 'sip', 'investment', 'self_transfer')
  AND NOT EXISTS (
    SELECT 1 FROM expense_loan_links ll
    WHERE ll.expense_id = expenses.id
  )
`;

const NOT_RECLASSIFIED = "(reclassified_as_transfer IS NULL OR reclassified_as_transfer = 0)";

/** A debit saved as a transfer whose money went into a demat account: an investment, not a move. */
const INTO_DEMAT = `(expenses.nature = 'realized' AND COALESCE(expenses.reclassified_as_transfer, 0) = 1 AND EXISTS (
  SELECT 1 FROM account_transfers t JOIN financial_accounts fa ON fa.id = t.to_account_id
   WHERE (t.id = expenses.linked_transfer_id OR t.linked_expense_id = expenses.id)
     AND t.deleted_at IS NULL AND fa.account_type = 'demat'))`;

/**
 * Get expenses for a user within a date range, ordered by date descending.
 */
export async function getExpenses(
  userId: string,
  startDate?: string,
  endDate?: string,
): Promise<Expense[]> {
  const db = getDatabase();

  if (startDate && endDate) {
    return db.getAllAsync<Expense>(
      `SELECT * FROM expenses
       WHERE user_id = ? AND status != 'rejected' AND nature = 'realized' AND deleted_at IS NULL AND ${NOT_RECLASSIFIED} AND date >= ? AND date <= ?
       ORDER BY date DESC, created_at DESC;`,
      userId,
      startDate,
      endDate,
    );
  }

  return db.getAllAsync<Expense>(
    `SELECT * FROM expenses
     WHERE user_id = ? AND status != 'rejected' AND nature = 'realized' AND deleted_at IS NULL AND ${NOT_RECLASSIFIED}
     ORDER BY date DESC, created_at DESC;`,
    userId,
  );
}

/**
 * Get a single expense by ID.
 */
export async function getExpenseById(id: string): Promise<Expense | null> {
  const db = getDatabase();
  return db.getFirstAsync<Expense>(
    "SELECT * FROM expenses WHERE id = ?;",
    id,
  );
}

/**
 * Batch-load a specific set of expenses by ID. Missing or soft-deleted rows are
 * silently dropped. Results are ordered by date desc, created_at desc to match
 * the list-view ordering elsewhere.
 */
export async function getExpensesByIds(ids: string[]): Promise<Expense[]> {
  if (ids.length === 0) return [];
  const db = getDatabase();
  const placeholders = ids.map(() => "?").join(",");
  return db.getAllAsync<Expense>(
    `SELECT * FROM expenses
     WHERE id IN (${placeholders}) AND deleted_at IS NULL
     ORDER BY date DESC, created_at DESC;`,
    ...ids,
  );
}

/**
 * WHERE conditions for the Transactions filters, shared by the list (getExpensesPaginated) and its
 * total (getFilteredExpenseSummary) so the two can never count different rows.
 *
 * Each multi-select list may include NOT_SET, meaning "has no value": no category, no payment mode,
 * no account, no tags, no merchant. Combined with real ids it widens the match (OR), like picking
 * one more option.
 */
/** `category_id` is the category or one of its sub-categories. Takes the category id twice. */
const IN_CATEGORY_SQL = "(category_id = ? OR category_id IN (SELECT id FROM categories WHERE parent_id = ?))";

function buildFilterConditions(userId: string, filters: ExpenseFilters): { conditions: string[]; params: (string | number)[] } {
  const nature = filters.nature ?? "realized";
  const conditions: string[] = ["user_id = ?", "deleted_at IS NULL"];
  const params: (string | number)[] = [userId];

  /** `col IN (ids)`, OR-ed with `none` when NOT_SET was picked. `uses`: how often inSql uses the ids. */
  const inOrNone = (values: string[] | undefined, inSql: (placeholders: string) => string, none: string, uses = 1) => {
    if (!values || values.length === 0) return;
    const real = values.filter((v) => v !== NOT_SET);
    const parts: string[] = [];
    if (real.length > 0) {
      parts.push(inSql(real.map(() => "?").join(",")));
      for (let i = 0; i < uses; i++) params.push(...real);
    }
    if (real.length !== values.length) parts.push(none);
    conditions.push(parts.length === 1 ? parts[0] : `(${parts.join(" OR ")})`);
  };

  if (nature === "all") {
    conditions.push("nature IN ('realized', 'credit')");
  } else {
    conditions.push("nature = ?");
    params.push(nature);
  }
  conditions.push(filters.withInvestmentTransfers && filters.segment !== "spend" ? `(${NOT_RECLASSIFIED} OR ${INTO_DEMAT})` : NOT_RECLASSIFIED);

  if (filters.status) {
    conditions.push("status = ?");
    params.push(filters.status);
  } else {
    conditions.push("status != 'rejected'");
  }

  if (filters.startDate) {
    conditions.push("date >= ?");
    params.push(filters.startDate);
  }
  if (filters.endDate) {
    conditions.push("date <= ?");
    params.push(filters.endDate);
  }
  // A category includes its sub-categories (095): filtering on Food shows Food › Groceries too.
  inOrNone(
    filters.categoryIds,
    (ph) => `(category_id IN (${ph}) OR category_id IN (SELECT id FROM categories WHERE parent_id IN (${ph})))`,
    "category_id IS NULL",
    2,
  );
  inOrNone(filters.creditKinds, (ph) => `COALESCE(credit_kind, 'other') IN (${ph})`, "credit_kind IS NULL");
  inOrNone(filters.paymentModeIds, (ph) => `payment_mode_id IN (${ph})`, "payment_mode_id IS NULL");
  inOrNone(filters.accountIds, (ph) => `account_id IN (${ph})`, "account_id IS NULL");
  inOrNone(
    filters.tagIds,
    (ph) => `id IN (SELECT expense_id FROM expense_tags WHERE tag_id IN (${ph}))`,
    "id NOT IN (SELECT expense_id FROM expense_tags)",
  );
  if (filters.search) {
    const range = parseAmountQuery(filters.search);
    if (range) {
      // A number can be a name too ("Store 99"). A split shows its full amount, so match that as well.
      conditions.push("(description LIKE ? OR merchant_name LIKE ? OR amount BETWEEN ? AND ? OR split_original_amount BETWEEN ? AND ?)");
      params.push(`%${filters.search}%`, `%${filters.search}%`, range.min, range.max, range.min, range.max);
    } else {
      const kinds = creditKindsMatching(filters.search);
      const byType = kinds.length > 0 ? ` OR credit_kind IN (${kinds.map(() => "?").join(",")})` : "";
      conditions.push(`(description LIKE ? OR merchant_name LIKE ?${byType})`);
      params.push(`%${filters.search}%`, `%${filters.search}%`, ...kinds);
    }
  }
  if (filters.expenseIds && filters.expenseIds.length > 0) {
    const placeholders = filters.expenseIds.map(() => "?").join(",");
    conditions.push(`id IN (${placeholders})`);
    params.push(...filters.expenseIds);
  }
  if (filters.refundedStatus) {
    const refundedSub = `id IN (SELECT refund_of_expense_id FROM expenses WHERE refund_of_expense_id IS NOT NULL AND nature = 'credit' AND deleted_at IS NULL)`;
    conditions.push(filters.refundedStatus === "refunded" ? refundedSub : `NOT (${refundedSub})`);
  }
  if (filters.avoidability === "unclassified") {
    conditions.push("is_right_spend IS NULL");
  } else if (filters.avoidability) {
    conditions.push("is_right_spend = ?");
    params.push(filters.avoidability === "unavoidable" ? 1 : 0);
  }
  if (filters.minAmount != null || filters.maxAmount != null) {
    // Your share or the whole bill must fall inside the range; each is checked against both ends.
    const inRange = (col: string) => {
      const parts: string[] = [];
      if (filters.minAmount != null) {
        parts.push(`${col} >= ?`);
        params.push(filters.minAmount);
      }
      if (filters.maxAmount != null) {
        parts.push(`${col} <= ?`);
        params.push(filters.maxAmount);
      }
      return parts.join(" AND ");
    };
    const own = inRange("amount");
    const whole = inRange("split_original_amount");
    conditions.push(`((${own}) OR (split_original_amount IS NOT NULL AND ${whole}))`);
  }
  inOrNone(filters.merchantNames, (ph) => `merchant_name IN (${ph})`, "(merchant_name IS NULL OR TRIM(merchant_name) = '')");
  if (filters.ruleIds && filters.ruleIds.length > 0) {
    const inPlaceholders = filters.ruleIds.map(() => "?").join(",");
    const likeParts = filters.ruleIds.map(() => `applied_rule_ids LIKE ?`).join(" OR ");
    conditions.push(`(applied_rule_id IN (${inPlaceholders}) OR ${likeParts})`);
    params.push(...filters.ruleIds);
    params.push(...filters.ruleIds.map((id) => `%"${id}"%`));
  }
  if (filters.segment === "spend") {
    conditions.push(`NOT EXISTS (SELECT 1 FROM expense_loan_links ll WHERE ll.expense_id = expenses.id)`);
    conditions.push(`NOT EXISTS (SELECT 1 FROM expense_investment_links il WHERE il.expense_id = expenses.id) AND COALESCE(expenses.money_event, '') NOT IN ('fd_open', 'sip', 'investment', 'self_transfer')`);
  } else if (filters.segment === "committed") {
    conditions.push(`(EXISTS (SELECT 1 FROM expense_loan_links ll WHERE ll.expense_id = expenses.id) OR EXISTS (SELECT 1 FROM expense_investment_links il WHERE il.expense_id = expenses.id) OR COALESCE(expenses.money_event, '') IN ('fd_open', 'sip', 'investment', 'self_transfer'))`);
  }
  return { conditions, params };
}

/**
 * Get paginated expenses with optional filters and search.
 */
export async function getExpensesPaginated(
  userId: string,
  filters: ExpenseFilters = {},
  limit = 50,
  offset = 0,
): Promise<Expense[]> {
  const db = getDatabase();

  const nature = filters.nature ?? "realized";
  const { conditions, params } = buildFilterConditions(userId, filters);

  params.push(limit, offset);

  const orderBy = {
    date_desc: "date DESC, created_at DESC",
    date_asc: "date ASC, created_at ASC",
    amount_desc: "amount DESC, date DESC",
    amount_asc: "amount ASC, date DESC",
    name_asc: "COALESCE(merchant_name, description) ASC NULLS LAST, date DESC",
  }[filters.sortBy ?? "date_desc"] ?? "date DESC, created_at DESC";

  // Explicit projection (list view only needs these fields) — reduces row size ~3x vs SELECT *.
  return db.getAllAsync<Expense>(
    `SELECT
       id, user_id, amount, currency, description, merchant_name,
       category_id, payment_mode_id, account_id,
       date, transaction_time, due_date, is_right_spend,
       source, status, nature, credit_kind,
       split_original_amount, split_person_id, split_pct, split_hisaab_entry_id, split_mode,
       money_event, purchase_group_id,
       EXISTS (SELECT 1 FROM expense_loan_links ll WHERE ll.expense_id = expenses.id) AS is_loan_payment,
       (EXISTS (SELECT 1 FROM expense_investment_links il WHERE il.expense_id = expenses.id)${filters.withInvestmentTransfers ? ` OR ${INTO_DEMAT}` : ""}) AS is_investment,
       deleted_at, created_at
     FROM expenses
     WHERE ${conditions.join(" AND ")}
     ORDER BY ${orderBy}
     LIMIT ? OFFSET ?;`,
    ...params,
  );
}

/**
 * How many rows getExpensesPaginated would return with no limit. For the filter sheet's
 * "Show 24 transactions" button, so the count always matches the list it opens.
 */
export async function countFilteredExpenses(userId: string, filters: ExpenseFilters = {}): Promise<number> {
  const db = getDatabase();
  const { conditions, params } = buildFilterConditions(userId, filters);
  const row = await db.getFirstAsync<{ n: number }>(
    `SELECT COUNT(*) as n FROM expenses WHERE ${conditions.join(" AND ")};`,
    ...params,
  );
  return row?.n ?? 0;
}

export interface FilteredSummaryGroup {
  key: string | null;
  total: number;
  count: number;
}

/** How the total gets from what was paid to what counts (expenses only, not credits). */
export interface SummaryBreakdown {
  /** What was paid - the whole bill when split. */
  gross: number;
  /** The part of split bills other people owe. */
  othersShare: number;
  /** Refunds, your share of them. */
  refunds: number;
}

export interface FilteredSummary {
  total: number;
  count: number;
  /** Set for expense (realized) summaries; gross − othersShare − refunds = total. */
  breakdown?: SummaryBreakdown;
  groupBy: "category" | "account" | "payment_mode" | "merchant" | "type";
  groups: FilteredSummaryGroup[];
}

/**
 * Get total + groupBy breakdown for the same filters used in getExpensesPaginated.
 * Used by the filtered summary card on list screens.
 */
export async function getFilteredExpenseSummary(
  userId: string,
  filters: ExpenseFilters = {},
  groupBy: "category" | "account" | "payment_mode" | "merchant" | "type" = "category",
): Promise<FilteredSummary> {
  const db = getDatabase();

  const nature = filters.nature ?? "realized";
  const { conditions, params } = buildFilterConditions(userId, filters);

  const where = conditions.join(" AND ");

  // For realized expenses: subtract linked refund credits so a refunded
  // expense stops inflating the "filtered total". Credit-nature queries are
  // not passed through this helper — refunds are themselves credits.
  const useEffective = nature !== "credit" && nature !== "all";
  const amountExpr = useEffective ? `SUM(${effectiveAmountSql("expenses")})` : "COALESCE(SUM(amount), 0)";

  const parts = amountPartsSql("expenses");
  const totalRow = await db.getFirstAsync<{
    total: number | null;
    count: number;
    gross: number | null;
    othersShare: number | null;
    refunds: number | null;
  }>(
    `SELECT COALESCE(${amountExpr}, 0) as total, COUNT(*) as count,
            COALESCE(SUM(${parts.gross}), 0) as gross,
            COALESCE(SUM(${parts.othersShare}), 0) as othersShare,
            COALESCE(SUM(${parts.myRefund}), 0) as refunds
       FROM expenses WHERE ${where};`,
    ...params,
  );

  const groupColumn =
    groupBy === "category"
      ? "category_id"
      : groupBy === "account"
        ? "account_id"
        : groupBy === "merchant"
          ? "merchant_name"
          : groupBy === "type"
            ? "COALESCE(credit_kind, 'other')"
            : "payment_mode_id";

  const groupRows = await db.getAllAsync<{ key: string | null; total: number | null; count: number }>(
    `SELECT ${groupColumn} as key, COALESCE(${amountExpr}, 0) as total, COUNT(*) as count
     FROM expenses
     WHERE ${where}
     GROUP BY ${groupColumn}
     ORDER BY total DESC;`,
    ...params,
  );

  return {
    total: totalRow?.total ?? 0,
    count: totalRow?.count ?? 0,
    breakdown: useEffective
      ? { gross: totalRow?.gross ?? 0, othersShare: totalRow?.othersShare ?? 0, refunds: totalRow?.refunds ?? 0 }
      : undefined,
    groupBy,
    groups: groupRows.map((r) => ({ key: r.key, total: r.total ?? 0, count: r.count })),
  };
}

/** One month of a filtered list: what went out, what came in, and how many rows. */
export interface FilteredMonthTotal {
  /** "YYYY-MM" */
  month: string;
  spent: number;
  received: number;
  count: number;
}

/**
 * Per-month totals for the same filters as getExpensesPaginated, for the month headings in the
 * Transactions list. The list loads in pages, so a month can be half-loaded: its heading must come
 * from here, not from adding up the rows on screen.
 *
 * Spends are counted the way the list's day totals count them: after refunds on a spending list,
 * as paid on All (where refunds are their own credit rows, so taking them off too would count them
 * twice).
 */
export async function getFilteredMonthTotals(
  userId: string,
  filters: ExpenseFilters = {},
): Promise<Map<string, FilteredMonthTotal>> {
  const db = getDatabase();
  const nature = filters.nature ?? "realized";
  const { conditions, params } = buildFilterConditions(userId, filters);
  const spendExpr = nature === "all" ? "expenses.amount" : effectiveAmountSql("expenses");
  const rows = await db.getAllAsync<{ month: string; spent: number | null; received: number | null; count: number }>(
    `SELECT SUBSTR(date, 1, 7) as month,
            SUM(CASE WHEN nature = 'credit' THEN 0 ELSE ${spendExpr} END) as spent,
            SUM(CASE WHEN nature = 'credit' THEN amount ELSE 0 END) as received,
            COUNT(*) as count
       FROM expenses
      WHERE ${conditions.join(" AND ")}
      GROUP BY SUBSTR(date, 1, 7);`,
    ...params,
  );
  const out = new Map<string, FilteredMonthTotal>();
  for (const r of rows) out.set(r.month, { month: r.month, spent: r.spent ?? 0, received: r.received ?? 0, count: r.count });
  return out;
}

/** What the Transactions drawers can be: by day, month or year, or one per category, merchant, account or payment mode. */
export type DrawerGroupBy = "date" | "month" | "year" | "category" | "merchant" | "account" | "payment_mode";

/**
 * The SQL for a row's drawer key. Must match drawerKeyOf in app/(tabs)/expenses.tsx: a credit's
 * "category" is its type ("type:<kind>"); a sub-category counts in its parent's drawer (095); a
 * row with no value gets "__none__" (NOT_SET), which the filters understand.
 */
function drawerKeySql(by: DrawerGroupBy): string {
  switch (by) {
    case "date":
      return "SUBSTR(date, 1, 10)";
    case "month":
      return "SUBSTR(date, 1, 7)";
    case "year":
      return "SUBSTR(date, 1, 4)";
    case "category":
      return `CASE WHEN nature = 'credit' THEN 'type:' || COALESCE(credit_kind, 'other')
                   ELSE COALESCE(${rolledUpCategorySql("expenses.category_id")}, '__none__') END`;
    case "merchant":
      return "COALESCE(NULLIF(TRIM(merchant_name), ''), '__none__')";
    case "account":
      return "COALESCE(account_id, '__none__')";
    case "payment_mode":
      return "COALESCE(payment_mode_id, '__none__')";
  }
}

/**
 * Per-drawer totals for the same filters as getExpensesPaginated: what went out, what came in and
 * how many rows, keyed as drawerKeySql. The list loads a drawer's rows only when it's opened, so a
 * drawer's chips must come from here, not from adding up the rows on screen.
 */
export async function getFilteredGroupTotals(
  userId: string,
  filters: ExpenseFilters = {},
  by: DrawerGroupBy,
): Promise<Map<string, FilteredMonthTotal>> {
  const db = getDatabase();
  const nature = filters.nature ?? "realized";
  const { conditions, params } = buildFilterConditions(userId, filters);
  const spendExpr = nature === "all" ? "expenses.amount" : effectiveAmountSql("expenses");
  const key = drawerKeySql(by);
  const rows = await db.getAllAsync<{ month: string; spent: number | null; received: number | null; count: number }>(
    `SELECT ${key} as month,
            SUM(CASE WHEN nature = 'credit' THEN 0 ELSE ${spendExpr} END) as spent,
            SUM(CASE WHEN nature = 'credit' THEN amount ELSE 0 END) as received,
            COUNT(*) as count
       FROM expenses
      WHERE ${conditions.join(" AND ")}
      GROUP BY ${key};`,
    ...params,
  );
  const out = new Map<string, FilteredMonthTotal>();
  for (const r of rows) out.set(r.month, { month: r.month, spent: r.spent ?? 0, received: r.received ?? 0, count: r.count });
  return out;
}

/**
 * Get total spending for the previous period of the same length as [startDate, endDate].
 * Used to compute MoM / period-over-period trend deltas for the filter summary card.
 * Returns null if filters lack a start+end (no meaningful "previous period").
 */
export async function getPreviousPeriodTotal(
  userId: string,
  filters: ExpenseFilters,
): Promise<number | null> {
  if (!filters.startDate || !filters.endDate) return null;

  const startMs = new Date(filters.startDate + "T00:00:00").getTime();
  const endMs = new Date(filters.endDate + "T00:00:00").getTime();
  const lengthMs = endMs - startMs;
  if (lengthMs <= 0) return null;

  const prevEndMs = startMs - 24 * 60 * 60 * 1000; // one day before current start
  const prevStartMs = prevEndMs - lengthMs;
  const toIso = (ms: number) => isoDate(new Date(ms));

  const prevFilters: ExpenseFilters = {
    ...filters,
    startDate: toIso(prevStartMs),
    endDate: toIso(prevEndMs),
  };

  const summary = await getFilteredExpenseSummary(userId, prevFilters, "category");
  return summary.total;
}

/**
 * Get total spending for a user in a date range.
 */
export async function getExpenseTotal(
  userId: string,
  startDate: string,
  endDate: string,
): Promise<number> {
  const db = getDatabase();
  const row = await db.getFirstAsync<{ total: number | null }>(
    `SELECT SUM(${effectiveAmountSql("expenses")}) as total FROM expenses
     WHERE user_id = ? AND status = 'approved' AND nature = 'realized' AND deleted_at IS NULL AND ${NOT_RECLASSIFIED} AND date >= ? AND date <= ?
     ${NOT_INVESTMENT_LINKED};`,
    userId,
    startDate,
    endDate,
  );
  return row?.total ?? 0;
}

/**
 * Get monthly expense totals (keyed by 'YYYY-MM') across a date range in a
 * single query. Replaces per-month getExpenseTotal calls — critical for the
 * budget rolling-surplus loop which used to fire 2×N queries (one budget
 * fetch + one total) for N months since FY start.
 */
export async function getMonthlyExpenseTotals(
  userId: string,
  startDate: string,
  endDate: string,
): Promise<Map<string, number>> {
  const db = getDatabase();
  const rows = await db.getAllAsync<{ month: string; total: number | null }>(
    `SELECT SUBSTR(date, 1, 7) as month, SUM(${effectiveAmountSql("expenses")}) as total
     FROM expenses
     WHERE user_id = ? AND status = 'approved' AND nature = 'realized' AND deleted_at IS NULL
       AND ${NOT_RECLASSIFIED} AND date >= ? AND date <= ?
       ${NOT_INVESTMENT_LINKED}
     GROUP BY SUBSTR(date, 1, 7);`,
    userId,
    startDate,
    endDate,
  );
  const out = new Map<string, number>();
  for (const r of rows) out.set(r.month, r.total ?? 0);
  return out;
}

/**
 * Get total spending per category for a user in a date range.
 */
export async function getExpenseTotalsByCategory(
  userId: string,
  startDate: string,
  endDate: string,
): Promise<CategoryActual[]> {
  const db = getDatabase();
  return db.getAllAsync<CategoryActual>(
    // Sub-categories count toward their parent (095), the way budgets are set.
    `SELECT ${rolledUpCategorySql("expenses.category_id")} as category_id, SUM(${effectiveAmountSql("expenses")}) as total FROM expenses
     WHERE user_id = ? AND status = 'approved' AND nature = 'realized' AND deleted_at IS NULL AND ${NOT_RECLASSIFIED} AND date >= ? AND date <= ? AND category_id IS NOT NULL
     ${NOT_INVESTMENT_LINKED}
     GROUP BY ${rolledUpCategorySql("expenses.category_id")};`,
    userId,
    startDate,
    endDate,
  );
}

/**
 * Get IDs of approved realized expenses for a single category in a date range.
 * Used by budget-vs-actual drill-down to feed the filtered transactions screen.
 */
export async function getExpenseIdsByCategory(
  userId: string,
  categoryId: string,
  startDate: string,
  endDate: string,
): Promise<string[]> {
  const db = getDatabase();
  const rows = await db.getAllAsync<{ id: string }>(
    `SELECT id FROM expenses
     WHERE user_id = ? AND ${IN_CATEGORY_SQL} AND status = 'approved'
       AND nature = 'realized' AND deleted_at IS NULL AND ${NOT_RECLASSIFIED}
       AND date >= ? AND date <= ?
     ${NOT_INVESTMENT_LINKED}
     ORDER BY date DESC;`,
    userId, categoryId, categoryId, startDate, endDate,
  );
  return rows.map((r) => r.id);
}

/**
 * Get expense totals grouped by (category_id, is_right_spend).
 * This allows the same category to appear in both unavoidable and discretionary buckets.
 */
export interface CategoryClassificationActual {
  /** null = expenses with no category. */
  category_id: string | null;
  is_unavoidable: number; // 1 = unavoidable, 0 = discretionary, -1 = not classified yet
  total: number;
}

export async function getExpenseTotalsByCategoryAndClassification(
  userId: string,
  startDate: string,
  endDate: string,
): Promise<CategoryClassificationActual[]> {
  const db = getDatabase();
  // v15.2.1 fix: previously grouped by COALESCE(is_right_spend, 1) which
  // silently bucketed NULL (uncategorized-for-classification) expenses as
  // "unavoidable", inflating the unavoidable % on the spending-split screen
  // vs the monthly summary. Now: treat NULL as its own third group
  // (0/1/NULL → discretionary/unavoidable/not classified). Expenses with no
  // category are included (category_id NULL) so the groups add up to
  // getSpendClassificationTotals for the same month.
  return db.getAllAsync<CategoryClassificationActual>(
    `SELECT category_id,
            CASE
              WHEN is_right_spend = 1 THEN 1
              WHEN is_right_spend = 0 THEN 0
              ELSE -1
            END as is_unavoidable,
            SUM(${effectiveAmountSql("expenses")}) as total
     FROM expenses
     WHERE user_id = ? AND status = 'approved' AND nature = 'realized'
       AND deleted_at IS NULL AND ${NOT_RECLASSIFIED} AND date >= ? AND date <= ?
       AND NOT EXISTS (SELECT 1 FROM expense_investment_links il WHERE il.expense_id = expenses.id) AND COALESCE(expenses.money_event, '') NOT IN ('fd_open', 'sip', 'investment', 'self_transfer')
       AND NOT EXISTS (SELECT 1 FROM expense_loan_links ll WHERE ll.expense_id = expenses.id)
     GROUP BY category_id, is_unavoidable;`,
    userId,
    startDate,
    endDate,
  );
}

/**
 * Get monthly spending totals for a category over the last N months.
 * Returns array sorted oldest to newest.
 */
export async function getCategoryMonthlyTrend(
  userId: string,
  categoryId: string,
  months: number = 6,
  referenceMonth?: string,
): Promise<MonthlyTotal[]> {
  const db = getDatabase();

  // Use reference month if provided (format: "YYYY-MM"), otherwise current month
  const now = referenceMonth
    ? new Date(Number(referenceMonth.split("-")[0]), Number(referenceMonth.split("-")[1]) - 1, 1)
    : new Date();
  const earliest = new Date(now.getFullYear(), now.getMonth() - months + 1, 1);
  const startDate = `${earliest.getFullYear()}-${String(earliest.getMonth() + 1).padStart(2, "0")}-01`;
  const lastDay = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const endDate = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`;

  // Single query with GROUP BY month instead of N separate queries
  const rows = await db.getAllAsync<{ month: string; total: number | null }>(
    `SELECT strftime('%Y-%m', date) as month, SUM(${effectiveAmountSql("expenses")}) as total
     FROM expenses
     WHERE user_id = ? AND status = 'approved' AND nature = 'realized'
       AND deleted_at IS NULL AND ${NOT_RECLASSIFIED} AND ${IN_CATEGORY_SQL} AND date >= ? AND date <= ?
       ${NOT_INVESTMENT_LINKED}
     GROUP BY strftime('%Y-%m', date)
     ORDER BY month;`,
    userId,
    categoryId,
    categoryId,
    startDate,
    endDate,
  );

  // Build result array with zero-fill for months with no spending
  const rowMap = new Map(rows.map((r) => [r.month, r.total ?? 0]));
  const results: MonthlyTotal[] = [];
  for (let i = months - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const month = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    results.push({ month, total: rowMap.get(month) ?? 0 });
  }

  return results;
}

/** One shop's share of a category's month (see getCategoryMonthBreakdown). */
export interface CategoryMonthGroup {
  label: string;
  amount: number;
  count: number;
  /** Of the month's total, rounded. */
  percentage: number;
  expenseIds: string[];
}

/**
 * One month of a category (with its sub-categories), by merchant, largest first. Same rules as
 * getCategoryMonthlyTrend, so `total` is that month's bar.
 */
export async function getCategoryMonthBreakdown(
  userId: string,
  categoryId: string,
  month: string,
): Promise<{ groups: CategoryMonthGroup[]; total: number; count: number }> {
  const db = getDatabase();
  const [y, m] = month.split("-").map(Number);
  const startDate = `${month}-01`;
  const endDate = `${month}-${String(new Date(y, m, 0).getDate()).padStart(2, "0")}`;
  const rows = await db.getAllAsync<{ label: string; total: number | null; count: number; ids: string | null }>(
    `SELECT COALESCE(NULLIF(TRIM(merchant_name), ''), 'Unknown') AS label,
            SUM(${effectiveAmountSql("expenses")}) AS total, COUNT(*) AS count, GROUP_CONCAT(id) AS ids
     FROM expenses
     WHERE user_id = ? AND status = 'approved' AND nature = 'realized'
       AND deleted_at IS NULL AND ${NOT_RECLASSIFIED} AND ${IN_CATEGORY_SQL} AND date >= ? AND date <= ?
       ${NOT_INVESTMENT_LINKED}
     GROUP BY label
     ORDER BY total DESC;`,
    userId,
    categoryId,
    categoryId,
    startDate,
    endDate,
  );
  const total = rows.reduce((s, r) => s + (r.total ?? 0), 0);
  const round2 = (n: number) => Math.round(n * 100) / 100;
  return {
    groups: rows.map((r) => ({
      label: r.label,
      amount: round2(r.total ?? 0),
      count: r.count,
      percentage: total > 0 ? Math.round(((r.total ?? 0) / total) * 100) : 0,
      expenseIds: r.ids ? r.ids.split(",") : [],
    })),
    total: round2(total),
    count: rows.reduce((s, r) => s + r.count, 0),
  };
}

/**
 * Get total "right spend" amount for a user in a date range.
 */
export async function getRightSpendTotal(
  userId: string,
  startDate: string,
  endDate: string,
): Promise<number> {
  const db = getDatabase();
  const row = await db.getFirstAsync<{ total: number | null }>(
    `SELECT SUM(${effectiveAmountSql("expenses")}) as total FROM expenses
     WHERE user_id = ? AND status = 'approved' AND nature = 'realized' AND deleted_at IS NULL AND ${NOT_RECLASSIFIED} AND is_right_spend = 1 AND date >= ? AND date <= ? ${NOT_INVESTMENT_LINKED};`,
    userId,
    startDate,
    endDate,
  );
  return row?.total ?? 0;
}

/**
 * Get top N categories by spending in a date range.
 */
export async function getTopCategoriesBySpending(
  userId: string,
  startDate: string,
  endDate: string,
  limit: number = 5,
): Promise<CategoryActual[]> {
  const db = getDatabase();
  return db.getAllAsync<CategoryActual>(
    `SELECT category_id, SUM(${effectiveAmountSql("expenses")}) as total FROM expenses
     WHERE user_id = ? AND status = 'approved' AND nature = 'realized' AND deleted_at IS NULL AND ${NOT_RECLASSIFIED} AND date >= ? AND date <= ? AND category_id IS NOT NULL
     ${NOT_INVESTMENT_LINKED}
     GROUP BY category_id
     ORDER BY total DESC
     LIMIT ?;`,
    userId,
    startDate,
    endDate,
    limit,
  );
}

/**
 * Get transaction count for a user in a date range.
 */
export async function getExpenseCount(
  userId: string,
  startDate: string,
  endDate: string,
): Promise<number> {
  const db = getDatabase();
  const row = await db.getFirstAsync<{ count: number }>(
    `SELECT COUNT(*) as count FROM expenses
     WHERE user_id = ? AND status = 'approved' AND nature = 'realized' AND deleted_at IS NULL AND ${NOT_RECLASSIFIED} AND date >= ? AND date <= ?
     ${NOT_INVESTMENT_LINKED};`,
    userId,
    startDate,
    endDate,
  );
  return row?.count ?? 0;
}

/**
 * Get uncategorized total for a user in a date range.
 */
export async function getUncategorizedTotal(
  userId: string,
  startDate: string,
  endDate: string,
): Promise<number> {
  const db = getDatabase();
  const row = await db.getFirstAsync<{ total: number | null }>(
    `SELECT SUM(${effectiveAmountSql("expenses")}) as total FROM expenses
     WHERE user_id = ? AND status = 'approved' AND nature = 'realized' AND deleted_at IS NULL AND ${NOT_RECLASSIFIED} AND date >= ? AND date <= ? AND category_id IS NULL
     ${NOT_INVESTMENT_LINKED};`,
    userId,
    startDate,
    endDate,
  );
  return row?.total ?? 0;
}

/**
 * Get uncategorized expense count for a user.
 */
export async function getUncategorizedCount(
  userId: string,
): Promise<number> {
  const db = getDatabase();
  const row = await db.getFirstAsync<{ count: number }>(
    `SELECT COUNT(*) as count FROM expenses
     WHERE user_id = ? AND status = 'approved' AND nature = 'realized' AND deleted_at IS NULL AND ${NOT_RECLASSIFIED} AND category_id IS NULL;`,
    userId,
  );
  return row?.count ?? 0;
}

/**
 * Get all uncategorized expenses for a user, ordered by newest first.
 */
export async function getUncategorizedExpenses(
  userId: string,
): Promise<Expense[]> {
  const db = getDatabase();
  return db.getAllAsync<Expense>(
    `SELECT * FROM expenses
     WHERE user_id = ? AND status = 'approved' AND nature = 'realized' AND deleted_at IS NULL AND ${NOT_RECLASSIFIED} AND category_id IS NULL
     ORDER BY date DESC;`,
    userId,
  );
}

/**
 * Get all expenses pending review, ordered by newest first.
 * Includes both realized and forecast items from SMS/email auto-detection.
 */
export async function getPendingExpensesForReview(
  userId: string,
): Promise<Expense[]> {
  const db = getDatabase();
  return db.getAllAsync<Expense>(
    `SELECT * FROM expenses
     WHERE user_id = ? AND status = 'pending_review' AND deleted_at IS NULL
       AND ${NOT_RECLASSIFIED}
     ORDER BY created_at DESC;`,
    userId,
  );
}

/**
 * Get the count of expenses pending review.
 */
export async function getPendingExpenseCount(
  userId: string,
): Promise<number> {
  const db = getDatabase();
  const row = await db.getFirstAsync<{ count: number }>(
    `SELECT COUNT(*) as count FROM expenses
     WHERE user_id = ? AND status = 'pending_review' AND nature IN ('realized', 'credit') AND deleted_at IS NULL
       AND ${NOT_RECLASSIFIED};`,
    userId,
  );
  return row?.count ?? 0;
}
