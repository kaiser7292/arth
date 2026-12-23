import { DEFAULT_USER_ID } from "@/constants/app";

import { Text } from "@/components/ui";
import { ALLOWED_DEEP_LINK_SCREENS } from "@/constants/routes";
import { initDatabase } from "@/database";
import { useHouseholdSync } from "@/hooks/use-household-sync";
import { AlertProvider } from "@/hooks/use-alert";
import { AppFontProvider } from "@/hooks/use-app-font";
import { ToastProvider } from "@/components/ui";
import { onLockScreenShown, setAppStartTime, setAwaitingUnlock, setPendingDeepLink, shouldShowLock } from "@/services/biometric-lock";
import { seedDefaultCategories } from "@/services/category";
import { getFlag } from "@/services/feature-flags";
import { preloadHomeData } from "@/services/home-preload";
import { runDailyNotificationCheck, syncNotifBackgroundTask } from "@/services/notification-scheduler";
import { materialiseMaturedInvestments, migrateLegacyDematPensionAccounts, repairFDPayoutSplits } from "@/services/investment-accounts";
import { repairLoanSchedules } from "@/services/loan-accounts";
import { repairWithdrawalSplits } from "@/services/demat-transfer";
import { repairWithdrawalBucketAmounts } from "@/services/investment-withdrawal";
import { migrateInvestmentsHomeCardPreference } from "@/services/home-card-preferences";
import { removeArthAILeftovers } from "@/services/ai-removal";
import { applyStartDate } from "@/services/start-date";
import { runScheduledBackupIfDue, syncBackupBackgroundTask } from "@/services/backup-schedule";
import { runAutoSyncDue, syncBrokerCaptureTask } from "@/services/broker-history/background";
import { runEmailCheckOnOpen, syncEmailCheckTask } from "@/services/email/background";
import { captureAllBrokers } from "@/services/broker-history/capture";
import { syncBrokerReminders } from "@/services/broker-history/reminders";
import { requestNotificationPermissions, setupNotificationChannel } from "@/services/notifications";
// Module scope on purpose: defines the background SMS-scan and notification-button tasks, which
// must exist before Android wakes the app headlessly to run them.
import {
  handleAlertAction,
  reconcilePresentedAlerts,
  setupTransactionAlertCategory,
  syncTransactionAlertTasks,
} from "@/services/transaction-alerts";
import { refreshHomeWidget } from "@/services/home-widget";
import { syncCalendarIfDue } from "@/services/calendar-sync";
import { migrateExistingUser } from "@/services/onboarding";
import { seedDefaultPaymentModes } from "@/services/payment-mode";
import { seedPublicData } from "@/services/public-data";
import { getOnboardingCompletedVersion } from "@/services/settings";
import { runSmsScan } from "@/services/sms";
import { settingsStorage } from "@/services/storage";
import { hasIncoming, hrefForIncoming, onIncoming, setIncoming, statementName, takeIncoming } from "@/services/incoming-file";
import { importHandedMessages, syncArrivalNotifyFile, takeOpenRequest } from "@/services/message-inbox";
import { useShareIntent } from "expo-share-intent";
import { timeJob } from "@/services/load-timings";
import { logger } from "@/utils/logger";
import * as BackgroundFetch from "expo-background-fetch";
import * as Notifications from "expo-notifications";
import { Stack, useRouter, type Href } from "expo-router";
import { StatusBar } from "expo-status-bar";
import * as TaskManager from "expo-task-manager";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DarkTheme, DefaultTheme, ThemeProvider } from "@react-navigation/native";
import { AppState, BackHandler, ScrollView, TouchableOpacity, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import "../global.css";
import { ArthLoader as SplashScreen } from "@/components/ArthLoader";
import { useTheme } from "@/hooks/use-theme";

/**
 * The error fallback, split out as a function component.
 *
 * ErrorBoundary must stay a class - getDerivedStateFromError has no hook equivalent - and a class
 * cannot call hooks. Keeping the themed UI in a child function component is the standard way to
 * give an error boundary access to context.
 *
 * A useTheme() call briefly lived in the class's render(). Since this boundary wraps the entire
 * app, that threw "Invalid hook call" on every launch and crashed the app before anything rendered.
 */
function ErrorFallback({ error }: { error: Error }) {
  const theme = useTheme();

  return (
    <View style={{ flex: 1, backgroundColor: theme.background, padding: 32, paddingTop: 80 }}>
      <Text style={{ color: theme.danger, fontSize: 20, fontWeight: "bold", marginBottom: 16 }}>
        Something went wrong
      </Text>
      <Text style={{ color: theme.foreground, fontSize: 14, marginBottom: 24 }}>
        Please close and reopen the app to continue.
      </Text>
      <TouchableOpacity
        onPress={() => BackHandler.exitApp()}
        style={{
          backgroundColor: theme.primary,
          padding: 14,
          borderRadius: 10,
          alignItems: "center",
        }}
      >
        <Text style={{ color: theme.primaryForeground, fontWeight: "600" }}>Close app</Text>
      </TouchableOpacity>
      {__DEV__ && (
        <ScrollView style={{ marginTop: 16 }}>
          <Text style={{ color: theme.foreground, fontSize: 14, marginBottom: 8 }}>
            {error.message}
          </Text>
          <Text style={{ color: theme.mutedForeground, fontSize: 12 }}>{error.stack}</Text>
        </ScrollView>
      )}
    </View>
  );
}

class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error: Error | null }
> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    if (this.state.error) {
      return <ErrorFallback error={this.state.error} />;
    }
    return this.props.children;
  }
}


/**
 * Cancels background work registered by the old scheduled-scan system
 * (removed in v11.1.4). OS-level registrations persist across app updates
 * so we clean them up on every startup until we're confident no user
 * still has leftovers.
 */
// The app lock's "this is a fresh start" stamp, set as soon as Arth's code loads: a notification
// tap that started Arth is handled on first mount, before the async start-up below, and must
// already see a fresh start so it waits behind the lock screen instead of opening its screen.
setAppStartTime();

const LEGACY_SMS_CHECK_TASK = "ARTHA_SMS_CHECK";
const LEGACY_CLEANUP_DONE_KEY = "legacy_sms_task_cleaned";

async function cleanupLegacyScheduledScan(): Promise<void> {
  // Once confirmed clean, skip this every-startup pass — it was unconditionally
  // cancelling ALL scheduled notifications (Layer 1 EMI/reminder/daily alarms)
  // on every cold start, which on battery-aggressive Android OEMs (MIUI,
  // ColorOS) can get the app rate-limited for notifications.
  if (settingsStorage.getBoolean(LEGACY_CLEANUP_DONE_KEY)) return;
  try {
    const isRegistered = await TaskManager.isTaskRegisteredAsync(LEGACY_SMS_CHECK_TASK);
    if (isRegistered) {
      await BackgroundFetch.unregisterTaskAsync(LEGACY_SMS_CHECK_TASK);
    }
  } catch (e) {
    // TaskManager may throw if the task definition isn't present in this build
    // (because we removed sms-listener.ts). unregisterTaskAsync still succeeds
    // against an undefined task name, but guard defensively.
    logger.warn("Legacy SMS task cleanup failed:", e);
  }
  try {
    // The v11.1.3 scheduler queued recurring notifications via
    // scheduleNotificationAsync with future triggers. Those fire even when
    // the app is closed. All legitimate notifications in this app use
    // trigger: null (immediate), so cancelling scheduled ones is safe.
    await Notifications.cancelAllScheduledNotificationsAsync();
  } catch (e) {
    logger.warn("Legacy scheduled notification cleanup failed:", e);
  }
  settingsStorage.set(LEGACY_CLEANUP_DONE_KEY, true);
}

export default function RootLayout(): React.JSX.Element {
  const theme = useTheme();
  // Navigation paints its own background behind every screen. Left unset it used React
  // Navigation's built-in light theme, which showed through as a white flash while screens
  // cross-faded (tab switches) or slid (pushes) - most visible in dark mode. Give it Arth's colours.
  const navigationTheme = useMemo(() => {
    const base = theme.scheme === "dark" ? DarkTheme : DefaultTheme;
    return {
      ...base,
      colors: {
        ...base.colors,
        background: theme.background,
        card: theme.background,
        text: theme.foreground,
        border: theme.border,
        primary: theme.primary,
      },
    };
  }, [theme]);
  const [dbReady, setDbReady] = useState(false);
  const [minSplashDone, setMinSplashDone] = useState(false);
  const [lockEvaluated, setLockEvaluated] = useState(false);
  // The lock screen still has to be opened: the navigator mounts (behind the splash) first.
  const [lockPending, setLockPending] = useState(false);

  // A payment screenshot or message shared to Arth from another app. Not reset when the app goes to
  // the background: the fingerprint prompt can background it on some phones and would drop the share.
  const { hasShareIntent, shareIntent, resetShareIntent } = useShareIntent({ resetOnBackground: false });
  // A share made while Arth is running can reach us twice: the native event, and the parked copy
  // read again when Arth comes back to the foreground (patches/expo-share-intent). Open it once.
  const lastShare = useRef<{ key: string; at: number } | null>(null);
  useEffect(() => {
    if (!hasShareIntent) return;
    const image = (shareIntent.files ?? []).find(
      (f) => f.mimeType?.startsWith("image/") || /\.(?:png|jpe?g|webp|heic)$/i.test(f.fileName ?? f.path ?? ""),
    );
    const statement = image ? undefined : (shareIntent.files ?? []).find((f) => statementName(f.fileName ?? f.path ?? "", f.mimeType) != null);
    const key = image
      ? `img|${image.fileName}|${image.size}|${image.width}x${image.height}`
      : statement
        ? `stmt|${statement.fileName}|${statement.size}`
        : `txt|${shareIntent.text ?? ""}`;
    const now = Date.now();
    if (lastShare.current && lastShare.current.key === key && now - lastShare.current.at < 5000) {
      resetShareIntent();
      return;
    }
    lastShare.current = { key, at: now };
    if (image?.path) {
      const uri = /^(file|content):\/\//.test(image.path) ? image.path : `file://${image.path}`;
      setIncoming({ kind: "image", uri });
    } else if (statement?.path) {
      const uri = /^(file|content):\/\//.test(statement.path) ? statement.path : `file://${statement.path}`;
      setIncoming({ kind: "statement", uri, name: statementName(statement.fileName ?? statement.path, statement.mimeType)! });
    } else if (shareIntent.text?.trim()) {
      setIncoming({ kind: "text", text: shareIntent.text });
    }
    resetShareIntent();
  }, [hasShareIntent, shareIntent, resetShareIntent]);
  const [lockEvaluationInProgress, setLockEvaluationInProgress] = useState(false);
  const [initError, setInitError] = useState<string | null>(null);
  const [initStep, setInitStep] = useState("Starting up...");
  const [retryCount, setRetryCount] = useState(0);
  const [stepStartTime, setStepStartTime] = useState(Date.now());
  const router = useRouter();
  const routerRef = useRef(router);
  routerRef.current = router;

  // Detect fresh install once at component mount
  const isFreshInstall = !getOnboardingCompletedVersion();
  // If migrateExistingUser() fails, getOnboardingCompletedVersion() stays null
  // even for a genuine existing user — don't let that send them to the
  // onboarding wizard. See the redirect effect below.
  const migrationFailedRef = useRef(false);

  const MIN_STEP_DURATION = 1200;

  const setInitStepThrottled = useCallback((newStep: string) => {
    const elapsed = Date.now() - stepStartTime;
    if (elapsed < MIN_STEP_DURATION) {
      setTimeout(() => setInitStep(newStep), MIN_STEP_DURATION - elapsed);
    } else {
      setInitStep(newStep);
    }
    setStepStartTime(Date.now());
  }, [stepStartTime]);

  const retryInit = useCallback(() => {
    setInitError(null);
    setDbReady(false);
    setRetryCount((c) => c + 1);
  }, []);

  useEffect(() => {
    (async () => {
      try {
        // Remove legacy scheduled-scan artefacts from earlier versions.
        // v11.1.3 and earlier registered a periodic SMS background task and
        // scheduled recurring notifications; those persist across app updates
        // until explicitly unregistered. Safe to call on every startup — both
        // APIs are no-ops when there's nothing to clean up.
        await cleanupLegacyScheduledScan();

        setInitStepThrottled(isFreshInstall ? "Setting up for the first time..." : "Preparing database...");
        
        // App lock on: Arth shows as a blank card in recent apps (the start stamp is set at module load, above).
        const { applyRecentsPrivacy } = await import("@/services/biometric-lock");
        applyRecentsPrivacy();
        
        await initDatabase();
        setInitStepThrottled("Setting up your workspace...");
        // Post-migration seeds + notification channel setup are independent
        // of one another — run in parallel to shave ~150-300ms off cold start.
        // All are idempotent: repeat-safe across app launches.
        await Promise.all([
          seedDefaultCategories(DEFAULT_USER_ID),
          seedDefaultPaymentModes(DEFAULT_USER_ID),
          setupNotificationChannel(),
          getFlag("v15_public_data_seed")
            ? seedPublicData().catch((e) => logger.warn("Public-data seed failed (non-fatal):", e))
            : Promise.resolve(),
          getFlag("v15_onboarding_wizard")
            ? migrateExistingUser().catch((e) => {
                logger.warn("Onboarding migration failed (non-fatal):", e);
                migrationFailedRef.current = true;
              })
            : Promise.resolve(),
        ]);
        // v17.5.9 — splash must NOT wait for preload. preloadHomeData
        // includes scanAllDuplicatesCached, which scales with DB size; holding
        // the splash on it inflates cold-start time for users with long
        // history. Fire-and-forget — Home shows its own skeleton until the
        // preload cache settles. Any failure is logged but non-fatal.
        timeJob("home preload", preloadHomeData).catch((e) => logger.warn("Home preload failed (non-fatal):", e));
        setInitStepThrottled("Almost ready...");
        // v17.5.0 — Android 13+ needs an explicit runtime POST_NOTIFICATIONS
        // prompt (declared in manifest since v17.5.0). Without this, the OS
        // silently drops every notification call. Fire-and-forget idempotent
        // request — returns immediately if permission was already granted.
        requestNotificationPermissions().catch((e) => logger.warn("Notif permission request failed:", e));
        applyStartDate(DEFAULT_USER_ID).catch((e) => logger.warn("Start date check failed:", e));
        // Item 10 Phase 3 — one-time carry-forward of the old separate demat/pension Home-card hidden
        // preferences onto the new merged card. Home reads it on first paint, so it doesn't wait.
        migrateInvestmentsHomeCardPreference();
        // Upkeep that Home doesn't need waits a few seconds, so the first screen has the database to
        // itself (docs/SPEED_AND_VOICE_PROPOSAL.md, fix 4). Every job here is idempotent and catches its own errors.
        setTimeout(() => {
          // Fire-and-forget: run immediate check + ensure background task is registered
          timeJob("notifications check", () => runDailyNotificationCheck(DEFAULT_USER_ID)).catch((e) => logger.warn("Daily notification check failed:", e));
          // Phase 2 conversion catch-up (docs/INVESTMENT_ACCOUNTS_PROPOSAL.md section 4)
          // — idempotent, self-heals any 'demat'/'pension' rows a restored backup
          // reintroduces. Runs before the maturity pass, though nothing here
          // depends on ordering.
          const investmentRepairs = timeJob("investment repairs", () => migrateLegacyDematPensionAccounts(DEFAULT_USER_ID))
            .catch((e) => logger.warn("Legacy investment account conversion failed:", e))
            // Withdrawals recorded before 4.10.1: move a cash shortfall to holdings sold, then set
            // bucket entries to the cost withdrawn rather than the whole amount. Both idempotent.
            .then(() => repairWithdrawalSplits(DEFAULT_USER_ID))
            .then(() => repairWithdrawalBucketAmounts(DEFAULT_USER_ID))
            .catch((e) => logger.warn("Withdrawal repair failed (non-fatal):", e));
          // Arth AI was removed in 4.11.0: free the downloaded model file (up to 1.9 GB) and its settings.
          removeArthAILeftovers();
          // Idempotent FD-maturity catch-up pass (docs/INVESTMENT_ACCOUNTS_PROPOSAL.md
          // section 8) — must be correct on its own since there is no reliable
          // background trigger (Doze makes BackgroundFetch unreliable).
          const maturities = timeJob("FD maturities", () => materialiseMaturedInvestments(DEFAULT_USER_ID))
            // FDs matured before 5.2.9 counted their whole payout as income: split out the principal. Idempotent.
            .then(() => repairFDPayoutSplits(DEFAULT_USER_ID))
            .catch((e) => logger.warn("Investment maturity check failed:", e));
          // Loans with prepayments or corrections saved before 5.5: work the schedule out again.
          // Idempotent. After the two above, so their transactions don't overlap.
          Promise.all([investmentRepairs, maturities])
            .then(() => timeJob("loan schedules", () => repairLoanSchedules()))
            .catch((e) => logger.warn("Loan schedule repair failed (non-fatal):", e));
          syncNotifBackgroundTask().catch((e) => logger.warn("Notif background task sync failed:", e));
          syncBackupBackgroundTask().catch((e) => logger.warn("Backup background task sync failed:", e));
          syncBrokerCaptureTask().catch((e) => logger.warn("Broker capture task sync failed:", e));
          syncEmailCheckTask().catch((e) => logger.warn("Email check task sync failed:", e));
          // Keep today's trades while they can still be fetched, a few seconds after launch so it
          // never competes with first paint. Each broker's trouble stays its own.
          setTimeout(() => {
            timeJob("broker capture", () => captureAllBrokers())
              .then(() => runAutoSyncDue())
              .then(() => syncBrokerReminders())
              .catch((e) => logger.warn("Broker capture failed:", e));
          }, 5000);
          setupTransactionAlertCategory()
            .then(() => syncTransactionAlertTasks())
            .catch((e) => logger.warn("Transaction alert setup failed:", e));
          timeJob("calendar sync", () => syncCalendarIfDue(DEFAULT_USER_ID)).catch((e) => logger.warn("Calendar sync failed:", e));
        }, 4000);
        // Learned bill patterns (month-end projection, "Is this a monthly bill?"): once a day,
        // a few seconds after launch so it never competes with first paint.
        setTimeout(() => {
          import("@/services/analytics/lifecycle")
            .then((m) => timeJob("bill patterns", () => m.refreshPatternsIfDue()))
            .catch((e) => logger.warn("Pattern refresh failed:", e));
        }, 8000);
        
        // Only set dbReady to true after successful initialization
        setDbReady(true);
      } catch (e) {
        const msg = e instanceof Error ? e.message + "\n" + e.stack : String(e);
        logger.error("Database init failed:", msg);
        
        // On fresh install, auto-retry up to 3 times before showing error
        // This handles the case where DB creation is still in progress
        if (isFreshInstall && retryCount < 3) {
          logger.info(`Fresh install - auto-retrying database init (attempt ${retryCount + 1}/3)`);
          // Don't change the message - keep showing the same setup message
          // Wait 2 seconds before retry
          await new Promise(resolve => setTimeout(resolve, 2000));
          setRetryCount((c) => c + 1);
          return;
        }
        
        setInitError(msg);
        // Do NOT set dbReady to true on error - this prevents the splash screen
        // from hiding and showing the error screen immediately
      }
    })();
  }, [retryCount]);

  // ─── App-open SMS scan (30-minute cooldown, managed by runSmsScan) ───
  const appOpenScanRan = useRef(false);
  useEffect(() => {
    if (!dbReady) return;

    const runScanIfDue = async () => {
      // v17.5.0 — notify=false for foreground app-open scans. The user is
      // already in the app and will see new items on the Home action card
      // or Review Queue; a push notification would be redundant noise (and
      // fires every single time the app is opened after new SMS arrived).
      const outcome = await timeJob("message scan on opening", () => runSmsScan({ manual: false }));
      if (outcome.reason === "error") {
        logger.warn("App-open SMS scan failed:", outcome.error);
      }
      // Messages a background scan couldn't read waited for on-device AI, which only runs while
      // Arth is open: read some now. Once, first: messages the built-in helper templates wrongly
      // ignored come back as Unrecognised, for the AI too (services/sms/correct-reading.ts). Not
      // awaited, so nothing else at app open waits behind it.
      void timeJob("re-read wrongly ignored messages", () =>
        import("@/services/sms/correct-reading").then((m) => m.rereadSwallowedOnce()),
      )
        .catch((e) => logger.warn("Re-reading ignored messages failed (non-fatal):", e))
        .then(() => import("@/services/ai/reading-queue"))
        .then((q) => q.scheduleAiQueue())
        .catch(() => {});
      // iPhone: bank messages the Shortcuts automation handed over while Arth was closed.
      await importHandedMessages();
      // Bank emails (docs/EMAIL_IMAP_PROPOSAL.md 3.1): after the SMS scan, if the last check was
      // over 6 hours ago. In the background: no screen waits for it.
      void timeJob("email check on opening", () => runEmailCheckOnOpen()).catch((e) => logger.warn("Email check on opening failed:", e));
      // The Shortcuts action's copy of the notification switch (missing on a fresh install).
      syncArrivalNotifyFile();
    };

    if (!appOpenScanRan.current) {
      appOpenScanRan.current = true;
      runScanIfDue();
      void timeJob("scheduled backup", () => runScheduledBackupIfDue());
    }

    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") {
        runScanIfDue();
        void runScheduledBackupIfDue();
        reconcilePresentedAlerts().catch(() => {});
      } else if (state === "background") {
        // Leaving the app is when numbers have most likely changed; keep the widget and calendar current.
        void refreshHomeWidget();
        syncCalendarIfDue(DEFAULT_USER_ID).catch(() => {});
      }
    });
    return () => sub.remove();
  }, [dbReady]);

  // ─── v15.2: Biometric lock gate ───
  // Cold start + AppState "active" transitions → shouldShowLock() → redirect
  // to /(lock)/lock. The lock screen authenticates and replaces back to /(tabs).
  // lockEvaluated gates the splash so the user never sees a content flash
  // before the lock screen appears. It MUST be set on every code path.
  useEffect(() => {
    if (!dbReady || !minSplashDone) return;
    if (!getFlag("v15_biometric_lock")) {
      setLockEvaluated(true);
      return;
    }

    // Doesn't navigate itself: until lockEvaluated the layout renders only the splash, with no
    // navigator, and navigating then crashed the app ("Attempted to navigate before mounting the
    // Root Layout") - e.g. a share that started Arth while start-up took over 10 seconds.
    const evaluateLock = () => {
      if (!lockEvaluated && !lockEvaluationInProgress) {
        setLockEvaluationInProgress(true);
        if (shouldShowLock()) {
          setAwaitingUnlock(true);
          setLockPending(true);
        }
        setLockEvaluated(true);
        setLockEvaluationInProgress(false);
      }
    };

    evaluateLock();

    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") evaluateLock();
    });
    return () => sub.remove();
  }, [dbReady, minSplashDone, lockEvaluated, lockEvaluationInProgress]);

  // Open the lock screen once the navigator exists; the splash covers the screen until then.
  useEffect(() => {
    if (!lockPending || !lockEvaluated) return;
    let tries = 0;
    let timer: ReturnType<typeof setTimeout>;
    const go = () => {
      try {
        // Keep the splash over Home until the lock screen has drawn, or Home shows for a moment
        // between the splash going and the lock screen arriving. The lock screen says when it is
        // laid out; the timer is only a backup.
        onLockScreenShown(() => {
          clearTimeout(timer);
          setLockPending(false);
        });
        routerRef.current?.replace("/(lock)/lock");
        timer = setTimeout(() => {
          onLockScreenShown(null);
          setLockPending(false);
        }, 3000);
      } catch (e) {
        // Navigator not ready on this frame yet.
        if (++tries < 20) timer = setTimeout(go, 50);
        else {
          logger.warn("Couldn't open the lock screen:", e);
          setAwaitingUnlock(false);
          setLockPending(false);
        }
      }
    };
    timer = setTimeout(go, 0);
    return () => {
      clearTimeout(timer);
      onLockScreenShown(null);
    };
  }, [lockPending, lockEvaluated]);

  // Something handed over by another app - a backup opened with Arth (parked by
  // app/+native-intent.tsx), a screenshot or message shared to Arth (below) - opens once the app is
  // ready: after the splash, and after the lock screen when that's showing (the lock screen opens
  // it itself on unlock). Also when it arrives while Arth is already running.
  useEffect(() => {
    if (!dbReady || !minSplashDone || !lockEvaluated) return;
    // Every timer this effect starts, so none fires after the layout is gone (a share can rebuild
    // Arth's screen while one is waiting) and calls into a navigator that no longer exists.
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const later = (fn: () => void, ms: number) => {
      const t = setTimeout(() => {
        timers.delete(t);
        fn();
      }, ms);
      timers.add(t);
    };
    // The navigator can still be mounting (Arth just started, or its screen is being rebuilt):
    // navigating then threw "Attempted to navigate before mounting the Root Layout" and closed the
    // app. Wait for it instead.
    const navigate = (go: () => void, attempt = 0) => {
      try {
        go();
      } catch (e) {
        if (attempt < 30) later(() => navigate(go, attempt + 1), 100);
        else logger.warn("Couldn't open the shared item:", e);
      }
    };
    const open = () => {
      if (!hasIncoming() || !routerRef.current) return;
      if (getFlag("v15_biometric_lock") && shouldShowLock()) {
        // The lock screen opens the item itself after unlocking.
        navigate(() => routerRef.current?.replace("/(lock)/lock"));
        return;
      }
      const item = takeIncoming();
      if (item) navigate(() => routerRef.current?.push(hrefForIncoming(item) as Href));
    };
    // iPhone: "Review bank message in Arth" opens Arth and leaves a request to show what it read.
    const checkOpenRequest = () => {
      if (takeOpenRequest()) setIncoming({ kind: "bank-messages" });
    };
    checkOpenRequest();
    const appState = AppState.addEventListener("change", (s) => {
      if (s === "active") checkOpenRequest();
    });
    // After the first screen has settled.
    later(open, 300);
    const off = onIncoming(() => later(open, 300));
    return () => {
      timers.forEach(clearTimeout);
      off();
      appState.remove();
    };
  }, [dbReady, minSplashDone, lockEvaluated]);

  // Handle notification tap → deep-link to the target screen
  // Whitelist of valid deep-link screens to prevent arbitrary navigation
  const ALLOWED_SCREENS = ALLOWED_DEEP_LINK_SCREENS;
  useEffect(() => {
    const handled = new Set<string>();
    const onResponse = (response: Notifications.NotificationResponse) => {
        // One tap, once: a tap that started Arth can come both from the listener and from the
        // last-response check below.
        const id = response.notification.request.identifier;
        if (handled.has(id)) return;
        handled.add(id);
        // Approve / Reject tapped while Arth is in the foreground (the background case goes to
        // the TaskManager task in services/transaction-alerts.ts). No navigation for these.
        if (response.actionIdentifier === "approve" || response.actionIdentifier === "reject") {
          void handleAlertAction(response.actionIdentifier, response.notification.request.content.data);
          return;
        }
        const screen = response.notification.request.content.data?.screen;
        if (!screen || typeof screen !== "string" || !routerRef.current || !ALLOWED_SCREENS.has(screen)) {
          return;
        }
        // A tap that starts Arth can arrive before the navigator has mounted; wait for it rather
        // than throw ("Attempted to navigate before mounting the Root Layout").
        const navigate = (go: () => void, attempt = 0) => {
          try {
            go();
          } catch (e) {
            if (attempt < 30) setTimeout(() => navigate(go, attempt + 1), 100);
            else logger.warn("Couldn't open the notification's screen:", e);
          }
        };
        if (getFlag("v15_biometric_lock") && shouldShowLock()) {
          // Defer this navigation until after unlock instead of bypassing the
          // lock screen entirely — see services/biometric-lock.ts.
          setPendingDeepLink(screen);
          navigate(() => routerRef.current?.replace("/(lock)/lock"));
          return;
        }
        // Deep-link target, unknown until runtime.
        navigate(() => routerRef.current?.push(screen as Href));
    };
    const subscription = Notifications.addNotificationResponseReceivedListener(onResponse);
    // A tap that started Arth (e.g. the iPhone "bank message" notification) may have arrived
    // before the listener existed.
    try {
      const last = Notifications.getLastNotificationResponse();
      if (last) {
        Notifications.clearLastNotificationResponse();
        onResponse(last);
      }
    } catch (e) {
      logger.warn("Reading the notification that opened Arth failed:", e);
    }
    return () => subscription.remove();
  }, []);

  // Ensure splash screen is visible briefly for branding
  useEffect(() => {
    const timer = setTimeout(() => setMinSplashDone(true), 800);
    return () => clearTimeout(timer);
  }, []);

  // v15: redirect fresh installs into the onboarding wizard.
  // migrateExistingUser() stamps upgraders before this runs, so only genuine
  // fresh installs have a null stamp and get redirected. If that migration
  // check failed, we don't know whether this is a fresh install or an
  // existing user whose stamp-write failed — err on the side of not
  // interrupting an existing user with the wizard.
  useEffect(() => {
    if (!dbReady || !minSplashDone || !lockEvaluated) return;
    if (!getFlag("v15_onboarding_wizard")) return;
    if (migrationFailedRef.current) return;
    if (getOnboardingCompletedVersion()) return;
    if (!routerRef.current) return;
    routerRef.current.replace("/(onboarding)/welcome");
  }, [dbReady, minSplashDone, lockEvaluated]);

  // Household sync (Together): on open, on return, and after changes. No-op outside a household.
  useHouseholdSync(dbReady && minSplashDone);

  // Show error screen first if initialization failed
  if (initError) {
    return (
      <View style={{ flex: 1, backgroundColor: "#111111", padding: 32, paddingTop: 80 }}>
        <Text style={{ color: theme.danger, fontSize: 20, fontWeight: "bold", marginBottom: 16 }}>
          Database Init Failed
        </Text>
        <Text style={{ color: "#FFFFFF", fontSize: 14, marginBottom: 24 }}>
          This may be a temporary issue. Try again or close and reopen the app.
        </Text>
        <TouchableOpacity
          onPress={retryInit}
          style={{ backgroundColor: "#134E4A", padding: 14, borderRadius: 10, alignItems: "center", marginBottom: 12 }}
        >
          <Text style={{ color: "#FFFFFF", fontWeight: "600" }}>Try again</Text>
        </TouchableOpacity>
        <TouchableOpacity
          onPress={() => BackHandler.exitApp()}
          style={{ borderWidth: 1, borderColor: "#374151", padding: 14, borderRadius: 10, alignItems: "center" }}
        >
          <Text style={{ color: theme.faintForeground, fontWeight: "600" }}>Close app</Text>
        </TouchableOpacity>
        {/* Shown in release too: the logger is silent there, so this is the only way to see why. */}
        <ScrollView style={{ marginTop: 16 }}>
          <Text selectable style={{ color: "#9CA3AF", fontSize: 12 }}>{initError}</Text>
        </ScrollView>
      </View>
    );
  }

  // Show splash screen during initialization
  if (!dbReady || !minSplashDone || !lockEvaluated) {
    return <SplashScreen step={initStep} />;
  }

  return (
    <ErrorBoundary>
    <AppFontProvider>
    <AlertProvider>
    <GestureHandlerRootView style={{ flex: 1 }}>
    <ToastProvider>
    <ThemeProvider value={navigationTheme}>
      <StatusBar style="auto" />
      {/* Every screen slides in from the right (see useStackScreenOptions); task screens that
          open on top - add/edit expense, the AI assistant - rise from the bottom instead. */}
      <Stack screenOptions={{ animation: "ios_from_right" }}>
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        {/* Was unregistered, so it fell through to expo-router's default chrome. */}
        <Stack.Screen name="transfer" options={{ headerShown: false }} />
        <Stack.Screen name="search" options={{ headerShown: false }} />
        <Stack.Screen
          name="settings"
          options={{ headerShown: false }}
        />
        <Stack.Screen
          name="expense"
          options={{ headerShown: false, presentation: "modal", animation: "slide_from_bottom" }}
        />
        <Stack.Screen
          name="budget"
          options={{ headerShown: false }}
        />
        <Stack.Screen
          name="together"
          options={{ headerShown: false }}
        />
        <Stack.Screen
          name="summary"
          options={{ headerShown: false }}
        />
        <Stack.Screen
          name="goals"
          options={{ headerShown: false }}
        />
        {/* Check-in decks bring their own Stack (app/check-in/_layout.tsx). */}
        <Stack.Screen name="check-in" options={{ headerShown: false }} />
        <Stack.Screen
          name="hisaab"
          options={{ headerShown: false }}
        />
        <Stack.Screen
          name="insights"
          options={{ headerShown: false }}
        />
        <Stack.Screen
          name="reconciliation"
          options={{ headerShown: false }}
        />
        <Stack.Screen
          name="demat"
          options={{ headerShown: false }}
        />
        <Stack.Screen
          name="simulator"
          options={{ headerShown: false }}
        />
        <Stack.Screen
          name="loans"
          options={{ headerShown: false }}
        />
        <Stack.Screen
          name="investments"
          options={{ headerShown: false }}
        />
        <Stack.Screen
          name="(onboarding)"
          options={{ headerShown: false, gestureEnabled: false }}
        />
        <Stack.Screen
          name="(lock)"
          // No fade: fading in, it let Home show through behind it while unlocking.
          options={{ headerShown: false, gestureEnabled: false, animation: "none" }}
        />
        <Stack.Screen
          name="vault"
          options={{ headerShown: false }}
        />
      </Stack>
      {lockPending && (
        <View style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}>
          <SplashScreen step={initStep} />
        </View>
      )}
    </ThemeProvider>
    </ToastProvider>
    </GestureHandlerRootView>
    </AlertProvider>
    </AppFontProvider>
    </ErrorBoundary>
  );
}
