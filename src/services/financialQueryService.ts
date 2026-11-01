import { supabase } from "../lib/supabase";
import { DateRangeResult } from "./dateService";
import { subMonths, startOfMonth, endOfMonth, format } from "date-fns";
import { FinancialDataError } from "./periodSummaryService";
import {
  computeEffectiveIncome,
  roundMoney,
  toAmount,
  toLocalDateStr,
} from "../utils/dateUtils";

export { FinancialDataError };

export interface CategorySpend {
  category: string;
  amount: number;
  percentage: number;
  color?: string;
}

export interface FinancialSummary {
  periodLabel: string;
  startDate: string;
  endDate: string;
  totalIncome: number;
  totalExpenses: number;
  netCashFlow: number; // Income - Expenses
  savingsRate: number; // % of income saved
  biggestCategory: CategorySpend | null;
  categoryBreakdown: CategorySpend[];
  expenseCount: number;
  incomeCount: number;
}

export interface PeriodComparison {
  currentPeriodLabel: string;
  previousPeriodLabel: string;
  currentExpense: number;
  previousExpense: number;
  difference: number;
  percentageChange: number;
  increased: boolean;
  currentCount: number;
  previousCount: number;
}

export interface ExpenseRecord {
  id: string;
  amount: number;
  description: string;
  date: string;
  category: string;
}

export interface IncomeRecord {
  id: string;
  amount: number;
  description: string;
  date: string;
  category: string;
  isHoliday: boolean;
  holidayType: string | null;
  inHandAmount: number;
}

export interface RecurringExpense {
  name: string;
  category: string;
  averageAmount: number;
  occurrences: number;
  monthsSeen: number;
  lastDate: string;
  frequency: "monthly" | "weekly" | "irregular";
}

/** Category synonyms so "food" finds a "Food & Dining" or "Dining Out" category and vice versa. */
const CATEGORY_SYNONYMS: Record<string, string[]> = {
  food: ["food", "dining", "restaurant", "meal", "zomato", "swiggy", "lunch", "dinner", "breakfast", "cafe", "coffee"],
  groceries: ["grocery", "groceries", "supermarket", "bigbasket", "blinkit", "zepto", "instamart", "mart"],
  transport: ["transport", "travel", "uber", "ola", "rapido", "cab", "taxi", "fuel", "petrol", "metro", "bus", "train", "flight"],
  shopping: ["shopping", "amazon", "flipkart", "myntra", "ajio", "clothes", "shoes"],
  entertainment: ["entertainment", "movie", "netflix", "spotify", "prime", "hotstar", "game", "concert"],
  bills: ["bill", "bills", "utilities", "utility", "electricity", "water", "internet", "wifi", "recharge", "rent", "gas"],
  health: ["health", "healthcare", "medical", "medicine", "pharmacy", "doctor", "hospital", "clinic"],
  education: ["education", "course", "tuition", "books", "school", "college"],
};

function synonymsFor(keyword: string): string[] {
  const lower = keyword.toLowerCase().trim();
  for (const words of Object.values(CATEGORY_SYNONYMS)) {
    if (words.some((w) => lower.includes(w) || w.includes(lower))) return words;
  }
  // "Food & Dining" → ["food", "dining"]
  return lower.split(/[^a-z]+/).filter((w) => w.length > 2);
}

function flattenCategoryName(row: any): string | null {
  const mapping = Array.isArray(row.expense_category_mappings)
    ? row.expense_category_mappings[0]
    : row.expense_category_mappings;
  const cat = Array.isArray(mapping?.expense_categories)
    ? mapping.expense_categories[0]
    : mapping?.expense_categories;
  return cat?.name ?? null;
}

/**
 * Fetches expenses for a specific user and date range, joined with category names.
 * Throws FinancialDataError on failure — a failed request is never reported as "no spending".
 */
export async function fetchUserExpenses(
  userId: string,
  startDate: string,
  endDate: string
): Promise<ExpenseRecord[]> {
  const { data, error } = await supabase
    .from("expenses")
    .select(`
      id,
      amount,
      description,
      date,
      expense_category_mappings (
        expense_categories (
          name,
          color
        )
      )
    `)
    .eq("user_id", userId)
    .gte("date", startDate)
    .lte("date", endDate)
    .order("date", { ascending: false });

  if (error || !data) {
    throw new FinancialDataError("Could not load expenses", error);
  }

  return data.map((e: any) => ({
    id: e.id,
    amount: toAmount(e.amount),
    description: e.description || "Expense",
    date: String(e.date).slice(0, 10),
    category: flattenCategoryName(e) || "Uncategorized",
  }));
}

/**
 * Fetches income rows (including leave/holiday markers) for a user and date range.
 * Throws FinancialDataError on failure.
 */
export async function fetchUserIncome(
  userId: string,
  startDate: string,
  endDate: string
): Promise<IncomeRecord[]> {
  const { data, error } = await supabase
    .from("income")
    .select(`
      id,
      amount,
      in_hand_amount,
      description,
      date,
      is_holiday,
      holiday_type,
      category:income_categories (
        name
      )
    `)
    .eq("user_id", userId)
    .gte("date", startDate)
    .lte("date", endDate)
    .order("date", { ascending: false });

  if (error || !data) {
    throw new FinancialDataError("Could not load income", error);
  }

  return data.map((i: any) => {
    const cat = Array.isArray(i.category) ? i.category[0] : i.category;
    const inHand = toAmount(i.in_hand_amount);
    return {
      id: i.id,
      amount: inHand > 0 ? inHand : toAmount(i.amount),
      inHandAmount: inHand,
      description: i.description || "Income",
      date: String(i.date).slice(0, 10),
      category: cat?.name || "Income",
      isHoliday: !!i.is_holiday,
      holidayType: i.holiday_type ?? null,
    };
  });
}

function summarise(
  range: DateRangeResult,
  expenses: ExpenseRecord[],
  income: IncomeRecord[]
): FinancialSummary {
  const totalExpenses = roundMoney(expenses.reduce((sum, e) => sum + e.amount, 0));
  // Same rule as the Dashboard: in-hand amounts, minus weekday leave deductions
  const totalIncome = computeEffectiveIncome(
    income.map((i) => ({
      amount: i.amount,
      in_hand_amount: i.inHandAmount,
      date: i.date,
      is_holiday: i.isHoliday,
      holiday_type: i.holidayType,
    })),
    range
  );
  const netCashFlow = roundMoney(totalIncome - totalExpenses);
  const savingsRate =
    totalIncome > 0 ? Math.max(0, Math.round((netCashFlow / totalIncome) * 100)) : 0;

  const catMap: Record<string, number> = {};
  for (const exp of expenses) {
    catMap[exp.category] = (catMap[exp.category] || 0) + exp.amount;
  }
  const categoryBreakdown: CategorySpend[] = Object.entries(catMap)
    .map(([cat, amt]) => ({
      category: cat,
      amount: roundMoney(amt),
      percentage: totalExpenses > 0 ? Math.round((amt / totalExpenses) * 100) : 0,
    }))
    .sort((a, b) => b.amount - a.amount);

  return {
    periodLabel: range.label,
    startDate: range.startDateStr,
    endDate: range.endDateStr,
    totalIncome,
    totalExpenses,
    netCashFlow,
    savingsRate,
    biggestCategory: categoryBreakdown[0] ?? null,
    categoryBreakdown,
    expenseCount: expenses.length,
    incomeCount: income.filter((i) => !i.isHoliday).length,
  };
}

/**
 * Generates verified financial calculations for a given date range.
 */
export async function getFinancialSummary(
  userId: string,
  range: DateRangeResult
): Promise<FinancialSummary> {
  const [expenses, income] = await Promise.all([
    fetchUserExpenses(userId, range.startDateStr, range.endDateStr),
    fetchUserIncome(userId, range.startDateStr, range.endDateStr),
  ]);
  return summarise(range, expenses, income);
}

/**
 * Compares total spending between two arbitrary periods.
 */
export async function comparePeriods(
  userId: string,
  current: DateRangeResult,
  previous: DateRangeResult
): Promise<PeriodComparison> {
  const [currentExpenses, prevExpenses] = await Promise.all([
    fetchUserExpenses(userId, current.startDateStr, current.endDateStr),
    fetchUserExpenses(userId, previous.startDateStr, previous.endDateStr),
  ]);

  const currentExpense = roundMoney(currentExpenses.reduce((sum, e) => sum + e.amount, 0));
  const previousExpense = roundMoney(prevExpenses.reduce((sum, e) => sum + e.amount, 0));
  const difference = roundMoney(currentExpense - previousExpense);
  const percentageChange =
    previousExpense > 0
      ? Math.round((Math.abs(difference) / previousExpense) * 100)
      : currentExpense > 0
      ? 100
      : 0;

  return {
    currentPeriodLabel: current.label,
    previousPeriodLabel: previous.label,
    currentExpense,
    previousExpense,
    difference,
    percentageChange,
    increased: difference > 0,
    currentCount: currentExpenses.length,
    previousCount: prevExpenses.length,
  };
}

/**
 * Compares current month expenses with last month.
 */
export async function compareWithLastMonth(
  userId: string,
  referenceDate: Date = new Date()
): Promise<PeriodComparison> {
  const prevDate = subMonths(referenceDate, 1);
  return comparePeriods(
    userId,
    {
      startDateStr: toLocalDateStr(startOfMonth(referenceDate)),
      endDateStr: toLocalDateStr(endOfMonth(referenceDate)),
      label: "This Month",
    },
    {
      startDateStr: toLocalDateStr(startOfMonth(prevDate)),
      endDateStr: toLocalDateStr(endOfMonth(prevDate)),
      label: "Last Month",
    }
  );
}

/**
 * Answers category-specific questions (e.g. "How much did I spend on food this month?").
 * Matches the user's own category names and descriptions using synonyms, so the
 * canonical "Food & Dining" also finds a user category named "Food".
 */
export async function getCategorySpend(
  userId: string,
  categoryKeyword: string,
  range: DateRangeResult
): Promise<{
  matchedCategory: string;
  matchedCategoryNames: string[];
  totalSpent: number;
  transactions: { description: string; amount: number; date: string }[];
}> {
  const expenses = await fetchUserExpenses(userId, range.startDateStr, range.endDateStr);
  const words = synonymsFor(categoryKeyword);
  const matchesWords = (text: string) => {
    const lower = text.toLowerCase();
    return words.some((w) => lower.includes(w));
  };

  const matched = expenses.filter((e) => matchesWords(e.category) || matchesWords(e.description));
  const totalSpent = roundMoney(matched.reduce((sum, e) => sum + e.amount, 0));

  return {
    matchedCategory: categoryKeyword,
    matchedCategoryNames: Array.from(new Set(matched.map((m) => m.category))),
    totalSpent,
    transactions: matched.map((m) => ({
      description: m.description,
      amount: m.amount,
      date: m.date,
    })),
  };
}

/** Normalises a description into a stable merchant key ("Netflix - Oct 2026 #123" → "netflix"). */
export function normaliseMerchant(description: string): string {
  return description
    .toLowerCase()
    .replace(/\(.*?\)/g, " ")
    .replace(/(?:upi|ref|txn|utr)\b.*$/g, " ")
    .replace(/\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/g, " ")
    .replace(/[\d#*_/\\.,:;'"!?-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Detects recurring expenses from the user's actual history: the same merchant /
 * description in at least 2 of the last `lookbackMonths` calendar months (monthly),
 * or 4+ times roughly a week apart (weekly). Nothing is inferred beyond that.
 */
export async function getRecurringExpenses(
  userId: string,
  referenceDate: Date = new Date(),
  lookbackMonths = 3
): Promise<{ items: RecurringExpense[]; startDate: string; endDate: string }> {
  const start = toLocalDateStr(startOfMonth(subMonths(referenceDate, lookbackMonths - 1)));
  const end = toLocalDateStr(endOfMonth(referenceDate));
  const expenses = await fetchUserExpenses(userId, start, end);

  const groups = new Map<string, ExpenseRecord[]>();
  for (const e of expenses) {
    const key = normaliseMerchant(e.description);
    if (!key) continue;
    const g = groups.get(key);
    if (g) g.push(e);
    else groups.set(key, [e]);
  }

  const items: RecurringExpense[] = [];
  for (const rows of groups.values()) {
    const months = new Set(rows.map((r) => r.date.slice(0, 7)));
    const sortedDates = rows.map((r) => r.date).sort();
    const gaps: number[] = [];
    for (let i = 1; i < sortedDates.length; i++) {
      gaps.push(
        (new Date(`${sortedDates[i]}T00:00:00`).getTime() - new Date(`${sortedDates[i - 1]}T00:00:00`).getTime()) /
          86400000
      );
    }
    const avgGap = gaps.length ? gaps.reduce((a, b) => a + b, 0) / gaps.length : 0;

    let frequency: RecurringExpense["frequency"] | null = null;
    if (rows.length >= 4 && avgGap >= 5 && avgGap <= 9) frequency = "weekly";
    else if (months.size >= 2 && avgGap >= 20) frequency = "monthly";
    else if (months.size >= 2 && rows.length >= 2) frequency = "irregular";
    if (!frequency) continue;

    items.push({
      name: rows[0].description,
      category: rows[0].category,
      averageAmount: roundMoney(rows.reduce((s, r) => s + r.amount, 0) / rows.length),
      occurrences: rows.length,
      monthsSeen: months.size,
      lastDate: sortedDates[sortedDates.length - 1],
      frequency,
    });
  }

  items.sort((a, b) => {
    const rank = { monthly: 0, weekly: 1, irregular: 2 };
    return rank[a.frequency] - rank[b.frequency] || b.averageAmount - a.averageAmount;
  });
  return { items, startDate: start, endDate: end };
}

/** Most recent transactions (expenses and income) in a range, newest first. */
export async function listTransactions(
  userId: string,
  range: DateRangeResult,
  limit = 10
): Promise<{ type: "expense" | "income"; description: string; amount: number; date: string; category: string }[]> {
  const [expenses, income] = await Promise.all([
    fetchUserExpenses(userId, range.startDateStr, range.endDateStr),
    fetchUserIncome(userId, range.startDateStr, range.endDateStr),
  ]);
  return [
    ...expenses.map((e) => ({ type: "expense" as const, ...e })),
    ...income.filter((i) => !i.isHoliday).map((i) => ({ type: "income" as const, ...i })),
  ]
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
    .slice(0, limit)
    .map(({ type, description, amount, date, category }) => ({ type, description, amount, date, category }));
}

export const formatRange = (range: DateRangeResult) =>
  range.startDateStr === range.endDateStr
    ? format(new Date(`${range.startDateStr}T00:00:00`), "d MMM yyyy")
    : `${format(new Date(`${range.startDateStr}T00:00:00`), "d MMM")} – ${format(
        new Date(`${range.endDateStr}T00:00:00`),
        "d MMM yyyy"
      )}`;
