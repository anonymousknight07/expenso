import { parseRelativeDate } from "../dateService";
import { roundMoney, toLocalDateStr } from "../../utils/dateUtils";
import type { TransactionType } from "../transactionService";

/**
 * Finds every amount in a message and, when there are several, splits the message
 * into one transaction per amount: "450 on dinner and 200 on cab" is two expenses.
 *
 * Regexes here avoid lookbehind, which older iOS Safari cannot parse.
 */

export interface AmountToken {
  value: number;
  /** Position of the whole token, including any currency marker ("₹450", "Rs. 450", "2k"). */
  start: number;
  end: number;
  /** Written with a currency marker or a k/lakh suffix, so it can only be money. */
  isMoney: boolean;
}

export interface SplitItem {
  type: TransactionType;
  amount: number;
  /** Null when the message doesn't say what the amount was for. */
  description: string | null;
  date: string; // YYYY-MM-DD
}

export interface SplitResult {
  items: SplitItem[];
  /** Amounts that were mentioned but are not transactions we can record (change, refunds, balances). */
  skippedAmounts: number[];
}

const MONTH = "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
const COUNT = "(?:\\d+|one|two|three|four|five|six|seven|eight|nine|ten)";

/** Date and time phrases, which are neither amounts nor part of a description. */
const DATE_PHRASES = new RegExp(
  [
    "\\b(?:the\\s+)?day before yesterday\\b",
    "\\b(?:earlier\\s+)?(?:today|yesterday|tomorrow|tonight)\\b",
    "\\bthis (?:morning|afternoon|evening)\\b",
    "\\blast (?:night|weekend|week|month|sunday|monday|tuesday|wednesday|thursday|friday|saturday)\\b",
    "\\bearlier this week\\b",
    `\\b${COUNT}\\s+(?:days?|weeks?)\\s+ago\\b`,
    "\\b(?:on\\s+)?\\d{4}-\\d{2}-\\d{2}\\b",
    "\\b(?:on\\s+)?\\d{1,2}[/-]\\d{1,2}[/-]\\d{2,4}\\b",
    `\\b(?:on\\s+)?(?:the\\s+)?\\d{1,2}(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH}\\b(?:\\s*,?\\s*\\d{4}\\b)?`,
    `\\b(?:on\\s+)?${MONTH}\\s+\\d{1,2}(?:st|nd|rd|th)?\\b(?:\\s*,?\\s*\\d{4}\\b)?`,
    "\\b(?:on\\s+)?(?:the\\s+)?\\d{1,2}(?:st|nd|rd|th)\\b",
  ].join("|"),
  "gi"
);

/** Words after a number that make it a quantity or duration, not money. */
const UNIT_AFTER =
  /^\s*(?:%|(?:percent|days?|weeks?|months?|years?|yrs?|hours?|hrs?|h|mins?|minutes?|am|pm|people|persons?|friends|guests|times|kms?|kgs?|gms?|g|grams?|ml|l|lit(?:er|re)s?|pcs|pieces?|packs?|packets?|plates?|cups?|bottles?|tickets?|nights?|x)\b)/i;

const MULTIPLIER: Record<string, number> = { k: 1e3, lakh: 1e5, lac: 1e5, crore: 1e7, cr: 1e7 };

const blank = (s: string) => " ".repeat(s.length);
const maskDates = (text: string) => text.replace(DATE_PHRASES, blank);

/** Every number in the text that could be an amount of money, in order. */
export function findAmounts(text: string): AmountToken[] {
  const masked = maskDates(text);
  const re =
    /((?:\b(?:rs|inr)\b\.?|[₹$€£¥])\s*)?(\d{1,3}(?:,\d{2,3})+(?:\.\d+)?|\d+(?:\.\d+)?)(\s*(?:k|lakhs?|lacs?|crores?|cr)\b)?(\s*(?:rs\b\.?|rupees?\b|bucks\b|inr\b|dollars?\b|euros?\b|pounds?\b|[₹€]|\/-))?/gi;
  const tokens: AmountToken[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(masked))) {
    const [whole, currency, digits, suffix, unit] = m;
    const end = m.index + whole.length;
    const before = masked[m.index - 1] ?? " ";
    const after = masked.slice(end);
    const isMoney = !!(currency || suffix || unit);
    // Part of a word, time or code: "iphone15", "24x7", "9:30", "B-12"
    if (!currency && /[\w.:/-]/.test(before)) continue;
    if (/^(?:[a-z0-9_]|[:/]\d)/i.test(after)) continue;
    if (!isMoney && (UNIT_AFTER.test(after) || digits.length >= 8)) continue; // phone and account numbers

    const base = parseFloat(digits.replace(/,/g, ""));
    const mult = suffix ? MULTIPLIER[suffix.trim().toLowerCase().replace(/s$/, "")] ?? 1 : 1;
    const value = roundMoney(base * mult);
    if (value > 0) tokens.push({ value, start: m.index, end, isMoney });
  }
  return tokens;
}

/** Bank/UPI alerts quote balances and references next to the amount; they belong in UPI Sync. */
const BANK_MESSAGE = /\b(?:debited|credited|a\/c|acct|avl|avail|available bal\w*|upi ref|utr|txn|otp)\b/i;
/** "split 900 with 3 friends, paid 300": the amounts describe one expense. */
const SHARED_COST = /\bsplit\b|\bmy (?:share|part|half)\b/i;
/** "450-500", "450 to 500": one uncertain amount, not two. */
const RANGE = /\d\s*(?:-|–|\bto\b|\bor\b)\s*(?:rs\.?\s*|[₹$€£¥]\s*)?\d/i;

const CONNECTOR = "(?:[,;\\n](?!\\d)|\\.(?=\\s|$)|[&+](?=\\s)|\\b(?:and|then|plus|also)\\b)";
const CONNECTORS = new RegExp(`\\s*${CONNECTOR}(?:\\s*${CONNECTOR})*\\s*`, "gi");

const SPEND_VERB = /\b(?:spent|spend|paid|pay|bought|ordered|cost|costs)\b/i;
const PURCHASE_VERB = /\b(?:bought|ordered|got|had|ate|drank)\b/i;
const VERB_BEFORE_AMOUNT =
  /\b(?:spent|spend|paid|pay|cost|costs|costing|gave|received|earned|got|took|was|were|is|worth|of|at)(?:\s+(?:me|us|about|approx|around|another|only|just|salary))*\s*$/i;
/** "100 back", "200 off": money, but not money spent. */
const NOT_SPENT_AFTER = /^\s*(?:back|cashback|refund(?:ed)?|change|discount|off)\b/i;
const INCOME_NOUN = /\b(?:salary|freelance|dividend|bonus|stipend)\b/i;
const PREPOSITION_AFTER = /^\s*(?:on|for|at|to|towards|from|in|with|as)\b/i;

const MARK = "\u0001"; // stands in for the piece's own amount
const SKIP_PATTERNS = [
  new RegExp(`${MARK}\\s+(?:back|cashback|refund(?:ed)?|change|discount|off|more|less|left|remaining|cheaper)\\b`, "i"),
  new RegExp(`\\b(?:got|get|received)\\s+back\\s+${MARK}`, "i"),
  new RegExp(`\\b(?:had|have|withdrew|saved)\\s+${MARK}`, "i"),
  /\b(?:cashback|refund(?:ed)?|discount|budget|limit|balance)\b/i,
];
const TOTAL_WORD = /\b(?:total|totall?ing|altogether|in all|overall)\b/i;

interface Piece {
  start: number;
  end: number;
  amount: AmountToken | null;
}

const LEADING_FILLER =
  /^(?:[\s,.:;=@-]+|(?:i|i've|ive|we|also|then|just|and|so|but|have|had|spent|spend|paid|pay|bought|ordered|got|took|gave|grabbed|earned|received|cost|costs|another|about|around|approx|only|on|for|at|to|in|towards|from|as|of|with|the|a|an|my|some|was|were|is|it|by)\b)/i;
const TRAILING_FILLER =
  /(?:[\s,.:;=@-]+|\b(?:for|of|was|were|is|it|cost|costs|costing|me|us|worth|on|at|to|about|around|spent|paid|and|with|in|i|which|that))$/i;

function trimFiller(text: string): string {
  let out = text.trim();
  for (let prev = ""; prev !== out; ) {
    prev = out;
    out = out.replace(LEADING_FILLER, "").replace(TRAILING_FILLER, "");
  }
  return out.replace(/\s+/g, " ").trim();
}

/** What the piece's amount was for, or null when it doesn't say. */
function describe(text: string, piece: Piece): string | null {
  const clean = (s: string) =>
    maskDates(s).replace(/\b(?:in|by|via|through|using|with)\s+(?:cash|card|(?:credit|debit) card|upi|gpay|google pay|phonepe|paytm)\b/gi, " ");
  const amount = piece.amount;
  let before = clean(text.slice(piece.start, amount ? amount.start : piece.end));
  const after = amount ? clean(text.slice(amount.end, piece.end)) : "";
  // "At the mall I spent 450 on shoes": what comes before the verb isn't the item
  before = before.replace(/^.*\b(?:spent|spend|paid|pay|bought|ordered|got|took)\b/i, "");
  const joined = trimFiller(`${trimFiller(before) ? before : ""} ${after}`);
  return joined ? joined.charAt(0).toUpperCase() + joined.slice(1) : null;
}

/** Splits text at connectors, ignoring any that fall inside an amount ("Rs. 450", "1,500"). */
function toPieces(text: string, amounts: AmountToken[]): Piece[] {
  const bounds: { start: number; end: number }[] = [];
  let from = 0;
  for (const m of text.matchAll(CONNECTORS)) {
    const at = m.index ?? 0;
    const stop = at + m[0].length;
    if (amounts.some((a) => at < a.end && a.start < at + m[0].trimEnd().length)) continue;
    bounds.push({ start: from, end: at });
    from = stop;
  }
  bounds.push({ start: from, end: text.length });

  const pieces: Piece[] = [];
  for (const b of bounds) {
    if (!text.slice(b.start, b.end).trim()) continue;
    const inside = amounts.filter((a) => a.start >= b.start && a.end <= b.end);
    let own = chooseAmounts(text, b, inside);
    // "450 on dinner 200 on cab" splits before each amount; "dinner 450 cab 200" after each
    const amountFirst =
      own.length > 1 &&
      (PREPOSITION_AFTER.test(text.slice(own[0].end, b.end)) || !trimFiller(maskDates(text.slice(b.start, own[0].start))));
    if (amountFirst) {
      // "1200 for room 204": a trailing number with nothing after it belongs to the description
      own = own.filter((a, i) => i === 0 || a.isMoney || trimFiller(maskDates(text.slice(a.end, own[i + 1]?.start ?? b.end))));
    }
    if (own.length < 2) {
      pieces.push({ ...b, amount: own[0] ?? null });
      continue;
    }
    own.forEach((amount, i) => {
      const start = i === 0 ? b.start : amountFirst ? amount.start : own[i - 1].end;
      const end = i === own.length - 1 ? b.end : amountFirst ? own[i + 1].start : amount.end;
      pieces.push({ start, end, amount });
    });
  }
  return pieces;
}

/** Of the numbers in one stretch of text, the ones that are its price rather than a quantity. */
function chooseAmounts(text: string, b: { start: number; end: number }, found: AmountToken[]): AmountToken[] {
  // "450 including 50 tip": already part of the price
  const inside = found.filter((a) => !/\bincl(?:uding|udes|\.)?\s+(?:a\s+)?$/i.test(text.slice(b.start, a.start)));
  const certain = inside.filter((a) => {
    if (a.isMoney || NOT_SPENT_AFTER.test(text.slice(a.end, b.end))) return true;
    const before = text.slice(b.start, a.start);
    const after = maskDates(text.slice(a.end, b.end));
    if (VERB_BEFORE_AMOUNT.test(before) && !/\b(?:got|took|of|at)\s*$/i.test(before)) return true;
    const afterFor = /\b(?:for|of|at)\s*$/i.test(before);
    const isLast = !after.trim();
    if (a.value < 10) return !afterFor && (isLast || /^\s*(?:on|for)\b/i.test(after));
    return isLast || PREPOSITION_AFTER.test(after);
  });
  if (certain.length > 0) return certain;
  // "200 cab": a bare number before a noun is a price unless something was bought by count
  const stretch = text.slice(b.start, b.end);
  if (PURCHASE_VERB.test(stretch) && !INCOME_NOUN.test(stretch)) return [];
  return inside.filter((a) => a.value >= 10);
}

/** Joins pieces without an amount ("butter" in "bread and butter 100") to the one they describe. */
function attachLoosePieces(text: string, pieces: Piece[]): Piece[] {
  const out: Piece[] = [];
  let waiting: number | null = null; // start of loose text that belongs to the next amount
  pieces.forEach((p, i) => {
    if (p.amount) {
      out.push(waiting === null ? p : { ...p, start: waiting });
      waiting = null;
      return;
    }
    const prev = out[out.length - 1];
    const prevEndsWithAmount = !!prev?.amount && !trimFiller(maskDates(text.slice(prev.amount.end, prev.end)));
    const moreAmounts = pieces.slice(i + 1).some((q) => q.amount);
    if (prev && waiting === null && (!prevEndsWithAmount || !moreAmounts)) prev.end = p.end;
    else if (waiting === null) waiting = p.start;
  });
  return out;
}

/** "450 and 200 on dinner and cab" / "dinner and cab for 450 and 200": pairs them up in order. */
function pairRespectively(text: string, pieces: Piece[]): (string | null)[] | null {
  const priced = pieces.filter((p) => p.amount);
  const loose = pieces.filter((p) => !p.amount);
  if (priced.length < 2 || loose.length !== priced.length - 1) return null;

  const names = priced.map((p) => describe(text, p));
  const looseNames = loose.map((p) => describe(text, p));
  if (looseNames.some((n) => !n)) return null;

  const amountsFirst = priced.every((p, i) => pieces[i] === p);
  if (amountsFirst && names[names.length - 1] && names.slice(0, -1).every((n) => !n)) {
    return [names[names.length - 1], ...looseNames];
  }
  const namesFirst = loose.every((p, i) => pieces[i] === p);
  if (namesFirst && names[0] && names.slice(1).every((n) => !n)) {
    return [...looseNames, names[0]];
  }
  return null;
}

const words = (s: string | null) => (s ?? "").toLowerCase().split(/[^a-z0-9]+/).filter((w) => w && w !== "and");

/** Index of an amount that only restates the sum of the others ("650: 450 on dinner and 200 on cab"). */
function findTotal(texts: string[], names: (string | null)[], amounts: number[]): number {
  if (amounts.length < 2) return -1;
  const sum = amounts.reduce((a, b) => a + b, 0);
  return amounts.findIndex((amount, i) => {
    if (roundMoney(sum - amount) !== amount) return false;
    if (TOTAL_WORD.test(texts[i])) return true;
    if (amounts.length < 3) return false;
    const others = new Set(names.flatMap((n, j) => (j === i ? [] : words(n))));
    return words(names[i]).every((w) => others.has(w));
  });
}

function typeOf(text: string, previous: TransactionType): TransactionType {
  if (/\bgot paid\b|\breceived?\b|\bearn(?:ed)?\b/i.test(text) || /^\s*(?:my\s+)?salary\b/i.test(text)) return "income";
  if (SPEND_VERB.test(text)) return "expense";
  if (INCOME_NOUN.test(text)) return "income";
  // "received 5000 from Rahul and 2000 from Sam", but not "salary 50000, rent 15000"
  return previous === "income" && /\b(?:from|as)\b/i.test(text) ? "income" : "expense";
}

/**
 * Splits a statement containing two or more amounts into separate transactions.
 * Returns null when there is only one, or when the text can't be split safely;
 * the caller then treats it as a single transaction.
 */
export function splitTransactions(message: string, referenceDate: Date = new Date()): SplitResult | null {
  const text = message.trim();
  const amounts = findAmounts(text);
  if (amounts.length < 2 || BANK_MESSAGE.test(text) || SHARED_COST.test(text) || RANGE.test(maskDates(text))) return null;

  const raw = toPieces(text, amounts);
  const paired = pairRespectively(text, raw);
  const pieces = paired ? raw.filter((p) => p.amount) : attachLoosePieces(text, raw);
  if (pieces.length < 2) return null;

  const texts = pieces.map((p) => text.slice(p.start, p.end));
  const names = paired ?? pieces.map((p) => describe(text, p));
  const values = pieces.map((p) => p.amount!.value);
  const totalIndex = findTotal(texts, names, values);

  // Without a verb, only accept text where every amount is explained ("dinner 450, cab 200")
  const hasVerb = SPEND_VERB.test(text) || /\b(?:received|earned|got|gave|salary)\b/i.test(text);
  if (!hasVerb && names.some((n, i) => !n && i !== totalIndex)) return null;

  const dateOf = (s: string) => parseRelativeDate(s, referenceDate)?.dateStr ?? null;
  const ownDates = pieces.map((p) =>
    dateOf(`${text.slice(p.start, p.amount!.start)} ${text.slice(p.amount!.end, p.end)}`)
  );
  const distinct = Array.from(new Set(ownDates.filter((d): d is string => !!d)));
  let date = distinct[0] ?? toLocalDateStr(referenceDate);
  let type: TransactionType = "expense";

  const items: SplitItem[] = [];
  const skippedAmounts: number[] = [];
  pieces.forEach((p, i) => {
    date = ownDates[i] ?? date;
    if (i === totalIndex) return;
    const marked = `${text.slice(p.start, p.amount!.start)}${MARK}${text.slice(p.amount!.end, p.end)}`;
    if (TOTAL_WORD.test(marked) || SKIP_PATTERNS.some((re) => re.test(marked))) {
      skippedAmounts.push(values[i]);
      return;
    }
    type = typeOf(texts[i], type);
    items.push({ type, amount: values[i], description: names[i], date });
  });

  return items.length > 0 ? { items, skippedAmounts } : null;
}
