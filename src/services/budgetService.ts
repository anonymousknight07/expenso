import { format } from "date-fns";
import { supabase } from "../lib/supabase";
import {
  getCurrentCycleKey,
  getCycleKeyForDate,
  getPayCycleRange,
  roundMoney,
  shiftCycleKey,
  toAmount,
} from "../utils/dateUtils";
import { CycleSettings, ResolvedPeriod, defaultPeriod } from "./ai/periodResolver";
import { FinancialDataError, formatRange, getFinancialSummary } from "./financialQueryService";
import { matchUserCategory, suggestCategory } from "./import/categorizer";
import { fetchActiveSchedules, upcomingDates } from "./recurringExpenseService";

export interface BudgetLine {
  category: string;
  amount: number;
  spent: number;
  status: "over" | "near" | "ok";
}

export interface BudgetStatus {
  /** "October 2026", or the pay cycle's dates. */
  label: string;
  lines: BudgetLine[];
  /** The overall monthly cap, compared with everything spent. */
  cap: BudgetLine | null;
  /** The budget a message is about: a category it names, else the closest match for a general one. */
  findLine: (text: string, categoryFilter?: string) => BudgetLine | null;
}

interface BudgetRow {
  amount: number | string;
  category_id: string;
  notification_threshold: number | null;
  category: { name: string } | { name: string }[] | null;
}

interface ExpenseRow {
  amount: number | string;
  category_id: string | null;
  expense_category_mappings: { category_id: string }[] | null;
}

const DEFAULT_THRESHOLD = 0.75;

function toLine(category: string, amount: number, spent: number, threshold = DEFAULT_THRESHOLD): BudgetLine {
  const ratio = amount > 0 ? spent / amount : spent > 0 ? Infinity : 0;
  return { category, amount, spent, status: ratio > 1 ? "over" : ratio >= threshold ? "near" : "ok" };
}

/** Budgets are stored per month or pay cycle under a YYYY-MM key, as on the Budget page. */
function budgetKey(period: ResolvedPeriod | null, referenceDate: Date, { payCycleType, salaryDay }: CycleSettings): string {
  const current = getCurrentCycleKey(payCycleType, salaryDay, referenceDate);
  if (!period || period.phrase === "this month" || period.kind === "year" || period.kind === "all") return current;
  if (period.phrase === "last month") return shiftCycleKey(current, -1);
  if (period.kind === "month") return period.startDateStr.slice(0, 7);
  return getCycleKeyForDate(period.startDateStr, payCycleType, salaryDay);
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Each category budget for a period with what was actually spent. Spending is added up
 * from the expenses, like the Budget page, because the stored budgets.spent can drift.
 * Throws FinancialDataError on failure.
 */
export async function getBudgetStatus(
  userId: string,
  period: ResolvedPeriod | null,
  referenceDate: Date,
  settings: CycleSettings
): Promise<BudgetStatus> {
  const key = budgetKey(period, referenceDate, settings);
  const range = getPayCycleRange(key, settings.payCycleType, settings.salaryDay);
  const month = `${key}-01`;

  const [budgets, caps, expenses] = await Promise.all([
    supabase
      .from("budgets")
      .select("amount, category_id, notification_threshold, category:expense_categories (id, name)")
      .eq("user_id", userId)
      .eq("month", month),
    supabase.from("monthly_budgets").select("amount").eq("user_id", userId).eq("month", month).limit(1),
    supabase
      .from("expenses")
      .select("amount, category_id, expense_category_mappings (category_id)")
      .eq("user_id", userId)
      .gte("date", range.startDateStr)
      .lte("date", range.endDateStr),
  ]);
  if (budgets.error || !budgets.data) throw new FinancialDataError("Could not load budgets", budgets.error);
  if (caps.error || !caps.data) throw new FinancialDataError("Could not load the monthly cap", caps.error);
  if (expenses.error || !expenses.data) throw new FinancialDataError("Could not load expenses", expenses.error);

  const rows = expenses.data as ExpenseRow[];
  const total = (list: ExpenseRow[]) => roundMoney(list.reduce((sum, e) => sum + toAmount(e.amount), 0));
  const lines = (budgets.data as BudgetRow[]).map((b) => {
    const category = Array.isArray(b.category) ? b.category[0] : b.category;
    const spent = total(
      rows.filter(
        (e) =>
          e.category_id === b.category_id ||
          (e.expense_category_mappings ?? []).some((m) => m.category_id === b.category_id)
      )
    );
    return toLine(category?.name ?? "Uncategorized", toAmount(b.amount), spent, b.notification_threshold ?? undefined);
  });

  const findLine = (text: string, categoryFilter?: string) => {
    const named = lines.find((l) => new RegExp(`\\b${escapeRegExp(l.category.toLowerCase())}\\b`).test(text.toLowerCase()));
    if (named || !categoryFilter) return named ?? null;
    const match = matchUserCategory(categoryFilter, lines.map((l) => l.category));
    return lines.find((l) => l.category === match) ?? null;
  };

  const isSalaryCycle = settings.payCycleType === "salary" && settings.salaryDay > 1;
  return {
    label: isSalaryCycle
      ? formatRange({ startDateStr: range.startDateStr, endDateStr: range.endDateStr, label: "" })
      : format(range.startDate, "MMMM yyyy"),
    lines,
    cap: caps.data[0] ? toLine("Monthly cap", toAmount(caps.data[0].amount), total(rows)) : null,
    findLine,
  };
}

export interface Affordability {
  period: ResolvedPeriod;
  hasIncome: boolean;
  spent: number;
  /** Income minus spending so far. */
  left: number;
  /** Scheduled recurring expenses that fall due before the period ends. */
  bills: { description: string; amount: number }[];
  billsTotal: number;
  /** What would remain after those bills and the purchase. */
  leftAfter: number;
  /** The budget the purchase would count towards, if there is one. */
  budget: BudgetLine | null;
}

/** Whether a purchase fits what's left of the current month or pay cycle. Throws FinancialDataError on failure. */
export async function checkAffordability(
  userId: string,
  price: number,
  item: string | undefined,
  referenceDate: Date,
  settings: CycleSettings
): Promise<Affordability> {
  const period = defaultPeriod(referenceDate, settings);
  const [summary, schedules, budgets] = await Promise.all([
    getFinancialSummary(userId, period),
    fetchActiveSchedules(userId),
    getBudgetStatus(userId, null, referenceDate, settings),
  ]);

  const bills = schedules
    .map((s) => {
      const due = upcomingDates(
        { startDate: s.start_date, endDate: s.end_date, frequency: s.frequency, intervalCount: s.interval_count },
        s.next_due_date!,
        31
      ).filter((d) => d <= period.endDateStr);
      return { description: s.description, amount: roundMoney(due.length * s.amount) };
    })
    .filter((b) => b.amount > 0);
  const billsTotal = roundMoney(bills.reduce((sum, b) => sum + b.amount, 0));

  return {
    period,
    hasIncome: summary.incomeCount > 0,
    spent: summary.totalExpenses,
    left: summary.netCashFlow,
    bills,
    billsTotal,
    leftAfter: roundMoney(summary.netCashFlow - billsTotal - price),
    budget: item ? budgets.findLine(item, suggestCategory("expense", item) ?? undefined) : null,
  };
}
