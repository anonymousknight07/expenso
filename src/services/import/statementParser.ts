import { parseUpiMessage } from "../../utils/upiMessage";
import { suggestCategory } from "./categorizer";

/**
 * Parsers for the transaction exports Google Pay users can actually obtain.
 * Google Pay offers no public API for a consumer's own history; the supported
 * routes are the in-app "Get statement" PDF (India), Google Takeout (My Activity
 * → Google Pay, HTML or JSON) and the linked bank's account statement.
 *
 * Everything here is pure (no DOM, no network) so it can be unit-tested; the
 * file → text step for PDFs lives in pdfText.ts.
 */

export type ImportSource = "google_pay_statement" | "google_takeout" | "bank_statement" | "upi_sms";
export type TxnType = "expense" | "income";

export interface ImportCandidate {
  rowKey: string;
  type: TxnType;
  amount: number;
  date: string; // YYYY-MM-DD
  time: string | null; // HH:MM (24h) when the export has it
  description: string;
  merchant: string | null;
  externalRef: string | null;
  paymentMethod: string | null;
  suggestedCategory: string | null;
  /** Problems the user should look at before importing (row is deselected when non-empty). */
  issues: string[];
  /** Rows that should not be imported at all (failed/cancelled payments, self transfers). */
  excludedReason: string | null;
  raw: string;
}

export interface ParseOutcome {
  source: ImportSource;
  candidates: ImportCandidate[];
  /** Lines/records that looked like transactions but could not be read. */
  skipped: { raw: string; reason: string }[];
  warnings: string[];
}

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};

const pad = (n: number) => String(n).padStart(2, "0");
const monthNum = (word: string): number | undefined => MONTHS[word.slice(0, 4)] ?? MONTHS[word.slice(0, 3)];

function validYmd(y: number, m: number, d: number): string | null {
  if (y < 100) y += 2000;
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 2000 || y > 2100) return null;
  const dt = new Date(y, m - 1, d);
  if (dt.getMonth() !== m - 1) return null; // 31 Feb etc.
  return `${y}-${pad(m)}-${pad(d)}`;
}

/**
 * Parses the date formats used by Indian banks and Google exports.
 * Numeric dates are read day-first (DD/MM/YYYY) unless that is impossible.
 */
export function parseStatementDate(input: string): string | null {
  const s = input.trim().toLowerCase().replace(/,/g, " ").replace(/\s+/g, " ");
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (m) return validYmd(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})\b/);
  if (m) {
    const a = +m[1], b = +m[2], y = +m[3];
    return b > 12 && a <= 12 ? validYmd(y, a, b) : validYmd(y, b, a);
  }
  m = s.match(/^(\d{1,2})(?:st|nd|rd|th)?[-/ ]([a-z]{3,9})[-/ ](\d{2,4})\b/);
  if (m) {
    const mon = monthNum(m[2]);
    if (mon) return validYmd(+m[3], mon, +m[1]);
  }
  m = s.match(/^([a-z]{3,9}) (\d{1,2})(?:st|nd|rd|th)? (\d{4})\b/);
  if (m) {
    const mon = monthNum(m[1]);
    if (mon) return validYmd(+m[3], mon, +m[2]);
  }
  return null;
}

/** Parses "1,234.50", "₹ 1,234", "(250.00)", "250.00 Dr", "-99". Returns null for blanks/garbage. */
export function parseAmount(input: unknown): { value: number; sign: -1 | 1 | 0 } | null {
  if (input === null || input === undefined) return null;
  if (typeof input === "number") return Number.isFinite(input) ? { value: Math.abs(input), sign: input < 0 ? -1 : 1 } : null;
  let s = String(input).trim();
  if (!s || s === "-" || s === "--") return null;
  let sign: -1 | 1 | 0 = 0;
  if (/\bdr\.?$/i.test(s) || /^\(.*\)$/.test(s) || /^-/.test(s)) sign = -1;
  if (/\bcr\.?$/i.test(s) || /^\+/.test(s)) sign = 1;
  s = s.replace(/₹|rs\.?|inr|\b(dr|cr)\.?$|[(),+\s]/gi, "").replace(/^-/, "");
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const value = Math.round(parseFloat(s) * 100) / 100;
  return value > 0 ? { value, sign } : null;
}

function parseTime(input: string): string | null {
  const m = input.match(/\b(\d{1,2}):(\d{2})(?::\d{2})?\s*(am|pm)?/i);
  if (!m) return null;
  let h = +m[1];
  const ap = m[3]?.toLowerCase();
  if (ap === "pm" && h < 12) h += 12;
  if (ap === "am" && h === 12) h = 0;
  return h < 24 && +m[2] < 60 ? `${pad(h)}:${m[2]}` : null;
}

const clean = (s: string) => s.replace(/\s+/g, " ").trim();
const titleCase = (s: string) =>
  s.length > 0 && s === s.toUpperCase() ? s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase()) : s;

let keySeq = 0;
const rowKey = () => `r${++keySeq}_${Date.now().toString(36)}`;

function makeCandidate(
  partial: Omit<ImportCandidate, "rowKey" | "issues" | "excludedReason" | "suggestedCategory"> &
    Partial<Pick<ImportCandidate, "issues" | "excludedReason" | "suggestedCategory">>
): ImportCandidate {
  const issues = [...(partial.issues ?? [])];
  if (!partial.merchant && !partial.description) issues.push("No description found");
  return {
    rowKey: rowKey(),
    suggestedCategory:
      partial.suggestedCategory ?? suggestCategory(partial.type, partial.merchant, partial.description),
    excludedReason: partial.excludedReason ?? null,
    ...partial,
    issues,
  };
}

// ─────────────────────────────────────────────────────────────────────
// Google Pay "Get statement" PDF (text extracted page by page)
// ─────────────────────────────────────────────────────────────────────

const GPAY_DATE_RE =
  /\b(\d{1,2}\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*,?\s+\d{4})\b/gi;

/**
 * Reads the Google Pay India statement layout: each transaction starts with a
 * date ("01 Oct, 2026"), then a time, "Paid to <name>" / "Received from <name>",
 * an optional "UPI Transaction ID: <id>", "Paid by/Credited to <bank>", and an amount.
 */
export function parseGooglePayStatementText(text: string): ParseOutcome {
  const outcome: ParseOutcome = { source: "google_pay_statement", candidates: [], skipped: [], warnings: [] };
  const flat = text.replace(/\r/g, "").replace(/[ \t]+/g, " ");
  const starts: { index: number; date: string }[] = [];
  let m: RegExpExecArray | null;
  GPAY_DATE_RE.lastIndex = 0;
  while ((m = GPAY_DATE_RE.exec(flat))) {
    const d = parseStatementDate(m[1]);
    if (d) starts.push({ index: m.index, date: d });
  }

  for (let i = 0; i < starts.length; i++) {
    const block = clean(flat.slice(starts[i].index, i + 1 < starts.length ? starts[i + 1].index : undefined));
    const dir = block.match(/\b(paid to|sent to|received from|self transfer to|money sent to|money received from)\s+(.+?)(?=\s+(?:upi transaction id|upi ref|transaction id|paid by|credited to|debited from|₹|rs\.?|inr)\b|\s*₹|$)/i);
    if (!dir) continue; // header/summary text containing a date
    const phrase = dir[1].toLowerCase();
    const amountMatch = block.match(/(?:₹|rs\.?|inr)\s*([\d,]+(?:\.\d{1,2})?)/i);
    const amount = amountMatch ? parseAmount(amountMatch[1]) : null;
    if (!amount) {
      outcome.skipped.push({ raw: block, reason: "No amount found" });
      continue;
    }
    const ref = block.match(/(?:upi transaction id|upi ref(?:erence)?(?: no)?|transaction id)\s*:?\s*([a-z0-9]{6,})/i)?.[1] ?? null;
    const method = block.match(/\b(?:paid by|credited to|debited from)\s+(.+?)(?=\s+(?:upi|₹|rs\.?|inr)\b|\s*₹|$)/i)?.[1] ?? null;
    const counterparty = titleCase(clean(dir[2]));
    const isCredit = phrase.startsWith("received") || phrase.startsWith("money received");
    const status = block.match(/\b(failed|declined|cancelled|pending|refunded)\b/i)?.[1];

    outcome.candidates.push(
      makeCandidate({
        type: isCredit ? "income" : "expense",
        amount: amount.value,
        date: starts[i].date,
        time: parseTime(block),
        description: counterparty,
        merchant: counterparty,
        externalRef: ref,
        paymentMethod: method ? clean(method) : "Google Pay (UPI)",
        excludedReason: phrase.startsWith("self transfer")
          ? "Self transfer between your own accounts"
          : status
          ? `Payment ${status.toLowerCase()}`
          : null,
        raw: block,
      })
    );
  }

  if (outcome.candidates.length === 0) {
    outcome.warnings.push(
      "No Google Pay transactions were recognised. Make sure this is the statement from Google Pay → Transaction history → Get statement."
    );
  }
  return outcome;
}

// ─────────────────────────────────────────────────────────────────────
// Google Takeout → My Activity → Google Pay (HTML or JSON)
// ─────────────────────────────────────────────────────────────────────

const TAKEOUT_TITLE_RE =
  /^(paid|sent|received|bought|topped up|added|money received|requested)\s+(?:₹|rs\.?\s?|inr\s?)([\d,]+(?:\.\d{1,2})?)(?:\s+(?:to|from|for|at)\s+(.+?))?(?:\s+using\s+(.+))?$/i;

function takeoutCandidate(title: string, date: string | null, time: string | null, context: string, raw: string): ImportCandidate | null {
  const m = clean(title).match(TAKEOUT_TITLE_RE);
  if (!m) return null;
  const verb = m[1].toLowerCase();
  if (verb === "requested") return null; // payment request, not a transaction
  const amount = parseAmount(m[2]);
  if (!amount || !date) return null;
  const counterparty = m[3] ? titleCase(clean(m[3])) : null;
  const status = context.match(/\b(failed|declined|cancelled|canceled|pending|expired)\b/i)?.[1];
  const isCredit = verb === "received" || verb === "money received";
  return makeCandidate({
    type: isCredit ? "income" : "expense",
    amount: amount.value,
    date,
    time,
    description: counterparty ?? (isCredit ? "Google Pay credit" : "Google Pay payment"),
    merchant: counterparty,
    externalRef: context.match(/(?:upi transaction id|transaction id)\s*:?\s*([a-z0-9]{6,})/i)?.[1] ?? null,
    paymentMethod: m[4] ? clean(m[4]) : "Google Pay",
    excludedReason: status ? `Payment ${status.toLowerCase()}` : null,
    raw,
  });
}

function htmlToLines(html: string): string[] {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(div|p|li|tr)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#8377;|&#x20b9;/gi, "₹")
    .split("\n")
    .map(clean)
    .filter(Boolean);
}

export function parseGoogleTakeout(content: string): ParseOutcome {
  const outcome: ParseOutcome = { source: "google_takeout", candidates: [], skipped: [], warnings: [] };
  const trimmed = content.trim();

  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    let items: any[];
    try {
      const parsed = JSON.parse(trimmed);
      items = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.items) ? parsed.items : [];
    } catch {
      outcome.warnings.push("This JSON file could not be read.");
      return outcome;
    }
    for (const item of items) {
      const title = String(item?.title ?? "");
      if (!TAKEOUT_TITLE_RE.test(clean(title))) continue;
      // Takeout JSON times are UTC; convert to the user's local calendar day
      const when = item?.time ? new Date(item.time) : null;
      const date = when && !isNaN(when.getTime())
        ? `${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())}`
        : null;
      const time = when && !isNaN(when.getTime()) ? `${pad(when.getHours())}:${pad(when.getMinutes())}` : null;
      const context = JSON.stringify(item?.details ?? item?.subtitles ?? "");
      const c = takeoutCandidate(title, date, time, context, title);
      if (c) outcome.candidates.push(c);
      else outcome.skipped.push({ raw: title, reason: "Unrecognised Google Pay activity" });
    }
  } else {
    // HTML: each entry is a title line followed by a localised timestamp line
    const lines = htmlToLines(trimmed);
    for (let i = 0; i < lines.length; i++) {
      if (!TAKEOUT_TITLE_RE.test(lines[i])) continue;
      const stampLine = lines.slice(i + 1, i + 4).find((l) => parseStatementDate(l)) ?? null;
      // The timestamp is already in the user's timezone ("Nov 2, 2023, 8:41:45 PM GMT+05:30"): keep its calendar day
      const date = stampLine ? parseStatementDate(stampLine) : null;
      const context = lines.slice(i + 1, i + 6).join(" ");
      const c = takeoutCandidate(lines[i], date, stampLine ? parseTime(stampLine) : null, context, `${lines[i]} ${stampLine ?? ""}`);
      if (c) outcome.candidates.push(c);
      else outcome.skipped.push({ raw: lines[i], reason: "Missing date" });
    }
  }

  if (outcome.candidates.length === 0) {
    outcome.warnings.push(
      "No Google Pay activity was found. In Google Takeout choose 'My Activity' and include Google Pay, then upload 'My Activity.html' or the JSON file from the Google Pay folder."
    );
  }
  return outcome;
}

// ─────────────────────────────────────────────────────────────────────
// Bank statements (CSV / XLSX rows)
// ─────────────────────────────────────────────────────────────────────

// Checked in this order for each header cell; the first matching key wins.
const HEADER_PATTERNS = {
  date: /^(txn |transaction |value |tran |posting )?date$/,
  drcr: /^(dr ?\/ ?cr|cr ?\/ ?dr|type|transaction type|debit ?\/ ?credit|credit ?\/ ?debit)$/,
  description: /narration|description|particulars|remarks|details|payee|merchant/,
  debit: /withdrawal|debit|^dr$|paid out|money out/,
  credit: /deposit|credit|^cr$|paid in|money in/,
  amount: /^(?!.*balance).*\bamount\b/,
  ref: /ref|chq|cheque|utr|reference/,
  time: /^time$/,
};

type Columns = Partial<Record<keyof typeof HEADER_PATTERNS, number>>;

function detectColumns(header: string[]): Columns | null {
  const cols: Columns = {};
  header.forEach((h, idx) => {
    const name = clean(String(h ?? "")).toLowerCase().replace(/[.:]/g, "");
    if (!name) return;
    for (const key of Object.keys(HEADER_PATTERNS) as (keyof typeof HEADER_PATTERNS)[]) {
      if (HEADER_PATTERNS[key].test(name)) {
        // A later "Value Date" doesn't replace "Txn Date": the first column of each kind wins
        if (cols[key] === undefined) cols[key] = idx;
        break;
      }
    }
  });
  const hasMoney = (cols.debit !== undefined && cols.credit !== undefined) || cols.amount !== undefined;
  return cols.date !== undefined && cols.description !== undefined && hasMoney ? cols : null;
}

/** Pulls a merchant name and UPI reference out of common Indian bank narrations. */
export function parseNarration(narration: string): { merchant: string | null; ref: string | null; method: string | null } {
  const text = clean(narration);
  const ref = text.match(/(?:^|[/\-\s:])(\d{12})(?:[/\-\s]|$)/)?.[1] ?? null;
  let method: string | null = null;
  if (/\bupi\b/i.test(text)) method = "UPI";
  else if (/\bneft\b/i.test(text)) method = "NEFT";
  else if (/\bimps\b/i.test(text)) method = "IMPS";
  else if (/\brtgs\b/i.test(text)) method = "RTGS";
  else if (/\b(pos|card|debit card)\b/i.test(text)) method = "Card";
  else if (/\b(atm|cash wdl|nwd)\b/i.test(text)) method = "ATM";

  // "UPI/518812345678/SWIGGY/swiggy@ybl/..." or "UPI-SWIGGY-SWIGGY@YBL-YESB0000001-518812345678-..."
  const parts = text.split(/[/-]/).map((p) => p.trim()).filter(Boolean);
  const name = parts.find(
    (p, i) => i > 0 && /[a-z]{3,}/i.test(p) && !/@/.test(p) && !/^(upi|neft|imps|rtgs|pos|dr|cr|p2a|p2m|payment|ybl|okaxis|oksbi|okhdfcbank|okicici|paytm)$/i.test(p) && !/^[A-Z]{4}0[A-Z0-9]{6}$/i.test(p)
  );
  const merchant = name ? titleCase(clean(name)) : null;
  return { merchant, ref, method };
}

export function parseBankStatementRows(rows: unknown[][]): ParseOutcome {
  const outcome: ParseOutcome = { source: "bank_statement", candidates: [], skipped: [], warnings: [] };
  let cols: Columns | null = null;
  let headerIndex = -1;
  for (let i = 0; i < Math.min(rows.length, 40); i++) {
    cols = detectColumns((rows[i] ?? []).map((c) => String(c ?? "")));
    if (cols) {
      headerIndex = i;
      break;
    }
  }
  if (!cols) {
    outcome.warnings.push(
      "Couldn't find the column headers. The file needs Date, Description/Narration and either Debit & Credit or Amount columns."
    );
    return outcome;
  }

  for (const row of rows.slice(headerIndex + 1)) {
    const cell = (k: keyof Columns) => (cols![k] !== undefined ? row[cols![k]!] : undefined);
    const rawLine = row.map((c) => String(c ?? "")).join(" | ");
    if (row.every((c) => String(c ?? "").trim() === "")) continue;

    const dateRaw = String(cell("date") ?? "").trim();
    const date = parseStatementDate(dateRaw);
    const narration = clean(String(cell("description") ?? ""));
    if (!date) {
      // footer/summary lines ("Opening balance", "*** End of statement") are not transactions
      if (/\d/.test(rawLine) && narration) outcome.skipped.push({ raw: rawLine, reason: "Unreadable date" });
      continue;
    }

    let type: TxnType | null = null;
    let amount: number | null = null;
    const debit = parseAmount(cell("debit"));
    const credit = parseAmount(cell("credit"));
    if (debit && !credit) {
      type = "expense";
      amount = debit.value;
    } else if (credit && !debit) {
      type = "income";
      amount = credit.value;
    } else if (cols.amount !== undefined) {
      const a = parseAmount(cell("amount"));
      const drcr = String(cell("drcr") ?? "").toLowerCase();
      if (a) {
        amount = a.value;
        if (/^d|debit|withdraw/.test(drcr) || a.sign === -1) type = "expense";
        else if (/^c|credit|deposit/.test(drcr) || a.sign === 1) type = "income";
      }
    }

    if (!amount) {
      outcome.skipped.push({ raw: rawLine, reason: "No debit or credit amount" });
      continue;
    }
    const n = parseNarration(narration);
    const issues: string[] = [];
    if (!type) {
      issues.push("Couldn't tell if this is a debit or credit — please choose");
      type = "expense";
    }
    const refCell = clean(String(cell("ref") ?? ""));
    outcome.candidates.push(
      makeCandidate({
        type,
        amount,
        date,
        time: cols.time !== undefined ? parseTime(String(cell("time") ?? "")) : null,
        description: n.merchant ?? (narration || "Bank transaction"),
        merchant: n.merchant,
        externalRef: n.ref ?? (/^[a-z0-9]{6,}$/i.test(refCell) && !/^0+$/.test(refCell) ? refCell : null),
        paymentMethod: n.method,
        suggestedCategory: suggestCategory(type, narration),
        issues,
        raw: rawLine,
      })
    );
  }
  if (outcome.candidates.length === 0) outcome.warnings.push("No transactions were found in this statement.");
  return outcome;
}

// ─────────────────────────────────────────────────────────────────────
// Pasted UPI SMS / notifications (existing UPI Sync flow)
// ─────────────────────────────────────────────────────────────────────

export function parseUpiMessages(messages: string[]): ParseOutcome {
  const outcome: ParseOutcome = { source: "upi_sms", candidates: [], skipped: [], warnings: [] };
  for (const raw of messages) {
    const p = parseUpiMessage(raw);
    if (!p) {
      outcome.skipped.push({ raw, reason: "Not a recognisable UPI message" });
      continue;
    }
    const type: TxnType = p.direction === "debit" ? "expense" : "income";
    outcome.candidates.push(
      makeCandidate({
        type,
        amount: p.amount,
        date: p.date,
        time: null,
        description: titleCase(p.merchant),
        merchant: titleCase(p.merchant),
        externalRef: p.ref,
        paymentMethod: p.vpa ? `UPI (${p.vpa})` : "UPI",
        suggestedCategory: suggestCategory(type, p.merchant, p.vpa, raw),
        issues: p.dateFound ? [] : ["No date in the message — today's date was used"],
        raw: p.raw,
      })
    );
  }
  return outcome;
}

// ─────────────────────────────────────────────────────────────────────
// Duplicate keys (must match public.transaction_import_fingerprint in SQL)
// ─────────────────────────────────────────────────────────────────────

export function normaliseForFingerprint(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().slice(0, 60);
}

export function importFingerprint(row: {
  type: TxnType;
  date: string;
  amount: number;
  merchant: string | null;
  description: string;
  externalRef: string | null;
  occurrence: number;
}): string {
  const ref = row.externalRef?.trim();
  if (ref) return `ref:${row.type}:${ref.replace(/\s+/g, "").toLowerCase()}`;
  const merchant = row.merchant?.trim().slice(0, 120) || row.description.trim().slice(0, 200);
  return `txn:${row.type}:${row.date}:${row.amount.toFixed(2)}:${normaliseForFingerprint(merchant)}:${Math.max(1, row.occurrence)}`;
}

/**
 * Numbers identical ref-less rows within one file (1st, 2nd, …) so two genuine
 * ₹20 teas on the same day stay distinct, while re-uploading the file — or an
 * overlapping statement — maps each one to the same key again.
 */
export function assignOccurrences<T extends { type: TxnType; date: string; amount: number; merchant: string | null; description: string; externalRef: string | null }>(
  rows: T[]
): (T & { occurrence: number; fingerprint: string })[] {
  const seen = new Map<string, number>();
  return rows.map((r) => {
    const base = importFingerprint({ ...r, occurrence: 1 });
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return { ...r, occurrence: n, fingerprint: importFingerprint({ ...r, occurrence: n }) };
  });
}

/** Detects which parser fits a file from its name and (text) content. */
export function detectSource(fileName: string, text: string | null): ImportSource | null {
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".pdf")) return "google_pay_statement";
  if (lower.endsWith(".xlsx") || lower.endsWith(".xls") || lower.endsWith(".csv")) return "bank_statement";
  if (lower.endsWith(".html") || lower.endsWith(".htm") || lower.endsWith(".json")) return "google_takeout";
  if (text && /google pay/i.test(text)) return "google_takeout";
  return null;
}
