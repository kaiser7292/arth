/**
 * "Could anything a screen shows have changed since it last loaded?" — for skipping reloads when
 * you come back to a screen (hooks/use-data-refresh.ts).
 *
 * Changes when:
 *  - anything is saved (the data version, via any write to the settings store),
 *  - any setting or other stored value is written (a backup's time, hide amounts, a dismissal…),
 *  - the day changes,
 *  - Arth comes back to the front (permissions or the phone's settings may have changed outside it),
 *  - something is switched on or off in Customise,
 *  - a screen's load failed (coming back tries again).
 *
 * Load timings and the saved Financial Health are left out: they are written by loads, and would
 * make every screen look changed.
 */
import { HEALTH_SNAPSHOT_KEY } from "@/services/reports/health-snapshot";
import { AppState } from "react-native";
import { customiseVersion } from "@/services/customise";
import { LOAD_TIMINGS_KEY } from "@/services/load-timings";
import { duplicateDismissalsStorage, minBalanceAcksStorage, settingsStorage } from "@/services/storage";

let writes = 0;
let resumes = 0;
let failures = 0;

/** A load failed: the next visit to any screen loads again rather than keep the failure. */
export function noteLoadFailed(): void {
  failures += 1;
}
let listening = false;

function listen(): void {
  if (listening) return;
  listening = true;
  try {
    settingsStorage.addOnValueChangedListener((key) => {
      if (key !== LOAD_TIMINGS_KEY && key !== HEALTH_SNAPSHOT_KEY) writes += 1;
    });
    duplicateDismissalsStorage.addOnValueChangedListener(() => (writes += 1));
    minBalanceAcksStorage.addOnValueChangedListener(() => (writes += 1));
    AppState.addEventListener("change", (s) => {
      if (s === "active") resumes += 1;
    });
  } catch {
    // A store without listeners (some test mocks): every stamp then differs, so nothing is skipped.
    listening = false;
  }
}

function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

let unlistenedCalls = 0;

/** A short string that differs whenever something a screen shows could have changed. */
export function refreshStamp(): string {
  listen();
  // Without listeners there's no way to tell, so never claim nothing changed.
  const unsure = listening ? "" : `|u${++unlistenedCalls}`;
  return `${writes}|${resumes}|${failures}|${today()}|${customiseVersion()}${unsure}`;
}
