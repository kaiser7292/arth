import { requireOptionalNativeModule } from "expo-modules-core";
import { AppState } from "react-native";

const Native = requireOptionalNativeModule<{
  status(): VivekaStatus;
  open(): boolean;
  askHoldings(request: string): Promise<string | null>;
}>("ArthViveka");

const LOST_MS = 5_000;

/** none: not on this phone, or not genuine. old: there, but can't answer yet. ready: can be asked. */
export type VivekaStatus = "none" | "old" | "ready";

export function vivekaStatus(): VivekaStatus {
  try {
    return Native?.status() ?? "none";
  } catch {
    return "none";
  }
}

export function openViveka(): boolean {
  try {
    return Native?.open() ?? false;
  } catch {
    return false;
  }
}

/** The companion app's answer as text, or null when there was none. */
export async function askHoldings(request: string): Promise<string | null> {
  if (!Native) return null;
  let stop = () => {};
  // Android can lose the answer if it closed Arth meanwhile. It arrives before Arth is in front again, so soon after that it isn't coming.
  const lost = new Promise<null>((done) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const sub = AppState.addEventListener("change", (state) => {
      clearTimeout(timer);
      if (state === "active") timer = setTimeout(() => done(null), LOST_MS);
    });
    stop = () => {
      clearTimeout(timer);
      sub.remove();
    };
  });
  try {
    return await Promise.race([Native.askHoldings(request), lost]);
  } finally {
    stop();
  }
}
