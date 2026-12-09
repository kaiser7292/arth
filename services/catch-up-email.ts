import { getDatabase } from "@/database";
import { emailReadingAvailable } from "@/services/email/settings";
import { getPendingSuggestions, type EmailSuggestion } from "@/services/email/suggestions";
import { logger } from "@/utils/logger";

/**
 * Details from bank emails waiting for a yes or no, one Catch Up card per transaction: the
 * fuller shop name, the time or the reference an SMS left out (services/email/suggestions.ts).
 * Settings → Bank emails → Details from email lists the same ones.
 */
export interface EmailDetailsItem {
  expenseId: string;
  title: string;
  amount: number;
  date: string;
  nature: string;
  status: string;
  suggestions: EmailSuggestion[];
}

export async function loadCatchUpEmailDetails(): Promise<EmailDetailsItem[]> {
  if (!emailReadingAvailable()) return [];
  try {
    const all = await getPendingSuggestions();
    if (!all.length) return [];
    const ids = [...new Set(all.map((s) => s.target_id))];
    const ph = ids.map(() => "?").join(",");
    const rows = await getDatabase().getAllAsync<{ id: string; merchant_name: string | null; description: string | null; amount: number; date: string; nature: string; status: string }>(
      `SELECT id, merchant_name, description, amount, date, nature, status FROM expenses
        WHERE id IN (${ph}) AND deleted_at IS NULL AND status != 'rejected';`,
      ...ids,
    );
    const byId = new Map(rows.map((r) => [r.id, r]));
    const out: EmailDetailsItem[] = [];
    for (const id of ids) {
      const e = byId.get(id);
      if (!e) continue;
      out.push({
        expenseId: id,
        title: e.merchant_name || e.description || "Transaction",
        amount: e.amount,
        date: e.date,
        nature: e.nature,
        status: e.status,
        suggestions: all.filter((s) => s.target_id === id),
      });
    }
    // Oldest first, like the rest of the deck.
    return out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  } catch (e) {
    logger.warn("Catch up: details from email didn't load", e);
    return [];
  }
}
