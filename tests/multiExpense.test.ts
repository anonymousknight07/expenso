import { describe, it, expect, beforeEach, vi } from "vitest";
import { conversationManager } from "../src/services/conversationManager";
import { modelAdapter } from "../src/services/ai/modelAdapter";
import { parseUserMessage } from "../src/services/ai/ruleBasedParser";
import * as txService from "../src/services/transactionService";

const ref = new Date(2026, 9, 29); // Thu 29 Oct 2026
const TODAY = "2026-10-29";
const YESTERDAY = "2026-10-28";

/** [type, amount, description, category, date] for every transaction Penny understood. */
const split = (text: string) => {
  const p = parseUserMessage(text, ref);
  if (p.intent !== "record_transactions") return p.intent;
  return p.drafts.map((d) => [d.type, d.amount, d.description, d.category, d.transactionDate]);
};
const pairs = (text: string) => {
  const p = parseUserMessage(text, ref);
  return p.intent === "record_transactions" ? p.drafts.map((d) => [d.amount, d.description]) : p.intent;
};

describe("several transactions in one message", () => {
  it("records every expense, not just the first", () => {
    expect(split("I spent 450 on dinner and 200 on cab")).toEqual([
      ["expense", 450, "Dinner", "Food & Dining", TODAY],
      ["expense", 200, "Cab", "Transportation", TODAY],
    ]);
  });

  it.each<[string, [number, string][]]>([
    ["dinner 450, cab 200", [[450, "Dinner"], [200, "Cab"]]],
    ["450 dinner, 200 cab, 80 tea", [[450, "Dinner"], [200, "Cab"], [80, "Tea"]]],
    ["I spent ₹1,500 on shoes, ₹450 on dinner and ₹200 on cab", [[1500, "Shoes"], [450, "Dinner"], [200, "Cab"]]],
    ["Rs. 450 for dinner & Rs. 200 for cab", [[450, "Dinner"], [200, "Cab"]]],
    ["spent 2k on shoes and 500 on socks", [[2000, "Shoes"], [500, "Socks"]]],
    ["I spent 450 on dinner 200 on cab and 100 on tea", [[450, "Dinner"], [200, "Cab"], [100, "Tea"]]],
    ["I spent 450 on dinner and then took a cab for 200", [[450, "Dinner"], [200, "Cab"]]],
    ["Paid 500 to Rahul and 300 to Sam", [[500, "Rahul"], [300, "Sam"]]],
    ["spent $5 on coffee and $8 on lunch", [[5, "Coffee"], [8, "Lunch"]]],
  ])("understands %s", (text, expected) => {
    expect(pairs(text)).toEqual(expected);
  });

  it("keeps 'and' inside a description", () => {
    expect(pairs("450 on bread and butter and 200 on cab")).toEqual([[450, "Bread and butter"], [200, "Cab"]]);
    expect(pairs("bread and butter 100, milk and eggs 200")).toEqual([[100, "Bread and butter"], [200, "Milk and eggs"]]);
  });

  it("matches up 'X and Y on A and B'", () => {
    expect(pairs("I spent 450 and 200 on dinner and cab")).toEqual([[450, "Dinner"], [200, "Cab"]]);
  });

  it("does not mistake quantities, dates or durations for amounts", () => {
    expect(pairs("bought 12 eggs for 90 and paid 200 for 2 coffees")).toEqual([[90, "12 eggs"], [200, "2 coffees"]]);
    expect(split("I spent 450 on dinner on 12 october")).toBe("record_transaction");
    expect(split("I spent 450 on dinner 3 days ago")).toBe("record_transaction");
    expect(split("I spent 450 on dinner for 12 people")).toBe("record_transaction");
    expect(split("I spent 450-500 on dinner")).toBe("record_transaction");
    expect(split("paid 1200 for room 204")).toBe("record_transaction");
    expect(split("I spent 450 on dinner including 50 tip")).toBe("record_transaction");
    expect(pairs("paid 1200 for room 204 and 300 for breakfast")).toEqual([[1200, "Room 204"], [300, "Breakfast"]]);
    expect(split("my phone number is 9876543210 and pin 560001")).toBe("record_transaction"); // asks, saves nothing
  });

  it("applies one date to everything, and separate dates separately", () => {
    const dates = (t: string) => (split(t) as any[]).map((r) => r[4]);
    expect(dates("Yesterday I spent 450 on dinner and 200 on cab")).toEqual([YESTERDAY, YESTERDAY]);
    expect(dates("450 on dinner and 200 on cab yesterday")).toEqual([YESTERDAY, YESTERDAY]);
    expect(dates("450 on dinner yesterday and 200 on cab today")).toEqual([YESTERDAY, TODAY]);
    expect(pairs("450 on dinner yesterday and 200 on cab today")).toEqual([[450, "Dinner"], [200, "Cab"]]);
  });

  it("keeps income and expenses apart in a mixed message", () => {
    expect(split("Spent 450 on dinner and earned 2000 from freelance")).toEqual([
      ["expense", 450, "Dinner", "Food & Dining", TODAY],
      ["income", 2000, "Freelance Project", "Freelance", TODAY],
    ]);
    expect((split("Got my salary 50000 and paid 15000 for rent") as any[]).map((r) => [r[0], r[1], r[2]])).toEqual([
      ["income", 50000, "Salary"],
      ["expense", 15000, "Rent"],
    ]);
  });

  it("does not count a total as an extra expense", () => {
    expect(pairs("I spent 650: 450 on dinner and 200 on cab")).toEqual([[450, "Dinner"], [200, "Cab"]]);
    expect(pairs("dinner 450, cab 200, total 650")).toEqual([[450, "Dinner"], [200, "Cab"]]);
    expect(pairs("I spent 650 on dinner and cab, 450 for dinner and 200 for cab")).toEqual([[450, "Dinner"], [200, "Cab"]]);
  });

  it("reports amounts it chose not to record", () => {
    const p = parseUserMessage("paid 500 for cab and got 100 back", ref);
    expect(p.intent).toBe("record_transactions");
    if (p.intent === "record_transactions") {
      expect(p.drafts.map((d) => [d.amount, d.description])).toEqual([[500, "Cab"]]);
      expect(p.skippedAmounts).toEqual([100]);
    }
  });

  it("never records the balance from a pasted bank message", () => {
    expect(split("Rs.450 debited from A/c XX1234 to SWIGGY. Avl Bal Rs.12,000")).not.toEqual(expect.any(Array));
  });

  it("records only the user's share of a split bill", () => {
    const p = parseUserMessage("split 900 dinner with 3 friends, paid 300", ref);
    expect(p).toMatchObject({ intent: "record_transaction", draft: { amount: 300, description: "Dinner" } });
  });

  it("leaves questions and single expenses alone", () => {
    expect(split("Did I spend more than 450 on dinner and 200 on cab?")).toBe("financial_query");
    expect(split("I spent ₹450 on dinner yesterday")).toBe("record_transaction");
  });
});

describe("Penny saves several transactions", () => {
  const user = "multi-user";
  const ask = (t: string) => conversationManager.handleMessage(t, user, "₹", ref);
  let create: ReturnType<typeof vi.spyOn>;
  let failOn: string | null;

  beforeEach(() => {
    conversationManager.resetState();
    vi.restoreAllMocks();
    failOn = null;
    vi.spyOn(modelAdapter, "checkHealth").mockResolvedValue({
      isAvailable: false, model: "x", endpoint: "x", lastChecked: Date.now(),
    });
    let n = 0;
    create = vi.spyOn(txService, "createTransaction").mockImplementation(async (d) =>
      d.description === failOn
        ? { success: false, error: "network down" }
        : {
            success: true,
            record: {
              id: `t${++n}`, type: d.type, amount: d.amount!, description: d.description!,
              category: d.category ?? "General", date: d.transactionDate!,
            },
          }
    );
  });

  it("saves both and says so", async () => {
    const res = await ask("I spent 450 on dinner and 200 on cab");
    expect(create).toHaveBeenCalledTimes(2);
    expect(res.recordedTransactions?.map((r) => r.amount)).toEqual([450, 200]);
    expect(res.reply).toContain("2 expenses");
    expect(res.reply).toContain("₹650");
    expect(res.reply).toContain("Dinner (₹450)");
    expect(res.reply).toContain("Cab (₹200)");
  });

  it("saves two identical expenses as two records", async () => {
    await ask("200 on cab and 200 on cab");
    const keys = create.mock.calls.map((c: any[]) => c[2]);
    expect(keys).toHaveLength(2);
    expect(new Set(keys).size).toBe(2);
  });

  it("saves what it can and names what failed", async () => {
    failOn = "Cab";
    const res = await ask("I spent 450 on dinner and 200 on cab");
    expect(res.recordedTransactions?.map((r) => r.description)).toEqual(["Dinner"]);
    expect(res.reply).toMatch(/couldn't save Cab \(₹200\)/);
    expect(res.isError).toBeFalsy();
  });

  it("is an error when nothing could be saved", async () => {
    create.mockResolvedValue({ success: false, error: "network down" });
    const res = await ask("I spent 450 on dinner and 200 on cab");
    expect(res.isError).toBe(true);
    expect(res.recordedTransactions).toBeUndefined();
  });

  it("asks about each amount that has no description", async () => {
    const first = await ask("I spent 450 on dinner, 200 and 300");
    expect(first.recordedTransactions?.map((r) => r.description)).toEqual(["Dinner"]);
    expect(first.isAwaitingInput).toBe(true);
    expect(first.reply).toContain("What was the ₹200 for?");

    const second = await ask("Cab");
    expect(second.recordedTransaction).toMatchObject({ amount: 200, description: "Cab" });
    expect(second.reply).toContain("what was the ₹300 for?");

    const third = await ask("Movie");
    expect(third.recordedTransaction).toMatchObject({ amount: 300, description: "Movie" });
    expect(third.isAwaitingInput).toBeFalsy();
  });

  it("tells the user about an amount it skipped", async () => {
    const res = await ask("paid 500 for cab and got 100 back");
    expect(create).toHaveBeenCalledTimes(1);
    expect(res.reply).toContain("₹100");
    expect(res.reply).toMatch(/didn't record/);
  });

  it("corrects the expense the user names, and asks when it isn't clear", async () => {
    const update = vi.spyOn(txService, "updateTransaction").mockImplementation(async (_u, id, type, up) => ({
      success: true,
      record: { id, type, amount: up.amount ?? 0, description: "Dinner", category: "Food & Dining", date: TODAY },
    }));
    await ask("I spent 450 on dinner and 200 on cab");

    const vague = await ask("Actually, it was ₹900");
    expect(update).not.toHaveBeenCalled();
    expect(vague.reply).toMatch(/Dinner or Cab/);

    await ask("Actually, dinner was ₹900");
    expect(update).toHaveBeenCalledWith(user, "t1", "expense", { amount: 900 });
  });

  it("deletes only the expense the user names", async () => {
    const del = vi.spyOn(txService, "deleteTransaction").mockResolvedValue({ success: true });
    await ask("I spent 450 on dinner and 200 on cab");
    await ask("delete that");
    expect(del).not.toHaveBeenCalled();
    await ask("delete that dinner one");
    expect(del).toHaveBeenCalledWith(user, "t1", "expense");
  });

  it("splits a one-amount answer when the user breaks it down", async () => {
    await ask("I spent 500");
    const res = await ask("dinner 300 and cab 200");
    expect(res.recordedTransactions?.map((r) => [r.amount, r.description])).toEqual([[300, "Dinner"], [200, "Cab"]]);
    expect(conversationManager.getState(user).pendingDraft).toBeNull();
  });
});
