import { parseRelativeDate } from "../dateService";
import { TransactionDraft, TransactionType } from "../transactionService";
import { resolveAllPeriods } from "./periodResolver";
import { AmountToken, findAmounts, splitTransactions } from "./transactionSplitter";
import { toLocalDateStr } from "../../utils/dateUtils";

export type DetectedIntent =
  | "record_transaction"
  | "record_transactions"
  | "financial_query"
  | "correction"
  | "deletion"
  | "clarification_answer"
  | "general_chat";

export interface ParsedTransactionIntent {
  intent: "record_transaction";
  draft: TransactionDraft;
}

/** Several transactions in one message: "450 on dinner and 200 on cab". */
export interface ParsedTransactionsIntent {
  intent: "record_transactions";
  drafts: TransactionDraft[];
  /** Amounts mentioned that aren't recorded (change, refunds, balances); the user is told about them. */
  skippedAmounts: number[];
}

export type FinancialQueryType =
  | "spend_total"
  | "income_total"
  | "net_cash_flow"
  | "savings" // income minus expenses / "how much do I have left"
  | "compare_month" // compares two periods (defaults to this period vs the previous one)
  | "biggest_category"
  | "category_spend"
  | "category_breakdown"
  | "list_transactions"
  | "recurring"
  | "budget_status" // "am I over budget?", "how much of my food budget is left?"
  | "affordability" // "can I afford a 20000 phone?"
  | "follow_up" // "what about last month?" — reuse the previous question with a new period
  | "ambiguous"; // a money question we can't pin down ("how much?")

export interface ParsedFinancialQueryIntent {
  intent: "financial_query";
  queryType: FinancialQueryType;
  /** Period phrase found in the message ("today", "last pay cycle", "september 2026"), or "" when none. */
  datePhrase: string;
  /** Second period for comparisons, when the user named one. */
  comparePhrase?: string;
  categoryFilter?: string;
  /** Affordability: the price, when the user gave one, and what they want to buy. */
  amount?: number;
  item?: string;
  /** Budget questions: the user asked to change a budget, which Penny can't do. */
  wantsBudgetChange?: boolean;
}

export interface ParsedCorrectionIntent {
  intent: "correction";
  field: "amount" | "date" | "category" | "description";
  value: any;
}

export interface ParsedDeletionIntent {
  intent: "deletion";
  target: "last_transaction" | "specific";
}

export interface ParsedClarificationIntent {
  intent: "clarification_answer";
  amount?: number;
  description?: string;
  category?: string;
  dateStr?: string;
}

export interface ParsedGeneralIntent {
  intent: "general_chat";
  response?: string;
}

export type ParseResult =
  | ParsedTransactionIntent
  | ParsedTransactionsIntent
  | ParsedFinancialQueryIntent
  | ParsedCorrectionIntent
  | ParsedDeletionIntent
  | ParsedClarificationIntent
  | ParsedGeneralIntent;

// Category mappings by keyword
const CATEGORY_KEYWORDS: Record<string, string[]> = {
  "Food & Dining": [
    "dinner",
    "lunch",
    "breakfast",
    "coffee",
    "cafe",
    "tea",
    "pizza",
    "burger",
    "zomato",
    "swiggy",
    "restaurant",
    "dining",
    "food",
    "snack",
    "snacks",
  ],
  Groceries: ["groceries", "grocery", "supermarket", "vegetables", "veggies", "milk", "fruits", "mart"],
  Transportation: [
    "uber",
    "ola",
    "taxi",
    "cab",
    "auto",
    "fuel",
    "petrol",
    "diesel",
    "metro",
    "bus",
    "train",
    "commute",
    "flight",
  ],
  Shopping: ["shopping", "clothes", "shoes", "shirt", "amazon", "flipkart", "myntra", "store"],
  Entertainment: ["movie", "cinema", "netflix", "spotify", "game", "steam", "concert", "entertainment"],
  "Bills & Utilities": ["rent", "electricity", "water", "wifi", "internet", "bill", "recharge", "gas"],
  Healthcare: ["medicine", "doctor", "pharmacy", "hospital", "clinic", "health"],
  Salary: ["salary", "paycheck", "wage", "stipend"],
  Freelance: ["freelance", "contract", "consulting", "side gig", "upwork", "fiverr", "client"],
  Investment: ["dividend", "interest", "stock", "crypto", "mutual fund"],
};

/**
 * Infer category from description text.
 */
export function inferCategory(text: string, type: TransactionType): string {
  const lower = text.toLowerCase();

  for (const [category, keywords] of Object.entries(CATEGORY_KEYWORDS)) {
    if (keywords.some((kw) => lower.includes(kw))) {
      return category;
    }
  }

  return type === "income" ? "Income" : "General";
}

/**
 * Extracts a numeric amount from text (handles ₹, Rs, INR, $, commas).
 */
export function extractAmount(text: string): number | null {
  // 1. Matches formatted currency like ₹65,000, Rs. 450, $200, 5,000
  const currencyMatch = text.match(
    /(?:₹|rs\.?|inr|\$)\s*([\d,]+(?:\.\d+)?)/i
  );
  if (currencyMatch) {
    const raw = currencyMatch[1].replace(/,/g, "");
    const val = parseFloat(raw);
    if (!isNaN(val) && val > 0) return val;
  }

  // 2. Matches "spent 450", "received 5000", "got 65000"
  const verbAmountMatch = text.match(
    /(?:spent|spend|paid|cost|received|got|earned|received|paid)\s+(?:about|approx|around)?\s*([\d,]+(?:\.\d+)?)/i
  );
  if (verbAmountMatch) {
    const raw = verbAmountMatch[1].replace(/,/g, "");
    const val = parseFloat(raw);
    if (!isNaN(val) && val > 0) return val;
  }

  // 3. Standalone number like "12,000" or "450" (often in multi-turn answers)
  const standaloneMatch = text.match(/^\s*(?:₹|rs\.?|\$)?\s*([\d,]+(?:\.\d+)?)\s*$/i);
  if (standaloneMatch) {
    const raw = standaloneMatch[1].replace(/,/g, "");
    const val = parseFloat(raw);
    if (!isNaN(val) && val > 0) return val;
  }

  // 4. Any positive number in the string (fallback)
  const anyNumMatch = text.match(/\b(\d{2,}(?:,\d+)*(?:\.\d+)?)\b/);
  if (anyNumMatch) {
    const raw = anyNumMatch[1].replace(/,/g, "");
    const val = parseFloat(raw);
    if (!isNaN(val) && val > 0) return val;
  }

  return null;
}

const INCOME_CATEGORIES = new Set(["Salary", "Freelance", "Investment"]);

const has = (text: string, re: RegExp) => re.test(text);

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** True when a message reads as a question or request for information rather than a statement. */
export function isQuestionLike(lower: string): boolean {
  return (
    /\?\s*$/.test(lower) ||
    /^(?:how|what|what's|whats|which|where|when|who|show|list|tell|give|compare|did|do|does|am|is|are|can|could|have|has|summari[sz]e|break ?down|top|any)\b/.test(lower) ||
    /\bhow (?:much|many)\b/.test(lower)
  );
}

/** Finds a canonical expense category mentioned in a message (word-boundary match). */
function findExpenseCategory(lower: string): string | undefined {
  for (const [catName, keywords] of Object.entries(CATEGORY_KEYWORDS)) {
    if (INCOME_CATEGORIES.has(catName)) continue;
    const words = [...keywords, catName.toLowerCase()];
    if (words.some((kw) => new RegExp(`\\b${escapeRegExp(kw)}\\b`).test(lower))) {
      return catName;
    }
  }
  return undefined;
}

const RECORDED_VERB = /\b(?:spent|bought|paid|ordered|received|earned)\b/;

/** The price in "can I afford the iPhone 17 for 80000?" (80000, not 17). */
function findPrice(message: string): AmountToken | null {
  const priced = findAmounts(message).filter(
    (a) =>
      a.isMoney ||
      a.value >= 100 ||
      /(?:^|\b(?:for|at|of|worth|cost|costs|costing|spend|afford|a|an|is|about|around))\s*$/i.test(message.slice(0, a.start))
  );
  return priced.reduce<AmountToken | null>((best, a) => (!best || a.value > best.value ? a : best), null);
}

/** What the user wants to buy: "can I afford a 20000 phone this month?" → "phone". */
function findPurchase(message: string, price: AmountToken | null): string | undefined {
  const text = price ? `${message.slice(0, price.start)} ${message.slice(price.end)}` : message;
  const item = text
    .replace(/^.*\b(?:afford(?:able)?|buy|purchase|spend|splurge|enough)\b/i, " ")
    .replace(/\b(?:today|tonight|tomorrow|right now|now|this (?:week|weekend|month|year|pay cycle)|next (?:week|weekend|month|year))\b/gi, " ")
    .replace(/[?!.,]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^(?:(?:money|to|buy|get|on|for|a|an|the|this|that|it|some|my|new|of|worth|costing|at)\b\s*)+/i, "")
    .replace(/(?:\s*\b(?:for|at|on|worth|costing|that costs?|of|around|about|or not|with|from|in|and))+$/i, "")
    .trim();
  return item || undefined;
}

/** "Can I afford…", "do I have enough for…", "should I buy … for ₹3,000?" */
function detectAffordability(message: string, lower: string): Pick<ParsedFinancialQueryIntent, "amount" | "item"> | null {
  const question = isQuestionLike(lower);
  if (!question && RECORDED_VERB.test(lower)) return null; // "I spent 20000 on a phone I can't afford"
  const price = findPrice(message);
  const asks =
    /\bafford(?:able)?\b/.test(lower) ||
    (question &&
      price !== null &&
      (/^(?:can|could|should|may) (?:i|we)\b.*\b(?:buy|spend|purchase|splurge)\b/.test(lower) ||
        /\b(?:have|got|there)\b.*\benough\b/.test(lower)));
  return asks ? { amount: price?.value, item: findPurchase(message, price) } : null;
}

const BUDGET_CHANGE = /\b(?:set|change|update|increase|raise|lower|reduce|decrease|cut|create|make|add|delete|remove)\b.*\bbudgets?\b/;

function detectBudgetQuestion(lower: string): Pick<ParsedFinancialQueryIntent, "categoryFilter" | "wantsBudgetChange"> | null {
  const question = isQuestionLike(lower);
  if (!question && RECORDED_VERB.test(lower)) return null; // "I spent 5000 on a budget hotel"
  const hasAmount = findAmounts(lower).length > 0;
  const categoryFilter = findExpenseCategory(lower);
  if (/\bbudgets?\b/.test(lower)) {
    const wantsBudgetChange = BUDGET_CHANGE.test(lower);
    // "budget hotel 5000" is a purchase, not a question
    return question || wantsBudgetChange || !hasAmount ? { categoryFilter, wantsBudgetChange } : null;
  }
  if (question && /\bover[- ]?spen(?:t|d|ding)\b/.test(lower)) return { categoryFilter };
  if (categoryFilter && !hasAmount && /\bcan i (?:still )?spend on\b/.test(lower)) return { categoryFilter };
  return null;
}

/**
 * Classifies information requests about the user's own finances. Returns null
 * for statements (which may be transactions to record).
 */
export function detectFinancialQuery(
  message: string,
  referenceDate: Date = new Date()
): ParsedFinancialQueryIntent | null {
  const lower = message.trim().toLowerCase();
  const periods = resolveAllPeriods(lower, referenceDate);
  const datePhrase = periods[0]?.phrase ?? "";
  const make = (
    queryType: FinancialQueryType,
    extra: Partial<ParsedFinancialQueryIntent> = {}
  ): ParsedFinancialQueryIntent => ({ intent: "financial_query", queryType, datePhrase, ...extra });

  // Follow-ups that only change the period: "what about last month?", "and the last pay cycle?"
  const isFollowUp =
    /^(?:what|how)\s+about\b|^and\b|^same\s+(?:for|in)\b|^(?:for|in)\s+(?:the\s+)?(?:last|this|previous)\b/.test(lower);
  const mentionsMoney =
    /\b(spen[dt]|spending|expens\w*|cost|paid|pay|bought|earn\w*|income|salary|received|save|saved|saving|left|remaining|balance|categor\w*|transactions?|purchases?|recurring|subscriptions?|budget|money|cash|net)\b/.test(lower);
  if (isFollowUp && periods.length > 0 && !mentionsMoney) {
    return make("follow_up");
  }

  // Before the generic checks: "food budget left" is about the budget, not overall savings
  if (has(lower, /\b(?:what|how much) can (?:i|we) afford\b/)) return make("savings");
  const purchase = detectAffordability(message.trim(), lower);
  if (purchase) return make("affordability", purchase);
  const budget = detectBudgetQuestion(lower);
  if (budget) return make("budget_status", budget);

  if (!isQuestionLike(lower)) return null;

  // Recurring payments / subscriptions
  if (has(lower, /\brecurring\b|\bsubscriptions?\b|\brepeat(?:ing|ed)?\b|\bregular (?:payments|expenses|bills)\b|\bevery month\b|\bmonthly (?:bills|payments|expenses)\b/)) {
    return make("recurring");
  }

  // Comparisons between periods
  if (
    has(lower, /\bcompare|\bvs\.?\b|\bversus\b|\bcompared (?:to|with)\b|\bdifference between\b|\b(?:more|less) than (?:last|previous)\b/) ||
    (periods.length >= 2 && has(lower, /\b(spen[dt]|spending|expens)/))
  ) {
    return make("compare_month", {
      datePhrase: periods[0]?.phrase ?? "",
      comparePhrase: periods[1]?.phrase,
    });
  }

  // Top category — before category/income checks ("which category did I spend the most on?")
  if (
    has(lower, /\b(?:most|biggest|highest|largest|top|maximum)\b/) &&
    has(lower, /\b(?:categor\w*|spen[dt]|spending|expens\w*|money go|where)\b/)
  ) {
    return make("biggest_category");
  }

  // Remaining money / savings / net
  if (has(lower, /\bleft\b|\bremaining\b|\bremain\b|\bbalance\b|\bsav(?:e|ed|ing|ings)\b|\bnet\b|\bsurplus\b|\bdeficit\b|\bcash ?flow\b/)) {
    return make("savings");
  }

  // Breakdown by category
  if (has(lower, /\bbreak ?down\b|\bby category\b|\bcategories\b|\bcategory wise\b|\bsplit by\b/)) {
    return make("category_breakdown");
  }

  // Listing transactions
  if (
    has(lower, /\b(?:list|show|see|display|what (?:are|were))\b/) &&
    has(lower, /\b(?:transactions?|expenses|purchases|payments|spending history|entries)\b/)
  ) {
    return make("list_transactions");
  }

  // Income
  if (has(lower, /\bearn(?:ed|ings)?\b|\bincome\b|\bsalary\b|\breceived?\b|\bgot paid\b|\bcredited\b|\bmake\b|\bmade\b/)) {
    return make("income_total");
  }

  // Spend in a specific category ("on food", "for groceries")
  const category = findExpenseCategory(lower);
  if (category) {
    return make("category_spend", { categoryFilter: category });
  }

  // Total spending
  if (has(lower, /\bspen[dt]\b|\bspending\b|\bexpens\w*\b|\bcost\b|\bpaid\b|\bpay(?:ments?)?\b|\bbought\b|\bpurchases?\b|\boutgoings?\b/)) {
    return make("spend_total");
  }

  // A money question with nothing to anchor it ("how much?", "how much in september?")
  if (has(lower, /\bhow much\b|\bmoney\b|\bfinances?\b|\bsummary\b|\boverview\b/)) {
    return make(has(lower, /\bsummary\b|\boverview\b|\bfinances?\b/) ? "savings" : "ambiguous");
  }

  return null;
}

/**
 * Main deterministic parser for natural language user messages.
 */
export function parseUserMessage(
  message: string,
  referenceDate: Date = new Date(),
  pendingContext?: {
    isAwaitingAmount?: boolean;
    isAwaitingDescription?: boolean;
    pendingDraft?: Partial<TransactionDraft>;
    lastCreatedTransactionId?: string;
    /** Set after Penny asked what something costs. */
    pendingPurchase?: { item?: string };
  }
): ParseResult {
  const trimmed = message.trim();
  const lower = trimmed.toLowerCase();

  // -------------------------------------------------------------
  // 1. Deletion Intent
  // -------------------------------------------------------------
  if (
    lower.includes("delete the transaction") ||
    lower.includes("delete the last transaction") ||
    lower.includes("delete that") ||
    lower.includes("remove the transaction") ||
    lower.includes("delete transaction i just added") ||
    lower.includes("undo that transaction")
  ) {
    return {
      intent: "deletion",
      target: "last_transaction",
    };
  }

  // -------------------------------------------------------------
  // 2. Correction Intent ("Actually, it was ₹900", "Change that to entertainment", "That was two days ago, not yesterday")
  // -------------------------------------------------------------
  if (
    lower.startsWith("actually") ||
    lower.startsWith("no,") ||
    lower.includes("change that to") ||
    lower.includes("change category to") ||
    lower.includes("not yesterday") ||
    lower.includes("it was for")
  ) {
    // Check if correcting amount
    const amt = extractAmount(lower);
    if (amt !== null && (lower.includes("was") || lower.includes("actually") || lower.includes("make it"))) {
      return {
        intent: "correction",
        field: "amount",
        value: amt,
      };
    }

    // Check if correcting date
    const parsedDate = parseRelativeDate(lower, referenceDate);
    if (parsedDate && (lower.includes("ago") || lower.includes("was") || lower.includes("not"))) {
      return {
        intent: "correction",
        field: "date",
        value: parsedDate.dateStr,
      };
    }

    // Check if correcting category
    for (const [catName] of Object.entries(CATEGORY_KEYWORDS)) {
      if (lower.includes(catName.toLowerCase())) {
        return {
          intent: "correction",
          field: "category",
          value: catName,
        };
      }
    }

    // Check if correcting description
    const descMatch = lower.match(/(?:it was for|for)\s+([a-zA-Z\s]+)/);
    if (descMatch) {
      return {
        intent: "correction",
        field: "description",
        value: descMatch[1].trim(),
      };
    }
  }

  // "Around 20k" after "How much does it cost?" is a price to check, not a new expense
  if (pendingContext?.pendingPurchase && !RECORDED_VERB.test(lower) && !isQuestionLike(lower)) {
    const prices = findAmounts(trimmed);
    if (prices.length === 1 && trimmed.split(/\s+/).length <= 6) {
      return {
        intent: "financial_query",
        queryType: "affordability",
        datePhrase: "",
        amount: prices[0].value,
        item: pendingContext.pendingPurchase.item,
      };
    }
  }

  // Several amounts in one statement are several transactions. Checked before the
  // clarification step so "dinner 300 and cab 200" isn't stored as one description.
  if (!isQuestionLike(lower)) {
    const split = splitTransactions(trimmed, referenceDate);
    const answersPending =
      !pendingContext?.isAwaitingDescription ||
      RECORDED_VERB.test(lower) ||
      split?.items.reduce((sum, i) => sum + i.amount, 0) === pendingContext.pendingDraft?.amount;
    if (split && answersPending) {
      return {
        intent: "record_transactions",
        drafts: split.items.map((item) => {
          const isFreelance = item.type === "income" && /\bfreelance\b/i.test(item.description ?? "");
          const isSalary = item.type === "income" && /\bsalary\b/i.test(item.description ?? "");
          const description = isSalary
            ? "Salary"
            : isFreelance
            ? "Freelance Project"
            : item.description ?? (item.type === "income" ? "Income" : null);
          return {
            type: item.type,
            amount: item.amount,
            currency: "INR",
            description,
            category: description ? inferCategory(description, item.type) : null,
            transactionDate: item.date,
            confidence: 0.9,
            missingFields: description ? [] : ["description" as const],
            requiresConfirmation: false,
          };
        }),
        skippedAmounts: split.skippedAmounts,
      };
    }
  }

  // -------------------------------------------------------------
  // 3. Multi-Turn Clarification Follow-up
  // If Penny was waiting for an amount or description
  // -------------------------------------------------------------
  if (pendingContext?.isAwaitingAmount) {
    const amt = extractAmount(lower);
    if (amt !== null) {
      return {
        intent: "clarification_answer",
        amount: amt,
      };
    }
  }

  if (pendingContext?.isAwaitingDescription) {
    // Single word or short phrase response like "Dinner", "Shopping", "Dinner with friends"
    if (trimmed.length > 0 && !isQuestionLike(lower)) {
      const cat = inferCategory(trimmed, "expense");
      return {
        intent: "clarification_answer",
        description: trimmed,
        category: cat,
      };
    }
  }

  // -------------------------------------------------------------
  // 4. Financial Query Intent (DO NOT CREATE TRANSACTIONS FOR QUERIES!)
  // Checked before transaction recording: "Which category did I spend the most on?"
  // contains "spend" but is a question, never a new expense.
  // -------------------------------------------------------------
  const query = detectFinancialQuery(trimmed, referenceDate);
  if (query) return query;

  // -------------------------------------------------------------
  // 5. Transaction Recording Intent (Income or Expense)
  // -------------------------------------------------------------
  const isIncome =
    lower.includes("salary") ||
    lower.includes("got paid") ||
    lower.includes("received") ||
    lower.includes("freelance") ||
    lower.includes("earned") ||
    lower.includes("dividend") ||
    lower.includes("bonus");

  const isExpense =
    lower.includes("spent") ||
    lower.includes("spend") ||
    lower.includes("bought") ||
    lower.includes("paid") ||
    lower.includes("ordered") ||
    lower.includes("cost");

  if (isIncome || isExpense) {
    const type: TransactionType = isIncome ? "income" : "expense";
    const amount = extractAmount(lower);

    // Resolve date deterministically using dateService
    const parsedDate = parseRelativeDate(lower, referenceDate);
    const dateStr = parsedDate ? parsedDate.dateStr : toLocalDateStr(referenceDate);

    // Extract description & category
    let description: string | null = null;
    let category: string | null = null;

    if (type === "income") {
      if (lower.includes("salary")) {
        description = "Salary";
        category = "Salary";
      } else if (lower.includes("freelance")) {
        description = "Freelance Project";
        category = "Freelance";
      } else {
        // Try to find what it was for
        const forMatch = lower.match(/(?:for|from)\s+([a-zA-Z\s]+)/);
        description = forMatch ? forMatch[1].trim() : "Income";
        category = inferCategory(description, "income");
      }
    } else {
      // Expense description extraction: "spent 450 on dinner yesterday", "200 on coffee this morning"
      const onMatch = lower.match(/(?:on|for)\s+([a-zA-Z\s]+?)(?:\s+(?:today|yesterday|this morning|last night|the day before yesterday|\d+\s+days\s+ago|$))/i);
      if (onMatch) {
        description = onMatch[1].trim();
      } else {
        // Try keywords
        for (const [catName, keywords] of Object.entries(CATEGORY_KEYWORDS)) {
          const found = keywords.find((k) => lower.includes(k));
          if (found) {
            description = found.charAt(0).toUpperCase() + found.slice(1);
            category = catName;
            break;
          }
        }
      }

      if (description && !category) {
        category = inferCategory(description, "expense");
      }
    }

    const missingFields: ("amount" | "description" | "category" | "date")[] = [];
    if (amount === null) missingFields.push("amount");
    if (!description && type === "expense") missingFields.push("description");

    const draft: TransactionDraft = {
      type,
      amount,
      currency: "INR",
      description: description || (type === "income" ? "Income" : null),
      category: category || (type === "income" ? "Salary" : null),
      transactionDate: dateStr,
      confidence: 0.95,
      missingFields,
      requiresConfirmation: false,
    };

    return {
      intent: "record_transaction",
      draft,
    };
  }

  // -------------------------------------------------------------
  // 6. Standalone Amount or Short Form Message fallback
  // E.g., "₹450 on lunch" or "Coffee 200"
  // -------------------------------------------------------------
  const amt = extractAmount(lower);
  if (amt !== null) {
    const onMatch = lower.match(/(?:on|for)\s+([a-zA-Z\s]+)/i);
    const desc = onMatch ? onMatch[1].trim() : null;
    const cat = desc ? inferCategory(desc, "expense") : null;
    const parsedDate = parseRelativeDate(lower, referenceDate);
    const dateStr = parsedDate ? parsedDate.dateStr : toLocalDateStr(referenceDate);

    const draft: TransactionDraft = {
      type: "expense",
      amount: amt,
      currency: "INR",
      description: desc,
      category: cat,
      transactionDate: dateStr,
      confidence: 0.8,
      missingFields: desc ? [] : ["description"],
      requiresConfirmation: false,
    };

    return {
      intent: "record_transaction",
      draft,
    };
  }

  // Default General Chat
  return {
    intent: "general_chat",
    response: "I'm Penny, your AI finance assistant. You can tell me what you spent or earned (e.g. 'I spent ₹450 on dinner yesterday') or ask financial questions (e.g. 'How much did I spend this month?').",
  };
}

