import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { createMockSupabase } from "./helpers/mockSupabase";
import { createTestDb, TestDb } from "./helpers/pgdb";

const mock = vi.hoisted(() => ({ client: null as any }));
vi.mock("../src/lib/supabase", () => ({
  get supabase() {
    return mock.client;
  },
}));

import {
  occurrenceDate,
  upcomingDates,
  monthlyEquivalent,
  describeSchedule,
  Frequency,
} from "../src/services/recurringExpenseService";
import { summarisePaidForMe, PaidForMeEntry } from "../src/services/paidForMeService";
import { conversationManager } from "../src/services/conversationManager";
import { modelAdapter } from "../src/services/ai/modelAdapter";

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb();
}, 60000);

describe("schedule preview matches the database rule", () => {
  it.each<[string, Frequency, number]>([
    ["2026-01-31", "monthly", 1],
    ["2026-01-30", "monthly", 2],
    ["2024-02-29", "yearly", 1],
    ["2026-03-29", "weekly", 1],
    ["2026-10-25", "daily", 3],
    ["2026-08-31", "monthly", 3],
  ])("%s %s every %i", async (start, frequency, interval) => {
    const { rows } = await db.query<{ d: string }>(
      "select to_char(public.recurring_occurrence_date($1::date, $2, $3, n), 'YYYY-MM-DD') as d from generate_series(0, 25) n order by n",
      [start, frequency, interval]
    );
    const ts = Array.from({ length: 26 }, (_, n) => occurrenceDate(start, frequency, interval, n));
    expect(ts).toEqual(rows.map((r) => r.d));
  });

  it("lists upcoming dates from today and respects the end date", () => {
    const rule = { startDate: "2026-01-31", endDate: "2026-06-15", frequency: "monthly" as const, intervalCount: 1 };
    expect(upcomingDates(rule, "2026-03-01", 5)).toEqual(["2026-03-31", "2026-04-30", "2026-05-31"]);
  });

  it("summarises schedules", () => {
    expect(describeSchedule("monthly", 1)).toBe("Monthly");
    expect(describeSchedule("weekly", 2)).toBe("Every 2 weeks");
    expect(monthlyEquivalent(1200, "yearly", 1)).toBe(100);
    expect(monthlyEquivalent(100, "weekly", 1)).toBe(433.33);
  });
});

describe("spent on me totals", () => {
  const e = (paid_by: string, tag: string | null, amount: number): PaidForMeEntry => ({
    id: Math.random().toString(36),
    paid_by,
    tag,
    description: "x",
    amount,
    date: "2026-11-01",
    created_at: "",
  });

  it("totals overall, per tag and per person (case-insensitive), without float drift", () => {
    const t = summarisePaidForMe([e("Mom", "Family", 0.1), e("mom", "family", 0.2), e("Ravi", "Friends", 600), e("Ravi", null, 50)]);
    expect(t.total).toBe(650.3);
    expect(t.count).toBe(4);
    expect(t.byPerson).toEqual([
      { name: "Ravi", amount: 650, count: 2 },
      { name: "Mom", amount: 0.3, count: 2 },
    ]);
    expect(t.byTag.map((x) => [x.name, x.amount])).toEqual([["Friends", 600], ["Untagged", 50], ["Family", 0.3]]);
  });

  it("handles an empty list", () => {
    expect(summarisePaidForMe([])).toEqual({ total: 0, count: 0, byTag: [], byPerson: [] });
  });
});

describe("Penny and recurring schedules", () => {
  const U = "user-u";
  beforeEach(() => {
    conversationManager.resetState();
    vi.restoreAllMocks();
    vi.spyOn(modelAdapter, "checkHealth").mockResolvedValue({ isAvailable: false, model: "x", endpoint: "x", lastChecked: Date.now() });
  });

  it("lists the user's scheduled recurring expenses, without repeating them as detected patterns", async () => {
    const cat = (name: string) => [{ expense_categories: { name } }];
    mock.client = createMockSupabase({
      recurring_expenses: [
        { id: "r1", user_id: U, description: "Rent", amount: "15000", frequency: "monthly", interval_count: 1, start_date: "2026-01-01", next_due_date: "2026-12-01", is_active: true, category: { name: "Bills" } },
        { id: "r2", user_id: U, description: "Old gym", amount: 999, frequency: "monthly", interval_count: 1, start_date: "2026-01-01", next_due_date: "2026-12-05", is_active: false },
        { id: "r3", user_id: "someone-else", description: "Their rent", amount: 1, frequency: "monthly", interval_count: 1, start_date: "2026-01-01", next_due_date: "2026-12-01", is_active: true },
      ],
      expenses: [
        { id: "e1", user_id: U, amount: 15000, description: "Rent", date: "2026-10-01", expense_category_mappings: cat("Bills") },
        { id: "e2", user_id: U, amount: 15000, description: "Rent", date: "2026-11-01", expense_category_mappings: cat("Bills") },
        { id: "e3", user_id: U, amount: 649, description: "Netflix", date: "2026-10-12", expense_category_mappings: cat("Entertainment") },
        { id: "e4", user_id: U, amount: 649, description: "Netflix", date: "2026-11-12", expense_category_mappings: cat("Entertainment") },
      ],
    });
    const res = await conversationManager.handleMessage("What are my recurring expenses?", U, "₹", new Date(2026, 10, 14));
    expect(res.reply).toMatch(/scheduled recurring expenses/);
    expect(res.reply).toContain("**Rent** (Bills)");
    expect(res.reply).toContain("next on 2026-12-01");
    expect(res.reply).not.toContain("Old gym");
    expect(res.reply).not.toContain("Their rent");
    expect(res.reply).toContain("Netflix"); // detected from history
    expect(res.reply.match(/\*\*Rent\*\*/g)).toHaveLength(1);
  });

  it("reports a failure honestly", async () => {
    mock.client = createMockSupabase({ recurring_expenses: [], expenses: [] });
    mock.client.state.failTables.add("recurring_expenses");
    const res = await conversationManager.handleMessage("What are my recurring expenses?", U, "₹", new Date(2026, 10, 14));
    expect(res.isError).toBe(true);
    expect(res.reply).toMatch(/couldn't load your financial records/);
  });
});
