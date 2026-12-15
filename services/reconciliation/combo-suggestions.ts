import { settingsStorage } from "@/services/storage";
import type { StmtRowHint } from "@/services/ai/tasks/statement-rows";
import { matchLinesToEntries, signedLine, type EntryRef } from "./match-groups";
import type { ReconciliationItemEnriched } from "./reconciliation-crud";
import { comboKey, suggestCombos, type ComboSuggestion } from "./statement-matcher";

/**
 * "These add up to this line": the Missing tab's suggestions, worked out on each load from the
 * session's Missing lines and Extra entries (nothing is stored but the owner's "Not it").
 */

const DISMISSED_KEY = "recon_dismissed_combos";
const DISMISSED_MAX = 300;

function dismissed(): Set<string> {
  try {
    const raw = settingsStorage.getString(DISMISSED_KEY);
    return new Set(raw ? (JSON.parse(raw) as string[]) : []);
  } catch {
    return new Set();
  }
}

export function dismissCombo(s: ComboSuggestion): void {
  const list = [...dismissed(), comboKey(s)].slice(-DISMISSED_MAX);
  settingsStorage.set(DISMISSED_KEY, JSON.stringify(list));
}

/** Suggestions for a session's items. `hints`: the payee each Missing line was read to have. */
export function sessionCombos(items: ReconciliationItemEnriched[], hints: Map<string, StmtRowHint>): ComboSuggestion[] {
  const lines = items
    .filter((i) => i.status === "unmatched")
    .map((i) => ({
      id: i.id,
      date: i.stmt_date,
      signed: signedLine(i.stmt_amount, i.stmt_direction),
      text: i.stmt_narration,
      payee: hints.get(i.id)?.payee ?? null,
    }));
  const entries = items
    .filter((i) => i.status === "added" && (i.matched_expense_id || i.matched_transfer_id))
    .map((i) => ({
      id: i.id,
      date: i.arth_date ?? i.stmt_date,
      signed: signedLine(i.arth_amount ?? i.stmt_amount, i.stmt_direction),
      text: i.arth_description ?? i.stmt_narration,
    }));
  if (lines.length === 0 || entries.length === 0) return [];
  return suggestCombos(lines, entries, dismissed());
}

/** Accept a suggestion: its lines and its Extra entries become one match group. */
export async function acceptCombo(sessionId: string, s: ComboSuggestion, items: ReconciliationItemEnriched[]): Promise<void> {
  const byId = new Map(items.map((i) => [i.id, i]));
  const entries: EntryRef[] = s.entryIds.map((id) => {
    const x = byId.get(id)!;
    return x.matched_expense_id ? { kind: "expense", id: x.matched_expense_id } : { kind: "transfer", id: x.matched_transfer_id! };
  });
  await matchLinesToEntries({ sessionId, lineIds: s.lineIds, entries, confidence: "suggested" });
}
