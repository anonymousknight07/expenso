import { supabase } from "../lib/supabase";
import {
  computeEffectiveIncome,
  getCycleKeyForDate,
  getPayCycleRange,
  IncomeRow,
  PayCycleRange,
  PayCycleType,
  roundMoney,
  toAmount,
} from "../utils/dateUtils";

/**
 * Raised when Supabase returns an error. Callers must surface it instead of
 * treating a failed request as "no data" — that is what used to make totals
 * flip to 0 when switching periods.
 */
export class FinancialDataError extends Error {
  constructor(message: string, public readonly cause?: unknown) {
    super(message);
    this.name = "FinancialDataError";
  }
}

export interface PeriodExpense {
  id: string;
  amount: number;
  description: string;
  date: string;
  category: string;
  color?: string;
}

export interface PeriodTotals {
  periodKey: string; // 'YYYY-MM' or 'all'
  range: PayCycleRange;
  totalIncome: number;
  totalExpenses: number;
  balance: number;
  expenses: PeriodExpense[];
  incomeRows: IncomeRow[];
}

export interface CycleSettings {
  payCycleType: PayCycleType;
  salaryDay: number;
}

function flattenCategory(row: any): { name: string; color?: string } | null {
  const mapping = Array.isArray(row.expense_category_mappings)
    ? row.expense_category_mappings[0]
    : row.expense_category_mappings;
  const cat = Array.isArray(mapping?.expense_categories)
    ? mapping.expense_categories[0]
    : mapping?.expense_categories;
  return cat?.name ? { name: cat.name, color: cat.color } : null;
}

/** Income rows (including holiday/leave markers) for a date range. Throws on failure. */
export async function fetchIncomeRows(
  userId: string,
  range: PayCycleRange
): Promise<IncomeRow[]> {
  const { data, error } = await supabase
    .from("income")
    .select("amount, in_hand_amount, date, is_holiday, holiday_type")
    .eq("user_id", userId)
    .gte("date", range.startDateStr)
    .lte("date", range.endDateStr);

  if (error || !data) {
    throw new FinancialDataError("Could not load income records", error);
  }
  return data as IncomeRow[];
}

/** Expense rows with their category for a date range. Throws on failure. */
export async function fetchExpenseRows(
  userId: string,
  range: PayCycleRange
): Promise<PeriodExpense[]> {
  const { data, error } = await supabase
    .from("expenses")
    .select(
      `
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
    `
    )
    .eq("user_id", userId)
    .gte("date", range.startDateStr)
    .lte("date", range.endDateStr)
    .order("date", { ascending: false });

  if (error || !data) {
    throw new FinancialDataError("Could not load expense records", error);
  }

  return data.map((e: any) => {
    const cat = flattenCategory(e);
    return {
      id: e.id,
      amount: toAmount(e.amount),
      description: e.description || "Expense",
      date: String(e.date).slice(0, 10),
      category: cat?.name ?? "Uncategorized",
      color: cat?.color,
    };
  });
}

/**
 * Effective income across rows that may span several cycles ('all' view):
 * leave deductions are applied per cycle, exactly as each cycle shows it.
 */
export function effectiveIncomeAcrossCycles(
  rows: IncomeRow[],
  settings: CycleSettings
): number {
  const byCycle = new Map<string, IncomeRow[]>();
  for (const row of rows) {
    const key = getCycleKeyForDate(String(row.date).slice(0, 10), settings.payCycleType, settings.salaryDay);
    const bucket = byCycle.get(key);
    if (bucket) bucket.push(row);
    else byCycle.set(key, [row]);
  }
  let total = 0;
  for (const [key, cycleRows] of byCycle) {
    total += computeEffectiveIncome(
      cycleRows,
      getPayCycleRange(key, settings.payCycleType, settings.salaryDay)
    );
  }
  return roundMoney(total);
}

/** Effective income for one period key ('YYYY-MM' or 'all'). Throws on failure. */
export async function fetchEffectiveIncome(
  userId: string,
  periodKey: string,
  settings: CycleSettings
): Promise<number> {
  const range = getPayCycleRange(periodKey, settings.payCycleType, settings.salaryDay);
  const rows = await fetchIncomeRows(userId, range);
  return periodKey === "all"
    ? effectiveIncomeAcrossCycles(rows, settings)
    : computeEffectiveIncome(rows, range);
}

/**
 * Income, expenses and balance for a period, computed from the actual
 * transaction rows. Throws FinancialDataError rather than returning zeros.
 */
export async function fetchPeriodTotals(
  userId: string,
  periodKey: string,
  settings: CycleSettings
): Promise<PeriodTotals> {
  const range = getPayCycleRange(periodKey, settings.payCycleType, settings.salaryDay);
  const [incomeRows, expenses] = await Promise.all([
    fetchIncomeRows(userId, range),
    fetchExpenseRows(userId, range),
  ]);

  const totalIncome =
    periodKey === "all"
      ? effectiveIncomeAcrossCycles(incomeRows, settings)
      : computeEffectiveIncome(incomeRows, range);
  const totalExpenses = roundMoney(expenses.reduce((sum, e) => sum + e.amount, 0));

  return {
    periodKey,
    range,
    totalIncome,
    totalExpenses,
    balance: roundMoney(totalIncome - totalExpenses),
    expenses,
    incomeRows,
  };
}
