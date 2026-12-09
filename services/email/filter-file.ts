import { File, Paths } from "expo-file-system";
import { shareFile } from "@/services/share-file";
import { gmailFilters } from "./senders";

/**
 * A Gmail filters file (Settings → Filters and Blocked Addresses → Import filters) that forwards
 * every known bank, card, CAS and investment sender to the inbox Arth reads. One import instead of
 * pasting each filter by hand.
 *
 * The filters only forward: no label, no archive, no "never send to Spam" (that would let a
 * spoofed bank email past Gmail's spam check in the main inbox). Importing adds filters next to
 * your own, so your labels and archiving keep working. Gmail only accepts the file once the
 * forwarding address is added and confirmed in Settings → Forwarding and POP/IMAP.
 *
 * docs/gmail-filters.html builds the same file in the browser from docs/gmail-filters.json, which
 * a test keeps equal to fileFilterGroups().
 */

/** Gmail refuses a filter much over 1,500 characters; imported filters of ~900 work. */
export const FILE_FILTER_MAX_CHARS = 1000;

export const FILTER_FILE_NAME = "arth-gmail-filters.xml";

const EMAIL_RE = /^[^@\s<>"'&]+@[^@\s<>"'&]+\.[a-z]{2,}$/i;

/** A plain address Gmail can forward to (no name, no brackets). */
export function isForwardAddress(s: string): boolean {
  return EMAIL_RE.test(s.trim());
}

export interface FileFilterGroup {
  name: string;
  count: number;
  /** Gmail's "From" criterion: domains joined by " OR ". */
  from: string;
}

/** The filters in the file: the same groups and senders as the copy-one-at-a-time list, split shorter. */
export function fileFilterGroups(maxChars = FILE_FILTER_MAX_CHARS): FileFilterGroup[] {
  // gmailFilters measures "from:(…)", 7 characters more than the bare list.
  return gmailFilters(maxChars + 7).map((f) => ({ name: f.name, count: f.count, from: f.query.slice("from:(".length, -1) }));
}

function xmlAttr(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/'/g, "&apos;").replace(/"/g, "&quot;");
}

/** The file's text. Throws on an address Gmail couldn't forward to. */
export function buildGmailFilterXml(forwardTo: string, groups: FileFilterGroup[] = fileFilterGroups(), now: Date = new Date()): string {
  const to = forwardTo.trim().toLowerCase();
  if (!isForwardAddress(to)) throw new Error("Enter the address of the inbox Arth reads, like name@gmail.com.");
  if (!groups.length) throw new Error("No senders to forward.");
  const at = now.toISOString().replace(/\.\d{3}Z$/, "Z");
  const entries = groups.map(
    (g) => `\t<entry>
\t\t<category term='filter'></category>
\t\t<title>Mail Filter</title>
\t\t<updated>${at}</updated>
\t\t<content></content>
\t\t<apps:property name='from' value='${xmlAttr(g.from)}'/>
\t\t<apps:property name='forwardTo' value='${xmlAttr(to)}'/>
\t\t<apps:property name='sizeOperator' value='s_sl'/>
\t\t<apps:property name='sizeUnit' value='s_smb'/>
\t</entry>`,
  );
  return `<?xml version='1.0' encoding='UTF-8'?>
<feed xmlns='http://www.w3.org/2005/Atom' xmlns:apps='http://schemas.google.com/apps/2006'>
\t<title>Mail Filters</title>
\t<updated>${at}</updated>
${entries.join("\n")}
</feed>
`;
}

/** Writes the file and opens the share sheet, so it can be sent to a computer (Gmail imports only there). */
export async function shareGmailFilterFile(forwardTo: string): Promise<void> {
  const xml = buildGmailFilterXml(forwardTo);
  const file = new File(Paths.cache, FILTER_FILE_NAME);
  if (file.exists) file.delete();
  file.write(xml);
  await shareFile(file.uri, { mimeType: "text/xml", uti: "public.xml", dialogTitle: "Send the Gmail filters file" });
}
