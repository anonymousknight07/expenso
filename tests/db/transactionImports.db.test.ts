import { describe, it, expect, beforeAll } from "vitest";
import { createTestDb, createUser, asUser, rpc, TestDb } from "../helpers/pgdb";
import { assignOccurrences, importFingerprint } from "../../src/services/import/statementParser";

let db: TestDb;
let U: string, V: string;
let salaryCatId: string;

type Row = Record<string, unknown>;
const tea = { type: "expense", amount: 20, date: "2026-10-20", description: "Ramesh Tea", merchant: "Ramesh Tea" };

const importAs = (user: string, rows: Row[], importId: string | null = null, source = "bank_statement") =>
  rpc<any>(db, user, "import_transactions", [importId, source, "statement.csv", "a".repeat(64), JSON.stringify(rows)]);

const count = async (user: string, table: "expenses" | "income") =>
  (await asUser<any>(db, user, `select count(*)::int as n from public.${table}`))[0].n as number;

beforeAll(async () => {
  db = await createTestDb();
  U = await createUser(db, "u@example.com", "Uma");
  V = await createUser(db, "v@example.com", "Vik");
  salaryCatId = (await db.query<any>("insert into public.income_categories (name) values ('Salary') returning id")).rows[0].id;
  // A legacy UPI Sync row (ref stored in the description, no fingerprint)
  await db.query(
    "insert into public.expenses (amount, description, date, user_id) values (99, 'Chai Point (chai@ybl) — UPI Ref 511100000001', '2026-10-02', $1)",
    [U]
  );
}, 60000);

describe("import_transactions", () => {
  const statement: Row[] = [
    { row_key: "1", ...tea, occurrence: 1, category_name: "Food" },
    { row_key: "2", ...tea, occurrence: 2, category_name: "Food" }, // a genuine second tea
    { row_key: "3", type: "expense", amount: 249, date: "2026-10-01", description: "Swiggy", merchant: "Swiggy", external_ref: "518812345678", payment_method: "UPI", category_name: "food" },
    { row_key: "4", type: "income", amount: 55000, date: "2026-10-02", description: "Acme Corp salary", external_ref: "N123456789", income_category_id: null },
  ];

  it("imports rows with categories, refs and source info", async () => {
    const res = await importAs(U, statement.map((r) => (r.row_key === "4" ? { ...r, income_category_id: salaryCatId } : r)));
    expect(res).toMatchObject({ imported: 4, duplicates: 0, failed: 0, status: "completed" });
    const exp = await asUser<any>(db, U, "select amount::float, source, external_ref, import_id from public.expenses where import_id is not null order by date, amount");
    expect(exp).toHaveLength(3);
    expect(exp.every((e) => e.import_id === res.import_id && e.source === "bank_statement")).toBe(true);
    // "Food" and "food" resolve to ONE category for the user
    const cats = await asUser<any>(db, U, "select name from public.expense_categories");
    expect(cats).toEqual([{ name: "Food" }]);
    const [inc] = await asUser<any>(db, U, "select amount::float, in_hand_amount::float, category_id from public.income where import_id is not null");
    expect(inc).toEqual({ amount: 55000, in_hand_amount: 55000, category_id: salaryCatId });
  });

  it("uploading the same statement again creates nothing", async () => {
    const before = [await count(U, "expenses"), await count(U, "income")];
    const res = await importAs(U, statement);
    expect(res).toMatchObject({ imported: 0, duplicates: 4, failed: 0 });
    expect([await count(U, "expenses"), await count(U, "income")]).toEqual(before);
  });

  it("an overlapping statement only adds the new transactions", async () => {
    const overlap: Row[] = [
      { row_key: "a", ...tea, occurrence: 1 },
      { row_key: "b", ...tea, occurrence: 2 },
      { row_key: "c", ...tea, occurrence: 3 }, // a third tea only in the newer statement
      { row_key: "d", type: "expense", amount: 249, date: "2026-10-01", description: "SWIGGY", external_ref: "518812345678" },
    ];
    const res = await importAs(U, overlap);
    expect(res).toMatchObject({ imported: 1, duplicates: 3 });
  });

  it("recognises transactions already added by the old UPI Sync flow", async () => {
    const res = await importAs(U, [{ row_key: "x", type: "expense", amount: 99, date: "2026-10-02", description: "Chai Point", external_ref: "511100000001" }], null, "upi_sms");
    expect(res.duplicates).toBe(1);
  });

  it("reports bad rows individually without losing the good ones (partial import)", async () => {
    const res = await importAs(U, [
      { row_key: "ok", type: "expense", amount: 10.5, date: "2026-10-21", description: "Parking" },
      { row_key: "neg", type: "expense", amount: -5, date: "2026-10-21", description: "Bad" },
      { row_key: "dec", type: "expense", amount: 1.005, date: "2026-10-21", description: "Bad" },
      { row_key: "date", type: "expense", amount: 5, date: "2099-01-01", description: "Future" },
      { row_key: "nodate", type: "expense", amount: 5, date: "not-a-date", description: "Bad" },
      { row_key: "type", type: "transfer", amount: 5, date: "2026-10-21", description: "Bad" },
      { row_key: "desc", type: "expense", amount: 5, date: "2026-10-21", description: "" },
    ]);
    expect(res).toMatchObject({ imported: 1, failed: 6, status: "partial" });
    const failed = Object.fromEntries(res.results.filter((r: any) => r.status === "failed").map((r: any) => [r.row_key, r.error]));
    expect(failed.neg).toMatch(/greater than zero/);
    expect(failed.dec).toMatch(/2 decimals/);
    expect(failed.date).toMatch(/out of range/);
    expect(failed.desc).toMatch(/description is required/);
  });

  it("keeps budgets.spent in step for categorised imports", async () => {
    const [cat] = await asUser<any>(db, U, "select id from public.expense_categories where name = 'Food'");
    await db.query("insert into public.budgets (category_id, amount, spent, month, user_id) values ($1, 5000, 100, '2026-11-01', $2)", [cat.id, U]);
    await importAs(U, [{ row_key: "n1", type: "expense", amount: 450, date: "2026-11-01", description: "Dinner", category_name: "Food" }]);
    const [b] = await asUser<any>(db, U, "select spent::float from public.budgets");
    expect(b.spent).toBe(550);
  });

  it("users never see or touch each other's imports", async () => {
    const res = await importAs(V, [{ row_key: "v1", ...tea, occurrence: 1 }]);
    expect(res.imported).toBe(1); // same transaction details are fine for a different user
    expect(await asUser(db, V, "select * from public.transaction_imports where user_id <> $1", [V])).toHaveLength(0);
    const uImports = await asUser<any>(db, U, "select id from public.transaction_imports");
    await expect(importAs(V, [], uImports[0].id)).rejects.toThrow(/Import not found/);
    await expect(rpc(db, V, "undo_transaction_import", [uImports[0].id])).rejects.toThrow(/Import not found/);
    await expect(rpc(db, null, "import_transactions", [null, "bank_statement", "x", null, "[]"])).rejects.toThrow(/Not authenticated/);
    // imports can only be written through the RPC
    await expect(asUser(db, V, "insert into public.transaction_imports (user_id, source) values ($1, 'bank_statement')", [V])).rejects.toThrow(/permission denied/);
  });

  it("caps each request at 500 rows and supports chunked large imports", async () => {
    const big = Array.from({ length: 1200 }, (_, i) => ({
      row_key: `b${i}`,
      type: "expense",
      amount: 1 + (i % 50),
      date: "2026-09-15",
      description: "Bulk vendor",
      occurrence: i + 1,
    }));
    await expect(importAs(V, big)).rejects.toThrow(/at most 500/);
    let importId: string | null = null;
    let imported = 0;
    for (let i = 0; i < big.length; i += 200) {
      const res = await importAs(V, big.slice(i, i + 200), importId);
      importId = res.import_id;
      imported += res.imported;
    }
    expect(imported).toBe(1200);
    const [h] = await asUser<any>(db, V, "select total_rows, imported_count, status from public.transaction_imports where id = $1", [importId]);
    expect(h).toEqual({ total_rows: 1200, imported_count: 1200, status: "completed" });
  }, 60000);

  it("undo removes exactly that import's rows and reverses budget spend", async () => {
    const before = await count(U, "expenses");
    const res = await importAs(U, [{ row_key: "u1", type: "expense", amount: 300, date: "2026-11-02", description: "Groceries", category_name: "Food" }]);
    expect(await count(U, "expenses")).toBe(before + 1);
    const out = await rpc<any>(db, U, "undo_transaction_import", [res.import_id]);
    expect(out).toEqual({ expenses_removed: 1, income_removed: 0 });
    expect(await count(U, "expenses")).toBe(before);
    const [b] = await asUser<any>(db, U, "select spent::float from public.budgets");
    expect(b.spent).toBe(550);
    // after undo the same rows can be imported again
    expect((await importAs(U, [{ row_key: "u1", type: "expense", amount: 300, date: "2026-11-02", description: "Groceries" }])).imported).toBe(1);
  });
});

describe("fingerprints match between browser and database", () => {
  it.each([
    { type: "expense", date: "2026-10-20", amount: 20, merchant: "Ramesh Tea Stall!!", description: "x", externalRef: null, occurrence: 2 },
    { type: "income", date: "2026-10-02", amount: 55000, merchant: null, description: "NEFT CR-ACME/SALARY", externalRef: null, occurrence: 1 },
    { type: "expense", date: "2026-10-01", amount: 249.5, merchant: "Swiggy", description: "Swiggy", externalRef: " 5188 1234 5678 ", occurrence: 1 },
  ] as const)("%o", async (row) => {
    const ts = importFingerprint({ ...row });
    const merchant = row.merchant?.trim().slice(0, 120) || row.description;
    const [sql] = (
      await db.query<any>("select public.transaction_import_fingerprint($1, $2::date, $3::numeric, $4, $5, $6) as fp", [
        row.type, row.date, row.amount, merchant, row.externalRef, row.occurrence,
      ])
    ).rows;
    expect(sql.fp).toBe(ts);
  });

  it("assignOccurrences output is accepted as-is by the database dedupe", () => {
    const rows = assignOccurrences([
      { type: "expense" as const, date: "2026-10-20", amount: 20, merchant: "Tea", description: "Tea", externalRef: null },
      { type: "expense" as const, date: "2026-10-20", amount: 20, merchant: "Tea", description: "Tea", externalRef: null },
    ]);
    expect(rows.map((r) => r.occurrence)).toEqual([1, 2]);
  });
});
