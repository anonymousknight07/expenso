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
import { resolvePeriod, resolveAllPeriods, defaultPeriod } from "../src/services/ai/periodResolver";
import { toParseResult } from "../src/services/ai/llmIntentRouter";

const A = "user-a";
const B = "user-b";
const ref = new Date(2026, 9, 29, 10, 0); // Thu 29 Oct 2026
const salary = { payCycleType: "salary" as const, salaryDay: 28 };
const calendar = { payCycleType: "calendar" as const, salaryDay: 28 };
const cat = (name: string) => [{ expense_categories: { name, color: "#fff" } }];

function seed() {
  return createMockSupabase({
    income: [
      { id: "i1", user_id: A, amount: 60000, in_hand_amount: 55000, description: "Salary", date: "2026-08-28", category: { name: "Salary" } },
      { id: "i2", user_id: A, amount: 60000, in_hand_amount: 55000, description: "Salary", date: "2026-09-28", category: { name: "Salary" } },
      { id: "i3", user_id: A, amount: 60000, in_hand_amount: 56000, description: "Salary", date: "2026-10-28", category: { name: "Salary" } },
      { id: "i4", user_id: A, amount: 3000, in_hand_amount: null, description: "Freelance", date: "2026-10-05", category: { name: "Freelance" } },
      { id: "ib", user_id: B, amount: 999999, in_hand_amount: 999999, description: "B salary", date: "2026-10-01", category: { name: "Salary" } },
    ],
    expenses: [
      { id: "e1", user_id: A, amount: 649, description: "Netflix", date: "2026-08-12", expense_category_mappings: cat("Entertainment") },
      { id: "e2", user_id: A, amount: 649, description: "Netflix", date: "2026-09-12", expense_category_mappings: cat("Entertainment") },
      { id: "e3", user_id: A, amount: 649, description: "Netflix", date: "2026-10-12", expense_category_mappings: cat("Entertainment") },
      { id: "e4", user_id: A, amount: 15000, description: "Rent", date: "2026-09-01", expense_category_mappings: cat("Bills") },
      { id: "e5", user_id: A, amount: 15000, description: "Rent", date: "2026-10-01", expense_category_mappings: cat("Bills") },
      { id: "e6", user_id: A, amount: 1200, description: "Swiggy order", date: "2026-10-20", expense_category_mappings: cat("Food") },
      { id: "e7", user_id: A, amount: 800, description: "Dinner", date: "2026-10-28", expense_category_mappings: cat("Food") },
      { id: "e8", user_id: A, amount: 2000, description: "Groceries", date: "2026-09-15", expense_category_mappings: cat("Groceries") },
      { id: "eb", user_id: B, amount: 777777, description: "B's purchase", date: "2026-10-10", expense_category_mappings: cat("Food") },
    ],
  });
}

const ask = (text: string, user = A, settings = calendar) =>
  conversationManager.handleMessage(text, user, "₹", ref, settings);

describe("Penny answers questions from the user's real data", () => {
  beforeEach(() => {
    mock.client = seed();
    conversationManager.resetState();
    vi.restoreAllMocks();
    vi.spyOn(modelAdapter, "checkHealth").mockResolvedValue({
      isAvailable: false, model: "llama3.2", endpoint: "x", lastChecked: Date.now(),
    });
  });

  it("How much did I spend this month?", async () => {
    const res = await ask("How much did I spend this month?");
    // Oct: 649 + 15000 + 1200 + 800
    expect(res.reply).toContain("₹17,649");
    expect(res.reply).toContain("4 transactions");
    expect(res.reply).not.toMatch(/7(?:,77,|77,)777/);
  });

  it("How much did I earn during my last pay cycle? (salary cycle Sep 28 – Oct 27)", async () => {
    const res = await ask("How much did I earn during my last pay cycle?", A, salary);
    // i2 (Sep 28) 55,000 in-hand + i4 (Oct 5) 3,000
    expect(res.reply).toContain("₹58,000");
    expect(res.reply).toContain("28 Sep");
    expect(res.reply).toContain("27 Oct");
  });

  it("explains when 'pay cycle' falls back to calendar months", async () => {
    const res = await ask("How much did I earn during my last pay cycle?", A, calendar);
    expect(res.reply).toContain("₹55,000"); // September calendar month
    expect(res.reply).toMatch(/calendar months/);
  });

  it("Which category did I spend the most on? — answered, never recorded as an expense", async () => {
    const create = vi.spyOn(txService, "createTransaction");
    const res = await ask("Which category did I spend the most on?");
    expect(create).not.toHaveBeenCalled();
    expect(res.isAwaitingInput).toBeFalsy();
    expect(res.reply).toContain("Bills");
    expect(res.reply).toContain("₹15,000");
  });

  it("Compare my spending this month with last month", async () => {
    const res = await ask("Compare my spending this month with last month");
    // Oct: 649 + 15000 + 1200 + 800 = 17,649; Sep: 649 + 15000 + 2000 = 17,649
    expect(res.reply).toMatch(/this month \(October 2026\): \*\*₹17,649\*\* \(4 transactions/);
    expect(res.reply).toMatch(/last month \(September 2026\): \*\*₹17,649\*\* \(3 transactions/);
    expect(res.reply).toContain("exactly the same as");
  });

  it("How much money do I have left from my income? (current pay cycle)", async () => {
    const res = await ask("How much money do I have left from my income?", A, salary);
    // Cycle Oct 28 – Nov 27: income 56,000, expenses 800
    expect(res.reply).toContain("₹56,000");
    expect(res.reply).toContain("₹800");
    expect(res.reply).toContain("₹55,200");
  });

  it("What are my recurring expenses?", async () => {
    const res = await ask("What are my recurring expenses?");
    expect(res.reply).toContain("Netflix");
    expect(res.reply).toContain("Rent");
    expect(res.reply).not.toContain("Swiggy");
    expect(res.reply).not.toContain("Groceries");
  });

  it("category questions match the user's own category names (Food & Dining → 'Food')", async () => {
    const res = await ask("How much did I spend on food this month?");
    expect(res.reply).toContain("₹2,000");
    expect(res.reply).toContain("2 transactions");
  });

  it("named months and follow-ups reuse the previous question", async () => {
    const first = await ask("How much did I spend in September?");
    expect(first.reply).toContain("₹17,649");
    const follow = await ask("What about August?");
    expect(follow.reply).toContain("₹649");
    expect(follow.reply).toMatch(/spent/);
  });

  it("empty periods say so instead of inventing numbers", async () => {
    const res = await ask("How much did I spend in June?");
    expect(res.reply).toMatch(/haven't recorded any expenses/);
  });

  it("ambiguous questions ask for clarification", async () => {
    const res = await ask("How much?");
    expect(res.isAwaitingInput).toBe(true);
    expect(res.reply).toMatch(/spent.*earned.*left/);
  });

  it("API failures produce an honest error, never a ₹0 answer", async () => {
    mock.client.state.failTables.add("expenses");
    const res = await ask("How much did I spend this month?");
    expect(res.isError).toBe(true);
    expect(res.reply).toMatch(/couldn't load your financial records/);
    expect(res.reply).not.toMatch(/₹/);
  });

  it("only ever queries the authenticated user's rows", async () => {
    await ask("How much did I spend this month?", B);
    const calls = mock.client.state.calls.filter((c: any) => c.table === "expenses");
    expect(calls.length).toBeGreaterThan(0);
    for (const c of calls) {
      expect(c.filters).toContainEqual({ op: "eq", col: "user_id", val: B });
    }
    const resB = await ask("How much did I spend this month?", B);
    expect(resB.reply).toMatch(/₹7(?:,77,|77,)777/);
    expect(resB.reply).not.toContain("17,649");
  });

  it("keeps conversation context separate per user", async () => {
    const r1 = await ask("I spent 500", A);
    expect(r1.isAwaitingInput).toBe(true); // waiting for A's description
    const create = vi.spyOn(txService, "createTransaction");
    // B answering "Coffee" must not complete A's pending draft
    const r2 = await ask("Coffee", B);
    expect(create).not.toHaveBeenCalled();
    expect(r2.recordedTransaction).toBeUndefined();
  });

  it("a question while a draft is pending is answered, not stored as the description", async () => {
    await ask("I spent 500", A);
    const create = vi.spyOn(txService, "createTransaction");
    const res = await ask("How much did I spend today?", A);
    expect(create).not.toHaveBeenCalled();
    expect(res.reply).toMatch(/haven't recorded any expenses|spent/);
  });
});

describe("model tool-routing is validated", () => {
  beforeEach(() => {
    mock.client = seed();
    conversationManager.resetState();
    vi.restoreAllMocks();
  });

  it("uses the model to route unusual phrasing, but figures still come from the database", async () => {
    vi.spyOn(modelAdapter, "checkHealth").mockResolvedValue({
      isAvailable: true, model: "llama3.2", endpoint: "x", lastChecked: Date.now(),
    });
    vi.spyOn(modelAdapter, "chatCompletion").mockResolvedValue(
      JSON.stringify({ tool: "get_spending_total", period: "last month" })
    );
    const res = await ask("Gimme the damage for the previous month pls");
    expect(res.modelStatus).toBe("connected");
    expect(res.reply).toContain("₹17,649");
  });

  it("rejects amounts the user never typed", () => {
    const parsed = toParseResult(
      { tool: "record_expense", amount: 9999, description: "coffee" },
      "had a coffee earlier",
      ref
    );
    expect(parsed?.intent).toBe("record_transaction");
    if (parsed?.intent === "record_transaction") expect(parsed.draft.amount).toBeNull();
  });

  it("rejects unknown tools and malformed output", () => {
    expect(toParseResult({ tool: "drop_tables" }, "x", ref)).toBeNull();
    expect(toParseResult("nonsense", "x", ref)).toBeNull();
  });

  it("falls back to the rule engine when the model returns garbage", async () => {
    vi.spyOn(modelAdapter, "checkHealth").mockResolvedValue({
      isAvailable: true, model: "llama3.2", endpoint: "x", lastChecked: Date.now(),
    });
    vi.spyOn(modelAdapter, "chatCompletion").mockResolvedValue("I think you spent 5000 rupees!");
    const res = await ask("tell me something nice");
    expect(res.reply).not.toContain("5000");
    expect(res.recordedTransaction).toBeUndefined();
  });
});

describe("period understanding", () => {
  it("resolves months, weeks, pay cycles and rolling windows", () => {
    expect(resolvePeriod("this month", ref)).toMatchObject({ startDateStr: "2026-10-01", endDateStr: "2026-10-31" });
    expect(resolvePeriod("last month", ref)).toMatchObject({ startDateStr: "2026-09-01", endDateStr: "2026-09-30" });
    expect(resolvePeriod("in december", ref)).toMatchObject({ startDateStr: "2025-12-01" }); // future month → last year
    expect(resolvePeriod("sep 2025", ref)).toMatchObject({ startDateStr: "2025-09-01", endDateStr: "2025-09-30" });
    expect(resolvePeriod("last week", ref)).toMatchObject({ startDateStr: "2026-10-19", endDateStr: "2026-10-25" });
    expect(resolvePeriod("last 7 days", ref)).toMatchObject({ startDateStr: "2026-10-23", endDateStr: "2026-10-29" });
    expect(resolvePeriod("this pay cycle", ref, salary)).toMatchObject({ startDateStr: "2026-10-28", endDateStr: "2026-11-27" });
    expect(resolvePeriod("previous pay cycle", ref, salary)).toMatchObject({ startDateStr: "2026-09-28", endDateStr: "2026-10-27" });
    expect(resolvePeriod("may I ask something", ref)).toBeNull();
  });

  it("finds both periods in a comparison, in order", () => {
    const ps = resolveAllPeriods("compare september with august", ref);
    expect(ps.map((p) => p.startDateStr)).toEqual(["2026-09-01", "2026-08-01"]);
  });

  it("defaults to the user's current cycle", () => {
    expect(defaultPeriod(ref, salary).startDateStr).toBe("2026-10-28");
    expect(defaultPeriod(ref, calendar).startDateStr).toBe("2026-10-01");
  });

  it.each([
    ["How much did I spend this month?", "spend_total"],
    ["How much did I earn during my last pay cycle?", "income_total"],
    ["Which category did I spend the most on?", "biggest_category"],
    ["Compare my spending this month with last month", "compare_month"],
    ["How much money do I have left from my income?", "savings"],
    ["What are my recurring expenses?", "recurring"],
    ["Show my transactions from last week", "list_transactions"],
    ["Where did most of my money go?", "biggest_category"],
  ])("classifies %s", (text, type) => {
    const p = parseUserMessage(text, ref);
    expect(p.intent).toBe("financial_query");
    if (p.intent === "financial_query") expect(p.queryType).toBe(type);
  });

  it("still records plain statements", () => {
    expect(parseUserMessage("Paid 1200 for electricity bill", ref).intent).toBe("record_transaction");
    expect(parseUserMessage("I spent 300 on lunch", ref).intent).toBe("record_transaction");
  });
});
