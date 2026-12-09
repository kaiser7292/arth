import { DatabaseSync } from "node:sqlite";

/**
 * A whole email check against a fake Gmail and the REAL schema:
 *   - a genuine alert for a transaction Arth has → matched, its better merchant name suggested
 *   - a genuine alert Arth doesn't have → waits for its SMS; after 2 hours and an SMS scan it
 *     goes to the review queue "From email", with its own notification after a background check
 *   - an alert whose signature isn't the bank's, and a newsletter → left alone
 *   - only read-only commands are sent; the check is logged in Scan history
 * All addresses, digits, amounts and references are made up.
 */

let mockDb: DatabaseSync;
const mockFlat = (params: unknown[]) =>
  (params.length === 1 && Array.isArray(params[0]) ? (params[0] as unknown[]) : params) as never[];
const mockAdapter = {
  execAsync: async (sql: string) => {
    mockDb.exec(sql);
  },
  runAsync: async (sql: string, ...params: unknown[]) => {
    const r = mockDb.prepare(sql).run(...mockFlat(params));
    return { changes: Number(r.changes), lastInsertRowId: Number(r.lastInsertRowid) };
  },
  getAllAsync: async (sql: string, ...params: unknown[]) => mockDb.prepare(sql).all(...mockFlat(params)),
  getFirstAsync: async (sql: string, ...params: unknown[]) => mockDb.prepare(sql).get(...mockFlat(params)) ?? null,
  withTransactionAsync: async (fn: () => Promise<void>) => fn(),
  withExclusiveTransactionAsync: async (fn: (tx: unknown) => Promise<void>) => fn(mockAdapter),
};

const mockStore = new Map<string, unknown>();
jest.mock("react-native-mmkv", () => ({
  MMKV: jest.fn().mockImplementation(() => ({
    getBoolean: (k: string) => mockStore.get(k) as boolean | undefined,
    getNumber: (k: string) => mockStore.get(k) as number | undefined,
    getString: (k: string) => mockStore.get(k) as string | undefined,
    set: (k: string, v: unknown) => void mockStore.set(k, v),
    delete: (k: string) => void mockStore.delete(k),
    contains: (k: string) => mockStore.has(k),
    getAllKeys: () => Array.from(mockStore.keys()),
    addOnValueChangedListener: () => ({ remove: () => {} }),
  })),
}));
const mockSecure = new Map<string, string>();
jest.mock("expo-secure-store", () => ({
  getItemAsync: async (k: string) => mockSecure.get(k) ?? null,
  setItemAsync: async (k: string, v: string) => void mockSecure.set(k, v),
  deleteItemAsync: async (k: string) => void mockSecure.delete(k),
}));
const mockNotify = jest.fn(async () => undefined);
jest.mock("@/services/notifications", () => ({
  isNotificationEnabled: () => true,
  sendLocalNotification: (...a: unknown[]) => mockNotify(...(a as [])),
}));
jest.mock("../../database", () => ({ getDatabase: () => mockAdapter }));
const mockPostAlerts = jest.fn(async (_items: unknown[]) => undefined);
jest.mock("@/services/transaction-alerts", () => ({ postTransactionAlerts: (items: unknown[]) => mockPostAlerts(items) }));
const mockWidget = jest.fn(async () => undefined);
jest.mock("@/services/home-widget", () => ({ refreshHomeWidget: () => mockWidget() }));

import type { MailConnection } from "../../modules/arth-mail";
import { runMigrations } from "../../database/migrations";
import { ALLOWED_COMMANDS } from "../../services/email/imap/client";
import { runEmailCheck } from "../../services/email/email-check";
import { saveConnection } from "../../services/email/settings";

const USER = "default-user";
const CRLF = "\r\n";
const enc = (s: string) => new TextEncoder().encode(s);

function insert(table: string, values: Record<string, unknown>) {
  const cols = mockDb.prepare(`PRAGMA table_info(${table})`).all() as { name: string; type: string; notnull: number; dflt_value: unknown }[];
  const row: Record<string, unknown> = { ...values };
  for (const c of cols) {
    if (c.name in row || !c.notnull || c.dflt_value != null) continue;
    row[c.name] = /INT|REAL|NUM/i.test(c.type) ? 0 : `x-${table}-${c.name}`;
  }
  const names = Object.keys(row);
  mockDb.prepare(`INSERT INTO ${table} (${names.join(",")}) VALUES (${names.map(() => "?").join(",")})`).run(...(Object.values(row) as never[]));
}
const all = <T,>(sql: string, ...p: unknown[]) => mockDb.prepare(sql).all(...(p as never[])) as T[];

// ─── The fake Gmail ───

interface Mail {
  uid: number;
  msgid: string;
  date: string;
  header: string;
  structure: string;
  parts: Record<string, string>;
}

function headerBlock(from: string, signer: string, subject: string, id: string): string {
  return [
    "Authentication-Results: mx.google.com;",
    `       dkim=pass header.i=@${signer} header.s=sel1 header.b=AbCd;`,
    `       dmarc=pass (p=REJECT sp=REJECT dis=NONE) header.from=${from.split("@")[1]}`,
    `From: Bank <${from}>`,
    "To: someone@example.com",
    `Subject: ${subject}`,
    `Message-ID: <${id}@mail.example>`,
    "",
    "",
  ].join(CRLF);
}

const PLAIN_QP = '("text" "plain" ("charset" "utf-8") NIL NIL "quoted-printable" 300 6 NIL NIL NIL NIL)';
const HTML_B64 = '("text" "html" ("charset" "utf-8") NIL NIL "base64" 400 8 NIL NIL NIL NIL)';

const MAILS: Mail[] = [
  {
    uid: 101,
    msgid: "18446744073709551001",
    date: "06-Dec-2026 10:00:00 +0530",
    header: headerBlock("alerts@icicibank.com", "icicibank.com", "Transaction alert for your ICICI Bank Credit Card", "m1"),
    structure: PLAIN_QP,
    parts: {
      "1": "Dear Customer,=0D=0ARs 1,234.00 spent on ICICI Bank Card XX4321 on 05-Dec-26 at DEMO STORE BENGALU=\r\nRU. Avl Lmt: Rs 50,000.00.=0D=0AIf you have not done this transaction, call us.",
    },
  },
  {
    uid: 102,
    msgid: "18446744073709551002",
    date: "06-Dec-2026 11:00:00 +0530",
    header: headerBlock("alerts@icicibank.com", "icicibank.com", "Transaction alert for your ICICI Bank Credit Card", "m2"),
    structure: HTML_B64,
    parts: {
      "1": Buffer.from(
        '<html><body><div style="display:none">Rs 9,999.00 preheader</div><p>Dear Customer,</p>' +
          "<p>Rs 777.00 spent on ICICI Bank Card XX4321 on 06-Dec-26 at OTHER SHOP. Avl Lmt: Rs 40,000.00.</p>" +
          "<p>This is a system generated email.</p></body></html>",
      ).toString("base64"),
    },
  },
  {
    uid: 103,
    msgid: "18446744073709551003",
    date: "06-Dec-2026 12:00:00 +0530",
    header: headerBlock("alerts@icicibank.com", "lookalike.example", "Transaction alert for your ICICI Bank Credit Card", "m3"),
    structure: PLAIN_QP,
    parts: { "1": "Rs 5,000.00 spent on ICICI Bank Card XX4321 on 06-Dec-26 at TRICK." },
  },
  {
    uid: 104,
    msgid: "18446744073709551004",
    date: "06-Dec-2026 13:00:00 +0530",
    header: headerBlock("offers@icicibank.com", "icicibank.com", "Exclusive festive offer just for you", "m4"),
    structure: PLAIN_QP,
    parts: { "1": "Great deals." },
  },
];

function fakeGmail(mails: Mail[]) {
  const out: Uint8Array[] = [];
  const sent: string[] = [];
  let pending = "";
  const push = (s: string | Uint8Array) => out.push(typeof s === "string" ? enc(s) : s);
  push("* OK Gimap ready" + CRLF);
  const expand = (set: string) =>
    set.split(",").flatMap((r) => {
      const [a, b] = r.split(":").map(Number);
      return b ? Array.from({ length: b - a + 1 }, (_, k) => a + k) : [a];
    });

  const handle = (line: string) => {
    const tag = line.slice(0, line.indexOf(" "));
    const cmd = line.slice(tag.length + 1);
    if (cmd === "CAPABILITY") push(`* CAPABILITY IMAP4rev1 X-GM-EXT-1${CRLF}${tag} OK${CRLF}`);
    else if (cmd.startsWith("LOGIN ")) push(cmd.includes('"abcdabcdabcdabcd"') ? `${tag} OK${CRLF}` : `${tag} NO [AUTHENTICATIONFAILED] Invalid credentials${CRLF}`);
    else if (cmd.startsWith("LIST ")) push(`* LIST (\\All \\HasNoChildren) "/" "[Gmail]/All Mail"${CRLF}${tag} OK${CRLF}`);
    else if (cmd.startsWith("EXAMINE ")) push(`* OK [UIDVALIDITY 7] UIDs valid.${CRLF}* ${mails.length} EXISTS${CRLF}${tag} OK [READ-ONLY] selected${CRLF}`);
    else if (cmd.startsWith("UID SEARCH X-GM-RAW ")) push(`* SEARCH ${mails.map((m) => m.uid).join(" ")}${CRLF}${tag} OK${CRLF}`);
    else if (cmd.startsWith("UID SEARCH UID ")) {
      const from = Number(/UID (\d+):\*/.exec(cmd)![1]);
      const uids = mails.map((m) => m.uid).filter((u) => u >= from);
      push(`* SEARCH ${(uids.length ? uids : [Math.max(...mails.map((m) => m.uid))]).join(" ")}${CRLF}${tag} OK${CRLF}`);
    } else if (cmd.startsWith("UID FETCH ")) {
      const uids = expand(/^UID FETCH ([\d,:]+) /.exec(cmd)![1]);
      const part = /BODY\.PEEK\[(\d+(?:\.\d+)*)\]/.exec(cmd)?.[1];
      mails.forEach((m, i) => {
        if (!uids.includes(m.uid)) return;
        if (part) {
          const b = enc(m.parts[part] ?? "");
          push(`* ${i + 1} FETCH (UID ${m.uid} BODY[${part}] {${b.length}}${CRLF}`);
          push(b);
        } else {
          const b = enc(m.header);
          push(`* ${i + 1} FETCH (UID ${m.uid} X-GM-MSGID ${m.msgid} INTERNALDATE "${m.date}" BODYSTRUCTURE ${m.structure} BODY[HEADER.FIELDS (FROM)] {${b.length}}${CRLF}`);
          push(b);
        }
        push(`)${CRLF}`);
      });
      push(`${tag} OK${CRLF}`);
    } else if (cmd === "LOGOUT") push(`* BYE${CRLF}${tag} OK${CRLF}`);
    else push(`${tag} BAD Unknown command${CRLF}`);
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

beforeAll(async () => {
  mockDb = new DatabaseSync(":memory:");
  await runMigrations(mockAdapter as never);
  mockDb.exec("PRAGMA foreign_keys = OFF; PRAGMA ignore_check_constraints = ON;");
  insert("categories", { id: "cat-other", user_id: USER, name: "Other", is_active: 1 });
  insert("financial_accounts", { id: "acc-cc", user_id: USER, bank_name: "ICICI Bank", account_type: "credit_card", account_identifier: "4321", is_active: 1 });
  insert("expenses", { id: "e-known", user_id: USER, account_id: "acc-cc", amount: 1234, date: "2026-12-05", nature: "realized", status: "approved", source: "sms_auto", merchant_name: "DEMO STORE" });
  await saveConnection("someone@example.com", "abcd abcd abcd abcd");
  mockStore.set("sms_detection_enabled", true);
});

const day = (d: number, h = 6) => Date.UTC(2026, 11, d, h);

describe("an email check", () => {
  let first: Awaited<ReturnType<typeof runEmailCheck>>;
  let sentFirst: string[];

  beforeAll(async () => {
    const gmail = fakeGmail(MAILS);
    sentFirst = gmail.sent;
    first = await runEmailCheck({ manual: false, connect: async () => gmail.connection, now: () => day(6, 8) });
  });

  it("reads every new email once and sorts them", () => {
    expect(first).toMatchObject({ status: "done", error: null, read: 4 });
    const rows = all<{ uid: number; status: string; genuine: string; kind: string }>(`SELECT uid, status, genuine, kind FROM email_messages ORDER BY uid`);
    expect(rows).toEqual([
      { uid: 101, status: "suggested", genuine: "pass", kind: "alert" },
      { uid: 102, status: "waiting", genuine: "pass", kind: "alert" },
      { uid: 103, status: "ignored", genuine: "fail", kind: "alert" },
      { uid: 104, status: "ignored", genuine: "pass", kind: "other" },
    ]);
  });

  it("matches the known transaction and suggests the full merchant name", () => {
    const [m] = all<{ matched_expense_id: string; amount: number; account_id: string }>(`SELECT matched_expense_id, amount, account_id FROM email_messages WHERE uid = 101`);
    expect(m).toEqual({ matched_expense_id: "e-known", amount: 1234, account_id: "acc-cc" });
    const s = all<{ field: string; new_value: string }>(`SELECT field, new_value FROM email_suggestions WHERE target_id = 'e-known'`);
    expect(s).toEqual([{ field: "merchant_name", new_value: expect.stringMatching(/^DEMO STORE BENGALURU/) }]);
  });

  it("keeps the waiting alert's own paragraph, not the hidden preheader", () => {
    const [w] = all<{ alert_text: string; amount: number }>(`SELECT alert_text, amount FROM email_messages WHERE uid = 102`);
    expect(w.amount).toBe(777);
    expect(w.alert_text).not.toContain("9,999");
    expect(w.alert_text).not.toMatch(/system generated/i);
  });

  it("sends only read-only commands and never downloads the ignored emails' text", () => {
    const verbs = sentFirst.map((l) => l.split(" ").slice(1, 3).join(" "));
    for (const v of verbs) expect(ALLOWED_COMMANDS.some((c) => v === c || v.startsWith(c + " ") || v.split(" ")[0] === c)).toBe(true);
    expect(sentFirst.some((l) => /STORE|COPY|MOVE|EXPUNGE|APPEND|\bSELECT\b/.test(l))).toBe(false);
    const partFetches = sentFirst.filter((l) => /BODY\.PEEK\[1\]/.test(l)).map((l) => Number(/UID FETCH (\d+)/.exec(l)![1]));
    expect(partFetches.sort()).toEqual([101, 102]);
  });

  it("logs the check in Scan history and notifies once", () => {
    const runs = all<{ source: string; sms_read_count: number }>(`SELECT source, sms_read_count FROM sms_scan_runs`);
    expect(runs).toEqual([{ source: "email", sms_read_count: 4 }]);
    expect(mockNotify).toHaveBeenCalledTimes(1);
    expect(mockNotify.mock.calls[0]).toEqual(["Bank emails", "1 detail to add.", { screen: "settings/email" }]);
  });

  it("reads nothing twice, and keeps waiting until SMS were scanned after the wait", async () => {
    const gmail = fakeGmail(MAILS);
    const again = await runEmailCheck({ manual: true, connect: async () => gmail.connection, now: () => day(7, 12) });
    expect(again.read).toBe(0);
    expect(gmail.sent.filter((l) => /UID FETCH/.test(l))).toEqual([]);
    expect(all<{ status: string }>(`SELECT status FROM email_messages WHERE uid = 102`)[0].status).toBe("waiting");
  });

  it("adds the missing one to the review queue after the wait", async () => {
    insert("sms_scan_runs", { id: "run-sms", user_id: USER, source: "sms", created_at: "2026-12-08 12:00:00" });
    const gmail = fakeGmail(MAILS);
    const later = await runEmailCheck({ manual: true, connect: async () => gmail.connection, now: () => day(8, 13) });
    expect(later.counts).toEqual({ missing_added: 1 });
    const [m] = all<{ status: string; created_expense_id: string; alert_text: string | null }>(`SELECT status, created_expense_id, alert_text FROM email_messages WHERE uid = 102`);
    expect(m.status).toBe("missing_added");
    expect(m.alert_text).toBeNull();
    const [e] = all<{ amount: number; status: string; source: string; account_id: string; date: string; field_sources: string }>(
      `SELECT amount, status, source, account_id, date, field_sources FROM expenses WHERE id = ?`,
      m.created_expense_id,
    );
    expect(e).toMatchObject({ amount: 777, status: "pending_review", source: "email_auto", account_id: "acc-cc", date: "2026-12-06" });
    expect(JSON.parse(e.field_sources)).toMatchObject({ amount: "email" });
    const [p] = all<{ sms_id: string }>(`SELECT sms_id FROM pending_sms WHERE expense_id = ?`, m.created_expense_id);
    expect(p.sms_id).toBe("email:18446744073709551002");
  });

  it("counts an old alert added in the same check once", async () => {
    mockStore.set("sms_detection_enabled", false);
    const old: Mail = {
      ...MAILS[0],
      uid: 105,
      msgid: "18446744073709551005",
      date: "01-Dec-2026 09:00:00 +0530",
      header: headerBlock("alerts@icicibank.com", "icicibank.com", "Transaction alert for your ICICI Bank Credit Card", "m5"),
      parts: { "1": "Rs 555.00 spent on ICICI Bank Card XX4321 on 01-Dec-26 at THIRD SHOP. Avl Lmt: Rs 30,000.00." },
    };
    const gmail = fakeGmail([...MAILS, old]);
    const r = await runEmailCheck({ manual: true, connect: async () => gmail.connection, now: () => day(8, 14) });
    expect(r.read).toBe(1);
    expect(r.counts).toEqual({ missing_added: 1 });
    mockStore.set("sms_detection_enabled", true);
  });

  it("adds a payment only email knows two hours on, and notifies it like an SMS one", async () => {
    const fourth: Mail = {
      ...MAILS[0],
      uid: 106,
      msgid: "18446744073709551006",
      date: "08-Dec-2026 18:00:00 +0530",
      header: headerBlock("alerts@icicibank.com", "icicibank.com", "Transaction alert for your ICICI Bank Credit Card", "m6"),
      parts: { "1": "Rs 432.00 spent on ICICI Bank Card XX4321 on 08-Dec-26 at FOURTH SHOP. Avl Lmt: Rs 30,000.00." },
    };
    mockPostAlerts.mockClear();
    // Read in the background half an hour after it came: its SMS may still be on the way.
    const first = await runEmailCheck({ manual: false, connect: async () => fakeGmail([...MAILS, fourth]).connection, now: () => day(8, 13) });
    expect(first.counts).toEqual({ waiting: 1 });
    // An SMS scan two and a quarter hours after the email, then the next check adds it.
    insert("sms_scan_runs", { id: "run-sms-2", user_id: USER, source: "sms", created_at: "2026-12-08 14:45:00" });
    const later = await runEmailCheck({ manual: false, notify: true, connect: async () => fakeGmail([...MAILS, fourth]).connection, now: () => day(8, 15) });
    expect(later.counts).toEqual({ missing_added: 1 });
    expect(mockPostAlerts).toHaveBeenCalledTimes(1);
    expect(mockPostAlerts.mock.calls[0][0]).toEqual([expect.objectContaining({ amount: 432, nature: "realized" })]);
    expect(mockWidget).toHaveBeenCalled();
    // The summary no longer counts it: it has its own notification.
    expect(mockNotify.mock.calls.some((c) => /missing/.test(String((c as unknown[])[1])))).toBe(false);
  });

  it("stops at a wrong app password and says so once", async () => {
    mockSecure.set("email_app_password", "wrongwrongwrongw");
    mockNotify.mockClear();
    const gmail = fakeGmail(MAILS);
    const r = await runEmailCheck({ manual: false, connect: async () => gmail.connection, now: () => day(9) });
    expect(r.status).toBe("auth");
    expect(mockNotify).toHaveBeenCalledTimes(1);
    const r2 = await runEmailCheck({ manual: false, connect: async () => gmail.connection, now: () => day(10) });
    expect(r2.status).toBe("auth");
    expect(mockNotify).toHaveBeenCalledTimes(1);
  });
});
