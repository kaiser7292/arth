import { tokenText, type Token } from "./imap/protocol";

/**
 * Reading an email's parts (docs/EMAIL_IMAP_PROPOSAL.md 4.2): the list of parts from IMAP's
 * BODYSTRUCTURE, decoding a part's transfer encoding (base64, quoted-printable) and character set,
 * and turning HTML into plain text with hidden text left out (section 9.4).
 *
 * Only the parts Arth needs are downloaded: the text for alerts, one file for statements.
 */

export interface MimePart {
  /** IMAP part number, e.g. "1", "2.1". */
  part: string;
  /** Lower case, e.g. "text/html", "application/pdf". */
  type: string;
  charset: string | null;
  /** Lower case: base64, quoted-printable, 7bit, 8bit, binary. */
  encoding: string;
  /** Size as sent (encoded), in bytes. */
  size: number;
  /** attachment / inline / null. */
  disposition: string | null;
  filename: string | null;
}

function lowerText(t: Token | undefined): string | null {
  const s = tokenText(t);
  return s == null ? null : s.toLowerCase();
}

/** ("name" "value" "name" "value") as a map with lower-case names. */
function paramList(t: Token | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!Array.isArray(t)) return out;
  for (let i = 0; i + 1 < t.length; i += 2) {
    const k = tokenText(t[i]);
    const v = tokenText(t[i + 1]);
    if (k && v != null) out[k.toLowerCase()] = v;
  }
  return out;
}

/** filename*=utf-8''name%20x.pdf (RFC 2231) or a plain / encoded-word name. */
function fileName(params: Record<string, string>): string | null {
  const star = params["filename*"] ?? params["name*"];
  if (star) {
    const m = /^([^']*)'[^']*'(.*)$/.exec(star);
    try {
      return decodeURIComponent((m ? m[2] : star).replace(/\+/g, "%20"));
    } catch {
      return m ? m[2] : star;
    }
  }
  const plain = params["filename"] ?? params["name"];
  return plain ? decodeMimeWordsLite(plain) : null;
}

function decodeMimeWordsLite(value: string): string {
  return value.replace(/=\?([^?]+)\?([bq])\?([^?]*)\?=/gi, (whole, charset: string, enc: string, text: string) => {
    try {
      const bytes =
        enc.toLowerCase() === "b"
          ? base64Decode(text)
          : latin1Bytes(text.replace(/_/g, " ").replace(/=([0-9a-f]{2})/gi, (_m, h: string) => String.fromCharCode(parseInt(h, 16))));
      return decodeCharset(bytes, charset);
    } catch {
      return whole;
    }
  });
}

/**
 * The leaf parts of a BODYSTRUCTURE, numbered as IMAP numbers them. A message/rfc822 part (an
 * email attached to an email) is opened too: its parts are numbered under it.
 */
export function listParts(structure: Token | null | undefined): MimePart[] {
  const out: MimePart[] = [];
  const walk = (node: Token, prefix: string) => {
    if (!Array.isArray(node) || node.length === 0) return;
    if (Array.isArray(node[0])) {
      // multipart: children first, then the subtype.
      let n = 0;
      for (const child of node) {
        if (!Array.isArray(child)) break;
        n++;
        walk(child, prefix ? `${prefix}.${n}` : String(n));
      }
      return;
    }
    const type = `${lowerText(node[0]) ?? "application"}/${lowerText(node[1]) ?? "octet-stream"}`;
    const params = paramList(node[2]);
    const part = prefix || "1";
    if (type === "message/rfc822" && Array.isArray(node[8])) {
      walk(node[8], part);
      return;
    }
    const isText = type.startsWith("text/");
    // Extension data: text parts carry a line count first.
    const extStart = isText ? 8 : 7;
    const dispToken = node[extStart + 1];
    let disposition: string | null = null;
    let dispParams: Record<string, string> = {};
    if (Array.isArray(dispToken)) {
      disposition = lowerText(dispToken[0]);
      dispParams = paramList(dispToken[1]);
    }
    out.push({
      part,
      type,
      charset: params["charset"]?.toLowerCase() ?? null,
      encoding: lowerText(node[5]) ?? "7bit",
      size: Number(tokenText(node[6])) || 0,
      disposition,
      filename: fileName({ ...params, ...dispParams }),
    });
  };
  if (structure) walk(structure, "");
  return out;
}

export type StatementFileKind = "pdf" | "xls" | "xlsx";

/** A statement-like attachment: PDF, XLS or XLSX, by type or file name. */
export function statementFileKind(p: MimePart): StatementFileKind | null {
  const name = (p.filename ?? "").toLowerCase();
  if (p.type === "application/pdf" || name.endsWith(".pdf")) return "pdf";
  if (p.type === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" || name.endsWith(".xlsx")) return "xlsx";
  if (p.type === "application/vnd.ms-excel" || name.endsWith(".xls")) return "xls";
  return null;
}

/**
 * The part to read the email's words from: plain text if there is a real one, else HTML.
 * Attachments are skipped. Some banks send a stub plain part ("null", "view in a browser"): a
 * plain part under 80 bytes gives way to the HTML.
 */
export function textPart(parts: MimePart[]): MimePart | null {
  const body = parts.filter((p) => p.disposition !== "attachment" && p.type.startsWith("text/"));
  const plain = body.find((p) => p.type === "text/plain") ?? null;
  const html = body.find((p) => p.type === "text/html") ?? null;
  if (plain && html && plain.size < 80) return html;
  return plain ?? html;
}

// ─── Decoding ────────────────────────────────────────────────────────────────

function latin1Bytes(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
  return out;
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const B64_INDEX = (() => {
  const t = new Int16Array(256).fill(-1);
  for (let i = 0; i < B64.length; i++) t[B64.charCodeAt(i)] = i;
  t["-".charCodeAt(0)] = 62;
  t["_".charCodeAt(0)] = 63;
  return t;
})();

/** Base64, ignoring line breaks and anything else that isn't base64. Works on large input without atob. */
export function base64Decode(input: string | Uint8Array): Uint8Array {
  const src = typeof input === "string" ? latin1Bytes(input) : input;
  const out = new Uint8Array(Math.floor((src.length * 3) / 4) + 3);
  let o = 0;
  let acc = 0;
  let bits = 0;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === 0x3d) break; // '='
    const v = B64_INDEX[c];
    if (v < 0) continue;
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[o++] = (acc >> bits) & 0xff;
    }
  }
  return out.slice(0, o);
}

/** Quoted-printable: =XX bytes and soft line breaks. */
export function quotedPrintableDecode(input: Uint8Array): Uint8Array {
  const out = new Uint8Array(input.length);
  let o = 0;
  const hex = (c: number) => (c >= 48 && c <= 57 ? c - 48 : c >= 65 && c <= 70 ? c - 55 : c >= 97 && c <= 102 ? c - 87 : -1);
  for (let i = 0; i < input.length; i++) {
    const c = input[i];
    if (c !== 0x3d) {
      out[o++] = c;
      continue;
    }
    // Soft line break: "=\r\n" or "=\n"
    if (input[i + 1] === 0x0d && input[i + 2] === 0x0a) {
      i += 2;
      continue;
    }
    if (input[i + 1] === 0x0a) {
      i += 1;
      continue;
    }
    const h = hex(input[i + 1] ?? -1);
    const l = hex(input[i + 2] ?? -1);
    if (h >= 0 && l >= 0) {
      out[o++] = (h << 4) | l;
      i += 2;
    } else {
      out[o++] = c;
    }
  }
  return out.slice(0, o);
}

/** A part's bytes with its transfer encoding undone. */
export function decodeTransfer(bytes: Uint8Array, encoding: string): Uint8Array {
  const e = encoding.toLowerCase();
  if (e === "base64") return base64Decode(bytes);
  if (e === "quoted-printable") return quotedPrintableDecode(bytes);
  return bytes;
}

/** UTF-8 when it says so (or says nothing and is valid UTF-8); otherwise one char per byte (Latin-1 / Windows-1252). */
export function decodeCharset(bytes: Uint8Array, charset: string | null): string {
  const cs = (charset ?? "").toLowerCase().replace(/^"|"$/g, "");
  if (cs === "utf-8" || cs === "utf8" || cs === "" || cs === "us-ascii") {
    try {
      return new TextDecoder("utf-8", { fatal: cs === "" }).decode(bytes);
    } catch {
      // fall through to one char per byte
    }
  }
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    s += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + 0x8000)));
  }
  return s;
}

// ─── HTML to text ────────────────────────────────────────────────────────────

const ENTITIES: Record<string, string> = {
  nbsp: " ",
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  rsquo: "'",
  lsquo: "'",
  rdquo: '"',
  ldquo: '"',
  ndash: "-",
  mdash: "-",
  hellip: "...",
  rupee: "₹",
  bull: "•",
  middot: "·",
  copy: "©",
};

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, ent: string) => {
    if (ent[0] === "#") {
      const code = ent[1] === "x" || ent[1] === "X" ? parseInt(ent.slice(2), 16) : parseInt(ent.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[ent.toLowerCase()] ?? whole;
  });
}

/** Inline styles that hide text from the reader: it mustn't reach the readers or AI (section 9.4). */
const HIDDEN_STYLE = /display\s*:\s*none|visibility\s*:\s*hidden|max-height\s*:\s*0(?![.\d])|opacity\s*:\s*0(?![.\d])|color\s*:\s*transparent\b/i;
/**
 * font-size:0 hides text only on a text-level tag. Banks put it on layout tables to close gaps
 * between cells and size each line inside (ICICI's alerts): there it hides nothing. White text
 * isn't counted either: it's normal on coloured banners, and the background isn't known here.
 */
const ZERO_FONT = /font-size\s*:\s*0(?![.\d])/i;
const TEXT_TAGS = new Set(["span", "font", "a", "b", "i", "u", "em", "strong", "small", "label", "sup", "sub"]);

const VOID_TAGS = new Set(["br", "hr", "img", "meta", "link", "input", "col", "area", "base", "wbr", "source"]);

/** Removes elements whose own style hides them, with everything inside. */
function dropHidden(html: string): string {
  const tagRe = /<(\/?)([a-z][a-z0-9]*)\b([^>]*)>/gi;
  let out = "";
  let last = 0;
  // Depth of the hidden element we're inside, by tag name; 0 = visible.
  let hiddenTag: string | null = null;
  let depth = 0;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(html))) {
    const closing = m[1] === "/";
    const name = m[2].toLowerCase();
    const attrs = m[3];
    const selfClosing = VOID_TAGS.has(name) || /\/\s*$/.test(attrs);
    if (hiddenTag == null) {
      out += html.slice(last, m.index);
      last = m.index;
      const style = /\bstyle\s*=\s*("([^"]*)"|'([^']*)')/i.exec(attrs);
      const hiddenAttr = /(^|\s)hidden(\s|=|$)/i.test(attrs.replace(/("[^"]*"|'[^']*')/g, '""'));
      const css = style ? (style[2] ?? style[3] ?? "") : "";
      const hides = HIDDEN_STYLE.test(css) || (TEXT_TAGS.has(name) && ZERO_FONT.test(css));
      if (!closing && !selfClosing && (hides || hiddenAttr)) {
        hiddenTag = name;
        depth = 1;
        last = tagRe.lastIndex;
        continue;
      }
      out += m[0];
      last = tagRe.lastIndex;
    } else {
      if (name === hiddenTag && !selfClosing) depth += closing ? -1 : 1;
      if (depth === 0) hiddenTag = null;
      last = tagRe.lastIndex;
    }
  }
  if (hiddenTag == null) out += html.slice(last);
  return out;
}

/** Plain text from HTML: blocks become lines, table cells are spaced, hidden text left out. */
export function htmlToText(html: string): string {
  let s = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|head|title)\b[\s\S]*?<\/\1\s*>/gi, " ");
  s = dropHidden(s);
  s = s
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|li|h[1-6]|table|section|article|header|footer|blockquote)\s*>/gi, "\n")
    .replace(/<(p|div|tr|li|h[1-6]|table)\b[^>]*>/gi, "\n")
    .replace(/<\/t[dh]\s*>/gi, " \t ")
    .replace(/<[^>]+>/g, "");
  s = decodeEntities(s);
  return tidyText(s);
}

/** Zero-width characters out, spaces squeezed, blank lines collapsed. */
export function tidyText(text: string): string {
  return text
    .replace(/[​-‍⁠﻿­]/g, "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((l) => l.replace(/[ \t ]+/g, " ").trim())
    .filter((l, i, all) => l !== "" || (i > 0 && all[i - 1] !== ""))
    .join("\n")
    .trim();
}

/** The readable text of a downloaded text part. */
export function partText(bytes: Uint8Array, part: MimePart): string {
  const decoded = decodeCharset(decodeTransfer(bytes, part.encoding), part.charset);
  return part.type === "text/html" ? htmlToText(decoded) : tidyText(decoded);
}

// ─── Whose email ─────────────────────────────────────────────────────────────

const GENERIC_ADDRESSEE = /^(valued\s+)?(customer|sir|madam|card ?member|card ?holder|account ?holder|investor|client|patron|user|member|team|there|all)$/i;

/** "Dear Mr. RAVI KUMAR," → "Mr. RAVI KUMAR": whose statement it is. Null for "Dear Customer". */
export function addresseeOf(text: string): string | null {
  const m = text.match(/\b(?:Dear|DEAR|Hi|Hello)\s+((?:Mr|Mrs|Ms|Miss|Dr|Shri|Smt)\.?\s+)?([A-Za-z][A-Za-z.' ]{1,40}?)\s*[,:\n]/);
  if (!m) return null;
  const name = m[2].trim().replace(/\s{2,}/g, " ");
  if (GENERIC_ADDRESSEE.test(name)) return null;
  return `${m[1] ?? ""}${name}`.trim();
}
