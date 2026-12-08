import { getDatabase } from "@/database";
import { settingsStorage } from "@/services/storage";
import { todayIso } from "@/utils/local-date";
import { bulkInsertItems, createSession, findExistingSession, updateSession, type ReconOrigin } from "./reconciliation-crud";
import { buildArthPool, matchStatementRows } from "./statement-matcher";
import type { ParsedStatement } from "./xls-parser";

/**
 * Reconciling a statement without the screen: match its rows against Arth and save a session the
 * owner finishes in the reconciliation screen. Used by the import screen, and later by statements
 * that arrive by email or are shared to Arth (docs/EMAIL_IMAP_PROPOSAL.md, 10.1).
 * Nothing is added to Arth here: rows not in Arth stay unmatched until the owner adds them.
 */

const ACCOUNT_SUFFIX_MAP_KEY = "recon_account_suffix_map";

/** Account digits seen on statements, and the account the owner said they belong to. */
export function getSavedSuffixMap(): Record<string, string> {
  try {
    const raw = settingsStorage.getString(ACCOUNT_SUFFIX_MAP_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

export function saveSuffixMapping(suffix: string, accountId: string): void {
  const map = getSavedSuffixMap();
  map[suffix] = accountId;
  settingsStorage.set(ACCOUNT_SUFFIX_MAP_KEY, JSON.stringify(map));
}

export interface ReconcileResult {
  sessionId: string;
  total: number;
  matched: number;
  /** Statement rows with no Arth entry: they need the owner. */
  unmatched: number;
  /** Arth entries in the statement's dates that the statement doesn't have. */
  extraInArth: number;
}

/** A session for the same account and dates, if one exists, so it isn't reconciled twice. */
export async function existingSessionFor(accountId: string, parsed: ParsedStatement) {
  if (!parsed.startDate || !parsed.endDate) return null;
  return findExistingSession(accountId, parsed.startDate, parsed.endDate);
}

export async function reconcileStatement(params: {
  accountId: string;
  parsed: ParsedStatement;
  filename?: string | null;
  /** No one watching: only clear matches count, the rest are left for the owner. */
  unattended?: boolean;
  /** How the statement reached Arth. Default 'manual'. */
  origin?: ReconOrigin;
  /** For origin 'email': the email it came from. */
  emailMessageId?: string | null;
  onProgress?: (text: string) => void;
}): Promise<ReconcileResult> {
  const { accountId, parsed, onProgress } = params;

  if (parsed.detectedAccountSuffix) saveSuffixMapping(parsed.detectedAccountSuffix, accountId);

  onProgress?.(`Reading ${parsed.rows.length} statement transactions…`);
  const pool = await buildArthPool(accountId, parsed.startDate ?? "2000-01-01", parsed.endDate ?? todayIso());

  onProgress?.("Matching against your Arth ledger…");
  const { results, extraInArth } = matchStatementRows(
    parsed.rows,
    pool,
    parsed.startDate ?? undefined,
    parsed.endDate ?? undefined,
    { unattended: params.unattended },
  );
  const matched = results.filter((r) => r.matched !== null).length;
  onProgress?.(`Matched ${matched} of ${results.length}. Saving…`);

  const sessionId = await createSession({
    account_id: accountId,
    stmt_start_date: parsed.startDate ?? "",
    stmt_end_date: parsed.endDate ?? "",
    stmt_closing_bal: parsed.closingBalance ?? undefined,
    import_format: parsed.format,
    import_filename: params.filename ?? undefined,
    origin: params.origin,
  });

  await bulkInsertItems(
    sessionId,
    results.map((r, i) => ({
      stmt_date: r.stmtRow.date,
      stmt_amount: r.stmtRow.amount,
      stmt_direction: r.stmtRow.direction,
      stmt_narration: r.stmtRow.narration,
      matched_expense_id: r.matched?.kind === "expense" ? r.matched.id : undefined,
      matched_transfer_id: r.matched?.kind === "transfer" ? r.matched.id : undefined,
      match_confidence: r.confidence ?? undefined,
      status: r.matched ? "matched" : "unmatched",
      sort_order: i,
    })),
  );

  // Logged in Arth but absent from the statement
  if (extraInArth.length > 0) {
    await bulkInsertItems(
      sessionId,
      extraInArth.map((a, i) => ({
        stmt_date: a.date,
        stmt_amount: a.amount,
        stmt_direction: a.direction,
        stmt_narration: a.description,
        matched_expense_id: a.kind === "expense" ? a.id : undefined,
        matched_transfer_id: a.kind === "transfer" ? a.id : undefined,
        status: "added" as const,
        sort_order: results.length + i,
      })),
    );
  }

  await updateSession(sessionId, { total_stmt_count: results.length, matched_count: matched });
  if (params.emailMessageId) {
    await getDatabase().runAsync(`UPDATE reconciliation_sessions SET email_message_id = ? WHERE id = ?;`, params.emailMessageId, sessionId);
  }

  return {
    sessionId,
    total: results.length,
    matched,
    unmatched: results.length - matched,
    extraInArth: extraInArth.length,
  };
}
