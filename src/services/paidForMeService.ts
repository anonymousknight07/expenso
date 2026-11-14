import { supabase } from "../lib/supabase";
import { roundMoney, toAmount } from "../utils/dateUtils";

/**
 * Money family members or friends spent on the user. Stored separately from
 * the user's own expenses, so it never changes budgets, balances or reports.
 */

export interface PaidForMeEntry {
  id: string;
  paid_by: string;
  tag: string | null;
  description: string;
  amount: number;
  date: string;
  created_at: string;
}

export interface PaidForMeInput {
  paidBy: string;
  tag: string | null;
  description: string;
  amount: number;
  date: string;
}

export async function listPaidForMe(): Promise<PaidForMeEntry[]> {
  const { data, error } = await supabase
    .from("expenses_paid_by_others")
    .select("id, paid_by, tag, description, amount, date, created_at")
    .order("date", { ascending: false })
    .order("created_at", { ascending: false });
  if (error) throw new Error("Could not load entries.");
  return (data ?? []).map((r: any) => ({ ...r, amount: toAmount(r.amount) }));
}

const toRow = (input: PaidForMeInput) => ({
  paid_by: input.paidBy.trim(),
  tag: input.tag?.trim() || null,
  description: input.description.trim(),
  amount: input.amount,
  date: input.date,
});

export async function addPaidForMe(input: PaidForMeInput): Promise<void> {
  const { error } = await supabase.from("expenses_paid_by_others").insert([toRow(input)]);
  if (error) throw new Error(error.message);
}

export async function updatePaidForMe(id: string, input: PaidForMeInput): Promise<void> {
  const { error } = await supabase.from("expenses_paid_by_others").update(toRow(input)).eq("id", id);
  if (error) throw new Error(error.message);
}

export async function deletePaidForMe(id: string): Promise<void> {
  const { error } = await supabase.from("expenses_paid_by_others").delete().eq("id", id);
  if (error) throw new Error(error.message);
}

export interface PaidForMeTotals {
  total: number;
  count: number;
  byTag: { name: string; amount: number; count: number }[];
  byPerson: { name: string; amount: number; count: number }[];
}

/** Totals overall, per tag and per person (case-insensitive grouping, first spelling kept). */
export function summarisePaidForMe(entries: PaidForMeEntry[]): PaidForMeTotals {
  const group = (key: (e: PaidForMeEntry) => string) => {
    const map = new Map<string, { name: string; amount: number; count: number }>();
    for (const e of entries) {
      const name = key(e);
      const k = name.toLowerCase();
      const g = map.get(k) ?? { name, amount: 0, count: 0 };
      g.amount += e.amount;
      g.count += 1;
      map.set(k, g);
    }
    return [...map.values()]
      .map((g) => ({ ...g, amount: roundMoney(g.amount) }))
      .sort((a, b) => b.amount - a.amount);
  };
  return {
    total: roundMoney(entries.reduce((s, e) => s + e.amount, 0)),
    count: entries.length,
    byTag: group((e) => e.tag?.trim() || "Untagged"),
    byPerson: group((e) => e.paid_by.trim()),
  };
}
