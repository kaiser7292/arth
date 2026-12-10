/**
 * Asking for a Play Store rating, at a good moment and rarely.
 *
 * Arth had no ratings on Play (10 Dec 2026), which makes it look untested next to apps with lakhs
 * of them. Play's in-app review sheet lets someone rate without leaving the app, but it only helps
 * if it shows up after Arth has been useful, not on first launch or after an error.
 *
 * The moment: Catch Up's "You're all caught up" screen, when something was approved. The rules
 * (`shouldAskForReview`):
 *   - at least MIN_APPROVED transactions approved in total (Arth has proved useful)
 *   - at least MIN_DAYS_IN_USE days since the first approval (not the first session)
 *   - at most MAX_ASKS times ever, and MIN_DAYS_BETWEEN_ASKS days apart
 *
 * Play also rations the sheet itself and never says whether it was shown or what was rated, so a
 * "request" here may show nothing. That's expected; it still counts as an ask.
 *
 * All keys are device-only (see SETTINGS_REGISTRY): Play's limits are per install, and a restore
 * onto a new phone should start fresh.
 */

import * as StoreReview from "expo-store-review";
import { settingsStorage } from "./storage";

export const MIN_APPROVED = 20;
export const MIN_DAYS_IN_USE = 3;
export const MAX_ASKS = 3;
export const MIN_DAYS_BETWEEN_ASKS = 120;

const DAY_MS = 24 * 60 * 60 * 1000;

const KEY_APPROVED = "review_prompt_approved_count";
const KEY_FIRST_APPROVED_AT = "review_prompt_first_approved_at";
const KEY_ASK_COUNT = "review_prompt_ask_count";
const KEY_LAST_ASKED_AT = "review_prompt_last_asked_at";

export interface ReviewPromptState {
  approved: number;
  /** ms since epoch of the first approval seen, or null if none yet. */
  firstApprovedAt: number | null;
  asks: number;
  /** ms since epoch of the last ask, or null if never asked. */
  lastAskedAt: number | null;
}

/** Pure: whether now is a good time to ask. */
export function shouldAskForReview(state: ReviewPromptState, now: number): boolean {
  if (state.approved < MIN_APPROVED) return false;
  if (state.firstApprovedAt == null || now - state.firstApprovedAt < MIN_DAYS_IN_USE * DAY_MS) return false;
  if (state.asks >= MAX_ASKS) return false;
  if (state.lastAskedAt != null && now - state.lastAskedAt < MIN_DAYS_BETWEEN_ASKS * DAY_MS) return false;
  return true;
}

export function getReviewPromptState(): ReviewPromptState {
  return {
    approved: settingsStorage.getNumber(KEY_APPROVED) ?? 0,
    firstApprovedAt: settingsStorage.getNumber(KEY_FIRST_APPROVED_AT) ?? null,
    asks: settingsStorage.getNumber(KEY_ASK_COUNT) ?? 0,
    lastAskedAt: settingsStorage.getNumber(KEY_LAST_ASKED_AT) ?? null,
  };
}

/** Called when the user approves transactions. Counting only; never shows anything. */
export function noteApproved(count: number, now: number = Date.now()): void {
  if (count <= 0) return;
  try {
    const state = getReviewPromptState();
    settingsStorage.set(KEY_APPROVED, state.approved + count);
    if (state.firstApprovedAt == null) settingsStorage.set(KEY_FIRST_APPROVED_AT, now);
  } catch {
    // A rating prompt must never get in the way of approving.
  }
}

/**
 * Shows Play's review sheet if the rules allow and the device supports it. Safe to call from any
 * "done" moment: it does nothing most of the time and never throws.
 */
export async function maybeAskForReview(now: number = Date.now()): Promise<boolean> {
  try {
    const state = getReviewPromptState();
    if (!shouldAskForReview(state, now)) return false;
    if (!(await StoreReview.hasAction())) return false;
    // Record before asking, so a crash or a slow sheet can't lead to asking twice.
    settingsStorage.set(KEY_ASK_COUNT, state.asks + 1);
    settingsStorage.set(KEY_LAST_ASKED_AT, now);
    await StoreReview.requestReview();
    return true;
  } catch {
    return false;
  }
}
