import type { HouseholdItem } from "./types";

/**
 * Money one member sent another, put down as a bill on them in full ("SOURAV BAID", ₹5,000, they
 * owe all of it). It's a settle-up, not shared spending: no budget, plan or statement counts it as a
 * bill. Told apart by the payee being that member's name, not a shop that starts with it.
 */

const HONORIFIC = /^(mr|mrs|ms|miss|dr|shri|smt|sri)$/;
const SHOP =
  /\b(store|stores|shop|shoppe|mart|medical|medicals|pharma|pharmacy|chemist|cafe|restaurant|hotel|dhaba|bakery|sweets|kitchen|foods?|traders?|enterprises?|agency|agencies|services|pvt|ltd|llp|motors|electronics|jewell?ers?|garments|textiles|general|provision|kirana|bhandar|bhavan|center|centre|clinic|hospital|salon|studio|travels?|tours?)\b/i;

const words = (s: string | null | undefined) =>
  (s ?? "")
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((w) => w && !HONORIFIC.test(w));

/** The payee is this member: their first name first, any other name of theirs in it, and nothing shop-like. */
export function namesMember(payee: string | null | undefined, memberName: string | null | undefined): boolean {
  const p = words(payee);
  const m = words(memberName);
  if (!p.length || !m.length || p.length > 3 || SHOP.test(payee ?? "")) return false;
  if (m[0].length < 3 || p[0] !== m[0]) return false;
  return m.slice(1).every((w) => p.includes(w));
}

/**
 * Looser, for telling whether two records of the same amount, person and week are one payment:
 * bank messages often carry a first name only ("AASTHA") or the surname first ("BAID SOURAV").
 */
export function mayNameMember(payee: string | null | undefined, memberName: string | null | undefined): boolean {
  const p = words(payee);
  const m = words(memberName);
  if (!p.length || !m.length || SHOP.test(payee ?? "") || m[0].length < 3) return false;
  return p.includes(m[0]);
}

/** The member a shared transaction was money paid to, or null when it's a bill. */
export function paymentTo(item: HouseholdItem, names: Map<string, string>): string | null {
  if (item.kind !== "tx") return null;
  let owes: Record<string, number> | undefined;
  try {
    owes = item.payload_json ? (JSON.parse(item.payload_json) as { owes?: Record<string, number> }).owes : undefined;
  } catch {
    return null;
  }
  const paid = item.paid ?? 0;
  for (const [memberId, owed] of Object.entries(owes ?? {})) {
    if (memberId === item.member_id || paid <= 0 || owed < paid - 0.005) continue;
    if (namesMember(item.merchant, names.get(memberId))) return memberId;
  }
  return null;
}
