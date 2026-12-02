# Projections screen: redesign proposal (Dec 2026)

Status: **built, Dec 2026** (owner approved), in 5.3.0.

The three open questions below were built with the proposal's defaults:
1. An overdue reminder is planned at its next date only, not also today.
2. EMIs and salary are filled in automatically.
3. Unticking is the normal way to leave an entry out. Delete is on long-press.

## What the screen is for

It answers one question: **"How much money will I have on a date, after what I know is coming in and going out?"**

Two follow-up questions come straight after it:

1. **"Will I run short before then?"** This is the lowest point between today and that date, and which account hits it.
2. **"What makes up that number?"** That's the list of planned money in and out, each one switchable.

Today the screen shows the end number well. It doesn't answer the other two, and it starts empty unless the reminders seed works, which it didn't (see the fixes below).

## Proposed screen, top to bottom

**Header:** the scenario name, with Search, Hide amounts and **⋯** on the right. The ⋯ menu holds Change date, Rename, Refresh from reminders, Mark done and Delete. (This part is already built.)

**1. Answer card**
- "On 31 Dec you'll have **₹X**", with the change from today shown as a small pill (+/−).
- A small line chart from today to the end date with one dot per planned entry. You'd see the dips at a glance.
- A **"Lowest: ₹Y on 15 Dec (Main bank ••1234)"** line, shown in red when it goes below zero or below an account's minimum balance. This replaces the separate Warnings strip.
- Tap the date to change it. Two quick chips sit under the card: **End of month** and **End of FY**.

**2. Planned list: one timeline, by date**
- A single list sorted by date, replacing the separate Money in and Money out sections. Each row shows the date, the name, the amount (green for money in) and the running balance after it.
- Each row has a small tag for where it came from: Reminder, Card bill, EMI, Salary, or You.
- Each row has a checkbox, so you can untick something to see the number without it ("What if I skip this?"). Unticked rows are kept, not deleted.
- Past-dated rows that never got matched still go to the existing "may have passed" strip.

**3. Add entry: one quick sheet instead of a long form**
- It opens straight on the **amount** with the keyboard up, plus a big **Out / In** switch.
- Underneath are **name** (with suggestions from your merchants) and **date**, with chips for Tomorrow, 1st of next month, Salary day and Pick date.
- **Account** defaults to your main bank account and can be changed with one tap.
- Repeat, category, hisaab person and transfer go under **"More options"**, collapsed.
- **Save & add another** lets you enter several in a row.
- Following the no-typing-in-sheets rule, this is a full-screen page, like it is now. It just needs fewer fields.

## How a scenario gets filled in

When you create a scenario, the app fills it in automatically from what it already knows. Every pre-filled row can be unticked or deleted.

| Source | What gets added | Today |
|---|---|---|
| Reminders | Each active reminder, every cycle up to the end date. Overdue ones are planned from their next date. | Yes (fixed now) |
| Credit card bills | Open card bill forecasts with an amount above ₹0 | Yes (fixed now) |
| Loan EMIs | Each active loan's EMI on its EMI day | **New** |
| Salary | Expected salary on its usual day, from the Income Calculator | **New** |
| Hisaab | People who owe you or whom you owe (already a manual option) | Unchanged |

**Refresh from reminders** (renamed from "Re-seed") adds anything new, never adds the same row twice, and always tells you what it did. For example: "Added 4: 2 reminders, 1 card bill, 1 EMI", or "Nothing new before 31 Dec".

## Creating a scenario

The "New scenario" page asks only for **the date**, using the same chips: End of month, End of FY, Pick date. The name is filled in from the date (e.g. "Dec 2026 End") and you can edit it. "Copy entries from another scenario" stays as an optional choice.

## Questions for the owner (answered with the defaults above)

1. **Overdue reminders:** right now an overdue reminder is planned at its *next* cycle, on the assumption that it was paid but never ticked off. Would you rather it also be added for today, in case it's really still unpaid?
2. Should **EMIs and salary** be pre-filled? This is the biggest change in how full a new scenario starts.
3. Should **unticking** rows replace deleting as the normal action, with delete moving to long-press?

## Already fixed (separate from the redesign)

- **Re-seed did nothing.** A single ₹0 card bill or ₹0 reminder made the whole fill-in stop with an error, and the menu button swallowed that error, so nothing appeared. Overdue reminders were also skipped completely. Now ₹0 rows are skipped, overdue reminders are planned at their next date, and the button always shows a message.
- **Creating a scenario threw an error.** This had the same cause. The scenario was actually created, then the fill-in failed, so retrying made a second copy. Now a fill-in problem no longer shows "Couldn't create", and a double tap on Create can't make two scenarios.
- **⋯ moved into the header**, and Change date moved into its menu.
- **Add entry is quicker.** The amount field comes first with the keyboard up, the main bank account is pre-picked, Save stays visible above the keyboard and says what's missing when it's greyed out, and save errors are shown.
