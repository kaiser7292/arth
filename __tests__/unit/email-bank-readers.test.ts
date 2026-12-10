/**
 * Bank alert email layouts. Every example is made up: invented digits, amounts, names, merchants
 * and references, in the wording of each bank's real alert emails.
 */
import { LAYOUT_NAMES, parseDay, parseTime, readWithBankLayouts, splitInfo } from "../../services/email/alerts/bank-readers";
import { readAlert } from "../../services/email/alerts/read-alert";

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

type Want = Record<string, unknown>;
const READS: [layout: string, org: string, text: string, want: Want][] = [
  ["icici_card_spend", "icici", "Dear Customer,\n\nYour ICICI Bank Credit Card XX1111 has been used for a transaction of INR 1,234.50 on Dec 05, 2026 at 14:05:09. Info: DEMO STORE. The Available Credit Limit on your card is INR 1,00,000.00 and Total Credit Limit is INR 2,00,000.00.", { amount: 1234.5, last4: "1111", date: "2026-12-05", time: "14:05:09", merchant: "DEMO STORE", direction: "debit", accountType: "credit_card", availableLimit: 100000 }],
  ["icici_card_spend", "icici", "Your ICICI Bank Credit Card XX1111 has been used for a transaction of Rs 99.00 on November 07, 2022; 09:01:02. Info: DEMO CAFE\\. The Available Credit Limit on your card is Rs 5,000.00 and", { amount: 99, date: "2022-11-07", merchant: "DEMO CAFE" }],
  ["icici_card_payment", "icici", "We have received payment of INR 12,000.00 on your ICICI Bank Credit Card account 4000 XXXX XXXX 1111 on 03-Dec-2026. Looking forward", { amount: 12000, last4: "1111", direction: "credit", type: "payment_received", date: "2026-12-03" }],
  ["icici_card_payment_old", "icici", "Payment of INR 5000.00 towards ICICI Bank Credit Card XX1111 has been received through UPI on July 04, 2024. Thank you.", { amount: 5000, type: "payment_received", date: "2024-07-04" }],
  ["icici_card_si_paid", "icici", "We have successfully processed your payment of INR 199.00 towards DEMO STREAMING, with Standing Instruction ABC123xyz, on 05/12/2026, through your ICICI Bank Credit Card 1111. Click here", { amount: 199, type: "standing_instruction", merchant: "DEMO STREAMING", date: "2026-12-05" }],
  ["icici_card_refund", "icici", "We have received merchant credit refund on your ICICI Bank Credit Card XX1111 for INR 250 on March 02, 2023 from DEMO APPS. We wish", { amount: 250, type: "refund", direction: "credit", merchant: "DEMO APPS" }],
  ["icici_card_reversal", "icici", "the reversal of INR 40.00 has been done on your ICICI Bank Credit Card XX1111 on December 01, 2025. For any", { amount: 40, type: "refund", date: "2025-12-01" }],
  ["icici_imobile_payment", "icici", "You have made a payment of ₹ 2,500.00 using iMobile Pay towards TEST PERSON from your Account XXXXXXXXX222 . The payment was initiated through Transaction ID : 600000000001 on Aug 03, 2025 at 18:20 hours.", { amount: 2500, last4: "222", merchant: "TEST PERSON", referenceNo: "600000000001", time: "18:20:00", accountType: "savings" }],
  ["icici_imobile_upi", "icici", "You have successfully made a UPI payment of ₹10,000 using the iMobile app to DEMO BROKING LIMITED. The payment was initiated from your ICICI bank account XXXXXXXX2222 through transaction ID 600000000002 on Nov 02, 2026 at 09:15 AM.", { amount: 10000, type: "upi_debit", time: "09:15:00", paymentMode: "upi" }],
  ["icici_imobile_imps", "icici", "You have made an online IMPS payment of Rs 1,500.00 towards TEST PERSON on May 06, 2025 at 07:30 p.m. from your ICICI Bank Savings Account XXXX2222. The Transaction ID is 600000000003.", { amount: 1500, time: "19:30:00", referenceNo: "600000000003" }],
  ["icici_debit_card", "icici", "A purchase of Rs. 1,200.00 has been made using your Debit Card linked to ICICI Bank Account XX222 on 06-Jun-25. Info: DEMO MART . The Available Balance in your account is Rs. 5,000.00.", { amount: 1200, date: "2025-06-06", merchant: "DEMO MART", balance: 5000, paymentMode: "debit_card" }],
  ["icici_account_move", "icici", "Your ICICI Bank Account XX222 has been credited with INR 12 on 30-Sep-26. Info: XX222:Int.Pd:01-07-2026 to 30-09-2026. NEVER SHARE", { amount: 12, direction: "credit", date: "2026-09-30" }],
  ["hdfc_card_debit", "hdfc", "Greetings from HDFC Bank! Rs.450.00 is debited from your HDFC Bank Credit Card ending 3333 towards DEMO FOODS on 12 Apr, 2026 at 20:10:11. To know", { amount: 450, last4: "3333", merchant: "DEMO FOODS", date: "2026-04-12", time: "20:10:11" }],
  ["hdfc_card_debit", "hdfc", "We would like to inform you that Rs. 99.00 has been debited from your HDFC Bank Credit Card ending 3333 towards DEMO SHOP on 05 Dec, 2026 at 10:00:00. To check", { amount: 99, date: "2026-12-05" }],
  ["hdfc_card_used", "hdfc", "Thank you for using your HDFC Bank Credit Card ending 3333 for Rs 350.00 at Demo*Store on 25-03-2024 13:14:15. Authorization code:- 123456 After the above transaction, the available balance on your card is Rs 45000.00 and the total", { amount: 350, availableLimit: 45000, date: "2024-03-25" }],
  ["hdfc_card_made", "hdfc", "Thank you for using your HDFC Bank Credit Card ending in 3333.You made a transaction of Rs. 120.00 at DEMO CAFE on 01-11-2026 08:09:10. Authorization code: 654321", { amount: 120, merchant: "DEMO CAFE" }],
  ["hdfc_deposit", "hdfc", "Amount received: INR 1,00,000.00 Account: XX4444 Date: 01-OCT-2026 Reference Details: ABC1234 - DEMO EMPLOYER PVT LTD - Salary Available Balance: INR 1,50,000.00 For real-time", { amount: 100000, direction: "credit", merchant: "DEMO EMPLOYER PVT LTD", referenceNo: "ABC1234", balance: 150000 }],
  ["axis_card_old", "axis", "Thank you for using your credit card no. XX5555 for INR 999 at DEMO FASHION on 08-03-2022 11:12:13 IST. The total credit limit across all your cards is INR 300000 while the available limit is now INR 250000.50.", { amount: 999, availableLimit: 250000.5, date: "2022-03-08" }],
  ["axis_card_older", "axis", "Thank you for using your Card no. XX5555 for INR 100 at DEMO PAY on 01-03-22 10:11:12. The total credit limit on your card is INR 50000, while the available limit is INR 40000.", { amount: 100, date: "2022-03-01" }],
  ["axis_card_reversed", "axis", "We wish to inform you that the transaction of INR 1500.00 on Axis Bank Credit Card no. XX5555 on 02-11-24 10:00:00 IST at DEMO GROCERY has been reversed. If", { amount: 1500, direction: "credit", type: "refund", merchant: "DEMO GROCERY" }],
  ["axis_card_summary", "axis", "Here's the summary of your Axis Bank Credit Card Transaction: Transaction Amount: INR 750.00 Merchant Name: DEMO ONLINE Axis Bank Credit Card No. XX5555 Date & Time: 09-09-2025, 15:16:17 IST Available Limit*: INR 120000.00 Total Credit Limit*: INR 200000", { amount: 750, merchant: "DEMO ONLINE", time: "15:16:17", availableLimit: 120000 }],
  ["axis_account_old", "axis", "We wish to inform you that your A/c no. XX6666 has been debited with INR 5000.00 on 05-04-2024 10:20:30 IST by UPI/P2M/600000000004/DEMO MERCHANT. To check your available balance, please click here.", { amount: 5000, type: "upi_debit", referenceNo: "600000000004", merchant: "DEMO MERCHANT" }],
  ["axis_account_old", "axis", "your A/c no. XX6666 has been credited with INR 25000.00 on 29-12-2023 at 09:00:00 IST by NEFT/N123456789/DEMO CO. Available balance: INR 30000.00. Should you", { direction: "credit", referenceNo: "N123456789", balance: 30000 }],
  ["axis_account_info", "axis", "INR 800.00 has been debited from A/c no. XX6666 on 03-02-23 at 12:00:00 IST. Info- UPI/P2A/600000000005/TEST PERSON. For any concerns", { amount: 800, date: "2023-02-03", referenceNo: "600000000005", merchant: "TEST PERSON" }],
  ["axis_account_summary", "axis", "Here's the summary of your transaction: Amount Debited: INR 320.00 Account Number: XX6666 Date & Time: 07-12-26, 08:30:00 IST Transaction Info: UPI/P2M/600000000006/DEMO BAKERY If this", { amount: 320, merchant: "DEMO BAKERY", date: "2026-12-07" }],
  ["sbi_neft_in", "sbi", "Credited to Your A/c: XX7777 Amount: INR 5.00 UTR No.: DEMOH00000000001 Date: 27/05/2022 Sent by: DEMO LIMITED Sender Bank IFSC: DEMO0000001", { amount: 5, direction: "credit", referenceNo: "DEMOH00000000001", merchant: "DEMO LIMITED" }],
  ["sbi_inb", "sbi", "Thx for INB txn of Rs.10000 frm A/c X7777 to TEST PERS... Ref IT1ABCDEF1 on 12DEC23.", { amount: 10000, date: "2023-12-12", merchant: "TEST PERS", referenceNo: "IT1ABCDEF1" }],
  ["sbi_yono_transfer", "sbi", "The transaction details are as follows: DescriptionDetails Transaction StatusSuccessful AmountRs.12,000.00 Transaction Number123456789012 Date of Transaction26.12.25 Debit accountx7777 Beneficiary NameTest Person Beneficiary Account Numberx0000", { amount: 12000, date: "2025-12-26", merchant: "Test Person" }],
  ["sbi_cbs", "sbi", "Dear Customer, Your A/C XXXXX127777 has a debit by transfer of Rs 450.00 on 17/10/22. Avl Bal Rs 1,00,000.00.-SBI", { amount: 450, last4: "7777", balance: 100000, date: "2022-10-17" }],
  ["sbi_yono_short", "sbi", "SBI Ac x7777 debited Rs.15,000.00 for transfer to TEST PERSON Ac x0000 dt 03.09.26 Ref 123456789. Not done by you?", { amount: 15000, merchant: "TEST PERSON", date: "2026-09-03" }],
  ["sbi_neft_out", "sbi", "A/c Debited: XX7777 Date: 01/03/2023 UTR No.: SBIN000000000001 Beneficiary Name: TEST PERSON Beneficiary A/c No.: XX0000 Bank IFSC: DEMO0000001 Amount Remitted: INR 1,00,000.00 This", { amount: 100000, referenceNo: "SBIN000000000001" }],
  ["idfc_card_spend", "idfcfirst", "Delicious Purchase! INR 1500.00 spent on your IDFC FIRST BANK Credit Card ending XX8888 at DEMO DINING on 14 SEP 2026. Available Limit: INR 90000.00 . For any", { amount: 1500, date: "2026-09-14", merchant: "DEMO DINING" }],
  ["idfc_card_spend", "idfcfirst", "Transaction Successful! INR 2000.00 spent on your IDFC FIRST Bank Credit Card ending XX8888 at DEMO BRANDS on 10-MAR-2024 at 03:45 PM. Avbl. Credit Limit: Rs. 80000.00. If not", { amount: 2000, time: "15:45:00", availableLimit: 80000 }],
  ["idfc_card_payment", "idfcfirst", "Payment of Rs. 1,000.00 was received on your FIRST Select Credit Card ending with XX8888 on 28 Nov 2026.", { amount: 1000, type: "payment_received", date: "2026-11-28" }],
  ["idfc_card_payment", "idfcfirst", "Payment of Rs. 500.00 was received on your IDFC FIRST Bank Credit Card ending with XX8888 on 15-03-2025. Now", { date: "2025-03-15" }],
  ["kotak_card_spend", "kotak", "A Transaction of INR 1200 has been done on your Kotak Bank Credit Card No.xx9999 at Demo Designs Pvt Ltd on 03-Jun-2025. The available Credit Limit in your Card Account is Rs.40000. You can", { amount: 1200, merchant: "Demo Designs Pvt Ltd", availableLimit: 40000 }],
  ["kotak_card_payment", "kotak", "Thank you for your payment of Rs.500.00 for your Kotak Credit Card ending with xx9999 on 31-May-2025. Available", { amount: 500, type: "payment_received" }],
  ["kotak_card_refund", "kotak", "We have received merchant credit refund on your Kotak Bank Credit Card ending x9999 for INR 700.00 on 02-May-2025 from DEMO DESIGNS PRIV. If there", { amount: 700, type: "refund", merchant: "DEMO DESIGNS PRIV" }],
  ["kotak_imps", "kotak", "Dear TEST PERSON,\n\nWe wish to inform you that your account xx9090 is debited for Rs. 25000.00 on 05-12-26 towards IMPS.\n\nPlease find the details as below:\nBeneficiary Name: TEST PERSON\nBeneficiary Account No: XX0000\nBeneficiary IFSC: DEMO0000001\nIMPS Reference No: 600000000007\nRemarks: rent", { amount: 25000, last4: "9090", date: "2026-12-05", merchant: "TEST PERSON", referenceNo: "600000000007", direction: "debit" }],
  ["kotak_nach_credit", "kotak", "Your account XXXXXXXXXX9090 has been credited with payment received via NACH/ECS as per details below.\n\nRemitter : NACH-DEMO-DIVIDEND\nAmount: Rs.1,234.00\nTransaction date : 01/12/2026\nThank you", { amount: 1234, direction: "credit", merchant: "NACH-DEMO-DIVIDEND", date: "2026-12-01" }],
  ["rbl_card_spend", "rbl", "INR450.00 spent at DEMO*FOOD LTD on RBL Bank credit card (1212) on 07-03-2025.AVL limit- INR150,000.00. Not you?", { amount: 450, last4: "1212", availableLimit: 150000 }],
  ["rbl_card_charge", "rbl", "A charge of INR 12,000.00 has been initiated on your RBL Credit card ending with 1212 at Demo insurance co on 03-05-2023 at 04:05:06 pm IST. Your available limit is INR 100,000.00. Your", { amount: 12000, time: "16:05:06" }],
  ["onecard_spend", "onecard", "Hi, Your Demo One Credit Card ending in 1313 was used to make a payment. Amount: INR 1,999.00 Merchant: DEMO LIVING PRIVATE Date: 27/04/2025 Time: 10:11:12 If you", { amount: 1999, last4: "1313", date: "2025-04-27" }],
  ["dcb_account_move", "dcb", "Your DCB Account Number ***1414 was debited with INR 2000.00 on 18-07-2025 01:02:03 PM IST at VS/123456789012/13:02:03/DEMO SHOP/CITY 12 . Available Bal is INR 3000.00 For", { amount: 2000, time: "13:02:03", merchant: "DEMO SHOP", paymentMode: "debit_card", balance: 3000 }],
  ["dcb_account_move", "dcb", "Your account number ***1414 is credited by INR 10.00 on 01-06-2025 09:00:00 AM IST . Available Bal is INR 3010.00 For clarification", { amount: 10, direction: "credit", merchant: null }],
  ["pluxee_spend", "wallet:pluxee.in", "TRANSACTIONS RECEIPT Transaction confirmation on your Pluxee Card Dear TEST, You’ve made a payment of ₹123.45 at DEMO CAFE . Please call 18000000000 if this was not made by you. ₹ 123.45 Successfully paid Receipt ID: 100001 | 13:05,02 Dec | DEMO CAFE | Meal 600000-xxxxxx-4242 | ₹ 123.45 Total Amount ₹ 123.45 Updated Account Balance | ₹1000.55", { amount: 123.45, last4: "4242", merchant: "DEMO CAFE", time: "13:05:00", balance: 1000.55, accountType: "wallet", direction: "debit" }],
];

const INFOS: [layout: string, org: string, text: string][] = [
  ["pluxee_load", "wallet:pluxee.in", "Dear TEST Your Pluxee Card has been successfully loaded with ₹1000 towards Meal Wallet on Tue Dec 01 2026 20:00:00. Your current Meal Wallet Balance is Rs.1000.00"],
  ["icici_fastag", "icici", "Transaction of ₹ 50.00 ICICI Bank FASTag 12345678 Linked to vehicle: XX00XX0000 On: Dec 01, 2026 At: 01:02:03 p.m Toll Plaza: Demo Plaza Available balance: ₹ 100.00"],
  ["icici_info", "icici", "Dear Customer, We are unable to reach you to confirm the transaction of INR 999.00 made through your ICICI Bank Credit Card XX1111 on SEP 01, 2024."],
  ["icici_si_due", "icici", "Your payment of INR 199.00 towards DEMO STREAMING through Standing Instruction ABC123 is due on 10/12/2026 and will be debited from your ICICI Bank Credit Card 1111."],
  ["hdfc_declined", "hdfc", "We noticed that a transaction of Rs.300.00 on your HDFC Bank Credit Card 3333 was declined at DEMO LLP."],
  ["axis_info", "axis", "We wish to inform you that payment of INR 500.00 for DEMO PRO will be auto debited via Axis Bank Card No. XX5555 by 10-12-2026."],
  ["sbi_info", "sbi", "Dear customer, hold for Rs. 10,000.00 has been removed from account no. XXXXX127777. If not requested, please contact your branch-SBI"],
  ["idfc_info", "idfcfirst", "We have updated the daily limit for domestic/international transactions on your IDFC FIRST Bank Credit Card ending XX8888 as per your request."],
  ["rbl_payment", "rbl", "Hi TEST, Following are your payment details: Amount: INR 500.00 Date: Mar 01, 2025 Card No.: (XXXX12)"],
  ["rbl_info", "rbl", "Transaction settings on your RBL Bank Credit Card (XX12) have been updated successfully as per your preference."],
  ["paytm_bill", "wallet:paytm.com", "Credit Card Bill Due Card Provider Demo Bank Credit Card Card Number XXXX XXXX XXXX 0000 Total Amount Due ₹1000.00"],
];

describe("bank alert layouts", () => {
  it.each(READS)("%s reads its layout", (layout, org, text, want) => {
    const r = readWithBankLayouts(org, text);
    expect(r.kind).toBe("read");
    if (r.kind !== "read") return;
    expect(r.read.layout).toBe(layout);
    expect(r.read).toMatchObject(want);
  });

  it.each(INFOS)("%s is recognised as not a transaction", (layout, org, text) => {
    const r = readWithBankLayouts(org, text);
    expect(r).toMatchObject({ kind: "info", layout });
  });

  it("has a made-up example for every layout", () => {
    const covered = new Set([...READS.map((r) => r[0]), ...INFOS.map((r) => r[0])]);
    expect(LAYOUT_NAMES.filter((n) => !covered.has(n))).toEqual([]);
  });

  it.each(READS)("%s reads its own kept sentence the same way", (_layout, org, text) => {
    const first = readWithBankLayouts(org, text);
    if (first.kind !== "read") throw new Error("not read");
    const again = readWithBankLayouts(org, first.read.sentence);
    expect(again.kind).toBe("read");
    if (again.kind !== "read") return;
    const { sentence: _s1, ...a } = first.read;
    const { sentence: _s2, ...b } = again.read;
    expect(b).toEqual(a);
  });

  it("stays quick on a long email that starts like a layout", () => {
    const long = "your account xx9090 is debited for Rs. 1.00 on 05-12-26 towards IMPS. " + "Beneficiary Name: X ".repeat(20000);
    const t = Date.now();
    readWithBankLayouts("kotak", long);
    expect(Date.now() - t).toBeLessThan(1500);
  });

  it("dates a Pluxee receipt by the year it was sent in", () => {
    const text = READS.find((r) => r[0] === "pluxee_spend")![2];
    const at = (iso: string) => Date.parse(iso);
    expect(readWithBankLayouts("wallet:pluxee.in", text, at("2026-12-02T08:00:00Z"))).toMatchObject({ kind: "read", read: { date: "2026-12-02" } });
    // A December receipt emailed in January belongs to the year before.
    expect(readWithBankLayouts("wallet:pluxee.in", text, at("2027-01-01T05:00:00Z"))).toMatchObject({ kind: "read", read: { date: "2026-12-02" } });
  });

  it("uses only the sender's own layouts", () => {
    expect(readWithBankLayouts("axis", READS[0][2]).kind).toBe("none");
    expect(readWithBankLayouts(null, READS[0][2]).kind).toBe("none");
  });

  it("refuses a foreign-currency amount and keeps the sentence it read", () => {
    const usd = "Your ICICI Bank Credit Card XX1111 has been used for a transaction of USD 20.00 on Dec 05, 2026 at 01:02:03. Info: DEMO AI. The Available Credit Limit on your card is INR 9,000.00 and";
    expect(readAlert(usd, null, { orgId: "icici", bank: "ICICI Bank" })).toEqual({ ok: false, reason: expect.stringContaining("USD") });
    const ok = readAlert(`Dear Customer,\n\n${READS[0][2]}\n\nNever share your OTP.`, null, { orgId: "icici", bank: "ICICI Bank" });
    expect(ok.ok).toBe(true);
    if (!ok.ok) return;
    expect(ok.reading).toMatchObject({ reader: "bank", amount: 1234.5, accountLast4: "1111", time: "14:05:09" });
    expect(ok.reading.parsed).toMatchObject({ bank: "ICICI Bank", type: "debit", accountType: "credit_card", availableCreditLimit: 100000, transactionTime: "14:05:09" });
    expect(ok.reading.paragraph).not.toContain("OTP");
    // A waiting alert is read again from its kept sentence.
    const again = readAlert(ok.reading.paragraph, null, { orgId: "icici", bank: "ICICI Bank" });
    expect(again.ok && again.reading.amount).toBe(1234.5);
  });
});

describe("pieces", () => {
  it("reads Indian alert dates", () => {
    expect(parseDay("05-12-2026")).toBe("2026-12-05");
    expect(parseDay("05/12/26")).toBe("2026-12-05");
    expect(parseDay("05.12.26")).toBe("2026-12-05");
    expect(parseDay("05-Dec-26")).toBe("2026-12-05");
    expect(parseDay("05 Dec, 2026")).toBe("2026-12-05");
    expect(parseDay("05DEC26")).toBe("2026-12-05");
    expect(parseDay("Dec 05, 2026")).toBe("2026-12-05");
    expect(parseDay("September 5, 2026")).toBe("2026-09-05");
    expect(parseDay("31-02-2026")).toBeNull();
    expect(parseDay("5 Mayday 26")).toBeNull();
    expect(parseDay("05 Sept 2026")).toBe("2026-09-05");
  });

  it("reads times in 24 and 12 hours", () => {
    expect(parseTime("14:05:09")).toBe("14:05:09");
    expect(parseTime("2:05 PM")).toBe("14:05:00");
    expect(parseTime("12:30:00 a.m")).toBe("00:30:00");
    expect(parseTime("07:30 p.m.")).toBe("19:30:00");
    expect(parseTime("25:00")).toBeNull();
    expect(parseTime("00:15 PM")).toBeNull();
    expect(parseTime("00:15 AM")).toBe("00:15:00");
    expect(parseTime("13:45 PM")).toBe("13:45:00");
  });

  it("splits payment info", () => {
    expect(splitInfo("UPI/P2M/600000000001/DEMO STORE/x")).toEqual({ ref: "600000000001", name: "DEMO STORE", mode: "upi" });
    expect(splitInfo("NEFT/N1/DEMO")).toEqual({ ref: "N1", name: "DEMO", mode: "net_banking" });
    expect(splitInfo("UPI/DEMO STORE/demo@ok")).toEqual({ ref: null, name: "DEMO STORE", mode: "upi" });
    expect(splitInfo("UPI/DR/DEMO STORE")).toEqual({ ref: null, name: "DEMO STORE", mode: "upi" });
    expect(splitInfo("UPI/P2M/DEMO STORE")).toEqual({ ref: null, name: "DEMO STORE", mode: "upi" });
    expect(splitInfo("DEMO CHARGE")).toEqual({ ref: null, name: "DEMO CHARGE", mode: null });
  });
});
