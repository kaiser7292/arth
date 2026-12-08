/**
 * Is an email really from who it says? (docs/EMAIL_IMAP_PROPOSAL.md section 6.2.)
 *
 * Gmail checks each sender's signature (DKIM) on arrival and writes the result in an
 * Authentication-Results header at the TOP of the email. A sender can add a fake header of the
 * same name lower down, so only the topmost one counts, and only if Google (mx.google.com) wrote it.
 *
 * Forwarded mail may break the original signature. Then the result recorded before forwarding
 * (ARC) is accepted only if Google's topmost header says arc=pass and the newest ARC seal is
 * Google's. Headers that only say who forwarded the mail are never trusted.
 *
 * This file reads the facts. Which domains belong to which bank (section 6.1) is decided elsewhere.
 */

export interface HeaderField {
  /** Lower case. */
  name: string;
  /** Unfolded onto one line. */
  value: string;
}

/** Header lines in order, with folded (continued) lines joined. */
export function parseHeaders(block: string): HeaderField[] {
  const out: HeaderField[] = [];
  for (const line of block.split(/\r?\n/)) {
    if (line === "") continue;
    if (/^[ \t]/.test(line) && out.length) {
      out[out.length - 1].value += " " + line.trim();
      continue;
    }
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    out.push({ name: line.slice(0, colon).trim().toLowerCase(), value: line.slice(colon + 1).trim() });
  }
  return out;
}

/** Removes (comments), which may nest, and text inside "quotes" is left alone. */
export function stripComments(value: string): string {
  let out = "";
  let depth = 0;
  let inQuote = false;
  for (let i = 0; i < value.length; i++) {
    const c = value[i];
    if (c === "\\" && i + 1 < value.length) {
      if (depth === 0) out += c + value[i + 1];
      i++;
    } else if (c === '"' && depth === 0) {
      inQuote = !inQuote;
      out += c;
    } else if (!inQuote && c === "(") {
      depth++;
    } else if (!inQuote && c === ")" && depth > 0) {
      depth--;
    } else if (depth === 0) {
      out += c;
    }
  }
  return out.replace(/\s+/g, " ").trim();
}

export interface AuthResult {
  /** dkim, spf, dmarc, arc ... */
  method: string;
  /** pass, fail, none, neutral ... */
  result: string;
  /** header.d, header.i, header.from, smtp.mailfrom ... */
  props: Record<string, string>;
}

export interface AuthResults {
  /** Who wrote the header, e.g. mx.google.com. */
  authservId: string;
  results: AuthResult[];
}

function parseResultParts(parts: string[]): AuthResult[] {
  const results: AuthResult[] = [];
  for (const part of parts) {
    const words = part.trim().split(" ").filter(Boolean);
    const head = /^([a-z0-9_-]+)=([a-z0-9_-]+)$/i.exec(words[0] ?? "");
    if (!head) continue;
    const props: Record<string, string> = {};
    for (const w of words.slice(1)) {
      const eq = w.indexOf("=");
      if (eq > 0) props[w.slice(0, eq).toLowerCase()] = w.slice(eq + 1).replace(/^"|"$/g, "");
    }
    results.push({ method: head[1].toLowerCase(), result: head[2].toLowerCase(), props });
  }
  return results;
}

/** Authentication-Results: authserv-id [version]; method=result prop=value ...; ... */
export function parseAuthResults(value: string): AuthResults {
  const parts = stripComments(value).split(";");
  const authservId = (parts[0] ?? "").trim().split(" ")[0].toLowerCase();
  return { authservId, results: parseResultParts(parts.slice(1)) };
}

/** ARC-Authentication-Results: i=N; authserv-id; method=result ... */
export function parseArcAuthResults(value: string): AuthResults & { instance: number } {
  const parts = stripComments(value).split(";");
  const instance = Number(/^\s*i\s*=\s*(\d+)/i.exec(parts[0] ?? "")?.[1] ?? NaN);
  const authservId = (parts[1] ?? "").trim().split(" ")[0].toLowerCase();
  return { instance, authservId, results: parseResultParts(parts.slice(2)) };
}

/** A tag list such as ARC-Seal's: i=1; a=rsa-sha256; d=google.com; cv=none; ... */
export function parseTags(value: string): Record<string, string> {
  const tags: Record<string, string> = {};
  for (const part of value.split(";")) {
    const eq = part.indexOf("=");
    if (eq > 0) tags[part.slice(0, eq).trim().toLowerCase()] = part.slice(eq + 1).replace(/\s+/g, "").trim();
  }
  return tags;
}

/** The domain of the address in a From header (the one in <>, else the whole value). */
export function fromDomain(value: string): string | null {
  const angle = /<([^<>]*)>\s*$/.exec(value);
  const address = (angle ? angle[1] : stripComments(value)).trim();
  const at = address.lastIndexOf("@");
  if (at < 0) return null;
  const domain = address.slice(at + 1).replace(/[>\s"]/g, "").toLowerCase();
  return domain || null;
}

/**
 * Does a signing domain speak for the sender's domain? Only if it is the same domain, or one is a
 * parent of the other (docs/EMAIL_IMAP_PROPOSAL.md 6.2: "exactly or as a parent"). Signing for a
 * domain needs control of it, so a parent (bank.in) can't be faked by a sibling (other.bank.in).
 * Guessing "organisations" from suffix lists is not used: it took hdfc.bank.in and sbi.bank.in as
 * the same organisation.
 */
export function speaksFor(signingDomain: string, senderDomain: string): boolean {
  const d = signingDomain.toLowerCase().replace(/\.$/, "");
  const s = senderDomain.toLowerCase().replace(/\.$/, "");
  if (!d || !s) return false;
  return d === s || s.endsWith("." + d) || d.endsWith("." + s);
}

/** The signing domain of a DKIM result: header.d, else from header.i (@domain). */
function signingDomain(r: AuthResult): string | null {
  const d = r.props["header.d"];
  if (d) return d.toLowerCase();
  const i = r.props["header.i"];
  const at = i ? i.lastIndexOf("@") : -1;
  return at >= 0 ? i.slice(at + 1).toLowerCase() : null;
}

export interface Signature {
  domain: string | null;
  result: string;
}

/** One ARC set: the seal, and the checks recorded with it. */
export interface ArcSet {
  instance: number;
  /** Who sealed it (d=). */
  sealedBy: string | null;
  /** cv= : the chain result the sealer saw. */
  cv: string | null;
  /** Who recorded the checks (authserv-id of ARC-Authentication-Results). */
  recordedBy: string | null;
  dkim: Signature[];
}

export interface SenderFacts {
  /** Who wrote the topmost Authentication-Results; null when there isn't one. */
  topAuthBy: string | null;
  fromDomain: string | null;
  /** DKIM results in the topmost header. */
  dkim: Signature[];
  /** A passing signature from the sender's domain (or its parent or child). */
  dkimAligned: boolean;
  /** arc= in the topmost header (pass, fail, none), or null. */
  arc: string | null;
  /** Every ARC set, newest first. Gmail may seal mail it receives, so the newest can be the inbox's own. */
  arcSets: ArcSet[];
  /** The ARC set that confirms the sender: sealed and recorded by Google, with a passing signature from the sender's domain. */
  arcConfirmedBy: ArcSet | null;
  verdict: "signed" | "signed_before_forwarding" | "not_confirmed";
  /** Plain words for the verdict. */
  why: string;
}

const GOOGLE_AUTHSERV = "mx.google.com";
const GOOGLE_SEALER = "google.com";

function aligned(sigs: Signature[], from: string | null): boolean {
  if (!from) return false;
  return sigs.some((s) => s.result === "pass" && s.domain != null && speaksFor(s.domain, from));
}

const dkimOf = (results: AuthResult[]): Signature[] => results.filter((r) => r.method === "dkim").map((r) => ({ domain: signingDomain(r), result: r.result }));

/** Reads the sender facts from an email's header block (the strict rules of section 6.2). */
export function checkSender(headerBlock: string): SenderFacts {
  const headers = parseHeaders(headerBlock);
  const topAr = headers.find((h) => h.name === "authentication-results");
  const top = topAr ? parseAuthResults(topAr.value) : null;
  const from = headers.find((h) => h.name === "from");
  const fromDom = from ? fromDomain(from.value) : null;

  const trustedTop = top?.authservId === GOOGLE_AUTHSERV ? top : null;
  const dkim = dkimOf(trustedTop?.results ?? []);
  const arc = trustedTop?.results.find((r) => r.method === "arc")?.result ?? null;

  const aars = headers.filter((h) => h.name === "arc-authentication-results").map((h) => parseArcAuthResults(h.value));
  const arcSets: ArcSet[] = headers
    .filter((h) => h.name === "arc-seal")
    .map((h) => parseTags(h.value))
    .map((t) => ({ instance: Number(t.i), sealedBy: t.d?.toLowerCase() ?? null, cv: t.cv?.toLowerCase() ?? null }))
    .filter((s) => Number.isInteger(s.instance))
    .map((s) => {
      const aar = aars.find((a) => a.instance === s.instance) ?? null;
      return { ...s, recordedBy: aar?.authservId ?? null, dkim: dkimOf(aar?.results ?? []) };
    })
    .sort((a, b) => b.instance - a.instance);

  const dkimAligned = aligned(dkim, fromDom);
  // Google's topmost arc=pass means it verified every seal's signature, so a set sealed by
  // google.com really was written by Google: either the forwarding Gmail or this inbox on arrival.
  const arcConfirmedBy =
    arc === "pass" ? (arcSets.find((s) => s.sealedBy === GOOGLE_SEALER && s.recordedBy === GOOGLE_AUTHSERV && aligned(s.dkim, fromDom)) ?? null) : null;

  let verdict: SenderFacts["verdict"] = "not_confirmed";
  let why: string;
  if (!top) {
    why = "No Authentication-Results header.";
  } else if (!trustedTop) {
    why = `The topmost Authentication-Results was written by ${top.authservId || "someone unnamed"}, not Google.`;
  } else if (dkimAligned) {
    verdict = "signed";
    why = "Signed by the sender's own domain.";
  } else if (arcConfirmedBy) {
    verdict = "signed_before_forwarding";
    why = `The signature broke in forwarding, but Google recorded it as valid before forwarding (ARC i=${arcConfirmedBy.instance}).`;
  } else if (!fromDom) {
    why = "No sender address.";
  } else if (dkim.some((s) => s.result === "pass")) {
    why = "Signed, but by a different domain than the sender's.";
  } else if (arc === "pass" && arcSets.length && !arcSets.some((s) => s.sealedBy === GOOGLE_SEALER)) {
    why = `ARC passed, but no seal is Google's (sealed by ${arcSets.map((s) => s.sealedBy ?? "?").join(", ")}).`;
  } else {
    why = "No valid signature from the sender's domain.";
  }

  return { topAuthBy: top?.authservId ?? null, fromDomain: fromDom, dkim, dkimAligned, arc, arcSets, arcConfirmedBy, verdict, why };
}

/** Decodes =?charset?B|Q?...?= words in a header (Subject, From's name). */
export function decodeMimeWords(value: string): string {
  return value
    .replace(/(=\?[^?]+\?[bq]\?[^?]*\?=)\s+(?==\?)/gi, "$1")
    .replace(/=\?([^?]+)\?([bq])\?([^?]*)\?=/gi, (whole, charset: string, enc: string, text: string) => {
      try {
        let bytes: Uint8Array;
        if (enc.toLowerCase() === "b") {
          const s = atob(text);
          bytes = Uint8Array.from(s, (c) => c.charCodeAt(0));
        } else {
          const s = text.replace(/_/g, " ").replace(/=([0-9a-f]{2})/gi, (_m, h: string) => String.fromCharCode(parseInt(h, 16)));
          bytes = Uint8Array.from(s, (c) => c.charCodeAt(0));
        }
        const cs = charset.toLowerCase().split("*")[0];
        if (cs === "utf-8" || cs === "utf8") return new TextDecoder("utf-8").decode(bytes);
        return Array.from(bytes, (b) => String.fromCharCode(b)).join("");
      } catch {
        return whole;
      }
    });
}
