# Arth design principles

10 Dec 2026 · draft for the owner to review

Arth already has a design system: tokens in `constants/design-tokens.js`, shared parts in
`components/ui`, a gallery in `preview/`, and tests that stop screens drifting off it. What it
doesn't have is the *why* written in one place. The rules are spread across
`.context/DESIGN_SYSTEM.md`, `docs/UI_REVAMP_PLAN.md`, `docs/TRANSACTIONS_DESIGN_SYSTEM_PLAN.md`
and comments in the tokens file.

This page collects them. It is written in the same shape as a data-grid brief for a finance
product: who uses it, what hurts, the principles that follow, and what each one asks of the
design system. When two design options conflict, pick the one that better serves these
principles.

It changes no code. Where a principle isn't fully met today, it says so under **Gap**. Those
gaps are collected at the end as proposals, each for the owner to approve first.

---

## Who uses Arth

**1. The owner, moving off Excel.** Arth exists to replace a spreadsheet. This user wants every
number traceable, totals that tie, manual override on everything, and the speed of a spreadsheet:
that is why Arth has `=` formulas in amount fields, `>5000` in search, and statements that add up.

**2. A new Play Store user** (since Nov 2026). Less patient. Meets Arth through onboarding, SMS
consent and the first scan. Needs "here is your money" within a minute, and needs to trust that
nothing leaves the phone.

**3. A household member** (Together). Shares a budget, goals and some transactions with the head
of the household. Cares about *who added this*, *what is mine*, and *what is waiting for
approval*. Probably opens Arth less often than the head.

### How they behave

- A bank SMS arrives → they open Arth to approve it. Sessions are often 10–30 seconds.
- A quick glance at Home: on track? who owes me? anything to check?
- Month-end check-ins (bills, subscriptions, settle-up), a few minutes at a time.
- Bursts of planning around salary day, FY start (April) and tax season (Jan–Mar).
- They fix the machine's mistakes by hand, and expect the fix to stick.
- They open the app in public, so amounts may need to be hidden.

### What they're used to

| App | What it trains them to expect |
|---|---|
| Bank SMS | Every transaction announces itself. Typing feels like a failure. |
| GPay / PhonePe / CRED | Amount first, one confirm, an unmistakable success state |
| Splitwise and khata books | Who owes whom in one line, settled in a tap |
| Excel / Sheets | Their own categories, formulas, totals that tie, full control |
| INDmoney / ET Money | Net worth and investments at a glance |

---

## Pain points

Each pain point ends with what it asks of the design system.

1. **"Is this number right?"** A balance can come from a bank SMS, from the user's confirmation,
   or be an estimate. If they look the same, the user can't trust any of them.
   *Asks for:* a visible source on every balance, and "Balance not set" instead of a sum from ₹0.
2. **Automation I didn't ask for.** Auto-detected transactions, smart-rule categories and AI
   suggestions can be wrong.
   *Asks for:* a look for "not yet yours" that lasts until the user approves.
3. **Typing on a phone.**
   *Asks for:* confirm-first flows (SMS, screenshot, paste, share, voice), pre-filled forms, and
   pickers with recents.
4. **"Where did my money go?"**
   *Asks for:* totals that follow the filter and say what they include, and statements that add up.
5. **Forgotten dues.** EMIs, card bills, subscriptions, committed spends.
   *Asks for:* an "upcoming" state distinct from "spent", and overdue as the one loud state.
6. **Awkward money with people.**
   *Asks for:* Hisaab balances worded as sentences ("Priya owes you ₹3,550"), with settle in one step.
7. **Fear of breaking data.** Delete, merge duplicates, bulk reject, restore.
   *Asks for:* the scope stated before the action, undo, and the recycle bin.
8. **Shared money is confusing.** In a household, whose transaction is this, and who can change it?
   *Asks for:* an owner marker on shared items, and a pending-approval state.
9. **Prying eyes.**
   *Asks for:* hide amounts, app lock, masking in the recents screen.

---

## Principles

Seventeen principles in six groups. **Today** says where Arth already does this; **Gap** says
what isn't done yet.

### Space and scale

**1. Few big numbers, dense everything else.**
Each screen has one figure that matters, at `text-hero` (36) or `text-display` (28). Everything
else stays compact so rows don't wrap.
*Today:* the `TYPE` scale and its reasoning in `design-tokens.js` (bumping every size up a step
broke dense rows; making the few important figures large did not).

**2. Built for real volume.**
Years of SMS, thousands of rows, ₹1,25,00,000 amounts, long merchant names, 30 categories.
Nothing wraps inside a chip or button, nothing jumps, and lists stay smooth.
*Today:* "No wrapping inside buttons or chips" (UI revamp rules); month drawers; version-cached
reads.
*Gap:* the preview gallery shows sample data at typical sizes. Add stress rows (crore amounts,
40-character merchants, 200-row months) so breakage shows in `npm run preview`.

### Context and flow

**3. Never lose your place.**
Approving, editing, filtering or opening detail keeps the month, filter, scroll position and
selection. Back returns exactly where the user was.
*Today:* PeriodNavigator, saved filter views, the ledger FAB defaulting to the viewed month.

**4. Detail in layers.**
Row → sheet → screen, in that order of commitment. A **sheet** is for a quick choice or a short
form without much typing. A **screen** is for anything keyboard-heavy or multi-step.
*Gap:* the repo has gone both ways (`convert-bottom-sheets-to-pages`,
`convert-bottom-sheets-to-forms`, `bottom-sheet-alternative-research`). Write this rule into
`.context/DESIGN_SYSTEM.md` so the next screen doesn't reopen the question.

**5. Arth remembers.**
Filters, home cards, recent picks, the viewed month and display preferences persist without the
user saving anything.
*Today:* saved filter views, Customise home, recents in pickers, MMKV settings in the backup registry.

### Trust in numbers

**6. Money colour shows direction, not judgement.**
Spending is ink, money in is green, moving money between your own accounts is purple, and red is
only for over budget, overdue, failed or destructive.
*Today:* `MONEY` tones and `moneyTone()`.
*Gap:* the Play Store screenshots in `screenshots/` predate this: red day totals and "you owe"
amounts, green "Total Spent", red "Utilized". Regenerate them from `preview/shot-*.tsx`.

**7. Sums are statements that add up.**
Opening + in − out = closing, with each line saying how many and from when ("Money in · 2
credits"). A total always says what it covers: all, filtered, selected, this month.
*Today:* the account ledger statement, "Filtered total · 33 expenses", Budget hero.

**8. Every balance says where it came from.**
Bank message, your confirmation, or an estimate. When nothing is known: "Balance not set", never
₹0.
*Today:* the logic exists (`services/balance-book.ts`, `balance_checkpoints`).
*Gap:* there is no single visual treatment for the source. Define one source marker (icon and
words, e.g. "From HDFC SMS · 2 Dec", "You confirmed · 1 Dec", "Estimate") and use it everywhere
a balance appears.

**9. Nothing counts until you approve it.**
Anything Arth or an AI produced looks provisional until the user accepts it, and the reason is
one tap away ("Why this category?" → the smart rule or the AI).
*Today:* the review queue boundary, `ReadByAiChip`, `pending_review` status.
*Gap:* there is no colour role for "provisional". Pending items borrow `warning`, which is also
"partial" and "needs review". Add a semantic role for detected/suggested (the way a finance
design system keeps a separate AI colour until a person verifies it), so provisional and
warning stop looking the same.

**10. Nothing is lost; warn, don't block.**
Deletes go to the recycle bin; actions that can be undone offer undo; risky inputs (future
date, over the credit limit, low balance) warn and let the user continue.
*Today:* soft delete, `UndoBar`, `Toast`, "Use warnings instead of hard blocks"
(`artha-business-logic-deep-dive`).

### Speed and familiarity

**11. Confirm, don't type.**
SMS, screenshots, pasted messages, shared images and voice propose; the user confirms. Every form
arrives pre-filled from the merchant, the last entry or the message.
*Today:* Catch Up, Just arrived, from-screenshot, paste-message, merchant defaults marked "From
merchant".

**12. Respect spreadsheet muscle memory.**
`=` maths in amounts, `>5000` in search, statements, sortable lists, export. Introduce something
new only when it is clearly better.

**13. Thumb first.**
One primary action, reachable at the bottom. A swipe is a shortcut, never the only way. Touch
targets are at least 44 px.
*Today:* FAB, light pinned footers, 44 px option rows.

### Attention and consistency

**14. Calm by default, loud by exception.**
A neutral base; emphasis only for what needs the user. Colour is never the only signal: pair it
with a word or an icon ("On track", "₹564 over").
*Gap:* `faintForeground` is 2.6:1 on white and on the light background (4.1:1 on dark cards),
and `text-faint-foreground` appears about 275 times in `app/` and `components/` (plus about
80 uses from JS, mostly icons). As text, that fails AA even for large text. Either darken
it, or restrict it to disabled controls and decoration. `mutedForeground` (5.2:1) already
covers secondary text.
*Gap:* transfer purple (`#8B5CF6`) is 4.2:1 as text on white, just under AA. Use a darker
purple for text and keep this one for fills.

**15. One system.**
Tokens, recipes and shared parts, enforced by tests. Change a look in `COMPONENTS`, never at the
call site.
*Today:* `design-tokens-usage.test.ts`, `verify-theme.js`, `npm run preview`.
*Gap:* `CLAUDE.md` still says section labels are `text-xs font-semibold uppercase`, which
contradicts the tokens ("never `text-xs`", use `text-label`). Fix the line in `CLAUDE.md`.

### Privacy and people

**16. Private by default, and says so.**
Data stays on the phone, and the app tells the user so at the moments they worry: SMS consent,
backup, AI export. Amounts can be hidden with one tap; the recents screen is masked; the app locks.
*Today:* `services/privacy-mode.ts` (a fixed mask that doesn't reveal the size of the amount),
app lock, `arth-recents-privacy`.

**17. Shared, and shows whose.**
In a household, every shared item shows who added it and whether it is waiting for the head's
approval. Totals say when they include other members' money.
*Today:* Together screens, edit approvals.
*Gap:* there is no shared "added by" marker or "waiting for approval" state in `components/ui`.
Define both once so every list shows them the same way.

---

## States

Every row needs a designed look for each state below, including combinations (for example,
pending + split + shared). Grids and lists usually break on the combinations, late.

| Group | States |
|---|---|
| Source | manual, from SMS, from screenshot, from paste, from AI, from household member |
| Review | pending review, approved, rejected, edited after approval |
| Nature | spent, received, refund, moved between own accounts, ledger adjustment |
| Time | committed / upcoming, due soon, overdue, done |
| People | split, owed to you, you owe, settled, waiting for approval (household) |
| Budget | under, near, over, no budget set |
| Balance | confirmed, from bank message, estimate, not set |
| Lifecycle | active, inactive account, duplicate suspected, deleted (in recycle bin) |
| Privacy | amounts visible, amounts hidden |
| Data | loading, empty, no results for this filter, load failed, stale (last scan) |

*Gap:* no screen in `preview/` shows these together. Proposal 2 below adds a state-matrix page.

---

## Proposals (each needs the owner's OK)

In order of value:

1. **Accept this page** as `docs/ARTH_PRINCIPLES.md`, link it from `.context/DESIGN_SYSTEM.md`,
   and fix the `text-xs` line in `CLAUDE.md`. *Docs only.*
2. **State matrix in the preview gallery:** `preview/states.tsx` showing the transaction row,
   account row and person row in every state above, plus stress data (principle 2). *Preview
   files only.*
3. **Token fixes:** darken `faintForeground` in light mode (or narrow its use); a text-safe
   transfer purple; a `provisional` role for detected/suggested items. *Changes how the app
   looks; check in the preview before shipping.*
4. **One balance-source marker and one "added by" marker** in `components/ui`, adopted screen by
   screen. *Code.*
5. **Regenerate the Play Store screenshots** so the store shows the current design. *Assets.*
6. **Write principle 4's sheet-or-screen rule** into `.context/DESIGN_SYSTEM.md`. *Docs.*
