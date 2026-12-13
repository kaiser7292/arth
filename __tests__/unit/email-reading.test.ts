/**
 * Email reading, the pure parts: MIME structure and decoding, who an email is from and whether
 * Google vouches for it, what kind of email it is, reading an alert, and the file checks.
 * Every address, digit, amount and reference here is made up.
 */
import { classifyEmail, MAX_ATTACHMENT_BYTES } from "../../services/email/classify";
import { parseInternalDate } from "../../services/email/email-check";
import { uidSet } from "../../services/email/imap/client";
import { asciiBytes, tokenize } from "../../services/email/imap/protocol";
import {
  addresseeOf,
  base64Decode,
  htmlToText,
  listParts,
  type MimePart,
  partText,
  quotedPrintableDecode,
  statementFileKind,
  textPart,
} from "../../services/email/mime";
import { alertParagraph, normaliseReference, readAlert } from "../../services/email/alerts/read-alert";
import { gmailFilters, judgeSender, orgForDomain } from "../../services/email/senders";
import { refuseFile, zipUnpackedSize } from "../../services/email/statements";

jest.mock("react-native-mmkv", () => ({
  MMKV: jest.fn().mockImplementation(() => ({
    getBoolean: () => undefined,
    getNumber: () => undefined,
    getString: () => undefined,
    set: () => {},
    delete: () => {},
    getAllKeys: () => [],
    addOnValueChangedListener: () => ({ remove: () => {} }),
  })),
}));

const CRLF = "\r\n";
const block = (...lines: string[]) => lines.join(CRLF) + CRLF + CRLF;
const bytes = (s: string) => new TextEncoder().encode(s);

function structure(text: string) {
  const tokens = tokenize({ text: `* 1 FETCH (BODYSTRUCTURE ${text})`, literals: [] });
  const list = tokens[3] as unknown[];
  return list[1] as never;
}

describe("listParts", () => {
  it("numbers the parts of a nested multipart with an attachment", () => {
    const parts = listParts(
      structure(
        '((("text" "plain" ("charset" "utf-8") NIL NIL "quoted-printable" 120 4 NIL NIL NIL NIL)' +
          '("text" "html" ("charset" "utf-8") NIL NIL "base64" 900 12 NIL NIL NIL NIL) "alternative" ("boundary" "b2") NIL NIL NIL)' +
          '("application" "pdf" ("name" "Statement.pdf") NIL NIL "base64" 52000 NIL ("attachment" ("filename" "Statement_Dec.pdf")) NIL NIL)' +
          ' "mixed" ("boundary" "b1") NIL NIL NIL)',
      ),
    );
    expect(parts.map((p) => [p.part, p.type, p.encoding, p.disposition, p.filename])).toEqual([
      ["1.1", "text/plain", "quoted-printable", null, null],
      ["1.2", "text/html", "base64", null, null],
      ["2", "application/pdf", "base64", "attachment", "Statement_Dec.pdf"],
    ]);
    expect(parts[2].size).toBe(52000);
    expect(statementFileKind(parts[2])).toBe("pdf");
    expect(textPart(parts)?.part).toBe("1.1");
  });

  it("calls a single-part email part 1", () => {
    const parts = listParts(structure('("text" "html" ("charset" "iso-8859-1") NIL NIL "7bit" 300 10 NIL NIL NIL NIL)'));
    expect(parts).toHaveLength(1);
    expect(parts[0]).toMatchObject({ part: "1", type: "text/html", charset: "iso-8859-1" });
  });

  it("knows spreadsheets by name when the type is generic", () => {
    const p: MimePart = { part: "2", type: "application/octet-stream", charset: null, encoding: "base64", size: 10, disposition: "attachment", filename: "stmt.XLSX" };
    expect(statementFileKind(p)).toBe("xlsx");
    expect(statementFileKind({ ...p, filename: "stmt.xls" })).toBe("xls");
    expect(statementFileKind({ ...p, filename: "logo.png" })).toBeNull();
  });
});

describe("decoding", () => {
  it("base64 across line breaks", () => {
    expect(new TextDecoder().decode(base64Decode("SGVsbG8s\r\nIHdvcmxk\r\nIQ=="))).toBe("Hello, world!");
  });

  it("quoted-printable with soft breaks and UTF-8", () => {
    expect(new TextDecoder().decode(quotedPrintableDecode(bytes("Amount =E2=82=B9 5=\r\n00 debited")))).toBe("Amount ₹ 500 debited");
  });

  it("drops hidden text and keeps table cells apart", () => {
    const html =
      '<html><head><style>p{color:red}</style></head><body>' +
      '<div style="display:none">Hidden preheader 99999</div>' +
      '<span hidden>also hidden</span>' +
      "<table><tr><td>Amount</td><td>Rs 1,250.00</td></tr></table>" +
      "<p>Thanks&nbsp;&amp; regards</p></body></html>";
    const text = htmlToText(html);
    expect(text).not.toContain("99999");
    expect(text).not.toContain("also hidden");
    expect(text).not.toContain("color:red");
    expect(text).toContain("Amount Rs 1,250.00");
    expect(text).toContain("Thanks & regards");
  });

  it("keeps text whose attributes only mention the word hidden, and drops zero-size text", () => {
    const html =
      '<div title="details hidden below">Rs 500.00 spent at DEMO STORE</div>' +
      '<span style="font-size:0">tracking 12345</span>' +
      '<td style="font-size:0px"><span style="font-size:14px">Card XX1111</span></td>';
    const text = htmlToText(html);
    expect(text).toContain("Rs 500.00 spent at DEMO STORE");
    expect(text).not.toContain("12345");
    expect(text).toContain("Card XX1111");
  });

  it("reads a part through its transfer encoding and charset", () => {
    const part: MimePart = { part: "1", type: "text/html", charset: "utf-8", encoding: "base64", size: 0, disposition: null, filename: null };
    const encoded = Buffer.from("<p>Debited&nbsp;₹10</p>").toString("base64");
    expect(partText(bytes(encoded), part)).toBe("Debited ₹10");
  });
});

const signedBy = (from: string, signer: string) =>
  block(
    "Authentication-Results: mx.google.com;",
    `       dkim=pass header.i=@${signer} header.s=sel1 header.b=AbCd;`,
    `       dmarc=pass (p=REJECT sp=REJECT dis=NONE) header.from=${from.split("@")[1]}`,
    `From: Bank <${from}>`,
    "Subject: Transaction alert",
  );

describe("senders", () => {
  it("matches a domain or its listed parent, never a bare suffix", () => {
    expect(orgForDomain("alerts.hdfcbank.net")?.id).toBe("hdfc");
    expect(orgForDomain("ICICIBANK.COM.")?.id).toBe("icici");
    expect(orgForDomain("bank.in")).toBeNull();
    expect(orgForDomain("fakehdfc.bank.in")).toBeNull();
    expect(orgForDomain("hdfcbank.net.example.com")).toBeNull();
  });

  it("trusts a Google-checked signature from the sender's own organisation", () => {
    expect(judgeSender(signedBy("alerts@hdfcbank.net", "mailer.hdfcbank.com")).genuine).toBe("pass");
  });

  it("refuses a signature from someone else, or a check not written by Google", () => {
    const other = judgeSender(signedBy("alerts@hdfcbank.net", "mailer.example.com"));
    expect(other.genuine).toBe("fail");
    expect(other.why).toContain("mailer.example.com");
    const notGoogle = judgeSender(signedBy("alerts@hdfcbank.net", "hdfcbank.net").replace("mx.google.com", "mx.example.com"));
    expect(notGoogle.genuine).toBe("fail");
  });

  it("leaves unknown senders alone", () => {
    const v = judgeSender(signedBy("news@example.com", "example.com"));
    expect(v.org).toBeNull();
    expect(v.genuine).toBe("fail");
  });

  it("builds Gmail filters that fit Gmail's limit and cover every domain", () => {
    const filters = gmailFilters(1400);
    expect(filters.length).toBeGreaterThan(1);
    for (const f of filters) expect(f.query.length).toBeLessThanOrEqual(1400);
    const all = filters.map((f) => f.query).join(" ");
    expect(all).toContain("hdfcbank.net");
    expect(all).toContain("cdslindia.com");
  });
});

describe("classifyEmail", () => {
  const hdfc = orgForDomain("hdfcbank.net");
  const cdsl = orgForDomain("cdslindia.com");
  const pdf: MimePart = { part: "2", type: "application/pdf", charset: null, encoding: "base64", size: 40_000, disposition: "attachment", filename: "a.pdf" };

  it("sorts bank emails", () => {
    expect(classifyEmail(hdfc, "Alert : Update on your HDFC Bank Credit Card", []).kind).toBe("alert");
    expect(classifyEmail(hdfc, "Your account statement for November", [pdf])).toMatchObject({ kind: "statement", file: pdf });
    expect(classifyEmail(hdfc, "Your e-statement is ready", []).kind).toBe("link_only");
    // A broker's statement isn't an account statement: set aside, never offered against a bank.
    const broker = { id: "broker:demo.com", name: "demo.com", kind: "broker", bank: "demo.com", domains: ["demo.com"] } as never;
    expect(classifyEmail(broker, "Daily Equity Margin Statement for AB1234", [pdf])).toMatchObject({ kind: "other", file: null });
    expect(classifyEmail(hdfc, "Credit card bill: payment due on 12 Dec", []).kind).toBe("bill");
    expect(classifyEmail(hdfc, "OTP for your transaction", []).kind).toBe("other");
    expect(classifyEmail(hdfc, "Exclusive festive offer just for you", []).kind).toBe("other");
  });

  it("knows a CAS and refuses an oversized file", () => {
    expect(classifyEmail(cdsl, "Consolidated Account Statement - Nov 2026", [pdf]).kind).toBe("cas");
    const big = { ...pdf, size: MAX_ATTACHMENT_BYTES + 1 };
    expect(classifyEmail(hdfc, "Your account statement", [big]).kind).toBe("other");
  });

  it("leaves unknown senders as other", () => {
    expect(classifyEmail(null, "Debit alert", []).kind).toBe("other");
  });
});

describe("readAlert", () => {
  const alert = [
    "Dear Customer,",
    "Rs 1,234.00 spent on ICICI Bank Card XX4321 on 05-Dec-26 at DEMO STORE. Avl Lmt: Rs 50,000.00.",
    "If you have not done this transaction, call us.",
    "This is a system generated email.",
  ].join("\n");

  it("reads amount, card, date and merchant from the transaction lines only", () => {
    const r = readAlert(alert, null);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.reading).toMatchObject({ amount: 1234, direction: "debit", accountLast4: "4321", date: "2026-12-05", reader: "pattern" });
    expect(r.reading.merchant).toMatch(/DEMO STORE/);
    expect(r.reading.paragraph).not.toMatch(/system generated/i);
  });

  it("says why when there's nothing to read", () => {
    expect(readAlert("Your monthly newsletter is here.", null)).toEqual({ ok: false, reason: expect.stringContaining("No amount") });
  });

  it("finds the transaction when amount and words sit in separate cells", () => {
    expect(alertParagraph("Transaction alert\nAmount\nRs 200.00\nDebited from a/c XX1111")).toContain("Rs 200.00");
  });

  it("tidies references", () => {
    expect(normaliseReference(" ab 1234 5678 ")).toBe("AB12345678");
    expect(normaliseReference("")).toBeNull();
  });
});

describe("small helpers", () => {
  it("parses INTERNALDATE with its zone", () => {
    expect(parseInternalDate("08-Dec-2026 10:22:33 +0530")).toBe(Date.UTC(2026, 11, 8, 4, 52, 33));
    expect(parseInternalDate(" 8-Jan-2027 00:00:00 -0100")).toBe(Date.UTC(2027, 0, 8, 1, 0, 0));
    expect(parseInternalDate("garbage")).toBeNull();
    expect(parseInternalDate(null)).toBeNull();
  });

  it("writes UID sets as ranges", () => {
    expect(uidSet([7, 1, 3, 2, 2, 9, 10])).toBe("1:3,7,9:10");
    expect(uidSet([5])).toBe("5");
  });

  it("keeps Gmail ids above 2^53 exact as text", () => {
    const tokens = tokenize({ text: "* 1 FETCH (X-GM-MSGID 18446744073709551000 UID 5)", literals: [] });
    expect((tokens[3] as string[])[1]).toBe("18446744073709551000");
    expect(asciiBytes("UID 5").length).toBe(5);
  });
});

/** A minimal ZIP: one central-directory entry claiming `size` unpacked bytes, then the end record. */
function zipClaiming(size: number): Uint8Array {
  const cd = new Uint8Array(46 + 1);
  cd.set([0x50, 0x4b, 0x01, 0x02]);
  new DataView(cd.buffer).setUint32(24, size, true);
  new DataView(cd.buffer).setUint16(28, 1, true);
  const head = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]);
  const eocd = new Uint8Array(22);
  eocd.set([0x50, 0x4b, 0x05, 0x06]);
  const dv = new DataView(eocd.buffer);
  dv.setUint16(10, 1, true);
  dv.setUint32(12, cd.length, true);
  dv.setUint32(16, head.length, true);
  const out = new Uint8Array(head.length + cd.length + eocd.length);
  out.set(head);
  out.set(cd, head.length);
  out.set(eocd, head.length + cd.length);
  return out;
}

describe("file checks", () => {
  it("wants a real PDF", () => {
    expect(refuseFile(bytes("%PDF-1.7\n..."), "pdf")).toBeNull();
    expect(refuseFile(bytes("<html>not a pdf</html>"), "pdf")).toMatch(/isn't one/);
  });

  it("sums a ZIP's unpacked size and refuses a zip bomb", () => {
    expect(zipUnpackedSize(zipClaiming(1000))).toBe(1000);
    expect(zipUnpackedSize(bytes("not a zip at all, plainly"))).toBeNull();
    expect(refuseFile(zipClaiming(1000), "xlsx")).toBeNull();
    expect(refuseFile(zipClaiming(2_000_000_000), "xlsx")).toMatch(/unpacks/);
  });

  it("accepts old XLS and the HTML some banks name .xls", () => {
    expect(refuseFile(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0, 0]), "xls")).toBeNull();
    expect(refuseFile(bytes("<table><tr><td>1</td></tr></table>"), "xls")).toBeNull();
    expect(refuseFile(bytes("plain words"), "xls")).toMatch(/isn't one/);
  });
});

// A statement no saved password opens may be a family member's: the greeting says whose it is.
describe("addresseeOf", () => {
  it("reads the name the email greets", () => {
    expect(addresseeOf("Dear Mr. RAVI KUMAR,\nYour account(s) details are available")).toBe("Mr. RAVI KUMAR");
    expect(addresseeOf("To view your statement Click Here Hi ASHA RAO, Doesn't it feel great")).toBe("ASHA RAO");
    expect(addresseeOf("DEAR Mrs ANITA SHAH:\nPlease find attached")).toBe("Mrs ANITA SHAH");
  });
  it("gives nothing for a greeting that names no one", () => {
    expect(addresseeOf("Dear Customer, Please find enclosed your credit card statement")).toBeNull();
    expect(addresseeOf("Dear Valued Customer,\nThank you")).toBeNull();
    expect(addresseeOf("Dear Sir/Madam, your statement")).toBeNull();
    expect(addresseeOf("Dear Valued Cardmember,\nYour statement")).toBeNull();
    expect(addresseeOf("Dear Account Holder, please find")).toBeNull();
    expect(addresseeOf("Hi there, your statement is ready")).toBeNull();
    expect(addresseeOf("Please find your statement attached.")).toBeNull();
  });
});
