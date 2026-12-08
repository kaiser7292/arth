/**
 * IMAP wire format: reading whole responses (with their {n} literals) from a byte stream, and
 * splitting them into tokens. Pure TypeScript, so all of it is tested without a phone.
 * docs/EMAIL_IMAP_PROPOSAL.md section 5.2.
 */

/** A response as received: its text with any {n} markers kept, and the literal bytes in order. */
export interface RawResponse {
  text: string;
  literals: Uint8Array[];
}

/** An atom or quoted string, a literal's bytes, or a parenthesised list. NIL stays the atom "NIL". */
export type Token = string | Uint8Array | Token[];

export class ImapError extends Error {
  constructor(
    message: string,
    /** auth: the server refused the address or password. closed: the connection ended. */
    readonly kind: "auth" | "server" | "closed" | "protocol" | "unsafe",
  ) {
    super(message);
    this.name = "ImapError";
  }
}

/** No single literal Arth asks for is near this; a bigger one means something is wrong. */
const MAX_LITERAL_BYTES = 20 * 1024 * 1024;

/** Bytes as one char per byte. IMAP's own syntax is ASCII; literal contents are decoded separately. */
export function latin1(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    s += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + 0x8000)));
  }
  return s;
}

/** UTF-8 text, with any invalid bytes replaced rather than failing. */
export function utf8Text(bytes: Uint8Array): string {
  return new TextDecoder("utf-8").decode(bytes);
}

/** A command line as bytes. Only printable ASCII: Arth never needs to send anything else. */
export function asciiBytes(text: string): Uint8Array {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c > 0x7e || (c < 0x20 && c !== 0x0d && c !== 0x0a)) {
      throw new ImapError("Only plain letters, digits and symbols can be sent to the mail server.", "unsafe");
    }
    out[i] = c;
  }
  return out;
}

/** An IMAP quoted string. Refuses line breaks, which would let a value start a new command. */
export function quote(value: string): string {
  if (/[\r\n]/.test(value)) throw new ImapError("A value sent to the mail server can't contain a line break.", "unsafe");
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/**
 * Reads one complete response at a time from a stream of chunks, however the chunks are cut.
 * The buffer grows by doubling and is read from an offset, so a 15 MB attachment arriving in
 * 64 KB chunks is copied a few times, not once per chunk.
 */
export class ResponseReader {
  private buf: Uint8Array = new Uint8Array(64 * 1024);
  private start = 0;
  private end = 0;
  private ended = false;
  /** Where the CRLF search stopped last time, so a long line isn't searched again from the start. */
  private scanned = 0;

  constructor(private readonly source: () => Promise<Uint8Array | null>) {}

  private get length(): number {
    return this.end - this.start;
  }

  private async fill(): Promise<void> {
    if (this.ended) throw new ImapError("The mail server closed the connection.", "closed");
    const chunk = await this.source();
    if (!chunk) {
      this.ended = true;
      throw new ImapError("The mail server closed the connection.", "closed");
    }
    if (this.end + chunk.length > this.buf.length) {
      const needed = this.length + chunk.length;
      if (needed > this.buf.length / 2 || this.start === 0) {
        let size = this.buf.length;
        while (size < needed * 2) size *= 2;
        const next = new Uint8Array(size);
        next.set(this.buf.subarray(this.start, this.end));
        this.buf = next;
      } else {
        this.buf.copyWithin(0, this.start, this.end);
      }
      this.scanned -= this.start;
      this.end -= this.start;
      this.start = 0;
    }
    this.buf.set(chunk, this.end);
    this.end += chunk.length;
  }

  private crlfAt(): number {
    for (let i = Math.max(this.start, this.scanned); i + 1 < this.end; i++) {
      if (this.buf[i] === 0x0d && this.buf[i + 1] === 0x0a) return i;
    }
    this.scanned = Math.max(this.start, this.end - 1);
    return -1;
  }

  private take(n: number): Uint8Array {
    const out = this.buf.slice(this.start, this.start + n);
    this.start += n;
    this.scanned = this.start;
    return out;
  }

  async next(): Promise<RawResponse> {
    let text = "";
    const literals: Uint8Array[] = [];
    for (;;) {
      let at = this.crlfAt();
      while (at < 0) {
        await this.fill();
        at = this.crlfAt();
      }
      const line = latin1(this.take(at - this.start));
      this.take(2);
      text += line;
      const m = /\{(\d+)\}$/.exec(line);
      if (!m) return { text, literals };
      const size = Number(m[1]);
      if (size > MAX_LITERAL_BYTES) throw new ImapError("The mail server sent something far larger than expected.", "protocol");
      while (this.length < size) await this.fill();
      literals.push(this.take(size));
    }
  }
}

/**
 * Splits a response into tokens. Square brackets belong to the atom around them, so
 * BODY[HEADER.FIELDS (FROM SUBJECT)] stays one token. {n} takes the next literal.
 */
export function tokenize(response: RawResponse): Token[] {
  const { text, literals } = response;
  let i = 0;
  let nextLiteral = 0;

  const quoted = (): string => {
    i++; // opening quote
    let out = "";
    while (i < text.length && text[i] !== '"') {
      if (text[i] === "\\" && i + 1 < text.length) i++;
      out += text[i++];
    }
    i++; // closing quote
    return out;
  };

  const atom = (): string => {
    const start = i;
    let depth = 0;
    while (i < text.length) {
      const c = text[i];
      if (c === "[") depth++;
      else if (c === "]") depth = Math.max(0, depth - 1);
      else if (depth === 0 && (c === " " || c === "(" || c === ")")) break;
      i++;
    }
    return text.slice(start, i);
  };

  const list = (closing: string | null): Token[] => {
    const out: Token[] = [];
    while (i < text.length) {
      const c = text[i];
      if (c === " ") {
        i++;
      } else if (closing && c === closing) {
        i++;
        return out;
      } else if (c === "(") {
        i++;
        out.push(list(")"));
      } else if (c === ")") {
        i++; // stray closer: ignore rather than loop
      } else if (c === '"') {
        out.push(quoted());
      } else if (c === "{") {
        const m = /^\{(\d+)\}/.exec(text.slice(i));
        if (m) {
          i += m[0].length;
          out.push(literals[nextLiteral++] ?? new Uint8Array(0));
        } else {
          out.push(atom());
        }
      } else {
        out.push(atom());
      }
    }
    return out;
  };

  return list(null);
}

/** A token as text: literals are decoded as UTF-8. */
export function tokenText(token: Token | undefined): string | null {
  if (token == null) return null;
  if (typeof token === "string") return token === "NIL" ? null : token;
  if (token instanceof Uint8Array) return utf8Text(token);
  return null;
}
