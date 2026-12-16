---
title: Bank emails - checking Arth against your bank's emails
slug: bank-emails
summary: Forward bank emails to a separate Gmail and Arth reads them on your phone, read-only. It checks alerts against your SMS, offers fuller details, adds payments the SMS missed for review, and reconciles emailed statements.
tags: [email, gmail, bank emails, imap, app password, forwarding, filters, statements, alerts, details from email, privacy]
contextKeys: [bank-emails, settings-email]
phrasings:
  - Can Arth read my bank emails?
  - How do I connect Gmail to Arth?
  - What is an app password?
  - Why do I need a separate Gmail?
  - Does Arth read my personal emails?
  - Set up Gmail forwarding for Arth
  - Gmail filters file
  - Import filters into Gmail
  - Details from email
  - Payment missing from SMS but in email
  - What does From email mean?
  - Emailed statement password
  - Gmail didn't accept the app password
  - Disconnect bank emails
  - Is email reading safe?
  - Does Arth delete or send emails?
---

Banks also email you about most transactions, and email statements every month. Arth can read those too, on your phone, to:

- **check** each transaction alert against what Arth already has from your SMS,
- **offer details** the SMS left out, such as the full shop name, the time or the reference number,
- **add payments** only the email mentions, for you to review,
- **reconcile statements** row by row, so a month's balance confirms itself.

It's optional, off until you connect an inbox, and Android only.

## Where to find it

**Settings tab → Connections → Bank emails** (also under Settings tab → Transaction messages).

## How it works

You make a new Gmail address just for Arth, and your main Gmail forwards bank emails to it. Arth signs in to that inbox only, straight from your phone to Google, with an **app password** (a separate 16-letter password Google gives for one app). Nothing passes through a server of ours.

The inbox is opened **read-only**. Arth never sends, deletes, moves or marks an email as read, and never opens links in emails.

## Setting it up

Takes 10 to 15 minutes. Arth walks you through each step with a button that opens the right Google page.

1. **Create a separate Gmail just for bank emails.** Your main Gmail stays private: Arth never sees it.
2. **Turn on 2-Step Verification** on the new address. Google offers app passwords only when it's on, and not when passkeys are the only second step.
3. **Create an app password named "Arth"** and copy it.
4. **In your main Gmail, add the new address for forwarding** (Settings → Forwarding and POP/IMAP). Gmail sends a code to the new address to confirm it.
5. **Add the forwarding filters** (below).
6. Back in Arth, enter the new address and the app password, choose **Read emails from** (your start date in Arth by default), and tap **Test the connection**, then **Save and start checking**.

### Forwarding filters: one file or one at a time

Gmail needs a filter that forwards bank emails to the new address. Arth knows the senders of banks, card companies, fund houses, brokers, insurers and depositories, so you don't have to list them.

- **Import them all at once.** On the Gmail filters step, type the new address and tap **Share filters file**. Save the file, then on the Gmail website (not the app) open Settings → Filters and Blocked Addresses → **Import filters**, choose the file, tick them all and tap **Create filters**. You can also make the same file in your browser at [souravbaid.com/gmail-filters](https://souravbaid.com/gmail-filters).
- **Or one at a time.** Copy each list Arth shows into a new filter's **From** box and choose **Forward it to** the new address.
- **Or curate your own.** Gmail can export your filters as a file. Export them, edit the senders and forwarding address, and import the file back, to add many filters in one go.

The filters only forward. They don't change your existing labels or filters, and Gmail runs every filter that matches, so your inbox stays organised as it is. Forwarding covers new emails only; to read older statements, forward them by hand once.

## Day to day

- **Scan** on Home checks your SMS, then your bank emails. Arth also checks when you open it (every few hours at most) and about once a day in the background.
- **An alert that matches** a transaction Arth already has is simply ticked off.
- **Details from email.** When the email has something the transaction is missing, a **Details from email** card waits in **Catch Up**, showing what changes. Tap **Add details**, keep it as it is, or open the transaction. Nothing changes until you choose. Merchant names go through your merchant aliases, so you see the name you chose.
- **A payment only the email mentions.** Arth waits 2 hours and for an SMS scan, in case the SMS is late. If it still has nothing, the payment goes to your review queue marked **From email**, with the same categories, account and rules a bank SMS would get. With SMS reading off, it's added at once.
- **Statements.** A statement that needs a password asks once; the password is saved in your Vault for that account, so the next one opens by itself. Rows are matched to your transactions when the pairing is clear (a repeated amount goes with its own day); the rest wait for you in the reconciliation screen, where **••• → Match again** matches them once more, including anything you've added since.
- **Scan history** lists every email check, email by email, and what happened to each.

## What Arth keeps

On your phone only:

- for each email in the inbox, its sender, subject, date and attachment names, and what Arth did with it, so it's never read twice. Emails from senders Arth doesn't know are ignored after that.
- for transaction alerts, the amount, date and time, merchant, reference number, UPI ID, balance and account. When Arth adds a payment only the email mentions, the alert's paragraph is kept with it as its source, like a bank SMS.
- statement files only while they're read; they're deleted from the phone afterwards.

The app password is stored encrypted in the phone's secure storage and goes only to Google. It's not in backups unless you turn on **Save in Vault**, which keeps an encrypted copy in your Vault, and so in your encrypted backups. Your bank emails themselves stay in Gmail.

## Stopping

**Bank emails → Disconnect.** Arth deletes the app password (and its Vault copy) and stops checking. You can keep the list of emails it has seen, so reconnecting later doesn't ask the same questions, or forget it. Approved transactions, reconciliations and statement passwords stay.

Then, to be sure, delete the app password in your Google Account (**Security → App passwords → Arth → Delete**), and remove the forwarding filters in Gmail if you no longer want them.

## Common situations

**"Gmail didn't accept the app password."** Google cancels app passwords when you change your Google password. Create a new one and tap **Enter a new app password**.

**"The App passwords page says the setting isn't available."** 2-Step Verification is off on that address, or its only second step is a passkey. Turn it on with an authenticator app or phone number, then try again.

**"Emails aren't arriving in the new inbox."** Check that the forwarding address is confirmed in your main Gmail and that the filters show "Forward to" the new address. Only emails that arrive after the filters were made are forwarded.

**"Does Arth read my other emails?"** Only the separate inbox you made for Arth, and only the bank emails in it.

**"Can I use Outlook or another mail service?"** Not yet. Arth connects to Gmail only.

## Related

- [Privacy and offline-first](privacy-offline)
- [Catch Up](catch-up)
- [SMS scan history](sms-scan-runs)
- [Reconciliation](reconciliation)
- [Vault - storing credentials and passwords](vault)
