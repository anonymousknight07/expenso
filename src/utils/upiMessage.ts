import { toLocalDateStr } from "./dateUtils";

/** A UPI transaction parsed out of an SMS / app-notification text */
export interface ParsedUpiMessage {
  amount: number;
  direction: "debit" | "credit";
  merchant: string;
  vpa: string | null;
  ref: string | null;
  date: string; // YYYY-MM-DD
  /** False when the message had no date and `date` fell back to today. */
  dateFound: boolean;
  raw: string;
}

const MONTHS: Record<string, number> = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
  jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
};

const parseDate = (text: string): string | null => {
  // 12-Jun-26 / 12 Jun 2026 / 12-jun-2026
  let m = text.match(/(\d{1,2})[-\s/]([A-Za-z]{3})[a-z]*[-\s/](\d{2,4})/);
  if (m) {
    const month = MONTHS[m[2].slice(0, 3).toLowerCase()];
    if (month !== undefined) {
      let year = parseInt(m[3], 10);
      if (year < 100) year += 2000;
      const d = new Date(year, month, parseInt(m[1], 10));
      if (!isNaN(d.getTime())) return toLocalDateStr(d);
    }
  }
  // 12/06/2026 or 12-06-26 (assume DD/MM/YYYY, the Indian convention)
  m = text.match(/(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})/);
  if (m) {
    let year = parseInt(m[3], 10);
    if (year < 100) year += 2000;
    const d = new Date(year, parseInt(m[2], 10) - 1, parseInt(m[1], 10));
    if (!isNaN(d.getTime()) && d.getTime() <= Date.now()) return toLocalDateStr(d);
  }
  return null;
};

/**
 * Parse one message blob into a transaction.
 * Understands common GPay / PhonePe / Paytm / bank SMS formats, e.g.
 *  "Rs.249.00 debited from A/c XX1234 on 05-Jul-26 to VPA swiggy@ybl (UPI Ref No 518812345678)"
 *  "You paid ₹120 to Ramesh Tea Stall via Google Pay. UPI transaction ID: 51881..."
 *  "INR 1,500.00 credited to your A/c via UPI from rahul@okaxis"
 */
export const parseUpiMessage = (raw: string): ParsedUpiMessage | null => {
  const text = raw.replace(/\s+/g, " ").trim();
  if (!text) return null;

  const amountMatch = text.match(/(?:rs\.?|inr|₹)\s*([\d,]+(?:\.\d{1,2})?)/i);
  if (!amountMatch) return null;
  const amount = parseFloat(amountMatch[1].replace(/,/g, ""));
  if (!amount || isNaN(amount)) return null;

  const isDebit = /debit|paid|sent|payment of|purchase|spent|withdrawn/i.test(text);
  const isCredit = /credit|received|deposited|refund/i.test(text);
  // A UPI message must at least look like a transaction
  if (!isDebit && !isCredit) return null;
  // Messages can mention both ("debited ... credited to beneficiary") — debit wins
  const direction: "debit" | "credit" = isDebit ? "debit" : "credit";

  const vpaMatch = text.match(/([a-z0-9][a-z0-9.\-_]{1,}@[a-z][a-z0-9]{1,})/i);
  const vpa = vpaMatch ? vpaMatch[1].toLowerCase() : null;

  const refMatch =
    text.match(/(?:ref(?:erence)?\s*(?:no|number)?\.?\s*:?\s*)(\d{6,})/i) ||
    text.match(/(?:utr|txn\s*id|transaction\s*id)\s*:?\s*([a-z0-9]{6,})/i) ||
    text.match(/\b(\d{12})\b/);
  const ref = refMatch ? refMatch[1] : null;

  // Merchant: "to <name>" / "at <name>" / "<name> credited" / fall back to VPA handle
  let merchant = "";
  const toMatch = text.match(/\b(?:to|at)\s+(?:vpa\s+)?(?!your\b|a\/c|account\b)([A-Za-z][A-Za-z0-9 &.'-]{2,40}?)(?=\s+(?:on|via|upi|ref|through|from|txn|a\/c)\b|[.,(]|$)/i);
  if (toMatch) merchant = toMatch[1].trim();
  if (!merchant && direction === "debit") {
    // e.g. "...debited for Rs 560.00 on 08-Jul-26; Big Bazaar credited."
    const beneficiary = text.match(/[;,]\s*([A-Za-z][A-Za-z0-9 &.'-]{2,40}?)\s+credited/i);
    if (beneficiary) merchant = beneficiary[1].trim();
  }
  if (!merchant && vpa) merchant = vpa.split("@")[0].replace(/[._-]/g, " ");
  if (!merchant) merchant = direction === "debit" ? "UPI payment" : "UPI credit";

  const date = parseDate(text);
  return {
    amount,
    direction,
    merchant,
    vpa,
    ref,
    date: date ?? toLocalDateStr(new Date()),
    dateFound: date !== null,
    raw: text,
  };
};

/** Split pasted text into candidate messages (blank lines or one per line). */
export const splitMessages = (text: string): string[] => {
  const blocks = text.split(/\n\s*\n/).flatMap((block) => {
    // If a block has several lines that each look like their own SMS, split per line
    const lines = block.split("\n").map((l) => l.trim()).filter(Boolean);
    const smsLike = lines.filter((l) => /(?:rs\.?|inr|₹)\s*[\d,]/i.test(l));
    return smsLike.length > 1 ? lines : [block];
  });
  return blocks.map((b) => b.trim()).filter(Boolean);
};
