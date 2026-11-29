/**
 * Get the main reports ready in the background, so opening one finds its answer waiting
 * (services/version-cache.ts remembers it) instead of working it out while you watch.
 *
 * Runs a little after start-up, and again a few quiet seconds after anything is saved (a save
 * makes every remembered report stale). One report at a time, only while Arth is in front, and
 * it stops as soon as something else is saved: that run's answers would be stale anyway.
 *
 * Every call here must use exactly the arguments its screen uses, or the screen won't find it.
 */
import { AppState, InteractionManager } from "react-native";
import { DEFAULT_USER_ID } from "@/constants/app";
import { getAnalyticsForecast } from "@/services/analytics-forecast";
import { getCurrentMonth } from "@/services/budget";
import { getCashFlow } from "@/services/cash-flow";
import { getFinancialCockpit } from "@/services/financial-cockpit";
import { getInsights } from "@/services/insight-engine";
import { loadMonthStory } from "@/services/month-story";
import { getMyMonth } from "@/services/my-month";
import { loadRegulars } from "@/services/regulars";
import { generateFinancialHealthReport } from "@/services/reports/financial-health-report";
import { getDataVersion, getFYStartMonth, subscribeDataVersion } from "@/services/settings";
import { previousMonth, sixMonthsBack } from "@/utils/date";
import { getCurrentFY } from "@/utils/fiscal-year";
import { timeJob } from "@/services/load-timings";
import { logger } from "@/utils/logger";

/** How long saving has to stop before reports are got ready again. */
export const QUIET_MS = 4000;

/** The reports, most often opened first, each called the way its screen calls it. */
export function warmupJobs(): { name: string; run: () => Promise<unknown> }[] {
  const U = DEFAULT_USER_ID;
  const month = getCurrentMonth();
  const fy = String(getCurrentFY(getFYStartMonth()));
  return [
    { name: "My month", run: () => getMyMonth(U, month) }, // Home's My Month card, Summary
    { name: "Last month", run: () => getMyMonth(U, previousMonth(month)) }, // My Month, a month back
    { name: "Insights", run: () => getInsights(U) }, // Insights page
    { name: "Cash flow", run: () => getCashFlow(U, sixMonthsBack(month), month, month) }, // Insights page
    { name: "Month story", run: () => loadMonthStory(month) }, // Insights page, Month story
    { name: "Forecast", run: () => getAnalyticsForecast(U) }, // Month story card, Forecast
    { name: "Bills", run: () => loadRegulars() }, // Insights page
    { name: "Goals", run: () => getFinancialCockpit(U, fy) }, // Goals tab, Financial health
    { name: "Financial health", run: () => generateFinancialHealthReport(U) }, // Financial health
  ];
}

let timer: ReturnType<typeof setTimeout> | null = null;
let started = false;
/** A pass in progress: a save during it schedules the next one instead of starting a second. */
let running = false;

/** One pass over the reports; gives up when the data changes underneath it. */
export async function warmReports(): Promise<number> {
  const version = getDataVersion();
  let done = 0;
  for (const job of warmupJobs()) {
    if (getDataVersion() !== version || AppState.currentState !== "active") break;
    // Let any touch or animation in progress finish first, but never wait more than 2 s for it:
    // a screen that forgets to end an interaction would otherwise hold warm-up up for good.
    await new Promise<void>((resolve) => {
      const t = setTimeout(resolve, 2000);
      InteractionManager.runAfterInteractions(() => {
        clearTimeout(t);
        resolve();
      });
    });
    try {
      await job.run();
      done++;
    } catch (e) {
      logger.warn(`Report warm-up: ${job.name} failed (non-fatal):`, e);
    }
  }
  return done;
}

function schedule(delay: number): void {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    if (running) {
      schedule(QUIET_MS);
      return;
    }
    running = true;
    timeJob("report warm-up", warmReports)
      .catch(() => {})
      .finally(() => {
        running = false;
      });
  }, delay);
}

/** Start keeping reports ready: once after `firstDelayMs`, then after every save. Call once. */
export function startReportWarmup(firstDelayMs: number): void {
  if (started) return;
  started = true;
  schedule(firstDelayMs);
  subscribeDataVersion(() => schedule(QUIET_MS));
}
