import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(__dirname, "..", "..");

/** Spins up an in-process Postgres with the Supabase-like baseline and every migration applied. */
export async function createTestDb() {
  const db = new PGlite();
  await db.exec(readFileSync(join(ROOT, "tests", "sql", "baseline_schema.sql"), "utf8"));
  const dir = join(ROOT, "supabase", "migrations");
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    await db.exec(readFileSync(join(dir, file), "utf8"));
  }
  return db;
}

export type TestDb = Awaited<ReturnType<typeof createTestDb>>;

export async function createUser(db: TestDb, email: string, firstName: string): Promise<string> {
  const res = await db.query<{ id: string }>(
    "insert into auth.users (email) values ($1) returning id",
    [email]
  );
  const id = res.rows[0].id;
  await db.query("insert into public.profiles (id, first_name) values ($1, $2)", [id, firstName]);
  return id;
}

/**
 * Runs SQL as a signed-in API user: role `authenticated` (so RLS applies) with
 * the JWT `sub` claim set, exactly like a PostgREST request from supabase-js.
 * Errors roll the transaction back and are rethrown.
 */
export async function asUser<T = any>(
  db: TestDb,
  userId: string | null,
  sql: string,
  params: unknown[] = []
): Promise<T[]> {
  return db.transaction(async (tx) => {
    await tx.query("set local role authenticated");
    await tx.query("select set_config('request.jwt.claims', $1, true)", [
      JSON.stringify(userId ? { sub: userId, role: "authenticated" } : {}),
    ]);
    const res = await tx.query<T>(sql, params);
    return res.rows;
  });
}

/** Calls an RPC as a user and returns its single scalar result. */
export async function rpc<T = any>(
  db: TestDb,
  userId: string | null,
  fn: string,
  args: unknown[]
): Promise<T> {
  const placeholders = args.map((_, i) => `$${i + 1}`).join(", ");
  const rows = await asUser<{ r: T }>(db, userId, `select public.${fn}(${placeholders}) as r`, args);
  return rows[0]?.r as T;
}
