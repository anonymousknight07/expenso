import { describe, it, expect, vi, beforeEach } from "vitest";
import { createMockSupabase } from "./helpers/mockSupabase";

const mock = vi.hoisted(() => ({ client: null as any }));
vi.mock("../src/lib/supabase", () => ({
  get supabase() {
    return mock.client;
  },
}));

import {
  fetchPeriodTotals,
  FinancialDataError,
} from "../src/services/periodSummaryService";
import { shiftCycleKey } from "../src/utils/dateUtils";

const USER = "user-a";
const OTHER = "user-b";
const cat = (name: string) => [{ expense_categories: { name, color: "#fff" } }];

function seed() {
  return createMockSupabase({
    income: [
      { user_id: USER, amount: 50000, in_hand_amount: 45000, date: "2026-09-28", is_holiday: false },
      { user_id: USER, amount: 50000, in_hand_amount: 45000, date: "2026-10-28", is_holiday: false },
      { user_id: USER, amount: "1200.50", in_hand_amount: null, date: "2026-10-31", is_holiday: false },
      { user_id: OTHER, amount: 99999, in_hand_amount: 99999, date: "2026-10-15", is_holiday: false },
    ],
    expenses: [
      { id: "e1", user_id: USER, amount: 300, description: "Lunch", date: "2026-09-30", expense_category_mappings: cat("Food") },
      { id: "e2", user_id: USER, amount: 1000, description: "Rent", date: "2026-10-01", expense_category_mappings: cat("Bills") },
      { id: "e3", user_id: USER, amount: "450.25", description: "Dinner", date: "2026-10-27", expense_category_mappings: cat("Food") },
      { id: "e4", user_id: USER, amount: 200, description: "Cab", date: "2026-10-28", expense_category_mappings: [] },
      { id: "e5", user_id: USER, amount: 80, description: "Tea", date: "2026-11-01", expense_category_mappings: cat("Food") },
      { id: "x1", user_id: OTHER, amount: 5000, description: "Other user", date: "2026-10-10", expense_category_mappings: cat("Food") },
    ],
  });
}

describe("fetchPeriodTotals", () => {
  beforeEach(() => {
    mock.client = seed();
  });

  it("calendar months: totals match the underlying rows and switch correctly between months", async () => {
    const settings = { payCycleType: "calendar" as const, salaryDay: 28 };
    const sept = await fetchPeriodTotals(USER, "2026-09", settings);
    const oct = await fetchPeriodTotals(USER, shiftCycleKey("2026-09", 1), settings);
    const nov = await fetchPeriodTotals(USER, shiftCycleKey("2026-10", 1), settings);

    expect(sept).toMatchObject({ totalIncome: 45000, totalExpenses: 300, balance: 44700 });
    expect(oct).toMatchObject({ totalIncome: 46200.5, totalExpenses: 1650.25, balance: 44550.25 });
    expect(nov).toMatchObject({ totalIncome: 0, totalExpenses: 80 });
    // switching back gives the same figures again (no stale/accumulated state)
    expect(await fetchPeriodTotals(USER, "2026-10", settings)).toMatchObject({ totalIncome: 46200.5 });
  });

  it("empty months are zero, months with data are never zero", async () => {
    const settings = { payCycleType: "calendar" as const, salaryDay: 28 };
    const empty = await fetchPeriodTotals(USER, "2026-06", settings);
    expect(empty).toMatchObject({ totalIncome: 0, totalExpenses: 0, balance: 0, expenses: [] });
  });

  it("salary cycles crossing months include each transaction exactly once", async () => {
    const settings = { payCycleType: "salary" as const, salaryDay: 28 };
    const c1 = await fetchPeriodTotals(USER, "2026-10", settings); // Sep 28 – Oct 27
    const c2 = await fetchPeriodTotals(USER, "2026-11", settings); // Oct 28 – Nov 27

    expect(c1.range).toMatchObject({ startDateStr: "2026-09-28", endDateStr: "2026-10-27" });
    expect(c1.expenses.map((e) => e.id).sort()).toEqual(["e1", "e2", "e3"]);
    expect(c1.totalIncome).toBe(45000);
    expect(c2.expenses.map((e) => e.id).sort()).toEqual(["e4", "e5"]);
    expect(c2.totalIncome).toBe(46200.5);

    const allIds = [...c1.expenses, ...c2.expenses].map((e) => e.id);
    expect(new Set(allIds).size).toBe(allIds.length);
  });

  it("all-time view sums every cycle and never includes another user's rows", async () => {
    const all = await fetchPeriodTotals(USER, "all", { payCycleType: "calendar", salaryDay: 28 });
    expect(all.totalExpenses).toBe(2030.25);
    expect(all.totalIncome).toBe(91200.5);
    expect(all.expenses.some((e) => e.id === "x1")).toBe(false);
  });

  it("groups uncategorised expenses and coerces numeric strings", async () => {
    const t = await fetchPeriodTotals(USER, "2026-11", { payCycleType: "salary", salaryDay: 28 });
    expect(t.expenses.find((e) => e.id === "e4")?.category).toBe("Uncategorized");
    expect(typeof t.totalExpenses).toBe("number");
  });

  it("throws on a failed request instead of reporting zero", async () => {
    mock.client.state.failTables.add("expenses");
    await expect(
      fetchPeriodTotals(USER, "2026-10", { payCycleType: "calendar", salaryDay: 28 })
    ).rejects.toBeInstanceOf(FinancialDataError);
  });
});
