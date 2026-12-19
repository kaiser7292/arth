import { renderHook } from "@testing-library/react-native";
import { useOneAtATime } from "@/hooks/use-one-at-a-time";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

describe("useOneAtATime", () => {
  it("never runs two loads at once, and runs once more after calls made during a load", async () => {
    const gates: ReturnType<typeof deferred>[] = [];
    let active = 0;
    let maxActive = 0;
    let runs = 0;
    const load = async () => {
      runs++;
      active++;
      maxActive = Math.max(maxActive, active);
      const g = deferred();
      gates.push(g);
      await g.promise;
      active--;
    };
    const { result } = renderHook(() => useOneAtATime(load));

    const first = result.current();
    // Five changes arrive while the first load is still running.
    for (let i = 0; i < 5; i++) void result.current();
    expect(runs).toBe(1);

    gates[0].resolve();
    await Promise.resolve();
    await Promise.resolve();
    // One catch-up run, not five.
    expect(runs).toBe(2);
    gates[1].resolve();
    await first;

    expect(runs).toBe(2);
    expect(maxActive).toBe(1);
  });

  it("starts afresh once the previous load has finished", async () => {
    let runs = 0;
    const { result } = renderHook(() => useOneAtATime(async () => void runs++));
    await result.current();
    await result.current();
    expect(runs).toBe(2);
  });
});
