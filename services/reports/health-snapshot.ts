/**
 * The last Financial Health the screen worked out, kept so the screen opens on it at once and
 * swaps in the fresh one when that is ready ("Updating…"), instead of a spinner for as long as the
 * report takes. Only reused for the same financial year. Rebuilt from data, so not backed up.
 */
import type { FinancialCockpitData } from "@/services/financial-cockpit";
import type { FinancialHealthReport } from "@/services/reports/financial-health-report";
import { settingsStorage } from "@/services/storage";

export const HEALTH_SNAPSHOT_KEY = "health_report_last";

export interface HealthSnapshot {
  fy: string;
  report: FinancialHealthReport;
  plan: FinancialCockpitData | null;
  savedAt: number;
}

export function loadHealthSnapshot(fy: string): HealthSnapshot | null {
  try {
    const raw = settingsStorage.getString(HEALTH_SNAPSHOT_KEY);
    if (!raw) return null;
    const s = JSON.parse(raw) as HealthSnapshot;
    return s && s.fy === fy && s.report ? s : null;
  } catch {
    return null;
  }
}

/** Forget it: after a restore, a clean-up or demo data it would show someone else's figures. */
export function clearHealthSnapshot(): void {
  try {
    settingsStorage.delete(HEALTH_SNAPSHOT_KEY);
  } catch {
    // nothing to clear
  }
}

export function saveHealthSnapshot(fy: string, report: FinancialHealthReport, plan: FinancialCockpitData | null): void {
  try {
    settingsStorage.set(HEALTH_SNAPSHOT_KEY, JSON.stringify({ fy, report, plan, savedAt: Date.now() } satisfies HealthSnapshot));
  } catch {
    // A cache only: the screen still works without it.
  }
}
