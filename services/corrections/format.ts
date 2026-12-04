/**
 * Fix my data: the correction file an AI assistant writes back, and the instructions that tell it
 * how. See docs/AI_CORRECTIONS_DESIGN.md. Rigid on purpose: the reply is read by a machine after a
 * person pastes it from a chat app.
 */

import { AI_REQUESTS, isFullSetup, type AiRequestId } from "@/services/ai-reply-format";

/**
 * One reply format for every request to your AI assistant (docs/AI_HUB_PROPOSAL.md §4): Fix my
 * data's corrections plus the setup-only kinds. Version 2 added those; replies to version 1 files,
 * and setup replies written as {"suggestions": [...]}, are still read.
 */
export const CORRECTIONS_FORMAT = "arth-corrections/2";
export const MAX_CORRECTIONS = 2000;

/** Corrections only Fix my data applies. */
export type FixType =
  | "set_account_type"
  | "mark_duplicate"
  | "mark_transfer"
  | "link_refund"
  | "move_account"
  | "set_merchant"
  | "set_payment_mode"
  | "set_spend_type"
  | "set_income_type"
  | "mark_redemption"
  | "link_to_bucket"
  | "update_goal";

/** Kinds the setup suggestions code reads and applies (services/ai-suggestions.ts). */
export const SHARED_TYPES = [
  "set_income",
  "add_transaction",
  "sms_template",
  "add_category",
  "fix_merchant",
  "merchant_category",
  "recategorise",
  "add_rule",
  "set_budget",
  "set_savings_target",
  "add_investment_bucket",
  "add_milestone",
] as const;
export type SharedType = (typeof SHARED_TYPES)[number];

export const FIX_TYPE_ALIASES: Record<string, FixType> = {
  set_account_type: "set_account_type",
  fix_account_type: "set_account_type",
  mark_duplicate: "mark_duplicate",
  duplicate: "mark_duplicate",
  mark_transfer: "mark_transfer",
  transfer: "mark_transfer",
  link_refund: "link_refund",
  refund: "link_refund",
  move_account: "move_account",
  set_account: "move_account",
  set_merchant: "set_merchant",
  set_payment_mode: "set_payment_mode",
  set_mode: "set_payment_mode",
  set_spend_type: "set_spend_type",
  set_income_type: "set_income_type",
  mark_redemption: "mark_redemption",
  link_to_bucket: "link_to_bucket",
  link_bucket: "link_to_bucket",
  update_goal: "update_goal",
  update_milestone: "update_goal",
};

/**
 * Kinds older files offered. Only the user can say what's in an account now, so a balance is given in
 * Update balances, never set from a reply.
 */
export const RETIRED_TYPES: ReadonlySet<string> = new Set(["adjust_balance", "match_balance"]);

/**
 * Apply order: each step can rest on the ones before it. Shared types sit where their effect
 * belongs (categories before the single entries that use them, rules last).
 */
export const APPLY_ORDER: (FixType | SharedType)[] = [
  // Income first: budgets and the plan read it.
  "set_income",
  "set_account_type",
  "mark_duplicate",
  "mark_transfer",
  "link_refund",
  "move_account",
  "add_category",
  // New transactions after the categories they use, before the merchant-wide fixes that file them.
  "add_transaction",
  "fix_merchant",
  "merchant_category",
  "recategorise",
  "set_merchant",
  "set_payment_mode",
  "set_spend_type",
  "set_income_type",
  "add_investment_bucket",
  "mark_redemption",
  "link_to_bucket",
  "set_budget",
  "set_savings_target",
  "add_milestone",
  "update_goal",
  "add_rule",
  // Last: a new format reads waiting messages, which then go through the rules above.
  "sms_template",
];

export const GROUP_LABELS: Record<FixType | SharedType, string> = {
  set_income: "Income",
  add_transaction: "Missing transactions",
  sms_template: "Message formats",
  set_account_type: "Account types",
  mark_duplicate: "Duplicates to remove",
  mark_transfer: "Transfers between your accounts",
  link_refund: "Refunds to link",
  move_account: "Transactions on the wrong account",
  add_category: "New categories",
  fix_merchant: "Merchant names",
  merchant_category: "Merchant categories",
  recategorise: "Single entries re-categorised",
  set_merchant: "Merchant on single entries",
  set_payment_mode: "Payment modes",
  set_spend_type: "Unavoidable or discretionary",
  set_income_type: "Income types",
  add_investment_bucket: "New investment buckets",
  mark_redemption: "Money back from investments",
  link_to_bucket: "Investments linked to buckets",
  set_budget: "Budgets",
  set_savings_target: "Savings target",
  add_milestone: "New goals",
  update_goal: "Goals updated",
  add_rule: "Rules for the future",
};

/** Ticked off by default: they reshape the plan, so applying one is a deliberate yes. */
export const DELIBERATE: ReadonlySet<string> = new Set(["set_income", "set_savings_target", "add_milestone", "update_goal", "add_investment_bucket"]);

export const FIX_REQUEST =
  "Go through my whole Arth history and fix it. Make it consistent: one spelling per merchant, the same category, payment mode and spend type for the same kind of transaction, and the right income types. Fix mistakes: duplicates, transfers between my own accounts counted as spending or income, refunds not linked to their purchase, transactions on the wrong account, account types that are wrong, and balances that don't match what my bank says. Then tidy my budgets and goals to fit what I really spend. Start from the health findings in the file. Reply only with the corrections file, straight away.";

/**
 * The "how to reply" section of the file, one instruction per line. Every request uses it
 * (docs/AI_HUB_PROPOSAL.md §4); what's asked for only changes `request` at the top of the file.
 * `unreadMessages`: the file holds `unread_messages`, so message formats can be suggested.
 * `fullSetup`: income, savings target, buckets and goals are asked for too.
 * `unreviewed`: the transactions include ones still waiting to be checked.
 */
export function buildCorrectionInstructions(has: { unreadMessages?: boolean; fullSetup?: boolean; unreviewed?: boolean } = {}): string[] {
  const lines = [
    `Reply with ONE JSON object and nothing else: {"format": "${CORRECTIONS_FORMAT}", "corrections": [ ... ]}. Put every correction in the list; at most ${MAX_CORRECTIONS}.`,
    `Every correction has "type", the fields below, and "why": one short sentence a person can check (under 160 characters).`,
    `Name a transaction by its "ref" from the transactions list AND repeat its "date" and "amount" exactly. A correction whose ref, date and amount don't match one row is thrown away.`,
    `Name an account by its "fix_ref" from accounts_for_fixes (e.g. "k1a2b3c4d"). Name categories, payment modes, investment buckets and goals exactly as they appear in the file.`,
    `Never change an amount or a date, and never delete. To remove a duplicate use mark_duplicate (it goes to the Recycle Bin).`,
    `Never set a balance. Where health.balance_gaps shows a gap, look for the duplicate, transfer or wrong account that explains it and fix that. If nothing does, leave it: the user updates balances in the app.`,
    `Types and their fields:`,
    `- set_account_type: account, account_type ("savings", "credit_card", "wallet" or "loan"). Example: {"type":"set_account_type","account":"k1a2b3c4d","account_type":"credit_card","why":"Messages for ··4821 mention a credit limit"}`,
    `- mark_duplicate: ref, date, amount (the copy to remove), same_as_ref, same_as_date, same_as_amount (the one to keep).`,
    `- mark_transfer: ref, date, amount, other_account. A debit becomes money moved TO other_account; a credit becomes money moved FROM it. Use it for card bill payments, moving money between own accounts, wallet top-ups.`,
    `- link_refund: ref, date, amount (the refund credit), purchase_ref, purchase_date, purchase_amount (what it refunds).`,
    `- move_account: ref, date, amount, account. For a transaction recorded on the wrong account, or on none.`,
    `- set_merchant: ref, date, amount, merchant. For one entry. To rename every entry of a merchant use fix_merchant.`,
    `- set_payment_mode: ref, date, amount, payment_mode (one of payment_modes).`,
    `- set_spend_type: ref, date, amount, unavoidable (true for rent, bills, EMIs, groceries, medicines; false for eating out, shopping, entertainment).`,
    `- set_income_type: ref, date, amount, income_type ("salary", "bonus", "interest", "dividend", "rent", "refund", "cashback", "reimbursement", "gift", "gain", "settlement" or "other").`,
    `- mark_redemption: ref, date, amount. A credit that is money back from an investment (MF redemption, broker payout), not income.`,
    `- link_to_bucket: ref, date, amount, bucket (an investment bucket name). For SIPs and other investing.`,
    `- update_goal: goal (a goal name), and target_amount and/or target_date (YYYY-MM-DD).`,
    `- fix_merchant: from, to. Renames a merchant everywhere and for the future. Example: {"type":"fix_merchant","from":"SWIGGY*ORDER","to":"Swiggy","why":"Same merchant"}`,
    `- merchant_category: merchant, category. Files every entry of a merchant, now and in future.`,
    `- recategorise: ref, date, amount, category. One entry that's an exception.`,
    `- add_category: name. Only when no existing category fits.`,
    `- add_rule: name, when (1-4 of {"field": "merchant"|"description"|"amount", "is": "contains"|"equals"|"starts_with"|"ends_with"|"greater_than"|"less_than", "value": ...}), category.`,
    `- set_budget: category, amount (monthly).`,
    `- set_savings_target: percent.`,
    `- add_investment_bucket: name, annual_target.`,
    `- add_milestone: name, target_amount, target_date.`,
    `- add_transaction: date, amount, kind ("spend" or "income"), category, merchant, account (its fix_ref from accounts_for_fixes, or null). Only for a regular payment that is clearly missing in one month. Example: {"type":"add_transaction","date":"2026-09-05","amount":15000,"kind":"spend","category":"Rent","merchant":"Landlord","account":"k1a2b3c4d","why":"Paid every month, missing in September"}`,
  ];
  if (has.unreadMessages) {
    lines.push(
      `- sms_template: sms (the id of one message in unread_messages), bank, kind ("debit", "credit" or "refund"), fields. In fields give each part you can find, copied character for character from the message text: amount (required), account (the digits shown), merchant, date, balance, ref, counterparty, other_account. Skip offers, OTPs and reminders. Example: {"type":"sms_template","sms":"s9f8e7d6","bank":"Kotak","kind":"debit","fields":{"amount":"482.00","account":"4521","merchant":"SWIGGY"},"why":"Kotak UPI debit alert"}`,
    );
  }
  if (has.fullSetup) {
    lines.push(
      `- set_income: monthly (usual take-home pay), pay_day (1 to 31), bonus (expected this financial year, 0 if none), months (only when pay varies: {"YYYY-MM": amount} inside the current financial year). Example: {"type":"set_income","monthly":142500,"pay_day":1,"bonus":0,"months":{},"why":"Salary credit on the 1st each month"}`,
      `set_income, set_savings_target, add_investment_bucket and add_milestone must come from current_setup or clear evidence in the file (a regular salary credit, monthly SIP debits). Never choose a savings target, an investment or a goal for the user. If the file doesn't show it, leave it out.`,
      `DO NOT ASK QUESTIONS. The user is setting up and wants it done in one go: reply with everything in this one message.`,
    );
  }
  if (has.unreviewed) {
    lines.push(
      `Transactions with "reviewed": false were read from bank messages and still wait for the user to check them. Treat them as real. monthly_summary and budgets count reviewed entries only, so work out budgets from merchants and transactions instead.`,
    );
  }
  lines.push(
    `Category names must match the file exactly, or be added by an add_category in the same reply. Don't suggest what is already true.`,
    `Order doesn't matter: Arth applies them in the right order. Prefer one fix_merchant or merchant_category over many single-entry changes.`,
  );
  return lines;
}

// ─── What you ask your assistant for (docs/AI_HUB_PROPOSAL.md §4) ─────────────

/** One request, with a focus. "setup" is onboarding's wording of "everything". */
export type AiFocus = AiRequestId | "fix";

export const AI_FOCUSES: { id: AiFocus; label: string; hint: string }[] = [
  { id: "everything", label: "Set up everything", hint: "Categories, budgets, rules, income and goals" },
  { id: "fix", label: "Fix my whole history", hint: "Duplicates, transfers, refunds, accounts and merchant names" },
  { id: "tidy", label: "Tidy categories", hint: "Every merchant in its right category, one spelling each" },
  { id: "budget", label: "Suggest a budget", hint: "A monthly budget per category, from what you really spend" },
  { id: "missing", label: "Find what's missing", hint: "Regular payments missing from a month" },
  { id: "messages", label: "Read my unread messages", hint: "Formats for bank messages Arth can't read yet" },
];

export function isAiFocus(value: unknown): value is AiFocus {
  return typeof value === "string" && (value === "setup" || AI_FOCUSES.some((f) => f.id === value));
}

/** The request written at the top of the file and put on the clipboard. */
export function focusRequest(focus: AiFocus): string {
  if (focus === "fix") return FIX_REQUEST;
  const prompt = AI_REQUESTS.find((r) => r.id === focus)?.prompt ?? AI_REQUESTS[0].prompt;
  return `${prompt} Reply only with the corrections file described in reply_instructions, straight away.`;
}

/** Asks for message formats, so the file carries the messages Arth couldn't read. */
export function focusNeedsMessages(focus: AiFocus): boolean {
  return focus === "everything" || focus === "setup" || focus === "messages";
}

/** Asks for income, savings target, buckets and goals too. */
export function focusIsFullSetup(focus: AiFocus): boolean {
  return focus !== "fix" && isFullSetup(focus);
}
