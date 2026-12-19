---
title: Insights and analytics
slug: insights
summary: Where spending patterns, YoY comparisons, pulse, forecast, and insight cards live, and what each one means.
tags: [insights, analytics, patterns, compare, forecast, lifestyle-creep, micro-leaks, merchants, spending-pulse, yoy]
contextKeys: [insights-home, insights-compare, insights-patterns, insights-merchants]
phrasings:
  - What are insights?
  - What does the insights screen show?
  - How do I open insights?
  - Where are insights in the app?
  - Spending pulse what is it
  - Lifestyle creep insight
  - Micro leaks insight
  - Budget breach insight
  - Savings win insight
  - What does this month vs last month mean?
  - Where is the forecast?
  - Compare two months
  - Year over year comparison
  - YoY comparison
  - Top merchants
  - Recurring patterns
  - Insight not available error
  - Why can't I tap the insight?
  - UI insight card
  - UI forecast card
  - UI spending pulse
  - UI insights screen
  - Home tab insights card
  - Compare values not clickable
  - Tap amount in compare
  - Drill down in compare
  - Compare not updating
  - Compare shows old values
  - Month so far card
  - Variable projected card
  - Insights explore section
---

The **Insights screen** is where Arth explains your spending patterns - not as a table of numbers, but as human-readable findings you can act on.

## Where to find it

**Home tab → Insights page** - swipe across from Overview, or tap **Insights** at the top. The **Insights & Analytics** card on Overview opens it too.

Insights is **not** a bottom tab - Arth has five tabs (Home / Transactions / Budget / Goals / Settings) and Insights lives under Home.

## What's on the Insights screen

Top to bottom:

- **Your month** - a badge for the month, up to three headlines that take turns (your pace, the category behind the difference, and a single payment that stood out; often just the first), your spending so far against last month by the same day (with a dotted line to where the month is likely to end - tap it for the forecast), and three small facts. Tap the card to play the month as a story, in the same look as Year in review: a cover with one line for every day, then what you spent, the race against last month, what you kept of what came in, where it went, the place you kept going back to, your biggest spend (named after what you bought when the note says), your no-spend days and what moved. Pick last month or this month so far at the top; the speaker button adds music. The last page is a poster to share, with amounts hidden if you like.
- **Worth a look** - the top three findings for the current month. Tap one for its breakdown. **Not now** hides it for this month; **Don't show these** switches that kind off.
- **Explore** - **Money in and out** (what came in, what went out and the share you kept), **Compare**, **Where it goes** (merchants, regulars and bills), **Year in review** and **Ask your AI assistant**. Year over year is on the Yearly plan (the swap icon at the top).

Budget vs actual for 3 or 6 months or the year is on the **Budget tab**: switch Month · 3M · 6M · FY at the top and the page changes in place. Tap a month's row for its exact figures. The reports moved too - see [Reports](reports).

## Year in review

Home → Insights → Explore → **Year in review** plays your year as a story, a page at a time, like a well-kept ledger. Tap the right side for the next page, the left for the one before, and hold to pause. The speaker button adds music.

- **The cover** draws your year as one line per day round a circle. The longer the line, the more you spent that day.
- **Money**: what you spent, what you earned and kept (in rupees and as a share), and **your hour** (the hour of the day most money left; shown once enough payments carry a time from their SMS).
- **Where it went**: your top categories, the place you kept going back to, and your biggest single spend (with what you bought, when the transaction's description says so, else the merchant).
- **Habits**: your busiest day of the week, days you spent nothing (and your longest run of them), and how you paid: UPI, cards or everything else.
- **Growth and people**: net worth, money put away, debt paid down, **goals and milestones** met, missed or still running, and Hisaab settled. A yearly goal is met once its contributions reach the target; a life milestone is met when you mark it done (or it is fully saved) and missed when its due date passes short. A calendar year shows the goals of the financial year it ends in.
- **Arth did the work**: payments read from your SMS and statements reconciled, with the typing time that saved (about half a minute a payment, a quarter hour a statement).

A page with nothing to say is left out. Switch between **Jan–Dec** and **Financial year** with the button at the top, then pick the year. In December and early January it opens on the calendar year.

The last page is a poster to share as an image or PDF. **Hide amounts** (on at first) shows only percentages, counts and names, and the year's picture shows only its shape, never an amount.

## The five insight types

Each insight card summarises a pattern Arth detected for the current month. What each one means and when it appears:

- **Budget breach** - a category has spent more than its cap. Example: "Food 35% over budget". Trigger: `category actual > category cap`.
- **Lifestyle creep** - this year's 3-month average is higher than last year's same 3-month average by **more than 15%**. Example: "Lifestyle creep +22% YoY". Formula: `(current 3mo total / same 3mo last year) − 1 > 0.15`.
- **Micro-leaks** - **₹3,000+ per month** spent across small transactions (under ₹500 each). Example: "Micro-leaks: ₹4,200 / month". Trigger: `sum(expenses where amount < 500) ≥ 3000`.
- **Savings win** - a category dropped **15%+ vs last month**. Example: "Travel down 40%". Formula: `(last month − this month) / last month ≥ 0.15`.
- **Category spike** - one category is unusually high this month (reserved - not yet shown).

## Severity

Each insight card is coloured by severity:

- **Critical** (red) - over 50% over budget.
- **Warning** (orange) - smaller breaches; lifestyle creep over 30%.
- **Info** (grey) - noticeable but not urgent.
- **Celebrate** (green) - savings wins.

## Tapping an insight

Every insight card opens a **drill-down detail** screen showing:

- Merchant-level breakdown for breaches and savings wins.
- Category-level breakdown for micro-leaks.
- Category-level YoY breakdown for lifestyle creep - which categories grew the most, with side-by-side bars and a "New this year" pill for categories that have zero last-year spend.
- Rows with multiple expenses open a filtered expense list. Rows with a single expense jump straight to the expense detail.

If a drill shows **"Insight not available"**, the underlying trigger has gone stale (e.g. your spending dropped and the breach is no longer valid). Pull down to refresh.

## Compare

**Insights screen → Compare.** Pick any two date ranges (presets: this month against last month by the same day - the default - This Week vs Last Week, This Month vs Last Month, This Quarter vs Last Quarter, This Year vs Last Year, or Custom), see breakdowns by category, merchant, and payment method. Quarters and years follow your financial year setting.

A heat map puts both periods one under the other, split one step finer: two weeks by day, two months by blocks of days (1–7, 8–14, 15–21, 22 to the end), two quarters by month, two years by quarter. Each row shows the period's name and total (a week is named by the week of the month it starts in: Dec W2 starts between the 8th and the 14th), a darker cell means more was spent, and the change sits under each column. A dashed cell is still to come and * marks a part that is still running. Tap a column to compare its two amounts, see which category made most of the change, and open either side's transactions.

Column headers show the date range with year (e.g., "May '26" / "Apr '26") so you always know which period each column represents.

Every amount value in the comparison is **tappable** - tap any number to see the exact expenses that make up that total. This works for the overall totals AND for each category/merchant/payment-method row. The drill-down total matches the compare total exactly (refunds are deducted, investment-linked expenses are excluded).

The merchant list shows the top 10 by default. Tap **"+N more merchants"** to expand and see them all.

The comparison **refreshes automatically** every time you return to the screen, so new expenses are always reflected.

## Where it goes

**Insights screen → Where it goes.** Two tabs:

- **Merchants** - where your money goes by place, with what's new and what's gone quiet.
- **Regulars** - the regular payments Arth has learned (same merchant, similar amount, similar cadence), with **bills and subscriptions** on top: what they usually cost a month, which **went up** (the latest payment is above its usual amount) and which **stopped?** (a monthly one that hasn't come this month, a few days past its usual day). Not the same as **Reminders**, which are bills you asked Arth to track.

## Common situations

**The Spending Pulse arrow is red - is that bad?** A red arrow pointing up means this month's total is higher than last month's. Tap **Compare** to see which categories drove the change.

**The forecast card keeps changing.** Expected - it updates with every new transaction. Early in the month, the daily-pace estimate is noisy. By mid-month it stabilises.

**Where are the insights for last month?** Insights are always current-month. For last month's story, use **Compare** or go to the **Budget tab** and scroll back with the period navigator.

## Related

- [Month-end projection](projection-math) - the forecast card's math, explained
- [Setting and tracking a budget](budget)
- [Fixing merchant names](merchant-aliases)
