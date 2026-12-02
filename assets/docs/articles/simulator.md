---
title: Cash-flow Simulator - plan your cash flow
slug: simulator
summary: Layer planned outgoings and incomings onto today's balances to see where you'll land on any future date. Multiple scenarios, filled in from your reminders, card bills, EMIs and salary, hisaab-aware, never touches your real data.
tags: [simulator, what-if, cash-flow, plan, projection, forecast, scenarios, horizon, trajectory, planning, hisaab]
contextKeys: [simulator-home, simulator-detail, home-explore-tools]
phrasings:
  - What is the cash-flow simulator?
  - Plan my outgoings for next month
  - Can I afford this
  - Cash flow simulation
  - Project my account balances
  - How will my balance look at end of month
  - Plan a big purchase
  - Simulate a scenario
  - Add planned outgoing
  - Add planned incoming
  - What-if analysis
  - Predict net worth
  - Check if I can afford a laptop
  - Simulate salary income
  - Multiple scenarios plan
  - Include hisaab in simulator
  - Plan collect from hisaab person
  - Plan pay back to hisaab person
  - UI simulator
  - UI what-if
  - Home Explore & Tools card
---

The **Cash-flow Simulator** is the one Arth screen that looks forward. Everywhere else you see what already happened (or what's realized right now). Here you say what you *expect* to happen, and Arth rolls the math forward: a projected balance at horizon, per-account breakdowns, key moments, and warnings.

> Nothing you type here is written to your real ledger. Simulator entries are 100% isolated. Delete a scenario any time - zero side-effects on your real data.

## Where to find it

**Home tab → Simulator page** (swipe across, or tap **Simulator** at the top). If the **Cash-flow Simulator** card is on your Home screen, tap it too.

Also searchable in the help center as "plan", "simulate", "what-if", "project", or "hisaab in simulator".

## Scenarios

A **scenario** is a named what-if plan. You create them on demand - there is no forced default. Examples:

- **"This month"** - baseline + your active reminders + CC bills.
- **"With Goa trip"** - baseline + a ₹40,000 Booking.com entry.
- **"Tight month"** - no dining out, skip Netflix, simulate a missed bonus.
- **"Laptop in June"** - add a ₹1,20,000 outgoing to plan the dip.

Each scenario has its own horizon date and its own list of planned entries. They don't affect each other.

### Create a scenario

1. Simulator home → tap **+ New scenario** (the primary button on empty state; on a populated home, tap the **New scenario** action at the top of the list).
2. Pick the date you want to see your balance on: **End of month**, **End of FY** or **Pick date**. The name is filled in from the date, and you can change it.
3. Optionally copy entries from an existing scenario:
   - **Upcoming only** - copies only future entries; dates stay as they are.
   - **Full setup** - copies all entries and resets them to upcoming.
   - Choose **Copy with updated dates** to shift every date forward to fit the new scenario's horizon (a recurring entry's end date moves too), or **Keep dates as-is**.
4. Tap **Create**.

The new scenario opens immediately. Unless you copied another one, it's already filled in with the reminders, card bills, loan EMIs and salary due before that date.

### Active vs done vs deleted

- **Active** - editable, contributes to the projection.
- **Done** - tap **Mark done** (the ✓ button) when a plan has run its course. It moves to a **Completed** section on the Simulator page (**Show completed** / **Hide completed**). Open it and tap **Restore scenario** to make it active again.
- **Archived** - scenarios auto-archive 90 days after their horizon and are removed 180 days after that.
- **Delete** - permanent, from the three-dot menu on the detail screen or the card actions on the list. Entries + hisaab inclusions cascade away. No recycle bin for scenarios. Any real transactions are untouched.

## Planned entries

### Add an entry

1. Open a scenario and tap **+ Entry**.
2. Type the amount and pick **Money out** or **Money in**.
3. Say what it's for and pick a date: **Today**, **Tomorrow**, **1st of next month**, **Salary day** or **Pick date**.
4. Tap **Save**, or **Save & add another** to enter several in a row.

The account starts as the bank account holding the most money. Change it if this one is for another account.

**More options** holds the rest:

- **Other kinds** - **Collect from hisaab** (someone pays you back), **Pay back to hisaab** (you settle up) and **Transfer** between your own accounts.
- **Repeat** - weekly, monthly, quarterly, yearly, last day of month, or a custom weekday (e.g. the 2nd Friday). Arth adds one on every cycle up to the scenario's date, or an end date you set.
- **Category** and **Description**.

### The planned list

Everything planned is in one list, by date. Each row shows where it came from (Reminder, Card bill, EMI or Salary), the amount, and your projected balance after it.

- **Untick** a row to see the number without it. It stays in the list, so you can tick it back on.
- **Tap** a row to edit it.
- **Hold** a row to duplicate or remove it. For a repeating entry, you choose **Remove this occurrence** or **Remove entire series**.

Editing a repeating entry's date or frequency makes its future copies again (ones already matched to a real transaction are kept). Moving the scenario's date later extends repeating entries too.

### What's filled in for you

- **Reminders** - on their own schedule, so a monthly reminder shows up every month. An overdue one is planned from its next date.
- **Card bills** - every open bill, as a payment from your main bank account to the card. What you owe on the card is already in the starting balance, so paying it lowers your bank balance but not your total.
- **Loan EMIs** - from each active loan's schedule. If you also have a reminder for the same EMI, it's planned once.
- **Salary** - what your Income Calculator expects, on your salary day.

If a reminder covers the same card payment as a bill, the reminder is unticked so it doesn't count twice.

Tap **⋯ → Refresh from reminders** any time to add anything new. Nothing is added twice.

## The overview

At the top of a scenario:

- **On this date you'll have** - the projected balance, and the change from today. Tap the date to change it.
- **The line below it** - your balance from today to that date, with a step at each planned entry.
- **Lowest** - the lowest point any bank or wallet account reaches, when, and which one. Red if it goes below zero.
- **Warnings** - when an account would go below zero or under its minimum balance, or a card over its limit.
- **Starting balance** - opens into **Money available** (savings, wallets, overpaid cards, people who owe you) and **Money owed** (cards, people you owe). **Include hisaab balances** is here too.
- **Remaining balance** - the same list on the scenario's date.

The **⋯** menu, top right, has Change date, Rename, Refresh from reminders, Mark done and Delete.

### The 12-month Projections line

Projections draws your bank and wallet money over the next 12 months from your last three months. Switching a scenario on there adds only the entries you planned yourself. Your salary, EMIs and bills are already in those three months.

## Hisaab in the simulator

Hisaab balances don't automatically count toward your simulator starting balance - they're person-to-person owings, not accounts. But when you know someone is going to pay you back (or you're going to settle an owed amount) before horizon, you can opt them in:

1. Expand **Starting balance · Today**.
2. Tap **Include hisaab balances**.
3. For each person:
   - Toggle the row on.
   - Type a **percentage** (0–100 %) OR a **rupee amount**. The two inputs are linked - changing one updates the other. Capped at the person's current balance.
4. Tap **Save**.

Positive-balance people (they owe you) lift the Money available side. Negative-balance people (you owe them) lift the Money owed side.

Inclusions follow the person's **live** Hisaab balance. Arth stores the percentage you chose, so if a new entry or settlement changes their balance, the included amount updates automatically - and moves to the other side if the balance flips.

Each inclusion is **per-scenario** - including Jane Doe in "With Goa trip" doesn't affect "Tight month".

Inclusions are included in the backup and restore cleanly. If a hisaab person is deleted, their inclusion is automatically removed from the scenario.

### Collect / Pay-back planned entries

Separately from inclusions, you can **plan** specific cash-flow events tied to a hisaab person:

- **Collect from hisaab** - "Jane Doe's paying me ₹15,000 on the 18th, landing in HDFC savings."
- **Pay back to hisaab** - "I'm paying Raj ₹8,000 back on the 22nd, from ICICI savings."

These show up inside the Incoming / Outgoing lists with the sublabel "Collect from Jane Doe" / "Pay back to John Doe". They affect the projected balance like any other entry.

**Difference from inclusions:** an inclusion sits in the starting balance (money I already consider in play). A planned hisaab entry is a cash-flow event at a specific date. Use both together - include 50 % of Jane Doe's ₹30,000 in your starting balance (you'll count on ₹15,000 being realized eventually) AND add a "Collect from Jane Doe · ₹10,000 · 18 May" planned entry (a specific payment you're expecting that day).

## How the simulator stays alive

- **Baseline re-pivots every time you open it.** Current realized balances are read fresh from the ledger on every mount. If a new SMS arrives between opens, the simulator starts from the new balance automatically.
- **Entries self-reconcile.** When a planned entry's date has passed:
  - If a matching real transaction exists (same account, date within ±3 days, **exact amount to the paise**) → the entry auto-links and moves to "Already happened".
  - If nothing matches → the entry moves to **Stale** and appears in a dedicated card. You resolve via three actions:
    - **It happened · Link** - pick the real transaction from the recent ledger; the entry marks as fulfilled.
- **Already happened.** Entries linked to real transactions move into this closed drawer. It compares planned and actual separately for money out and money in, and each entry is tagged as over, under or on plan.
- **Wrong link?** Expand a fulfilled entry and tap **Unlink transaction** next to the one that doesn't belong. Removing the last link puts the entry back to upcoming (or stale, if its date has passed).
    - **Reschedule** - pick a new future date; the entry re-enters the simulation.
    - **Remove** - discard.
- **Retention.** Non-default scenarios auto-archive 90 days after horizon; delete 180 days after archive. Entries in fulfilled / dismissed state purge 30 days after horizon.

## Common situations

**Can I afford a ₹1,00,000 purchase next Saturday?** Open or create a scenario. Add a planned outgoing for that amount, that date, the account you'll pay from. Check the new projected balance and whether any warning fires.

**I planned rent on the 1st but I'm paying late on the 10th.** The planned entry shows as stale on the 2nd. Tap it → **Reschedule** → pick the 10th.

**I planned Netflix but I'll skip this month.** Untick it.

**An SMS landed that matches my planned rent but the simulator still shows it as upcoming.** Check account + date + amount. The match window is ±3 days; amount must match exactly to the paise. A ₹1,000 planned entry won't match a ₹997 real expense. Tap **It happened · Link** to match manually if the amounts don't line up.

**I'm expecting Jane Doe to pay me back ₹30,000 before horizon.** Two ways:
- **Simpler:** Expand Starting balance → Include hisaab balances → tick Jane Doe, keep 100 % / ₹30,000. Your money-available rises by ₹30,000.
- **Date-specific:** Add a "Collect from hisaab · Jane Doe · ₹30,000 · 18 May" planned entry. The projection dips until 18 May then lifts.

**I deleted a scenario by mistake.** Scenario deletion is permanent - no recycle bin. Any real transactions, hisaab balances, and reminder rules are untouched. Recreate and re-add.

## What's intentionally NOT in the simulator

- **Multi-currency.** Uses your device's single display currency. True FX conversion is a future item.
- **Market movement.** Demat portfolio holds constant at today's snapshot. Stock / MF price movement is out of scope.
- **Budget changes.** You can see the simulated spend vs budget, but you can't edit budgets from the simulator.
- **Salary guessed from messages.** Salary comes from your Income Calculator. Without one, add it as an entry.
- **Fuzzy amount matching.** The amount must match exactly to the paise. A different amount means a different transaction.
- **Cross-device sync.** Like everything in Arth - local-first, no cloud.

## Backups

Scenarios, entries, and hisaab inclusions are all included in the encrypted backup. Restore on a new device brings them along. Retention rules run locally on each device.

## Related

- [Reminders for recurring payments](reminders) - reminders are filled into every new scenario.
- [Hisaab - track money with people](hisaab) - the source of hisaab inclusions + Collect / Pay-back entries.
- [Privacy and offline-first](privacy-offline) - why the simulator is fully local.
