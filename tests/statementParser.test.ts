import { describe, it, expect } from "vitest";
import * as XLSX from "xlsx";
import {
  parseGooglePayStatementText,
  parseGoogleTakeout,
  parseBankStatementRows,
  parseUpiMessages,
  parseStatementDate,
  parseAmount,
  parseNarration,
  assignOccurrences,
  importFingerprint,
  detectSource,
} from "../src/services/import/statementParser";
import { suggestCategory, matchUserCategory } from "../src/services/import/categorizer";

const csvRows = (csv: string) =>
  XLSX.utils.sheet_to_json<unknown[]>(XLSX.read(csv, { type: "string", raw: true }).Sheets.Sheet1, {
    header: 1,
    raw: false,
    defval: "",
  });

describe("value parsing", () => {
  it("reads Indian and ISO date formats day-first", () => {
    expect(parseStatementDate("01/10/2026")).toBe("2026-10-01");
    expect(parseStatementDate("13/01/26")).toBe("2026-01-13");
    expect(parseStatementDate("2026-10-05")).toBe("2026-10-05");
    expect(parseStatementDate("05-Oct-2026")).toBe("2026-10-05");
    expect(parseStatementDate("05 Sept 2026")).toBe("2026-09-05");
    expect(parseStatementDate("Nov 2, 2023, 8:41:45 PM GMT+05:30")).toBe("2023-11-02");
    expect(parseStatementDate("31/02/2026")).toBeNull();
    expect(parseStatementDate("Opening Balance")).toBeNull();
  });

  it("reads amounts with symbols, commas and Dr/Cr markers", () => {
    expect(parseAmount("₹1,234.50")).toEqual({ value: 1234.5, sign: 0 });
    expect(parseAmount("250.00 Dr")).toEqual({ value: 250, sign: -1 });
    expect(parseAmount("(99.10)")).toEqual({ value: 99.1, sign: -1 });
    expect(parseAmount("Rs. 5,000 Cr")).toEqual({ value: 5000, sign: 1 });
    expect(parseAmount("")).toBeNull();
    expect(parseAmount("0.00")).toBeNull();
    expect(parseAmount("abc")).toBeNull();
  });

  it("extracts merchant, UPI ref and method from bank narrations", () => {
    expect(parseNarration("UPI/518812345678/SWIGGY/swiggy@ybl/Payment")).toEqual({ merchant: "Swiggy", ref: "518812345678", method: "UPI" });
    expect(parseNarration("UPI-UBER INDIA-UBER@AXISBANK-UTIB0000100-519912345678-RIDE")).toMatchObject({ merchant: "Uber India", ref: "519912345678" });
    expect(parseNarration("NEFT CR-HDFC0000001-ACME CORP PVT LTD-SALARY OCT")).toMatchObject({ merchant: "Acme Corp Pvt Ltd", method: "NEFT" });
  });
});

describe("categorisation", () => {
  it("maps well-known merchants", () => {
    expect(suggestCategory("expense", "Swiggy")).toBe("Food & Dining");
    expect(suggestCategory("expense", "ZOMATO LTD")).toBe("Food & Dining");
    expect(suggestCategory("expense", "Rapido")).toBe("Transportation");
    expect(suggestCategory("expense", "Uber India")).toBe("Transportation");
    expect(suggestCategory("expense", "Amazon Pay")).toBe("Shopping");
    expect(suggestCategory("expense", "Flipkart Internet")).toBe("Shopping");
    expect(suggestCategory("expense", "BESCOM electricity bill")).toBe("Bills & Utilities");
    expect(suggestCategory("income", "ACME CORP SALARY OCT")).toBe("Salary");
    expect(suggestCategory("expense", "Coca Cola vending")).toBeNull(); // "ola" must be a whole word
    expect(suggestCategory("expense", "Ramesh Kumar")).toBeNull();
  });

  it("prefers the user's existing category names", () => {
    expect(matchUserCategory("Food & Dining", ["Food", "Rent"])).toBe("Food");
    expect(matchUserCategory("Transportation", ["Travel"])).toBe("Travel");
    expect(matchUserCategory("Bills & Utilities", ["utilities"])).toBe("utilities");
    expect(matchUserCategory("Shopping", ["Food"])).toBe("Shopping");
  });
});

describe("Google Pay statement PDF text", () => {
  const text = `Transaction statement period 01 October 2026 - 31 October 2026
Sent ₹2,170.00 Received ₹51,500.00
Date & time Transaction details Amount
01 Oct, 2026 10:21 AM Paid to Swiggy UPI Transaction ID: 527412345678 Paid by HDFC Bank 1234 ₹249.00
03 Oct, 2026 08:05 PM Received from Rahul Sharma UPI Transaction ID: 527498765432 Credited to HDFC Bank 1234 ₹1,500.00
05 Oct, 2026 09:00 AM Paid to Uber India UPI Transaction ID: 527400000001 Paid by HDFC Bank 1234 ₹321.50
06 Oct, 2026 07:30 PM Self transfer to SBI 9876 UPI Transaction ID: 527400000002 Paid by HDFC Bank 1234 ₹10,000.00
07 Oct, 2026 07:31 PM Paid to Ramesh Tea Stall Failed UPI Transaction ID: 527400000003 Paid by HDFC Bank 1234 ₹20.00
Page 1 of 1`;

  it("extracts every field and identifies debits/credits", () => {
    const out = parseGooglePayStatementText(text);
    expect(out.candidates).toHaveLength(5);
    const [swiggy, rahul, uber, self, failed] = out.candidates;
    expect(swiggy).toMatchObject({
      type: "expense", amount: 249, date: "2026-10-01", time: "10:21", merchant: "Swiggy",
      externalRef: "527412345678", paymentMethod: "HDFC Bank 1234", suggestedCategory: "Food & Dining", excludedReason: null,
    });
    expect(rahul).toMatchObject({ type: "income", amount: 1500, time: "20:05", merchant: "Rahul Sharma" });
    expect(uber).toMatchObject({ amount: 321.5, suggestedCategory: "Transportation" });
    expect(self.excludedReason).toMatch(/Self transfer/);
    expect(failed.excludedReason).toMatch(/failed/);
  });

  it("warns when nothing is recognised", () => {
    const out = parseGooglePayStatementText("Some unrelated PDF 01 Oct, 2026 nothing here");
    expect(out.candidates).toHaveLength(0);
    expect(out.warnings[0]).toMatch(/No Google Pay transactions/);
  });
});

describe("Google Takeout", () => {
  it("parses My Activity HTML using the calendar day shown in the export", () => {
    const html = `<div class="outer-cell"><div class="header-cell"><p>Google Pay</p></div>
      <div class="content-cell">Paid &#8377;1,240.00 to Zomato using Bank Account XXXXXXXX1234<br>Nov 2, 2023, 11:41:45 PM GMT+05:30<br></div>
      <div class="content-cell caption"><b>Details:</b><br>Completed</div></div>
      <div class="outer-cell"><div class="content-cell">Received ₹500.00<br>Nov 3, 2023, 9:00:00 AM GMT+05:30<br></div>
      <div class="content-cell caption">Completed</div></div>
      <div class="outer-cell"><div class="content-cell">Sent ₹75.00 to Ravi using Bank Account XXXX1234<br>Nov 4, 2023, 1:00:00 PM GMT+05:30</div>
      <div class="content-cell caption">Failed</div></div>`;
    const out = parseGoogleTakeout(html);
    expect(out.candidates).toHaveLength(3);
    expect(out.candidates[0]).toMatchObject({
      type: "expense", amount: 1240, date: "2023-11-02", time: "23:41", merchant: "Zomato",
      paymentMethod: "Bank Account XXXXXXXX1234", suggestedCategory: "Food & Dining",
    });
    expect(out.candidates[1]).toMatchObject({ type: "income", amount: 500, description: "Google Pay credit" });
    expect(out.candidates[2].excludedReason).toMatch(/failed/);
  });

  it("parses the JSON export", () => {
    const json = JSON.stringify([
      { header: "Google Pay", title: "Paid ₹649.00 to Netflix using Bank Account XXXX1234", time: "2026-10-12T05:30:00.000Z", products: ["Google Pay"] },
      { header: "Google Pay", title: "Used Google Pay", time: "2026-10-12T05:30:00.000Z" },
    ]);
    const out = parseGoogleTakeout(json);
    expect(out.candidates).toHaveLength(1);
    expect(out.candidates[0]).toMatchObject({ amount: 649, merchant: "Netflix", suggestedCategory: "Entertainment" });
  });

  it("handles invalid JSON gracefully", () => {
    expect(parseGoogleTakeout("{not json").warnings[0]).toMatch(/could not be read/);
  });
});

describe("bank statements", () => {
  it("reads HDFC-style Withdrawal/Deposit columns (dates stay day-first)", () => {
    const rows = csvRows(`HDFC BANK Ltd. Statement of account
Date,Narration,Chq./Ref.No.,Value Dt,Withdrawal Amt.,Deposit Amt.,Closing Balance
01/10/2026,UPI/518812345678/SWIGGY/swiggy@ybl/Payment,0000518812345678,01/10/2026,249.00,,10751.00
02/10/2026,NEFT CR-HDFC0000001-ACME CORP PVT LTD-SALARY OCT,N123456789,02/10/2026,,"55,000.00","65,751.00"
03/10/2026,POS 4567XXXX AMAZON PAY IN,,03/10/2026,"1,299.00",,"64,452.00"
,Closing balance,,,,,64452.00`);
    const out = parseBankStatementRows(rows);
    expect(out.candidates).toHaveLength(3);
    expect(out.candidates[0]).toMatchObject({ type: "expense", amount: 249, date: "2026-10-01", merchant: "Swiggy", externalRef: "518812345678", suggestedCategory: "Food & Dining" });
    expect(out.candidates[1]).toMatchObject({ type: "income", amount: 55000, date: "2026-10-02", suggestedCategory: "Salary" });
    expect(out.candidates[2]).toMatchObject({ type: "expense", amount: 1299, paymentMethod: "Card", suggestedCategory: "Shopping" });
  });

  it("reads Amount + Dr/Cr columns and flags rows with unknown direction", () => {
    const rows = csvRows(`Txn Date,Description,Amount,Dr/Cr,Balance
05-Oct-2026,UPI-RAPIDO-rapido@ybl-YESB0000001-519900000001-Ride,85.00,DR,100
06-Oct-2026,Interest credit,12.40,CR,112.4
07-Oct-2026,Mystery adjustment,10.00,,122.4
not a date,garbage,abc,DR,1`);
    const out = parseBankStatementRows(rows);
    expect(out.candidates.map((c) => [c.type, c.amount, c.suggestedCategory])).toEqual([
      ["expense", 85, "Transportation"],
      ["income", 12.4, "Interest"],
      ["expense", 10, null],
    ]);
    expect(out.candidates[2].issues[0]).toMatch(/debit or credit/);
    expect(out.skipped).toHaveLength(1);
  });

  it("rejects files without recognisable headers", () => {
    const out = parseBankStatementRows([["foo", "bar"], ["1", "2"]]);
    expect(out.candidates).toHaveLength(0);
    expect(out.warnings[0]).toMatch(/column headers/);
  });

  it("reads XLSX workbooks", () => {
    const ws = XLSX.utils.aoa_to_sheet([
      ["Date", "Particulars", "Debit", "Credit"],
      ["2026-10-09", "ELECTRICITY BILL BESCOM", "1450", ""],
    ]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Sheet1");
    const buf = XLSX.write(wb, { type: "array", bookType: "xlsx" });
    const back = XLSX.read(buf, { type: "array", cellDates: true });
    const rows = XLSX.utils.sheet_to_json<unknown[]>(back.Sheets.Sheet1, { header: 1, raw: false, dateNF: "yyyy-mm-dd", defval: "" });
    const out = parseBankStatementRows(rows);
    expect(out.candidates[0]).toMatchObject({ type: "expense", amount: 1450, date: "2026-10-09", suggestedCategory: "Bills & Utilities" });
  });
});

describe("UPI SMS", () => {
  it("reuses the UPI Sync parser and flags missing dates", () => {
    const out = parseUpiMessages([
      "Rs.249.00 debited from A/c XX1234 on 05-Jul-26 to VPA swiggy@ybl (UPI Ref No 518812345678)",
      "You received Rs. 500 from rahul@okaxis",
      "hello",
    ]);
    expect(out.candidates).toHaveLength(2);
    expect(out.candidates[0]).toMatchObject({ type: "expense", date: "2026-07-05", externalRef: "518812345678", suggestedCategory: "Food & Dining" });
    expect(out.candidates[1].issues[0]).toMatch(/No date/);
    expect(out.skipped).toHaveLength(1);
  });
});

describe("duplicate keys", () => {
  const base = { type: "expense" as const, date: "2026-10-20", amount: 20, merchant: "Ramesh Tea", description: "Ramesh Tea", externalRef: null };

  it("uses the reference id when present", () => {
    expect(importFingerprint({ ...base, externalRef: " 5188 1234 5678 ", occurrence: 1 })).toBe("ref:expense:518812345678");
  });

  it("numbers identical ref-less rows so both teas survive, and re-uploads map to the same keys", () => {
    const first = assignOccurrences([base, { ...base }, { ...base, amount: 30 }]);
    expect(first.map((r) => r.fingerprint)).toEqual([
      "txn:expense:2026-10-20:20.00:ramesh tea:1",
      "txn:expense:2026-10-20:20.00:ramesh tea:2",
      "txn:expense:2026-10-20:30.00:ramesh tea:1",
    ]);
    const again = assignOccurrences([base, { ...base }, { ...base, amount: 30 }]);
    expect(again.map((r) => r.fingerprint)).toEqual(first.map((r) => r.fingerprint));
  });

  it("detects the right parser from the file name", () => {
    expect(detectSource("gpay_statement.pdf", null)).toBe("google_pay_statement");
    expect(detectSource("My Activity.html", "")).toBe("google_takeout");
    expect(detectSource("HDFC.xlsx", null)).toBe("bank_statement");
    expect(detectSource("photo.png", null)).toBeNull();
  });
});
