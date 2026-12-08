import type { MailTransport } from "../../../modules/arth-mail";
import { asciiBytes, ImapError, latin1, quote, ResponseReader, tokenize, tokenText, type RawResponse, type Token } from "./protocol";

/**
 * An IMAP session that can only read (docs/EMAIL_IMAP_PROPOSAL.md section 5.2). The mailbox is
 * opened with EXAMINE (read-only), bodies with BODY.PEEK (never marks anything read), and only the
 * commands in ALLOWED_COMMANDS can be sent: nothing here can change, move or delete mail.
 */

/** Every command Arth may send. __tests__ fails if a command that changes mail is ever added. */
export const ALLOWED_COMMANDS = ["CAPABILITY", "LOGIN", "LIST", "EXAMINE", "UID SEARCH", "UID FETCH", "NOOP", "LOGOUT"] as const;
export type ImapCommand = (typeof ALLOWED_COMMANDS)[number];

export function assertAllowedCommand(command: string): asserts command is ImapCommand {
  if (!(ALLOWED_COMMANDS as readonly string[]).includes(command)) {
    throw new ImapError(`Arth doesn't send the IMAP command ${command}.`, "unsafe");
  }
}

/** The headers read from each email (section 5.2), plus ARC-Seal for the forwarding check (6.2). */
export const HEADER_FIELDS = [
  "FROM",
  "TO",
  "SUBJECT",
  "DATE",
  "MESSAGE-ID",
  "AUTHENTICATION-RESULTS",
  "ARC-AUTHENTICATION-RESULTS",
  "ARC-SEAL",
  "CONTENT-TYPE",
] as const;

export interface Mailbox {
  name: string;
  flags: string[];
}

export interface OpenedMailbox {
  /** Kept as text: compared, never added to. */
  uidValidity: string;
  uidNext: number | null;
  exists: number;
}

export interface FetchedHeaders {
  uid: number;
  /** Gmail's 64-bit message id. Text, because JavaScript numbers can't hold it exactly. */
  gmMsgId: string | null;
  internalDate: string | null;
  /** The raw header block (UTF-8). */
  header: string;
  /** BODYSTRUCTURE, when asked for: the list of parts (services/email/mime.ts reads it). */
  structure: Token | null;
}

interface CommandResult {
  untagged: RawResponse[];
  text: string;
}

const LOG_LIMIT = 400;
const LOG_LINE_CHARS = 160;

export class ImapSession {
  private tag = 0;
  private readonly reader: ResponseReader;
  /** What was sent (">") and received ("<"), with the password masked and email contents left out. */
  readonly log: string[] = [];

  constructor(
    private readonly transport: MailTransport,
    private readonly onLog?: (line: string) => void,
  ) {
    this.reader = new ResponseReader(() => transport.read());
  }

  private record(direction: ">" | "<", text: string): void {
    const line = `${direction} ${text.length > LOG_LINE_CHARS ? text.slice(0, LOG_LINE_CHARS) + "…" : text}`;
    if (this.log.length < LOG_LIMIT) this.log.push(line);
    this.onLog?.(line);
  }

  /** The server speaks first. */
  async greeting(): Promise<string> {
    const r = await this.reader.next();
    this.record("<", r.text);
    if (!/^\* (OK|PREAUTH)\b/i.test(r.text)) throw new ImapError("The mail server didn't say hello as expected.", "protocol");
    return r.text;
  }

  /**
   * Sends one command and reads up to its tagged reply. `shown` replaces the arguments in the log
   * (the password). Throws on NO or BAD.
   */
  private async run(command: ImapCommand, args = "", shown?: string): Promise<CommandResult> {
    assertAllowedCommand(command);
    const tag = `A${++this.tag}`;
    const visible = shown ?? args;
    this.record(">", `${tag} ${command}${visible ? " " + visible : ""}`);
    await this.transport.write(asciiBytes(`${tag} ${command}${args ? " " + args : ""}\r\n`));
    const untagged: RawResponse[] = [];
    for (;;) {
      const r = await this.reader.next();
      if (r.text.startsWith(`${tag} `)) {
        this.record("<", r.text);
        const m = /^\S+ (OK|NO|BAD)\b ?(.*)$/i.exec(r.text);
        const status = m?.[1].toUpperCase();
        const text = m?.[2] ?? r.text;
        if (status === "OK") return { untagged, text };
        const auth = command === "LOGIN" || /AUTHENTICATIONFAILED|AUTHORIZATIONFAILED/i.test(text);
        throw new ImapError(text || `${command} failed.`, auth ? "auth" : "server");
      }
      if (r.text.startsWith("+")) {
        // Arth never sends a literal, so the server should never ask for one.
        throw new ImapError("The mail server asked for something Arth didn't send.", "protocol");
      }
      this.record("<", r.literals.length ? r.text.replace(/\{(\d+)\}/g, "{$1 bytes}") : r.text);
      untagged.push(r);
    }
  }

  async capability(): Promise<string[]> {
    const { untagged } = await this.run("CAPABILITY");
    const line = untagged.find((r) => /^\* CAPABILITY /i.test(r.text));
    return line ? line.text.split(" ").slice(2) : [];
  }

  /** Spaces in a Gmail app password ("abcd efgh ijkl mnop") are only for reading; they're dropped. */
  async login(address: string, appPassword: string): Promise<void> {
    const password = appPassword.replace(/\s+/g, "");
    await this.run("LOGIN", `${quote(address.trim())} ${quote(password)}`, `${quote(address.trim())} ****`);
  }

  async list(): Promise<Mailbox[]> {
    const { untagged } = await this.run("LIST", `"" "*"`);
    const out: Mailbox[] = [];
    for (const r of untagged) {
      if (!/^\* LIST /i.test(r.text)) continue;
      const t = tokenize(r);
      // * LIST (flags) delimiter name
      const flags = Array.isArray(t[2]) ? t[2].filter((f): f is string => typeof f === "string") : [];
      const name = t[4] instanceof Uint8Array ? latin1(t[4]) : typeof t[4] === "string" ? t[4] : null;
      if (name != null) out.push({ name, flags });
    }
    return out;
  }

  /** All Mail, found by its \All marker: its name differs by account and language. */
  async findAllMail(): Promise<Mailbox | null> {
    const boxes = await this.list();
    return boxes.find((b) => b.flags.some((f) => f.toLowerCase() === "\\all")) ?? null;
  }

  /** Opens a mailbox read-only. Refuses to go on if the server doesn't confirm READ-ONLY. */
  async examine(name: string): Promise<OpenedMailbox> {
    const { untagged, text } = await this.run("EXAMINE", quote(name));
    if (!/\[READ-ONLY\]/i.test(text)) {
      throw new ImapError("The mail server didn't open the mailbox read-only, so Arth stopped.", "unsafe");
    }
    let uidValidity: string | null = null;
    let uidNext: number | null = null;
    let exists = 0;
    for (const r of untagged) {
      const v = /\[UIDVALIDITY (\d+)\]/i.exec(r.text);
      if (v) uidValidity = v[1];
      const n = /\[UIDNEXT (\d+)\]/i.exec(r.text);
      if (n) uidNext = Number(n[1]);
      const e = /^\* (\d+) EXISTS/i.exec(r.text);
      if (e) exists = Number(e[1]);
    }
    if (uidValidity == null) throw new ImapError("The mail server didn't say which mailbox version this is.", "protocol");
    return { uidValidity, uidNext, exists };
  }

  /** UIDs from `fromUid` up. "n:*" also returns the highest UID when it's below n, so that's dropped. */
  async uidsFrom(fromUid: number): Promise<number[]> {
    const start = Math.max(1, Math.floor(fromUid));
    const { untagged } = await this.run("UID SEARCH", `UID ${start}:*`);
    const uids: number[] = [];
    for (const r of untagged) {
      const m = /^\* SEARCH ?(.*)$/i.exec(r.text);
      if (!m) continue;
      for (const part of m[1].split(" ")) {
        const n = Number(part);
        if (Number.isInteger(n) && n >= start) uids.push(n);
      }
    }
    return uids.sort((a, b) => a - b);
  }

  /**
   * Header fields of the given emails, by UID. `fields` empty = the whole header block.
   * `structure` also asks for BODYSTRUCTURE, the list of parts, so only what's needed is downloaded.
   */
  async fetchHeaders(uids: number[], fields: readonly string[] = HEADER_FIELDS, structure = false): Promise<FetchedHeaders[]> {
    if (uids.length === 0) return [];
    const section = fields.length ? `HEADER.FIELDS (${fields.join(" ")})` : "HEADER";
    const items = `UID X-GM-MSGID INTERNALDATE${structure ? " BODYSTRUCTURE" : ""} BODY.PEEK[${section}]`;
    const { untagged } = await this.run("UID FETCH", `${uidSet(uids)} (${items})`);
    const out: FetchedHeaders[] = [];
    for (const r of untagged) {
      const byKey = fetchItems(r);
      if (!byKey) continue;
      const uid = Number(tokenText(byKey.get("UID")));
      if (!Number.isInteger(uid)) continue;
      out.push({
        uid,
        gmMsgId: tokenText(byKey.get("X-GM-MSGID")),
        internalDate: tokenText(byKey.get("INTERNALDATE")),
        header: tokenText(byKey.get("BODY")) ?? "",
        structure: byKey.get("BODYSTRUCTURE") ?? null,
      });
    }
    return out.sort((a, b) => a.uid - b.uid);
  }

  /** One part of one email, as raw bytes (still in its transfer encoding). BODY.PEEK: never marks it read. */
  async fetchPart(uid: number, part: string): Promise<Uint8Array | null> {
    if (!/^\d+(\.\d+)*$/.test(part)) throw new ImapError("Not a part number.", "unsafe");
    const { untagged } = await this.run("UID FETCH", `${Math.floor(uid)} (UID BODY.PEEK[${part}])`);
    for (const r of untagged) {
      const byKey = fetchItems(r);
      if (!byKey || Number(tokenText(byKey.get("UID"))) !== uid) continue;
      const body = byKey.get("BODY");
      if (body instanceof Uint8Array) return body;
      if (typeof body === "string") return body === "NIL" ? null : asciiBytesLoose(body);
    }
    return null;
  }

  /** UIDs of emails Gmail received on or after a day (YYYY-MM-DD). For a changed UIDVALIDITY (5.3). */
  async uidsSince(day: string): Promise<number[]> {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new ImapError("Not a date.", "unsafe");
    const { untagged } = await this.run("UID SEARCH", `X-GM-RAW ${quote(`after:${day.replace(/-/g, "/")}`)}`);
    return searchResults(untagged);
  }

  /** The UID of an email by Gmail's message id (text: it's a 64-bit number). */
  async uidOfGmMsgId(gmMsgId: string): Promise<number | null> {
    if (!/^\d{1,20}$/.test(gmMsgId)) throw new ImapError("Not a Gmail message id.", "unsafe");
    const { untagged } = await this.run("UID SEARCH", `X-GM-MSGID ${gmMsgId}`);
    return searchResults(untagged)[0] ?? null;
  }

  async noop(): Promise<void> {
    await this.run("NOOP");
  }

  /** Ends politely. Never throws: the connection is closed either way. */
  async logout(): Promise<void> {
    try {
      await this.run("LOGOUT");
    } catch {
      // The server may close before the tagged reply; that's fine.
    }
  }
}

/** "1,2,3,7" as ranges where it helps: "1:3,7". Keeps long fetches short. */
export function uidSet(uids: number[]): string {
  const sorted = Array.from(new Set(uids.map((u) => Math.floor(u)))).sort((a, b) => a - b);
  const parts: string[] = [];
  for (let i = 0; i < sorted.length; ) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++;
    parts.push(j > i ? `${sorted[i]}:${sorted[j]}` : String(sorted[i]));
    i = j + 1;
  }
  return parts.join(",");
}

function searchResults(untagged: RawResponse[]): number[] {
  const uids: number[] = [];
  for (const r of untagged) {
    const m = /^\* SEARCH ?(.*)$/i.exec(r.text);
    if (!m) continue;
    for (const part of m[1].split(" ")) {
      const n = Number(part);
      if (Number.isInteger(n) && n > 0) uids.push(n);
    }
  }
  return uids.sort((a, b) => a - b);
}

/** The name/value pairs of a "* n FETCH (...)" response, BODY[...] keyed as "BODY". */
function fetchItems(r: RawResponse): Map<string, Token> | null {
  if (!/^\* \d+ FETCH /i.test(r.text)) return null;
  const items = tokenize(r)[3];
  if (!Array.isArray(items)) return null;
  const byKey = new Map<string, Token>();
  for (let i = 0; i + 1 < items.length; i += 2) {
    const key = items[i];
    if (typeof key === "string") byKey.set(key.toUpperCase().startsWith("BODY[") ? "BODY" : key.toUpperCase(), items[i + 1]);
  }
  return byKey;
}

function asciiBytesLoose(text: string): Uint8Array {
  return Uint8Array.from(text, (c) => c.charCodeAt(0) & 0xff);
}
