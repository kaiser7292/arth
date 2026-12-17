# One meaning for every number: a semantic layer for Arth

**Status:** proposal, 2026-12-17. Nothing here is built.
**Builds on:**
- `docs/GEMINI_NANO_PROPOSAL.md` and `docs/ON_DEVICE_AI_PHASE2_PROPOSAL.md`: Gemini Nano jobs, the `ai_jobs` queue, "the model proposes, code decides".
- `services/balance-book.ts`: the same move, already made once, for balances.

**In one line:** write down, in code, what Arth's words mean ("spending", "income", "a transfer", "a shop", "a bill"). Then teach the phone to connect related money events, and to answer questions about them, using only its own compute.

---

## 0. Facts this proposal is built on

Checked in code on 2026-12-17:

- **Meaning lives in many places.** A transaction's kind is spread over `nature` (realized / credit / ledger_adjustment / forecast), `money_event` (fd_open, fd_closure, self_transfer, sip, investment, investment_withdrawal), `credit_kind` (salary, refund, interest, … 12 kinds), `reclassified_as_transfer`, `expense_investment_links` and `expense_loan_links`.
- **"Spending" is written by hand in many files.** 53 files in `services/`, `app/`, `components/` and `hooks/` filter on `nature = 'realized'`. Of those, 33 also exclude rows reclassified as transfers, 24 look at `money_event`, and 20 exclude loan/investment links. Some of these files have good reasons to differ. Others are likely places where two screens give different totals. Each one needs checking; none has been checked yet.
- **Part of the fix already exists.** `services/expense-queries.ts` has shared SQL pieces (`NOT_INVESTMENT_LINKED`, `NOT_RECLASSIFIED`, `INTO_DEMAT`). But they are local to that file, and other services write their own.
- **Who you paid is spread out too.** `merchant_aliases` (SMS name → clean name + category), `merchant_mappings` (keyword → category), `merchant_corrections`, `assets/data/merchant-brands.json`, `mcc-codes.json`, `hisaab_persons`, self-name matching (`services/self-names.ts`, `money-signals.ts`) and the AI money map (`services/ai/money-map.ts`). Each knows part of "who is this?". No single record says "this is Swiggy" or "this is my brother".
- **Links between events exist, one kind at a time.** These are separate columns or tables, each with its own code: `refund_of_expense_id`, `linked_transfer_id`, `purchase_group_id`, `expense_splits` + `hisaab_entries.linked_expense_id`, the loan/investment link tables, `fulfills_rule_id`, and self-transfer pairing in `money-events.ts`.
- **Recurring patterns** are learned in `services/analytics/classifier.ts` and `pattern-learner.ts` (fixed / variable / semi_fixed), apart from recurring rules, loans and insurance.
- **On-device AI** is Gemini Nano through `services/ai/nano.ts`. It is built into the phone, so it adds nothing to app size, but only some phones have it. The flag is `ai_nano`. Bundled models are off the table: llama.rn was removed in 4.11.0 for its size.

---

## 1. The problem, in plain words

Arth's numbers are only as good as its definitions, and today each definition has several copies. When a new kind of money movement appears (an FD, a SIP, a loan EMI, money into a demat account), every copy has to learn about it. Copies that miss it count it wrongly. That is how one screen ends up treating an FD as spending while another doesn't.

The same is true for *who* and *what for*. Arth can't yet say "you paid Swiggy 41 times this year" if Swiggy arrived under four different names. And it can't say "this ₹12,000 credit is the refund for that order", except in the few cases someone wrote code for.

The balance book fixed this for balances by computing them in one place. This proposal does the same for **meaning**.

## 2. Goals and non-goals

**Goals**
1. One definition, in code, for each money term the user sees: spending, income, savings, investment, transfer, refund, fee, bill, subscription.
2. One record per real-world party (a shop, a person, an employer, one of your own accounts), whatever name it arrives under.
3. One way to say "these two events are connected", with a reason and a confidence.
4. On top of those three: a bills-and-subscriptions calendar, fee and anomaly checks, and plain-language questions. All of it runs on the phone, with Nano where available and rules where not.

**Non-goals**
- No formal ontology tooling (OWL, RDF, triple stores, graph databases). SQLite and TypeScript types are enough. The "ontology" is a small, typed vocabulary plus a few tables.
- No server, no cloud model, no telemetry. Household sync carries data as it does today and nothing new.
- No bundled ML model in v1 (see §9).
- No change to how balances are computed: `balance-book.ts` stays the only place for that.

---

## 3. Layer 1: the vocabulary (no database change)

### 3.1 What it is

A new folder, `services/semantics/`, with one file per family of terms. Each term has:

| Part | Example for "spending" |
|---|---|
| **Name and label** | `spend`, "Spending" |
| **Definition in words** | "Money you paid out for goods and services. Not transfers between your own accounts, not investments, not loan repayments, not FD openings." |
| **SQL piece** | the `WHERE` fragment every query uses |
| **TypeScript check** | `isSpend(row)`, for code that already holds rows |
| **Examples** | made-up rows that must, and must not, count |

First set of terms: `spend`, `income`, `refund`, `transfer_own`, `investment_out`, `investment_in`, `loan_repayment`, `fee`, `adjustment`, `pending`, `forecast`.

Every term is built from the existing columns (`nature`, `money_event`, `credit_kind`, the link tables). **Nothing new is stored.** The layer only gives existing data one meaning.

### 3.2 A written reference

`.context/ONTOLOGY.md` lists every term, its definition, and how terms relate ("a refund is income-like but reduces spending in its category"; "an FD opening is an investment, not spending"). `CLAUDE.md` gets one row in its Quick Reference table pointing there, and one "What NOT to do" line: *don't write a spending/income filter by hand; use `services/semantics`.*

### 3.3 Guard tests

- **Agreement test:** for every term, the SQL piece and the TypeScript check give the same answer on the same made-up rows, run on the real schema (built from every migration, as `backup-coverage.test.ts` does).
- **No-new-copies test:** a scan, like `settings-backup-coverage.test.ts`, that fails when a new file writes `nature = 'realized'` outside `services/semantics/` and isn't on an allow-list. The allow-list starts with today's files and shrinks as they move over.
- **Screens agree:** like `balance-checkpoints.test.ts`. Home, Budget, Insights, Monthly Summary and Year-over-Year must show the same month's spending and income for the same data.

### 3.4 Moving screens over

One family of screens per pull request, each with its own before/after numbers on demo data. Any screen whose total changes is a bug found. The owner sees the list and decides which number is right before it merges.

**User-visible change:** none intended. Where totals were inconsistent, they become consistent.

---

## 4. Layer 2: counterparties, one record per party

### 4.1 What it is

A **counterparty** is whoever is on the other side of a money event. Kinds:

| Kind | Example (made up) | Comes from today |
|---|---|---|
| `merchant` | Swiggy | merchant_aliases, merchant-brands.json, MCC |
| `person` | "Ravi (brother)" | hisaab_persons, names in UPI messages |
| `own_account` | your Axis savings | financial_accounts, self-names |
| `employer` | the salary payer | salary credits |
| `institution` | a bank, insurer, AMC, government | fees, premiums, SIPs, taxes |

Each counterparty has **aliases**: every way it shows up (`SWIGGY*BLR`, `swiggy@axisbank`, `Bundl Technologies`, an email receipt sender). A transaction points to one counterparty, so "how much at Swiggy this year" is one lookup.

### 4.2 Data change

Two new tables: `counterparties` (id, kind, display name, default category, optional `hisaab_person_id` / `account_id`, `deleted_at`) and `counterparty_aliases` (counterparty id, alias text, alias type: sms_name / upi_id / card_descriptor / email_sender / keyword). Plus one new column, `expenses.counterparty_id`.

Full CLAUDE.md database checklist: migration with the `PRAGMA table_info` guard, registry, `TABLE_SCHEMAS`, `BACKUP_TABLES`, delete paths, test mocks. `merchant_aliases` stays and keeps working. The migration copies its rows into the new tables, and `merchant-alias.ts` starts reading from them. Retiring the old table is a later, separate decision.

### 4.3 How a name is resolved (in order, stops at the first answer)

1. Exact alias match (the user taught it, or it was learned before).
2. Your own accounts and self-names: becomes `own_account`, so the event is a transfer, not spending.
3. Hisaab persons and UPI handles already linked to a person.
4. Bundled brand list + MCC code + the noise-stripping rules `merchant-alias.ts` already has.
5. **Nano (where available):** "are these the same party?", only for the leftovers. This is job 2 of the Phase 2 proposal ("spotting merchant variants"), now with a place to save its answer.
6. Otherwise a new counterparty is created from the cleaned name. The Catch Up / review queue offers a merge when a likely duplicate appears.

Every merge is shown to the user once, and can be undone (as `merchant-undo.ts` already does for names).

### 4.4 Household sync

Open question for the owner (§12): should counterparties sync between household phones? They are useful to share ("both of us shop at the same store"), but a person's name is personal. Default suggestion: merchants and institutions sync; persons and own accounts don't.

---

## 5. Layer 3: links between money events

### 5.1 Kinds of link

| Link | Meaning | Exists today as |
|---|---|---|
| `refund_of` | this credit refunds that debit | `refund_of_expense_id` |
| `transfer_pair` | debit here, credit there, your own money | `linked_transfer_id`, money-events pairing |
| `split_leg` | parts of one purchase paid from two places | `purchase_group_id` |
| `settles` | this credit settles a hisaab entry | hisaab links |
| `funds` | this debit opened that FD / SIP / investment | investment links, `fd_open` |
| `repays` | this debit is an EMI of that loan | `expense_loan_links` |
| `fulfils` | this payment is one cycle of that bill/subscription | `fulfills_rule_id` |
| `pays_card` | this bank debit paid that card's bill | **not stored today** |
| `reimburses` | an employer or friend paid you back for this | **not stored today** |
| `duplicate_of` | same event seen twice (SMS + email) | duplicate detection, not stored as a link |

### 5.2 Two options; recommendation: A first

**A. A read-only view over what's stored (no migration).** A `services/semantics/links.ts` that returns every link for a transaction, of every kind, built from the existing columns and tables. Screens and the AI get one way to ask "what is this connected to?". Existing writes don't change.

**B. A new `money_links` table** for the kinds with no home yet (`pays_card`, `reimburses`, `duplicate_of`). Columns: from id, to id, kind, confidence, source (rule / ai / user), status (suggested / confirmed / rejected), `deleted_at`. Full database checklist applies.

Start with A. Add B only when building `pays_card`, the most valuable missing link: it stops a card bill payment from looking like spending on the bank side.

### 5.3 How links are found

Deterministic matchers first: amount, date window, accounts, counterparty, reference numbers. A Nano check is used only when two candidates tie. Suggested links go to the review queue like every other auto-detected item (CLAUDE.md rule 4). Nothing changes a report until the user confirms, unless the match is exact. "Exact" needs the owner's definition (§12).

---

## 6. Layer 4: bills, subscriptions and other commitments

With counterparties (§4) and `fulfils` links (§5), Arth can keep one list of **commitments**: things that recur and that you are expected to pay. It merges what the classifier learns (`fixed` / `semi_fixed`), recurring rules, loans, insurance policies and card dues.

What the user gets:
- **A month-ahead calendar** of expected payments, building on `calendar-sync.ts` and the forecast engine.
- **Alerts:** a subscription price went up; an expected payment didn't arrive; something new started recurring ("a ₹199 charge from the same merchant, three months running. Track it as a subscription?").
- **"Cost of commitments"** on Home: the share of income already promised before the month starts.

All rules and statistics. No AI needed.

---

## 7. Layer 5: ask your money, in plain words

### 7.1 The idea

The user types or says "How much did I spend on food delivery in October compared with last October?"

1. **Nano** turns it into a small, fixed **question plan**, not SQL:
   `{ measure: "spend", filter: { category: "Food delivery" }, period: "2026-10", compare: "previous_year" }`
2. **Code** checks the plan against the vocabulary. Only known terms, categories, counterparties and periods are allowed. Anything unknown means "I didn't understand X" and never a guess.
3. **Code** runs it through the same semantic SQL pieces every screen uses, so the answer matches the screens.
4. The answer comes with a tap-through to the transactions behind it.

This gives Phase 2 job 6b ("search in plain words") something safe to target.

### 7.2 Without Nano

A phrase reader handles the most common shapes ("spent on X in Y", "how much to X", "biggest expenses this month") using the same question plan. It covers fewer questions but still works on every phone.

### 7.3 Why not let the model write SQL

A model writing SQL could pick wrong columns (the May 2026 "no such column" lesson), skip the definitions (wrong totals), or produce a query that is slow on a big database. A fixed plan can be tested completely. SQL from a model can't.

---

## 8. Checks that need no AI

Built on layers 1 to 3:
- **Fees and charges:** bank charges, card annual fees, forex markups, late fees, GST on fees. A `fee` term plus a list of patterns. A yearly "fees you paid" line.
- **Unusual amounts:** much higher than usual for this counterparty (from the counterparty's own history).
- **Duplicates across sources:** the same purchase seen in an SMS and an email becomes a `duplicate_of` link, not two rows.
- **Money that left and never landed:** an own-account transfer whose other side never appeared within the pairing window.

---

## 9. Using the phone's compute well

- **Gemini Nano is the only model.** It comes with the phone, so APK size stays the same. Every job goes through the existing `ai_jobs` queue, one call at a time, as Phase 1 set out.
- **Everything has a rule-based path.** Phones without Nano get layers 1 to 4 in full, and a smaller layer 5.
- **Background, batched, cached.** Resolution and link-finding run in the existing job runner after a scan, with one `bumpDataVersion` per run. Heavy reads use `cachedByVersion`.
- **Considered, not proposed:** a small bundled embedding model for "find similar transactions". Even a small one adds tens of MB, and counterparties + categories already answer most "similar" questions. Revisit only if layer 5 shows a real gap.

## 10. Privacy and Play Store

Nothing leaves the phone. No new permissions. The privacy policy and Play data-safety answers stay as they are, except for the household question in §4.4 if counterparties are synced (they would travel through the same end-to-end encrypted relay, but the policy text should say so). All examples in this document, its tests and the site are made up.

## 11. Phases

| Phase | What | Database change | User-visible |
|---|---|---|---|
| **1** | Vocabulary, `ONTOLOGY.md`, guard tests; move Home + Budget + Insights over | none | only where totals were inconsistent |
| **2** | Move the remaining screens over; remove the allow-list | none | same |
| **3** | Counterparties + resolution + merge suggestions | 2 tables, 1 column | cleaner merchant names, "everything at Swiggy" |
| **4** | Link view (option A), then `pays_card` (option B) | 0, then 1 table | card bill payments no longer look like spending |
| **5** | Commitments calendar and alerts | probably none | new calendar, price-rise alerts |
| **6** | Ask your money (Nano + phrase reader) | none | a question box in Search |
| **7** | Fee, anomaly and duplicate checks | none beyond phase 4 | new Insights cards |

Phases 1 and 2 are worth doing even if nothing after them is ever built.

## 12. Open questions for the owner

1. **Spending definition.** Should a loan EMI count as spending? (Today it is excluded from discretionary spending.) And should the *interest* part count, as a cost of borrowing?
2. **Refunds:** do they reduce spending in the original category (net), or show as income?
3. **Household:** do counterparties sync between household phones (§4.4)?
4. **Auto-confirm:** which link matches are exact enough to apply without review (same amount, same reference number, within 1 day)?
5. **Ask your money:** a question box in Search, on Home, or both?

## 13. Risks

- **Totals change when screens move over.** Expected, and the point. Each move is its own pull request with before/after numbers, and the owner approves the changes.
- **Counterparty merges go wrong** (two different shops with similar names). Merges are suggested, never silent, and can be undone.
- **Scope.** This is a lot. Each phase is useful on its own, and stopping after phase 2 still leaves Arth better than today.
