import { useState, useEffect, useRef, useCallback } from "react";
import { useSearchParams } from "react-router-dom";
import { supabase } from "../lib/supabase";
import { useCurrency } from "../contexts/CurrencyContext";
import {
  Zap,
  ClipboardPaste,
  CheckCircle2,
  ArrowDownLeft,
  ArrowUpRight,
  Trash2,
  Loader2,
  Smartphone,
  Info,
  ChevronDown,
} from "lucide-react";
const upilogo = "/upi.png";
import Button from "../components/common/Button";
import { ParsedUpiMessage, parseUpiMessage, splitMessages } from "../utils/upiMessage";
import { importRows, ReviewRow } from "../services/import/importService";
import { matchUserCategory, suggestCategory } from "../services/import/categorizer";

interface ParsedTxn extends ParsedUpiMessage {
  id: string; // local id
  selected: boolean;
  status: "pending" | "imported" | "duplicate" | "error";
}

const UPI_CATEGORY_NAME = "UPI";
const SEEN_REFS_KEY = "expenso_upi_seen_refs";
const AUTO_CAPTURE_KEY = "expenso_upi_auto_capture";

/* ---------- component ---------- */

const UpiSync = () => {
  const { currency } = useCurrency();
  const [pasteText, setPasteText] = useState("");
  const [txns, setTxns] = useState<ParsedTxn[]>([]);
  const [importing, setImporting] = useState(false);
  const [message, setMessage] = useState<{ kind: "ok" | "warn"; text: string } | null>(null);
  const [autoCapture, setAutoCapture] = useState(
    () => localStorage.getItem(AUTO_CAPTURE_KEY) === "1"
  );
  // Collapsible sections — collapsed state sticks across visits
  const [infoOpen, setInfoOpen] = useState(
    () => localStorage.getItem("expenso_upi_info_open") !== "0"
  );
  const [captureOpen, setCaptureOpen] = useState(
    () => localStorage.getItem("expenso_upi_capture_open") !== "0"
  );

  const toggleSection = (section: "info" | "capture") => {
    if (section === "info") {
      setInfoOpen((open) => {
        localStorage.setItem("expenso_upi_info_open", open ? "0" : "1");
        return !open;
      });
    } else {
      setCaptureOpen((open) => {
        localStorage.setItem("expenso_upi_capture_open", open ? "0" : "1");
        return !open;
      });
    }
  };
  const seenRefs = useRef<Set<string>>(
    new Set(JSON.parse(localStorage.getItem(SEEN_REFS_KEY) || "[]"))
  );
  const lastClipboard = useRef<string>("");
  const [searchParams, setSearchParams] = useSearchParams();

  const rememberRef = (ref: string) => {
    seenRefs.current.add(ref);
    localStorage.setItem(
      SEEN_REFS_KEY,
      JSON.stringify(Array.from(seenRefs.current).slice(-500))
    );
  };

  const addParsed = useCallback((raws: string[]): number => {
    const parsed: ParsedTxn[] = [];
    for (const raw of raws) {
      const p = parseUpiMessage(raw);
      if (!p) continue;
      if (p.ref && seenRefs.current.has(p.ref)) continue; // already imported earlier
      parsed.push({
        ...p,
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        selected: true,
        status: "pending",
      });
    }
    if (parsed.length > 0) {
      setTxns((prev) => {
        const existingRefs = new Set(prev.map((t) => t.ref).filter(Boolean));
        const existingRaw = new Set(prev.map((t) => t.raw));
        return [
          ...prev,
          ...parsed.filter(
            (t) => !existingRaw.has(t.raw) && (!t.ref || !existingRefs.has(t.ref))
          ),
        ];
      });
    }
    return parsed.length;
  }, []);

  const handleParse = () => {
    const found = addParsed(splitMessages(pasteText));
    setMessage(
      found > 0
        ? { kind: "ok", text: `Detected ${found} UPI transaction${found > 1 ? "s" : ""}. Review and import below.` }
        : { kind: "warn", text: "No UPI transactions found in that text. Paste the full SMS/notification, including the amount." }
    );
    if (found > 0) setPasteText("");
  };

  /* Web Share Target: on Android, sharing an SMS/notification to the installed
     app lands here as ?title=...&text=... — parse it immediately. If the share
     arrived while logged out, ProtectedRoute stashed it in localStorage. */
  useEffect(() => {
    let params: URLSearchParams = searchParams;
    let fromStorage = false;

    if (![params.get("title"), params.get("text"), params.get("url")].some(Boolean)) {
      const pending = localStorage.getItem("expenso_pending_share");
      if (!pending) return;
      params = new URLSearchParams(pending);
      fromStorage = true;
    }

    const sharedText = [params.get("title"), params.get("text"), params.get("url")]
      .filter(Boolean)
      .join("\n");

    if (fromStorage) {
      localStorage.removeItem("expenso_pending_share");
    } else {
      setSearchParams({}, { replace: true });
    }
    if (!sharedText.trim()) return;

    const found = addParsed(splitMessages(sharedText));
    setMessage(
      found > 0
        ? { kind: "ok", text: `Received ${found} UPI transaction${found > 1 ? "s" : ""} from share. Review and import below.` }
        : { kind: "warn", text: "The shared text didn't contain a recognizable UPI transaction." }
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams, addParsed]);

  /* Auto-capture: read clipboard whenever the tab regains focus */
  useEffect(() => {
    if (!autoCapture) return;

    const checkClipboard = async () => {
      try {
        const text = await navigator.clipboard.readText();
        if (!text || text === lastClipboard.current) return;
        lastClipboard.current = text;
        const found = addParsed(splitMessages(text));
        if (found > 0) {
          setMessage({
            kind: "ok",
            text: `Auto-captured ${found} UPI transaction${found > 1 ? "s" : ""} from your clipboard.`,
          });
        }
      } catch {
        // Clipboard permission denied or unavailable — ignore silently
      }
    };

    checkClipboard();
    window.addEventListener("focus", checkClipboard);
    return () => window.removeEventListener("focus", checkClipboard);
  }, [autoCapture, addParsed]);

  const toggleAutoCapture = () => {
    const next = !autoCapture;
    setAutoCapture(next);
    localStorage.setItem(AUTO_CAPTURE_KEY, next ? "1" : "0");
  };

  /** Pick an income category for UPI credits ("UPI" > "Other" > none) */
  const findIncomeCategory = async (): Promise<string | null> => {
    const { data: categories } = await supabase
      .from("income_categories")
      .select("id, name")
      .order("name");
    if (!categories || categories.length === 0) return null;

    const byName = (needle: string) =>
      categories.find((c) => c.name?.toLowerCase().includes(needle));
    return (byName("upi") ?? byName("other"))?.id ?? null;
  };

  const importSelected = async () => {
    const selected = txns.filter((t) => t.selected && t.status === "pending");
    if (selected.length === 0) {
      setMessage({ kind: "warn", text: "Nothing selected to import. Tick the transactions you want to add." });
      return;
    }

    setImporting(true);
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      setImporting(false);
      return;
    }

    const [{ data: cats }, incomeCategoryId] = await Promise.all([
      supabase.from("expense_categories").select("name").eq("user_id", user.id),
      findIncomeCategory(),
    ]);
    const userCategoryNames = (cats ?? []).map((c: any) => c.name as string);

    // Debits → expenses (auto-categorised, "UPI" when nothing matches); credits → income.
    // Duplicates are rejected by the database using the UPI reference / transaction details.
    const rows: ReviewRow[] = txns
      .filter((t) => t.status === "pending")
      .map((t) => ({
        rowKey: t.id,
        type: t.direction === "debit" ? "expense" : "income",
        amount: t.amount,
        date: t.date,
        time: null,
        description: t.merchant,
        merchant: t.merchant,
        externalRef: t.ref,
        paymentMethod: t.vpa ? `UPI (${t.vpa})` : "UPI",
        suggestedCategory: null,
        issues: [],
        excludedReason: null,
        raw: t.raw,
        selected: t.selected,
        category: matchUserCategory(suggestCategory("expense", t.merchant, t.vpa) ?? UPI_CATEGORY_NAME, userCategoryNames),
        incomeCategoryId,
        status: "new",
      }));

    try {
      const summary = await importRows("upi_sms", null, null, rows);
      setTxns((prev) =>
        prev.map((t) => {
          const res = summary.results.get(t.id);
          if (!res) return t;
          if (t.ref && res.status !== "failed") rememberRef(t.ref);
          return {
            ...t,
            status: res.status === "imported" ? "imported" : res.status === "duplicate" ? "duplicate" : "error",
          };
        })
      );
      const parts: string[] = [];
      if (summary.imported > 0) parts.push(`${summary.imported} transaction${summary.imported > 1 ? "s" : ""}`);
      if (summary.duplicates > 0) parts.push(`${summary.duplicates} duplicate${summary.duplicates > 1 ? "s" : ""} skipped`);
      if (summary.failed > 0) parts.push(`${summary.failed} failed`);
      setMessage({
        kind: summary.failed > 0 ? "warn" : "ok",
        text: parts.length > 0 ? `Imported: ${parts.join(", ")}.` : "Nothing imported.",
      });
    } catch (error) {
      console.error("Error importing UPI transactions:", error);
      setMessage({ kind: "warn", text: "Import failed. Please try again." });
    } finally {
      setImporting(false);
    }
  };

  const pendingSelectable = txns.filter((t) => t.status === "pending");

  return (
    <div className="container mx-auto px-4 py-8 max-w-4xl">
      <div className="flex items-center gap-3 mb-2">
        <img src={upilogo} alt="Expenso Logo" className="w-8 h-8 object-contain" />
        <div>
          <h1 className="text-3xl font-bold">UPI Sync</h1>
          <p className="text-neutral-600">
            Debits become expenses, credits become income — automatically.
          </p>
        </div>
      </div>

      {/* How it works (collapsible) */}
      <div className="glass-inset my-6 overflow-hidden">
        <button
          onClick={() => toggleSection("info")}
          className="w-full flex items-center justify-between gap-3 p-4 text-left hover:bg-black/[0.035] transition-colors"
        >
          <span className="flex items-center gap-3 text-sm font-semibold text-ink">
            <Info className="w-5 h-5 flex-shrink-0 text-sky-600" />
            How UPI capture works
          </span>
          <ChevronDown
            className={`w-4 h-4 text-slate-400 flex-shrink-0 transition-transform ${
              infoOpen ? "rotate-180" : ""
            }`}
          />
        </button>
        {infoOpen && (
          <p className="px-4 pb-4 pl-12 text-sm text-neutral-600">
            Phones don't let websites read the SMS inbox, so Expenso captures
            UPI payments three ways: on Android, open the payment
            SMS/notification and <strong>Share → Expenso</strong> (works once
            the app is installed); <strong>paste</strong> any number of messages
            below; or turn on <strong>auto-capture</strong> — copy a payment
            message and it's picked up the moment you return to this app.
            Debited amounts are added to your <strong>expenses</strong> (with
            budgets updated), credited amounts to your <strong>income</strong> —
            so your balance always adds up. Works with GPay, PhonePe, Paytm and
            bank SMS formats; duplicates are detected by UPI reference number.
          </p>
        )}
      </div>

      {/* Auto-capture toggle (collapsible; switch stays reachable in the header) */}
      <div className="glass-card mb-6 overflow-hidden">
        <div className="flex items-center justify-between gap-3 p-4 sm:p-5">
          <button
            onClick={() => toggleSection("capture")}
            className="flex items-center gap-3 text-left flex-1 min-w-0"
          >
            <Smartphone className="w-6 h-6 text-neutral-700 flex-shrink-0" />
            <span className="text-base sm:text-lg font-semibold text-ink truncate">
              Auto-capture from clipboard
            </span>
            <ChevronDown
              className={`w-4 h-4 text-slate-400 flex-shrink-0 transition-transform ${
                captureOpen ? "rotate-180" : ""
              }`}
            />
          </button>
          <button
            onClick={toggleAutoCapture}
            role="switch"
            aria-checked={autoCapture}
            className={`relative w-14 h-8 rounded-full transition-colors flex-shrink-0 border ${
              autoCapture
                ? "bg-gradient-to-br from-yellow to-amber-400 border-amber-300 shadow-md shadow-amber-400/40"
                : "bg-black/[0.035] border-black/10"
            }`}
          >
            <span
              className={`absolute top-1 w-6 h-6 rounded-full bg-white shadow transition-all ${
                autoCapture ? "left-7" : "left-1"
              }`}
            />
          </button>
        </div>
        {captureOpen && (
          <p className="px-4 sm:px-5 pb-4 sm:pb-5 pl-[52px] sm:pl-[56px] -mt-2 text-sm text-neutral-600">
            While this page is open, copied UPI messages are detected
            automatically — {autoCapture ? "currently on." : "currently off."}
          </p>
        )}
      </div>

      {/* Paste area */}
      <div className="glass-card p-6 mb-6">
        <h2 className="text-lg font-semibold mb-3 flex items-center gap-2">
          <ClipboardPaste className="w-5 h-5" />
          Paste UPI messages
        </h2>
        <textarea
          value={pasteText}
          onChange={(e) => setPasteText(e.target.value)}
          rows={5}
          className="w-full px-4 py-3 text-sm font-mono"
          placeholder={`Rs.249.00 debited from A/c XX1234 on ${new Date().toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "2-digit" })} to VPA swiggy@ybl (UPI Ref No 518812345678)\n\nYou paid ₹120 to Ramesh Tea Stall via Google Pay. UPI transaction ID: 519987654321`}
        />
        <div className="mt-3 flex justify-end">
          <Button
            onClick={handleParse}
            variant="primary"
            disabled={!pasteText.trim()}
          >
            <Zap className="w-4 h-4 mr-2" />
            Detect transactions
          </Button>
        </div>
      </div>

      {message && (
        <div
          className={`glass-inset p-3 px-4 mb-6 text-sm ${
            message.kind === "ok" ? "text-emerald-600" : "text-amber-700"
          }`}
        >
          {message.text}
        </div>
      )}

      {/* Parsed transactions */}
      {txns.length > 0 && (
        <div className="glass-card p-6">
          <div className="flex items-center justify-between mb-4 gap-3 flex-wrap">
            <h2 className="text-lg font-semibold">Detected transactions</h2>
            <div className="flex gap-2">
              <Button onClick={() => setTxns([])} variant="outline" size="sm">
                <Trash2 className="w-4 h-4 mr-1.5" />
                Clear
              </Button>
              <Button
                onClick={importSelected}
                variant="primary"
                size="sm"
                disabled={
                  importing ||
                  pendingSelectable.filter((t) => t.selected).length === 0
                }
              >
                {importing ? (
                  <Loader2 className="w-4 h-4 mr-1.5 animate-spin" />
                ) : (
                  <CheckCircle2 className="w-4 h-4 mr-1.5" />
                )}
                Import selected
              </Button>
            </div>
          </div>

          <div className="space-y-3">
            {txns.map((txn) => (
              <div
                key={txn.id}
                className={`glass-inset p-4 flex items-start gap-3 ${
                  txn.status === "imported" ? "opacity-60" : ""
                }`}
              >
                {txn.status === "pending" ? (
                  <input
                    type="checkbox"
                    checked={txn.selected}
                    onChange={() =>
                      setTxns((prev) =>
                        prev.map((t) =>
                          t.id === txn.id ? { ...t, selected: !t.selected } : t,
                        ),
                      )
                    }
                    className="mt-1.5 w-4 h-4 accent-amber-400"
                  />
                ) : (
                  <span className="w-4" />
                )}

                <div
                  className={`w-9 h-9 rounded-full flex items-center justify-center flex-shrink-0 ${
                    txn.direction === "debit"
                      ? "bg-red-500/15 text-red-600"
                      : "bg-emerald-500/15 text-emerald-600"
                  }`}
                >
                  {txn.direction === "debit" ? (
                    <ArrowUpRight className="w-4 h-4" />
                  ) : (
                    <ArrowDownLeft className="w-4 h-4" />
                  )}
                </div>

                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <p className="font-semibold capitalize truncate">
                      {txn.merchant}
                    </p>
                    <p
                      className={`font-bold ${
                        txn.direction === "debit"
                          ? "text-red-600"
                          : "text-emerald-600"
                      }`}
                    >
                      {txn.direction === "debit" ? "−" : "+"}
                      {currency.symbol}
                      {txn.amount.toFixed(2)}
                    </p>
                  </div>
                  <p className="text-xs text-neutral-500 mt-0.5">
                    {new Date(`${txn.date}T00:00:00`).toLocaleDateString()}
                    {txn.vpa && <> · {txn.vpa}</>}
                    {txn.ref && <> · Ref {txn.ref}</>}
                  </p>
                  {txn.status === "imported" && (
                    <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-600 mt-1">
                      <CheckCircle2 className="w-3.5 h-3.5" />{" "}
                      {txn.direction === "debit"
                        ? "Added to expenses"
                        : "Added to income"}
                    </span>
                  )}
                  {txn.status === "duplicate" && (
                    <span className="text-xs font-medium text-amber-700 mt-1 inline-block">
                      Skipped — already tracked
                    </span>
                  )}
                  {txn.status === "error" && (
                    <span className="text-xs font-medium text-red-600 mt-1 inline-block">
                      Failed to import — try again
                    </span>
                  )}
                  {txn.direction === "credit" && txn.status === "pending" && (
                    <span className="text-xs text-neutral-500 mt-1 inline-block">
                      Credit — will be added to income
                    </span>
                  )}
                  {!txn.dateFound && txn.status === "pending" && (
                    <span className="text-xs text-yellow-600 mt-1 block">
                      No date in this message — today's date will be used
                    </span>
                  )}
                </div>

                <button
                  onClick={() =>
                    setTxns((prev) => prev.filter((t) => t.id !== txn.id))
                  }
                  className="text-neutral-500 hover:text-red-600 transition-colors"
                  aria-label="Remove"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

export default UpiSync;
