import { supabase } from "../lib/supabase";
import { parseLocalDate, toAmount, toLocalDateStr, todayLocalStr } from "../utils/dateUtils";
import { FinancialDataError } from "./periodSummaryService";

/**
 * Recurring expense rules. The database registers each due occurrence as a
 * normal expense (see supabase/migrations/20261114000000_recurring_and_paid_for_me.sql);
 * this module only edits rules and asks the server to catch up.
 */

export type Frequency = "daily" | "weekly" | "monthly" | "yearly";

export interface RecurringExpense {
  id: string;
  description: string;
  amount: number;
  category_id: string | null;
  category_name: string | null;
  frequency: Frequency;
  interval_count: number;
  start_date: string;
  end_date: string | null;
  next_due_date: string | null;
  is_active: boolean;
  created_at: string;
}

export interface RecurringInput {
  description: string;
  amount: number;
  categoryId: string | null;
  frequency: Frequency;
  intervalCount: number;
  startDate: string;
  endDate: string | null;
  isActive: boolean;
  /** Only used when creating: also register occurrences between startDate and today. */
  backfill?: boolean;
}

/** Same rule as public.recurring_occurrence_date: anchored to the start, month ends clamped. */
export function occurrenceDate(startDate: string, frequency: Frequency, interval: number, n: number): string {
  const start = parseLocalDate(startDate);
  if (frequency === "daily" || frequency === "weekly") {
    const days = n * interval * (frequency === "weekly" ? 7 : 1);
    return toLocalDateStr(new Date(start.getFullYear(), start.getMonth(), start.getDate() + days));
  }
  const months = n * interval * (frequency === "yearly" ? 12 : 1);
  const target = new Date(start.getFullYear(), start.getMonth() + months, 1);
  const lastDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  return toLocalDateStr(new Date(target.getFullYear(), target.getMonth(), Math.min(start.getDate(), lastDay)));
}

/** The next `count` dates on or after `from` (stopping at the end date). */
export function upcomingDates(
  rule: Pick<RecurringInput, "startDate" | "endDate" | "frequency" | "intervalCount">,
  from: string,
  count: number
): string[] {
  const out: string[] = [];
  for (let n = 0; out.length < count && n < 5000; n++) {
    const d = occurrenceDate(rule.startDate, rule.frequency, rule.intervalCount, n);
    if (rule.endDate && d > rule.endDate) break;
    if (d >= from) out.push(d);
  }
  return out;
}

export function describeSchedule(frequency: Frequency, interval: number): string {
  const unit = { daily: "day", weekly: "week", monthly: "month", yearly: "year" }[frequency];
  if (interval === 1) return { daily: "Daily", weekly: "Weekly", monthly: "Monthly", yearly: "Yearly" }[frequency];
  return `Every ${interval} ${unit}s`;
}

/** Approximate cost per month, for the summary ("≈ ₹X / month"). */
export function monthlyEquivalent(amount: number, frequency: Frequency, interval: number): number {
  const perYear = { daily: 365, weekly: 52, monthly: 12, yearly: 1 }[frequency] / interval;
  return Math.round(((amount * perYear) / 12) * 100) / 100;
}

export async function listRecurringExpenses(): Promise<RecurringExpense[]> {
  const { data, error } = await supabase
    .from("recurring_expenses")
    .select(
      "id, description, amount, category_id, frequency, interval_count, start_date, end_date, next_due_date, is_active, created_at, category:expense_categories (name)"
    )
    .order("is_active", { ascending: false })
    .order("next_due_date", { ascending: true, nullsFirst: false });
  if (error) throw new Error("Could not load recurring expenses.");
  return (data ?? []).map((r: any) => {
    const cat = Array.isArray(r.category) ? r.category[0] : r.category;
    return { ...r, amount: toAmount(r.amount), category_name: cat?.name ?? null };
  });
}

/** A user's active schedules, for Penny. Throws FinancialDataError on failure. */
export async function fetchActiveSchedules(userId: string): Promise<RecurringExpense[]> {
  const { data, error } = await supabase
    .from("recurring_expenses")
    .select("id, description, amount, category_id, frequency, interval_count, start_date, end_date, next_due_date, is_active, created_at, category:expense_categories (name)")
    .eq("user_id", userId)
    .eq("is_active", true)
    .order("next_due_date", { ascending: true });
  if (error || !data) throw new FinancialDataError("Could not load recurring expenses", error);
  return data
    .filter((r: any) => r.next_due_date)
    .map((r: any) => {
      const cat = Array.isArray(r.category) ? r.category[0] : r.category;
      return { ...r, amount: toAmount(r.amount), category_name: cat?.name ?? null };
    });
}

export async function saveRecurringExpense(id: string | null, input: RecurringInput): Promise<string> {
  const { data, error } = await supabase.rpc("save_recurring_expense", {
    p_id: id,
    p_description: input.description,
    p_amount: input.amount,
    p_category_id: input.categoryId,
    p_frequency: input.frequency,
    p_interval_count: input.intervalCount,
    p_start_date: input.startDate,
    p_end_date: input.endDate,
    p_is_active: input.isActive,
    p_backfill: !!input.backfill,
    p_today: todayLocalStr(),
  });
  if (error) throw new Error(error.message);
  return data as string;
}

export async function deleteRecurringExpense(id: string): Promise<void> {
  const { error } = await supabase.rpc("delete_recurring_expense", { p_id: id });
  if (error) throw new Error(error.message);
}

/** Registers every due occurrence up to the user's local today. Returns how many were added. */
export async function processDueRecurringExpenses(): Promise<number> {
  const { data, error } = await supabase.rpc("process_my_recurring_expenses", { p_today: todayLocalStr() });
  if (error) throw new Error(error.message);
  return Number(data ?? 0);
}

/** Fired after recurring expenses are registered so open pages can refresh their totals. */
export const TRANSACTIONS_CHANGED_EVENT = "expenso:transactions-changed";
