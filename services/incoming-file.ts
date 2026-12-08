/**
 * Something handed to Arth from another app, held until the app can show it:
 *   - a backup opened with Arth ("Open with")        -> Backup & Restore
 *   - an image shared to Arth (a payment screenshot) -> Add from screenshot
 *   - text shared to Arth (a payment message)        -> Add from screenshot, read as text
 *   - a PDF or Excel statement shared to Arth         -> Reconciliation import
 *   - a home-screen widget button that started Arth  -> the screen it names
 *
 * It arrives at once, but on a cold start the root layout is still on the splash screen (no screens
 * to route to yet), and the biometric lock then replaces everything with the lock screen and
 * afterwards Home. So it's parked here; the root layout opens it once the app is ready and
 * unlocked, and the lock screen does so after unlocking.
 */

export type Incoming =
  | { kind: "backup"; uri: string }
  | { kind: "image"; uri: string }
  | { kind: "text"; text: string }
  /** A bank or card statement (PDF, XLS, XLSX) shared to Arth. */
  | { kind: "statement"; uri: string; name: string }
  /** iPhone: "Review bank message in Arth" opened Arth -> Just arrived. */
  | { kind: "bank-messages" }
  /** A home-screen widget button that started Arth: an app path like "/expense/add". */
  | { kind: "link"; href: string };

let pending: Incoming | null = null;
const listeners = new Set<() => void>();

export function setIncoming(item: Incoming): void {
  pending = item;
  listeners.forEach((l) => l());
}

/** Back-compat for "Open with" backups. */
export function setIncomingFile(uri: string): void {
  setIncoming({ kind: "backup", uri });
}

/** The waiting item, if any - taken, so it's opened once. */
export function takeIncoming(): Incoming | null {
  const item = pending;
  pending = null;
  return item;
}

export function hasIncoming(): boolean {
  return pending != null;
}

export function onIncoming(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Where an incoming item opens. Shares carry a one-off `at` so each opens as its own screen: a
 * second share while the first one's screen is still up (share, switch back to the payment app,
 * share the next) otherwise pointed at an identical address and nothing new opened.
 */
export function hrefForIncoming(item: Incoming): string {
  if (item.kind === "backup") return `/settings/backup-restore?incoming=${encodeURIComponent(item.uri)}`;
  if (item.kind === "bank-messages") return "/expense/just-arrived";
  if (item.kind === "link") return item.href;
  if (item.kind === "statement") {
    return `/settings/reconciliation/new?shared_uri=${encodeURIComponent(item.uri)}&shared_name=${encodeURIComponent(item.name)}&at=${Date.now()}`;
  }
  const at = `&at=${Date.now()}`;
  if (item.kind === "image") return `/expense/from-screenshot?uri=${encodeURIComponent(item.uri)}${at}`;
  return `/expense/from-screenshot?text=${encodeURIComponent(item.text.slice(0, 2000))}${at}`;
}

const STATEMENT_TYPES: Record<string, string> = {
  "application/pdf": ".pdf",
  "application/vnd.ms-excel": ".xls",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
};

/**
 * A shared file's name if it is a statement Arth can read (PDF, XLS, XLSX), with the extension the
 * import screen goes by added when only the type said so. Null for anything else.
 */
export function statementName(fileName: string, mimeType?: string | null): string | null {
  const base = fileName.split(/[\\/]/).pop() || "statement";
  if (/\.(?:pdf|xlsx?)$/i.test(base)) return base;
  const ext = mimeType ? STATEMENT_TYPES[mimeType.toLowerCase()] : undefined;
  return ext ? `${base}${ext}` : null;
}
