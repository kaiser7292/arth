import * as Haptics from "expo-haptics";
import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState, View } from "react-native";
import { AccountPickerSheet } from "@/components/expense/AccountPickerSheet";
import { CatchUpCardView } from "@/components/expense/catch-up/CatchUpCardView";
import { formatDateForDisplay } from "@/utils/expense-validation";
import { CatchUpDone } from "@/components/expense/catch-up/CatchUpDone";
import { CategoryPickerSheet } from "@/components/expense/catch-up/CategoryPickerSheet";
import { SwipeDeck, type SwipeDeckHandle } from "@/components/expense/catch-up/SwipeDeck";
import { Button, Card, LoadingState, ScreenContainer, SelectSheet, Sheet, Text, useToast } from "@/components/ui";
import type { FooterAction } from "@/components/check-in/CheckInDeck";
import { DeckFooter, DeckProgress } from "@/components/check-in/CheckInDeck";
import { DEFAULT_USER_ID } from "@/constants/app";
import { TYPE_ICONS } from "@/constants/icons";
import type { Category } from "@/services/category";
import { getCategories } from "@/services/category";
import type { CatchUpCard, CatchUpLogEntry, CatchUpOutcome } from "@/services/catch-up";
import {
  DeferredAction,
  approvedAmounts,
  buildCatchUpDeck,
  deckProgress,
  findSameMerchantCards,
  mergeSiblingKeys,
  needsSourceAccount,
  nextLiveIndex,
  splitDuplicateGroup,
  summarizeLog,
} from "@/services/catch-up";
import {
  approveBatchWithCategory,
  approveWithCategory,
  assignCategory,
  removeCardSplit,
  saveCardSplit,
} from "@/services/catch-up-actions";
import { clearMoneyEvent } from "@/services/money-events";
import { MONEY_EVENT_META } from "@/components/expense/money-event-meta";
import { dismissDuplicateGroup } from "@/services/duplicate-detection";
import type { Expense, SplitConfig } from "@/services/expense";
import {
  approveCcRepaymentCredit,
  bulkAssignCategory,
  getExpenseById,
  rejectExpense,
  rejectExpenses,
  resolveMatchAlreadyCaptured,
  resolveMatchBothDifferent,
  resolveMatchRealize,
  updateExpense,
} from "@/services/expense";
import type { FinancialAccount } from "@/services/financial-account";
import { getActiveAccounts } from "@/services/financial-account";
import type { HisaabPersonWithBalance } from "@/services/hisaab";
import { createPerson, getPersonsWithBalances } from "@/services/hisaab";
import { getDistinctMerchantNames } from "@/services/merchant-alias";
import type { PaymentMode } from "@/services/payment-mode";
import { getPaymentModes } from "@/services/payment-mode";
import { getReviewQueueSnapshot } from "@/services/review-queue-snapshot";
import { categorizeByMerchant } from "@/services/smart-categorizer";
import { aiSuggestions, answerAiJob } from "@/services/ai/jobs";
import { setAiSetupPending } from "@/services/ai-share";
import { acceptMergeOffer, dismissMergeOffer } from "@/services/ai/tasks/merchant-merge";
import { acceptTemplateOffer, dismissTemplateOffer } from "@/services/ai/tasks/graduate-template";
import { loadCatchUpAiItems, NO_AI_ITEMS } from "@/services/catch-up-ai";
import { loadCatchUpEmailDetails } from "@/services/catch-up-email";
import { acceptSuggestions, skipSuggestions } from "@/services/email/suggestions";
import { bumpDataVersion } from "@/services/settings";
import { contextAction, type PaymentContext } from "@/services/ai/tasks/payment-context";
import { reconcilePresentedAlerts } from "@/services/transaction-alerts";
import { formatError } from "@/utils/error-message";
import { formatAmount } from "@/utils/format";
import { logger } from "@/utils/logger";
import { LoadFailedBanner } from "@/components/ui/ListToolbar";

/** Matches the Toast's default duration when it carries an action, so Undo never outlives the hold. */
const UNDO_WINDOW_MS = 6000;

interface BatchOffer {
  kind: "pending" | "uncategorized";
  expenses: Expense[];
  categoryId: string | null;
  merchant: string;
}

interface UndoPoint {
  index: number;
  resolvedAdded: string[];
  logLength: number;
}

/**
 * Catch Up — the review queue one card at a time.
 *
 * Swipe right = the card's main action (approve / same payment / keep newest / categorize),
 * swipe left = skip (stays in the queue). Every action is held for UNDO_WINDOW_MS before it is
 * written (see DeferredAction), so Undo is exact rather than a best-effort reversal.
 *
 * The deck is built once on open. Actions don't reload it; instead `resolved` tracks rows that
 * earlier actions already dealt with, and cards whose rows are all resolved are skipped over.
 */
export default function CatchUpScreen() {
  const router = useRouter();
  const toast = useToast();

  const [loading, setLoading] = useState(true);
  const [deck, setDeck] = useState<CatchUpCard[]>([]);
  const [index, setIndex] = useState(0);
  const [resolved, setResolved] = useState<Set<string>>(new Set());
  const [log, setLog] = useState<CatchUpLogEntry[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [accounts, setAccounts] = useState<FinancialAccount[]>([]);
  const [paymentModes, setPaymentModes] = useState<PaymentMode[]>([]);
  const [merchantNames, setMerchantNames] = useState<string[]>([]);
  const [persons, setPersons] = useState<HisaabPersonWithBalance[]>([]);

  // Category per expense: what the smart categorizer suggests, and what the user picked on the card.
  const [suggestions, setSuggestions] = useState<Record<string, string | null>>({});
  const [picked, setPicked] = useState<Record<string, string>>({});

  const [picker, setPicker] = useState<{ commit: boolean } | null>(null);
  const [ccPickerOpen, setCcPickerOpen] = useState(false);
  const [descriptionOpen, setDescriptionOpen] = useState(false);
  const [merchantOpen, setMerchantOpen] = useState(false);
  /** The transaction whose original message is showing in the drawer. */
  const [messageFor, setMessageFor] = useState<Expense | null>(null);
  const [paymentModeOpen, setPaymentModeOpen] = useState(false);
  const [savingDescription, setSavingDescription] = useState(false);
  const [splitOpen, setSplitOpen] = useState(false);
  const [savingSplit, setSavingSplit] = useState(false);
  const [batchOffer, setBatchOffer] = useState<BatchOffer | null>(null);

  const deferred = useRef(
    new DeferredAction(UNDO_WINDOW_MS, (e) => {
      logger.error("Catch up: commit failed", e);
      toast("Couldn't save that change: " + formatError("Save", e), { tone: "danger" });
    }),
  ).current;
  const undoPoint = useRef<UndoPoint | null>(null);
  const logRef = useRef<CatchUpLogEntry[]>([]);
  logRef.current = log;
  const deckRef = useRef<CatchUpCard[]>([]);
  deckRef.current = deck;
  const editingId = useRef<string | null>(null);
  const swipeRef = useRef<SwipeDeckHandle>(null);
  // The card Undo brought back slides in from the right instead of rising from the stack.
  const undoneKey = useRef<string | null>(null);
  // Field edits made on the card (description, merchant, payment mode) are written straight away;
  // this chains them so "Edit or split" can wait for every one before the edit screen reads the row.
  const fieldWrites = useRef<Promise<void>>(Promise.resolve());
  const descriptionDraft = useRef<{ id: string; text: string } | null>(null);

  // ── Load once ──
  const [loadFailed, setLoadFailed] = useState(false);
  useEffect(() => {
    (async () => {
      try {
        const [snapshot, cats, accts, modes, merchants, people, aiItems, emailDetails] = await Promise.all([
          getReviewQueueSnapshot(DEFAULT_USER_ID),
          getCategories(DEFAULT_USER_ID),
          getActiveAccounts(DEFAULT_USER_ID),
          getPaymentModes(DEFAULT_USER_ID),
          getDistinctMerchantNames(DEFAULT_USER_ID).catch(() => [] as string[]),
          getPersonsWithBalances(DEFAULT_USER_ID).catch(() => [] as HisaabPersonWithBalance[]),
          // What the AI has waiting for a decision (docs/AI_HUB_PROPOSAL.md §3).
          loadCatchUpAiItems().catch(() => NO_AI_ITEMS),
          // Details a bank email has for a transaction (Settings → Bank emails lists the same).
          loadCatchUpEmailDetails(),
        ]);
        setDeck(buildCatchUpDeck(snapshot, aiItems, emailDetails));
        setCategories(cats);
        setAccounts(accts);
        setPaymentModes(modes);
        setMerchantNames(merchants);
        setPersons(people);
        setLoadFailed(false);
      } catch (e) {
        setLoadFailed(true);
        logger.error("Catch up: load failed", e);
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  // Anything still held gets written when the screen goes away or the app is backgrounded.
  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => {
      if (s !== "active") void deferred.flush();
    });
    return () => {
      sub.remove();
      // Commit, then take down notification alerts for anything just reviewed here.
      void deferred.flush().then(() => reconcilePresentedAlerts()).catch(() => {});
    };
  }, [deferred]);

  const categoryMap = useMemo(() => new Map(categories.map((c) => [c.id, c])), [categories]);
  const accountMap = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);
  const paymentModeMap = useMemo(() => new Map(paymentModes.map((m) => [m.id, m])), [paymentModes]);

  const currentIdx = nextLiveIndex(deck, index, resolved);
  const card = currentIdx >= 0 ? deck[currentIdx] : null;
  const cardExpense = card && (card.kind === "pending" || card.kind === "uncategorized") ? card.expense : null;

  // A half-filled split belongs to the card it was opened on.
  const cardKey = card?.key ?? null;
  useEffect(() => {
    setSplitOpen(false);
  }, [cardKey]);

  // Fetch a suggestion for the card on screen (the SMS pipeline may already have set one).
  /** Cards whose suggested category came from on-device AI. */
  const [aiCategoryIds, setAiCategoryIds] = useState<Set<string>>(new Set());
  /** On-device AI's idea of what each card's payment was (null: none, or dismissed). */
  const [aiContext, setAiContext] = useState<Record<string, PaymentContext | null>>({});
  // A bill someone in the household recorded as paid by me: say so, since approving files it there.
  const [householdNotes, setHouseholdNotes] = useState<Record<string, string | null>>({});
  useEffect(() => {
    if (!cardExpense || card?.kind !== "pending" || cardExpense.split_hisaab_entry_id || cardExpense.id in householdNotes) return;
    const id = cardExpense.id;
    import("@/services/household/paid-bills")
      .then((m) => m.billForExpense(id))
      .then((b) =>
        setHouseholdNotes((n) => ({
          ...n,
          [id]: b
            ? `${b.from} recorded this${b.merchant ? ` at ${b.merchant}` : ""}: they owe you ${formatAmount(b.owed)}. Approving links it to their entry.`
            : null,
        })),
      )
      .catch(() => setHouseholdNotes((n) => ({ ...n, [id]: null })));
  }, [card?.kind, cardExpense, householdNotes]);
  useEffect(() => {
    if (!cardExpense || cardExpense.id in aiContext) return;
    const id = cardExpense.id;
    aiSuggestions<PaymentContext>("context", [id])
      .then((m) => setAiContext((c) => ({ ...c, [id]: m.get(id) ?? null })))
      .catch(() => setAiContext((c) => ({ ...c, [id]: null })));
  }, [cardExpense, aiContext]);
  useEffect(() => {
    if (!cardExpense || cardExpense.id in suggestions) return;
    const id = cardExpense.id;
    if (cardExpense.category_id) {
      setSuggestions((s) => ({ ...s, [id]: cardExpense.category_id }));
      return;
    }
    categorizeByMerchant(DEFAULT_USER_ID, cardExpense.merchant_name)
      .then(async (r) => {
        if (r.categoryId) return setSuggestions((s) => ({ ...s, [id]: r.categoryId }));
        // No mapping or rule knows this merchant: on-device AI's pick, if it made one.
        const ai = await aiSuggestions<{ categoryId: string }>("category", [id]).catch(() => new Map<string, { categoryId: string }>());
        // Only a category that still exists (it may have been deleted since the AI answered).
        const aiPick = ai.get(id)?.categoryId ?? null;
        const pick = aiPick && categoryMap.has(aiPick) ? aiPick : null;
        if (pick) setAiCategoryIds((s) => new Set(s).add(id));
        setSuggestions((s) => ({ ...s, [id]: pick }));
      })
      .catch(() => setSuggestions((s) => ({ ...s, [id]: null })));
  }, [cardExpense, suggestions, categoryMap]);

  const categoryFor = useCallback(
    // Credits: your pick or their own category — merchant suggestions are tuned for spending.
    (e: Expense): string | null =>
      e.nature === "credit" ? picked[e.id] ?? e.category_id ?? null : picked[e.id] ?? suggestions[e.id] ?? e.category_id ?? null,
    [picked, suggestions],
  );

  // Back from the edit screen: the row may have been approved, deleted or re-categorized there.
  // Back from pasting the assistant's reply: it may have added categories and filed or approved
  // rows the deck still holds. Read both again, and set aside cards the reply already dealt with.
  const replyOpened = useRef(false);
  useFocusEffect(
    useCallback(() => {
      if (!replyOpened.current) return;
      replyOpened.current = false;
      Promise.all([getCategories(DEFAULT_USER_ID), getReviewQueueSnapshot(DEFAULT_USER_ID)])
        .then(([cats, snapshot]) => {
          setCategories(cats);
          const pending = new Set(snapshot.pending.map((e) => e.id));
          const uncategorized = new Set(snapshot.uncategorized.map((e) => e.id));
          const done = deckRef.current
            .filter((c) => (c.kind === "pending" && !pending.has(c.expense.id)) || (c.kind === "uncategorized" && !uncategorized.has(c.expense.id)))
            .map((c) => (c.kind === "pending" || c.kind === "uncategorized" ? c.expense.id : ""));
          if (done.length > 0) setResolved((r) => new Set([...r, ...done]));
        })
        .catch((e) => logger.warn("Catch up: reload after the AI reply failed", e));
    }, []),
  );

  useFocusEffect(
    useCallback(() => {
      const id = editingId.current;
      if (!id) return;
      editingId.current = null;
      getExpenseById(id)
        .then((fresh) => {
          const target = deckRef.current.find(
            (c) => (c.kind === "pending" || c.kind === "uncategorized") && c.expense.id === id,
          );
          if (!target) return;
          const handled =
            !fresh ||
            fresh.deleted_at != null ||
            (target.kind === "pending" && fresh.status !== "pending_review") ||
            (target.kind === "uncategorized" && fresh.category_id != null);
          if (handled) {
            setResolved((r) => new Set(r).add(id));
            // What was done on the edit screen counts in the summary like a swipe would: an
            // approval there (often after changing the amount or splitting) adds what was saved.
            const index = deckRef.current.indexOf(target);
            const entry: CatchUpLogEntry =
              !fresh || fresh.deleted_at != null || fresh.status === "rejected"
                ? { index, outcome: "rejected", count: 1, approvedSpend: 0 }
                : target.kind === "pending" && fresh.status === "approved"
                  ? { index, outcome: "approved", count: 1, ...approvedAmounts([fresh]) }
                  : { index, outcome: "resolved", count: 1, approvedSpend: 0 };
            setLog((l) => [...l, entry]);
          } else {
            setDeck((prev) => prev.map((c) => (c === target ? ({ ...c, expense: fresh } as CatchUpCard) : c)));
          }
          setPicked((p) => {
            // Still the category picked on the card: keep it, so approving still teaches it.
            if (fresh && p[id] != null && fresh.category_id === p[id]) return p;
            const { [id]: _, ...rest } = p;
            return rest;
          });
          setSuggestions((s) => {
            const { [id]: _, ...rest } = s;
            return rest;
          });
        })
        .catch(() => {});
    }, []),
  );

  const queueWrite = useCallback((write: () => Promise<void>): Promise<void> => {
    const run = fieldWrites.current.then(write);
    // The chain itself never rejects, so one failed write doesn't block the next.
    fieldWrites.current = run.catch(() => {});
    return run;
  }, []);

  const patchCardExpense = useCallback((id: string, patch: Partial<Expense>) => {
    setDeck((prev) =>
      prev.map((c) =>
        (c.kind === "pending" || c.kind === "uncategorized") && c.expense.id === id
          ? ({ ...c, expense: { ...c.expense, ...patch } } as CatchUpCard)
          : c,
      ),
    );
  }, []);

  // ── Merchant / payment mode, edited in place ──
  // Written straight away like the description: edits, not decisions.
  const saveMerchant = useCallback(
    async (text: string) => {
      if (!cardExpense) return;
      const id = cardExpense.id;
      const next = text.trim() || null;
      if (next === (cardExpense.merchant_name?.trim() || null)) return;
      try {
        await queueWrite(() => updateExpense(id, { merchant_name: next }));
        patchCardExpense(id, { merchant_name: next });
        if (next && !merchantNames.includes(next)) setMerchantNames((m) => [next, ...m]);
        // A new merchant may mean a different category - re-suggest unless one was picked by hand.
        if (picked[id] == null && !cardExpense.category_id) {
          setSuggestions((s) => {
            const { [id]: _, ...rest } = s;
            return rest;
          });
        }
      } catch (e) {
        logger.error("Catch up: save merchant failed", e);
        toast("Couldn't save the merchant", { tone: "danger" });
      }
    },
    [cardExpense, queueWrite, patchCardExpense, merchantNames, picked, toast],
  );

  // The merchant field belongs to the card it was opened on.
  useEffect(() => {
    setMerchantOpen(false);
  }, [cardExpense?.id]);

  const savePaymentMode = useCallback(
    async (modeId: string) => {
      setPaymentModeOpen(false);
      if (!cardExpense || modeId === cardExpense.payment_mode_id) return;
      const id = cardExpense.id;
      try {
        await queueWrite(() => updateExpense(id, { payment_mode_id: modeId }));
        patchCardExpense(id, { payment_mode_id: modeId });
      } catch (e) {
        logger.error("Catch up: save payment mode failed", e);
        toast("Couldn't save the payment mode", { tone: "danger" });
      }
    },
    [cardExpense, queueWrite, patchCardExpense, toast],
  );

  // ── Description, edited in place ──
  // Written straight away (not held for undo like approve/reject): it's an edit, not a decision,
  // so it survives a skip and the card's later approve / categorize.
  // Takes the card's own id: the text box can lose focus after the deck has moved on, and the
  // text must land on the transaction it was typed for.
  const saveDescription = useCallback(
    async (id: string, text: string) => {
      const target = deck.find(
        (c): c is Extract<CatchUpCard, { kind: "pending" | "uncategorized" }> =>
          (c.kind === "pending" || c.kind === "uncategorized") && c.expense.id === id,
      )?.expense;
      if (!target) return;
      const next = text.trim() || null;
      if (next === (target.description?.trim() || null)) {
        setDescriptionOpen(false);
        return;
      }
      setSavingDescription(true);
      try {
        await queueWrite(() => updateExpense(id, { description: next }));
        if (descriptionDraft.current?.id === id) descriptionDraft.current = null;
        patchCardExpense(id, { description: next });
        setDescriptionOpen(false);
      } catch (e) {
        logger.error("Catch up: save description failed", e);
        toast("Couldn't save the description", { tone: "danger" });
      } finally {
        setSavingDescription(false);
      }
    },
    [deck, toast, queueWrite, patchCardExpense],
  );

  // ── Split, set up in place ──
  // Written straight away too, so it survives a skip. A pending item stays pending; rejecting
  // it later takes the split (and its Hisaab entry) away again.
  const writeSplit = useCallback(
    async (id: string, write: () => Promise<Expense | null>, failure: string) => {
      setSavingSplit(true);
      try {
        const out: { fresh: Expense | null } = { fresh: null };
        await queueWrite(async () => {
          out.fresh = await write();
        });
        if (out.fresh) patchCardExpense(id, out.fresh);
        setSplitOpen(false);
      } catch (e) {
        logger.error("Catch up: " + failure, e);
        toast(failure, { tone: "danger" });
      } finally {
        setSavingSplit(false);
      }
    },
    [queueWrite, patchCardExpense, toast],
  );

  const saveSplit = useCallback(
    (id: string, config: SplitConfig) =>
      writeSplit(
        id,
        () =>
          saveCardSplit(id, config, (b) =>
            toast(`${b.from} already recorded this. Linked to their entry: they owe you ${formatAmount(b.owed)}`),
          ),
        "Couldn't save the split",
      ),
    [writeSplit, toast],
  );

  const removeSplitFromCard = useCallback(
    (id: string) => writeSplit(id, () => removeCardSplit(id), "Couldn't remove the split"),
    [writeSplit],
  );

  const addPerson = useCallback(
    async (name: string): Promise<string | null> => {
      try {
        const id = await createPerson({ owner_user_id: DEFAULT_USER_ID, name });
        setPersons(await getPersonsWithBalances(DEFAULT_USER_ID));
        return id;
      } catch (e) {
        logger.error("Catch up: add person failed", e);
        toast("Couldn't add that person", { tone: "danger" });
        return null;
      }
    },
    [toast],
  );

  // ── Action plumbing ──

  const undo = useCallback(() => {
    const point = undoPoint.current;
    undoPoint.current = null;
    if (!point || !deferred.cancel()) {
      toast("Already saved - edit it from Transactions to change it.");
      return;
    }
    undoneKey.current = deckRef.current[point.index]?.key ?? null;
    setIndex(point.index);
    setResolved((r) => {
      const next = new Set(r);
      point.resolvedAdded.forEach((id) => next.delete(id));
      return next;
    });
    setLog(logRef.current.slice(0, point.logLength));
    setBatchOffer(null);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
  }, [deferred, toast]);

  const act = useCallback(
    (opts: {
      run: () => Promise<void>;
      outcome: CatchUpOutcome;
      count: number;
      approvedSpend?: number;
      approvedPaid?: number;
      resolvedIds: string[];
      message: string;
      /** Move to the next card. False for a "same again" batch, which acts on cards ahead. */
      advance?: boolean;
    }) => {
      const at = currentIdx;
      undoPoint.current = { index: at, resolvedAdded: opts.resolvedIds, logLength: logRef.current.length };
      setLog((l) => [
        ...l,
        { index: at, outcome: opts.outcome, count: opts.count, approvedSpend: opts.approvedSpend ?? 0, approvedPaid: opts.approvedPaid },
      ]);
      setResolved((r) => {
        const next = new Set(r);
        opts.resolvedIds.forEach((id) => next.add(id));
        return next;
      });
      if (opts.advance !== false) setIndex(at + 1);
      void deferred.schedule(opts.run);
      Haptics.notificationAsync(
        opts.outcome === "rejected" ? Haptics.NotificationFeedbackType.Warning : Haptics.NotificationFeedbackType.Success,
      ).catch(() => {});
      toast(opts.message, {
        tone: opts.outcome === "rejected" ? "danger" : "success",
        actionLabel: "Undo",
        onAction: undo,
        duration: UNDO_WINDOW_MS,
      });
    },
    [currentIdx, deferred, toast, undo],
  );

  const offerSameAgain = useCallback(
    (source: CatchUpCard, categoryId: string | null, alsoResolved: string[]) => {
      if (source.kind !== "pending" && source.kind !== "uncategorized") return;
      const after = new Set(resolved);
      alsoResolved.forEach((id) => after.add(id));
      const more = findSameMerchantCards(deck, currentIdx, source, after);
      // Uncategorized batches need a category to apply; pending ones can approve as-is.
      if (more.length === 0 || (source.kind === "uncategorized" && !categoryId)) {
        setBatchOffer(null);
        return;
      }
      setBatchOffer({
        kind: source.kind,
        expenses: more,
        categoryId,
        merchant: source.expense.merchant_name ?? "this merchant",
      });
    },
    [deck, currentIdx, resolved],
  );

  // ── Card actions ──

  const openCard = useCallback(
    async (id: string, act?: "money" | "withdraw" | "recurring" | "loan" | "invest" | "transfer") => {
      // The edit screen must see the committed state, not what's held for Undo.
      await deferred.flush();
      undoPoint.current = null;
      // ...and what the card shows: a description still being typed, and the category on the
      // chip (picked here or suggested), which otherwise only gets written on approve.
      const target = deckRef.current.find(
        (c): c is Extract<CatchUpCard, { kind: "pending" | "uncategorized" }> =>
          (c.kind === "pending" || c.kind === "uncategorized") && c.expense.id === id,
      )?.expense;
      try {
        const draft = descriptionDraft.current;
        if (target && draft?.id === id) {
          const text = draft.text.trim() || null;
          descriptionDraft.current = null;
          if (text !== (target.description?.trim() || null)) {
            await queueWrite(() => updateExpense(id, { description: text }));
            patchCardExpense(id, { description: text });
          }
          setDescriptionOpen(false);
        }
        // An on-device AI guess you haven't accepted isn't saved just because you opened the card.
        const aiGuessOnly = !!target && aiCategoryIds.has(id) && !(id in picked);
        const categoryId = target && !aiGuessOnly ? categoryFor(target) : null;
        if (target && categoryId && categoryId !== target.category_id) {
          await queueWrite(async () => {
            await bulkAssignCategory([id], categoryId);
          });
        }
        await fieldWrites.current;
      } catch (e) {
        logger.error("Catch up: save before edit failed", e);
      }
      editingId.current = id;
      router.push(act ? { pathname: "/expense/[id]", params: { id, act } } : `/expense/${id}`);
    },
    [deferred, router, queueWrite, patchCardExpense, categoryFor, aiCategoryIds, picked],
  );

  // "It's not an FD" / "It's not mine" / "It's not a SIP": drop the hint and approve as usual.
  const dismissMoneyEvent = useCallback(() => {
    if (!card || card.kind !== "pending" || !card.expense.money_event) return;
    const e = card.expense;
    setBatchOffer(null);
    const categoryId = categoryFor(e);
    act({
      run: async () => {
        await clearMoneyEvent(e.id);
        await approveWithCategory(e, categoryId, false);
      },
      outcome: "approved",
      count: 1,
      ...approvedAmounts([e]),
      resolvedIds: [e.id],
      message: `Approved ${e.merchant_name ?? "transaction"}`,
    });
  }, [card, act, categoryFor]);

  const primary = useCallback(
    (overrideCategory?: string) => {
      if (!card) return;
      setBatchOffer(null);
      switch (card.kind) {
        case "pending": {
          const e = card.expense;
          // FD / own-account / SIP: the action lives on the detail screen (FD sheet, account
          // and bucket pickers) — open it there, already on that step.
          if (e.money_event) {
            void openCard(e.id, "money");
            return;
          }
          if (needsSourceAccount(e)) {
            setCcPickerOpen(true);
            return;
          }
          const categoryId = overrideCategory ?? categoryFor(e);
          // Teaching "this merchant → this category" is for spending only.
          const taught = e.nature !== "credit" && (overrideCategory != null || picked[e.id] != null);
          act({
            run: () => approveWithCategory(e, categoryId, taught),
            outcome: "approved",
            count: 1,
            ...approvedAmounts([e]),
            resolvedIds: [e.id],
            message: `Approved ${e.merchant_name ?? "transaction"}`,
          });
          offerSameAgain(card, categoryId, [e.id]);
          return;
        }
        case "uncategorized": {
          const e = card.expense;
          const categoryId = overrideCategory ?? categoryFor(e);
          if (!categoryId) {
            setPicker({ commit: true });
            return;
          }
          const taught = overrideCategory != null || picked[e.id] != null;
          act({
            run: () => assignCategory([e], categoryId, taught),
            outcome: "resolved",
            count: 1,
            resolvedIds: [e.id],
            message: `Filed under ${categoryMap.get(categoryId)?.name ?? "category"}`,
          });
          offerSameAgain(card, categoryId, [e.id]);
          return;
        }
        case "match": {
          const { forecast, realized } = card.pair;
          act({
            run: () => resolveMatchRealize(forecast.id, realized.id, realized.date),
            outcome: "resolved",
            count: 1,
            resolvedIds: [forecast.id, realized.id],
            message: "Marked the forecast as paid",
          });
          return;
        }
        case "duplicate": {
          const { reject } = splitDuplicateGroup(card.group);
          const ids = reject.map((x) => x.id);
          act({
            run: () => rejectExpenses(ids),
            outcome: "rejected",
            count: ids.length,
            resolvedIds: ids,
            message: `Kept the newest, rejected ${ids.length}`,
          });
          return;
        }
        case "ai_reply": {
          // Paste opens the review screen; the card is done here either way. Until the reply is
          // applied or dismissed it comes back the next time Catch Up opens.
          const key = card.key;
          setResolved((r) => new Set(r).add(key));
          setIndex(currentIdx + 1);
          undoPoint.current = null;
          replyOpened.current = true;
          void deferred.flush().finally(() => router.push("/settings/ai-request?paste=1"));
          return;
        }
        case "ai_template": {
          const { offerKey, offer } = card;
          act({
            run: async () => {
              const { read } = await acceptTemplateOffer(offerKey, offer);
              bumpDataVersion();
              if (read > 0) toast(`Read ${read} waiting message${read === 1 ? "" : "s"} in this format. They're in Catch Up next time.`);
            },
            outcome: "resolved",
            count: 1,
            resolvedIds: [card.key],
            message: `Arth reads ${offer.label} by itself now`,
          });
          return;
        }
        case "email_details": {
          const ids = card.item.suggestions.map((s) => s.id);
          const title = card.item.title;
          act({
            run: async () => {
              const n = await acceptSuggestions(ids);
              if (n < ids.length) toast("Some details had changed since the email came, so they were left as they are.");
            },
            outcome: "resolved",
            count: 1,
            resolvedIds: [card.key],
            message: `Added the email's details to ${title}`,
          });
          return;
        }
        case "ai_merge": {
          const offer = card.offer;
          // Other "Same place?" cards naming either of these two go out of date with this merge.
          const siblings = mergeSiblingKeys(deckRef.current, card);
          act({
            run: async () => {
              await acceptMergeOffer(offer);
              bumpDataVersion();
            },
            outcome: "resolved",
            count: 1,
            resolvedIds: [card.key, ...siblings],
            message: `${offer.other.name} now shows as ${offer.keep.name}`,
          });
          return;
        }
      }
    },
    [card, act, categoryFor, picked, categoryMap, offerSameAgain, openCard, currentIdx, deferred, router, toast],
  );

  const skip = useCallback(() => {
    if (currentIdx < 0) return;
    setBatchOffer(null);
    setLog((l) => [...l, { index: currentIdx, outcome: "skipped", count: 0, approvedSpend: 0 }]);
    setIndex(currentIdx + 1);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
  }, [currentIdx]);

  const reject = useCallback(() => {
    if (!card || card.kind !== "pending") return;
    const e = card.expense;
    setBatchOffer(null);
    act({
      run: () => rejectExpense(e.id),
      outcome: "rejected",
      count: 1,
      resolvedIds: [e.id],
      message: `Rejected ${e.merchant_name ?? "transaction"}`,
    });
  }, [card, act]);

  const matchAlreadyCaptured = useCallback(() => {
    if (!card || card.kind !== "match") return;
    const { forecast, realized } = card.pair;
    act({
      run: () => resolveMatchAlreadyCaptured(forecast.id, realized.id),
      outcome: "resolved",
      count: 1,
      resolvedIds: [forecast.id, realized.id],
      message: "Kept the SMS, dropped the forecast",
    });
  }, [card, act]);

  const matchBothDifferent = useCallback(() => {
    if (!card || card.kind !== "match") return;
    const { forecast, realized } = card.pair;
    act({
      run: () => resolveMatchBothDifferent(forecast.id, realized.id),
      outcome: "resolved",
      count: 1,
      resolvedIds: [forecast.id, realized.id],
      message: "Kept both as separate payments",
    });
  }, [card, act]);

  const notDuplicates = useCallback(() => {
    if (!card || card.kind !== "duplicate") return;
    const group = card.group;
    act({
      run: async () => dismissDuplicateGroup(group.expenses),
      outcome: "resolved",
      count: 1,
      resolvedIds: [],
      message: "Marked as not duplicates",
    });
  }, [card, act]);

  /** The AI cards' second answer: "Not now", "Not the same", or a reply you won't paste. */
  const declineAi = useCallback(() => {
    if (!card) return;
    const key = card.key;
    if (card.kind === "ai_template") {
      const offerKey = card.offerKey;
      act({ run: () => dismissTemplateOffer(offerKey), outcome: "resolved", count: 1, resolvedIds: [key], message: "Arth won't ask about this format again" });
    } else if (card.kind === "ai_merge") {
      const offerKey = card.offer.key;
      act({ run: () => dismissMergeOffer(offerKey), outcome: "resolved", count: 1, resolvedIds: [key], message: "Kept as two places" });
    } else if (card.kind === "email_details") {
      const ids = card.item.suggestions.map((s) => s.id);
      act({ run: () => skipSuggestions(ids), outcome: "resolved", count: 1, resolvedIds: [key], message: "Kept the details as they were" });
    } else if (card.kind === "ai_reply") {
      act({ run: async () => setAiSetupPending(false), outcome: "resolved", count: 1, resolvedIds: [key], message: "Stopped waiting for the reply" });
    }
  }, [card, act]);

  const acceptBatch = useCallback(() => {
    const offer = batchOffer;
    if (!offer) return;
    setBatchOffer(null);
    const n = offer.expenses.length;
    const ids = offer.expenses.map((e) => e.id);
    if (offer.kind === "pending") {
      act({
        run: () => approveBatchWithCategory(offer.expenses, offer.categoryId),
        outcome: "approved",
        count: n,
        ...approvedAmounts(offer.expenses),
        resolvedIds: ids,
        message: `Approved ${n} more from ${offer.merchant}`,
        advance: false,
      });
    } else if (offer.categoryId) {
      const categoryId = offer.categoryId;
      act({
        run: () => assignCategory(offer.expenses, categoryId, false),
        outcome: "resolved",
        count: n,
        resolvedIds: ids,
        message: `Filed ${n} more from ${offer.merchant}`,
        advance: false,
      });
    }
  }, [batchOffer, act]);

  // Write the last action (still held for Undo) before leaving, so the screen we land on - usually
  // Home - loads the finished state instead of the one from before Catch Up's final card.
  const leaveAfterCommit = useCallback(
    (go: () => void) => {
      undoPoint.current = null;
      void deferred.flush().finally(go);
    },
    [deferred],
  );



  const onPickCategory = useCallback(
    (categoryId: string) => {
      const commit = picker?.commit ?? false;
      setPicker(null);
      if (!cardExpense) return;
      // A sub-category just made in the picker isn't in the list yet: read the list again.
      if (!categoryMap.has(categoryId)) getCategories(DEFAULT_USER_ID).then(setCategories).catch(() => {});
      setPicked((p) => ({ ...p, [cardExpense.id]: categoryId }));
      if (commit) primary(categoryId);
    },
    [picker, cardExpense, primary, categoryMap],
  );

  const onCcAccountSelected = useCallback(
    (fromAccountId: string) => {
      setCcPickerOpen(false);
      if (!card || card.kind !== "pending") return;
      const e = card.expense;
      act({
        run: () => approveCcRepaymentCredit(e.id, fromAccountId),
        outcome: "approved",
        count: 1,
        resolvedIds: [e.id],
        message: "Card repayment recorded",
      });
    },
    [card, act],
  );

  // ── Render ──

  const stats = summarizeLog(log);
  const progress = deckProgress(deck, currentIdx, resolved, new Set(log.map((l) => l.index)));
  const batchAmounts = batchOffer ? approvedAmounts(batchOffer.expenses) : null;

  if (loading) {
    return (
      <ScreenContainer padTop={false}>
        {loadFailed && <LoadFailedBanner />}
        <LoadingState message="Getting your queue ready…" icon="albums-outline" />
      </ScreenContainer>
    );
  }

  if (!card) {
    return (
      <ScreenContainer padTop={false}>
        {loadFailed && <LoadFailedBanner />}
        <CatchUpDone
          stats={stats}
          onViewSpending={() => leaveAfterCommit(() => router.replace("/(tabs)/budget"))}
          // Opened from the widget or a notification there is no screen behind Catch Up, and
          // router.back() did nothing: Done looked dead. Go Home instead.
          onClose={() => leaveAfterCommit(() => (router.canGoBack() ? router.back() : router.replace("/(tabs)")))}
        />
      </ScreenContainer>
    );
  }

  const eventMeta = card.kind === "pending" && card.expense.money_event ? MONEY_EVENT_META[card.expense.money_event] : null;
  const needsInput =
    eventMeta != null ||
    (card.kind === "pending" && needsSourceAccount(card.expense)) ||
    (card.kind === "uncategorized" && !categoryFor(card.expense));
  const primaryLabel =
    eventMeta
      ? eventMeta.primaryAction
      : card.kind === "pending"
      ? "Approve"
      : card.kind === "uncategorized"
        ? needsInput ? "Pick category" : "Save"
        : card.kind === "match"
          ? "Same payment"
          : card.kind === "duplicate"
            ? "Keep newest"
            : card.kind === "ai_reply"
              ? "Paste reply"
              : card.kind === "ai_template"
                ? "Learn it"
                : card.kind === "email_details"
                  ? "Add details"
                  : "Merge";

  const cardActions: FooterAction[] = [];
  if (card.kind === "pending" || card.kind === "uncategorized") {
    cardActions.push({
      label: "Edit or split",
      icon: "create-outline",
      onPress: () => void openCard(card.expense.id),
    });
  }
  if ((card.kind === "pending" || card.kind === "uncategorized") && card.expense.raw_source_text) {
    const e = card.expense;
    cardActions.push({ label: "Original message", icon: "chatbubble-ellipses-outline", onPress: () => setMessageFor(e) });
  }
  if (eventMeta) {
    cardActions.push({ label: eventMeta.dismissAction, icon: "checkmark-circle-outline", onPress: dismissMoneyEvent });
  }
  if (
    card.kind === "pending" &&
    card.expense.nature === "credit" &&
    !card.expense.money_event &&
    card.expense.account_id &&
    accountMap.get(card.expense.account_id)?.account_type !== "credit_card"
  ) {
    const id = card.expense.id;
    cardActions.push({ label: "Money back from an investment", icon: "trending-down-outline", onPress: () => void openCard(id, "withdraw") });
  }
  if (card.kind === "pending") {
    cardActions.push({ label: "Reject", icon: "close-circle-outline", role: "danger", onPress: reject });
  }
  if (card.kind === "match") {
    cardActions.push(
      { label: "Already captured", icon: "duplicate-outline", onPress: matchAlreadyCaptured },
      { label: "Different payments", icon: "git-branch-outline", role: "mutedForeground", onPress: matchBothDifferent },
    );
  }
  if (card.kind === "duplicate") {
    cardActions.push({ label: "Not duplicates", icon: "checkmark-done-outline", onPress: notDuplicates });
  }
  if (card.kind === "ai_reply") {
    cardActions.push(
      { label: "Share the file again", icon: "share-outline", onPress: () => void deferred.flush().finally(() => router.push("/settings/ai-request")) },
      { label: "Stop waiting for it", icon: "close-circle-outline", role: "mutedForeground", onPress: declineAi },
    );
  }
  if (card.kind === "ai_template") {
    cardActions.push({ label: "Not now", icon: "close-circle-outline", role: "mutedForeground", onPress: declineAi });
  }
  if (card.kind === "ai_merge") {
    cardActions.push({ label: "Not the same place", icon: "git-branch-outline", role: "mutedForeground", onPress: declineAi });
  }
  if (card.kind === "email_details") {
    const id = card.item.expenseId;
    cardActions.push(
      { label: "Open the transaction", icon: "open-outline", onPress: () => void openCard(id) },
      { label: "Keep as it is", icon: "close-circle-outline", role: "mutedForeground", onPress: declineAi },
    );
  }

  return (
    <ScreenContainer padTop={false}>
      {loadFailed && <LoadFailedBanner />}
      <DeckProgress position={progress.position} total={progress.total} />

      <View className="flex-1 px-4">
        {batchOffer && (
          <Card className="mb-3">
            <Text className="text-meta text-foreground">
              {batchOffer.kind === "pending" ? "Approve" : "File"} {batchOffer.expenses.length} more from{" "}
              <Text className="text-body font-semibold text-foreground">{batchOffer.merchant}</Text>
              {batchOffer.categoryId && categoryMap.get(batchOffer.categoryId)
                ? ` as ${categoryMap.get(batchOffer.categoryId)!.name}`
                : ""}
              {batchOffer.kind === "pending" && batchAmounts
                ? batchAmounts.approvedPaid !== batchAmounts.approvedSpend
                  ? ` (your share ${formatAmount(batchAmounts.approvedSpend)} of ${formatAmount(batchAmounts.approvedPaid)})`
                  : ` (${formatAmount(batchAmounts.approvedPaid)})`
                : ""}
              ?
            </Text>
            <View className="flex-row gap-3 mt-3">
              <View className="flex-1">
                <Button title="One by one" variant="outline" onPress={() => setBatchOffer(null)} />
              </View>
              <View className="flex-1">
                <Button title="Yes, all" onPress={acceptBatch} />
              </View>
            </View>
          </Card>
        )}

        <SwipeDeck
          ref={swipeRef}
          cardKey={card.key}
          peek={nextLiveIndex(deck, currentIdx + 1, resolved) >= 0}
          enterFrom={undoneKey.current === card.key ? "right" : "behind"}
          onSwipeRight={() => primary()}
          onSwipeLeft={skip}
          rightNeedsInput={needsInput}
          rightLabel={primaryLabel}
          enabled={!picker && !ccPickerOpen && !descriptionOpen && !merchantOpen && !messageFor && !splitOpen && !paymentModeOpen}
          fill
        >
          <CatchUpCardView
            card={card}
            categoryMap={categoryMap}
            accountMap={accountMap}
            paymentModeMap={paymentModeMap}
            categoryId={cardExpense ? categoryFor(cardExpense) : null}
            aiHint={(() => {
              const ctx = cardExpense ? aiContext[cardExpense.id] : null;
              // Settled another way since (a money event, paired as a transfer): nothing to suggest.
              if (!cardExpense || !ctx || cardExpense.money_event || cardExpense.reclassified_as_transfer === 1) return null;
              const id = cardExpense.id;
              const { label, act } = contextAction(ctx);
              return {
                label,
                // Not marked answered: backing out of the action leaves the hint for later.
                onPress: () => void openCard(id, act),
                onDismiss: () => {
                  answerAiJob("context", id, "dismissed").catch(() => {});
                  setAiContext((c) => ({ ...c, [id]: null }));
                },
              };
            })()}
            householdNote={cardExpense && !cardExpense.split_hisaab_entry_id ? householdNotes[cardExpense.id] : null}
            categoryByAi={
              !!cardExpense && aiCategoryIds.has(cardExpense.id) && !(cardExpense.id in picked) && !cardExpense.category_id
            }
            onPickCategory={() => setPicker({ commit: false })}
            onPickMerchant={() => setMerchantOpen(true)}
            editingMerchant={merchantOpen}
            merchantNames={merchantNames}
            onSaveMerchant={(name) => {
              setMerchantOpen(false);
              void saveMerchant(name);
            }}
            onCancelMerchant={() => setMerchantOpen(false)}
            onPickPaymentMode={() => setPaymentModeOpen(true)}
            onOpen={openCard}
            editingDescription={descriptionOpen}
            savingDescription={savingDescription}
            onEditDescription={() => setDescriptionOpen(true)}
            onSaveDescription={(id, text) => void saveDescription(id, text)}
            onDescriptionDraft={(id, text) => {
              descriptionDraft.current = { id, text };
            }}
            persons={persons}
            editingSplit={splitOpen}
            savingSplit={savingSplit}
            onEditSplit={() => setSplitOpen(true)}
            onCancelSplit={() => setSplitOpen(false)}
            onSaveSplit={(id, config) => void saveSplit(id, config)}
            onRemoveSplit={(id) => void removeSplitFromCard(id)}
            onAddPerson={addPerson}
            actions={cardActions}
          />
        </SwipeDeck>
      </View>

      {/* While you type on the card the keyboard needs the room: no footer under it. */}
      {!(descriptionOpen || merchantOpen) && (
      <DeckFooter
        hint={`Swipe right to ${primaryLabel.toLowerCase()} · left to skip`}
        // The buttons fling the card the way a swipe does (or open the picker it needs).
        onSkip={() => (swipeRef.current ? swipeRef.current.fling("left") : skip())}
        primaryLabel={primaryLabel}
        onPrimary={() => (swipeRef.current ? swipeRef.current.fling("right") : primary())}
      />
      )}

      {/* Just the message it came from: who sent it, when, and the text. */}
      <Sheet visible={messageFor != null} onClose={() => setMessageFor(null)}>
        {messageFor && (
          <View className="px-5 pb-6">
            <Text className="text-body font-semibold text-foreground">{messageFor.source_sms_address || "Message"}</Text>
            <Text className="text-label text-muted-foreground mt-0.5">{formatDateForDisplay(messageFor.date)}</Text>
            <Text className="text-meta text-foreground leading-6 mt-3" selectable>
              {messageFor.raw_source_text}
            </Text>
          </View>
        )}
      </Sheet>

      <CategoryPickerSheet
        visible={picker != null}
        categories={categories}
        selectedId={cardExpense ? categoryFor(cardExpense) : null}
        onSelect={onPickCategory}
        merchantName={cardExpense?.merchant_name}
        allowCreate
        onClose={() => setPicker(null)}
      />


      <SelectSheet
        visible={paymentModeOpen}
        title="Payment mode"
        options={paymentModes.map((m) => ({ value: m.id, label: m.name, icon: TYPE_ICONS[m.type] }))}
        value={cardExpense?.payment_mode_id ?? null}
        onChange={(modeId) => void savePaymentMode(modeId)}
        onClose={() => setPaymentModeOpen(false)}
      />

      <AccountPickerSheet
        visible={ccPickerOpen}
        title="Paid from which account?"
        onSelect={onCcAccountSelected}
        onClose={() => setCcPickerOpen(false)}
      />
    </ScreenContainer>
  );
}
