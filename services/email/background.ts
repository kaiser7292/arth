import * as BackgroundFetch from "expo-background-fetch";
import * as TaskManager from "expo-task-manager";

import { initDatabase } from "@/database";
import { logger } from "@/utils/logger";
import { emailCheckDue, runEmailCheck } from "./email-check";
import { emailReadingAvailable, getConnectedAddress, isAuthBroken, isEmailConnected } from "./settings";

/**
 * The background email check (docs/EMAIL_IMAP_PROPOSAL.md 3.1): asks Android for about one run a
 * day. Android decides when, and may skip an app you haven't opened lately, so the check on
 * opening Arth is the main one and this is extra.
 *
 * Built on expo-background-fetch, like Arth's other background jobs, rather than
 * expo-background-task: that would be a new native library for one job.
 * On-device AI doesn't run here (Android allows it only while Arth is on screen).
 */

const TASK = "bank-email-check";

TaskManager.defineTask(TASK, async () => {
  try {
    await initDatabase();
    if (!emailReadingAvailable() || isAuthBroken() || !(await isEmailConnected()) || !emailCheckDue(20)) {
      return BackgroundFetch.BackgroundFetchResult.NoData;
    }
    const o = await runEmailCheck({ manual: false, notify: true });
    return o.read > 0 ? BackgroundFetch.BackgroundFetchResult.NewData : BackgroundFetch.BackgroundFetchResult.NoData;
  } catch (e) {
    logger.warn("[email] background check failed", e);
    return BackgroundFetch.BackgroundFetchResult.Failed;
  }
});

/** Registered only while an inbox is connected. */
export async function syncEmailCheckTask(): Promise<void> {
  try {
    const want = emailReadingAvailable() && (await isEmailConnected());
    const registered = await TaskManager.isTaskRegisteredAsync(TASK);
    if (!want) {
      if (registered) await BackgroundFetch.unregisterTaskAsync(TASK);
      return;
    }
    if (!registered) {
      await BackgroundFetch.registerTaskAsync(TASK, { minimumInterval: 24 * 60 * 60, stopOnTerminate: false, startOnBoot: true });
    }
  } catch (e) {
    logger.warn("[email] background task registration failed", e);
  }
}

/**
 * On opening Arth, after the SMS scan: a check if the last one was over 6 hours ago. Not awaited
 * by anything on screen.
 */
export async function runEmailCheckOnOpen(): Promise<void> {
  if (!emailReadingAvailable() || isAuthBroken() || !emailCheckDue(6)) return;
  if (!(await isEmailConnected())) return;
  await runEmailCheck({ manual: false });
}

/**
 * The Scan button on Home: after the SMS scan, so an email can find the SMS that just came in.
 * Counts as a check you started (no notifications). Skipped while Gmail refuses the app password:
 * Bank emails shows that, and Check now there tries again.
 */
export async function runEmailCheckFromScan(): Promise<void> {
  try {
    if (!emailReadingAvailable() || isAuthBroken()) return;
    if (!(await isEmailConnected())) return;
    // Statements waiting for a password keep their own pace: a tap shouldn't fetch them again.
    await runEmailCheck({ manual: true, retryPasswords: false });
  } catch (e) {
    logger.warn("[email] check from Scan failed", e);
  }
}

/** Whether Home's Scan button should check email too (an inbox is connected in this build). */
export function emailScanAvailable(): boolean {
  return emailReadingAvailable() && getConnectedAddress() != null;
}
