import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  FileUp,
  Loader2,
  ShieldCheck,
  Info,
  CheckCircle2,
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  RotateCcw,
  X,
  History,
} from "lucide-react";
import { supabase } from "../lib/supabase";
import Button from "../components/common/Button";
import { useCurrency } from "../contexts/CurrencyContext";
import { matchUserCategory } from "../services/import/categorizer";
import {
  ImportHistoryEntry,
  ParsedFile,
  ReviewRow,
  SOURCE_LABELS,
  classifyAgainstExisting,
  findPreviousImport,
  importRows,
  listImports,
  parseStatementFile,
  undoImport,
} from "../services/import/importService";

const PAGE_SIZE = 100;

const ImportStatement = () => {
  const { currency } = useCurrency();
  const fileInput = useRef<HTMLInputElement>(null);
  const [userId, setUserId] = useState<string | null>(null);
  const [expenseCategories, setExpenseCategories] = useState<string[]>([]);
  const [incomeCategories, setIncomeCategories] = useState<{ id: string; name: string }[]>([]);
  const [parsed, setParsed] = useState<ParsedFile | null>(null);
  const [rows, setRows] = useState<ReviewRow[]>([]);
  const [previousImport, setPreviousImport] = useState<ImportHistoryEntry | null>(null);
  const [phase, setPhase] = useState<"idle" | "parsing" | "review" | "importing" | "done">("idle");
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [history, setHistory] = useState<ImportHistoryEntry[]>([]);
  const [visible, setVisible] = useState(PAGE_SIZE);
  const [filter, setFilter] = useState<"all" | "selected" | "attention">("all");
  const [isDragging, setIsDragging] = useState(false);

  const fmt = (n: number) => `${currency.symbol}${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

  const loadHistory = () => listImports().then(setHistory).catch(() => setHistory([]));

  useEffect(() => {
    (async () => {
      const { data } = await supabase.auth.getUser();
      const uid = data.user?.id ?? null;
      setUserId(uid);
      if (!uid) return;
      const [exp, inc] = await Promise.all([
        supabase.from("expense_categories").select("name").eq("user_id", uid).order("name"),
        supabase.from("income_categories").select("id, name").order("name"),
      ]);
      setExpenseCategories((exp.data ?? []).map((c: any) => c.name));
      setIncomeCategories((inc.data ?? []) as { id: string; name: string }[]);
      loadHistory();
    })();
  }, []);

  const incomeCategoryFor = (suggested: string | null) => {
    if (incomeCategories.length === 0) return null;
    const byName = (needle: string) => incomeCategories.find((c) => c.name.toLowerCase().includes(needle));
    return (
      (suggested && byName(suggested.toLowerCase())) ||
      byName("other") ||
      null
    )?.id ?? null;
  };

  const reset = () => {
    setParsed(null);
    setRows([]);
    setPreviousImport(null);
    setPhase("idle");
    setProgress(null);
    setError(null);
    setVisible(PAGE_SIZE);
    if (fileInput.current) fileInput.current.value = "";
  };

  const handleFile = async (file: File) => {
    if (!userId) return;
    reset();
    setNotice(null);
    setPhase("parsing");
    try {
      const result = await parseStatementFile(file);
      const initial: ReviewRow[] = result.candidates.map((c) => ({
        ...c,
        selected: !c.excludedReason && c.issues.length === 0,
        category: c.type === "expense" && c.suggestedCategory ? matchUserCategory(c.suggestedCategory, expenseCategories) : "",
        incomeCategoryId: c.type === "income" ? incomeCategoryFor(c.suggestedCategory) : null,
        status: "new",
      }));
      const [classified, prev] = await Promise.all([
        classifyAgainstExisting(userId, initial),
        findPreviousImport(result.fileHash),
      ]);
      setParsed(result);
      setRows(classified.map((r) => (r.excludedReason ? { ...r, selected: false } : r)));
      setPreviousImport(prev);
      setPhase("review");
    } catch (err: any) {
      setError(err.message || "That file couldn't be read.");
      setPhase("idle");
    }
  };

  const update = (key: string, patch: Partial<ReviewRow>) =>
    setRows((prev) => prev.map((r) => (r.rowKey === key ? { ...r, ...patch } : r)));

  // Imported/duplicate rows are final; failed rows stay editable so they can be retried
  const selectable = (r: ReviewRow) => !r.excludedReason && r.result !== "imported" && r.result !== "duplicate";
  const selectedRows = rows.filter((r) => r.selected && selectable(r));
  const totals = useMemo(() => {
    const t = { debit: 0, credit: 0, debitCount: 0, creditCount: 0 };
    for (const r of selectedRows) {
      if (r.type === "expense") {
        t.debit += r.amount;
        t.debitCount++;
      } else {
        t.credit += r.amount;
        t.creditCount++;
      }
    }
    return t;
  }, [selectedRows]);
  const counts = {
    already: rows.filter((r) => r.status === "already_imported").length,
    possible: rows.filter((r) => r.status === "possible_duplicate").length,
    excluded: rows.filter((r) => r.excludedReason).length,
    issues: rows.filter((r) => r.issues.length > 0).length,
  };

  const shown = rows.filter((r) =>
    filter === "selected" ? r.selected : filter === "attention" ? r.issues.length > 0 || r.status !== "new" || !!r.excludedReason : true
  );

  const runImport = async () => {
    if (!parsed || selectedRows.length === 0) return;
    setPhase("importing");
    setError(null);
    setProgress({ done: 0, total: selectedRows.length });
    try {
      const summary = await importRows(parsed.source, parsed.fileName, parsed.fileHash, rows, setProgress);
      setRows((prev) =>
        prev.map((r) => {
          const res = summary.results.get(r.rowKey);
          return res ? { ...r, result: res.status, error: res.error, selected: res.status === "failed" } : r;
        })
      );
      setNotice(
        `Imported ${summary.imported} transaction${summary.imported === 1 ? "" : "s"}` +
          (summary.duplicates ? `, skipped ${summary.duplicates} already in your account` : "") +
          (summary.failed ? `, ${summary.failed} failed (still selected — fix and retry)` : "") +
          "."
      );
      setPhase(summary.failed > 0 ? "review" : "done");
      loadHistory();
    } catch (err: any) {
      setError(err.message || "Import failed.");
      setPhase("review");
    } finally {
      setProgress(null);
    }
  };

  const handleUndo = async (entry: ImportHistoryEntry) => {
    if (!window.confirm(`Remove all ${entry.imported_count} transactions added by this import?`)) return;
    try {
      const res = await undoImport(entry.id);
      setNotice(`Removed ${res.expenses_removed} expense(s) and ${res.income_removed} income entr${res.income_removed === 1 ? "y" : "ies"}.`);
      loadHistory();
    } catch (err: any) {
      setError(err.message);
    }
  };

  return (
    <div className="container mx-auto px-4 py-8 max-w-5xl">
      <div className="flex items-center gap-3 mb-2">
        <div className="w-11 h-11 rounded-2xl accent-gradient flex items-center justify-center shadow-md shadow-yellow/25">
          <FileUp className="w-5 h-5 text-ink" />
        </div>
        <div>
          <h1 className="text-3xl font-bold">Import transactions</h1>
          <p className="text-neutral-600 text-sm">Google Pay statements, Google Takeout and bank statements.</p>
        </div>
      </div>

      <div className="glass-inset my-6 p-4 text-sm text-neutral-600 space-y-2">
        <p className="flex items-start gap-2">
          <Info className="w-4 h-4 mt-0.5 text-sky-600 flex-shrink-0" />
          <span>
            Google Pay doesn't offer an API for your personal transaction history, so Expenso imports the exports Google
            and your bank give you:
          </span>
        </p>
        <ul className="list-disc pl-10 space-y-1">
          <li>
            <strong>Google Pay statement (PDF)</strong> — Google Pay app → Profile → Transaction history → ⋮ → <em>Get statement</em>.
          </li>
          <li>
            <strong>Google Takeout</strong> — takeout.google.com → My Activity (include Google Pay) → upload <em>My Activity.html</em> or the JSON file.
          </li>
          <li>
            <strong>Bank statement</strong> — CSV or Excel download from your bank's net banking (covers every UPI app).
          </li>
        </ul>
        <p className="flex items-start gap-2 pt-1">
          <ShieldCheck className="w-4 h-4 mt-0.5 text-emerald-600 flex-shrink-0" />
          <span>
            Your file is read on this device. Only the transactions you tick are saved — amount, date, description,
            merchant, reference ID and payment method. Expenso never asks for your Google Pay password, UPI PIN or OTP.
          </span>
        </p>
        <p className="text-xs text-neutral-500 pl-6">
          Have SMS alerts instead? Use <Link to="/upi-sync" className="underline hover:text-ink">UPI Sync</Link>.
        </p>
      </div>

      {error && (
        <div className="glass-inset p-3 px-4 mb-4 text-sm text-red-600 flex items-start justify-between gap-3">
          <span className="flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 mt-0.5 flex-shrink-0" /> {error}
          </span>
          <button onClick={() => setError(null)} aria-label="Dismiss" className="text-neutral-500 hover:text-ink">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
      {notice && (
        <div className="glass-inset p-3 px-4 mb-4 text-sm text-emerald-600 flex items-start justify-between gap-3">
          <span className="flex items-start gap-2">
            <CheckCircle2 className="w-4 h-4 mt-0.5 flex-shrink-0" /> {notice}
          </span>
          <button onClick={() => setNotice(null)} aria-label="Dismiss" className="text-neutral-500 hover:text-ink">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {(phase === "idle" || phase === "parsing" || phase === "done") && (
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setIsDragging(false);
            const f = e.dataTransfer.files?.[0];
            if (f) handleFile(f);
          }}
          className={`glass-card p-8 mb-6 text-center border-2 border-dashed transition-colors ${
            isDragging ? "border-yellow/60 bg-black/[0.035]" : "border-black/10"
          }`}
        >
          {phase === "parsing" ? (
            <p className="text-neutral-600 flex items-center justify-center gap-2">
              <Loader2 className="w-5 h-5 animate-spin" /> Reading your statement…
            </p>
          ) : (
            <>
              <FileUp className="w-10 h-10 mx-auto text-neutral-500 mb-3" />
              <p className="text-ink font-semibold">Drop a statement here or choose a file</p>
              <p className="text-xs text-neutral-500 mt-1 mb-4">PDF, CSV, XLSX, XLS, HTML or JSON · up to 10 MB</p>
              <input
                ref={fileInput}
                type="file"
                accept=".pdf,.csv,.xlsx,.xls,.html,.htm,.json"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) handleFile(f);
                }}
              />
              <Button variant="primary" onClick={() => fileInput.current?.click()} disabled={!userId}>
                Choose file
              </Button>
            </>
          )}
        </div>
      )}

      {parsed && (phase === "review" || phase === "importing") && (
        <div className="glass-card p-4 sm:p-6 mb-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
            <div className="min-w-0">
              <h2 className="text-lg font-semibold truncate">{parsed.fileName}</h2>
              <p className="text-xs text-neutral-500">
                {SOURCE_LABELS[parsed.source]} · {rows.length} transaction{rows.length === 1 ? "" : "s"} found
                {parsed.skipped.length > 0 && ` · ${parsed.skipped.length} line(s) couldn't be read`}
              </p>
            </div>
            <Button variant="outline" size="sm" onClick={reset} disabled={phase === "importing"}>
              Choose another file
            </Button>
          </div>

          {parsed.warnings.map((w) => (
            <p key={w} className="text-sm text-yellow-600 mb-2 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 mt-0.5 flex-shrink-0" /> {w}
            </p>
          ))}
          {previousImport && (
            <p className="text-sm text-yellow-600 mb-2 flex items-start gap-2">
              <History className="w-4 h-4 mt-0.5 flex-shrink-0" />
              You imported this exact file on {new Date(previousImport.created_at).toLocaleDateString()}. Transactions
              already in your account are skipped automatically.
            </p>
          )}

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mb-4 text-xs">
            <div className="glass-inset p-2.5">
              <p className="text-neutral-500">Expenses selected</p>
              <p className="text-ink font-bold text-sm">{totals.debitCount} · {fmt(totals.debit)}</p>
            </div>
            <div className="glass-inset p-2.5">
              <p className="text-neutral-500">Income selected</p>
              <p className="text-emerald-600 font-bold text-sm">{totals.creditCount} · {fmt(totals.credit)}</p>
            </div>
            <div className="glass-inset p-2.5">
              <p className="text-neutral-500">Already imported</p>
              <p className="text-ink font-bold text-sm">{counts.already}</p>
            </div>
            <div className="glass-inset p-2.5">
              <p className="text-neutral-500">Need a look</p>
              <p className="text-yellow-600 font-bold text-sm">{counts.possible + counts.issues}</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 mb-3 text-xs">
            {(["all", "selected", "attention"] as const).map((f) => (
              <button
                key={f}
                onClick={() => setFilter(f)}
                className={`px-3 py-1 rounded-full border ${
                  filter === f ? "bg-black/[0.07] border-black/10 text-ink" : "border-black/[0.06] text-neutral-600 hover:bg-black/[0.04]"
                }`}
              >
                {f === "all" ? "All" : f === "selected" ? "Selected" : "Needs attention"}
              </button>
            ))}
            <span className="flex-1" />
            <button
              className="text-neutral-600 hover:text-ink underline"
              onClick={() => setRows((p) => p.map((r) => (selectable(r) && r.status === "new" ? { ...r, selected: true } : r)))}
            >
              Select all new
            </button>
            <button className="text-neutral-600 hover:text-ink underline" onClick={() => setRows((p) => p.map((r) => ({ ...r, selected: false })))}>
              Select none
            </button>
          </div>

          <div className="space-y-2">
            {shown.slice(0, visible).map((r) => (
              <div
                key={r.rowKey}
                className={`glass-inset p-3 flex items-start gap-3 ${r.excludedReason || r.result === "imported" ? "opacity-60" : ""}`}
              >
                <input
                  type="checkbox"
                  checked={r.selected}
                  disabled={!selectable(r) || phase === "importing"}
                  onChange={() => update(r.rowKey, { selected: !r.selected })}
                  className="mt-2 w-4 h-4 accent-amber-400 flex-shrink-0"
                  aria-label="Include this transaction"
                />
                <button
                  type="button"
                  disabled={!selectable(r) || phase === "importing"}
                  onClick={() =>
                    update(r.rowKey, {
                      type: r.type === "expense" ? "income" : "expense",
                      category: "",
                      incomeCategoryId: r.type === "expense" ? incomeCategoryFor(null) : null,
                      issues: r.issues.filter((i) => !i.startsWith("Couldn't tell")),
                    })
                  }
                  title="Switch between expense and income"
                  className={`w-8 h-8 rounded-full flex items-center justify-center flex-shrink-0 mt-0.5 ${
                    r.type === "expense" ? "bg-red-500/15 text-red-600" : "bg-emerald-500/15 text-emerald-600"
                  }`}
                >
                  {r.type === "expense" ? <ArrowUpRight className="w-4 h-4" /> : <ArrowDownLeft className="w-4 h-4" />}
                </button>
                <div className="flex-1 min-w-0 space-y-1.5">
                  <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                    <input
                      value={r.description}
                      onChange={(e) => update(r.rowKey, { description: e.target.value })}
                      disabled={!selectable(r) || phase === "importing"}
                      className="flex-1 min-w-0 px-2 py-1 text-sm"
                      maxLength={200}
                    />
                    <span className={`text-sm font-bold whitespace-nowrap ${r.type === "expense" ? "text-red-600" : "text-emerald-600"}`}>
                      {r.type === "expense" ? "−" : "+"}
                      {fmt(r.amount)}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-neutral-500">
                    <span>
                      {new Date(`${r.date}T00:00:00`).toLocaleDateString()}
                      {r.time ? ` ${r.time}` : ""}
                    </span>
                    {r.paymentMethod && <span>· {r.paymentMethod}</span>}
                    {r.externalRef && <span>· Ref {r.externalRef}</span>}
                    {r.type === "expense" ? (
                      <select
                        value={r.category}
                        onChange={(e) => update(r.rowKey, { category: e.target.value })}
                        disabled={!selectable(r) || phase === "importing"}
                        className="px-2 py-0.5 text-xs"
                      >
                        <option value="">Uncategorized</option>
                        {[...new Set([...expenseCategories, ...(r.suggestedCategory ? [matchUserCategory(r.suggestedCategory, expenseCategories)] : []), ...(r.category ? [r.category] : [])])].map((c) => (
                          <option key={c} value={c}>
                            {c}
                            {!expenseCategories.includes(c) ? " (new)" : ""}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <select
                        value={r.incomeCategoryId ?? ""}
                        onChange={(e) => update(r.rowKey, { incomeCategoryId: e.target.value || null })}
                        disabled={!selectable(r) || phase === "importing"}
                        className="px-2 py-0.5 text-xs"
                      >
                        <option value="">No category</option>
                        {incomeCategories.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-1.5 text-[11px]">
                    {r.status === "already_imported" && (
                      <span className="px-2 py-0.5 rounded-full bg-black/[0.04] text-neutral-600">Already imported</span>
                    )}
                    {r.status === "possible_duplicate" && (
                      <span className="px-2 py-0.5 rounded-full bg-amber-500/15 text-yellow-600">
                        Possible duplicate of an entry you added manually
                      </span>
                    )}
                    {r.excludedReason && (
                      <span className="px-2 py-0.5 rounded-full bg-black/[0.04] text-neutral-600">Not imported: {r.excludedReason}</span>
                    )}
                    {r.issues.map((i) => (
                      <span key={i} className="px-2 py-0.5 rounded-full bg-amber-500/15 text-yellow-600">
                        {i}
                      </span>
                    ))}
                    {r.result === "imported" && <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-600">Imported</span>}
                    {r.result === "duplicate" && <span className="px-2 py-0.5 rounded-full bg-black/[0.04] text-neutral-600">Skipped — already in your account</span>}
                    {r.result === "failed" && (
                      <span className="px-2 py-0.5 rounded-full bg-red-500/15 text-red-600">Failed: {r.error}</span>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
          {shown.length > visible && (
            <div className="text-center mt-3">
              <Button variant="outline" size="sm" onClick={() => setVisible((v) => v + PAGE_SIZE)}>
                Show {Math.min(PAGE_SIZE, shown.length - visible)} more
              </Button>
            </div>
          )}

          <div className="sticky bottom-0 mt-4 pt-3 pb-1 bg-white backdrop-blur flex flex-col sm:flex-row items-center justify-between gap-3">
            <p className="text-xs text-neutral-500">
              {selectedRows.length} selected · imported rows can be edited later on the Expenses and Income pages
            </p>
            <Button variant="primary" onClick={runImport} disabled={phase === "importing" || selectedRows.length === 0}>
              {phase === "importing" ? (
                <>
                  <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                  Importing {progress ? `${progress.done}/${progress.total}` : ""}
                </>
              ) : (
                `Import ${selectedRows.length} transaction${selectedRows.length === 1 ? "" : "s"}`
              )}
            </Button>
          </div>
        </div>
      )}

      {history.length > 0 && (
        <div className="glass-card p-4 sm:p-6">
          <h2 className="text-lg font-semibold mb-3 flex items-center gap-2">
            <History className="w-5 h-5" /> Import history
          </h2>
          <div className="space-y-2">
            {history.map((h) => (
              <div key={h.id} className="glass-inset p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-sm text-ink truncate">{h.file_name || SOURCE_LABELS[h.source]}</p>
                  <p className="text-xs text-neutral-500">
                    {new Date(h.created_at).toLocaleString()} · {SOURCE_LABELS[h.source]} · {h.imported_count} imported
                    {h.duplicate_count ? ` · ${h.duplicate_count} duplicates skipped` : ""}
                    {h.failed_count ? ` · ${h.failed_count} failed` : ""}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <span
                    className={`text-[11px] px-2 py-0.5 rounded-full capitalize ${
                      h.status === "completed"
                        ? "bg-emerald-500/15 text-emerald-600"
                        : h.status === "undone"
                        ? "bg-black/[0.04] text-neutral-500"
                        : "bg-amber-500/15 text-yellow-600"
                    }`}
                  >
                    {h.status}
                  </span>
                  {h.status !== "undone" && h.imported_count > 0 && (
                    <button onClick={() => handleUndo(h)} className="text-xs text-neutral-600 hover:text-red-600 flex items-center gap-1">
                      <RotateCcw className="w-3.5 h-3.5" /> Undo
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

export default ImportStatement;
