/**
 * Expense Edit History — v17.5.38
 *
 * Records field-level changes when an expense is updated. Each edit creates
 * one row per changed field.
 */

import { getDatabase } from "@/database";

function generateId(): string {
  return `eh_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Record field-level edits. Called from updateExpense / bulkUpdateExpenses.
 * @param expenseId The expense that was edited
 * @param changes Map of field_name → { old, new } values
 */
export async function recordEdits(
  expenseId: string,
  changes: Record<string, { old: string | null; new: string | null }>,
): Promise<void> {
  const db = getDatabase();
  const entries = Object.entries(changes);
  if (entries.length === 0) return;

  for (const [field, { old: oldVal, new: newVal }] of entries) {
    if (oldVal === newVal) continue;
    await db.runAsync(
      `INSERT INTO expense_edit_history (id, expense_id, field_name, old_value, new_value)
       VALUES (?, ?, ?, ?, ?);`,
      generateId(), expenseId, field, oldVal, newVal,
    );
  }
}

