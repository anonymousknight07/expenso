import * as XLSX from "xlsx";
import { supabase } from "../../lib/supabase";
import {
  ImportCandidate,
  ImportSource,
  ParseOutcome,
  TxnType,
  assignOccurrences,
  detectSource,
  parseBankStatementRows,
  parseGooglePayStatementText,
  parseGoogleTakeout,
} from "./statementParser";
import { extractPdfText } from "./pdfText";

export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_ROWS = 5000;
const CHUNK_SIZE = 200;

export interface ParsedFile extends ParseOutcome {
  fileName: string;
  fileHash: string;
}

export interface ReviewRow extends ImportCandidate {
  selected: boolean;
  category: string; // chosen expense category name ('' = uncategorised)
  incomeCategoryId: string | null;
  status: "new" | "already_imported" | "possible_duplicate";
  result?: "imported" | "duplicate" | "failed";
  error?: string;
}

export interface ImportHistoryEntry {
  id: string;
  source: ImportSource;
  file_name: string | null;
  status: "processing" | "completed" | "partial" | "failed" | "undone";
  total_rows: number;
  imported_count: number;
  duplicate_count: number;
  failed_count: number;
  created_at: string;
}

async function sha256Hex(data: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Reads and parses a statement file entirely in the browser. */
export async function parseStatementFile(file: File): Promise<ParsedFile> {
  if (file.size > MAX_FILE_BYTES) {
    throw new Error("That file is larger than 10 MB. Export a shorter date range and try again.");
  }
  const buffer = await file.arrayBuffer();
  const fileHash = await sha256Hex(buffer);
  const lower = file.name.toLowerCase();
  const isText = /\.(csv|html?|json|txt)$/.test(lower);
  const text = isText ? new TextDecoder("utf-8").decode(buffer) : null;
  const source = detectSource(file.name, text);

  let outcome: ParseOutcome;
  if (source === "google_pay_statement") {
    const pdfText = await extractPdfText(buffer);
    outcome = parseGooglePayStatementText(pdfText);
  } else if (source === "google_takeout") {
    outcome = parseGoogleTakeout(text ?? "");
  } else if (source === "bank_statement") {
    // CSV is read as plain strings so dates like 01/10/2026 aren't reinterpreted as US dates
    const wb = lower.endsWith(".csv")
      ? XLSX.read(text ?? "", { type: "string", raw: true })
      : XLSX.read(buffer, { type: "array", cellDates: true });
    let best: ParseOutcome | null = null;
    for (const name of wb.SheetNames) {
      const rows = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[name], {
        header: 1,
        raw: false,
        dateNF: "yyyy-mm-dd",
        defval: "",
      });
      const parsed = parseBankStatementRows(rows);
      if (!best || parsed.candidates.length > best.candidates.length) best = parsed;
    }
    outcome = best ?? { source: "bank_statement", candidates: [], skipped: [], warnings: ["The spreadsheet is empty."] };
  } else {
    throw new Error("Unsupported file type. Upload a Google Pay statement PDF, a Google Takeout HTML/JSON file, or a bank statement CSV/XLSX.");
  }

  if (outcome.candidates.length > MAX_ROWS) {
    outcome.warnings.push(`Only the first ${MAX_ROWS} transactions are shown. Split larger statements into smaller date ranges.`);
    outcome.candidates = outcome.candidates.slice(0, MAX_ROWS);
  }
  return { ...outcome, fileName: file.name, fileHash };
}

/** Previous import of this exact file, if any. */
export async function findPreviousImport(fileHash: string): Promise<ImportHistoryEntry | null> {
  const { data, error } = await supabase
    .from("transaction_imports")
    .select("id, source, file_name, status, total_rows, imported_count, duplicate_count, failed_count, created_at")
    .eq("file_hash", fileHash)
    .neq("status", "undone")
    .order("created_at", { ascending: false })
    .limit(1);
  if (error) return null;
  return (data?.[0] as ImportHistoryEntry) ?? null;
}

/**
 * Marks rows that are already in the account: exact re-imports (same
 * fingerprint) and likely manual duplicates (same type, date and amount as an
 * existing entry that wasn't imported). Both are deselected by default.
 */
export async function classifyAgainstExisting(
  userId: string,
  rows: ReviewRow[]
): Promise<ReviewRow[]> {
  if (rows.length === 0) return rows;
  const dates = rows.map((r) => r.date).sort();
  const [expRes, incRes] = await Promise.all([
    supabase
      .from("expenses")
      .select("date, amount, import_fingerprint")
      .eq("user_id", userId)
      .gte("date", dates[0])
      .lte("date", dates[dates.length - 1]),
    supabase
      .from("income")
      .select("date, amount, import_fingerprint")
      .eq("user_id", userId)
      .gte("date", dates[0])
      .lte("date", dates[dates.length - 1]),
  ]);
  if (expRes.error || incRes.error) {
    throw new Error("Couldn't check your existing transactions for duplicates. Please try again.");
  }

  const fingerprints = new Set<string>();
  const manual = new Map<string, number>();
  const add = (type: TxnType, list: any[]) => {
    for (const r of list) {
      if (r.import_fingerprint) fingerprints.add(r.import_fingerprint);
      else {
        const key = `${type}|${String(r.date).slice(0, 10)}|${Number(r.amount).toFixed(2)}`;
        manual.set(key, (manual.get(key) ?? 0) + 1);
      }
    }
  };
  add("expense", expRes.data ?? []);
  add("income", incRes.data ?? []);

  const numbered = assignOccurrences(rows);
  return rows.map((row, i) => {
    if (fingerprints.has(numbered[i].fingerprint)) {
      return { ...row, status: "already_imported" as const, selected: false };
    }
    const key = `${row.type}|${row.date}|${row.amount.toFixed(2)}`;
    const left = manual.get(key) ?? 0;
    if (left > 0) {
      manual.set(key, left - 1);
      return { ...row, status: "possible_duplicate" as const, selected: false };
    }
    return { ...row, status: "new" as const };
  });
}

export interface ImportProgress {
  done: number;
  total: number;
}

export interface ImportSummary {
  importId: string | null;
  imported: number;
  duplicates: number;
  failed: number;
  results: Map<string, { status: "imported" | "duplicate" | "failed"; error?: string }>;
}

/**
 * Sends the selected rows to the import RPC in chunks. Occurrence numbers are
 * computed over the WHOLE file (not per chunk) so duplicate keys are stable.
 * A failing chunk marks its rows failed and the import continues.
 */
export async function importRows(
  source: ImportSource,
  fileName: string | null,
  fileHash: string | null,
  allRows: ReviewRow[],
  onProgress?: (p: ImportProgress) => void
): Promise<ImportSummary> {
  const numbered = assignOccurrences(allRows);
  const selected = numbered.filter((r) => r.selected);
  const summary: ImportSummary = { importId: null, imported: 0, duplicates: 0, failed: 0, results: new Map() };

  for (let i = 0; i < selected.length; i += CHUNK_SIZE) {
    const chunk = selected.slice(i, i + CHUNK_SIZE);
    const payload = chunk.map((r) => ({
      row_key: r.rowKey,
      type: r.type,
      amount: r.amount,
      date: r.date,
      description: r.description,
      merchant: r.merchant,
      external_ref: r.externalRef,
      payment_method: r.paymentMethod,
      occurrence: r.occurrence,
      category_name: r.type === "expense" ? r.category || null : null,
      income_category_id: r.type === "income" ? r.incomeCategoryId : null,
    }));

    const { data, error } = await supabase.rpc("import_transactions", {
      p_import_id: summary.importId,
      p_source: source,
      p_file_name: fileName,
      p_file_hash: fileHash,
      p_rows: payload,
    });

    if (error || !data) {
      for (const r of chunk) {
        summary.results.set(r.rowKey, { status: "failed", error: error?.message || "Request failed" });
      }
      summary.failed += chunk.length;
    } else {
      summary.importId = data.import_id;
      summary.imported += data.imported;
      summary.duplicates += data.duplicates;
      summary.failed += data.failed;
      for (const res of data.results as { row_key: string; status: "imported" | "duplicate" | "failed"; error?: string }[]) {
        summary.results.set(res.row_key, { status: res.status, error: res.error });
      }
    }
    onProgress?.({ done: Math.min(i + CHUNK_SIZE, selected.length), total: selected.length });
  }
  return summary;
}

export async function listImports(): Promise<ImportHistoryEntry[]> {
  const { data, error } = await supabase
    .from("transaction_imports")
    .select("id, source, file_name, status, total_rows, imported_count, duplicate_count, failed_count, created_at")
    .order("created_at", { ascending: false })
    .limit(20);
  if (error) throw new Error("Could not load import history.");
  return (data ?? []) as ImportHistoryEntry[];
}

export async function undoImport(importId: string): Promise<{ expenses_removed: number; income_removed: number }> {
  const { data, error } = await supabase.rpc("undo_transaction_import", { p_import_id: importId });
  if (error) throw new Error(error.message);
  return data;
}

export const SOURCE_LABELS: Record<ImportSource, string> = {
  google_pay_statement: "Google Pay statement (PDF)",
  google_takeout: "Google Takeout (Google Pay activity)",
  bank_statement: "Bank statement",
  upi_sms: "UPI SMS / notification",
};
