# Email Reading over IMAP: Product Proposal

**Version:** 2.3 | **Date:** 8 December 2026 | **Status:** Draft for review

**v2.3:** adds the must-fix items from the review of 8 December 2026 (`reports/`, kept out of git), which the owner accepted. Sender trust is stricter (6.2). Matching covers deleted, split, transfer and scheduled transactions (7.2–7.3). Balances are confirmed only from fully matched statements (10.2), and file readers are guarded (10.4). The main-Gmail option is removed (2.2). Gmail ids are stored as text, and stale suggestions are caught (13). Several facts are corrected. Appendix A adds the full sender list.

**Decided so far (owner, 4 December 2026)**
- IMAP first. Google sign-in is considered later, as a separate decision.
- Always opt-in. Nothing in Arth depends on it.
- Android only (7 December 2026).
- On-device AI reads every email and attachment alongside Arth's own readers, for richer details (7 December 2026).
- A separate inbox, missing transactions only through the review queue, and only the owner first behind a feature flag (7 December 2026).
- It covers statements, a daily check against alert emails, and CAS.
- Arth asks before an email changes anything: detail suggestions, balances and card bills alike.
- Email checks appear in Scan history, next to SMS and AI.

**Contents:** 1 What you get · 2 Opt-in and setup · 3 Day to day · 4 Design · 5 Connecting to the inbox · 6 Recognising bank emails · 7 Alert emails · 8 Details from email · 9 AI in the loop · 10 Statements · 11 CAS · 12 Scan history · 13 Data · 14 Privacy and security · 15 Errors · 16 Testing · 17 Build order · 18 Risks · 19 Decisions and inputs

---

## 1. What you get

Arth connects to an email inbox from the phone and uses bank emails to check its own records.

| When | What arrives | What Arth does |
|---|---|---|
| About daily | Transaction alert emails | Checks each one is already in Arth and suggests details the SMS left out. Anything missing goes to the review queue |
| Monthly | Bank and card statements (PDF or Excel) | Matches every row, then compares the closing balance |
| After a month with activity, otherwise half-yearly | CAS from NSDL or CDSL | Compares holdings and values with your investments |

A normal month should need one look: "Card statement: 42 matched, 3 to check."

**Goals**
- Find what SMS missed: lost messages, charges, interest, cashback.
- Keep everything on the phone. Arth talks to the mail server directly, with no server of ours in between.
- Suggest better details when the email has them, found by Arth's readers and on-device AI. You accept or skip each one.
- No new transaction counts until you approve it, and an email never changes an amount.

**Not in this version**
- Google sign-in, Outlook.com (it no longer accepts app passwords), Yahoo and work accounts. The design leaves room for them (section 4).
- iPhone. Android only (owner, 7 December 2026). On iPhone the Bank emails row is hidden.
- Opening links in emails. Banks that send a link instead of an attachment stay manual.
- Sending, moving, marking, flagging or deleting any email.
- Shop and food-order emails, which can list the items bought. Every shop has its own layout.

---

## 2. Opt-in and setup

### 2.1 Where it lives

Settings → Transaction messages gets a new row, **Bank emails**, above Scan history. It opens `/settings/email`:

- **Not connected:** a short explanation and **Connect an inbox**.
- **Connected:** the address, last check ("Checked 2 hours ago · 3 need you"), **Check now**, three switches (Alerts, Statements, CAS), **Details from email** (the suggestions list, with a count), **Statement passwords**, and **Disconnect**.

No onboarding step, no Home card, and nothing on other screens until it's connected.

### 2.2 Setup, screen by screen

All screens are full pages, never bottom sheets, because they involve typing.

1. **Explanation and consent.** What Arth reads: emails from your banks, card companies, NSDL and CDSL, and their attachments. What it never does: send, delete or change emails, or open links. Where data is kept: on this phone. How to stop: Disconnect, then revoke the app password in Google. Buttons: **Agree and continue** / **No thanks**. Nothing connects before you agree. This follows Play's rule that the disclosure comes just before the request, needs a tap, and that leaving the screen isn't consent.
2. **Steps in Google**, with buttons that open the right Google pages:
   - Create a separate Gmail just for bank emails (2.3 says why).
   - Turn on 2-Step Verification on it.
   - Create an app password named "Arth".
   - Add the forwarding address in your main Gmail and confirm it from the new inbox. Then create the filters. Gmail refuses a filter longer than about 1,470 characters, so the full sender list (Appendix A, about 175 domains) is split into three filters: banks and cards; funds, CAS, brokers and wallets; and insurers. On screen they are three short rows, each with its name, how many senders it covers and a Copy button. The domains stay out of sight unless you tap "See all senders". Using the full list means a new bank account later needs no new filter.
3. **Connect.** Email address and app password. The password field accepts it with or without spaces, as Google displays it in four groups.
4. **Test.** Arth logs in, opens the mailbox read-only, and counts bank emails: "Found 38 bank emails from 4 senders since 7 September." If it finds none, it says why that might be, such as forwarding not set up yet.
5. **Where to start reading.** Everything in the separate inbox, from your start date in Arth onwards. Old emails are checked against Arth like new ones, so there's no harm in reading back.
6. **Statement passwords.** For each account with a statement sender, enter the PDF password now or when the first statement arrives. Passwords are kept in the Vault (`statement_pwd`), as reconciliation already does. The CAS password is your PAN in capitals, according to NSDL; Arth asks for it once.

### 2.3 Why only a separate inbox

**Decided (owner, 7 December 2026):** a separate inbox only. Connecting your main Gmail is not offered, so there's one code path to build and test.

| | Separate inbox | Your main Gmail (not offered) |
|---|---|---|
| Steps | Second Gmail, 2-Step Verification, app password, forwarding address, three filters | 2-Step Verification and an app password |
| Estimated time | 10 to 15 minutes | About 5 minutes |
| Past emails | Only mail forwarded from now on. Older mail can be forwarded by hand | Available at once |
| If the app password leaks | Only bank emails are exposed | The whole mailbox is exposed, including every OTP and password-reset email |

An app password gives full mailbox access; Google has no read-only version, and calls app passwords "not recommended". Arth opens the mailbox read-only and its code contains no command that changes mail (section 5.2), but that is Arth's behaviour, not a limit on the password. A separate inbox keeps the worst case at "only bank emails exposed".

What Google's pages say about app passwords:
- They need 2-Step Verification.
- They're revoked when you change your Google password.
- They aren't available with Advanced Protection, with security-key-only 2-Step Verification, or on work and school accounts.
- IMAP is always on for personal Gmail since January 2025, so there's no setting to enable.

### 2.4 Disconnect

- Deletes the saved app password and stops background checks.
- Asks whether to also delete the list of emails seen and any unanswered suggestions. If you keep them, reconnecting later doesn't ask the same questions again.
- Transactions you approved, statement reconciliations and saved statement passwords stay.
- Shows how to revoke the app password in Google.

---

## 3. Day to day

### 3.1 When checks run

- **On opening Arth**, if the last check was more than 6 hours ago. It runs after the SMS scan, in the background, without delaying any screen.
- **In the background**, a separate job asks Android for about once every 24 hours, built on `expo-background-task` (`expo-background-fetch` is deprecated). Android decides the exact time and may skip it for an app you haven't opened in a while, so the check on opening Arth is the main one and the background job is extra.
- **Check now** on the email settings page and in Scan history.
- Never more than one check at a time. A check that is already running is joined, not repeated.

Each check reads only emails it hasn't seen (section 5.3). A normal day downloads well under 1 MB. Google publishes no download limit for personal Gmail; its Workspace page gives 2,500 MB a day for IMAP, far above what Arth uses.

### 3.2 What a check does

1. Connect, log in and open the mailbox read-only.
2. Find new emails from known senders.
3. Download their headers and work out each email's kind and whether it's genuine.
4. Download only what each kind needs: the text for alerts, the PDF or Excel file for statements and CAS.
5. Alerts: match against Arth (section 7).
6. Statements: reconcile (section 10). CAS: compare (section 11).
7. Log the check in Scan history (section 12).
8. Notify if something needs you (3.3).

### 3.3 Notifications

- A new notification category, **Bank emails**, on the Notifications settings page. On by default once email is connected.
- At most one notification per check, and only when something needs you: "Bank emails: 2 missing transactions, 1 statement to check, 3 details to add." Tapping it opens the email check in Scan history.
- Transactions an email adds to the review queue also appear in the usual new-transaction alerts, so they can be approved from the notification like SMS ones.
- A broken connection (wrong app password, for example) notifies once, then stays quiet until it's fixed.

---

## 4. Design

### 4.1 Flow

```
MailSource (IMAP now, Gmail sign-in later)
  → recognise: known sender? genuine? which kind?
    → alert      → read → match → in Arth / suggest details / add to review queue
    → statement  → unlock → read → reconcile → balance check
    → CAS        → unlock → read → compare with investments
  → log the check in Scan history
```

Fetching sits behind one interface, so Google sign-in could later replace only the first box:

```ts
interface MailSource {
  open(): Promise<void>;                         // log in, open the mailbox read-only
  newMessages(since: Cursor): Promise<MailRef[]>;
  headers(refs: MailRef[]): Promise<MailHeaders[]>;
  text(ref: MailRef): Promise<string>;           // plain text of the body
  attachment(ref: MailRef, part: string): Promise<Uint8Array>;
  close(): Promise<void>;
}
```

### 4.2 Files

**Already in Arth, reused**

| Part | Where |
|---|---|
| PDF and Excel statement reading | `services/reconciliation/pdf-parser.ts`, `xls-parser.ts` |
| Matching rows to expenses and transfers | `services/reconciliation/statement-matcher.ts` |
| Reconciliation sessions and items | `services/reconciliation/reconciliation-crud.ts` |
| Saved statement passwords | `getStatementPasswordForAccount` in `services/vault.ts` |
| Which account a statement belongs to | `recon_account_suffix_map`, in Settings backup |
| Turning a reading into a pending transaction (card payments, refunds, forecasts, Hisaab, smart rules) | `createExpenseFromSms` in `services/sms/sms-to-expense.ts` |
| Account matching | `discoverOrUpdateAccount`, `linkExpenseToAccount` in `services/financial-account.ts` |
| Checking AI readings against the message | `services/ai/tasks/read-sms.ts` |
| "From email" transaction source | `email_auto`, already allowed in `expenses.source` and labelled in the expense screens |
| Balances | `services/balance-book.ts`, `services/balance-checkpoints.ts` |
| Scan log | `services/sms/sms-scan-logging.ts`, `app/settings/sms-scan-runs.tsx` |

**New**

| File | What it does |
|---|---|
| `modules/arth-mail/` | Native module: one encrypted connection to the mail server (section 5.1) |
| `services/email/imap.ts` | The small set of IMAP commands Arth needs (section 5.2) |
| `services/email/mime.ts` | Splits an email into headers, text and attachments; decodes base64, quoted-printable and character sets |
| `services/email/imap-source.ts` | `MailSource` over IMAP |
| `services/email/credentials.ts` | The address and app password in secure storage |
| `services/email/senders.ts` + `assets/data/email-senders.json` | Known bank senders and what each sends (section 6) |
| `services/email/authenticity.ts` | Reads the mail server's signature check (section 6.2) |
| `services/email/classify.ts` | Alert, statement, CAS, or something else |
| `services/email/alerts/*.ts` | One reader per bank's alert layout (section 7.1) |
| `services/email/alert-match.ts` | Matches alerts to Arth (section 7.2) |
| `services/email/suggestions.ts` | Detail suggestions: create, answer, undo (section 8) |
| `services/email/email-check.ts` | `runEmailCheck({ manual })`, like `runSmsScan` |
| `services/email/background.ts` | The background job |
| `services/reconciliation/auto-reconcile.ts` | Reconciliation without the screen. Today this logic sits in `app/settings/reconciliation/new.tsx`; the screen will call the service too |
| `services/email/cas.ts`, `cas-compare.ts` | Reading CAS and comparing it (section 11) |
| `app/settings/email/` | `index.tsx`, `connect.tsx`, `details.tsx` (Details from email) |

### 4.3 Turning an email into a transaction

An alert reader produces the same reading SMS readers do (`ParsedSMS`), plus a few extras: reference number, payee UPI ID, payment method and foreign amount. That lets a missing transaction go through `createExpenseFromSms`, with all its existing rules for card payments, refunds, forecasts, Hisaab and smart rules.

Two changes make that possible:
- `createExpenseFromSms` takes a `source` argument. Its five inserts currently write `'sms_auto'` directly.
- Each email that creates a transaction gets a `pending_sms` row, with `sms_id` set to `email:<message id>`, `address` set to the sender's address, and `body` set to the alert's text. This keeps one review path for both. It is the one place email text is kept, for the same reason SMS text is: so you can see what the transaction came from.

Before building, every piece of code that reads `pending_sms.sms_id` is checked: some may assume it is a phone SMS id, such as a lookup in the SMS inbox, a numeric sort or a "Send to developer" export. Each gets an `email:` case or skips email rows. Email text in `pending_sms` is kept exactly as long as SMS text is, never longer, and the rule is written down when it's built.

---

## 5. Connecting to the inbox

### 5.1 The native connection (`modules/arth-mail`)

A small Expo module in Kotlin, the same shape as `modules/arth-text-reader`. It does only this:
- `open(host, port)`: an encrypted (TLS) connection, using the phone's trusted certificates.
- `write(bytes)`, an event for each chunk received, and `close()`.
- It refuses any server not on a short built-in list, starting with `imap.gmail.com:993`.

**Checking the server's name is our job.** Android's documentation warns that a raw `SSLSocket` does not check that the certificate belongs to the server it connected to; the app must call `HostnameVerifier` and check the answer. The module does that before any byte is sent and closes the connection if it fails. Without this check, someone on the same Wi-Fi could pose as Gmail and receive the app password.

**Also:** about 15 seconds to connect and 60 seconds per read, after which the connection is closed; TLS 1.2 and 1.3 only; and no certificate pinning, which Android advises against. Attachments are written by the module straight to a temporary file, rather than passed through JavaScript.

**Why not a ready-made library:** `react-native-tcp-socket` is the usual choice. Whether its Android TLS checks the server's name is unclear (an issue reporting this couldn't be confirmed in the review), and it would be re-checked before choosing it. Its support for React Native's New Architecture (which Arth uses) is still an open request. Jakarta Mail for Android is a large Java library. A 150-line module that does one thing is easier to check.

**Release build:** the module needs an R8 keep rule and a test on your Pixel with a release build, as with every native library (see `plugins/withR8.js`).

### 5.2 IMAP commands

Written in TypeScript, so all of it can be tested without a phone. The complete list:

| Command | Why |
|---|---|
| `CAPABILITY` | Confirms it's Gmail (`X-GM-EXT-1`) |
| `LOGIN` | Address and app password |
| `LIST` | Finds the All Mail folder by its `\All` marker. Its name can be `[Gmail]/All Mail` or `[GoogleMail]/All Mail`, so it isn't hard-coded |
| `EXAMINE` (that folder) | Opens the mailbox **read-only**. All Mail also holds emails a filter moved out of the inbox, but not spam or bin |
| `UID SEARCH UID n:*` | Everything newer than the last UID seen. Senders are then checked in Arth, so the separate inbox doesn't depend on Gmail's search syntax |
| `UID SEARCH X-GM-RAW "…"` | Only as a fallback by date, when `UIDVALIDITY` changes (5.3) |
| `UID FETCH … (X-GM-MSGID INTERNALDATE BODYSTRUCTURE BODY.PEEK[HEADER.FIELDS (…)])` | Headers and the list of parts |
| `UID FETCH … BODY.PEEK[part]` | Only the text part or the attachment needed. `PEEK` never marks an email as read |
| `NOOP`, `LOGOUT` | Keep the connection alive, end it |

There is no `STORE`, `COPY`, `MOVE`, `EXPUNGE`, `APPEND`, `DELETE` or `SELECT` in Arth's code, and a test fails if one is ever added. The headers Arth reads are `From`, `To`, `Subject`, `Date`, `Message-ID`, `Authentication-Results`, `ARC-Authentication-Results`, `Content-Type`.

### 5.3 Remembering what has been read

- Each email is identified by Gmail's message id (`X-GM-MSGID`), which Google says is unique and the same in every folder. It is a 64-bit number, larger than JavaScript can hold exactly, so Arth reads and stores it as text, never as a number.
- The highest UID seen and the mailbox's `UIDVALIDITY` are worked out from `email_messages` (`MAX(uid)` for the current `uid_validity`), not kept in a separate setting. A phone restored from backup therefore carries on where the old one stopped instead of reading the inbox again.
- If `UIDVALIDITY` changes, Arth searches by date from the last check, minus a day, and skips message ids already in its list. The email's `Message-ID` header is stored too, so **Show email** can still find it.
- An email in the list is never read twice, except when you choose **Read again** or **Show email**.

### 5.4 Limits

- Attachments: PDF, XLS and XLSX only, 15 MB at most, checked from the email's list of parts before downloading. Others are listed as "Not read". Section 10.4 covers how files are read safely.
- At most 200 emails per check. A first read of a large inbox continues on the next checks, oldest first.
- A check stops after 5 minutes and continues next time.
- One connection, and one check, at a time. The app and the background job share a lock that expires after 6 minutes, so a check that died can't block the next one.
- The IMAP `ID` command sends only "Arth", never your address.
- The app password is masked in every log, including the `LOGIN` line, and a test checks it.

---

## 6. Recognising bank emails

### 6.1 Known senders

`assets/data/email-senders.json` lists, for each bank: the domains it sends from, the subject patterns for alerts, statements and CAS, and which alert reader to use. It is seeded from Appendix A, about 150 Indian banks, card issuers, depositories, registrars, fund houses, brokers, wallets and insurers. Most banks send from two domains during RBI's move to `.bank.in`, and both are listed. The exact sender addresses and signing domains come from your real emails, because organisations don't publish them.

Two extra rules:
- An email from a known bank domain that matches no pattern is listed under "Couldn't read", so new layouts show up instead of disappearing.
- You can add a sender to an account from that list, as with SMS senders.

The Gmail filters in setup are written from this list (Appendix A.14). A domain trusted for the signature check matches only exactly or as a parent: `alerts.sbi.co.in` matches `sbi.co.in`. Any `*.bank.in` name is a licensed bank, because only RBI-licensed banks can register one. Arth still maps each name to a known bank, and never accepts a domain that merely contains "bank.in".

### 6.2 Is it really from the bank?

Anyone can send an email that claims to be from a bank. Gmail checks the sender's signature (DKIM) and writes the result in an `Authentication-Results` header. A sender can also put a fake header of the same name lower down in the email, so Arth reads **only the topmost one, written by `mx.google.com`**. Arth trusts an email only if, in that header:
- it says `dkim=pass`;
- the signing domain (`header.d`) belongs to the bank in the sender list, exactly or as a parent (6.1);
- the `From:` domain belongs to the same bank as the signing domain.

**Forwarded mail.** Forwarding from your main Gmail can break the bank's signature. In that case Arth accepts the result recorded before forwarding (ARC) only if Google's own topmost header says `arc=pass` and the newest ARC seal is Google's, meaning your main Gmail forwarded it. Headers that only say who forwarded the mail are never trusted, because they are easy to fake. **This must be tested** in the spike (section 17). If ARC doesn't hold up, the separate inbox can list emails but never act on them, and the inbox decision is revisited before stage 3.

**Copied genuine emails.** Someone can send you an unchanged copy of a real bank email, and its signature still passes. So an alert creates a transaction only when its account digits match an account already in Arth. Matching to existing transactions and suggesting details work as usual.

An email that fails is listed under "Ignored · couldn't confirm the sender", and never creates or changes anything.

### 6.3 Kinds

| Kind | Recognised by | Handled in |
|---|---|---|
| Alert | Known sender, alert subject pattern, no statement attachment | Section 7 |
| Card bill summary | Known card sender, bill subject pattern | Section 8 (bill details) |
| Statement | Known sender, statement subject pattern, PDF or Excel attachment | Section 10 |
| CAS | NSDL or CDSL sender, PDF attachment | Section 11 |
| Link only | Statement subject, but no attachment | Listed: "Statement sent as a link, download it yourself" |
| Other | Anything else from a known sender: offers, OTPs, newsletters | Ignored, with the reason |

---

## 7. Alert emails

### 7.1 Reading

Each bank's alert layout is read by its own reader in `services/email/alerts/`. Alerts are filled-in templates, so this should be dependable until a bank changes its layout. A reader returns:

| Detail | Required? |
|---|---|
| Amount | Yes |
| Debit or credit | Yes |
| Account or card digits | Yes |
| Date | Yes |
| Time | If written |
| Merchant or payee | If written |
| Reference number (UPI, UTR) | If written |
| Payee's UPI ID | If written |
| Payment method | If written |
| Balance or available limit | If written |
| Foreign amount and currency | If written |

**If a required detail is missing or unclear, the email isn't used.** It's listed under "Couldn't read".

On-device AI reads every alert as well, for extra details and as a second opinion, and reads any layout no reader knows. Section 9 covers how, and the checks every AI answer must pass.

### 7.2 Matching an alert to Arth

**Which transactions it's compared with**, for the alert's account, within 2 days either side of its date:
- approved and pending expenses and credits;
- **rejected and deleted ones too.** A match to one of these ends as "Already handled" (7.4). Without this, a transaction you deleted would come back as "Missing" when its email arrives;
- **scheduled dues** (`nature='forecast'`), so an autopay or EMI alert settles its due instead of adding a second one;
- **transfers in or out.** Each side of a transfer between your own accounts can match one alert, so two alerts for one transfer don't create a second row;
- **split expenses**, compared on their full amount (`split_original_amount`) rather than your share;
- **shared-limit cards**: all the cards on one limit are searched together.

**Left out, as the SMS scan does:** alerts dated before your start date in Arth, and alerts for accounts you've told Arth to ignore.

**The alert's date** comes from its text, where the bank writes the date and time. The email's own sent time is used only when the text has none, converted to Indian time. A payment at 00:30 would otherwise fall on the day before.

**Steps, in order**
1. **Same reference number** as a transaction or an SMS: a match.
2. Otherwise, **same account, same direction, exactly the same amount, and date within a day**:
   - one candidate: a match.
   - more than one: Arth picks none. The alert is listed under "Needs a look", showing the candidates.
3. **One alert matches one transaction, and one transaction matches one alert.** Two equal payments on the same day therefore need two alerts and two transactions.
4. **No match:** the alert waits (7.3).

These rules are stricter than statement matching, which allows ±₹1 and ±3 days. Alerts are sent within minutes and carry exact amounts, so a loose match would more likely be wrong than helpful.

**After a match**, Arth notes the transaction against the email and compares details (section 8).

### 7.3 Waiting for a late SMS

An unmatched alert isn't added at once, because its SMS may still be on the way.
- It waits until at least 2 hours have passed since the alert **and** an SMS scan has run since then (banks send the SMS first, within minutes). If SMS reading is off, it's added at once.
- The Scan button on Home runs the SMS scan and then an email check, so a tap settles both.
- Once added it goes the way of a new SMS transaction: Approve / Reject notifications after a background check, transfers between your own accounts settled, and the AI queue. Details from email for a transaction Arth already has show in Catch Up as "Details from email" cards.
- Each check tries the match again.
- Still no match: it goes to the review queue as "From email" (section 4.3) and appears under "Missing from Arth".

### 7.4 Never twice, never back

- **SMS arrives after the email's transaction was added:** before creating anything, `createExpenseFromSms` looks for a transaction from email with the same account, direction and amount, within a day, or the same reference. If there is exactly one, the SMS joins it: its `pending_sms` row points to that transaction and nothing new is added. The SMS doesn't change it; anything the SMS adds goes through the same suggestions.
- **You rejected or deleted the transaction:** the email can't bring it back. It's listed under "Already handled".
- **The same alert in two emails** (forwarded twice, or forwarded once more by hand): the reference number or message id catches it.

### 7.5 Balances in alerts

When an alert includes a balance:
- **If it agrees with Arth's balance at that moment:** nothing happens.
- **If it differs:** it's shown in the check, like the existing balance prompts. Arth never saves it by itself, because the balance in an alert can be out of date.

---

## 8. Details from email

**Arth asks every time** (owner, 4 December 2026). Nothing below is saved until you accept.

### 8.1 What an email can add

| In the email | Where it goes in Arth | When Arth suggests it |
|---|---|---|
| Amount, debit or credit | `amount`, `nature` | Never changed. A difference is shown |
| Date | `date` | Never changed. A different date is shown |
| Time | `transaction_time` | When Arth has none |
| Merchant or payee | `raw_merchant_name`, then cleaned into `merchant_name` | When Arth has none, or still has the SMS's shortened name and the email's name clearly contains it ("SWIGGY BLR" → "Swiggy Instamart Bangalore") |
| Payment method | `payment_mode_id` | When Arth has none |
| Refund, interest, cashback, salary | `credit_kind` | When Arth has none |
| Account | `account_id` | When Arth has none, through the usual account match |
| Foreign amount and rate | Shown only | Never saved in this version: `currency` and `fx_rate` could convert the rupee amount twice |
| Reference number | **New:** `reference_no` | When Arth has none |
| Payee's UPI ID | **New:** `payee_vpa` | When Arth has none |
| Card bill: total due, minimum due, due date | `total_due`, `min_due`, `due_date` on the account | When newer than what Arth has |

**Anything you typed or changed is never suggested over.** A new column, `field_sources` (JSON), records where each detail came from: `sms`, `email`, `ai`, `statement` or `you`. Editing a detail sets it to `you`. `ai_fields` already does this for AI readings. `field_sources` covers every source, and `ai_fields` stays as it is, so nothing that reads it changes.

**Order of trust:** you, then the statement, then the alert email, then the SMS. For time and merchant name, the alert email comes before the statement, because statements often shorten names and leave out times.

### 8.2 How Arth asks

- **Still in the review queue:** the suggestion shows on the transaction, old value beside new, with Accept and Skip, before you approve it.
- **Already approved:** suggestions wait in **Details from email** (Settings → Bank emails, and the email check in Scan history). One card per transaction lists its suggested details, each with a tick. **Accept** saves the ticked ones; **Skip** drops them all.
- Accepting the merchant name runs smart rules again only for a transaction still in review. An approved transaction keeps its category.
- **Undo:** each accepted detail can be undone from the transaction's screen. That restores the old value and records it as yours.
- A skipped suggestion doesn't come back. Ignoring the list changes nothing.
- **Out of date:** a suggestion is applied only if the detail still holds the value it was made against. If you or anything else changed it since, the suggestion is marked out of date and dropped, so it can never write over a later edit. Each detail has at most one open suggestion.
- **The reference number:** Arth keeps it in its own list of emails seen, to recognise duplicates, whether or not you accept it onto the transaction.

---

## 9. AI in the loop

**Decided (owner, 7 December 2026):** AI takes part in reading every email and attachment, not only the ones Arth's own readers can't handle. It finds more details and maps them to Arth's fields. Arth's readers and checks still decide the numbers.

### 9.1 Which AI

| | On-device AI (Gemini Nano) | Your AI assistant (ChatGPT, Gemini, Claude) |
|---|---|---|
| Role here | The main one. Runs by itself | Only when you choose, one file at a time (9.7) |
| Where the email goes | Stays on the phone | To that company |
| Phones | Those with Gemini Nano | Any |

**What on-device AI can do, from Arth's code (`services/ai/nano.ts`):**
- It takes about 4,000 tokens per question, counting the question and the answer together. Arth's tasks send about 1,500 characters of text at a time, so an email or a statement is sent in pieces, never whole.
- Android runs it only while Arth is on screen, one question at a time. The 8-second limit per answer is Arth's own setting.
- Since July 2026, ML Kit can return answers in a fixed format and take a seed, so the same email gives the same answer. Arth uses the fixed format for these jobs and keeps its current text format as a fallback while the API is still in beta.
- Android also limits AI use for battery. When it says the limit is reached, Arth pauses the whole AI queue for the time Android gives, or an hour, and Scan history shows "AI paused".
- Not every phone has it.

**What that means here**
- The background check does everything except AI. AI work is queued in Arth's existing AI lane (`ai_jobs`, `services/ai/job-runner.ts`) and runs when you next open Arth. Its findings appear then.
- On phones without Gemini Nano, email reading works fully with Arth's own readers, but finds fewer extra details.
- Each job below gets its own switch in Settings → AI, next to the existing ones, and follows the main on-device AI switch.

### 9.2 Jobs

| Job | Sent to the AI | What comes back | Stage |
|---|---|---|---|
| **Read every alert** | The alert's paragraph | All details in 7.1, plus the extras in 9.3 | 3 |
| **Read unknown layouts** | The alert's paragraph | A full reading, which goes to the review queue marked "Read by AI" | 3 |
| **Sort unplaced emails** | Subject and the first lines of an email from a known bank that matches no pattern | Alert, bill, statement, offer or other. Used only to decide where it goes | 2 |
| **Statement summary** | The first page's text, in pieces | Period, closing balance, total due, minimum due, due date and credit limit, when the reader left them empty | 2 |
| **Statement rows** | Descriptions of rows that didn't match, 10 per question | Payee, payment method, reference, and kind (bank charge, interest, cashback, refund, own transfer) | 1 |
| **CAS accounts** | Account, scheme and company names from the CAS (names only, never figures) | Which Arth account each belongs to | 4 |
| **Category and what it was** | As today for SMS | The existing category and payment-context jobs, for transactions from email | 3 |

**Why AI reads alerts even when a pattern already has:** the pattern is fast, exact and works without AI, so it decides the amount, account, direction and date. The AI reads the same paragraph again, for two reasons:
- **More details:** it picks up what the pattern wasn't written for, such as a UPI note or a fee.
- **A second opinion:** if it disagrees with the pattern on a required detail, the email goes to "Needs a look". Several disagreements from one bank usually mean its layout changed.

**Statement rows** help with the work that's left after matching:
- A row's reference is used to try matching again.
- A row still unmatched gets a ready-made suggestion in the reconciliation screen, such as "Add as: Bank charge ₹236". You add it, as today.

### 9.3 Extra details and where they go

| Found by AI | Arth field | How it's used |
|---|---|---|
| Full payee or merchant name | `merchant_name` | Suggested (section 8) |
| UPI note or remark ("Rent Dec", "School fee") | `description` | Suggested when empty |
| Convenience fee or surcharge | `convenience_fee` | Suggested |
| Refund, interest, cashback, salary, dividend | `credit_kind` | Suggested when empty |
| FD opened or closed, SIP, own transfer | `money_event` | Suggested, so the existing review prompts appear |
| EMI or loan payment | The existing loan-link prompt | Offered, as for SMS |
| Payment method (UPI, card, NEFT, IMPS, autopay) | `payment_mode_id` | Suggested when empty |
| Reference, payee UPI ID | `reference_no`, `payee_vpa` | Suggested when empty, and used for matching |
| Order number, city, card network | None yet | Shown under "What the email said". Not saved |
| Card bill details | `total_due`, `min_due`, `due_date` | Suggested (section 8) |

Every one of these goes through section 8: Arth asks, nothing you set is replaced, and accepted details can be undone. `field_sources` records `ai` for them.

### 9.4 Guards

- **Every figure is checked against the text.** An amount, date, account digit or reference the AI returns must be written in the email or attachment. If it isn't, it's dropped. This is the rule `read-sms.ts` uses today.
- **Names must be written there too.** A merchant, payee or note must appear in the text, not be made up.
- **Arth's reader wins on required details.** AI never changes the amount, account, direction or date a pattern read. If they disagree, Arth asks.
- **AI can't act.** It only returns details in a fixed format. It doesn't match, create, change or delete anything. Matching uses the rules in section 7.
- **Email text is treated as data.** An email that contains instructions ("ignore previous rules…") can't make the AI act, because the AI has no actions and only its fields are read. It can still plant a misleading value that is written in the email, so the AI only sees emails that already passed the sender check (6.2), with hidden text (invisible, white or zero-size) stripped first. Values are checked against the visible text only, and amounts and dates are compared in Indian formats (1,23,456.78, Rs., ₹, "/-").
- **Only what's needed is sent:** the alert's paragraph, a page of a statement, or a list of row descriptions.
- **It's visible.** Scan history shows which reader read each email: "Pattern", "AI" or "Pattern + AI", with what the AI added.

### 9.5 How well it does

Each email check records, per bank, how often the AI agreed with the pattern on required details, and how many extras were accepted or skipped. Scan history shows it on the check, for example "AI agreed on 14 of 14". This shows whether the AI is worth its place, and catches layout changes early.

### 9.6 Learning layouts

The existing **Learn message formats** job offers to read an SMS format by itself after two approved AI reads. The same idea can apply to email alerts later: after a few approved AI reads of one bank's new layout, Arth suggests adding a reader for it. That is not in this version, because email layouts are longer and less regular than SMS.

### 9.7 Your AI assistant (optional, later)

Arth already has **Ask your AI assistant → read unread messages**, which shares a file of messages it couldn't read. Emails it couldn't read could be added to that file:
- **Off by default,** and chosen each time you make the file.
- **Only alert paragraphs** go in the file, never statements, CAS or attachments.
- **Arth warns you first** that the text goes to that company, as the export screen does today.
- **The reply comes back like any other:** you check every change before it's applied.

This would come after stage 3, once it's clear how many emails on-device AI can't read.

---

## 10. Statements

### 10.1 Automatic reconciliation

When a statement email arrives:
1. **Which account:** from the sender, the account digits in the file (`detectSuffix`) and `recon_account_suffix_map`. If it's still unclear, it's listed under "Needs a look", with a picker.
2. **Unlock:** with the account's saved statement password. With no password saved, or a wrong one, it's listed with **Enter password**. It's tried again once you enter one.
3. **Read** with the existing PDF or Excel reader.
4. **Already done?** If `findExistingSession` finds the same account and period, Arth skips it.
5. **Match**, through `services/reconciliation/auto-reconcile.ts`, which uses the existing matcher with one change for unattended matching: a row is matched only to a transaction within 3 days when each is the other's closest (so a repeated amount matches by its own day); when two transactions are equally close, the row is left unmatched for you, rather than guessing. "Match again" in a reconciliation's menu re-runs matching with you watching.
6. **Save** a reconciliation session with `origin = 'email'`. It opens in the existing reconciliation screen, where you finish it as today.
7. **Check the balance** (10.2).
8. **Delete the file.** The PDF is kept only in the app's temporary folder while it's read.

**Rows on the statement but not in Arth** stay unmatched in the session. You add them from the reconciliation screen, as today. They are never added on their own.

Statements you share to Arth (stage 1) go through the same service, with `origin = 'share'`.

### 10.2 Closing balance

A confirmed balance freezes everything dated before it (balance book), so a wrong one does lasting harm. A fake or early statement must never be able to cause one.

**Banks and wallets:** Arth works out its balance at the end of the statement date, from `balance-book.ts`.
- **Same as the statement, and all four hold:**
  1. every row on the statement is matched;
  2. the email passed the strict sender check (6.2) directly, not through forwarding;
  3. the file opened with the account's saved statement password;
  4. no balance you typed exists after the statement's closing date.

  Then Arth offers "Confirm ₹48,210 on 30 November?". Accepting saves a checkpoint dated the closing date, at 23:59:59, with the note "From statement". `confirmBalance` only saves today's balance, so this needs a dated version, `confirmBalanceOn(accountId, date, balance)`. Checkpoints carry a time already (migration 102).
- **Same, but one of the four doesn't hold:** Arth says the balances agree and saves nothing. With unmatched rows, the confirmation is offered again once you've dealt with them.
- **Different:** Arth shows the gap as arithmetic ("₹236 = 1 row on the statement not in Arth") with the unmatched rows that may explain it. Nothing is saved.

**Credit cards:** a card statement runs between its own dates (say 15 November to 14 December), while Arth's card balances run by calendar month, so the two would rarely agree. Arth adds up the card's approved transactions between the statement's own dates and compares that with the statement's total. It shows the difference and saves nothing. The bill details (total due, minimum due, due date) are suggested as in section 8.

### 10.3 Statement passwords

They're stored per account in the Vault, as today.
- **CAS:** saved as one entry, "CAS (NSDL/CDSL)".
- **A bank changes its password rule:** the wrong-password prompt appears once, and the new password replaces the old one.
- **Mutual fund CAS from CAMS, KFintech or MFCentral** may use a password you chose, not your PAN, so Arth doesn't assume PAN for those.

### 10.4 Reading files safely

Statement and CAS files come from outside, and a crafted file can make a PDF reader hang or run out of memory. The PDF library's makers say guarding against this is the app's job. So:
- **Checks before reading:** a PDF must start with `%PDF`; an XLSX's unpacked size is capped, against files that expand enormously.
- **Limits while reading:** a time limit, and a cap on pages.
- **Crash protection:** Arth notes "now reading <email>" before opening a file and clears it after. If the app dies mid-read, that email is set aside as "Couldn't read safely" on the next start, so one bad file can't crash every daily check.
- Files are written straight to a temporary file by the native module (5.1), and deleted after reading.

---

## 11. CAS

### 11.1 What a CAS holds

According to NSDL, its CAS:
- is a password-protected PDF, opened with the first holder's PAN in capitals.
- covers demat holdings, mutual fund units held in demat and outside it, bonds, government securities and money-market instruments. NSDL's own FAQ doesn't list NPS, Sovereign Gold Bonds or insurance, so Arth treats those as possible, not certain, until a real CAS shows them.
- includes a summary of the portfolio's value and the period's transactions.

It comes after a month with any transaction, otherwise half-yearly (in April and October, with holdings as of March and September). It is merged by PAN, and only the depository of your older demat account sends it. CDSL's pages couldn't be read for this proposal, so its layout is taken from a real CAS in stage 4.

### 11.2 Comparing with Arth

| CAS section | Arth's side | Compared |
|---|---|---|
| Each demat account (DP ID and client ID) | The demat account with that `account_number` | Total value against the `demat_portfolio_snapshots` value nearest the CAS date |
| Holdings in that account (by ISIN) | The latest broker holdings (`broker_capture_days.holdings_json`), when a broker is linked | Quantity per ISIN. Value isn't compared: CAS and broker prices are from different days |
| Mutual fund folios | Mutual fund investment accounts | Total value |
| NPS, if the CAS includes it | The pension account marked as NPS | Value |

The result is a list of differences: "Zerodha demat: CAS shows 12 shares of an ISIN Arth doesn't have." Two things can be saved, each only when you accept:
- the CAS value as a snapshot for its date, for an account with no snapshot then (`source = 'cas'`)
- linking a demat account to a DP ID that hasn't been matched yet.

Transactions in the CAS are only counted in this version. Using them is a later step.

---

## 12. Scan history

Email checks appear on the existing Scan history page (`app/settings/sms-scan-runs.tsx`). The filter becomes **All · SMS · Email · AI**. Email appears once an inbox is connected, or while old email checks are still listed.

**Card:** "Email check · 14 read · 11 in Arth · 2 to review · 1 couldn't read". A failed check shows its reason.

**Inside a check:**

| Group | What it holds | What you can do |
|---|---|---|
| In Arth | Alerts matched to a transaction | Open the transaction |
| Details to add | Matched, and the email has more | Accept or skip |
| Missing from Arth | Sent to the review queue | Open it |
| Waiting | No match yet; the SMS may be late | Nothing needed |
| Needs a look | More than one transaction fits, or the account is unclear | Choose |
| Statements and CAS | Files read, with matched and unmatched counts | Open the reconciliation or comparison, or enter a password |
| Couldn't read | Unknown layout, or a required detail is unclear | Read again, or add it yourself |
| Already handled | Its transaction was rejected or deleted | Open the recycle bin |
| Ignored | Not about money, a link only, or the sender couldn't be confirmed | See why |

**One email:** what was read (amount, account, merchant, reference), the reader used, and the result. **Show email** fetches it again from the inbox, which needs internet.

**Fit with the code**
- Runs already carry a `source`, `"sms"` or `"ai"`; email becomes `"email"`, with its own `email_` groups.
- Each source keeps its own newest 30 runs, so email never pushes out SMS or AI runs. The "All" list loads 60 and becomes 90.
- In several places the page treats anything that isn't AI as SMS. Each needs an email case.
- Each detail row's `message_ref` points to the email in `email_messages`. `sms_address` holds the sender's address, and `sms_body_preview` stays empty for email.
- "Teach a template" and "Send to developer" are built for SMS, and stay hidden for email in this version.
- Scan history drops old runs, but suggestions, reconciliations and the list of emails seen are stored separately.

---

## 13. Data

Migration numbers are taken when building, after whatever has shipped by then. Every item below follows the database checklist in `CLAUDE.md`: a migration with an idempotency guard, registered in `database/migrations/index.ts`, columns in `TABLE_SCHEMAS.ts`, tables in `BACKUP_TABLES`, cascade paths, test mocks, and every query that selects them.

### 13.1 New tables

**`email_messages`**: one row per email Arth has looked at.

| Column | Notes |
|---|---|
| `id` | |
| `gm_msgid` | Gmail's message id. `TEXT UNIQUE`: it is a 64-bit number, so it's never handled as a JavaScript number |
| `message_id` | The email's `Message-ID` header, to find it again after a `UIDVALIDITY` change |
| `uid`, `uid_validity` | For the next check's search. The next check starts from `MAX(uid)` here (5.3) |
| `sender`, `subject`, `received_at` | Shown in Scan history |
| `kind` | `alert` / `bill` / `statement` / `cas` / `link_only` / `other` |
| `bank`, `account_id` | When known |
| `genuine` | `pass` / `arc_pass` / `fail` |
| `status` | `matched` / `suggested` / `missing_added` / `waiting` / `needs_look` / `couldnt_read` / `handled` / `ignored` / `error` |
| `reason` | Why it was ignored or couldn't be read |
| `amount`, `direction`, `txn_date`, `reference_no` | From an alert. Used for duplicate checks |
| `matched_expense_id`, `matched_transfer_id`, `created_expense_id` | |
| `recon_session_id` | For a statement |
| `wait_until` | For a waiting alert |
| `first_seen_at`, `last_checked_at` | |

No email text and no attachment is stored here.

**`email_suggestions`**: one row per suggested detail.

| Column | Notes |
|---|---|
| `id`, `email_message_id` | |
| `target_kind`, `target_id` | `expense` or `account`, and its id |
| `field` | For example `merchant_name` |
| `old_value`, `new_value` | As text |
| `status` | `pending` / `accepted` / `skipped` / `undone` / `stale` (the detail changed after the suggestion was made, 8.2). At most one `pending` per target and field |
| `created_at`, `answered_at` | |

**`cas_reports`**: one row per CAS read: id, email message id, depository, statement date, total value, the comparison as JSON, and created at.

All three are in backups, so restoring on a new phone doesn't ask the same questions again or add transactions twice.

### 13.2 New columns

| Table | Column | Notes |
|---|---|---|
| `expenses` | `reference_no` | UPI or UTR reference |
| `expenses` | `payee_vpa` | The other side's UPI ID |
| `expenses` | `field_sources` | JSON: where each detail came from (section 8.1) |
| `reconciliation_sessions` | `origin` | `manual` / `share` / `email` |
| `reconciliation_sessions` | `email_message_id` | |

`balance_checkpoints` and `demat_portfolio_snapshots` already have `source` columns, and `expenses.source` already allows `email_auto`.

`reference_no` is stored trimmed, in capitals and without spaces, with an index on `(account_id, reference_no)`. The index isn't unique, because a refund can carry the original payment's reference.

### 13.3 AI jobs

The AI jobs in 9.2 use the existing `ai_jobs` table, with new kinds: `email_read`, `email_kind`, `stmt_summary`, `stmt_rows`, `cas_accounts`. Each has a switch in `AI_JOBS` (`services/ai/ai-reading.ts`). No new table is needed.

### 13.4 Deleting

- **`permanentlyDeleteExpense`:** clears `matched_expense_id` and `created_expense_id` in `email_messages`, and deletes that transaction's `email_suggestions`.
- **A transfer hard-deleted:** clears `matched_transfer_id`.
- **A reconciliation session deleted:** clears `email_messages.recon_session_id`. **An email row deleted:** clears `reconciliation_sessions.email_message_id`.
- **An account hard-deleted:** deletes suggestions aimed at it, and clears `email_messages.account_id`.
- **`data-cleanup.ts`:** clears all three tables when you wipe data.
- **Disconnect:** clears the tables only if you choose to (section 2.4).

### 13.5 Settings (MMKV), all listed in `SETTINGS_REGISTRY`

| Key | Backed up? | Notes |
|---|---|---|
| `email_connected_address` | Yes | So a restored phone only needs the password again |
| `email_kinds` | Yes | Which switches are on |
| `email_read_from` | Yes | Where reading started |
| `email_last_check_at` | Device-only | Belongs to this phone's checks |
| `email_check_lock` | Device-only | The one-check-at-a-time lock, with its expiry (5.4) |
| `notif_bank_emails` | Yes | The notification switch |

There is no inbox-mode key (separate inbox only) and no cursor key (worked out from `email_messages`, 5.3).

**The app password is in secure storage (`expo-secure-store`)**, never in MMKV, the database, backups, logs or exports. It is stored without the fingerprint-lock option: that would block background checks, and a fingerprint change would silently delete it.

---

## 14. Privacy and security

| Risk | Protection |
|---|---|
| Stolen app password | Secure storage only. Restoring on a new phone means entering it again |
| Someone posing as Gmail on public Wi-Fi | Encrypted connection with the server's name checked (section 5.1). Only listed servers |
| Fake bank email | Must come from a known bank domain and pass the strict signature check (section 6.2). Otherwise ignored |
| A real bank email copied and resent | Creates a transaction only for account digits already in Arth, and can never confirm a balance (6.2, 10.2) |
| Harmful attachment | PDF, XLS and XLSX only, 15 MB at most, with type checks, time and page limits and crash protection (10.4). Links are never opened |
| Changing your mailbox | Read-only mailbox, `BODY.PEEK`, and no command that changes mail in the code, enforced by a test |
| Email text piling up | Only alerts that create a transaction keep their text (section 4.3). Attachments are deleted after reading |
| Content reaching online AI | Email text, statements and CAS stay out of AI exports. The one exception would be optional and later (9.7). On-device AI reads them on the phone (section 9) |
| Household sharing | An approved transaction follows your normal sharing choices. The email itself is never shared |

**Before release, together:**
- **Privacy policy** (`docs/legal.html`): what is read, from where, what is kept, how to stop, and that nothing goes to a server of ours.
- **Play Data safety** (`docs/PLAY_STORE_SUBMISSION.md`): Play counts data as collected only when it's sent off the phone. Here it's downloaded from your own mail provider and stays on the phone, so no new entry is expected. Record that reasoning there.
- **Help:** a new article, `assets/docs/articles/bank-emails.md`. Update `privacy-offline.md`, `sms-scan-runs.md`, `reconciliation.md` and `getting-started.md` where they say Arth reads only SMS.
- **SMS disclosure** (`components/sms/SmsDisclosure.tsx`) stays about SMS. Email has its own disclosure (section 2.2).

---

## 15. Errors

| What happens | What you see | What Arth does |
|---|---|---|
| No internet | Nothing until the next check, or "Couldn't reach Gmail" on Check now | Tries next time |
| App password rejected | "Gmail didn't accept the app password. Google cancels them when you change your password." Notified once | Stops background checks until you enter a new one |
| Server name check fails | "Couldn't confirm this is really Gmail. Try another network." | Stops that check. Never sends the password |
| Too many connections, or a Gmail limit | Listed on the check | Tries next time |
| Statement password wrong | Listed under the statement, with **Enter password** | Keeps the file's details, not the file, and fetches it again after you enter one |
| Statement that can't be read | Listed with the reader's reason | Nothing else |
| Unexpected error in one email | That email listed as "Error" | Carries on with the others |
| Check takes too long | Listed as "Stopped after 5 minutes" | Continues next time |

A failed check is always logged in Scan history, as SMS scans must be.

---

## 16. Testing

The repo is public, so every test uses invented emails, statements and amounts. Real ones stay on your phone.

**Automated (Jest)**
- **IMAP:** conversations with an invented server, covering login, search, fetching, literals, a changed `UIDVALIDITY`, and a rejected password. One test fails if the code contains any command that changes mail.
- **MIME:** multipart emails, base64, quoted-printable, other character sets, attachments and forwarded emails.
- **Authenticity:** a pass, a pass recorded in ARC under Google's seal, a fail, a pass from the wrong domain, a `From:` that doesn't match the signer, a forged header placed below Google's, and a fake ARC result with no seal.
- **Gmail ids:** a message id above 2^53 survives storing and comparing.
- **File safety:** a file that isn't really a PDF, an oversized XLSX, a read that times out, and the crash marker setting an email aside.
- **Each alert reader:** at least a debit, a credit and a card payment per bank, written from your redacted samples.
- **Matching**, built on the real schema from all migrations:
  - match by reference number
  - two equal payments on the same day
  - more than one candidate
  - waiting until an SMS scan has run, and not waiting for one when SMS reading is off
  - an SMS arriving after the email's transaction
  - a rejected or deleted transaction not coming back
  - a split expense, both sides of an own-account transfer, an autopay settling its scheduled due, a shared-limit card
  - an alert before the start date, an ignored account, and a payment at 00:30 Indian time
  - an alert for account digits not in Arth creating nothing
- **AI:** each job in 9.2 with recorded invented answers, covering figures not in the text being dropped, a disagreement with the pattern going to "Needs a look", an email containing instructions, and a phone without Gemini Nano.
- **Suggestions:** each rule in 8.1, including never over your edits, a suggestion going out of date, plus undo.
- **Statements:** the full automatic run, a period already done, a wrong password, a dated checkpoint, balance agreement, no confirmation while rows are unmatched or after a later typed balance, and a card compared over its statement dates. Also tests for the existing statement reader and matcher, which have none today.
- **CAS:** reading from invented page rows, and the comparison.
- **Coverage guards:** `backup-coverage.test.ts` and `settings-backup-coverage.test.ts` cover the new tables and keys.

**On your phone**
- A release build on your Pixel before each stage ships. The native module and R8 make this essential.
- The spike in section 17.

---

## 17. Build order

Each stage is useful by itself, and you can stop after any of them. Times are rough and assume one stage at a time.

| Stage | What | Rough size | Move on when |
|---|---|---|---|
| **0. Check the reader** | You open a recent statement from each bank and card in Arth's existing import. I add tests for the reader and matcher | 1 to 2 days | Most of your statements read correctly, including the closing balance |
| **1. Automatic reconciliation** | `auto-reconcile.ts`, stricter unattended matching, dated balance confirmation, sharing a statement PDF to Arth, and AI reading unmatched statement rows | 3 to 4 days | Sharing a statement works in one tap for your main banks |
| **Spike** | A test build on your phone: the native connection with the server-name check, finding All Mail, reading by UID, and the signature headers on a forwarded email (does Gmail-to-Gmail forwarding keep the bank's pass under Google's ARC seal, and which domains actually sign bank mail?) | 1 day | All of these work, or the design is adjusted. If the forwarded signature check fails, revisit the separate-inbox decision before stage 3 |
| **2. Inbox and statements** | Setup, the connection, IMAP, checks, Scan history, notifications, statement emails, AI sorting unplaced emails and reading statement summaries, privacy and help text | 6 to 8 days | Two statement cycles arrive and reconcile by themselves |
| **3. Daily alert check** | Alert readers for your banks, AI reading every alert, matching, waiting, the SMS join, suggestions and the Details from email list | 6 to 8 days, plus about a day per bank layout | Two weeks with no duplicates and no wrong details |
| **4. CAS** | Reading the CAS, AI matching its accounts, the comparison and the screen | 3 to 4 days | One CAS compared correctly |

Stage 3 fits the calendar: from **1 January 2027**, an [RBI direction](https://www.rbi.org.in/Scripts/NotificationUser.aspx?Id=13543) requires commercial banks to email an alert for every electronic transaction when they have the customer's email address. SMS is compulsory only above ₹500, so email may catch small payments SMS never shows. The direction doesn't cover small finance banks (such as AU), payments banks, regional rural banks, or card companies that aren't banks (such as SBI Card), so those may still send no email alerts.

**Release:** each stage ships in a normal version. Stages 2 to 4 sit behind a build-time feature flag, `email_reading`, which stays off for everyone else until you've used it for two statement cycles. After that, it's open to everyone as opt-in.

---

## 18. Risks

| Risk | Effect | Response |
|---|---|---|
| A bank changes its email layout | Its alerts land under "Couldn't read" | Visible in Scan history. Fix the reader, or use on-device AI meanwhile |
| Forwarding breaks the signature check | Separate inbox can't confirm senders | Found in the spike. If Google's ARC seal doesn't carry the pass, emails are listed but never acted on, and the inbox decision is revisited. Forwarding headers are never trusted: they are easy to fake |
| A statement reader crash or hang | One bad file stops every check | Time and page limits, and the crash marker that sets the email aside (10.4) |
| Google ends app passwords for personal accounts | IMAP stops working | Everything after fetching is reusable with Google sign-in |
| Statements sent only as links | No automatic statement for that bank | Shown as "link only". Sharing the PDF still works |
| Bank sender domains change (`.bank.in`) | Emails from a new domain go unrecognised | Both old and new domains are listed (Appendix A). A known bank's email from an unlisted domain is shown under "Couldn't read" |
| False matches | Wrong transaction confirmed or enriched | Exact rules (7.2), nothing changed without asking, and undo |
| Too many questions | Suggestions ignored | One list, one notification a day, and Accept per transaction rather than per detail |

---

## 19. Decisions and inputs

**Decisions for you**
1. **Which inbox?** Decided: a separate inbox.
2. **Should missing transactions ever be added without asking?** Decided: no, always through the review queue.
3. **Should emails fill in details without asking?** Decided: no. Arth asks each time.
4. **Who gets it first?** Decided: only you, behind the feature flag, until stage 2 has worked for two statement cycles. Then everyone, as opt-in.
5. **iPhone:** Decided: not now. Android only.
6. **AI:** Decided: on-device AI reads every email and attachment (section 9). Still open: whether to add unread emails to the AI assistant file later (9.7). I recommend deciding after stage 3.

**Inputs only you can give**
1. **Stage 0:** which of your statements read correctly in Arth's existing import, and what went wrong with the rest.
2. **Stage 3:** one or two alert emails per bank and card, pasted into the chat, with names, amounts, account digits, UPI IDs and reference numbers changed to made-up ones but the wording and layout kept.
3. **Stage 4:** the layout of one CAS (section headings and column names only, no figures).
4. **Spike:** about 15 minutes with a test build on your phone, and one forwarded bank email whose headers you check with Gmail's "Show original".

---

## Appendix A. Indian financial email senders

This list seeds `assets/data/email-senders.json`. It was researched on 8 December 2026, and every domain was checked against live DNS that day. It lists domains only, never personal addresses.

How to read the tables:
- **Legacy** domains are the ones used before RBI's move to `.bank.in`.
- RBI set 31 October 2025 for the move (circular RBI/2025-26/28). Legacy domains still send, and no date has been set for retiring them, so Arth trusts both.
- A `.bank.in` name can't be guessed from the brand (`hdfc.bank.in`, `axis.bank.in`, `psb.bank.in`), so each one is listed exactly.
- `†` marks a domain that is registered but not set up to send mail yet. It is listed so that Arth trusts it once it starts sending.
- **Weak DMARC** means Gmail won't block forged mail from that domain. Arth's own signature check (6.2) is then the only guard.

### A.1 Public sector banks

| Bank | Legacy | .bank.in |
|---|---|---|
| State Bank of India | sbi.co.in (alerts.sbi.co.in), onlinesbi.sbi | sbi.bank.in (alerts.sbi.bank.in) |
| Punjab National Bank | pnb.co.in, pnbindia.in | pnb.bank.in |
| Bank of Baroda | bankofbaroda.com, bankofbaroda.co.in | bankofbaroda.bank.in |
| Canara Bank | canarabank.com, canarabank.in | canarabank.bank.in†, canara.bank.in† |
| Union Bank of India | unionbankofindia.co.in, unionbankofindia.com | unionbankofindia.bank.in |
| Bank of India | bankofindia.co.in, bankofindia.com | bankofindia.bank.in |
| Indian Bank | indianbank.co.in, indianbank.in | indianbank.bank.in |
| Central Bank of India | centralbank.co.in | centralbank.bank.in |
| Indian Overseas Bank | iob.in | iob.bank.in |
| UCO Bank | ucobank.com, ucobank.co.in | uco.bank.in |
| Bank of Maharashtra | mahabank.co.in, bankofmaharashtra.in | bankofmaharashtra.bank.in |
| Punjab & Sind Bank | psbindia.com | psb.bank.in |

### A.2 Private sector banks

| Bank | Legacy | .bank.in |
|---|---|---|
| HDFC Bank | hdfcbank.net (alerts., mailers.), hdfcbank.com | hdfcbank.bank.in, hdfc.bank.in |
| ICICI Bank | icicibank.com | icici.bank.in |
| Axis Bank | axisbank.com (alerts.) | axis.bank.in |
| Kotak Mahindra Bank | kotak.com (alerts.), kotakbank.com | kotak.bank.in |
| Yes Bank | yesbank.in (alerts.) | yes.bank.in |
| IndusInd Bank | indusind.com | indusind.bank.in |
| IDFC FIRST Bank | idfcfirstbank.com (alerts.), idfcbank.com | idfcfirst.bank.in |
| Bandhan Bank | bandhanbank.com | bandhan.bank.in |
| Federal Bank | federalbank.co.in (alerts.) | federal.bank.in |
| South Indian Bank | southindianbank.com | sib.bank.in, southindianbank.bank.in† |
| Karnataka Bank | ktkbank.com, karnatakabank.com | karnatakabank.bank.in† |
| Karur Vysya Bank | kvb.co.in | kvb.bank.in |
| Tamilnad Mercantile Bank | tmb.in | tmb.bank.in |
| City Union Bank | cityunionbank.com | cityunionbank.bank.in†, cub.bank.in† |
| DCB Bank | dcbbank.com | dcb.bank.in |
| RBL Bank | rblbank.com | rbl.bank.in |
| Jammu & Kashmir Bank | jkbank.com | jkb.bank.in |
| Dhanlaxmi Bank | dhanbank.com, dhanbank.co.in | dhan.bank.in |
| CSB Bank | csb.co.in | csb.bank.in |
| Nainital Bank | nainitalbank.co.in | nainitalbank.bank.in† |
| IDBI Bank | idbibank.in, idbi.co.in, idbibank.com | idbi.bank.in |
| SBM Bank India | sbmbank.co.in | sbm.bank.in |

### A.3 Small finance banks

| Bank | Legacy | .bank.in |
|---|---|---|
| AU (includes Fincare) | aubank.in, fincarebank.com | au.bank.in |
| Equitas | equitasbank.com | equitas.bank.in |
| Ujjivan | ujjivansfb.in | ujjivan.bank.in, ujjivansfb.bank.in |
| Jana | janabank.com | jana.bank.in |
| Suryoday | suryodaybank.com | suryoday.bank.in |
| ESAF | esafbank.com | esaf.bank.in |
| Utkarsh | utkarsh.bank | utkarsh.bank.in |
| Capital | capitalbank.co.in | capital.bank.in |
| Unity | unitybank.co.in, theunitybank.com | unity.bank.in |
| Shivalik | shivalikbank.com | shivalik.bank.in |
| slice (formerly North East SFB) | nesfb.com, sliceit.com | slice.bank.in |

### A.4 Payments banks

| Bank | Legacy | .bank.in |
|---|---|---|
| Airtel Payments Bank | airtelbank.com | airtel.bank.in |
| India Post Payments Bank | ippbonline.com, ippbonline.in | ippbonline.bank.in† |
| Paytm Payments Bank | paytmbank.com | none found |
| Fino Payments Bank | finobank.com | fino.bank.in |
| Jio Payments Bank | jiopaymentsbank.com | jiopayments.bank.in |
| NSDL Payments Bank | nsdlbank.co.in, nsdlbank.com | none found |

### A.5 Foreign and co-operative banks

| Bank | Legacy | .bank.in |
|---|---|---|
| HSBC India | hsbc.co.in (mail.), hsbc.com | hsbc.bank.in |
| Standard Chartered | sc.com, standardchartered.com | sc.bank.in† |
| DBS Bank India | dbs.com | dbs.bank.in |
| Citi India (retail moved to Axis) | citibank.co.in, citi.com, citibank.com | citi.bank.in† |
| Deutsche Bank India | db.com, deutschebank.co.in | deutsche.bank.in |
| Saraswat Co-op | saraswatbank.com | saraswat.bank.in |
| SVC Co-op | svcbank.com | svc.bank.in† |
| Cosmos Co-op | cosmosbank.com, cosmosbank.in | cosmos.bank.in |

### A.6 Card issuers that aren't banks, and fintech cards

Statements for a fintech card normally come from the issuing bank, so Arth maps the card to that bank.

| Card | Who issues | Domains |
|---|---|---|
| SBI Card | SBI Cards and Payment Services (not a bank, no `.bank.in`) | sbicard.com, sbicard.in |
| American Express | American Express Banking Corp. | americanexpress.com (email.), aexp.com (welcome.), americanexpress.co.in, americanexpress.bank.in† |
| OneCard | Partner banks (BOBCARD, CSB, Federal, IDFC FIRST, SBM, South Indian, Indian Bank, as reported) | getonecard.app, fplabs.tech, onecard.app |
| Scapia | Federal Bank; also reported with BOBCARD and Axis | scapia.cards |
| Jupiter (Edge CSB) | CSB Bank | jupiter.money |
| Fi | Federal Bank | fi.money, epifi.com |
| Uni | Partner bank, not confirmed | uni.cards, unicards.in |

### A.7 Depositories, registrars, NPS and EPFO

| Organisation | Domains | Notes |
|---|---|---|
| NSDL (CAS) | nsdl.co.in, nsdl.com | The CAS sender address isn't published |
| CDSL (CAS) | cdslindia.com, cdslindia.co.in, cdslstatement.com | cdslstatement.com is probably the CAS sender (from DNS only); weak DMARC |
| CAMS | camsonline.com, camsmail.com, camskra.com | Sends from donotreply@camsonline.com |
| KFintech | kfintech.com, kfintech.in, karvy.com | |
| MFCentral | mfcentral.com, mfcentral.in | .com has weak DMARC |
| NPS: Protean CRA | proteantech.in, npscra.nsdl.co.in | |
| NPS: KFintech CRA | npscra.kfintech.com | |
| NPS: CAMS CRA | camsnps.com | |
| NPS Trust | npstrust.org.in | |
| EPFO | epfindia.gov.in | epfindia.com is not official |

### A.8 Fund houses (48)

Fund statements and CAS mostly come through CAMS and KFintech, so these matter less.

sbimf.com · icicipruamc.com · hdfcfund.com · nipponindiaim.com · kotakmf.com · adityabirlacapital.com, abslmf.com · axismf.com · uti.co.in, utimf.com · miraeassetmf.co.in · dspim.com · bandhanmf.com, idfcmf.com · tataamc.com · edelweissmf.com · motilaloswalmf.com · ppfas.com · invescomutualfund.com · assetmanagement.hsbc.co.in · canararobeco.com · franklintempletonindia.com · sundarammutual.com · licmf.com · quantmutual.com · barodabnpparibasmf.in · unionmf.com · mahindramanulife.com · whiteoakamc.com · navimutualfund.com · growwmf.in · zerodhafundhouse.com · bajajamc.com · 360.one · jmfinancialmf.com · itiamc.com · taurusmutualfund.com · quantumamc.com · samcomf.com · trustmf.com · heliosmf.in · oldbridgemf.com · njmutualfund.com · shriramamc.in · angelonemf.com · boimf.in · choicemf.com · unifimf.com · capitalmindmf.com · jioblackrockamc.com

### A.9 Brokers

zerodha.com, zerodha.net · groww.in · upstox.com, rksv.in · angelone.in, angelbroking.com · icicidirect.com, icicisecurities.com · hdfcsec.com · kotaksecurities.com, kotakneo.com · dhan.co · 5paisa.com · motilaloswal.com · paytmmoney.com

### A.10 Wallets and UPI apps

paytm.com · phonepe.com · amazonpay.in · mobikwik.com

amazon.in and airtel.in are left out on purpose, because they would bring in shopping and phone-bill mail.

### A.11 Insurers

licindia.in, licindia.com · hdfclife.com · iciciprulife.com · sbilife.co.in · axismaxlife.com, maxlifeinsurance.com · tataaia.com · bajajallianzlife.com, bajajlifeinsurance.com · starhealth.in · nivabupa.com · careinsurance.com · icicilombard.com · hdfcergo.com

### A.12 Weak or missing DMARC

These domains are listed in A.1–A.11, but Gmail won't reject forged mail from them, so Arth relies on its own signature check alone:

licindia.in, licindia.com · cdslstatement.com · mfcentral.com · dspim.com · licmf.com · whiteoakamc.com · kotaksecurities.com · jupiter.money · jana.bank.in · dhan.bank.in · svc.bank.in · jkb.bank.in (two conflicting records) · tmb.in · jkbank.com · psbindia.com · bankofmaharashtra.in · utimf.com

The parent `bank.in` publishes `sp=none`, so a `.bank.in` name without its own record gets no protection either.

### A.13 Still unknown

These need real email headers from the owner (domains only):
- the exact alert and statement sender addresses for almost every organisation;
- which domain actually signs each sender's mail (an email service's own domain would fail Arth's check, even on genuine mail);
- the NSDL and CDSL CAS senders;
- whether Saraswat, SVC, Cosmos and the insurers email statements or receipts;
- who issues Uni and Fi cards today.

### A.14 Gmail filters

Gmail publishes no limit. Tests in April 2024 found filters fail between 1,469 and 1,488 characters, so each filter stays under 1,400. Arth generates these from `email-senders.json`; they are shown here for checking.

Before release, test one point in Gmail: whether short terms (`bank.in`, `sc.com`, `db.com`) match only as a domain or also inside other addresses. Extra matches would only forward a little more mail, because trust comes from the signature check, not the filter.

**Filter 1: banks and cards (about 1,390 characters)**
```
from:(bank.in OR sbi.co.in OR onlinesbi.sbi OR pnb.co.in OR pnbindia.in OR bankofbaroda.com OR bankofbaroda.co.in OR canarabank.com OR canarabank.in OR unionbankofindia.co.in OR unionbankofindia.com OR bankofindia.co.in OR bankofindia.com OR indianbank.co.in OR indianbank.in OR centralbank.co.in OR iob.in OR ucobank.com OR ucobank.co.in OR mahabank.co.in OR bankofmaharashtra.in OR psbindia.com OR hdfcbank.net OR hdfcbank.com OR icicibank.com OR axisbank.com OR kotak.com OR yesbank.in OR indusind.com OR idfcfirstbank.com OR bandhanbank.com OR federalbank.co.in OR southindianbank.com OR ktkbank.com OR karnatakabank.com OR kvb.co.in OR tmb.in OR cityunionbank.com OR dcbbank.com OR rblbank.com OR jkbank.com OR dhanbank.com OR csb.co.in OR nainitalbank.co.in OR idbibank.in OR idbi.co.in OR idbibank.com OR aubank.in OR equitasbank.com OR ujjivansfb.in OR janabank.com OR suryodaybank.com OR esafbank.com OR utkarsh.bank OR capitalbank.co.in OR unitybank.co.in OR theunitybank.com OR shivalikbank.com OR nesfb.com OR sliceit.com OR airtelbank.com OR ippbonline.com OR ippbonline.in OR paytmbank.com OR finobank.com OR jiopaymentsbank.com OR nsdlbank.co.in OR hsbc.co.in OR sc.com OR dbs.com OR citibank.co.in OR db.com OR sbmbank.co.in OR saraswatbank.com OR svcbank.com OR cosmosbank.com OR sbicard.com OR americanexpress.com OR aexp.com OR americanexpress.co.in OR getonecard.app)
```

**Filter 2: fintech cards, CAS, registrars, NPS, EPFO, funds, brokers, wallets (about 1,390 characters)**
```
from:(scapia.cards OR jupiter.money OR fi.money OR uni.cards OR nsdl.co.in OR nsdl.com OR cdslindia.com OR cdslstatement.com OR camsonline.com OR kfintech.com OR mfcentral.com OR proteantech.in OR camsnps.com OR epfindia.gov.in OR npstrust.org.in OR sbimf.com OR icicipruamc.com OR hdfcfund.com OR nipponindiaim.com OR kotakmf.com OR adityabirlacapital.com OR axismf.com OR uti.co.in OR utimf.com OR miraeassetmf.co.in OR dspim.com OR bandhanmf.com OR tataamc.com OR edelweissmf.com OR motilaloswalmf.com OR ppfas.com OR invescomutualfund.com OR canararobeco.com OR franklintempletonindia.com OR sundarammutual.com OR licmf.com OR quantmutual.com OR barodabnpparibasmf.in OR unionmf.com OR mahindramanulife.com OR whiteoakamc.com OR navimutualfund.com OR growwmf.in OR zerodhafundhouse.com OR bajajamc.com OR 360.one OR jmfinancialmf.com OR itiamc.com OR taurusmutualfund.com OR quantumamc.com OR samcomf.com OR trustmf.com OR heliosmf.in OR oldbridgemf.com OR njmutualfund.com OR shriramamc.in OR angelonemf.com OR boimf.in OR choicemf.com OR unifimf.com OR capitalmindmf.com OR jioblackrockamc.com OR zerodha.com OR zerodha.net OR groww.in OR upstox.com OR angelone.in OR icicidirect.com OR icicisecurities.com OR hdfcsec.com OR kotaksecurities.com OR kotakneo.com OR dhan.co OR 5paisa.com OR motilaloswal.com OR paytmmoney.com OR paytm.com OR phonepe.com OR amazonpay.in OR mobikwik.com)
```

**Filter 3: insurers, with room to add more (about 300 characters)**
```
from:(licindia.in OR licindia.com OR hdfclife.com OR iciciprulife.com OR sbilife.co.in OR axismaxlife.com OR maxlifeinsurance.com OR tataaia.com OR bajajallianzlife.com OR bajajlifeinsurance.com OR starhealth.in OR nivabupa.com OR careinsurance.com OR icicilombard.com OR hdfcergo.com OR dhanbank.co.in)
```
