import { useCallback, useRef, useState } from "react";
import { ScrollView } from "react-native";
import { useRouter } from "expo-router";
import { SafeToSpendDetail } from "@/components/home/SafeToSpendDetail";
import { Button, EmptyState, LoadFailedBanner, LoadingState, ScreenContainer } from "@/components/ui";
import { DEFAULT_USER_ID } from "@/constants/app";
import { useAlert } from "@/hooks/use-alert";
import { useDataRefresh } from "@/hooks/use-data-refresh";
import { dismissBalanceNudge } from "@/services/balance-update";
import {
  addSafeSuggestion,
  dismissSafeSuggestion,
  getSafeToSpend,
  markSafeToSpendSeen,
  setSafeBillOn,
  setSafeKeep,
  type SafeToSpend,
} from "@/services/safe-to-spend";
import { formatError } from "@/utils/error-message";
import { logger } from "@/utils/logger";

/** How the Safe to spend line on Home is worked out, with the bills and the money kept aside to change. */
export default function SafeToSpendScreen() {
  const router = useRouter();
  const alert = useAlert();
  const [data, setData] = useState<SafeToSpend | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [adding, setAdding] = useState(false);

  const latest = useRef(0);
  const load = useCallback(async () => {
    const mine = ++latest.current;
    try {
      const next = await getSafeToSpend(DEFAULT_USER_ID);
      // Something was tapped meanwhile: the load it started has the newer answer.
      if (mine !== latest.current) return;
      setData(next);
      setFailed(false);
      // Seen once the bills have really been on screen; from then on Home shows the figure.
      if (next) markSafeToSpendSeen();
    } catch (e) {
      logger.warn("Safe to spend failed to load", e);
      if (mine === latest.current) setFailed(true);
    } finally {
      if (mine === latest.current) setLoaded(true);
    }
  }, []);
  useDataRefresh(load);

  return (
    <ScreenContainer padTop={false}>
      {failed && <LoadFailedBanner onRetry={load} />}
      {!loaded ? (
        <LoadingState message="Working it out..." icon="calculator-outline" />
      ) : !data ? (
        failed ? null : (
          <EmptyState
            icon="business-outline"
            title="No balance to work from"
            subtitle="Give a bank account its balance, and Arth can work out what's safe to spend."
            action={<Button title="Update balances" onPress={() => router.push("/settings/update-balances")} />}
          />
        )
      ) : (
        <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40, gap: 12 }} showsVerticalScrollIndicator={false}>
          <SafeToSpendDetail
            d={data}
            // Shown at once; saving it reloads the same answer.
            onToggleBill={(key, on) => {
              setData({ ...data, bills: data.bills.map((b) => (b.key === key ? { ...b, on } : b)) });
              setSafeBillOn(key, on);
            }}
            onKeep={(amount) => {
              setData({ ...data, keep: amount ?? data.minimumKeep });
              setSafeKeep(amount);
            }}
            adding={adding}
            onAdd={async (s) => {
              setAdding(true);
              try {
                await addSafeSuggestion(DEFAULT_USER_ID, s);
                setData((now) => (now?.suggestion?.merchant === s.merchant ? { ...now, suggestion: null } : now));
              } catch (e) {
                logger.warn("Couldn't add a bill from Safe to spend", e);
                alert("Couldn't add it", formatError("Add reminder", e));
              } finally {
                setAdding(false);
              }
            }}
            onDismiss={(s) => {
              setData({ ...data, suggestion: null });
              dismissSafeSuggestion(s.merchant);
            }}
            onCheckBalances={() => router.push("/settings/update-balances")}
            onBalancesRight={async () => {
              await dismissBalanceNudge(DEFAULT_USER_ID).catch((e) => logger.warn("Couldn't dismiss the balance check", e));
            }}
            onReview={() => router.push("/expense/review-queue")}
            onReminders={() => router.push("/settings/recurring-rules")}
          />
        </ScrollView>
      )}
    </ScreenContainer>
  );
}
