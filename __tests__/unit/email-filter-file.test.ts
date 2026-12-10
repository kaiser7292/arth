import * as fs from "fs";
import * as path from "path";
import { buildGmailFilterXml, fileFilterGroups, FILE_FILTER_MAX_CHARS, isForwardAddress } from "@/services/email/filter-file";
import { gmailFilters, orgForDomain } from "@/services/email/senders";

jest.mock("expo-file-system", () => ({ File: jest.fn(), Paths: {} }));
jest.mock("@/services/share-file", () => ({ shareFile: jest.fn() }));

/**
 * The Gmail filters file. Sender domains below are the companies' own sending domains, as seen in
 * a real set of Gmail filters (no personal addresses).
 */

const DOCS_JSON = path.join(__dirname, "../../docs/gmail-filters.json");

/** Institutional sending domains from real Gmail filters for bank, card and investment mail. */
const REAL_SENDER_DOMAINS = [
  "axisbank.com", "axis.bank.in", "services.pluxee.in", "dcbbank.com", "dcb.bank.in", "hdfcbank.net", "mycardshdfcbank.co", "hdfcbank.bank.in",
  "idfcfirstbank.com", "idfcfirst.bank.in", "emailer.idfcfirst.bank.in", "kotak.com", "mail.kotak.in", "mail.kotakalert.bank.in",
  "kotak.bank.in", "getonecard.app", "paytm.com", "rblbank.com", "icicibank.com", "custcomm.icicibank.com", "icici.bank.in",
  "alerts.sbi.co.in", "alerts.sbi.bank.in", "communications.sbi.co.in", "sbimf.com", "amazonpay.in", "tataaig.com",
  "bigshareonline.com", "kfintech.com", "cdslindia.co.in", "cdslindia.com", "cdslstatement.com", "nsdl.com", "camsonline.com",
  "angeltrade.in", "angelone.in", "angelbroking.com", "angelbroking.in", "angel-broking.co.in", "groww.in",
  "miraeassetmf.co.in", "ppfas.com", "motilaloswal.com", "axismf.com", "dspim.com", "nse.co.in", "bseindia.in", "bseindia.com",
  "reportsmailer.zerodha.net", "qmailer.zerodha.net", "alertsmailer.zerodha.net", "mailer.zerodha.net", "mailer.zerodha.com",
];

/** Does a Gmail from: term cover this domain? Gmail matches the domain or any subdomain of it. */
function covered(domain: string, terms: string[]): boolean {
  return terms.some((t) => domain === t || domain.endsWith(`.${t}`));
}

/** Reads the file the way an XML parser would for this shape, and fails on anything unescaped. */
function parse(xml: string) {
  expect(xml.startsWith("<?xml version='1.0' encoding='UTF-8'?>\n<feed xmlns='http://www.w3.org/2005/Atom' xmlns:apps='http://schemas.google.com/apps/2006'>")).toBe(true);
  expect(xml.trimEnd().endsWith("</feed>")).toBe(true);
  const unescape = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&apos;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
  const blocks = xml.split("<entry>").slice(1);
  expect(xml.split("</entry>").length - 1).toBe(blocks.length);
  return blocks.map((b) => {
    const props: Record<string, string> = {};
    const re = /<apps:property name='(\w+)' value='([^']*)'\/>/g;
    for (let m = re.exec(b); m; m = re.exec(b)) {
      // Inside a value only entity references may start with "&", and "<" never appears.
      expect(m[2]).not.toMatch(/<|&(?!(?:lt|gt|apos|quot|amp);)/);
      props[m[1]] = unescape(m[2]);
    }
    expect(b.match(/<apps:property /g)?.length).toBe(Object.keys(props).length);
    return props;
  });
}

describe("Gmail filters file", () => {
  it("forwards every known sender, in filters Gmail accepts", () => {
    const groups = fileFilterGroups();
    const entries = parse(buildGmailFilterXml("Bank.Mails@Example.com", groups, new Date("2026-01-02T03:04:05.678Z")));
    expect(entries).toHaveLength(groups.length);
    for (const e of entries) {
      expect(e.forwardTo).toBe("bank.mails@example.com");
      expect(e.from.length).toBeLessThanOrEqual(FILE_FILTER_MAX_CHARS);
      expect(e.from).not.toMatch(/^from:|\(|\)/);
      // Forward only: the user's own labels and archiving stay in charge, and no Spam override.
      expect(Object.keys(e).sort()).toEqual(["forwardTo", "from", "sizeOperator", "sizeUnit"]);
    }
    const inFile = entries.flatMap((e) => e.from.split(" OR "));
    const inList = gmailFilters().flatMap((f) => f.query.slice(6, -1).split(" OR "));
    expect(new Set(inFile)).toEqual(new Set(inList));
    expect(inFile.length).toBe(new Set(inFile).size);
  });

  it("covers every bank, card and investment domain seen in real filters", () => {
    const terms = fileFilterGroups().flatMap((g) => g.from.split(" OR "));
    const missing = REAL_SENDER_DOMAINS.filter((d) => !orgForDomain(d) || !covered(d, terms));
    expect(missing).toEqual([]);
  });

  it("refuses an address Gmail can't forward to", () => {
    for (const bad of ["", "name", "name@", "@gmail.com", "Name <a@b.com>", "a@b", "a b@gmail.com", "a'@x.com"]) {
      expect(isForwardAddress(bad)).toBe(false);
      expect(() => buildGmailFilterXml(bad)).toThrow();
    }
    expect(isForwardAddress(" arth.bank+mail@gmail.com ")).toBe(true);
  });

  it("escapes values so the file always parses", () => {
    const xml = buildGmailFilterXml("a@b.com", [{ name: "x", count: 1, from: `a&b.com OR <c>.in OR 'd'.com OR "e".com` }]);
    expect(parse(xml)[0].from).toBe(`a&b.com OR <c>.in OR 'd'.com OR "e".com`);
  });

  it("the website's copy matches the app", () => {
    const want = { maxChars: FILE_FILTER_MAX_CHARS, groups: fileFilterGroups() };
    if (process.env.WRITE_GMAIL_FILTERS) fs.writeFileSync(DOCS_JSON, `${JSON.stringify(want, null, 1)}\n`);
    const have = JSON.parse(fs.readFileSync(DOCS_JSON, "utf8"));
    // Out of date? Run: WRITE_GMAIL_FILTERS=1 npx jest email-filter-file
    expect(have).toEqual(want);
  });
});
