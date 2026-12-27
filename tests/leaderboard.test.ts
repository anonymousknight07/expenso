import { describe, it, expect, vi, beforeEach } from "vitest";

type P = { id: string; xp: number | null; level: number; first_name: string; last_name: string; username: string | null; avatar_url: string | null };
const db = vi.hoisted(() => ({ people: [] as unknown[], fail: false }));

vi.mock("../src/lib/supabase", () => ({
  supabase: {
    from: () => {
      const people = db.people as P[];
      // Sorts the way the query asks for; like Postgres, "descending" puts missing XP first unless told otherwise
      const orders: ((a: P, b: P) => number)[] = [];
      const sorted = () => [...people].sort((a, b) => orders.reduce((d, f) => d || f(a, b), 0));
      let lim = Infinity, only: string | null = null;
      const q: Record<string, unknown> = {
        select: () => q,
        order: (c: "xp" | "id", o: { ascending?: boolean; nullsFirst?: boolean } = {}) => {
          const missing = o.nullsFirst ?? o.ascending === false ? Infinity : -Infinity;
          const value = (p: P) => p[c] ?? missing;
          orders.push((a, b) => (value(a) === value(b) ? 0 : value(a) < value(b) ? -1 : 1) * (o.ascending === false ? -1 : 1));
          return q;
        },
        limit: (n: number) => ((lim = n), q),
        eq: (_c: string, id: string) => ((only = id), q),
        maybeSingle: async () => ({ data: people.find((p) => p.id === only) ?? null, error: null }),
        then: (ok: (v: unknown) => unknown) =>
          Promise.resolve(db.fail ? { data: null, error: { message: "offline" } }
            : { data: sorted().slice(0, lim), error: null }).then(ok),
      };
      return q;
    },
  },
}));

import { getLeaderboard, initials } from "../src/services/leaderboardService";

const person = (n: number, xp: number | null): P => ({ id: `u${String(n).padStart(2, "0")}`, xp, level: 1, first_name: `P${n}`, last_name: "", username: null, avatar_url: null });

beforeEach(() => { db.fail = false; db.people = []; });

describe("leaderboard", () => {
  it("shows only the best two, and the XP you need to pass first place", async () => {
    db.people = [person(1, 10), person(2, 90), person(3, 40)];
    const { top, me, xpToTop } = await getLeaderboard("u01");
    expect(top.map((p) => p.id)).toEqual(["u02", "u03"]);
    expect(me?.id).toBe("u01");
    expect(me).not.toHaveProperty("rank");
    expect(xpToTop).toBe(81);
  });

  it("doesn't list you twice when you're in the top two", async () => {
    db.people = [person(1, 40), person(2, 90), person(3, 10)];
    expect(await getLeaderboard("u01")).toMatchObject({ me: null, xpToTop: 51 });
    expect(await getLeaderboard("u02")).toMatchObject({ me: null, xpToTop: 0 });
  });

  it("puts people without any XP last, and counts theirs as zero", async () => {
    db.people = [person(1, null), person(2, 5), person(3, 0)];
    const { top, xpToTop } = await getLeaderboard("u01");
    expect(top.map((p) => p.id)).toEqual(["u02", "u03"]);
    expect(xpToTop).toBe(6);
  });

  it("asks for 1 XP when you're level with first place", async () => {
    db.people = [person(1, 7), person(2, 7), person(3, 7)];
    expect((await getLeaderboard("u03")).xpToTop).toBe(1);
  });

  it("adds nobody when there are fewer than two accounts", async () => {
    db.people = [person(1, 0)];
    expect(await getLeaderboard("u01")).toMatchObject({ top: [{ id: "u01" }], me: null, xpToTop: 0 });
  });

  it("reports a failure instead of showing an empty board", async () => {
    db.fail = true;
    await expect(getLeaderboard("u01")).rejects.toThrow(/offline/);
  });

  it("uses initials when there's no photo", () => {
    expect(initials("asha", "rao")).toBe("AR");
    expect(initials("Bo", null)).toBe("B");
    expect(initials(null, null)).toBe("?");
  });
});
