import { checkSender, type SenderFacts, type Signature } from "./sender-check";

const data = require("../../assets/data/email-senders.json") as { orgs: SenderOrg[] };

/**
 * Known senders of bank, card, CAS and investment emails (docs/EMAIL_IMAP_PROPOSAL.md 6.1), and
 * whether an email really comes from one (6.2).
 *
 * A domain belongs to an organisation only exactly or as a parent: alerts.sbi.co.in is SBI's
 * because sbi.co.in is listed. Nothing is matched by "contains", so other.bank.in is nobody's
 * unless it's listed.
 */

export type OrgKind = "bank" | "card" | "depository" | "registrar" | "pension" | "fund" | "broker" | "wallet" | "insurer";

export interface SenderOrg {
  id: string;
  name: string;
  kind: OrgKind;
  /** The bank name Arth's SMS readers use, for matching accounts. */
  bank: string;
  domains: string[];
}

export const SENDER_ORGS: SenderOrg[] = data.orgs;

const BY_DOMAIN = new Map<string, SenderOrg>();
for (const org of SENDER_ORGS) for (const d of org.domains) BY_DOMAIN.set(d.toLowerCase(), org);

/** The organisation a domain belongs to: itself or its nearest listed parent. */
export function orgForDomain(domain: string | null | undefined): SenderOrg | null {
  if (!domain) return null;
  let d = domain.toLowerCase().replace(/\.$/, "");
  for (;;) {
    const hit = BY_DOMAIN.get(d);
    if (hit) return hit;
    const dot = d.indexOf(".");
    if (dot < 0) return null;
    d = d.slice(dot + 1);
    // Never climb to a bare suffix like "bank.in" or "co.in": they'd match every bank.
    if (!d.includes(".")) return null;
  }
}

export type Genuine = "pass" | "arc_pass" | "fail";

export interface SenderVerdict {
  org: SenderOrg | null;
  genuine: Genuine;
  /** Plain words, for Scan history. */
  why: string;
  facts: SenderFacts;
}

function signedBy(sigs: Signature[], org: SenderOrg): boolean {
  return sigs.some((s) => s.result === "pass" && s.domain != null && orgForDomain(s.domain)?.id === org.id);
}

/**
 * Who sent it, and can that be trusted? Only the topmost Authentication-Results, written by
 * mx.google.com, counts. It must say dkim=pass for a signing domain of the same organisation as
 * the From: domain. A forwarded email may instead pass through Google's own ARC seal.
 */
export function judgeSender(headerBlock: string): SenderVerdict {
  const facts = checkSender(headerBlock);
  const org = orgForDomain(facts.fromDomain);
  if (!org) return { org: null, genuine: "fail", why: "Not from a known bank or financial sender.", facts };
  if (facts.topAuthBy !== "mx.google.com") {
    return { org, genuine: "fail", why: facts.topAuthBy ? `The sender check wasn't written by Google (${facts.topAuthBy}).` : "No sender check from Google.", facts };
  }
  if (signedBy(facts.dkim, org)) return { org, genuine: "pass", why: `Signed by ${org.name}.`, facts };
  if (facts.arc === "pass") {
    const set = facts.arcSets.find((s) => s.sealedBy === "google.com" && s.recordedBy === "mx.google.com" && signedBy(s.dkim, org));
    if (set) return { org, genuine: "arc_pass", why: `Signed by ${org.name} before forwarding (Google's ARC record).`, facts };
  }
  if (facts.dkim.some((s) => s.result === "pass")) {
    return { org, genuine: "fail", why: `Signed by ${facts.dkim.find((s) => s.result === "pass")?.domain ?? "another domain"}, not by ${org.name}.`, facts };
  }
  return { org, genuine: "fail", why: "Couldn't confirm the sender: no valid signature.", facts };
}

/** For setup: the Gmail filters (Appendix A.14), each under 1,400 characters. */
export function gmailFilters(maxChars = 1400): { name: string; count: number; query: string }[] {
  const groups: { name: string; kinds: OrgKind[] }[] = [
    { name: "Banks and cards", kinds: ["bank", "card"] },
    { name: "Funds, CAS, brokers and wallets", kinds: ["depository", "registrar", "pension", "fund", "broker", "wallet"] },
    { name: "Insurers", kinds: ["insurer"] },
  ];
  const out: { name: string; count: number; query: string }[] = [];
  for (const g of groups) {
    // ".bank.in" names are covered by one short term.
    const domains = Array.from(
      new Set(
        SENDER_ORGS.filter((o) => g.kinds.includes(o.kind))
          .flatMap((o) => o.domains)
          .map((d) => (d.endsWith(".bank.in") ? "bank.in" : d)),
      ),
    );
    let chunk: string[] = [];
    let part = 1;
    const flush = () => {
      if (!chunk.length) return;
      out.push({ name: part > 1 || domains.length > chunk.length ? `${g.name} (${part})` : g.name, count: chunk.length, query: `from:(${chunk.join(" OR ")})` });
      chunk = [];
      part++;
    };
    for (const d of domains) {
      const next = `from:(${[...chunk, d].join(" OR ")})`;
      if (next.length > maxChars) flush();
      chunk.push(d);
    }
    flush();
  }
  return out;
}
