import { describe, it, expect, beforeAll } from "vitest";
import { createTestDb, createUser, asUser, rpc, TestDb } from "../helpers/pgdb";

let db: TestDb;
let A: string, B: string, C: string;

const totals = async () => {
  const { rows } = await db.query<{ country_code: string; people: number }>(
    "select country_code, people from public.community_countries where people > 0 order by country_code"
  );
  return Object.fromEntries(rows.map((r) => [r.country_code, r.people]));
};
const pulse = async () =>
  (await db.query<{ n: string }>("select extract(epoch from changed_at)::text as n from public.leaderboard_pulse")).rows[0].n;

beforeAll(async () => {
  db = await createTestDb();
  A = await createUser(db, "a@example.com", "Asha");
  B = await createUser(db, "b@example.com", "Bo");
  C = await createUser(db, "c@example.com", "Cy");
}, 60000);

describe("community map totals", () => {
  it("starts with nobody on the map, however many accounts exist", async () => {
    expect(await totals()).toEqual({});
  });

  it("counts each person once, however often they visit", async () => {
    await rpc(db, A, "set_my_country", ["IN"]);
    await rpc(db, A, "set_my_country", ["IN"]);
    await rpc(db, B, "set_my_country", ["in"]);
    expect(await totals()).toEqual({ IN: 2 });
  });

  it("moves a person instead of counting them twice", async () => {
    await rpc(db, C, "set_my_country", ["BR"]);
    await rpc(db, B, "set_my_country", ["DE"]);
    expect(await totals()).toEqual({ BR: 1, DE: 1, IN: 1 });
  });

  it("rejects anything that isn't a country code", async () => {
    for (const bad of ["", "India", "1N", "XX", null]) {
      await expect(rpc(db, A, "set_my_country", [bad])).rejects.toThrow(/country/i);
    }
    expect(await totals()).toEqual({ BR: 1, DE: 1, IN: 1 });
  });

  it("needs a signed-in user", async () => {
    await expect(rpc(db, null, "set_my_country", ["IN"])).rejects.toThrow();
  });

  it("takes someone off the map when their account is deleted", async () => {
    await db.query("delete from auth.users where id = $1", [C]);
    expect(await totals()).toEqual({ DE: 1, IN: 1 });
  });
});

describe("what visitors can and can't do", () => {
  const asAnon = (sql: string) =>
    db.transaction(async (tx) => {
      await tx.query("set local role anon");
      return (await tx.query(sql)).rows;
    });

  it("shows totals to signed-out visitors, but never who is where", async () => {
    expect(await asAnon("select country_code from public.community_countries where people > 0 order by 1")).toHaveLength(2);
    await expect(asAnon("select * from public.user_countries")).rejects.toThrow(/permission denied/);
    await expect(asUser(db, A, "select * from public.user_countries")).rejects.toThrow(/permission denied/);
  });

  it("does not let anyone edit the totals or the pulse", async () => {
    await expect(asUser(db, A, "update public.community_countries set people = 9999")).rejects.toThrow(/permission denied/);
    await expect(asUser(db, A, "insert into public.community_countries values ('FR', 50)")).rejects.toThrow(/permission denied/);
    await expect(asUser(db, A, "update public.leaderboard_pulse set changed_at = now()")).rejects.toThrow(/permission denied/);
    await expect(asAnon("select public.set_my_country('IN')")).rejects.toThrow(/permission denied/);
  });
});

describe("leaderboard pulse", () => {
  it("changes when XP changes, and not for unrelated profile edits", async () => {
    const before = await pulse();
    await db.query("update public.profiles set health_score = 10 where id = $1", [A]);
    expect(await pulse()).toBe(before);
    await db.query("update public.profiles set xp = xp + 50 where id = $1", [A]);
    expect(await pulse()).not.toBe(before);
  });

  it("carries no personal data", async () => {
    const rows = await asUser<Record<string, unknown>>(db, A, "select * from public.leaderboard_pulse");
    expect(Object.keys(rows[0]).sort()).toEqual(["changed_at", "id"]);
  });
});
