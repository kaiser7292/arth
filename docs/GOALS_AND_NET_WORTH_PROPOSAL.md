# Goals and net worth: one connected picture

**Status:** Proposal, awaiting owner approval. No code written.
**Date:** 30 Dec 2026
**Screens:** design canvas "Arth goals and net worth" (10 screens). All figures there are made up.

## The idea

> **Money** sits in accounts. **Goals** say what that money is for. When you buy the thing, money becomes something you **own**. **Net worth** is money plus things you own, less what you owe.

## What's wrong today (checked in code)

1. **Two overlapping ideas.** An investment bucket has a yearly target and belongs to one financial year. A milestone has a total and a date. A real goal needs both, so `services/dated-goal.ts` creates a linked pair behind the scenes, and the plan has code to avoid counting them twice.
2. **Progress is what you put in, not what you have.** `life_milestones.current_saved` adds up contributions. Fund growth never shows, and money you already had doesn't count unless you record it as a contribution.
3. **Goals and net worth don't meet.** Net worth comes from accounts; buckets and milestones come from contribution rows. Nothing says which part of your net worth is for the house.
4. **Net worth only knows financial accounts** and Hisaab. No property, physical gold or vehicles, so a home loan counts against you with no home on the other side.
5. **Completing a milestone does nothing** beyond a tick.

## 1. Goals (replaces buckets and milestones)

- One word, **goal**: name, amount, date, and what happens at the end.
- **Three endings:** you own something (home, car, ring), the money is spent (trip, wedding, education), or it never finishes (emergency fund, whose target follows your monthly spending).
- **A goal points at real money.** Set aside all, a share or a fixed amount of an account. The money doesn't move.
- **Progress = what that money is worth today**, split into what you put in and what it grew by.
- **A rupee backs one goal only.** An account can't be set aside beyond its balance. If the balance falls below what's promised, the goal says so; Arth never silently reduces another goal.
- **Free money** = all your money less what's set aside.
- **This year's plan** becomes a line inside the goal instead of a separate bucket to recreate each April.
- **Together check:** what all goals need each month against what you really save, with one suggestion to close a gap.
- **Retirement** is listed as a goal but keeps its own planner.

## 2. Things you own

| Kind | How it's valued |
|---|---|
| Property | Your estimate, dated. Optional share % and linked loan, which shows how much is really yours |
| Gold and silver (physical) | Weight × purity × a rate you type once for every piece. Metal only |
| Vehicle | Starts at price paid, drops by a yearly % you can change |
| Business or private shares | Your estimate, dated |
| Something else | Your estimate, dated |

- Gold ETFs, funds, stocks and crypto stay under Investments. Money people owe you stays in Hisaab.
- Every value shows its date. An optional yearly reminder asks for a new one.
- Old values are kept, so the net worth chart uses the value that was true then.

## 3. Net worth

- Three parts: **Money**, **Things you own**, **What you owe**.
- A switch, **Everything / Money only**. Money only leaves out things you own *and the loans against them*.
- **Goals never add to net worth.** They're labels on money already counted.

**This must ship in the same release as things you own:** `retirement-report.ts` grows *total assets* into the retirement corpus and divides them by spending for its emergency months. A house added to net worth would make you look ready to retire. So:

| Figure | Uses |
|---|---|
| Retirement corpus | Money only, less what other goals have claimed |
| Emergency months | Bank, wallet and deposits (as `financial-health-report.ts` does now) |
| Health grade: spread of assets | Money only, as now |
| Net worth headline, chart, Year in Review, AI export | Everything |

## 4. The day you buy it

"I've bought it" on a goal takes the price, loan and fees, then:

1. adds the thing to what you own, and the loan (with its schedule), linked to it
2. marks the payments as a purchase, so ₹20 lakh doesn't land in that month's spending
3. leaves fees and stamp duty as normal spending
4. closes the goal and frees anything left over

Net worth falls only by the fees. The screen shows that sum before you confirm.

## 5. Data

New tables. Each needs a migration, `TABLE_SCHEMAS`, `BACKUP_TABLES` and cascade entries.

- `goal_allocations`: goal, account, mode (`all` / `percent` / `amount`), value
- `owned_assets`: kind, name, bought on, price paid, share %, linked loan, weight, purity, yearly drop %, sold on
- `asset_valuations`: asset, date, value
- `metal_rates`: metal, date, rate per gram
- `expense_asset_links`: payment, asset, amount. Every spending query that skips `expense_investment_links` must skip this too; there are dozens of copies, so move them to one shared condition first.

`life_milestones` gains `kind`, `ending` and `months_of_spending`. It stays the goals table under the hood, so old backups still restore.

### Moving existing data (nothing deleted)

- Each milestone becomes a goal, with its contributions kept as history.
- A bucket linked to a milestone becomes that goal's yearly plan.
- A bucket with no milestone shows as "Not tied to a goal": keep, make a goal, or merge.
- Debt-payoff buckets move to Loans.
- Arth **can't know** which account holds a goal's money, except deposits and transfers already linked to a bucket. It suggests those and asks for the rest. Until answered, the goal shows its old "put in" figure, labelled as such.

## 6. Order of work

1. **Things you own + net worth switch + retirement fix.** Useful alone, no migration of old data.
2. **Goals backed by accounts**, with the move from buckets and milestones.
3. **"I've bought it"**, which needs both.
4. **Follow-ups:** shared goals in Together, Simulator, AI export, help articles.

## Decisions for the owner

1. **Buckets:** fold into goals (recommended), or keep both?
2. **Progress:** today's value (recommended), or what you put in? Today's value can fall when markets do.
3. **Headline net worth:** Everything (recommended), or Money only?
4. **Gold rate:** typed by you (recommended; keeps Arth offline), or fetched from the internet?
5. **Vehicles:** count them, falling yearly (recommended), or leave them out?
