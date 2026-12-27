import { requireOptionalNativeModule } from "expo-modules-core";

const Native = requireOptionalNativeModule<{
  status(): VivekaStatus;
  open(): boolean;
  askHoldings(request: string): Promise<string | null>;
}>("ArthViveka");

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
  return Native.askHoldings(request);
}
