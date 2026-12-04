# Reconciliation / Account Ledger / Balance Chain

[← back to Feature Map](../FEATURE_MAP.md)

## In plain English

**Banks and wallets (migration 102):** a balance the user confirms is a *checkpoint*: true at that moment, whatever Arth had seen. Every later balance counts forward from the latest one before it. Transactions dated before a checkpoint, added or edited at any time, can't move it or anything after it; they only change its "unexplained difference", which is worked out on each read and never stored. With no checkpoint, the bank's latest message is an *estimate*; without that the balance is *not set* (null), never a sum from ₹0. Pensions and deposits use the same calculation but start from ₹0. Nothing is written when a screen reads a balance. The month-chain description below now applies to **credit cards only**.

Every account (bank, credit card, wallet, demat, pension, loan) has a running balance per month. Think of it like a chain: each month's **opening balance** = last month's **closing balance**. The app builds this chain forward from whenever you first told it a starting balance ("seeded" the account).

The closing balance formula depends on account type:
- **Savings / wallet / pension / loan**: closing = opening − what you spent + what you got credited − transfers out + transfers in ± manual adjustments. (Spending *reduces* the balance, like a real bank account.)
- **Credit card**: closing = opening + what you spent − what you got credited (refunds) + transfers out (bill payments leaving this "pool") − transfers in ± adjustments. (Spending *increases* what you owe — opposite sign from a savings account, because a credit card balance represents debt, not cash. It resets to 0 at the start of each billing cycle.)

If you haven't told the app a starting balance for an account yet ("unseeded"), it instead walks forward from the very first transaction it can find for that account, assuming the balance started at zero.

**Adding a credit or transfer manually:** if you're viewing a past month and tap "Add Credit"/"Add Transfer" from the floating button, the date defaults to the 1st of *that* month — not today. (If you're viewing the current month, it defaults to today.) This is deliberate: it stops a credit from silently landing in the wrong month.

## The #1 symptom: balance is right, transaction list is empty

This is a crash, not a data problem. The account-ledger screen sets the balance numbers *first*, then loads the transaction rows in a second step. If anything throws an error in that second step — most often a database query asking for a column that doesn't exist on that particular table — the balance you already see stays on screen, but the transaction list never gets filled in. It looks like "data went missing" but no data was actually lost.

When this happens, tell Claude: which account, which month, what type of account (savings/CC/wallet/demat/pension). That narrows down which of the three queries (transactions, credits, or transfers) is the one throwing.

## Technical

**Files:**
- `app/reconciliation/account-ledger.tsx` — the screen; the `useDataRefresh` load callback here is the single most error-prone spot in the app. Order: fetch accounts → determine seeded/unseeded → set header balance numbers → run 3 parallel queries (expenses+adjustments, credits, transfers) → resolve account/person name lookups → merge into one list → sort → display.
- `services/balance-book.ts` — the one calculation for every non-card balance (`getBalanceBook`, `monthOf`, `closingOf`, `getUnexplainedGaps`). Read only.
- `services/balance-checkpoints.ts` — writes: `confirmBalance`, `setBalanceAtStartOf`, `removeCheckpoint`, `markInConfirmedBalance`, and the old-versus-new review (`getCarriedBalances`).
- `database/carry-over-balances.ts` — the move from saved openings: keeps this month's figure as a `carried` checkpoint where a fresh count differs. Runs in migration 102 and after restoring an older backup.
- `__tests__/integration/balance-checkpoints.test.ts` — includes the test that fails if two screens disagree.
- `services/account-balance.ts` — `isAccountSeeded`, `getMonthBalanceSummary` (seeded path, includes self-heal re-anchoring to previous month's actual closing if not manually overridden), `computeUnseededBalance` (unseeded path, chains from earliest activity at opening=0), `getOrCreateMonthBalance` (intentionally **not recursive** — see Don'ts below).
- `services/account-credit.ts`, `services/account-transfer.ts` — credits and transfers.
- `services/financial-account.ts` — account CRUD, SMS account linking.

**Tables:** `financial_accounts`, `account_month_balances` (opening balance anchor per account+month, UNIQUE constraint), `expenses` (nature = `realized`/`credit`/`ledger_adjustment`/`forecast`), `account_transfers`.

**Don't:**
- Work out a bank or wallet balance anywhere but `balance-book.ts`, or add one up from ₹0.
- Write an adjustment entry to correct a bank or wallet: call `confirmBalance`.
- Make `getOrCreateMonthBalance` recursive — a past attempt hit UNIQUE constraint errors that broke "no transactions show" across *all* accounts, not just one.
- Seed `account_month_balances` from `addCredit` — same root cause, surprise inserts collide with the chain.
- Add `minMonth`/`maxMonth` bounds to the ledger's PeriodNavigator — several reconciliation screens are intentionally unbounded for free navigation.
- Assume a column on `expenses` exists just because the same-named column exists on `account_transfers` — they're sibling tables added by different migrations.
