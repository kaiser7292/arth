---
title: Transactions tab
slug: transactions
summary: Every expense, credit and transfer in one list - add, search, filter, sort, save views, and edit many at once.
tags: [transactions, expenses, list, add expense, search, filter, sort, saved views, bulk edit, day totals, status, pending review, credits, transfers, committed, delete, undo]
contextKeys: [transactions, expenses-tab, add-expense]
phrasings:
  - How do I add an expense?
  - Add a credit manually
  - Where are all my transactions?
  - Search transactions
  - Filter by category
  - Filter by account
  - Show only pending review transactions
  - Sort by amount
  - Sort transactions oldest first
  - Save a filter
  - Saved views
  - Change category for many transactions at once
  - Bulk edit
  - What is the number next to the date?
  - Daily total
  - What is Committed?
  - I deleted a transaction by mistake
  - Undo delete
  - Search with plain English
  - Group by category
  - Where is the sort button?
  - Where are saved views?
  - What do the icons next to search do?
  - Add up amounts in the amount box
  - Type a sum like 500+790
  - Calculator in amount field
  - Group transactions by person
  - Group by month
  - Change the type of many credits
  - Bulk assign credit type
---

The **Transactions** tab (second tab at the bottom) is your full ledger. Everything you've approved or logged is here.

## The five pages

Swipe left or right, or tap the labels at the top:

- **All** - everything together.
- **Expenses** - money spent.
- **Committed** - forecasts and upcoming dues you expect to pay.
- **Credits** - salary, refunds and other money in.
- **Transfers** - money moved between your own accounts. The top of the list shows the count and total for your current filters.

Each **date heading** shows that day's net total, so you can see what a day cost you at a glance. On **All**, credits and debits are each counted the right way.

## Add a transaction

Tap **+** (bottom-right) and pick **Add Expense**, **Add credit** or **Add transfer**. They all open the same form, with a switch at the top:

- **Spent** - who you paid, the category (Arth suggests one as you type), and which account it was paid from.
- **Received** - who sent it, what it is (Salary, Interest, Refund, Cashback, Reimbursement, Gift or Other), a category (the same categories as spending) and which account it went into. Picking **Refund** lets you choose the expense it refunds.
- **Transfer** - the two accounts.

Notes, payment mode, splits, extra payment sources and tags are under **More options**. The form starts on the account you used last time. When editing something you entered yourself, you can switch it between Spent and Received; transactions from bank SMS keep the type the bank sent.

You can also add an expense by talking - see [Voice input](voice-input).

### Sums in an amount box

Any box that takes a rupee amount also takes a sum: type **500+790** and Arth shows **= ₹1,290** under it and saves that. Use + - * / ( ) and % (10000*18% is 1,800); × and ÷ work too. No "=" is needed, though starting with one still works. Save works straight away, with no need to tap the tick on the keyboard first. A plain number such as -500, or a rate such as 8.5%, stays as typed.

## Search

Type in the search box to match merchant, description and more. Tap the **mic** to search by voice.

You can also type plain phrases like "food last month" or "coffee last week", then tap **Go**: Arth turns the time words into a date filter and searches for the rest.

## Filter

Tap the **funnel** next to the search box. You can filter by:

- Date range
- **Category**, **Account**, **Payment Mode**, **Merchant** and **Tags**
- **Status** - All, **Pending Review** or **Approved**
- **Avoidability** - unavoidable or avoidable
- **Refund Status** - refunded or not refunded
- **Smart Rule** - transactions a particular rule touched

The funnel is filled in while filters are active, and each filter appears as a chip under the search box - tap its ✕ to remove it.

### Saved views

Save a combination of filters you use often as a named **view**, then switch to it with one tap from the **Saved Views** row. You can set one as your default, or delete a view you no longer need.

## Sort

Tap the **sort** icon (two arrows) in the header:

- Date (newest first) - the default
- Date (oldest first)
- Amount (highest first)
- Amount (lowest first)
- Alphabetical (A-Z)

The icon is highlighted when you're not on the default. Arth remembers your choice. Sorting is also available when you drill into a Budget category or an Insights list.

## Edit many at once

Long-press a transaction to start selecting, then tap more. The bar at the bottom lets you **Set Category**, **Set Account**, **Set Payment Mode** or **Set Merchant** for all of them together.

## Open a transaction

Tap any row to see its details. From there you can edit it, split it with someone, add tags, set a reminder, apply a Smart Rule (the ⚡ icon), or mark it as a transfer, fixed deposit, investment or loan payment.

## Delete and undo

Delete a transaction from its detail screen or the list. A message appears with **Undo** - tap it to bring the transaction straight back. After that it's still in the [Recycle bin](recycle-bin) until you delete it forever.

Split expenses don't offer Undo (restoring one wouldn't bring back its Hisaab entry). You're asked to confirm instead.

## Related

- [The review queue](review-queue) - approve or reject pending SMS transactions
- [Recording transfers between accounts](transfers)
- [Tags](tags)
- [Auto-categorize with smart rules](smart-rules)
- [Voice input](voice-input)

## The toolbar: search, filter, sort, group by

Long lists all have the same bar: a search box, then icons for **Filter**, **Sort** and **Group by**. An icon turns coloured with a dot when it's in use, and the line under the bar says what's on. Tap × on anything there to undo just that, or **Clear all** when two or more are on. A list leaves out a tool it has no use for, and the others stay in the same order.

**Group by** puts rows under headings, each with how many there are and what they add up to. Transactions can group by date, month, category, merchant, account, payment mode or person. On the Credits tab, category becomes **Type**. Transfers group by date, month, from account or to account. Each list remembers how you sorted and grouped it.

The audit log also has a calendar icon: it shows the last 7 days until you pick 30 days, 90 days or a custom range.

You'll find the bar on Transactions, Together, a person's Hisaab, an account's ledger, the lists behind My Month, Budget and Insights, and in Settings on merchants, keyword rules, accounts, Smart rules, reminders, the recycle bin, the audit log and SMS scan runs. Hisaab people, Holdings, Vault and the review queue have it too. Where a list shows amounts, search understands them: try `>5000`, `<100` or `1000-2000`.

The summary card at the top of Transactions has its own breakdown, and it doesn't change with the list.

### Saved views

Filter a list and tap **Save view** under the bar to keep it. Your saved views are in the **Filter** screen under **Saved views**: tap one to apply it, tap the star to open Transactions with it, or delete it. A view keeps its dates, filters, sort and grouping.

## Change the type of many credits

On the **Credits** tab, press and hold a credit, tap the others, then tap **Type** at the bottom. To tidy up old credits, filter by Type = Other first. Hisaab settlements and credits linked as refunds keep their type, because it comes from the link.
