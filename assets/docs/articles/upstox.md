---
title: Upstox
slug: upstox
summary: Connect Upstox with your own API key, PIN and TOTP secret to see your holdings and funds, save daily snapshots and keep each day's trades.
tags: [Upstox, broker, demat, portfolio, holdings, funds, TOTP, PIN, API key, integration, BYOK, snapshot]
contextKeys: [upstox-connect, settings-upstox]
phrasings:
  - How do I connect Upstox?
  - Upstox API setup
  - Upstox integration
  - Upstox TOTP secret
  - Where do I find the Upstox API key?
  - What redirect URL do I enter for Upstox?
  - Upstox portfolio in Arth
  - Why does Upstox log out every day?
  - Is it safe to store my Upstox PIN?
---

Connect your Upstox account to see your holdings inside Arth and save their value to your demat account. The connection is **read-only** - Arth can't place orders or move money.

## Before you start: your own Upstox app

Arth connects with **your own** Upstox API key. There is no Arth server in between.

1. Open Upstox's developer apps page (account.upstox.com/developer/apps), log in and create a new app. If the form asks for a **Redirect URL**, enter `https://127.0.0.1`. Arth doesn't use it, because it logs in with TOTP instead of a browser page.
2. Copy the app's **API Key**. Arth doesn't need the API Secret.
3. In Upstox, turn on **TOTP** (an authenticator app) in your account's security settings, and copy the **text key** shown with the QR code - not a 6-digit code. Add it to your authenticator app too, to finish Upstox's own setup.

## Set it up in Arth

1. **Settings tab → Connections → Upstox**, then **Connect Upstox**.
2. Enter:
   - **API key**
   - **PIN** - the 6-digit PIN you log in to Upstox with
   - **TOTP secret** - the text key from step 3 above
3. Read the terms card and tick the agreement box.
4. Tap **Connect**, then **Sync**.

Upstox ends every login at 3:30 am. Arth makes the 6-digit code itself from your TOTP secret and logs in again when it next syncs, so you don't need to do anything each day.

## Where your details go

- Everything is stored **encrypted on this phone** and sent only to Upstox.
- Because your PIN and TOTP secret are stored so Arth can log in again, anyone who can unlock your phone **and** Arth could use them. Keep Arth's [app lock](biometric-lock) on.
- They're **not** in your Arth backup. Tap **Save to Vault** to keep a copy in the [Vault](vault), then **Fill from Vault** on a new phone.

## What you'll see

- **Summary** - current value, invested, P&L and available funds.
- **Stocks** - each holding with its quantity, buy price, last price and P&L. Shares still settling show as "pending".

Upstox's funds service is closed from midnight to 5:30 am. A sync then still brings your holdings, and funds stay at the last figure.

## Save the value to your demat account

1. Tap **Update snapshot with these values**. The first time, pick your Upstox demat account (or let Arth create one). Arth remembers the choice.
2. Arth saves today's **portfolio value** and **funds** together. The demat account's **Holdings** page shows your Upstox stocks.

**Sync automatically** syncs once a day after 5 pm on weekdays, and keeps the day's trades.

## Disconnecting

Tap **Disconnect Upstox** to end the session. To delete your saved details too, tap **Update credentials → Remove**. To revoke access fully, delete the app on Upstox's developer apps page.

## Common situations

**"Connect fails."** Check the API key has no extra spaces, the PIN is your 6-digit Upstox PIN, and the TOTP secret is the text key. Also check your phone's clock is set automatically: the 6-digit code depends on it.

**"TOTP isn't turned on."** Turn on TOTP in Upstox first, then connect again.

## Related

- [Investments and fixed deposits](investments)
- [Dhan](dhan)
- [Zerodha Kite](kite-connect)
- [Angel One](angel-one)
- [Vault - storing credentials and passwords](vault)
