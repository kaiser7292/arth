import { openMailConnection, type MailConnection } from "../../modules/arth-mail";
import { ImapSession } from "./imap/client";
import { ImapError } from "./imap/protocol";
import { checkSender, decodeMimeWords, parseHeaders, parseAuthResults, type SenderFacts } from "./sender-check";

/**
 * The IMAP spike (docs/EMAIL_IMAP_PROPOSAL.md section 17): one run on the owner's phone that checks
 * what stage 2 depends on, and reports it. Nothing is saved: not the address, not the password,
 * not the emails.
 *
 *  1. A server that isn't on the list is refused.
 *  2. The encrypted connection opens and the server's name checks out.
 *  3. It's Gmail, the app password works, All Mail is found by its \All marker, and it opens read-only.
 *  4. The newest emails are read by UID, with Gmail's message id kept as text.
 *  5. Each email's sender facts: the topmost signature check, and ARC on forwarded mail.
 *  6. Header order: the topmost Authentication-Results from HEADER.FIELDS is the same one as in the
 *     full header (stage 2 relies on HEADER.FIELDS keeping the order).
 */

export const SPIKE_HOST = "imap.gmail.com";
export const SPIKE_PORT = 993;

export interface SpikeStep {
  name: string;
  ok: boolean;
  detail: string;
}

export interface SpikeEmail {
  uid: number;
  gmMsgId: string | null;
  date: string | null;
  subject: string;
  facts: SenderFacts;
}

export interface SpikeReport {
  steps: SpikeStep[];
  emails: SpikeEmail[];
  /** Commands and replies, password masked, no email contents. */
  log: string[];
}

export interface SpikeOptions {
  address: string;
  appPassword: string;
  /** How many of the newest emails to read. */
  count: number;
  onStep?: (step: SpikeStep) => void;
  /** Tests pass a fake server here. */
  connect?: (host: string, port: number) => Promise<MailConnection>;
}

function errorCode(e: unknown): string | null {
  return typeof e === "object" && e != null && "code" in e && typeof (e as { code: unknown }).code === "string" ? (e as { code: string }).code : null;
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

const MAX_COUNT = 50;

export async function runImapSpike(opts: SpikeOptions): Promise<SpikeReport> {
  const connect = opts.connect ?? openMailConnection;
  const steps: SpikeStep[] = [];
  const emails: SpikeEmail[] = [];
  let session: ImapSession | null = null;
  const step = (name: string, ok: boolean, detail: string) => {
    const s = { name, ok, detail };
    steps.push(s);
    opts.onStep?.(s);
    return ok;
  };

  // 1. Refusal: must fail before any network use.
  try {
    const c = await connect("imap.example.com", 993);
    await c.close();
    step("Refuses unlisted servers", false, "imap.example.com was opened. It should have been refused.");
  } catch (e) {
    const code = errorCode(e);
    step("Refuses unlisted servers", code === "ERR_MAIL_SERVER_NOT_ALLOWED", code === "ERR_MAIL_SERVER_NOT_ALLOWED" ? "imap.example.com refused." : `Failed differently: ${code ?? ""} ${message(e)}`);
  }

  let conn: MailConnection | null = null;
  try {
    // 2. Connection and name check.
    try {
      conn = await connect(SPIKE_HOST, SPIKE_PORT);
    } catch (e) {
      step("Encrypted connection", false, `${errorCode(e) ?? "Error"}: ${message(e)}`);
      return { steps, emails, log: [] };
    }
    step("Encrypted connection", true, `${conn.protocol}, ${conn.cipher}. Server name checked against its certificate.`);
    session = new ImapSession(conn);

    await session.greeting();
    const caps = await session.capability();
    const gmail = caps.some((c) => c.toUpperCase() === "X-GM-EXT-1");
    if (!step("It's Gmail", gmail, gmail ? "X-GM-EXT-1 offered." : `Not offered. Capabilities: ${caps.join(" ")}`)) return finish();

    // 3. Sign-in, All Mail, read-only.
    try {
      await session.login(opts.address, opts.appPassword);
      step("Signed in with the app password", true, "Accepted.");
    } catch (e) {
      const auth = e instanceof ImapError && e.kind === "auth";
      step("Signed in with the app password", false, auth ? `Refused: ${message(e)}. Check the address, and that this is an app password (needs 2-Step Verification).` : message(e));
      return finish();
    }

    const allMail = await session.findAllMail();
    if (!step("Found All Mail", allMail != null, allMail ? `"${allMail.name}", by its \\All marker.` : "No folder carries \\All. Is 'Show in IMAP' off for All Mail in Gmail settings?")) return finish();

    const box = await session.examine(allMail!.name);
    step("Opened read-only", true, `READ-ONLY confirmed. UIDVALIDITY ${box.uidValidity}, next UID ${box.uidNext ?? "?"}, ${box.exists} emails.`);

    // 4. Newest emails by UID.
    const count = Math.max(1, Math.min(MAX_COUNT, Math.floor(opts.count) || 20));
    const from = box.uidNext != null ? Math.max(1, box.uidNext - Math.max(500, count * 10)) : 1;
    const uids = (await session.uidsFrom(from)).slice(-count);
    const fetched = await session.fetchHeaders(uids);
    const idsOk = fetched.length > 0 && fetched.every((f) => f.gmMsgId != null && /^\d+$/.test(f.gmMsgId));
    step("Read by UID", fetched.length === uids.length && (fetched.length === 0 || idsOk), `${fetched.length} of ${uids.length} emails read (UID ${uids[0] ?? "-"} to ${uids[uids.length - 1] ?? "-"}). Gmail ids kept as text${fetched[0]?.gmMsgId ? `, e.g. ${fetched[0].gmMsgId}` : ""}.`);

    // 5. Sender facts.
    for (const f of fetched.slice().reverse()) {
      const headers = parseHeaders(f.header);
      emails.push({
        uid: f.uid,
        gmMsgId: f.gmMsgId,
        date: f.internalDate,
        subject: decodeMimeWords(headers.find((h) => h.name === "subject")?.value ?? ""),
        facts: checkSender(f.header),
      });
    }
    const signed = emails.filter((e) => e.facts.verdict === "signed").length;
    const viaArc = emails.filter((e) => e.facts.verdict === "signed_before_forwarding").length;
    step("Sender checks", emails.length > 0, `${signed} signed, ${viaArc} confirmed by ARC after forwarding, ${emails.length - signed - viaArc} not confirmed.`);

    // 6. Header order.
    const newest = fetched[fetched.length - 1];
    if (newest) {
      const [full] = await session.fetchHeaders([newest.uid], []);
      const topIn = (block: string) => {
        const h = parseHeaders(block).find((x) => x.name === "authentication-results");
        return h ? parseAuthResults(h.value) : null;
      };
      const a = topIn(newest.header);
      const b = full ? topIn(full.header) : null;
      const same = JSON.stringify(a) === JSON.stringify(b);
      step("Header order kept", same, same ? "The topmost Authentication-Results is the same in HEADER.FIELDS and the full header." : "HEADER.FIELDS gave a different topmost Authentication-Results than the full header. Stage 2 must read the full header.");
    }

    return finish();
  } catch (e) {
    step("Stopped", false, `${errorCode(e) ?? (e instanceof ImapError ? e.kind : "Error")}: ${message(e)}`);
    return finish();
  } finally {
    if (session) await session.logout();
    if (conn) await conn.close().catch(() => undefined);
  }

  function finish(): SpikeReport {
    return { steps, emails, log: session?.log.slice() ?? [] };
  }
}

/**
 * A summary to paste back into chat: steps, and per email only domains and check results. No
 * addresses, names, subjects or ids.
 */
export function spikeSummary(report: SpikeReport): string {
  const lines = report.steps.map((s) => `${s.ok ? "OK  " : "FAIL"} ${s.name}: ${s.detail.replace(/UIDVALIDITY \d+/, "UIDVALIDITY …").replace(/e\.g\. \d+/, "")}`);
  lines.push("", "from | top by | dkim (top) | arc | ARC sets, newest first (i sealer cv: recorded dkim by) | verdict");
  for (const e of report.emails) {
    const f = e.facts;
    const sig = (list: typeof f.dkim) => list.map((s) => `${s.result}:${s.domain ?? "?"}`).join(",") || "-";
    const sets = f.arcSets.map((s) => `i=${s.instance} ${s.sealedBy ?? "?"} cv=${s.cv ?? "?"}: ${sig(s.dkim)} by ${s.recordedBy ?? "?"}`).join(" ; ") || "-";
    lines.push([f.fromDomain ?? "?", f.topAuthBy ?? "-", sig(f.dkim), f.arc ?? "-", sets, f.verdict].join(" | "));
  }
  return lines.join("\n");
}
