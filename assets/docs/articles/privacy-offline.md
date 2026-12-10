---
title: Privacy and offline-first
slug: privacy-offline
summary: What Arth stores, where, and exactly when it uses the internet. No account, no telemetry, and no Arth server that can read your data.
tags: [privacy, offline, local, cloud, security, permissions, internet, network, hide amounts, brokers, AI download, calendar, bank emails, gmail]
contextKeys: [onboarding, settings-about]
phrasings:
  - Is my data safe?
  - Does Arth send anything to the cloud?
  - Is Arth offline?
  - Where is my data stored?
  - Do I need an account?
  - Is this free?
  - What happens if I go offline?
  - Privacy policy
  - GDPR
  - DPDP
  - Does the app need internet?
  - When does Arth use the internet?
  - Can I use Arth without SMS permission?
  - What does Arth read from my phone?
  - Why does Arth show an SMS disclosure?
  - Hide amounts on screen
---

Arth is a **local-first** app. No account to create. No email to verify. No phone number. No Arth server that can read your data. Your financial data stays on your phone, unless you join a household and choose what to share.

## What's stored on your phone

- **Your financial data** - expenses, accounts, categories, budgets, goals, investments, insurance policies, hisaab, reminders, smart rules, Vault entries. This is your full history.
- **App preferences** - theme, fiscal-year start, region, notification choices, and other display preferences.
- **Raw bank SMS copies** - the original bank SMS text that was parsed (or attempted), kept so you can inspect "Source SMS" on each expense.
- **Broker credentials**, if you connect a broker - stored encrypted in Android's secure storage.
- **Bank emails**, if you connect an inbox - the Gmail app password (encrypted in Android's secure storage), and for each email Arth has seen its sender, subject, date and what Arth read from it. A payment added from an email keeps the alert's paragraph as its source, like a bank SMS. Statement files are deleted once they're read.

## When Arth uses the internet

Everything you track works in airplane mode. Arth only goes online for optional extras you switch on yourself:

- **Broker connections** - [Zerodha Kite](kite-connect), [Angel One](angel-one), [Upstox](upstox), [Dhan](dhan) and [Zebpay](zebpay). Arth talks directly to the broker with your own API key. Nothing goes through an Arth server.
- **Bank emails** - if you connect the separate Gmail inbox you made for Arth, Arth reads it straight from Google's mail server, read-only, with an app password. Nothing goes through an Arth server. See [Bank emails](bank-emails).
- **Households** - if you start or join one, what you choose to share is locked on your phone (end-to-end encrypted) and passes through Arth's relay to the other members' phones. The relay can't read it and deletes it once everyone has it. See [Households](household).
- **Help links** - links to a broker's terms or developer console open in your browser.
- **New versions** (Android) - if Arth came from the Play Store, it asks the Play Store app on your phone whether there's a newer version. If you installed the APK from GitHub, it asks GitHub for the latest release, at most once a day. Nothing about you or your data is sent. Turn it off in Settings → Tell me about new versions.

And a few things leave the phone only because you send them somewhere:

- **Backups** you save to Drive, email or elsewhere.
- **Calendar sync** to a Google calendar - Android's own sync uploads the events. Choose "Arth (this phone only)" to keep them local. See [Calendar sync](calendar-sync).
- **Reports** you share as a PDF, **Settle up** reminders you send, and SMS reports you choose to email.

What Arth does **not** have:

- No Arth server that can read your data. The household relay only ever holds locked changes, and only while they're on their way.
- No telemetry, analytics SDK or crash reporter.
- No ads.

## What Arth reads

Before asking for **SMS permission**, Arth shows a screen explaining exactly what it reads and why. You accept that first; only then does Android show its permission prompt. On a new phone you see it again.

With permission, Arth reads messages from registered banking / UPI sender IDs. The reading happens on-device. Arth then:

- Tries to extract transaction details using on-device pattern-matching rules.
- Stores the raw SMS text locally (never sent elsewhere).

SMS permission is **optional**. Skip it and everything still works manually.

If you connect [Bank emails](bank-emails), Arth also reads the bank emails you forward to a separate Gmail inbox, on your phone. It never sends, deletes, moves or marks an email, and never reads your main Gmail.

## Hide amounts on screen

Tap the **eye** icon at the top of the Home tab to hide every amount in the app behind **••••** - handy on a train or when you're sharing your screen. See [Home screen cards](home-cards).

## OS-level protection

- On **Android**, your data lives in the app's private directory. When your phone has a passcode (PIN/pattern/biometric), Android's encryption protects the file.
- **App lock** is a separate optional layer: Settings tab → Preferences & Security → Security. With app lock on, notifications don't show amounts either. See [Locking the app with Face / Fingerprint](biometric-lock).

## Backups are encrypted separately

The `.arth` backup file uses **AES-256-GCM** with a key derived from your password. It's safe even if stored on Google Drive or email - without your password, it's unreadable. (Scheduled auto-backups are the exception: they're kept unencrypted inside the app's private storage on your phone. See [Backup and restore](backup-restore).)

## What you control

- **Turn off SMS** anytime from Settings tab → Transactions → Transaction Messages.
- **Disconnect a broker** from its screen under Settings tab → Connections.
- **Disconnect bank emails** from Settings tab → Transaction messages → Bank emails, then delete the app password in your Google Account.
- **Delete individual expenses** - from the Transactions tab or the expense screen. They move to the Recycle Bin (Settings tab → Backup and Data → Recycle bin).
- **Delete by time range** - Settings tab → Backup and Data → Permanently delete data. Pick a scope (Today / This Week / This Month / Quarter / Everything / Custom) and what types of data to remove.
- **Uninstall the app** → everything on the phone goes with it.

## Related

- Encrypted backups and device migration: [Backup and restore](backup-restore)
- How SMS parsing works: [How SMS detection works](sms-detection)
- Reading bank emails: [Bank emails](bank-emails)
- App lock: [Locking the app with Face / Fingerprint](biometric-lock)
