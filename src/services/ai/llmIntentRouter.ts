import { modelAdapter } from "./modelAdapter";
import { FinancialQueryType, ParseResult, inferCategory } from "./ruleBasedParser";
import { resolvePeriod } from "./periodResolver";
import { parseRelativeDate } from "../dateService";
import { toLocalDateStr } from "../../utils/dateUtils";

/**
 * Tool-calling bridge to the open-weight model.
 *
 * The model is only ever asked to pick ONE tool and its arguments (JSON). It never
 * sees or produces financial figures: every number Penny shows comes from the
 * deterministic query services. Anything the model returns is validated, and
 * invalid / hallucinated arguments make us fall back to the rule engine.
 */

const QUERY_TOOLS: Record<string, FinancialQueryType> = {
  get_spending_total: "spend_total",
  get_income_total: "income_total",
  get_remaining_balance: "savings",
  compare_spending: "compare_month",
  get_top_category: "biggest_category",
  get_category_spending: "category_spend",
  get_category_breakdown: "category_breakdown",
  list_transactions: "list_transactions",
  get_recurring_expenses: "recurring",
  get_budget_status: "budget_status",
  check_affordability: "affordability",
};

const TOOL_NAMES = [...Object.keys(QUERY_TOOLS), "record_expense", "record_income", "chat"];

export function buildRouterPrompt(today: string): string {
  return `You are the intent router for Penny, a personal finance assistant. Today is ${today}.
Choose exactly ONE tool for the user's message and reply with JSON only:
{"tool": <name>, "period": <string|null>, "compare_period": <string|null>, "category": <string|null>, "amount": <number|null>, "description": <string|null>, "date": <"YYYY-MM-DD"|null>}

Tools:
- get_spending_total: total amount spent in a period
- get_income_total: income earned/received in a period
- get_remaining_balance: income minus expenses / money left / savings in a period
- compare_spending: compare spending of "period" with "compare_period"
- get_top_category: category with the highest spending
- get_category_spending: spending in one category (set "category")
- get_category_breakdown: spending split by category
- list_transactions: list recent transactions
- get_recurring_expenses: subscriptions / repeating bills
- get_budget_status: whether the user is over budget / how much of a budget is left (set "category" if one is named)
- check_affordability: whether the user can afford something (set "amount" to its price and "description" to the item)
- record_expense: the user states they spent money (amount, description, date)
- record_income: the user states they received money (amount, description, date)
- chat: greetings or anything not about the user's own money

"period" must be a phrase like "today", "yesterday", "this week", "last week", "this month", "last month", "this pay cycle", "last pay cycle", "last 30 days", "september 2026", or null.
Never invent amounts: only fill "amount" if the number is written in the message.`;
}

function asString(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

/** Numbers the user actually typed (₹1,500 → 1500), used to reject invented amounts. */
function numbersInText(text: string): number[] {
  return (text.match(/\d[\d,]*(?:\.\d+)?/g) || [])
    .map((n) => parseFloat(n.replace(/,/g, "")))
    .filter((n) => !isNaN(n));
}

/** The model's amount, or null unless it is one the user wrote. */
function typedAmount(raw: unknown, message: string): number | null {
  const n = typeof raw === "number" ? raw : Number(raw);
  return Number.isFinite(n) && n > 0 && numbersInText(message).includes(n) ? n : null;
}

/**
 * Validates the model's JSON and converts it into the same ParseResult the rule
 * engine produces. Returns null when the output is unusable.
 */
export function toParseResult(
  raw: unknown,
  message: string,
  referenceDate: Date
): ParseResult | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const tool = asString(obj.tool);
  if (!tool || !TOOL_NAMES.includes(tool)) return null;

  // Only keep period phrases we can actually resolve deterministically
  const periodPhrase = asString(obj.period);
  const comparePhrase = asString(obj.compare_period);
  const datePhrase = periodPhrase && resolvePeriod(periodPhrase, referenceDate) ? periodPhrase : "";
  const validCompare = comparePhrase && resolvePeriod(comparePhrase, referenceDate) ? comparePhrase : undefined;

  if (tool in QUERY_TOOLS) {
    const queryType = QUERY_TOOLS[tool];
    const category = asString(obj.category);
    if (queryType === "category_spend" && !category) return null;
    return {
      intent: "financial_query",
      queryType,
      datePhrase,
      comparePhrase: validCompare,
      categoryFilter: category ?? undefined,
      ...(queryType === "affordability" && {
        amount: typedAmount(obj.amount, message) ?? undefined,
        item: asString(obj.description) ?? undefined,
      }),
    };
  }

  if (tool === "record_expense" || tool === "record_income") {
    const type = tool === "record_income" ? "income" : "expense";
    const amount = typedAmount(obj.amount, message);
    const description = asString(obj.description);
    const dateRaw = asString(obj.date);
    const date =
      dateRaw && /^\d{4}-\d{2}-\d{2}$/.test(dateRaw)
        ? dateRaw
        : parseRelativeDate(message, referenceDate)?.dateStr ?? toLocalDateStr(referenceDate);
    const missingFields: ("amount" | "description")[] = [];
    if (amount === null) missingFields.push("amount");
    if (!description && type === "expense") missingFields.push("description");
    return {
      intent: "record_transaction",
      draft: {
        type,
        amount,
        currency: "INR",
        description: description ?? (type === "income" ? "Income" : null),
        category: description ? inferCategory(description, type) : type === "income" ? "Salary" : null,
        transactionDate: date,
        confidence: 0.75,
        missingFields,
        requiresConfirmation: false,
      },
    };
  }

  return { intent: "general_chat" };
}

/** Asks the model to route a message. Returns null if the model is down or its output is invalid. */
export async function routeWithModel(
  message: string,
  referenceDate: Date,
  history: { role: "user" | "assistant"; content: string }[] = []
): Promise<ParseResult | null> {
  const content = await modelAdapter.chatCompletion(
    [
      { role: "system", content: buildRouterPrompt(toLocalDateStr(referenceDate)) },
      // A little context lets follow-ups like "and for food?" route correctly
      ...history.slice(-4),
      { role: "user", content: message },
    ],
    { jsonMode: true, temperature: 0 }
  );
  if (!content) return null;

  try {
    const jsonText = content.slice(content.indexOf("{"), content.lastIndexOf("}") + 1);
    return toParseResult(JSON.parse(jsonText), message, referenceDate);
  } catch {
    return null;
  }
}

/**
 * Short conversational reply for non-financial chat. Replies that contain any
 * figures are discarded so the model can never state amounts about the user.
 */
export async function chatReplyWithModel(message: string): Promise<string | null> {
  const content = await modelAdapter.chatCompletion(
    [
      {
        role: "system",
        content:
          "You are Penny, a friendly personal finance assistant inside the Expenso app. Reply in at most two sentences. " +
          "You cannot see the user's data in this reply, so never mention amounts, numbers, transactions or account details. " +
          "If they ask about their money, tell them to ask e.g. 'How much did I spend this month?'.",
      },
      { role: "user", content: message },
    ],
    { temperature: 0.4 }
  );
  if (!content || /\d|₹|\$|€|£|rs\.?\s/i.test(content)) return null;
  return content.trim();
}
