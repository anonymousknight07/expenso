import { describe, it, expect, vi } from "vitest";

vi.mock("../src/lib/supabase", () => ({ supabase: {} }));

import { simplifyDebts, previewEqualSplit } from "../src/services/groupService";

describe("simplifyDebts", () => {
  it("A paid ₹1,500 for three → B and C each pay A ₹500", () => {
    expect(
      simplifyDebts([
        { user_id: "a", net_balance: 1000 },
        { user_id: "b", net_balance: -500 },
        { user_id: "c", net_balance: -500 },
      ])
    ).toEqual([
      { from: "b", to: "a", amount: 500 },
      { from: "c", to: "a", amount: 500 },
    ]);
  });

  it("settles every balance exactly with paisa amounts", () => {
    const balances = [
      { user_id: "a", net_balance: 549.75 },
      { user_id: "b", net_balance: -950.25 },
      { user_id: "c", net_balance: 400.5 },
    ];
    const debts = simplifyDebts(balances);
    const net: Record<string, number> = { a: 0, b: 0, c: 0 };
    for (const d of debts) {
      net[d.from] += Math.round(d.amount * 100);
      net[d.to] -= Math.round(d.amount * 100);
    }
    for (const b of balances) expect(net[b.user_id] + Math.round(b.net_balance * 100)).toBe(0);
    expect(debts.length).toBeLessThanOrEqual(balances.length - 1);
  });

  it("returns nothing when everyone is settled", () => {
    expect(simplifyDebts([{ user_id: "a", net_balance: 0 }, { user_id: "b", net_balance: 0 }])).toEqual([]);
  });
});

describe("previewEqualSplit", () => {
  it("matches the server rule: leftover paise go to participants in id order", () => {
    expect(previewEqualSplit(100, ["c", "a", "b"])).toEqual({ a: 33.34, b: 33.33, c: 33.33 });
    expect(previewEqualSplit(1500, ["a", "b", "c"])).toEqual({ a: 500, b: 500, c: 500 });
  });

  it("ignores duplicates and invalid totals", () => {
    expect(previewEqualSplit(10, ["a", "a"])).toEqual({ a: 10 });
    expect(previewEqualSplit(0, ["a"])).toEqual({});
  });
});
