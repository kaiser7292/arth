import { useCallback, useRef } from "react";

/**
 * Run a screen's load one at a time. A call while one is running doesn't start a second: the load
 * runs once more when the current one ends, with the latest function, so the screen still ends up
 * on the newest figures. For heavy loads (Financial Health, the Goals tab), where every change used
 * to start another full load on top of the last and they slowed each other to minutes.
 *
 * The returned function changes with `fn`, so useDataRefresh still reloads when the screen's own
 * inputs change.
 */
export function useOneAtATime(fn: () => Promise<void>): () => Promise<void> {
  const latest = useRef(fn);
  latest.current = fn;
  const running = useRef<Promise<void> | null>(null);
  const again = useRef(false);

  return useCallback(() => {
    if (running.current) {
      again.current = true;
      return running.current;
    }
    const run = (async () => {
      try {
        do {
          again.current = false;
          await latest.current();
        } while (again.current);
      } finally {
        running.current = null;
      }
    })();
    running.current = run;
    return run;
    // fn is only here so the identity follows it; the loop reads latest.current.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fn]);
}
