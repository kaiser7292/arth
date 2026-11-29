/**
 * Coming back to a screen reloads it only when something it shows could have changed
 * (hooks/use-data-refresh.ts + services/refresh-stamp.ts).
 */
import { useCallback } from "react";
import { act, renderHook } from "@testing-library/react-native";

type Listener = (key: string) => void;
jest.mock("react-native-mmkv", () => ({
  MMKV: jest.fn().mockImplementation(() => {
    const m = new Map<string, unknown>();
    const listeners: Listener[] = [];
    return {
      getAllKeys: () => [...m.keys()],
      getString: (k: string) => (typeof m.get(k) === "string" ? m.get(k) : undefined),
      getNumber: (k: string) => (typeof m.get(k) === "number" ? m.get(k) : undefined),
      getBoolean: (k: string) => (typeof m.get(k) === "boolean" ? m.get(k) : undefined),
      set: (k: string, v: unknown) => {
        m.set(k, v);
        for (const l of listeners) l(k);
      },
      delete: (k: string) => void m.delete(k),
      addOnValueChangedListener: (l: Listener) => {
        listeners.push(l);
        return { remove: () => listeners.splice(listeners.indexOf(l), 1) };
      },
    };
  }),
}));

// The focus effect the hook registered, so a test can "come back" to the screen.
let focusEffect: (() => void | (() => void)) | null = null;
jest.mock("expo-router", () => {
  const { useEffect } = jest.requireActual("react");
  return {
    usePathname: () => "/test",
    useFocusEffect: (fn: () => void | (() => void)) => {
      focusEffect = fn;
      useEffect(() => fn(), [fn]);
    },
  };
});

import { MAX_SKIP_AGE_MS, useDataRefresh } from "../../hooks/use-data-refresh";
import { bumpDataVersion } from "../../services/settings";
import { settingsStorage } from "../../services/storage";
import { LOAD_TIMINGS_KEY } from "../../services/load-timings";

/** Come back to the screen: its focus effect runs again. */
function refocus() {
  act(() => {
    focusEffect?.();
  });
}

function mount(month = "2026-11") {
  const load = jest.fn();
  const hook = renderHook(({ m }: { m: string }) => {
    const fn = useCallback(() => load(m), [m]);
    useDataRefresh(fn);
  }, { initialProps: { m: month } });
  return { load, hook };
}

describe("coming back to a screen", () => {
  afterEach(() => jest.useRealTimers());

  it("loads on first open, then skips when nothing changed", () => {
    const { load } = mount();
    expect(load).toHaveBeenCalledTimes(1);
    refocus();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("reloads after a save elsewhere", () => {
    const { load } = mount();
    act(() => {
      focusEffect?.()?.(); // leave the screen…
    });
    bumpDataVersion(); // …something is saved on another screen
    refocus();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("reloads after a setting changes", () => {
    const { load } = mount();
    settingsStorage.set("privacy_hide_amounts", true);
    refocus();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("does not count its own load timings as a change", () => {
    const { load } = mount();
    settingsStorage.set(LOAD_TIMINGS_KEY, "[]");
    refocus();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("reloads when what it shows changes (another month)", () => {
    const { load, hook } = mount("2026-11");
    hook.rerender({ m: "2026-10" });
    expect(load).toHaveBeenLastCalledWith("2026-10");
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("tries again after a failed load", async () => {
    const load = jest.fn().mockRejectedValueOnce(new Error("database busy")).mockResolvedValue(undefined);
    renderHook(() => useDataRefresh(useCallback(() => load(), [])));
    await act(async () => {}); // let the failure land
    refocus();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("reloads every visit when asked to", () => {
    const load = jest.fn();
    renderHook(() => useDataRefresh(useCallback(() => load(), []), { reloadOnFocus: true }));
    refocus();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("reloads anyway once the last load is old", () => {
    jest.useFakeTimers({ now: new Date("2026-11-29T10:00:00") });
    const { load } = mount();
    jest.setSystemTime(new Date(Date.now() + MAX_SKIP_AGE_MS + 1000));
    refocus();
    expect(load).toHaveBeenCalledTimes(2);
  });
});
