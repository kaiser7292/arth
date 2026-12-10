---
title: Dhan
slug: dhan
summary: Connect Dhan with your client ID, PIN and TOTP secret to see your holdings and funds, save daily snapshots and keep each day's trades.
tags: [Dhan, DhanHQ, broker, demat, portfolio, holdings, funds, TOTP, PIN, client ID, integration, snapshot]
contextKeys: [dhan-connect, settings-dhan]
phrasings:
  - How do I connect Dhan?
  - DhanHQ API setup
  - Dhan integration
  - Dhan TOTP secret
  - Do I need a static IP for Dhan?
  - Do I need a Dhan API key?
  - Dhan portfolio in Arth
  - Is it safe to store my Dhan PIN?
---

Connect your Dhan account to see your holdings inside Arth and save their value to your demat account. The connection is **read-only** - Arth can't place orders or move money.

## Before you start: turn on TOTP

Dhan doesn't need an app or an API key for this, only TOTP.

1. Open **Dhan Web** (web.dhan.co), log in and go to the **DhanHQ Trading APIs** section.
2. Tap **Setup TOTP** and confirm with the OTP sent to your phone or email.
3. Copy the **text key** shown with the QR code - not a 6-digit code. Add it to your authenticator app too, and finish by entering its first 6-digit code.

You don't need a static IP. Dhan asks for one only for placing orders, and Arth only reads.

## Set it up in Arth

1. **Settings tab → Connections → Dhan**, then **Connect Dhan**.
2. Enter:
   - **Client ID** - shown on your Dhan profile
   - **PIN** - the PIN you log in to Dhan with
   - **TOTP secret** - the text key from step 3 above
3. Read the terms card and tick the agreement box.
4. Tap **Connect**, then **Sync**.

A Dhan login lasts about a day. Arth makes the 6-digit code itself and logs in again when it next syncs.

## Where your details go

- Everything is stored **encrypted on this phone** and sent only to Dhan.
- Because your PIN and TOTP secret are stored so Arth can log in again, anyone who can unlock your phone **and** Arth could use them. Keep Arth's [app lock](biometric-lock) on.
- They're **not** in your Arth backup. Tap **Save to Vault** to keep a copy in the [Vault](vault), then **Fill from Vault** on a new phone.

## What you'll see

- **Summary** - current value, invested, P&L and available funds.
- **Stocks** - each holding with its quantity, buy price and last price. Dhan doesn't send P&L, so Arth works it out from the buy price. Shares still settling show as "pending".

## Save the value to your demat account

1. Tap **Update snapshot with these values**. The first time, pick your Dhan demat account (or let Arth create one). Arth remembers the choice.
2. Arth saves today's **portfolio value** and **funds** together. The demat account's **Holdings** page shows your Dhan stocks.

**Sync automatically** syncs once a day after 5 pm on weekdays, and keeps the day's trades.

## Disconnecting

Tap **Disconnect Dhan** to end the session. To delete your saved details too, tap **Update credentials → Remove**.

## Common situations

**"Connect fails."** Check the client ID and PIN, that TOTP is set up on Dhan Web, and that your phone's clock is set automatically. The 6-digit code depends on it.

## Related

- [Investments and fixed deposits](investments)
- [Upstox](upstox)
- [Zerodha Kite](kite-connect)
- [Angel One](angel-one)
- [Vault - storing credentials and passwords](vault)
