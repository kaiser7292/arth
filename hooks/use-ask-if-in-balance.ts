import { useCallback } from "react";
import { useAlert } from "@/hooks/use-alert";
import { confirmedBalanceToAskAbout, markInConfirmedBalance } from "@/services/balance-checkpoints";
import { formatDisplayDate } from "@/utils/date";
import { formatExactAmount } from "@/utils/format";
import { todayIso } from "@/utils/local-date";
import { logger } from "@/utils/logger";

export interface JustSaved {
  id: string;
  kind: "expenses" | "transfers";
  accounts: (string | null | undefined)[];
}

/**
 * After something is added by hand, with no time of its own, on a day its account's balance was
 * confirmed: only the user knows whether that balance already had it, so ask. Never throws.
 */
export function useAskIfInBalance() {
  const alert = useAlert();
  return useCallback(
    async (on: string, rows: JustSaved[]) => {
      try {
        const inIt: JustSaved[] = [];
        let first: { balance: number; name: string } | null = null;
        for (const r of rows) {
          for (const a of r.accounts) {
            const found = a ? await confirmedBalanceToAskAbout(a, on) : null;
            if (!found) continue;
            first ??= found;
            inIt.push(r);
            break;
          }
        }
        if (!first) return;
        alert(
          "Was this already in your balance?",
          `You confirmed ${formatExactAmount(first.balance)} in ${first.name} ${on === todayIso() ? "today" : `on ${formatDisplayDate(on)}`}. Had this already happened by then?`,
          [
            { text: "No, after it", style: "cancel" },
            {
              text: "Yes, included",
              onPress: () =>
                markInConfirmedBalance({
                  expenses: inIt.filter((r) => r.kind === "expenses").map((r) => r.id),
                  transfers: inIt.filter((r) => r.kind === "transfers").map((r) => r.id),
                }),
            },
          ],
        );
      } catch (e) {
        logger.warn("Confirmed balance check failed (non-fatal):", e);
      }
    },
    [alert],
  );
}
