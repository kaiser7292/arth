import { openMailConnection, type MailConnection } from "../../modules/arth-mail";
import { ImapSession } from "./imap/client";
import { ImapError } from "./imap/protocol";
import { judgeSender } from "./senders";
import { IMAP_HOST, IMAP_PORT } from "./settings";

/**
 * Setup step 4 (docs/EMAIL_IMAP_PROPOSAL.md 2.2): log in, open All Mail read-only and count bank
 * emails, without saving anything. "Found 38 bank emails from 4 senders since 7 September."
 */

export type ConnectTest =
  | { ok: true; bankEmails: number; senders: number; looked: number; confirmed: number }
  | { ok: false; reason: string; auth?: boolean };

/** How many of the newest emails the test looks at. */
const LOOK_AT = 300;

export async function testConnection(address: string, appPassword: string, since: string, connect: (h: string, p: number) => Promise<MailConnection> = openMailConnection): Promise<ConnectTest> {
  let conn: MailConnection;
  try {
    conn = await connect(IMAP_HOST, IMAP_PORT);
  } catch (e) {
    const code = (e as { code?: string })?.code;
    return { ok: false, reason: code === "ERR_MAIL_NAME_CHECK" ? "Couldn't confirm this is really Gmail. Try another network." : "Couldn't reach Gmail. Check the internet connection." };
  }
  const session = new ImapSession(conn);
  try {
    await session.greeting();
    const caps = await session.capability();
    if (!caps.some((c) => c.toUpperCase() === "X-GM-EXT-1")) return { ok: false, reason: "That server isn't Gmail." };
    try {
      await session.login(address, appPassword);
    } catch (e) {
      if (e instanceof ImapError && e.kind === "auth") {
        return { ok: false, auth: true, reason: "Gmail didn't accept that. Check the address, and that it's an app password (it needs 2-Step Verification), not your Google password." };
      }
      throw e;
    }
    const all = await session.findAllMail();
    if (!all) return { ok: false, reason: "All Mail isn't visible over IMAP. In Gmail settings → Labels, turn on Show in IMAP for All Mail." };
    await session.examine(all.name);
    const uids = (await session.uidsSince(since)).slice(-LOOK_AT);
    const senders = new Set<string>();
    let bank = 0;
    let confirmed = 0;
    for (let i = 0; i < uids.length; i += 50) {
      const heads = await session.fetchHeaders(uids.slice(i, i + 50));
      for (const h of heads) {
        const v = judgeSender(h.header);
        if (!v.org) continue;
        bank++;
        senders.add(v.org.id);
        if (v.genuine !== "fail") confirmed++;
      }
    }
    return { ok: true, bankEmails: bank, senders: senders.size, looked: uids.length, confirmed };
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : String(e) };
  } finally {
    await session.logout();
    await conn.close().catch(() => undefined);
  }
}
