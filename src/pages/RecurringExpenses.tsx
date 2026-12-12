import { useEffect, useState } from "react";
import { Repeat, Plus, Loader2, Edit3, Trash2, Pause, Play, X, AlertCircle, CalendarClock } from "lucide-react";
import { supabase } from "../lib/supabase";
import Button from "../components/common/Button";
import { useCurrency } from "../contexts/CurrencyContext";
import { todayLocalStr } from "../utils/dateUtils";
import {
  Frequency,
  RecurringExpense,
  RecurringInput,
  TRANSACTIONS_CHANGED_EVENT,
  deleteRecurringExpense,
  describeSchedule,
  listRecurringExpenses,
  monthlyEquivalent,
  saveRecurringExpense,
  upcomingDates,
} from "../services/recurringExpenseService";

interface FormState {
  id: string | null;
  description: string;
  amount: string;
  categoryId: string;
  frequency: Frequency;
  intervalCount: string;
  startDate: string;
  endDate: string;
  isActive: boolean;
  backfill: boolean;
}

const emptyForm = (): FormState => ({
  id: null,
  description: "",
  amount: "",
  categoryId: "",
  frequency: "monthly",
  intervalCount: "1",
  startDate: todayLocalStr(),
  endDate: "",
  isActive: true,
  backfill: false,
});

const fmtDate = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

const RecurringExpenses = () => {
  const { currency } = useCurrency();
  const money = (n: number) => `${currency.symbol}${n.toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
  const [rules, setRules] = useState<RecurringExpense[]>([]);
  const [categories, setCategories] = useState<{ id: string; name: string }[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [form, setForm] = useState<FormState | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<RecurringExpense | null>(null);

  const load = async () => {
    setLoadError(null);
    try {
      const { data: auth } = await supabase.auth.getUser();
      const [list, cats] = await Promise.all([
        listRecurringExpenses(),
        auth.user
          ? supabase.from("expense_categories").select("id, name").eq("user_id", auth.user.id).order("name")
          : Promise.resolve({ data: [] as { id: string; name: string }[] }),
      ]);
      setRules(list);
      setCategories((cats.data ?? []) as { id: string; name: string }[]);
    } catch (err: any) {
      setLoadError(err.message || "Could not load recurring expenses.");
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const today = todayLocalStr();
  const active = rules.filter((r) => r.is_active && r.next_due_date);
  const monthlyTotal = active.reduce((s, r) => s + monthlyEquivalent(r.amount, r.frequency, r.interval_count), 0);

  const formError = (() => {
    if (!form) return null;
    if (!form.description.trim()) return "Add a description.";
    if (!/^\d+(\.\d{1,2})?$/.test(form.amount.trim()) || parseFloat(form.amount) <= 0)
      return "Enter an amount greater than zero (at most 2 decimals).";
    const n = Number(form.intervalCount);
    if (!Number.isInteger(n) || n < 1 || n > 365) return "Repeat interval must be a whole number from 1 to 365.";
    if (!form.startDate) return "Choose a start date.";
    if (form.endDate && form.endDate < form.startDate) return "End date must be on or after the start date.";
    return null;
  })();

  const preview = form && !formError
    ? upcomingDates(
        { startDate: form.startDate, endDate: form.endDate || null, frequency: form.frequency, intervalCount: Number(form.intervalCount) },
        form.backfill && !form.id ? form.startDate : today,
        3
      )
    : [];

  const openEdit = (r: RecurringExpense) =>
    setForm({
      id: r.id,
      description: r.description,
      amount: r.amount.toFixed(2),
      categoryId: r.category_id ?? "",
      frequency: r.frequency,
      intervalCount: String(r.interval_count),
      startDate: r.start_date,
      endDate: r.end_date ?? "",
      isActive: r.is_active,
      backfill: false,
    });

  const toInput = (f: FormState): RecurringInput => ({
    description: f.description.trim(),
    amount: Math.round(parseFloat(f.amount) * 100) / 100,
    categoryId: f.categoryId || null,
    frequency: f.frequency,
    intervalCount: Number(f.intervalCount),
    startDate: f.startDate,
    endDate: f.endDate || null,
    isActive: f.isActive,
    backfill: f.backfill,
  });

  const run = async (action: () => Promise<unknown>, success: string) => {
    setBusy(true);
    setMessage(null);
    try {
      await action();
      setMessage({ kind: "ok", text: success });
      window.dispatchEvent(new Event(TRANSACTIONS_CHANGED_EVENT));
      await load();
      return true;
    } catch (err: any) {
      setMessage({ kind: "error", text: err.message || "Something went wrong." });
      return false;
    } finally {
      setBusy(false);
    }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form || formError || busy) return;
    const ok = await run(
      () => saveRecurringExpense(form.id, toInput(form)),
      form.id ? "Recurring expense updated." : "Recurring expense created. Due dates are added to your expenses automatically."
    );
    if (ok) setForm(null);
  };

  const togglePause = (r: RecurringExpense) =>
    run(
      () =>
        saveRecurringExpense(r.id, {
          description: r.description,
          amount: r.amount,
          categoryId: r.category_id,
          frequency: r.frequency,
          intervalCount: r.interval_count,
          startDate: r.start_date,
          endDate: r.end_date,
          isActive: !r.is_active,
        }),
      r.is_active ? `Paused "${r.description}".` : `Resumed "${r.description}" from today.`
    );

  return (
    <div className="container mx-auto px-4 py-8 max-w-5xl">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-2xl accent-gradient flex items-center justify-center shadow-md shadow-yellow/25">
            <Repeat className="w-5 h-5 text-ink" />
          </div>
          <div>
            <h1 className="text-3xl font-bold">Recurring expenses</h1>
            <p className="text-neutral-600 text-sm">Rent, subscriptions and bills that are added to your expenses on schedule.</p>
          </div>
        </div>
        <Button variant="primary" onClick={() => setForm(emptyForm())}>
          <Plus className="w-4 h-4 mr-2" /> New recurring expense
        </Button>
      </div>

      {message && (
        <div className={`glass-inset p-3 px-4 mb-6 text-sm flex items-start justify-between gap-3 ${message.kind === "ok" ? "text-emerald-600" : "text-red-600"}`}>
          <span>{message.text}</span>
          <button onClick={() => setMessage(null)} className="text-neutral-500 hover:text-ink" aria-label="Dismiss">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      <div className="grid grid-cols-2 gap-4 mb-6">
        <div className="glass-card p-4">
          <p className="text-xs text-neutral-500">Active schedules</p>
          <p className="text-xl font-bold text-ink mt-1">{active.length}</p>
        </div>
        <div className="glass-card p-4">
          <p className="text-xs text-neutral-500">Approx. per month</p>
          <p className="text-xl font-bold text-ink mt-1">{money(Math.round(monthlyTotal * 100) / 100)}</p>
        </div>
      </div>

      {isLoading ? (
        <div className="glass-card p-10 flex items-center justify-center text-neutral-600 gap-2">
          <Loader2 className="w-5 h-5 animate-spin" /> Loading…
        </div>
      ) : loadError ? (
        <div className="glass-card p-6 text-red-600 flex items-center justify-between gap-3">
          <span className="flex items-center gap-2"><AlertCircle className="w-5 h-5" /> {loadError}</span>
          <Button size="sm" variant="outline" onClick={load}>Retry</Button>
        </div>
      ) : rules.length === 0 ? (
        <div className="glass-card p-10 text-center">
          <CalendarClock className="w-10 h-10 mx-auto text-neutral-500 mb-3" />
          <p className="text-ink font-semibold">No recurring expenses yet</p>
          <p className="text-neutral-500 text-sm mt-1 mb-4">Set one up once and it's recorded for you every time it's due.</p>
          <Button size="sm" variant="primary" onClick={() => setForm(emptyForm())}>
            <Plus className="w-4 h-4 mr-1" /> Add one
          </Button>
        </div>
      ) : (
        <div className="space-y-3">
          {rules.map((r) => {
            const ended = !r.next_due_date;
            return (
              <div key={r.id} className={`glass-card p-4 ${!r.is_active || ended ? "opacity-70" : ""}`}>
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-semibold text-ink truncate">{r.description}</p>
                    <p className="text-xs text-neutral-500 mt-0.5">
                      {describeSchedule(r.frequency, r.interval_count)} · since {fmtDate(r.start_date)}
                      {r.end_date ? ` · until ${fmtDate(r.end_date)}` : ""}
                      {r.category_name ? ` · ${r.category_name}` : ""}
                    </p>
                  </div>
                  <p className="font-bold text-ink whitespace-nowrap">{money(r.amount)}</p>
                </div>
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                  <span
                    className={`text-[11px] font-semibold px-2 py-0.5 rounded-full border ${
                      ended
                        ? "bg-black/[0.04] text-neutral-600 border-black/10"
                        : r.is_active
                        ? "bg-emerald-500/10 text-emerald-600 border-emerald-500/30"
                        : "bg-amber-500/10 text-yellow-600 border-amber-500/30"
                    }`}
                  >
                    {ended ? "Ended" : r.is_active ? `Next: ${fmtDate(r.next_due_date!)}` : "Paused"}
                  </span>
                  <div className="flex gap-2">
                    {!ended && (
                      <button
                        disabled={busy}
                        onClick={() => togglePause(r)}
                        className="text-xs px-2.5 py-1 rounded-lg bg-black/[0.04] hover:bg-black/[0.07] flex items-center gap-1"
                      >
                        {r.is_active ? <><Pause className="w-3 h-3" /> Pause</> : <><Play className="w-3 h-3" /> Resume</>}
                      </button>
                    )}
                    <button onClick={() => openEdit(r)} className="text-xs px-2.5 py-1 rounded-lg bg-black/[0.04] hover:bg-black/[0.07] flex items-center gap-1">
                      <Edit3 className="w-3 h-3" /> Edit
                    </button>
                    <button
                      onClick={() => setConfirmDelete(r)}
                      className="text-xs px-2.5 py-1 rounded-lg bg-red-500/10 text-red-600 hover:bg-red-500/20 flex items-center gap-1"
                    >
                      <Trash2 className="w-3 h-3" /> Delete
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {form && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
          <form onSubmit={submit} className="glass-card p-6 rounded-2xl w-full max-w-lg border border-black/10 space-y-4 my-8">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-ink">{form.id ? "Edit recurring expense" : "New recurring expense"}</h3>
              <button type="button" onClick={() => setForm(null)} className="text-neutral-500 hover:text-ink">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="grid sm:grid-cols-2 gap-3">
              <div className="sm:col-span-2">
                <label className="block text-sm font-medium mb-1">Description</label>
                <input value={form.description} maxLength={200} required placeholder="e.g. Rent, Netflix, Gym"
                  onChange={(e) => setForm({ ...form, description: e.target.value })} className="w-full px-3 py-2" />
              </div>
              <div>
                <label className="block text-sm font-medium mb-1">Amount ({currency.symbol})</label>
                <input inputMode="decimal" value={form.amount} required placeholder="0.00"
                  onChange={(e) => setForm({ ...form, amount: e.target.value })} className="w-full px-3 py-2" />
              </div>
              <div>
                <label className="block text-sm font-medium mb-1">Category</label>
                <select value={form.categoryId} onChange={(e) => setForm({ ...form, categoryId: e.target.value })} className="w-full px-3 py-2">
                  <option value="">Uncategorized</option>
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-sm font-medium mb-1">Repeats</label>
                <select value={form.frequency} onChange={(e) => setForm({ ...form, frequency: e.target.value as Frequency })} className="w-full px-3 py-2">
                  <option value="daily">Daily</option>
                  <option value="weekly">Weekly</option>
                  <option value="monthly">Monthly</option>
                  <option value="yearly">Yearly</option>
                </select>
              </div>
              <div>
                <label className="block text-sm font-medium mb-1">Every</label>
                <input type="number" min={1} max={365} value={form.intervalCount}
                  onChange={(e) => setForm({ ...form, intervalCount: e.target.value })} className="w-full px-3 py-2" />
              </div>
              <div>
                <label className="block text-sm font-medium mb-1">Starts</label>
                <input type="date" value={form.startDate} required
                  onChange={(e) => setForm({ ...form, startDate: e.target.value })} className="w-full px-3 py-2" />
              </div>
              <div>
                <label className="block text-sm font-medium mb-1">Ends (optional)</label>
                <input type="date" value={form.endDate} min={form.startDate}
                  onChange={(e) => setForm({ ...form, endDate: e.target.value })} className="w-full px-3 py-2" />
              </div>
            </div>

            {!form.id && form.startDate < today && (
              <label className="flex items-start gap-2 text-sm text-neutral-600 cursor-pointer">
                <input type="checkbox" checked={form.backfill} onChange={(e) => setForm({ ...form, backfill: e.target.checked })}
                  className="mt-0.5 w-4 h-4 accent-amber-400" />
                <span>Also add past payments since {fmtDate(form.startDate)} (leave off if you already recorded them)</span>
              </label>
            )}
            {form.id && (
              <p className="text-xs text-neutral-500">
                Changing the schedule applies from today; expenses already recorded aren't changed.
              </p>
            )}

            {formError ? (
              <p className="text-xs text-yellow-600">{formError}</p>
            ) : (
              <p className="text-xs text-neutral-600">
                {preview.length > 0
                  ? `${form.backfill && !form.id ? "First dates" : "Next dates"}: ${preview.map(fmtDate).join(", ")}`
                  : "No dates left in this schedule."}
              </p>
            )}

            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setForm(null)}>Cancel</Button>
              <Button type="submit" variant="primary" disabled={busy || !!formError}>
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : form.id ? "Save changes" : "Create"}
              </Button>
            </div>
          </form>
        </div>
      )}

      {confirmDelete && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="glass-card p-6 rounded-2xl w-full max-w-sm border border-red-500/30">
            <h3 className="text-base font-bold text-ink mb-2">Delete “{confirmDelete.description}”?</h3>
            <p className="text-sm text-neutral-600 mb-4">
              No more expenses will be added for it. Expenses it already recorded stay on your Expenses page.
            </p>
            <div className="flex justify-end gap-2">
              <Button variant="outline" size="sm" onClick={() => setConfirmDelete(null)}>Cancel</Button>
              <button
                disabled={busy}
                onClick={async () => {
                  const target = confirmDelete;
                  await run(() => deleteRecurringExpense(target.id), `Deleted "${target.description}".`);
                  setConfirmDelete(null);
                }}
                className="px-3 py-1.5 rounded-full bg-red-500 hover:bg-red-600 text-white text-xs font-semibold disabled:opacity-50"
              >
                {busy ? "Working…" : "Delete"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default RecurringExpenses;
