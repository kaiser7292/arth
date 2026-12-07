---
title: Hisaab - shared accounts with people
slug: hisaab
summary: Track who owes whom for splits, loans, and shared expenses. Separate from your bank accounts.
tags: [hisaab, split, shared, family, friends, loan, settle, settlement]
contextKeys: [hisaab-tab, hisaab-person, expense-split, credit-detail]
phrasings:
  - What is hisaab?
  - Track money lent to a friend
  - Split an expense with someone
  - How do I settle with a friend?
  - Mom owes me money
  - Shared account with family
  - Who owes whom
  - Record a loan to a friend
  - Settle up
  - Hisaab settlement type
  - Hisaab balance is wrong
  - Hisaab export Excel PDF
  - Mark credit as settlement
  - UPI payment from friend settle hisaab
  - Link incoming credit to hisaab person
  - Vinay paid me back
  - Pay a friend by UPI
  - Pay with GPay PhonePe Paytm from hisaab
  - Send a UPI QR code to someone who owes me
---

Hisaab (हिसाब) tracks money between you and specific people - family, roommates, friends. Each person is a separate running balance.

## Where to find it

- **Home tab → People & Money → Hisaab - Family Ledger** card.
- Tap it to open the people list. Each person shows their current balance (+ owes you / − you owe).
- Tap a person → their ledger (entries + settlements + running balance).

## The model

For every person you have a hisaab with:

- Each entry is either **they owe you** (you paid or lent) or **you owe them** (they paid for you).
- A running balance is shown at the top of the person's ledger.
- **Settlement** entries zero out or reduce the balance when money actually changes hands.

## Add a person

1. Home tab → Hisaab card → tap **+**.
2. Fill: name, optional phone number, UPI ID and email. Phone and email show under the person's name in the list, so they're handy when you settle up.
3. Tap **Save**.

## Split an expense with someone

The available **split modes** are:

- **Equal 50-50** - the amount is split evenly.
- **They owe full** - you paid, they owe all of it.
- **I owe full** - they paid, you owe all of it.
- **Exact amount** - custom, e.g. "they owe ₹400 of ₹1,000".
- **Percentage** - custom, e.g. "they owe 30%".

To create the split:

1. Tap **+** → **Add Expense** (or open an existing one).
2. Tap **Split with person**.
3. Pick a hisaab person.
4. Pick a split mode from the list above.
5. Tap **Save**.

Arth then does the book-keeping automatically:

- Your share goes into your budget.
- Their share becomes a hisaab entry - "they owe ₹X".
- If they paid (I owe), the entire expense amount becomes a hisaab entry the other way.

## Settle up (two ways)

### Option A - record settlement from the person's ledger

When money moves and you want to log it manually:

1. Home tab → Hisaab card → tap the person.
2. Tap **Settle**, then **Just record it**. (With nothing owed, or outside rupees, Settle goes straight to the form.)
3. Enter the amount + date + optionally the account the money landed in.
4. Save.

The settlement shows up in the ledger and nets the balance down. If you picked an account, Arth also records a credit on that account to keep your balances honest.

### Option B - mark an existing credit as a settlement

When you see an incoming credit (a UPI payment SMS, a bank transfer notification) that was actually a friend paying you back:

1. Open the credit from the Transactions tab.
2. Tap **Mark as settlement**.
3. Pick the hisaab person from the list (people who currently owe you are listed first).

The credit stays as-is on your account ledger, and a settlement entry appears in the person's hisaab ledger with the same amount and date. The expense detail now shows **Settlement from [person]** with a "View ledger" button.

**Unlink** - tap Unlink on that badge to remove the hisaab link. The credit stays (it's a real bank transaction); only the settlement entry is removed.

This is available for any realized credit on a savings, wallet, or loan account. Credit-card credits are always bill-payment or refund, so the action is hidden there.

## Pay or ask by UPI

**You owe them.** Open the person's ledger, tap **Settle**, then **Pay by UPI**. Check the amount and their UPI ID (Arth remembers it), then tap **Pay**. Your UPI app (GPay, PhonePe, Paytm or another) opens with everything filled in, and you pay there. Arth never moves money itself.

When you come back, Arth asks **Did the payment go through?** Nothing is recorded until you tap **Yes, record it**. It then counts as spending and clears what you owed. If your bank's SMS about the payment arrives too, the two become one transaction. If you close Arth before answering, the question waits on the person's ledger for three days.

**Recorded by mistake?** Long-press the entry in the person's ledger and delete it. The spend goes to the recycle bin with it, unless your bank's SMS or a matched statement shows the money did leave. Restoring the spend later doesn't bring the entry back. Deleting the spend instead also undoes the entry.

**The UPI app refuses?** Some apps block payments to a person when another app starts them. Tap **Copy UPI ID**, pay from your UPI app yourself, then come back and answer the question.

**They owe you.** Tap **Settle**, then **Ask by UPI**, for a QR code with your UPI ID and the amount. Let them scan it, or tap **Send picture** or **Send message**. Reminders from the Settle up check-in include your UPI ID too. When the money arrives, mark that credit as a settlement (Option B above).

## Export

Home tab → Hisaab card → tap the person to open their ledger → menu → **Export Excel / Export PDF.** Share via Android share sheet.

Export contains: every entry with date, amount, description, direction, running balance, and settlements.

## Settle up check-in

People who owe you appear in the **Settle up** [check-in](check-ins) on Home. Swipe through them to send a **Remind** message (WhatsApp or anything else) or **Mark settled**.

## Common situations

**"The balance is wrong."**
Open the ledger and scan the entries top-to-bottom. Usually a split was logged with the wrong mode (they owe vs I owe flipped). Delete the wrong entry and redo.

**"I want to track our shared household expenses separately from personal lending."**
Create one hisaab person for "Household" (you + spouse) and another for "Monika" (a friend you lent ₹5k to). Separate ledgers, separate running balances.

**"Delete a person."**
Home tab → Hisaab card → tap the person → **Delete**. Any hisaab entries (and their linked expenses) are removed or unlinked per the confirm prompt.

**"My spouse and I share money - do we need hisaab?"**
Only if you want to see who-paid-what. If you pool everything, you don't need hisaab - you can instead add both your salaries and log all expenses normally.

**"I marked a credit as settlement but actually it was a refund from a merchant."**
Open the credit → **Unlink** on the settlement badge. The hisaab entry goes away; the credit stays. Then tap "Mark as CC Bill Payment" or whatever the correct classification is.

## Related

- How split-tender (multi-card) differs from hisaab-split: [Split-tender purchases](split-tender)
- Adjusting a hisaab balance after the fact: [Reconciling a ledger](reconciliation)

## Settlements in your credits

A credit that's a settlement, whether you recorded it into an account or linked it, gets the type **Hisaab settlement** by itself. It isn't counted as income. You can't choose this type by hand, because a settlement needs a person. Unlink the credit and its type goes back to Other, ready for you to choose another.

In a person's ledger, the bar above the entries searches, filters by dates, type, category or merchant, sorts, and groups by month, type, category or merchant.
