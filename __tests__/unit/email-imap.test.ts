import * as fs from "fs";
import * as path from "path";
import type { MailConnection } from "../../modules/arth-mail";
import { ALLOWED_COMMANDS, assertAllowedCommand, ImapSession } from "../../services/email/imap/client";
import { ImapError, quote, ResponseReader, tokenize } from "../../services/email/imap/protocol";
import { checkSender, decodeMimeWords, fromDomain, parseAuthResults, speaksFor } from "../../services/email/sender-check";
import { runImapSpike, spikeSummary } from "../../services/email/imap-spike";

/**
 * IMAP spike (docs/EMAIL_IMAP_PROPOSAL.md sections 5, 6.2, 17). Every email here is made up:
 * examplebank.co.in and friends are not real senders (feedback: no real messages in the repo).
 */

const enc = (s: string) => new TextEncoder().encode(s);
const CRLF = "\r\n";
const block = (...lines: string[]) => lines.join(CRLF) + CRLF + CRLF;

const SIGNED = block(
  "Authentication-Results: mx.google.com;",
  "       dkim=pass header.i=@alerts.examplebank.co.in header.s=sel1 header.b=AbCd;",
  "       spf=pass (google.com: domain of noreply@alerts.examplebank.co.in designates 192.0.2.1 as permitted sender) smtp.mailfrom=noreply@alerts.examplebank.co.in;",
  "       dmarc=pass (p=REJECT sp=REJECT dis=NONE) header.from=examplebank.co.in",
  "From: Example Bank <alerts@examplebank.co.in>",
  'To: "Test ₹ name" <someone@example.com>',
  "Subject: =?UTF-8?Q?Debit_alert_=E2=82=B9_test?=",
  "Date: Mon, 7 Dec 2026 10:00:00 +0530",
);

const FORWARDED = block(
  "Authentication-Results: mx.google.com;",
  "       dkim=fail header.i=@examplebank.co.in header.s=sel1 header.b=AbCd;",
  "       arc=pass (i=1 spf=pass spfdomain=examplebank.co.in dkim=pass dkdomain=examplebank.co.in dmarc=pass fromdomain=examplebank.co.in);",
  '       spf=pass (google.com: domain of owner+caf_=x@example.com designates 192.0.2.9 as permitted sender) smtp.mailfrom="owner+caf_=x@example.com";',
  "       dmarc=fail (p=REJECT sp=REJECT dis=NONE) header.from=examplebank.co.in",
  "ARC-Seal: i=1; a=rsa-sha256; t=1765000000; cv=none;",
  "        d=google.com; s=arc-20240605;",
  "        b=xyz",
  "ARC-Authentication-Results: i=1; mx.google.com;",
  "       dkim=pass header.i=@examplebank.co.in header.s=sel1 header.b=AbCd;",
  "       dmarc=pass (p=REJECT sp=REJECT dis=NONE) header.from=examplebank.co.in",
  "From: Example Bank <alerts@examplebank.co.in>",
  "Subject: Your statement",
);

const SPOOFED = block(
  "Authentication-Results: mx.google.com;",
  "       dkim=none (no signature);",
  "       spf=softfail smtp.mailfrom=evil.example",
  "From: Example Bank <alerts@examplebank.co.in>",
  "Authentication-Results: mx.google.com; dkim=pass header.d=examplebank.co.in",
  "Subject: Urgent",
);

describe("ResponseReader", () => {
  it("reads lines and literals however the bytes are cut", async () => {
    const body = "Subject: ₹ test\r\n";
    const wire = enc(`* 1 FETCH (UID 7 BODY[HEADER] {${enc(body).length}}\r\n${body})\r\nA1 OK done\r\n`);
    const chunks: Uint8Array[] = [];
    for (let i = 0; i < wire.length; i += 3) chunks.push(wire.slice(i, i + 3));
    const reader = new ResponseReader(async () => chunks.shift() ?? null);
    const first = await reader.next();
    expect(first.literals).toHaveLength(1);
    expect(new TextDecoder().decode(first.literals[0])).toBe(body);
    expect((await reader.next()).text).toBe("A1 OK done");
    await expect(reader.next()).rejects.toMatchObject({ kind: "closed" });
  });
});

describe("tokenize", () => {
  it("keeps BODY[...] as one token and takes literals in order", () => {
    const t = tokenize({
      text: '* 3 FETCH (X-GM-MSGID 18446744073709551615 UID 42 INTERNALDATE "07-Dec-2026 10:00:00 +0530" BODY[HEADER.FIELDS (FROM SUBJECT)] {5})',
      literals: [enc("hello")],
    });
    const items = t[3] as unknown[];
    expect(items).toContain("BODY[HEADER.FIELDS (FROM SUBJECT)]");
    expect(items[1]).toBe("18446744073709551615");
    expect(items[5]).toBe("07-Dec-2026 10:00:00 +0530");
    expect(new TextDecoder().decode(items[7] as Uint8Array)).toBe("hello");
  });
});

describe("quote", () => {
  it("escapes and refuses line breaks", () => {
    expect(quote('a"b\\c')).toBe('"a\\"b\\\\c"');
    expect(() => quote("a\r\nA9 STORE")).toThrow(ImapError);
  });
});

// ─── A fake Gmail ───

interface FakeMessage {
  uid: number;
  msgid: string;
  header: string;
}

function fakeGmail(opts: { password: string; messages: FakeMessage[]; readOnly?: boolean }) {
  const out: Uint8Array[] = [];
  const sent: string[] = [];
  let pending = "";
  const push = (s: string | Uint8Array) => {
    const b = typeof s === "string" ? enc(s) : s;
    for (let i = 0; i < b.length; i += 5) out.push(b.slice(i, i + 5));
  };
  push("* OK Gimap ready for requests" + CRLF);

  const handle = (line: string) => {
    const space = line.indexOf(" ");
    const tag = line.slice(0, space);
    const cmd = line.slice(space + 1);
    if (cmd === "CAPABILITY") {
      push(`* CAPABILITY IMAP4rev1 UNSELECT IDLE NAMESPACE X-GM-EXT-1 UIDPLUS${CRLF}${tag} OK Thats all${CRLF}`);
    } else if (cmd.startsWith("LOGIN ")) {
      const m = /^LOGIN "(.*)" "(.*)"$/.exec(cmd);
      push(m && m[2] === opts.password ? `${tag} OK user authenticated (Success)${CRLF}` : `${tag} NO [AUTHENTICATIONFAILED] Invalid credentials (Failure)${CRLF}`);
    } else if (cmd.startsWith("LIST ")) {
      push(`* LIST (\\HasNoChildren) "/" "INBOX"${CRLF}* LIST (\\HasChildren \\Noselect) "/" "[Gmail]"${CRLF}* LIST (\\All \\HasNoChildren) "/" "[Gmail]/All Mail"${CRLF}* LIST (\\HasNoChildren \\Trash) "/" "[Gmail]/Bin"${CRLF}${tag} OK Success${CRLF}`);
    } else if (cmd.startsWith("EXAMINE ")) {
      const max = Math.max(...opts.messages.map((m) => m.uid));
      push(
        `* FLAGS (\\Answered \\Flagged \\Draft \\Deleted \\Seen)${CRLF}* OK [UIDVALIDITY 11] UIDs valid.${CRLF}* ${opts.messages.length} EXISTS${CRLF}* OK [UIDNEXT ${max + 1}] Predicted next UID.${CRLF}` +
          `${tag} OK ${opts.readOnly === false ? "[READ-WRITE]" : "[READ-ONLY]"} [Gmail]/All Mail selected. (Success)${CRLF}`,
      );
    } else if (cmd.startsWith("UID SEARCH UID ")) {
      const from = Number(/UID (\d+):\*/.exec(cmd)![1]);
      let uids = opts.messages.map((m) => m.uid).filter((u) => u >= from);
      if (uids.length === 0) uids = [Math.max(...opts.messages.map((m) => m.uid))]; // n:* quirk
      push(`* SEARCH ${uids.join(" ")}${CRLF}${tag} OK SEARCH completed (Success)${CRLF}`);
    } else if (cmd.startsWith("UID FETCH ")) {
      const uids = /^UID FETCH ([\d,:]+) /
        .exec(cmd)![1]
        .split(",")
        .flatMap((r) => {
          const [a, b] = r.split(":").map(Number);
          return b ? Array.from({ length: b - a + 1 }, (_, k) => a + k) : [a];
        });
      const section = /BODY\.PEEK\[([^\]]+)\]/.exec(cmd)![1];
      opts.messages.forEach((m, i) => {
        if (!uids.includes(m.uid)) return;
        const bytes = enc(m.header);
        push(`* ${i + 1} FETCH (X-GM-MSGID ${m.msgid} UID ${m.uid} INTERNALDATE "07-Dec-2026 10:00:00 +0530" BODY[${section}] {${bytes.length}}${CRLF}`);
        push(bytes);
        push(`)${CRLF}`);
      });
      push(`${tag} OK Success${CRLF}`);
    } else if (cmd === "LOGOUT") {
      push(`* BYE LOGOUT Requested${CRLF}${tag} OK 73 good day (Success)${CRLF}`);
    } else {
      push(`${tag} BAD Unknown command${CRLF}`);
    }
  };

  const connection: MailConnection = {
    protocol: "TLSv1.3",
    cipher: "TLS_AES_128_GCM_SHA256",
    write: async (bytes) => {
      pending += new TextDecoder().decode(bytes);
      let i: number;
      while ((i = pending.indexOf(CRLF)) >= 0) {
        const line = pending.slice(0, i);
        pending = pending.slice(i + 2);
        sent.push(line);
        handle(line);
      }
    },
    read: async () => out.shift() ?? null,
    close: async () => undefined,
  };
  return { connection, sent };
}

const notAllowed = Object.assign(new Error("Arth doesn't connect to imap.example.com:993."), { code: "ERR_MAIL_SERVER_NOT_ALLOWED" });

const MESSAGES: FakeMessage[] = [
  { uid: 101, msgid: "1846000000000000001", header: SPOOFED },
  { uid: 102, msgid: "1846000000000000002", header: FORWARDED },
  { uid: 105, msgid: "18446744073709551615", header: SIGNED },
];

describe("ImapSession", () => {
  it("never shows the password in its log, and drops the spaces Google shows in it", async () => {
    const { connection, sent } = fakeGmail({ password: "abcdefghijklmnop", messages: MESSAGES });
    const s = new ImapSession(connection);
    await s.greeting();
    await s.login("me@example.com", "abcd efgh ijkl mnop");
    expect(s.log.join("\n")).not.toContain("abcdefghijklmnop");
    expect(s.log.join("\n")).toContain("****");
    expect(sent[0]).toBe('A1 LOGIN "me@example.com" "abcdefghijklmnop"');
  });

  it("reports a refused password as an auth error", async () => {
    const { connection } = fakeGmail({ password: "right", messages: MESSAGES });
    const s = new ImapSession(connection);
    await s.greeting();
    await expect(s.login("me@example.com", "wrong")).rejects.toMatchObject({ kind: "auth" });
  });

  it("finds All Mail by its \\All marker and stops if it doesn't open read-only", async () => {
    const { connection } = fakeGmail({ password: "p", messages: MESSAGES, readOnly: false });
    const s = new ImapSession(connection);
    await s.greeting();
    const box = await s.findAllMail();
    expect(box?.name).toBe("[Gmail]/All Mail");
    await expect(s.examine(box!.name)).rejects.toMatchObject({ kind: "unsafe" });
  });

  it("drops the highest UID that n:* returns when nothing is newer", async () => {
    const { connection } = fakeGmail({ password: "p", messages: MESSAGES });
    const s = new ImapSession(connection);
    await s.greeting();
    expect(await s.uidsFrom(200)).toEqual([]);
    expect(await s.uidsFrom(102)).toEqual([102, 105]);
  });

  it("keeps Gmail's 64-bit id exact, as text", async () => {
    const { connection } = fakeGmail({ password: "p", messages: MESSAGES });
    const s = new ImapSession(connection);
    await s.greeting();
    const [f] = await s.fetchHeaders([105]);
    expect(f.gmMsgId).toBe("18446744073709551615");
    expect(f.header).toContain("₹");
  });
});

describe("read-only guard", () => {
  it("allows only commands that read", () => {
    expect([...ALLOWED_COMMANDS].sort()).toEqual(["CAPABILITY", "EXAMINE", "LIST", "LOGIN", "LOGOUT", "NOOP", "UID FETCH", "UID SEARCH"]);
    for (const c of ["STORE", "COPY", "MOVE", "EXPUNGE", "APPEND", "DELETE", "SELECT", "UID STORE", "UID MOVE", "UID EXPUNGE"]) {
      expect(() => assertAllowedCommand(c)).toThrow(ImapError);
    }
  });

  it("has no command that changes mail anywhere in the email code", () => {
    const roots = ["services/email", "modules/arth-mail"].map((p) => path.join(__dirname, "..", "..", p));
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) walk(full);
        else if (/\.(ts|tsx|kt)$/.test(e.name)) files.push(full);
      }
    };
    roots.forEach(walk);
    expect(files.length).toBeGreaterThan(3);
    for (const f of files) {
      const code = fs.readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
      // SELECT and DELETE are SQL words too: files that use the database are checked for the
      // IMAP-only words. Commands go out only through ImapSession, which checks each one at run time.
      const usesSql = /getDatabase|SQLiteDatabase/.test(code);
      const words = usesSql
        ? /["'`](UID )?(STORE|COPY|MOVE|EXPUNGE|APPEND)\b/g
        : /["'`](UID )?(STORE|COPY|MOVE|EXPUNGE|APPEND|DELETE|SELECT)\b/g;
      expect({ file: path.basename(f), found: code.match(words) }).toEqual({ file: path.basename(f), found: null });
      expect({ file: path.basename(f), found: /BODY\[(?!HEADER|\$)/.test(code) && /FETCH[^\n]*BODY\[/.test(code) }).toEqual({ file: path.basename(f), found: false });
    }
  });
});

describe("checkSender", () => {
  it("accepts a signature from the sender's own organisation", () => {
    const f = checkSender(SIGNED);
    expect(f.verdict).toBe("signed");
    expect(f.dkim).toEqual([{ domain: "alerts.examplebank.co.in", result: "pass" }]);
    expect(f.fromDomain).toBe("examplebank.co.in");
  });

  it("ignores a fake Authentication-Results lower down", () => {
    const f = checkSender(SPOOFED);
    expect(f.verdict).toBe("not_confirmed");
    expect(f.dkim).toEqual([{ domain: null, result: "none" }]);
  });

  it("accepts a forwarded email only through Google's ARC seal", () => {
    const f = checkSender(FORWARDED);
    expect(f.verdict).toBe("signed_before_forwarding");
    expect(f.arcConfirmedBy).toMatchObject({ instance: 1, sealedBy: "google.com", cv: "none", recordedBy: "mx.google.com" });

    const otherSeal = FORWARDED.replace("d=google.com", "d=forwarder.example");
    expect(checkSender(otherSeal).verdict).toBe("not_confirmed");
    expect(checkSender(otherSeal).why).toContain("forwarder.example");
  });

  it("finds the forwarding Gmail's seal when the receiving inbox sealed it too", () => {
    const receivingSeal = FORWARDED.replace(
      "ARC-Seal: i=1;",
      [
        "ARC-Seal: i=2; a=rsa-sha256; t=1765000100; cv=pass; d=google.com; s=arc-20240605; b=uvw",
        "ARC-Authentication-Results: i=2; mx.google.com;",
        "       dkim=fail header.i=@examplebank.co.in header.s=sel1;",
        "       arc=pass (i=1)",
        "ARC-Seal: i=1;",
      ].join(CRLF),
    );
    const f = checkSender(receivingSeal);
    expect(f.arcSets.map((s) => s.instance)).toEqual([2, 1]);
    expect(f.verdict).toBe("signed_before_forwarding");
    expect(f.arcConfirmedBy?.instance).toBe(1);
  });

  it("never accepts ARC unless Google's topmost header says arc=pass", () => {
    expect(checkSender(FORWARDED.replace("arc=pass (i=1", "arc=fail (i=1")).verdict).toBe("not_confirmed");
  });

  it("doesn't let one bank.in bank sign for another", () => {
    const sibling = SIGNED.replace("header.i=@alerts.examplebank.co.in", "header.i=@otherbank.bank.in").replace("alerts@examplebank.co.in", "alerts@examplebank.bank.in");
    expect(checkSender(sibling).verdict).toBe("not_confirmed");
  });

  it("trusts nothing when the topmost header isn't Google's", () => {
    const f = checkSender(SIGNED.replace("Authentication-Results: mx.google.com;", "Authentication-Results: mail.evil.example;"));
    expect(f.verdict).toBe("not_confirmed");
    expect(f.topAuthBy).toBe("mail.evil.example");
    expect(f.dkim).toEqual([]);
  });

  it("refuses a valid signature from another domain", () => {
    const f = checkSender(SIGNED.replace(/alerts\.examplebank\.co\.in header\.s/, "lookalike.example header.s"));
    expect(f.verdict).toBe("not_confirmed");
    expect(f.why).toContain("different domain");
  });
});

describe("header helpers", () => {
  it("parses results with comments and quoted values", () => {
    const r = parseAuthResults('mx.google.com; spf=pass (google.com: domain of a@b.example) smtp.mailfrom="a@b.example"; dkim=pass header.d=b.example');
    expect(r.authservId).toBe("mx.google.com");
    expect(r.results.map((x) => [x.method, x.result])).toEqual([
      ["spf", "pass"],
      ["dkim", "pass"],
    ]);
    expect(r.results[0].props["smtp.mailfrom"]).toBe("a@b.example");
  });

  it("finds organisations and sender domains", () => {
    expect(speaksFor("alerts.examplebank.co.in", "examplebank.co.in")).toBe(true);
    expect(speaksFor("examplebank.co.in", "alerts.examplebank.co.in")).toBe(true);
    expect(speaksFor("otherbank.bank.in", "examplebank.bank.in")).toBe(false);
    expect(speaksFor("notexamplebank.co.in", "examplebank.co.in")).toBe(false);
    expect(fromDomain('"Bank, Alerts" <Alerts@ExampleBank.co.in>')).toBe("examplebank.co.in");
    expect(fromDomain("alerts@examplebank.com (Example)")).toBe("examplebank.com");
  });

  it("decodes encoded subjects", () => {
    expect(decodeMimeWords("=?UTF-8?Q?Debit_alert_=E2=82=B9_test?=")).toBe("Debit alert ₹ test");
    expect(decodeMimeWords("=?utf-8?B?U3RhdGVtZW50?= =?utf-8?B?IHJlYWR5?=")).toBe("Statement ready");
  });
});

describe("runImapSpike", () => {
  it("runs every check against a fake Gmail and reports without personal details", async () => {
    const { connection, sent } = fakeGmail({ password: "abcdefghijklmnop", messages: MESSAGES });
    const report = await runImapSpike({
      address: "me@example.com",
      appPassword: "abcd efgh ijkl mnop",
      count: 20,
      connect: async (host) => {
        if (host !== "imap.gmail.com") throw notAllowed;
        return connection;
      },
    });
    expect(report.steps.map((s) => [s.name, s.ok])).toEqual([
      ["Refuses unlisted servers", true],
      ["Encrypted connection", true],
      ["It's Gmail", true],
      ["Signed in with the app password", true],
      ["Found All Mail", true],
      ["Opened read-only", true],
      ["Read by UID", true],
      ["Sender checks", true],
      ["Header order kept", true],
    ]);
    expect(report.emails.map((e) => e.facts.verdict)).toEqual(["signed", "signed_before_forwarding", "not_confirmed"]);
    expect(report.emails[0].subject).toBe("Debit alert ₹ test");
    expect(sent.every((l) => /^A\d+ (CAPABILITY|LOGIN|LIST|EXAMINE|UID SEARCH|UID FETCH|NOOP|LOGOUT)\b/.test(l))).toBe(true);

    const summary = spikeSummary(report);
    expect(summary).not.toContain("me@example.com");
    expect(summary).not.toContain("abcdefghijklmnop");
    expect(summary).not.toContain("Debit alert");
    expect(summary).not.toContain("18446744073709551615");
    expect(summary).toContain("examplebank.co.in | mx.google.com | pass:alerts.examplebank.co.in");
    expect(summary).toContain("i=1 google.com cv=none: pass:examplebank.co.in by mx.google.com");
  });

  it("stops at sign-in when the password is refused", async () => {
    const { connection } = fakeGmail({ password: "right", messages: MESSAGES });
    const report = await runImapSpike({
      address: "me@example.com",
      appPassword: "wrong",
      count: 5,
      connect: async (host) => {
        if (host !== "imap.gmail.com") throw notAllowed;
        return connection;
      },
    });
    const last = report.steps[report.steps.length - 1];
    expect(last.name).toBe("Signed in with the app password");
    expect(last.ok).toBe(false);
    expect(report.emails).toEqual([]);
  });
});
