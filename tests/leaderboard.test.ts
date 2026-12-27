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
      let head = false, lim = Infinity, only: string | null = null, above: ((p: P) => boolean) | null = null;
      const q: Record<string, unknown> = {
        select: (_c: string, o?: { head?: boolean }) => ((head = !!o?.head), q),
        order: (c: "xp" | "id", o: { ascending?: boolean; nullsFirst?: boolean } = {}) => {
          const missing = o.nullsFirst ?? o.ascending === false ? Infinity : -Infinity;
          const value = (p: P) => p[c] ?? missing;
          orders.push((a, b) => (value(a) === value(b) ? 0 : value(a) < value(b) ? -1 : 1) * (o.ascending === false ? -1 : 1));
          return q;
        },
        limit: (n: number) => ((lim = n), q),
        eq: (_c: string, id: string) => ((only = id), q),
        or: (s: string) => {
          const [, xp, id] = /^xp\.gt\.(\d+),and\(xp\.eq\.\d+,id\.lt\.([\w-]+)\)$/.exec(s)!;
          above = (p) => (p.xp ?? 0) > +xp || ((p.xp ?? 0) === +xp && p.id < id);
          return q;
        },
        maybeSingle: async () => ({ data: people.find((p) => p.id === only) ?? null, error: null }),
        then: (ok: (v: unknown) => unknown) =>
          Promise.resolve(db.fail ? { data: null, count: null, error: { message: "offline" } }
            : head ? { data: null, count: people.filter(above!).length, error: null }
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
  it("shows only the accounts that exist, best first", async () => {
    db.people = [person(1, 10), person(2, 90), person(3, 40)];
    const { top, me } = await getLeaderboard("u01");
    expect(top.map((p) => p.id)).toEqual(["u02", "u03", "u01"]);
    expect(me).toBeNull(); // already in the list
  });

  it("puts people without any XP last, not first", async () => {
    db.people = [person(1, null), person(2, 5), person(3, 0)];
    expect((await getLeaderboard("u01")).top.map((p) => p.id)).toEqual(["u02", "u03", "u01"]);
  });

  it("gives your real rank when you're outside the top 10", async () => {
    db.people = Array.from({ length: 14 }, (_, i) => person(i + 1, 1000 - i * 10));
    const { top, me } = await getLeaderboard("u13");
    expect(top).toHaveLength(10);
    expect(me).toMatchObject({ id: "u13", rank: 13 });
  });

  it("never ranks two people equal on XP the same", async () => {
    db.people = Array.from({ length: 13 }, (_, i) => person(i + 1, 0));
    expect((await getLeaderboard("u12")).me?.rank).toBe(12);
    expect((await getLeaderboard("u13")).me?.rank).toBe(13);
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
