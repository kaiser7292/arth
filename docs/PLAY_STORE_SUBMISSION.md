# Play Store Submission — Policy Forms

Draft answers for every policy form in Play Console (App content section), based on what the
code does as of v4.1.6. If a feature changes how data leaves the phone, update this file,
`docs/legal.html#privacy` and the Data safety form together.

Privacy policy URL: `https://souravbaid.com/legal.html#privacy`

---

## 1. SMS permission declaration (Permissions Declaration Form)

**Core functionality:** SMS-based money management — the app tracks the user's own bank,
card and UPI transactions from transaction alert SMS.

**Why the app needs READ_SMS (paste into the form):**

> Arth is a personal finance app that tracks the user's spending and account balances. Its core
> feature reads bank, credit card and UPI transaction alert SMS on the device to record each
> transaction (amount, date, merchant, account last 4 digits, balance) without manual entry.
> Most Indian banks do not offer account-aggregation APIs to individual users, so transaction SMS
> are the only reliable, real-time record of a user's transactions. Messages from non-financial
> senders are ignored. All SMS processing happens on the device; no SMS content is uploaded or
> shared with any server. Each detected transaction goes to a review queue where the user
> approves or rejects it. Before the Android permission prompt, the app shows a full-screen
> disclosure explaining what is read, why, and that nothing leaves the device, with explicit
> "Agree and continue" / "No thanks" choices. Users can turn SMS reading off at any time.

**Use case to tick:** only **SMS-based money management**. Never tick **Default SMS handler**:
Arth is not a default SMS app (it requests READ_SMS only, with no SMS_DELIVER receiver), and in
Nov 2026 the 4.4x update was rejected for exactly that ("Issue with default handler capability" and
"Unable to verify core functionality").

**How to verify (paste into the form's instructions box; 489 of 500 characters):**

> No login needed. Arth is an SMS-based money manager: it reads bank, card, UPI and EPFO transaction SMS on the device to record transactions and balances. To test, send the device this SMS from any number with today's date: "Rs.500.00 debited from HDFC Bank a/c XX5678 on DD-MM-YY for UPI txn to SWIGGY. UPI Ref 123456789012". Open Arth, tap Agree and continue, allow SMS, tap Start reading. It appears in Transactions. SMS never leave the device. Turn off: Settings > Transaction Messages.

**Demo video (optional on the form, but Google asked for one after the Nov 2026 rejection):** record on a phone with a fresh install, showing:
1. Onboarding reaching the "Allow Arth to read your SMS?" screen, scrolling through it.
2. Tapping "Agree and continue", then the Android permission prompt, then Allow.
3. A scan finding bank SMS and the transactions arriving in the review queue.
4. Approving one, and it appearing in the account ledger.
5. Settings → turning SMS reading off.

Upload the video to YouTube as *unlisted* and paste the link. Use a test phone or blur real
amounts/account numbers — the video is seen by Google reviewers.

## 2. Data safety form

Play's rule: data is "collected" when it is sent off the device. Data processed only on the
phone (SMS, transactions, everything in the database) is **not** collected and is not declared.

| Question | Answer |
|---|---|
| Does your app collect or share any of the required user data types? | **Yes** (broker connections send user IDs off the device) |
| Is all user data encrypted in transit? | **Yes** (every network call is HTTPS) |
| Do you provide a way for users to request that their data is deleted? | **Yes** — explain: no account exists; all data is on the device and is removed by deleting records, disconnecting brokers, clearing app storage or uninstalling |

**Data types to declare:**

| Data type | Collected | Shared | Ephemeral | Required? | Purpose |
|---|---|---|---|---|---|
| Personal info → **User IDs** (Zerodha / Angel One / Dhan client ID) | Yes | No | Yes | Optional | App functionality |
| **Device or other IDs** (random household and member IDs the household relay keeps; v4.28+) | Yes | No | No | Optional | App functionality |
| Financial info → **Other financial info** (user's own broker API keys/secrets and access tokens, sent only to the broker to fetch holdings; the Kite secret itself is never sent, only a checksum) | Yes | No | Yes | Optional | App functionality |

Not declared, with reasoning (keep in case Google asks):
- **SMS, transactions, balances, Vault** — processed and stored only on the device.
- **Voice** — speech is recognised by the phone's system speech service, not by code in Arth;
  Arth only receives text. If Google pushes back, add Audio → Voice or sound recordings
  (collected, ephemeral, optional, app functionality).
- **Sharing** — sending credentials to a broker because the user asked to connect it is a
  user-initiated transfer, which Play exempts from "sharing".
- **Households (v4.28+)** — what members share (transactions, totals, Hisaab entries, names,
  budgets, goals) is end-to-end encrypted on the phone; neither we nor Cloudflare can read it, so
  Play's E2E rule says it isn't "collected". Cloudflare hosts the relay for us (a service provider,
  not "sharing"); members sharing with each other is user-initiated. The relay never stores IP
  addresses. Only the random household/member IDs are declared (row above).
- **Bank emails (v5.10+)** — Arth downloads bank emails from the user's own Gmail (IMAP to
  imap.gmail.com, with an app password the user creates) and reads them on the phone. Nothing goes to a
  server of ours. Play counts data as collected only when it is sent off the device, so the emails
  and what Arth reads from them are not declared. The app password is sent only to Google, because the
  user asked Arth to connect, which is the same user-initiated case as broker keys: it is covered by the
  existing **Other financial info**/credentials reasoning and needs no new row. If Google asks, the
  answer is: "Emails are downloaded from the user's own mailbox to their device and processed only
  there; the developer receives nothing."
- **Deletion question** — still **Yes**: leaving a household deletes your entries from the relay at
  once, and the relay deletes everything within 90 days anyway.

## 3. Other App content forms

| Form | Answer |
|---|---|
| **Ads** | No, the app contains no ads |
| **App access** | All functionality is available without an account. Broker screens (Kite, Angel One, Upstox, Dhan, Zebpay; under Settings → Connections) need the reviewer's own broker account; say they are optional read-only portfolio views. Bank emails (Settings → Transaction messages → Bank emails) needs the reviewer's own Gmail address with 2-Step Verification, an app password and forwarding filters; say it is optional, Android only, reads that one inbox read-only, and that the rest of the app works without it. |
| **Content rating** (IARC questionnaire) | Category: Utility / Productivity. No violence, sexual content, gambling, user-to-user communication or location sharing. Expected rating: Everyone / 3+. |
| **Target audience** | 18 and over only (financial app; avoids the Families policy) |
| **News app** | No |
| **Health apps** | No |
| **Government app** | No |
| **Financial features** | Tick *personal finance / budgeting & expense tracking*, and *portfolio tracking* if listed. Do **not** tick lending, trading, payments or crypto exchange: loans are tracked, not offered, and broker links are read-only (no orders are placed). |
| **Data safety** | Section 2 above |

## 4. Open items before submitting

- **Kite BYOK — done and confirmed.** Each user enters their own Kite API key and secret; the token
  exchange runs on the phone directly against `api.kite.trade/session/token` (checksum only). A real
  login was confirmed working on 2026-10-02, so the old connection server (Oracle VM) is no longer
  needed and can be shut down.
- **Terms of Use** in `legal.html` are fine for Play; no changes needed.
