import { DEFAULT_CATEGORIES } from "@/database/defaults/categories";

/**
 * Household data shapes: database rows and the ops phones send each other.
 * Design: docs/HOUSEHOLD_PHASE1_DESIGN.md §3.
 */

/** Where the relay lives. Overridable for local testing (`wrangler dev`). */
export const DEFAULT_RELAY_URL = "https://sync.souravbaid.com";

/** Public web page the invite link opens; it hands the fragment to the app. */
export const INVITE_PAGE_URL = "https://souravbaid.com/join";

export const MAX_MEMBERS = 5;

/** Answered once per phone on Together: notes and payment mode are now shared (5.2.5). Until then they aren't sent. */
export const NOTES_NOTICE_KEY = "household_notes_notice_seen";

/**
 * A household's categories are Arth's default categories, so everyone's defaults map by name. The
 * ones here are also shared (and split) by default; whoever started the household can change that.
 */
export const DEFAULT_HOUSEHOLD_CATEGORIES = DEFAULT_CATEGORIES.map((c) => c.name).filter((n) => n !== "Unknown");
export const SHARED_BY_DEFAULT = ["Rent & Utilities", "Grocery & Supplies"];

/** Member colours, in join order. */
export const MEMBER_COLOURS = ["#378ADD", "#D4537E", "#1D9E75", "#BA7517", "#7F77DD"];

export type HouseholdStatus = "active" | "left" | "removed" | "moved" | "closed" | "no_keys";
export type HouseholdRole = "creator" | "member";

export interface Household {
  id: string;
  name: string;
  my_member_id: string;
  role: HouseholdRole;
  relay_url: string;
  key_version: number;
  status: HouseholdStatus;
  share_household_categories: number;
  share_other_totals: number;
  share_all_transactions: number;
  /** No longer read (savings rate sharing was removed after 5.15.8). */
  share_savings_rate: number;
  share_balances: number;
  /** 1 = shared transactions carry their note and payment mode (migration 099, default on). */
  share_notes_payment: number;
  next_seq: number;
  needs_snapshot: number;
  last_device_id: string | null;
  created_at: string;
  joined_at: string | null;
  left_at: string | null;
  last_sync_at: string | null;
  last_sync_error: string | null;
}

export interface HouseholdMember {
  household_id: string;
  id: string;
  name: string;
  colour: string | null;
  box_public: string;
  sign_public: string;
  role: HouseholdRole;
  settings_json: string | null;
  joined_at: string | null;
  removed_at: string | null;
}

export interface HouseholdCategory {
  household_id: string;
  id: string;
  name: string;
  sort_order: number;
  /** 1 = spends in it are shared and split as they're approved. */
  shared_default: number;
}

/**
 * tx: a transaction (shared, or every transaction when chosen) · total: a month's total for one of
 * the author's categories · savings: a month's savings rate (no longer sent; phones on 5.15.8 or
 * earlier still may) · balance: an account balance ·
 * settle: a settle-up between two members · net: the author's Hisaab balance with one member
 * (id "net:<member id>"), so the other phone can say whether both agree · ledger: one entry of
 * the author's Hisaab with one member ("to"), from the author's side · budget / budget_ok /
 * goal / goal_progress: planning together (plans.ts).
 */
export type ItemKind =
  | "tx"
  | "total"
  | "savings"
  | "balance"
  | "settle"
  | "net"
  | "ledger"
  | "budget"
  | "budget_ok"
  | "goal"
  | "goal_progress"
  | "edit"
  | "edit_ok"
  | "edit_no";

export interface HouseholdItem {
  household_id: string;
  id: string;
  member_id: string;
  kind: ItemKind;
  month: string | null;
  date: string | null;
  paid: number | null;
  my_share: number | null;
  category_name: string | null;
  merchant: string | null;
  payload_json: string | null;
  local_ref: string | null;
  updated_at: string;
}

export interface HouseholdEvent {
  id: string;
  household_id: string;
  member_id: string | null;
  type: EventType;
  payload_json: string | null;
  at: string;
}

export type EventType =
  | "created"
  | "joined"
  | "left"
  | "removed"
  | "renamed"
  | "shared"
  | "rekeyed"
  | "closed"
  | "settled"
  | "budget_proposed"
  | "goal_started"
  | "edited"
  | "edit_requested"
  | "edit_declined";

/** The sharing choices, as sent to the others in `member.settings`. */
export interface SharingChoices {
  householdCategories: boolean;
  otherTotals: boolean;
  allTransactions: boolean;
  balances: boolean;
  /** Notes and payment mode on shared transactions (missing from older phones: treat as on). */
  notesAndPaymentMode?: boolean;
}

// ─── Ops ───

/** What a shared item looks like inside an op (and in household_items, minus local fields). */
export interface SharedItem {
  id: string;
  kind: ItemKind;
  month?: string | null;
  date?: string | null;
  paid?: number | null;
  myShare?: number | null;
  category?: string | null;
  merchant?: string | null;
  /**
   * tx: shared, split, owes {member id: amount} · settle: payer, payee, amount · net: balance ·
   * balance: label, type, asOf
   */
  extra?: Record<string, unknown>;
}

export interface MemberPublic {
  id: string;
  name: string;
  colour: string | null;
  boxPublic: string;
  signPublic: string;
  role: HouseholdRole;
}

export type OpBody =
  | { kind: "member.profile"; name: string; colour: string | null }
  | { kind: "member.settings"; choices: SharingChoices }
  | { kind: "items.upsert"; items: SharedItem[] }
  | { kind: "items.delete"; ids: string[] }
  | { kind: "snapshot.begin" }
  | { kind: "snapshot.end" }
  | { kind: "resync.request"; from: string }
  | { kind: "household.rename"; name: string }
  | { kind: "household.categories"; categories: { id: string; name: string; shared?: boolean }[] }
  | { kind: "member.approve"; member: MemberPublic }
  | { kind: "member.remove"; memberId: string }
  | { kind: "member.leave" }
  | { kind: "household.rekey"; version: number; sealed: Record<string, string> };

export interface Op {
  v: 1;
  hh: string;
  m: string;
  dev: string;
  seq: number;
  at: number;
  body: OpBody;
}

/** Ops only the creator may send; anyone else's are ignored. */
export const CREATOR_ONLY: OpBody["kind"][] = [
  "household.rename",
  "household.categories",
  "member.approve",
  "member.remove",
  "household.rekey",
];
