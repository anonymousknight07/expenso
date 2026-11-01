import { vi } from "vitest";

export type Row = Record<string, any>;
export type Tables = Record<string, Row[]>;

/**
 * Minimal in-memory stand-in for the supabase-js query builder. It applies
 * eq/gte/lte/in/ilike filters, order and limit to plain rows so services can be
 * tested against real filtering semantics (not canned responses).
 */
export function createMockSupabase(tables: Tables) {
  const state = { tables, failTables: new Set<string>(), calls: [] as { table: string; filters: any[] }[] };

  const from = vi.fn((table: string) => {
    const filters: { op: string; col: string; val: any }[] = [];
    let orderCol: string | null = null;
    let ascending = true;
    let limitN: number | null = null;

    const run = () => {
      state.calls.push({ table, filters: [...filters] });
      if (state.failTables.has(table)) {
        return { data: null, error: { message: `simulated failure on ${table}` } };
      }
      let rows = [...(state.tables[table] || [])];
      for (const f of filters) {
        rows = rows.filter((r) => {
          const v = r[f.col];
          switch (f.op) {
            case "eq": return v === f.val;
            case "gte": return String(v) >= String(f.val);
            case "lte": return String(v) <= String(f.val);
            case "in": return f.val.includes(v);
            case "ilike": return String(v).toLowerCase() === String(f.val).toLowerCase();
            default: return true;
          }
        });
      }
      if (orderCol) {
        const c = orderCol;
        rows.sort((a, b) => (a[c] < b[c] ? -1 : a[c] > b[c] ? 1 : 0) * (ascending ? 1 : -1));
      }
      if (limitN !== null) rows = rows.slice(0, limitN);
      return { data: rows, error: null };
    };

    const builder: any = {
      select: () => builder,
      eq: (col: string, val: any) => (filters.push({ op: "eq", col, val }), builder),
      gte: (col: string, val: any) => (filters.push({ op: "gte", col, val }), builder),
      lte: (col: string, val: any) => (filters.push({ op: "lte", col, val }), builder),
      in: (col: string, val: any) => (filters.push({ op: "in", col, val }), builder),
      ilike: (col: string, val: any) => (filters.push({ op: "ilike", col, val }), builder),
      order: (col: string, opts?: { ascending?: boolean }) => {
        orderCol = col;
        ascending = opts?.ascending ?? true;
        return builder;
      },
      limit: (n: number) => ((limitN = n), builder),
      maybeSingle: async () => {
        const r = run();
        return { data: r.data ? r.data[0] ?? null : null, error: r.error };
      },
      single: async () => {
        const r = run();
        return { data: r.data ? r.data[0] ?? null : null, error: r.error };
      },
      then: (resolve: any, reject: any) => Promise.resolve(run()).then(resolve, reject),
    };
    return builder;
  });

  return { from, rpc: vi.fn(), state };
}
