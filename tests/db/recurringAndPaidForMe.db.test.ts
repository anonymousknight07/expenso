import { describe, it, expect, beforeAll } from "vitest";
import { createTestDb, createUser, asUser, rpc, TestDb } from "../helpers/pgdb";

let db: TestDb;
let U: string, V: string;
let rentCat: string;

// Fixed dates in the past (the server caps "today" at current_date + 1)
const save = (
  user: string,
  o: {
    id?: string | null; description?: string; amount?: number; category?: string | null; frequency?: string;
    interval?: number; start: string; end?: string | null; active?: boolean; backfill?: boolean; today: string;
  }
) =>
  rpc<string>(db, user, "save_recurring_expense", [
    o.id ?? null, o.description ?? "Rent", o.amount ?? 15000, o.category ?? null, o.frequency ?? "monthly",
    o.interval ?? 1, o.start, o.end ?? null, o.active ?? true, o.backfill ?? false, o.today,
  ]);

const datesFor = async (user: string, ruleId: string) =>
  (await asUser<any>(db, user, "select to_char(date, 'YYYY-MM-DD') as d from public.expenses where recurring_expense_id = $1 order by date", [ruleId])).map((r) => r.d);

beforeAll(async () => {
  db = await createTestDb();
  U = await createUser(db, "u@example.com", "Uma");
  V = await createUser(db, "v@example.com", "Vik");
  rentCat = (await db.query<any>("insert into public.expense_categories (name, user_id) values ('Rent', $1) returning id", [U])).rows[0].id;
}, 60000);

describe("recurring_occurrence_date", () => {
  it("anchors month steps to the start date and clamps to month end", async () => {
    const { rows } = await db.query<any>(
      "select to_char(public.recurring_occurrence_date('2026-01-31', 'monthly', 1, n), 'YYYY-MM-DD') as d from generate_series(0, 3) n"
    );
    expect(rows.map((r) => r.d)).toEqual(["2026-01-31", "2026-02-28", "2026-03-31", "2026-04-30"]);
  });

  it("handles weekly, every-2-weeks, daily and leap-year yearly schedules", async () => {
    const q = async (start: string, f: string, i: number, n: number) =>
      (await db.query<any>("select to_char(public.recurring_occurrence_date($1::date, $2, $3, $4), 'YYYY-MM-DD') as d", [start, f, i, n])).rows[0].d;
    expect(await q("2026-01-05", "weekly", 2, 3)).toBe("2026-02-16");
    expect(await q("2026-02-27", "daily", 1, 2)).toBe("2026-03-01");
    expect(await q("2024-02-29", "yearly", 1, 1)).toBe("2025-02-28");
  });
});

describe("recurring expenses", () => {
  it("backfills past occurrences when asked, with category and budget kept in step", async () => {
    await db.query("insert into public.budgets (category_id, amount, spent, month, user_id) values ($1, 20000, 0, '2026-03-01', $2)", [rentCat, U]);
    const id = await save(U, { start: "2026-01-31", category: rentCat, backfill: true, today: "2026-04-10" });
    expect(await datesFor(U, id)).toEqual(["2026-01-31", "2026-02-28", "2026-03-31"]);
    const [m] = await asUser<any>(db, U, "select count(*)::int as n from public.expense_category_mappings m join public.expenses e on e.id = m.expense_id where e.recurring_expense_id = $1 and m.category_id = $2", [id, rentCat]);
    expect(m.n).toBe(3);
    const [b] = await asUser<any>(db, U, "select spent::float from public.budgets where month = '2026-03-01'");
    expect(b.spent).toBe(15000);
    const [r] = await asUser<any>(db, U, "select to_char(next_due_date, 'YYYY-MM-DD') as d from public.recurring_expenses where id = $1", [id]);
    expect(r.d).toBe("2026-04-30");
  });

  it("without backfill, starts at the first date on or after today", async () => {
    const id = await save(U, { description: "Gym", amount: 999, start: "2026-01-10", today: "2026-04-10" });
    expect(await datesFor(U, id)).toEqual(["2026-04-10"]);
  });

  it("registers due occurrences when processed later — and never twice", async () => {
    const [rule] = await asUser<any>(db, U, "select id from public.recurring_expenses where description = 'Gym'");
    // Gym: May, Jun, Jul 10 — plus the Rent rule from the first test catching up (Apr 30, May 31, Jun 30)
    expect(await rpc(db, U, "process_my_recurring_expenses", ["2026-07-15"])).toBe(6);
    expect(await rpc(db, U, "process_my_recurring_expenses", ["2026-07-15"])).toBe(0);
    // the daily job overlapping with the app is harmless too
    await db.query("select public._generate_recurring_expenses($1, '2026-07-15')", [rule.id]);
    expect(await datesFor(U, rule.id)).toEqual(["2026-04-10", "2026-05-10", "2026-06-10", "2026-07-10"]);
  });

  it("stops at the end date", async () => {
    const id = await save(U, { description: "Course EMI", amount: 2000, start: "2026-01-01", end: "2026-02-15", backfill: true, today: "2026-06-01" });
    expect(await datesFor(U, id)).toEqual(["2026-01-01", "2026-02-01"]);
    const [r] = await asUser<any>(db, U, "select next_due_date from public.recurring_expenses where id = $1", [id]);
    expect(r.next_due_date).toBeNull();
  });

  it("pausing stops registration; resuming skips the paused period", async () => {
    const id = await save(U, { description: "Milk", amount: 60, frequency: "weekly", start: "2026-05-04", backfill: true, today: "2026-05-04" });
    await save(U, { id, description: "Milk", amount: 60, frequency: "weekly", start: "2026-05-04", active: false, today: "2026-05-05" });
    expect(await rpc(db, U, "process_my_recurring_expenses", ["2026-06-01"])).toBe(0);
    await save(U, { id, description: "Milk", amount: 60, frequency: "weekly", start: "2026-05-04", active: true, today: "2026-06-01" });
    expect(await datesFor(U, id)).toEqual(["2026-05-04", "2026-06-01"]);
  });

  it("never registers beyond the server's tomorrow, whatever the client sends", async () => {
    const id = await save(U, { description: "Daily tea", amount: 20, frequency: "daily", start: "2026-11-01", backfill: true, today: "2099-01-01" });
    const dates = await datesFor(U, id);
    const [{ max }] = (await db.query<any>("select to_char(current_date + 1, 'YYYY-MM-DD') as max")).rows;
    expect(dates.every((d) => d <= max)).toBe(true);
    await rpc(db, U, "delete_recurring_expense", [id]);
  });

  it("validates input and ownership", async () => {
    await expect(save(U, { amount: -1, start: "2026-01-01", today: "2026-01-01" })).rejects.toThrow(/greater than zero/);
    await expect(save(U, { frequency: "hourly", start: "2026-01-01", today: "2026-01-01" })).rejects.toThrow(/Frequency/);
    await expect(save(U, { start: "2026-02-01", end: "2026-01-01", today: "2026-01-01" })).rejects.toThrow(/End date/);
    await expect(save(V, { category: rentCat, start: "2026-01-01", today: "2026-01-01" })).rejects.toThrow(/Category not found/);
    const [rule] = await asUser<any>(db, U, "select id from public.recurring_expenses limit 1");
    await expect(save(V, { id: rule.id, start: "2026-01-01", today: "2026-01-01" })).rejects.toThrow(/not found/);
    await expect(rpc(db, V, "delete_recurring_expense", [rule.id])).rejects.toThrow(/not found/);
    expect(await asUser(db, V, "select * from public.recurring_expenses")).toHaveLength(0);
    await expect(asUser(db, U, "update public.recurring_expenses set next_occurrence = 0")).rejects.toThrow(/permission denied/);
    await expect(rpc(db, U, "process_all_recurring_expenses", [])).rejects.toThrow(/permission denied/);
  });

  it("deleting a rule keeps the expenses it already registered", async () => {
    const [rule] = await asUser<any>(db, U, "select id from public.recurring_expenses where description = 'Gym'");
    await rpc(db, U, "delete_recurring_expense", [rule.id]);
    const [c] = await asUser<any>(db, U, "select count(*)::int as n from public.expenses where description = 'Gym'");
    expect(c.n).toBe(4);
  });
});

describe("expenses paid by others", () => {
  it("lets users manage only their own entries", async () => {
    await asUser(db, U, "insert into public.expenses_paid_by_others (paid_by, tag, description, amount, date) values ('Mom', 'Family', 'Birthday dinner', 2500.50, '2026-11-01')");
    await asUser(db, U, "insert into public.expenses_paid_by_others (paid_by, tag, description, amount, date) values ('Ravi', 'Friends', 'Movie tickets', 600, '2026-11-03')");
    const [own] = await asUser<any>(db, U, "select user_id, sum(amount)::float as total from public.expenses_paid_by_others group by user_id");
    expect(own).toEqual({ user_id: U, total: 3100.5 });
    expect(await asUser(db, V, "select * from public.expenses_paid_by_others")).toHaveLength(0);
    // can't write rows for someone else, or alter theirs
    await expect(
      asUser(db, V, "insert into public.expenses_paid_by_others (user_id, paid_by, description, amount, date) values ($1, 'X', 'Y', 1, '2026-11-01')", [U])
    ).rejects.toThrow(/row-level security/);
    expect(await asUser(db, V, "update public.expenses_paid_by_others set amount = 1 returning id")).toHaveLength(0);
  });

  it("validates amounts and required fields", async () => {
    await expect(asUser(db, U, "insert into public.expenses_paid_by_others (paid_by, description, amount, date) values ('Dad', 'Fuel', 0, '2026-11-01')")).rejects.toThrow(/check/);
    await expect(asUser(db, U, "insert into public.expenses_paid_by_others (paid_by, description, amount, date) values (' ', 'Fuel', 10, '2026-11-01')")).rejects.toThrow(/check/);
  });

  it("is never counted in the user's own expenses", async () => {
    const [c] = await asUser<any>(db, U, "select count(*)::int as n from public.expenses where description in ('Birthday dinner', 'Movie tickets')");
    expect(c.n).toBe(0);
  });
});
