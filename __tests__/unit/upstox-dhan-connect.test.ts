/**
 * Upstox and Dhan: the requests Arth sends and the answers it reads, shaped like the samples in each
 * broker's API docs (upstox.com/developer/api-documentation, docs.dhanhq.co, read 2026-12-09). Nobody
 * could test these against a real account before release, so the field names are pinned here.
 * All values are made up.
 */

const mockKv = new Map<string, unknown>();
jest.mock("react-native-mmkv", () => ({
  MMKV: jest.fn().mockImplementation(() => ({
    getBoolean: (k: string) => mockKv.get(k) as boolean | undefined,
    getNumber: (k: string) => mockKv.get(k) as number | undefined,
    getString: (k: string) => mockKv.get(k) as string | undefined,
    set: (k: string, v: unknown) => void mockKv.set(k, v),
    delete: (k: string) => void mockKv.delete(k),
    contains: (k: string) => mockKv.has(k),
    getAllKeys: () => [...mockKv.keys()],
  })),
}));
const mockSecure = new Map<string, string>();
jest.mock("expo-secure-store", () => ({
  setItemAsync: async (k: string, v: string) => void mockSecure.set(k, v),
  getItemAsync: async (k: string) => mockSecure.get(k) ?? null,
  deleteItemAsync: async (k: string) => void mockSecure.delete(k),
}));

import {
  connectUpstox,
  getCachedUpstoxFunds,
  getUpstoxCredentials,
  getUpstoxDayRecords,
  isUpstoxConnected,
  mapUpstoxHoldings,
  readUpstoxAnswer,
  syncUpstoxData,
  upstoxFundsFrom,
  upstoxTokenExpiry,
} from "../../services/upstox-connect";
import {
  connectDhan,
  dhanFundsFrom,
  dhanTokenExpiry,
  getDhanCredentials,
  isDhanConnected,
  mapDhanHoldings,
  readDhanAnswer,
  syncDhanData,
} from "../../services/dhan-connect";
import { holdingsMap, mapDhanTrades, mapUpstoxTrades } from "../../services/broker-history/api-map";
import { dhanHoldingRow, upstoxHoldingRow } from "../../services/portfolio-rows";

// A made-up base32 secret (16 bytes).
const SECRET = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";

type Call = { url: string; init: { method?: string; headers?: Record<string, string>; body?: string } };
let calls: Call[];
const respond = (status: number, body: unknown) => ({ status, json: async () => body });

beforeEach(() => {
  mockKv.clear();
  mockSecure.clear();
  calls = [];
});

// ─── Upstox ───────────────────────────────────────────────────────────────────

const UPSTOX_HOLDING = {
  isin: "INE000A01011",
  cnc_used_quantity: 0,
  collateral_type: "WC",
  company_name: "EXAMPLE LIMITED",
  haircut: 0.2,
  product: "D",
  quantity: 10,
  trading_symbol: "EXAMPLE",
  tradingsymbol: "EXAMPLE",
  last_price: 120.5,
  close_price: 118,
  pnl: 205,
  day_change: 2.5,
  day_change_percentage: 2.1186,
  instrument_token: "NSE_EQ|INE000A01011",
  average_price: 100,
  collateral_quantity: 0,
  collateral_update_quantity: 0,
  t1_quantity: 2,
  exchange: "NSE",
};
const UPSTOX_TOKEN = {
  email: "someone@example.com",
  exchanges: ["NSE", "BSE"],
  products: ["D", "I"],
  broker: "UPSTOX",
  user_id: "AB1234",
  user_name: "Test User",
  order_types: ["MARKET", "LIMIT"],
  user_type: "individual",
  poa: false,
  is_active: true,
  access_token: "tok-1",
  extended_token: "ext-1",
};
const FUNDS = { status: "success", data: { equity: { used_margin: 0, payin_amount: 0, span_margin: 0, adhoc_margin: 0, notional_cash: 0, available_margin: 5432.1, exposure_margin: 0 }, commodity: {} } };

describe("Upstox answers", () => {
  it("reads holdings by the documented field names", () => {
    const [h] = mapUpstoxHoldings([UPSTOX_HOLDING]);
    expect(h).toMatchObject({ trading_symbol: "EXAMPLE", isin: "INE000A01011", quantity: 10, t1_quantity: 2, average_price: 100, last_price: 120.5, pnl: 205 });
    const row = upstoxHoldingRow(h);
    expect(row.value).toBeCloseTo(1205);
    expect(row.dayChangePct).toBeCloseTo(2.1186);
    expect(row.details.join(" ")).toContain("2 pending");
  });
  it("falls back to tradingsymbol and leaves out empty rows", () => {
    const rows = mapUpstoxHoldings([{ ...UPSTOX_HOLDING, trading_symbol: undefined }, { ...UPSTOX_HOLDING, quantity: 0, t1_quantity: 0 }]);
    expect(rows).toHaveLength(1);
    expect(rows[0].trading_symbol).toBe("EXAMPLE");
  });
  it("takes funds from data.equity.available_margin", () => {
    expect(upstoxFundsFrom(FUNDS.data)).toBe(5432.1);
    expect(upstoxFundsFrom({})).toBeNull();
  });
  it("reads the error envelope, and UDAPI100050 as an ended login", () => {
    const p = readUpstoxAnswer(401, { status: "error", errors: [{ error_code: "UDAPI100050", message: "Invalid token used to access API", property_path: null, invalid_value: null }] });
    expect(p).toMatchObject({ ok: false, sessionEnded: true, code: "UDAPI100050" });
    expect(readUpstoxAnswer(200, { status: "success", data: [] }).ok).toBe(true);
    expect(readUpstoxAnswer(503, { status: "error", errors: [{ error_code: "UDAPI100072", message: "closed" }] }).sessionEnded).toBe(false);
  });
  it("ends a login at 3:30 am IST (22:00 UTC), a few minutes early", () => {
    const evening = Date.parse("2026-12-09T14:30:00Z"); // 8 pm IST
    expect(new Date(upstoxTokenExpiry(evening)).toISOString()).toBe("2026-12-09T21:55:00.000Z");
    const night = Date.parse("2026-12-09T22:10:00Z"); // 3:40 am IST
    expect(new Date(upstoxTokenExpiry(night)).toISOString()).toBe("2026-12-10T21:55:00.000Z");
  });
  it("maps today's trades: I is intraday, the time from exchange_timestamp", () => {
    const trades = mapUpstoxTrades(
      [
        { exchange: "NSE", product: "D", trading_symbol: "EXAMPLE", instrument_token: "NSE_EQ|INE000A01011", order_type: "LIMIT", transaction_type: "BUY", quantity: 3, exchange_order_id: "x1", order_id: "o1", exchange_timestamp: "09-Dec-2026 10:15:30", average_price: 101.5, trade_id: "t1", order_ref_id: "", order_timestamp: "09-Dec-2026 10:15:29" },
        { exchange: "NFO", product: "I", tradingsymbol: "EXFUT", transaction_type: "SELL", quantity: 50, average_price: 20, trade_id: "t2", order_id: "o2", exchange_timestamp: "09-Dec-2026 11:00:00" },
        { exchange: "NSE", transaction_type: "BUY", quantity: 1, average_price: 1, trade_id: "", trading_symbol: "SKIP" },
      ],
      "2026-12-09",
    );
    expect(trades).toEqual([
      expect.objectContaining({ segment: "EQ", symbol: "EXAMPLE", product: "CNC", side: "buy", quantity: 3, price: 101.5, tradeDate: "2026-12-09", tradeTime: "10:15:30", orderId: "o1", tradeId: "t1" }),
      expect.objectContaining({ segment: "FO", symbol: "EXFUT", product: "MIS", side: "sell" }),
    ]);
  });
});

/** Tokens are numbered on from `issued`, so a reinstall never hands out the ended tok-1 again. */
function installUpstox(opts: { fundsClosed?: boolean; tokenEnds?: boolean; issued?: number } = {}) {
  let logins = 0;
  const valid = new Set<string>(["tok-1"]);
  let ended = !!opts.tokenEnds;
  (global as { fetch: unknown }).fetch = jest.fn(async (url: string, init: Call["init"] = {}) => {
    calls.push({ url, init });
    if (url.endsWith("/v2/totp-login/authorization/token")) {
      logins += 1;
      const token = `tok-${logins + (opts.issued ?? 0)}`;
      valid.add(token);
      return respond(200, { ...UPSTOX_TOKEN, access_token: token });
    }
    const token = (init.headers?.Authorization ?? "").replace("Bearer ", "");
    if (!valid.has(token) || (ended && token === "tok-1")) {
      return respond(401, { status: "error", errors: [{ error_code: "UDAPI100050", message: "Invalid token used to access API" }] });
    }
    if (url.endsWith("/v2/portfolio/long-term-holdings")) return respond(200, { status: "success", data: [UPSTOX_HOLDING] });
    if (url.includes("/v2/user/get-funds-and-margin")) {
      return opts.fundsClosed
        ? respond(503, { status: "error", errors: [{ error_code: "UDAPI100072", message: "The Funds service is accessible from 5:30 AM to 12:00 AM IST daily" }] })
        : respond(200, FUNDS);
    }
    if (url.endsWith("/v2/order/trades/get-trades-for-day")) return respond(200, { status: "success", data: [] });
    return respond(404, {});
  });
  return () => logins;
}

describe("Upstox login and sync", () => {
  it("logs in with x-api-key and a JSON body of totp and pin, then saves the details", async () => {
    installUpstox();
    await connectUpstox({ apiKey: " key-1 ", pin: "123456", totpSecret: SECRET.toLowerCase() });
    const login = calls[0];
    expect(login.url).toBe("https://api.upstox.com/v2/totp-login/authorization/token");
    expect(login.init.method).toBe("POST");
    expect(login.init.headers).toMatchObject({ "x-api-key": "key-1", "Content-Type": "application/json", Accept: "application/json" });
    const body = JSON.parse(login.init.body ?? "{}");
    expect(body.pin).toBe("123456");
    expect(body.totp).toMatch(/^\d{6}$/);
    expect(isUpstoxConnected()).toBe(true);
    expect(await getUpstoxCredentials()).toEqual({ apiKey: "key-1", pin: "123456", totpSecret: SECRET });
  });

  it("saves nothing when Upstox refuses the login", async () => {
    (global as { fetch: unknown }).fetch = jest.fn(async () =>
      respond(401, { status: "error", errors: [{ error_code: "UDAPI100098", message: "TOTP is not enabled for this user" }] }),
    );
    await expect(connectUpstox({ apiKey: "k", pin: "123456", totpSecret: SECRET })).rejects.toThrow(/TOTP isn't turned on/);
    expect(isUpstoxConnected()).toBe(false);
    expect(await getUpstoxCredentials()).toBeNull();
  });

  it("syncs holdings and funds with the Bearer token", async () => {
    installUpstox();
    await connectUpstox({ apiKey: "k", pin: "123456", totpSecret: SECRET });
    const r = await syncUpstoxData();
    expect(r.holdings).toHaveLength(1);
    expect(r.funds).toBe(5432.1);
    expect(r.portfolioTotal).toBeCloseTo(1205);
    const holdingsCall = calls.find((c) => c.url.endsWith("/long-term-holdings"));
    expect(holdingsCall?.init.headers).toMatchObject({ Authorization: "Bearer tok-1", Accept: "application/json" });
    expect(calls.some((c) => c.url.endsWith("/user/get-funds-and-margin?segment=SEC"))).toBe(true);
  });

  it("logs in again once when the token has ended, and keeps the last funds while Upstox's funds service is closed", async () => {
    let logins = installUpstox();
    await connectUpstox({ apiKey: "k", pin: "123456", totpSecret: SECRET });
    await syncUpstoxData();
    expect(getCachedUpstoxFunds()).toBe(5432.1);

    logins = installUpstox({ tokenEnds: true, fundsClosed: true, issued: 1 });
    const r = await syncUpstoxData();
    expect(logins()).toBe(1);
    expect(r.holdings).toHaveLength(1);
    expect(r.funds).toBe(5432.1);
  });

  it("reads today's trades for the daily capture", async () => {
    installUpstox();
    await connectUpstox({ apiKey: "k", pin: "123456", totpSecret: SECRET });
    const d = await getUpstoxDayRecords();
    expect(d.trades).toEqual([]);
    expect(d.holdings).toHaveLength(1);
  });
});

// ─── Dhan ─────────────────────────────────────────────────────────────────────

const DHAN_HOLDING = {
  exchange: "ALL",
  tradingSymbol: "EXAMPLE",
  securityId: "1234",
  isin: "INE000A01011",
  totalQty: 12,
  dpQty: 10,
  t1Qty: 2,
  mtf_t1_qty: 0,
  mtf_qty: 0,
  availableQty: 12,
  collateralQty: 0,
  avgCostPrice: 100,
  lastTradedPrice: 110,
};
const DHAN_FUNDS = {
  dhanClientId: "1000000001",
  availabelBalance: 2500.75,
  sodLimit: 2500.75,
  collateralAmount: 0,
  receiveableAmount: 0,
  utilizedAmount: 0,
  blockedPayoutAmount: 0,
  withdrawableBalance: 2500.75,
};
const DHAN_LOGIN = {
  dhanClientId: "1000000001",
  dhanClientName: "TEST USER",
  dhanClientUcc: "ABCD12345E",
  givenPowerOfAttorney: false,
  accessToken: "jwt-1",
  expiryTime: "2026-12-10T09:00:00.000",
};

describe("Dhan answers", () => {
  it("reads holdings by the documented field names; totalQty already includes T1", () => {
    const [h] = mapDhanHoldings([DHAN_HOLDING]);
    expect(h).toMatchObject({ tradingSymbol: "EXAMPLE", totalQty: 12, t1Qty: 2, avgCostPrice: 100, lastTradedPrice: 110 });
    const row = dhanHoldingRow(h);
    expect(row.value).toBeCloseTo(1320);
    expect(row.pnl?.amount).toBeCloseTo(120);
  });
  it("reads funds from availabelBalance, Dhan's own spelling", () => {
    expect(dhanFundsFrom(DHAN_FUNDS)).toBe(2500.75);
    expect(dhanFundsFrom({ availableBalance: 3 })).toBe(3);
    expect(dhanFundsFrom(null)).toBeNull();
  });
  it("reads the error shape, and DH-901 as an ended login", () => {
    expect(readDhanAnswer(401, { errorType: "Invalid_Authentication", errorCode: "DH-901", errorMessage: "Client ID or user generated access token is invalid or expired." })).toMatchObject({ ok: false, sessionEnded: true });
    expect(readDhanAnswer(200, [DHAN_HOLDING]).ok).toBe(true);
    expect(readDhanAnswer(400, { errorType: "Input_Exception", errorCode: "DH-905", errorMessage: "Missing required fields" }).sessionEnded).toBe(false);
  });
  it("reads expiryTime as Indian time, never later than a day", () => {
    const now = Date.parse("2026-12-09T09:00:00+05:30");
    expect(new Date(dhanTokenExpiry("2026-12-10T09:00:00.000", now)).toISOString()).toBe(new Date(Date.parse("2026-12-10T08:55:00+05:30")).toISOString());
    expect(dhanTokenExpiry("2027-06-01T09:00:00.000", now)).toBe(now + 24 * 3600_000 - 5 * 60_000);
    expect(dhanTokenExpiry("not a date", now)).toBe(now + 23 * 3600_000);
  });
  it("maps today's trades from the trade book", () => {
    const trades = mapDhanTrades(
      [
        { dhanClientId: "1000000001", orderId: "o1", exchangeOrderId: "x1", exchangeTradeId: "t1", transactionType: "BUY", exchangeSegment: "NSE_EQ", productType: "CNC", orderType: "LIMIT", tradingSymbol: "EXAMPLE", customSymbol: "Example Ltd", securityId: "1234", tradedQuantity: 4, tradedPrice: 99.5, createTime: "2026-12-09 10:20:00", updateTime: "2026-12-09 10:20:01", exchangeTime: "2026-12-09 10:20:01", drvExpiryDate: "", drvOptionType: null, drvStrikePrice: 0 },
        { orderId: "o2", exchangeTradeId: "t2", transactionType: "SELL", exchangeSegment: "NSE_FNO", productType: "INTRADAY", tradingSymbol: "EXFUT", tradedQuantity: 50, tradedPrice: 20, exchangeTime: "2026-12-09 11:00:00" },
      ],
      "2026-12-09",
    );
    expect(trades).toEqual([
      expect.objectContaining({ segment: "EQ", symbol: "EXAMPLE", exchange: "NSE", product: "CNC", side: "buy", quantity: 4, price: 99.5, tradeTime: "10:20:01", tradeId: "t1", orderId: "o1" }),
      expect.objectContaining({ segment: "FO", symbol: "EXFUT", product: "MIS", side: "sell" }),
    ]);
  });
  it("counts each holding once in the capture's holdings check", () => {
    expect(holdingsMap([DHAN_HOLDING], "tradingSymbol", null, "totalQty")).toEqual({ EXAMPLE: 12 });
    expect(holdingsMap([UPSTOX_HOLDING], "trading_symbol", null)).toEqual({ EXAMPLE: 10 });
  });
});

function installDhan(opts: { tokenEnds?: boolean; noHoldings?: boolean; issued?: number } = {}) {
  let logins = 0;
  (global as { fetch: unknown }).fetch = jest.fn(async (url: string, init: Call["init"] = {}) => {
    calls.push({ url, init });
    if (url.startsWith("https://auth.dhan.co/app/generateAccessToken?")) {
      logins += 1;
      return respond(200, { ...DHAN_LOGIN, accessToken: `jwt-${logins + (opts.issued ?? 0)}` });
    }
    const token = init.headers?.["access-token"];
    if (!token || (opts.tokenEnds && token === "jwt-1")) {
      return respond(401, { errorType: "Invalid_Authentication", errorCode: "DH-901", errorMessage: "Client ID or user generated access token is invalid or expired." });
    }
    if (url === "https://api.dhan.co/v2/holdings") {
      return opts.noHoldings
        ? respond(500, { errorType: "Holding_Error", errorCode: "DH-1111", errorMessage: "No holdings available" })
        : respond(200, [DHAN_HOLDING]);
    }
    if (url === "https://api.dhan.co/v2/fundlimit") return respond(200, DHAN_FUNDS);
    if (url === "https://api.dhan.co/v2/trades") return respond(200, []);
    return respond(404, {});
  });
  return () => logins;
}

describe("Dhan login and sync", () => {
  it("logs in with client ID, PIN and a 6-digit code as query parameters on a POST", async () => {
    installDhan();
    await connectDhan({ clientId: " 1000000001 ", pin: "1234", totpSecret: SECRET });
    const u = new URL(calls[0].url);
    expect(`${u.origin}${u.pathname}`).toBe("https://auth.dhan.co/app/generateAccessToken");
    expect(calls[0].init.method).toBe("POST");
    expect(u.searchParams.get("dhanClientId")).toBe("1000000001");
    expect(u.searchParams.get("pin")).toBe("1234");
    expect(u.searchParams.get("totp")).toMatch(/^\d{6}$/);
    expect(isDhanConnected()).toBe(true);
    expect(await getDhanCredentials()).toEqual({ clientId: "1000000001", pin: "1234", totpSecret: SECRET });
  });

  it("saves nothing when Dhan refuses the login", async () => {
    (global as { fetch: unknown }).fetch = jest.fn(async () => respond(400, { status: "error", remarks: "Invalid TOTP" }));
    await expect(connectDhan({ clientId: "1", pin: "1234", totpSecret: SECRET })).rejects.toThrow(/Invalid TOTP/);
    expect(isDhanConnected()).toBe(false);
    expect(await getDhanCredentials()).toBeNull();
  });

  it("syncs holdings and funds with the access-token header, logging in again once on DH-901", async () => {
    installDhan();
    await connectDhan({ clientId: "1000000001", pin: "1234", totpSecret: SECRET });
    const logins = installDhan({ tokenEnds: true, issued: 1 });
    const r = await syncDhanData();
    expect(logins()).toBe(1);
    expect(r.funds).toBe(2500.75);
    expect(r.portfolioTotal).toBeCloseTo(1320);
    expect(calls.filter((c) => c.url === "https://api.dhan.co/v2/holdings").map((c) => c.init.headers?.["access-token"])).toEqual(["jwt-1", "jwt-2"]);
  });

  it("treats Dhan's no-holdings answer as an empty demat, not a failure", async () => {
    installDhan({ noHoldings: true });
    await connectDhan({ clientId: "1000000001", pin: "1234", totpSecret: SECRET });
    const r = await syncDhanData();
    expect(r.holdings).toEqual([]);
    expect(r.funds).toBe(2500.75);
  });
});
