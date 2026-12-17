# Play Store Listing — Arth

Text for Play Console → Grow users → Store presence → Main store listing (English, the default language). The Hindi listing is in `PLAY_STORE_LISTING.hi-IN.md`.

**Push both with `node scripts/update-play-listing.mjs`** (add `--dry-run` first: it checks lengths and shows what would change). The script reads the App name, Short description and Full description sections below, so keep those three headings and put notes only in lines that start with "(".

Status (17 December 2026): live title is "Arth: Spend & Earnings Tracker" and Play India shows 10+ downloads. Arth ranks #1–#3 for "arth", "arth money" and "arth finance", but is outside the top 12 for "sms expense tracker" and the top 30 for "expense tracker india". The text below (approved 17 Dec, the name stays Arth) puts the searched words where Play weighs them: the name, the short description and the first paragraph. Everywhere (Play, website, social posts) Arth is described the same way, "Arth, a private SMS expense tracker for India", so search engines and AI assistants tell it apart from the other apps called Arth.

Play's Metadata policy: no "best/#1" claims, no keyword stuffing, no other companies' logos in graphics,
and (SMS policy) the features that need SMS access must be prominent in the description.

## App name (max 30)

Arth: SMS Expense Tracker

(Live now: "Arth: Spend & Earnings Tracker". Before that, "Arth - Your Finance, Your Way". On Play India, "sms expense tracker" is the one search where small apps rank: the #1 result had 5K+ installs on 10 Dec 2026. "Earnings tracker" is barely searched.)

## Short description (max 80)

Expense tracker & money manager from bank SMS & UPI alerts. No login, no ads.

## Full description (max 4,000)

Arth is a private SMS expense tracker and money manager for India. It reads the bank, card and UPI transaction alerts you already get, on your phone, and turns them into accounts, budgets, loans, goals and net worth that stay up to date by themselves. No bank login, no account to create, no ads, and nothing leaves your phone unless you choose to share it.

SPEND WITH INTENT
• Every bank, card and UPI alert becomes a transaction. Catch Up lets you swipe through new ones: approve, fix the merchant or split it with someone, right on the card
• Works with major Indian banks, credit cards and UPI apps; teach Arth any new SMS format once by tapping the amount and merchant
• Smart rules categorise repeat merchants for you
• Monthly budgets by category, with a month-end projection that warns you early
• Add cash spends by hand or by voice, or share a payment screenshot to Arth
• Home-screen widgets to add a spend or approve one without opening the app

SEE IT ALL IN ONE PLACE
• Savings accounts, credit cards, wallets, fixed deposits, loans, EPF, NPS and PPF, each with a clear month-by-month ledger
• Net worth and a balance sheet of everything you own and owe
• A financial health grade with the key numbers behind it and a full report
• Insights that flag overspending, rising costs and idle cash, with drill-downs by merchant, month and category
• Year-over-year comparisons for your financial year (April to March)
• Year in review: your year as a story, with a poster to share

PLAN AHEAD
• A yearly financial plan built from your income, expenses, investments and goals
• Income calculator from CTC to in-hand salary, with tax and EPF
• Life milestones and investment buckets with progress against target
• Loan schedules with prepayment planning, and fixed deposits with interest and maturity
• A cash-flow simulator to test a decision before you make it

MONEY WITH PEOPLE
• Hisaab, a family ledger for money lent and borrowed, where splitting an expense records each person's share automatically
• Households: share household spending with your partner or family, end-to-end encrypted. Split bills, keep Hisaab the same on both phones, agree a budget and save for goals together. Nothing personal is shared by default

WHY ARTH ASKS FOR SMS PERMISSION
Reading transaction SMS is how Arth tracks your money without asking for your bank login. With your permission, Arth reads transaction SMS from banks, card issuers, UPI apps and EPFO to:
• record your spending, income and refunds
• keep account balances and credit card limits up to date
• track card dues and your EPF balance
Arth only looks at messages from banks and payment services, so personal chats are skipped, and bank messages such as OTPs are never turned into transactions. SMS are processed only on your phone and are never uploaded, shared or sent to any server. You can turn SMS reading off at any time in Settings, and still use Arth by adding transactions yourself.

INVESTMENTS (OPTIONAL)
Connect your own Zerodha Kite, Angel One or Zebpay API key to see holdings beside everything else, synced daily, with value charts, projections and realised gains. Read-only: Arth never places orders or moves money. Arth is not affiliated with any broker.

BANK EMAILS (OPTIONAL, ANDROID)
Forward bank emails to a separate Gmail address and Arth reads them too: alerts are checked against your SMS, payments only the email shows are added for review, and statements are reconciled. Read-only, straight from Gmail to your phone.

PRIVATE BY DESIGN
• No sign-up. Data lives on your phone; households sync end-to-end encrypted
• App lock with fingerprint or face, and an encrypted Vault for logins
• Encrypted backups you control, saved wherever you choose
• No analytics, no ads, no tracking
• Data safety lists only optional data: broker IDs and keys (sent only to your broker) and household IDs

Arth is a planning and tracking tool, not financial advice.

Privacy policy: https://souravbaid.com/legal.html#privacy

## Category and contact

- App category: **Finance**
- Tags: Budgeting, Expense tracker, Personal finance (pick what Play offers)
- Website: https://souravbaid.com
- Email: (the contact address you choose — shown publicly)
- Privacy policy URL: https://souravbaid.com/legal.html#privacy

## Graphics (refreshed 2026-11-24, 4.57.2)

Kept outside the repo in `OneDrive\Desktop\Arth\Play Store Assets\2026-11-24` (invented data only):
- `feature-graphic-1024x500.png`
- `01.png`–`08.png` phone screenshots 1080×1920, in this order: Home, Transactions, Budget, Hisaab, Net worth, Insights, Accounts, Ledger; plus `extra-1` Vault (privacy) and `extra-2` Categories. Every screen shows the same invented November figures (salary ₹1,42,500, out ₹64,734, budget ₹90,000)
- App icon: `docs/play/icon-512.png`

Made from the preview harness (`preview/shot-*`, headless Chrome), framed with a headline by an HTML template. No emulator needed.
