import { DatabaseSync } from "node:sqlite";

/**
 * Putting misread messages right (services/sms/correct-reading.ts) and the matcher no longer
 * reading a helper template as a balance check (sms-template-matcher.ts). Made-up messages only.
 */
let mockDb: DatabaseSync;
const flat = (params: unknown[]) => (params.length === 1 && Array.isArray(params[0]) ? (params[0] as unknown[]) : params);
const mockAdapter = {
  execAsync: async (sql: string) => {
    mockDb.exec(sql);
  },
  runAsync: async (sql: string, ...params: unknown[]) => {
    const r = mockDb.prepare(sql).run(...(flat(params) as never[]));
    return { changes: Number(r.changes), lastInsertRowId: Number(r.lastInsertRowid) };
  },
  getAllAsync: async (sql: string, ...params: unknown[]) => mockDb.prepare(sql).all(...(flat(params) as never[])),
  getFirstAsync: async (sql: string, ...params: unknown[]) => mockDb.prepare(sql).get(...(flat(params) as never[])) ?? null,
  withTransactionAsync: async (fn: () => Promise<void>) => fn(),
};
const mockStore = new Map<string, string | number | boolean>();
jest.mock("../../database", () => ({ getDatabase: () => mockAdapter }));
jest.mock("react-native-mmkv", () => ({
  MMKV: jest.fn().mockImplementation(() => ({
    getBoolean: (k: string) => mockStore.get(k) as boolean | undefined,
    getNumber: (k: string) => mockStore.get(k) as number | undefined,
    getString: (k: string) => mockStore.get(k) as string | undefined,
    set: (k: string, v: string | number | boolean) => mockStore.set(k, v),
    delete: (k: string) => mockStore.delete(k),
    getAllKeys: () => [...mockStore.keys()],
    contains: (k: string) => mockStore.has(k),
  })),
}));
jest.mock("../../services/ai/ai-reading", () => ({ isAiReadingOn: () => true }));
jest.mock("../../services/sms/sms-to-expense", () => ({ processParseResults: jest.fn() }));
jest.mock("../../services/transfer-detect", () => ({ settleTransfersAfterScan: jest.fn(async () => 0) }));
jest.mock("../../services/sms/bank-patterns", () => ({
  ...jest.requireActual("../../services/sms/bank-patterns"),
  parseBankSMS: jest.fn(),
}));
jest.mock("../../services/public-data/sms-template-matcher", () => ({
  ...jest.requireActual("../../services/public-data/sms-template-matcher"),
  tryTemplateMatch: jest.fn(),
}));

import { runMigrations } from "../../database/migrations";
import { seedDefaultUser } from "../../database/seed";
import { parseBankSMS } from "../../services/sms/bank-patterns";
import { matchTemplateRow, tryTemplateMatch } from "../../services/public-data/sms-template-matcher";
import { processParseResults } from "../../services/sms/sms-to-expense";
import {
  addCorrectedToCatchUp,
  correctionToParsed,
  digitsInMessage,
  queueForAi,
  rereadSwallowedOnce,
  templateSourcesOf,
} from "../../services/sms/correct-reading";

const parse = parseBankSMS as jest.Mock;
const template = tryTemplateMatch as jest.Mock;
const processResults = processParseResults as jest.Mock;

const DEBIT = "Your A/c has been debited towards Streamflix for INR 1450.25 on 01-12-26. abc123@okaxis - Test Bank";
const BALANCE = "Avl Bal in A/c XX4821 is INR 52,300.00 as on 01-12-26 - Test Bank";
const DATE = new Date(2026, 11, 1, 21, 17).getTime();

let U = "";
function message(id: string, body: string, status: string, extra: { aiStatus?: string | null; expenseId?: string | null } = {}) {
  mockDb
    .prepare(
      `INSERT INTO pending_sms (id, user_id, sms_id, address, body, sms_date, status, error_message, ai_status, expense_id)
       VALUES (?, ?, ?, 'AX-TESTBK', ?, ?, ?, NULL, ?, ?)`,
    )
    .run(id, U, `sms-${id}`, body, DATE, status, extra.aiStatus ?? null, extra.expenseId ?? null);
}
const row = (id: string) =>
  mockDb.prepare(`SELECT status, error_message, ai_status, expense_id FROM pending_sms WHERE id = ?`).get(id) as {
    status: string;
    error_message: string | null;
    ai_status: string | null;
    expense_id: string | null;
  };

beforeEach(async () => {
  mockDb = new DatabaseSync(":memory:");
  mockStore.clear();
  await runMigrations(mockAdapter as never);
  U = await seedDefaultUser(mockAdapter as never);
  parse.mockReset();
  template.mockReset();
  processResults.mockReset();
});

describe("the matcher", () => {
  it("never reads a whole message with a balance_inquiry helper template", () => {
    const generic = {
      id: "generic_amount_extractor",
      bank_name: "__generic__",
      template_id: "generic_amount_fallback",
      pattern_regex: "(?:Rs\\.?|INR|\\u20B9)\\s*(?<amount>[\\d,]+(?:\\.\\d{2})?)",
      tx_type: "balance_inquiry",
      priority: 900,
      source: "system",
      sender_match_mode: null,
      sender_pattern: null,
    };
    expect(matchTemplateRow(generic as never, DEBIT.toLowerCase(), "Axis")).toBeNull();
    // The same pattern as a debit template still reads.
    expect(matchTemplateRow({ ...generic, tx_type: "debit" } as never, DEBIT.toLowerCase(), "Axis")?.amount).toBe(1450.25);
  });
});

describe("re-reading wrongly ignored messages, once", () => {
  it("brings back only messages nothing reads any more, and queues them for the AI", async () => {
    message("swallowed", DEBIT, "ignored");
    message("balance", BALANCE, "ignored");
    message("by-ai", DEBIT, "ignored", { aiStatus: "ignored" });
    parse.mockImplementation((body: string) => (body === BALANCE ? { type: "balance_inquiry" } : null));
    template.mockResolvedValue(null);

    expect(await rereadSwallowedOnce()).toBe(1);
    expect(row("swallowed")).toMatchObject({ status: "failed", error_message: "unrecognised", ai_status: "queued" });
    expect(row("balance").status).toBe("ignored");
    expect(row("by-ai").status).toBe("ignored");

    // Never again.
    message("later", DEBIT, "ignored");
    expect(await rereadSwallowedOnce()).toBe(0);
    expect(row("later").status).toBe("ignored");
  });
});

describe("correcting a message", () => {
  it("turns the correction into a reading", () => {
    expect(correctionToParsed({ type: "debit", amount: 1450.25, merchant: " Streamflix ", last4: "xx4821" }, "AX-AXISBK-S", DATE)).toMatchObject({
      amount: 1450.25,
      merchant: "Streamflix",
      cardLast4: "4821",
      date: "2026-12-01",
      type: "debit",
      skip: false,
    });
  });

  it("adds an ignored message to Catch Up through the scan's path", async () => {
    message("m1", DEBIT, "ignored", { aiStatus: "queued" });
    processResults.mockImplementation(async (_u: string, items: { pendingSmsId: string }[]) => {
      // What the path sees: the message is no longer ignored or waiting for the AI.
      expect(row(items[0].pendingSmsId)).toMatchObject({ status: "pending", ai_status: null });
      return { created: 1, credits: 0, skipped: 0, errors: [], itemResults: [{ pendingSmsId: items[0].pendingSmsId, appliedRuleIds: null, expenseId: "e1" }] };
    });

    const res = await addCorrectedToCatchUp(
      { pendingSmsId: "m1", body: DEBIT, address: "AX-TESTBK", smsDate: DATE },
      { type: "debit", amount: 1450.25, merchant: "Streamflix", last4: null },
    );

    expect(res).toEqual({ kind: "added", expenseId: "e1" });
    const items = processResults.mock.calls[0][1];
    expect(items[0].parsed).toMatchObject({ amount: 1450.25, merchant: "Streamflix", type: "debit" });
    expect(items[0].rawBody).toBe(DEBIT);
  });

  it("finds an unrecognised message by its date and text when the scan kept no id", async () => {
    message("m2", DEBIT, "failed");
    processResults.mockResolvedValue({ created: 1, credits: 0, skipped: 0, errors: [], itemResults: [{ pendingSmsId: "m2", appliedRuleIds: null, expenseId: "e2" }] });
    const res = await addCorrectedToCatchUp(
      { pendingSmsId: null, body: DEBIT, address: null, smsDate: DATE },
      { type: "credit", amount: 10, merchant: null, last4: null },
    );
    expect(res).toEqual({ kind: "added", expenseId: "e2" });
    expect(processResults.mock.calls[0][1][0].pendingSmsId).toBe("m2");
  });

  it("points to the transaction a message already became, and doesn't add another", async () => {
    mockDb
      .prepare(
        `INSERT INTO expenses (id, user_id, amount, currency, date, nature, status, source) VALUES ('e9', ?, 100, 'INR', '2026-12-01', 'realized', 'pending_review', 'sms_auto')`,
      )
      .run(U);
    message("m3", DEBIT, "processed", { expenseId: "e9" });
    const res = await addCorrectedToCatchUp(
      { pendingSmsId: "m3", body: DEBIT, address: null, smsDate: DATE },
      { type: "debit", amount: 1, merchant: null, last4: null },
    );
    expect(res).toEqual({ kind: "already", expenseId: "e9" });
    expect(processResults).not.toHaveBeenCalled();
  });

  it("says why when Arth doesn't add it", async () => {
    message("m4", DEBIT, "ignored");
    processResults.mockResolvedValue({ created: 0, credits: 0, skipped: 1, errors: [], itemResults: [{ pendingSmsId: "m4", appliedRuleIds: null, expenseId: null }] });
    const res = await addCorrectedToCatchUp(
      { pendingSmsId: "m4", body: DEBIT, address: null, smsDate: DATE },
      { type: "debit", amount: 5, merchant: null, last4: null },
    );
    expect(res.kind).toBe("not_added");
  });

  it("a message Arth recorded with no transaction of its own (a card bill turned transfer) is left alone", async () => {
    message("m6", DEBIT, "processed");
    const res = await addCorrectedToCatchUp({ pendingSmsId: "m6", body: DEBIT, address: null, smsDate: DATE }, { type: "debit", amount: 5, merchant: null, last4: null });
    expect(res).toEqual({ kind: "already", expenseId: null });
    expect(processResults).not.toHaveBeenCalled();
    const q = await queueForAi({ pendingSmsId: "m6", body: DEBIT, address: null, smsDate: DATE });
    expect(q.already).toBe(true);
    expect(row("m6").status).toBe("processed");
  });

  it("a message whose transaction was rejected can be read again", async () => {
    mockDb
      .prepare(
        `INSERT INTO expenses (id, user_id, amount, currency, date, nature, status, source) VALUES ('e7', ?, 100, 'INR', '2026-12-01', 'realized', 'rejected', 'sms_auto')`,
      )
      .run(U);
    message("m7", DEBIT, "processed", { expenseId: "e7" });
    processResults.mockResolvedValue({ created: 1, credits: 0, skipped: 0, errors: [], itemResults: [{ pendingSmsId: "m7", appliedRuleIds: null, expenseId: "e8" }] });
    const res = await addCorrectedToCatchUp({ pendingSmsId: "m7", body: DEBIT, address: null, smsDate: DATE }, { type: "debit", amount: 5, merchant: null, last4: null });
    expect(res).toEqual({ kind: "added", expenseId: "e8" });
  });

  it("takes the account digits from the message, and keeps out an account the person ignored", async () => {
    const onAccount = "Rs 640.00 debited from A/c XX4821 on 01-12-26 to Test Cafe - Test Bank";
    expect(digitsInMessage(onAccount)).toBe("4821");
    mockStore.set("ignored_accounts", JSON.stringify([{ bank: "Unknown", digits: "4821" }]));
    message("m8", onAccount, "ignored");
    const res = await addCorrectedToCatchUp({ pendingSmsId: "m8", body: onAccount, address: "XY-NOBANK", smsDate: DATE }, { type: "debit", amount: 640, merchant: null, last4: null });
    expect(res.kind).toBe("not_added");
    expect(processResults).not.toHaveBeenCalled();
  });

  it("refuses an amount of zero", async () => {
    const res = await addCorrectedToCatchUp({ pendingSmsId: null, body: DEBIT, address: null, smsDate: DATE }, { type: "debit", amount: 0, merchant: null, last4: null });
    expect(res.kind).toBe("not_added");
  });
});

describe("handing a message to the AI", () => {
  it("queues it as Unrecognised", async () => {
    message("m5", DEBIT, "ignored");
    const q = await queueForAi({ pendingSmsId: "m5", body: DEBIT, address: null, smsDate: DATE });
    expect(q).toEqual({ id: "m5", already: false, expenseId: null });
    expect(row("m5")).toMatchObject({ status: "failed", error_message: "unrecognised", ai_status: "queued" });
  });

  it("keeps a message no scan kept, so the AI can read it", async () => {
    const q = await queueForAi({ pendingSmsId: null, body: "One-time code 000000 - Test Bank", address: "AX-TESTBK", smsDate: DATE });
    expect(row(q.id)).toMatchObject({ status: "failed", ai_status: "queued" });
  });
});

it("templateSourcesOf tells your templates from built-in ones", async () => {
  const cols = (mockDb.prepare(`PRAGMA table_info(sms_template_patterns)`).all() as { name: string }[]).map((c) => c.name);
  const base: Record<string, unknown> = { bank_name: "Test", template_id: "t", pattern_regex: "x", tx_type: "debit", priority: 100, source_version: "test" };
  for (const [id, source] of [["mine", "user"], ["built", "system"]]) {
    const r: Record<string, unknown> = { ...base, id, source };
    if (cols.includes("user_id")) r.user_id = U;
    const keys = Object.keys(r).filter((k) => cols.includes(k));
    mockDb.prepare(`INSERT INTO sms_template_patterns (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`).run(...(keys.map((k) => r[k]) as never[]));
  }
  expect(await templateSourcesOf(["mine", "built", "gone"])).toEqual({ mine: "user", built: "system" });
});
