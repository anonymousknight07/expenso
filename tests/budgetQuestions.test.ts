import { describe, it, expect, vi, beforeEach } from "vitest";
import { createMockSupabase } from "./helpers/mockSupabase";

const mock = vi.hoisted(() => ({ client: null as any }));
vi.mock("../src/lib/supabase", () => ({
  get supabase() {
    return mock.client;
  },
}));

import { conversationManager } from "../src/services/conversationManager";
import { modelAdapter } from "../src/services/ai/modelAdapter";
import * as txService from "../src/services/transactionService";
import { parseUserMessage } from "../src/services/ai/ruleBasedParser";
import { toParseResult } from "../src/services/ai/llmIntentRouter";

const A = "user-a";
const B = "user-b";
const ref = new Date(2026, 9, 29, 10, 0); // Thu 29 Oct 2026
const calendar = { payCycleType: "calendar" as const, salaryDay: 28 };
const salary = { payCycleType: "salary" as const, salaryDay: 28 };

const exp = (id: string, user_id: string, amount: number, date: string, catId?: string) => ({
  id, user_id, amount, description: id, date,
  expense_category_mappings: catId ? [{ category_id: catId, expense_categories: { name: catId, color: "#fff" } }] : [],
});
const budget = (user_id: string, name: string, amount: number, month: string, notification_threshold = 0.75) => ({
  id: `${name}-${month}-${user_id}`, user_id, category_id: name, amount, spent: 99999, month, notification_threshold,
  category: { id: name, name },
});

function seed() {
  return createMockSupabase({
    income: [
      { id: "i1", user_id: A, amount: 50000, in_hand_amount: 50000, description: "Salary", date: "2026-10-01" },
      { id: "i2", user_id: A, amount: 40000, in_hand_amount: 40000, description: "Salary", date: "2026-10-28" },
      { id: "ib", user_id: B, amount: 900000, in_hand_amount: 900000, description: "Salary", date: "2026-10-01" },
    ],
    expenses: [
      exp("a1", A, 5800, "2026-10-05", "Food"),
      exp("a2", A, 1700, "2026-10-10", "Shopping"),
      exp("a3", A, 1000, "2026-10-12", "Pets"),
      exp("a4", A, 60000, "2026-10-15"), // uncategorised
      exp("a5", A, 300, "2026-10-28", "Food"), // inside the Oct 28 – Nov 27 pay cycle
      exp("a6", A, 1000, "2026-09-10", "Food"),
      exp("b1", B, 777, "2026-10-10", "Food"),
    ],
    budgets: [
      budget(A, "Food", 5000, "2026-10-01"),
      budget(A, "Shopping", 2000, "2026-10-01"),
      budget(A, "Pets", 3000, "2026-10-01"),
      budget(A, "Food", 4000, "2026-09-01"),
      budget(A, "Food", 6000, "2026-11-01"),
      budget(B, "Food", 1, "2026-10-01"),
    ],
    monthly_budgets: [],
    recurring_expenses: [],
  });
}

const ask = (text: string, user = A, settings = calendar) =>
  conversationManager.handleMessage(text, user, "₹", ref, settings);

beforeEach(() => {
  mock.client = seed();
  conversationManager.resetState();
  vi.restoreAllMocks();
  vi.spyOn(modelAdapter, "checkHealth").mockResolvedValue({
    isAvailable: false, model: "x", endpoint: "x", lastChecked: Date.now(),
  });
});

describe("budget questions", () => {
  it("Am I over budget this month? — names what is over, close and fine", async () => {
    const res = await ask("Am I over budget this month?");
    expect(res.reply).toMatch(/over budget in 1 of 3/);
    // Counted from the expenses themselves (5,800 + 300), never the stored budgets.spent
    expect(res.reply).toMatch(/Food.*₹1,100 over.*₹6,100 of ₹5,000/);
    expect(res.reply).toMatch(/Shopping.*₹300 left.*₹1,700 of ₹2,000/);
    expect(res.reply).toMatch(/Pets.*₹2,000 left/);
    expect(res.reply).not.toContain("99,999");
  });

  it("says so when every budget is on track", async () => {
    mock.client.state.tables.expenses = [];
    const res = await ask("Am I over budget?");
    expect(res.reply).toMatch(/within all 3/);
  });

  it("How much of my food budget is left? — finds the user's own category name", async () => {
    mock.client.state.tables.expenses = [exp("x", A, 1500, "2026-10-05", "Food")];
    const res = await ask("How much of my food budget is left?");
    expect(res.reply).toMatch(/Food/);
    expect(res.reply).toContain("₹3,500 left");
    expect(res.reply).not.toContain("Shopping");
  });

  it("recognises custom categories by name", async () => {
    const res = await ask("What's left in my pets budget?");
    expect(res.reply).toMatch(/Pets/);
    expect(res.reply).toContain("₹2,000 left");
  });

  it("How much can I spend on food? is answered from the budget", async () => {
    const res = await ask("How much can I spend on food this month?");
    expect(res.reply).toContain("₹1,100 over");
  });

  it("uses the pay cycle's budget, like the Budget page", async () => {
    const res = await ask("How much of my food budget is left?", A, salary);
    // Oct 28 – Nov 27 is keyed 2026-11: budget 6,000, spent 300
    expect(res.reply).toContain("₹5,700 left");
  });

  it("answers for last month, and follows up", async () => {
    const res = await ask("Was I over my food budget last month?");
    expect(res.reply).toContain("₹3,000 left");
    const follow = await ask("what about this month?");
    expect(follow.reply).toContain("₹1,100 over");
  });

  it("explains when a budget is missing", async () => {
    expect((await ask("How much of my entertainment budget is left?")).reply).toMatch(/don't have a budget for Entertainment/);
    mock.client.state.tables.budgets = [];
    expect((await ask("Am I over budget?")).reply).toMatch(/haven't set any budgets/);
  });

  it("checks the monthly cap against everything spent", async () => {
    mock.client.state.tables.monthly_budgets = [{ id: "m", user_id: A, month: "2026-10-01", amount: 60000 }];
    const res = await ask("Am I over budget?");
    expect(res.reply).toMatch(/Monthly cap.*₹8,800 over.*₹68,800 of ₹60,000/);
  });

  it("only reads the user's own rows and never guesses on failure", async () => {
    await ask("Am I over budget?");
    for (const c of mock.client.state.calls) {
      expect(c.filters).toContainEqual({ op: "eq", col: "user_id", val: A });
    }
    mock.client.state.failTables.add("budgets");
    const res = await ask("Am I over budget?");
    expect(res.isError).toBe(true);
    expect(res.reply).not.toMatch(/₹/);
  });

  it("never records a budget message as an expense", async () => {
    const create = vi.spyOn(txService, "createTransaction");
    const res = await ask("set my food budget to 5000");
    expect(create).not.toHaveBeenCalled();
    expect(res.reply).toMatch(/can't change budgets/);
    expect(conversationManager.getState(A).pendingDraft).toBeNull();
  });

  it("still records spending that merely contains the word budget", () => {
    expect(parseUserMessage("I spent 5000 on a budget hotel", ref).intent).toBe("record_transaction");
  });
});

describe("affordability questions", () => {
  // October for A: income 90,000 − spent 68,800 = 21,200 left

  it("Can I afford a 20000 phone? — answers, and records nothing", async () => {
    const create = vi.spyOn(txService, "createTransaction");
    const res = await ask("Can I afford a 20000 phone?");
    expect(create).not.toHaveBeenCalled();
    expect(conversationManager.getState(A).pendingDraft).toBeNull();
    expect(res.reply).toMatch(/^✅/);
    expect(res.reply).toContain("₹21,200");
    expect(res.reply).toContain("₹1,200");
    // The follow-up message must not be swallowed as the description of a phantom expense
    await ask("Dinner");
    expect(create).not.toHaveBeenCalled();
  });

  it("counts bills that are still due before the period ends", async () => {
    mock.client.state.tables.recurring_expenses = [
      { id: "r1", user_id: A, description: "Rent", amount: 5000, frequency: "monthly", interval_count: 1,
        start_date: "2026-01-30", end_date: null, next_due_date: "2026-10-30", is_active: true },
      { id: "r2", user_id: A, description: "Gym", amount: 700, frequency: "monthly", interval_count: 1,
        start_date: "2026-01-05", end_date: null, next_due_date: "2026-11-05", is_active: true },
    ];
    const res = await ask("Can I afford a 20000 phone?");
    expect(res.reply).toMatch(/^⚠️/);
    expect(res.reply).toContain("Rent");
    expect(res.reply).not.toContain("Gym");
    expect(res.reply).toContain("short by **₹3,800**");
  });

  it("warns when the money is there but the budget isn't", async () => {
    const res = await ask("Can I spend 1000 on shopping?");
    expect(res.reply).toMatch(/Shopping budget/);
    expect(res.reply).toContain("₹700 over");
  });

  it("asks for the price, then answers instead of recording it", async () => {
    const create = vi.spyOn(txService, "createTransaction");
    const first = await ask("Can I afford a new phone?");
    expect(first.isAwaitingInput).toBe(true);
    expect(first.reply).toMatch(/how much/i);
    const second = await ask("around 20k");
    expect(second.reply).toMatch(/₹20,000/);
    expect(second.reply).toContain("₹1,200");
    expect(create).not.toHaveBeenCalled();
    expect(conversationManager.getState(A).pendingDraft).toBeNull();
  });

  it("lets the user move on without giving a price", async () => {
    await ask("Can I afford a new phone?");
    expect(parseUserMessage("I spent 300 on lunch", ref, { pendingPurchase: { item: "phone" } }).intent).toBe("record_transaction");
    const res = await ask("How much did I spend this month?");
    expect(res.reply).toContain("₹68,800");
  });

  it("won't say yes or no without income to go on", async () => {
    mock.client.state.tables.income = [];
    const res = await ask("Can I afford a 20000 phone?");
    expect(res.reply).toMatch(/haven't recorded any income/);
    expect(res.reply).not.toMatch(/✅/);
  });

  it.each([
    ["Can I afford a 20000 phone?", 20000],
    ["can i afford 1.5 lakh for a bike", 150000],
    ["Do I have enough to buy shoes for ₹3,000?", 3000],
    ["Should I buy a laptop for 60k?", 60000],
    ["Can I afford the iPhone 17 for 80000?", 80000],
    ["Can I afford the iPhone 17?", undefined],
  ])("reads the price in: %s", (text, amount) => {
    const p = parseUserMessage(text, ref);
    expect(p).toMatchObject({ intent: "financial_query", queryType: "affordability" });
    if (p.intent === "financial_query") expect(p.amount).toBe(amount);
  });

  it("answers 'what can I afford' with what's left", async () => {
    expect((await ask("How much can I afford to spend?")).reply).toContain("₹21,200");
  });

  it("still records a purchase the user says they couldn't afford", () => {
    expect(parseUserMessage("I spent 20000 on a phone I can't afford", ref).intent).toBe("record_transaction");
  });
});

describe("model routing for the new questions", () => {
  it("accepts the new tools and rejects invented prices", () => {
    expect(toParseResult({ tool: "get_budget_status", category: "Food" }, "x", ref)).toMatchObject({
      queryType: "budget_status", categoryFilter: "Food",
    });
    expect(toParseResult({ tool: "check_affordability", amount: 900 }, "is 900 ok for a bag", ref)).toMatchObject({
      queryType: "affordability", amount: 900,
    });
    const invented = toParseResult({ tool: "check_affordability", amount: 5000 }, "is a bag ok", ref);
    expect(invented).toMatchObject({ queryType: "affordability" });
    expect((invented as any).amount).toBeUndefined();
  });
});
