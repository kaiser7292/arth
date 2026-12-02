import { useCallback, useState } from "react";
import { useToast } from "@/components/ui";
import { useAlert } from "@/hooks/use-alert";
import { useDataRefresh } from "@/hooks/use-data-refresh";
import { bumpDataVersion } from "@/services/settings";
import { getErrorMessage } from "@/utils/error-message";
import { logger } from "@/utils/logger";

/**
 * An action is running in the bin. Shared by its tabs, not kept in one: swiping away unmounts a tab
 * but not its batch, and the next tab must neither show nor act on a half-finished list.
 */
let running = false;

/** Loading a tab of the bin, and acting on it: one reload after a batch, not one per item. */
export function useBinList(read: () => Promise<void>) {
  const toast = useToast();
  const alert = useAlert();
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    // Every write in a batch says the data changed; the batch reloads once, at its end.
    if (running) return;
    try {
      await read();
      setFailed(false);
    } catch (e) {
      logger.error("Load recycle bin failed:", e);
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, [read]);
  useDataRefresh(load);

  /** Runs an action, says what it did, and reads the list again. `action` returns the message. */
  const run = useCallback(
    async (action: () => Promise<string>) => {
      if (running) return;
      running = true;
      setBusy(true);
      try {
        toast(await action());
      } catch (e) {
        alert("Something went wrong", getErrorMessage(e));
      } finally {
        running = false;
        setBusy(false);
        // Whichever tab is on screen by now reads its list.
        bumpDataVersion();
      }
    },
    [toast, alert],
  );

  const confirm = useCallback(
    (title: string, message: string, button: string, destructive: boolean, action: () => Promise<string>) =>
      alert(title, message, [
        { text: "Cancel", style: "cancel" },
        { text: button, style: destructive ? "destructive" : "default", onPress: () => run(action) },
      ]),
    [alert, run],
  );

  return { loading, failed, busy, load, run, confirm };
}
