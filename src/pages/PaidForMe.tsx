import { useEffect, useMemo, useState } from "react";
import { Gift, Plus, Loader2, Edit3, Trash2, X, AlertCircle, Info } from "lucide-react";
import Button from "../components/common/Button";
import { useCurrency } from "../contexts/CurrencyContext";
import { todayLocalStr, toLocalMonthStr } from "../utils/dateUtils";
import {
  PaidForMeEntry,
  addPaidForMe,
  deletePaidForMe,
  listPaidForMe,
  summarisePaidForMe,
  updatePaidForMe,
} from "../services/paidForMeService";

interface FormState {
  id: string | null;
  date: string;
  paidBy: string;
  tag: string;
  description: string;
  amount: string;
}

const SUGGESTED_TAGS = ["Family", "Friends", "Partner", "Gift", "Food", "Travel", "Shopping", "Education", "Medical"];

const fmtDate = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
const monthLabel = (key: string) => {
  const [y, m] = key.split("-").map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString(undefined, { month: "long", year: "numeric" });
};

const PaidForMe = () => {
  const { currency } = useCurrency();
  const money = (n: number) => `${currency.symbol}${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const [entries, setEntries] = useState<PaidForMeEntry[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [form, setForm] = useState<FormState | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<PaidForMeEntry | null>(null);
  const [month, setMonth] = useState<string>("all");
  const [tagFilter, setTagFilter] = useState<string>("");
  const [personFilter, setPersonFilter] = useState<string>("");

  const load = async () => {
    setLoadError(null);
    try {
      setEntries(await listPaidForMe());
    } catch (err: any) {
      setLoadError(err.message || "Could not load entries.");
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const months = useMemo(
    () => [...new Set(entries.map((e) => e.date.slice(0, 7)))].sort().reverse(),
    [entries]
  );
  const knownTags = useMemo(
    () => [...new Set([...entries.map((e) => e.tag).filter((t): t is string => !!t), ...SUGGESTED_TAGS])],
    [entries]
  );
  const knownPeople = useMemo(() => [...new Set(entries.map((e) => e.paid_by))], [entries]);

  const filtered = entries.filter(
    (e) =>
      (month === "all" || e.date.startsWith(month)) &&
      (!tagFilter || (e.tag ?? "Untagged").toLowerCase() === tagFilter.toLowerCase()) &&
      (!personFilter || e.paid_by.toLowerCase() === personFilter.toLowerCase())
  );
  const totals = summarisePaidForMe(filtered);
  const thisMonthTotal = summarisePaidForMe(entries.filter((e) => e.date.startsWith(toLocalMonthStr(new Date())))).total;

  const formError = (() => {
    if (!form) return null;
    if (!form.paidBy.trim()) return "Who paid? Add their name.";
    if (!form.description.trim()) return "Add a description.";
    if (!/^\d+(\.\d{1,2})?$/.test(form.amount.trim()) || parseFloat(form.amount) <= 0)
      return "Enter an amount greater than zero (at most 2 decimals).";
    if (!form.date) return "Choose a date.";
    if (form.date > todayLocalStr()) return "The date can't be in the future.";
    return null;
  })();

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form || formError || busy) return;
    setBusy(true);
    setMessage(null);
    const input = {
      paidBy: form.paidBy,
      tag: form.tag || null,
      description: form.description,
      amount: Math.round(parseFloat(form.amount) * 100) / 100,
      date: form.date,
    };
    try {
      if (form.id) await updatePaidForMe(form.id, input);
      else await addPaidForMe(input);
      setMessage({ kind: "ok", text: form.id ? "Entry updated." : "Entry added." });
      setForm(null);
      await load();
    } catch (err: any) {
      setMessage({ kind: "error", text: err.message || "Could not save." });
    } finally {
      setBusy(false);
    }
  };

  const remove = async (entry: PaidForMeEntry) => {
    setBusy(true);
    try {
      await deletePaidForMe(entry.id);
      setMessage({ kind: "ok", text: "Entry deleted." });
      await load();
    } catch (err: any) {
      setMessage({ kind: "error", text: err.message || "Could not delete." });
    } finally {
      setBusy(false);
      setConfirmDelete(null);
    }
  };

  return (
    <div className="container mx-auto px-4 py-8 max-w-5xl">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-4">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-2xl accent-gradient flex items-center justify-center shadow-md shadow-yellow/25">
            <Gift className="w-5 h-5 text-ink" />
          </div>
          <div>
            <h1 className="text-3xl font-bold">Spent on me</h1>
            <p className="text-neutral-600 text-sm">What family and friends paid for you.</p>
          </div>
        </div>
        <Button
          variant="primary"
          onClick={() => setForm({ id: null, date: todayLocalStr(), paidBy: "", tag: "", description: "", amount: "" })}
        >
          <Plus className="w-4 h-4 mr-2" /> Add entry
        </Button>
      </div>

      <p className="glass-inset p-3 px-4 mb-6 text-xs text-neutral-600 flex items-start gap-2">
        <Info className="w-4 h-4 text-sky-600 flex-shrink-0" />
        These are kept separate from your own expenses — they don't change your budgets, balance or reports.
      </p>

      {message && (
        <div className={`glass-inset p-3 px-4 mb-6 text-sm flex items-start justify-between gap-3 ${message.kind === "ok" ? "text-emerald-600" : "text-red-600"}`}>
          <span>{message.text}</span>
          <button onClick={() => setMessage(null)} className="text-neutral-500 hover:text-ink" aria-label="Dismiss">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      <div className="grid grid-cols-2 lg:grid-cols-3 gap-4 mb-6">
        <div className="glass-card p-4">
          <p className="text-xs text-neutral-500">
            Total {month === "all" && !tagFilter && !personFilter ? "(all time)" : "(filtered)"}
          </p>
          <p className="text-xl font-bold text-ink mt-1">{money(totals.total)}</p>
          <p className="text-xs text-neutral-500">{totals.count} entr{totals.count === 1 ? "y" : "ies"}</p>
        </div>
        <div className="glass-card p-4">
          <p className="text-xs text-neutral-500">This month</p>
          <p className="text-xl font-bold text-ink mt-1">{money(thisMonthTotal)}</p>
        </div>
        <div className="glass-card p-4 col-span-2 lg:col-span-1">
          <p className="text-xs text-neutral-500">Top contributor</p>
          <p className="text-xl font-bold text-ink mt-1 truncate">
            {totals.byPerson[0] ? `${totals.byPerson[0].name} · ${money(totals.byPerson[0].amount)}` : "—"}
          </p>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap gap-2 mb-4">
        <select value={month} onChange={(e) => setMonth(e.target.value)} className="px-3 py-1.5 text-sm">
          <option value="all">All months</option>
          {months.map((m) => (
            <option key={m} value={m}>{monthLabel(m)}</option>
          ))}
        </select>
        <select value={tagFilter} onChange={(e) => setTagFilter(e.target.value)} className="px-3 py-1.5 text-sm">
          <option value="">All tags</option>
          {summarisePaidForMe(entries).byTag.map((t) => (
            <option key={t.name} value={t.name}>{t.name}</option>
          ))}
        </select>
        <select value={personFilter} onChange={(e) => setPersonFilter(e.target.value)} className="px-3 py-1.5 text-sm">
          <option value="">Everyone</option>
          {summarisePaidForMe(entries).byPerson.map((p) => (
            <option key={p.name} value={p.name}>{p.name}</option>
          ))}
        </select>
        {(month !== "all" || tagFilter || personFilter) && (
          <button
            onClick={() => { setMonth("all"); setTagFilter(""); setPersonFilter(""); }}
            className="text-xs text-neutral-600 hover:text-ink underline"
          >
            Clear filters
          </button>
        )}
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
      ) : (
        <div className="grid lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 space-y-2">
            {filtered.length === 0 ? (
              <div className="glass-card p-8 text-center text-neutral-600">
                {entries.length === 0 ? "Nothing recorded yet. Add what someone spent on you." : "No entries match these filters."}
              </div>
            ) : (
              filtered.map((e) => (
                <div key={e.id} className="glass-card p-4 flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-semibold text-ink truncate">{e.description}</p>
                    <p className="text-xs text-neutral-500 mt-0.5">
                      {fmtDate(e.date)} · paid by <span className="text-neutral-700">{e.paid_by}</span>
                    </p>
                    {e.tag && (
                      <span className="inline-block mt-1.5 text-[11px] px-2 py-0.5 rounded-full bg-yellow/15 text-yellow border border-yellow/30">
                        {e.tag}
                      </span>
                    )}
                  </div>
                  <div className="text-right flex-shrink-0">
                    <p className="font-bold text-emerald-600">{money(e.amount)}</p>
                    <div className="flex gap-1.5 mt-2 justify-end">
                      <button
                        onClick={() => setForm({ id: e.id, date: e.date, paidBy: e.paid_by, tag: e.tag ?? "", description: e.description, amount: e.amount.toFixed(2) })}
                        className="p-1.5 rounded-lg bg-black/[0.04] hover:bg-black/[0.07]"
                        aria-label="Edit"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        onClick={() => setConfirmDelete(e)}
                        className="p-1.5 rounded-lg bg-red-500/10 text-red-600 hover:bg-red-500/20"
                        aria-label="Delete"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>

          <div className="space-y-4">
            <div className="glass-card p-4">
              <h3 className="text-sm font-semibold mb-2">By tag</h3>
              {totals.byTag.length === 0 ? <p className="text-xs text-neutral-500">—</p> : (
                <ul className="space-y-1.5 text-sm">
                  {totals.byTag.map((t) => (
                    <li key={t.name} className="flex justify-between gap-2">
                      <span className="text-neutral-600 truncate">{t.name} <span className="text-neutral-400">({t.count})</span></span>
                      <span className="text-ink font-medium">{money(t.amount)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="glass-card p-4">
              <h3 className="text-sm font-semibold mb-2">By person</h3>
              {totals.byPerson.length === 0 ? <p className="text-xs text-neutral-500">—</p> : (
                <ul className="space-y-1.5 text-sm">
                  {totals.byPerson.map((p) => (
                    <li key={p.name} className="flex justify-between gap-2">
                      <span className="text-neutral-600 truncate">{p.name} <span className="text-neutral-400">({p.count})</span></span>
                      <span className="text-ink font-medium">{money(p.amount)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>
      )}

      {form && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
          <form onSubmit={submit} className="glass-card p-6 rounded-2xl w-full max-w-md border border-black/10 space-y-4 my-8">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-ink">{form.id ? "Edit entry" : "Someone spent on me"}</h3>
              <button type="button" onClick={() => setForm(null)} className="text-neutral-500 hover:text-ink">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="col-span-2">
                <label className="block text-sm font-medium mb-1">Description</label>
                <input value={form.description} maxLength={200} required placeholder="e.g. Birthday dinner"
                  onChange={(e) => setForm({ ...form, description: e.target.value })} className="w-full px-3 py-2" />
              </div>
              <div>
                <label className="block text-sm font-medium mb-1">Amount ({currency.symbol})</label>
                <input inputMode="decimal" value={form.amount} required placeholder="0.00"
                  onChange={(e) => setForm({ ...form, amount: e.target.value })} className="w-full px-3 py-2" />
              </div>
              <div>
                <label className="block text-sm font-medium mb-1">Date</label>
                <input type="date" value={form.date} max={todayLocalStr()} required
                  onChange={(e) => setForm({ ...form, date: e.target.value })} className="w-full px-3 py-2" />
              </div>
              <div>
                <label className="block text-sm font-medium mb-1">Paid by</label>
                <input value={form.paidBy} maxLength={80} required placeholder="e.g. Mom, Ravi" list="paid-for-me-people"
                  onChange={(e) => setForm({ ...form, paidBy: e.target.value })} className="w-full px-3 py-2" />
                <datalist id="paid-for-me-people">
                  {knownPeople.map((p) => <option key={p} value={p} />)}
                </datalist>
              </div>
              <div>
                <label className="block text-sm font-medium mb-1">Tag</label>
                <input value={form.tag} maxLength={40} placeholder="e.g. Family" list="paid-for-me-tags"
                  onChange={(e) => setForm({ ...form, tag: e.target.value })} className="w-full px-3 py-2" />
                <datalist id="paid-for-me-tags">
                  {knownTags.map((t) => <option key={t} value={t} />)}
                </datalist>
              </div>
            </div>
            {formError && <p className="text-xs text-yellow-600">{formError}</p>}
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setForm(null)}>Cancel</Button>
              <Button type="submit" variant="primary" disabled={busy || !!formError}>
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : form.id ? "Save changes" : "Add entry"}
              </Button>
            </div>
          </form>
        </div>
      )}

      {confirmDelete && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="glass-card p-6 rounded-2xl w-full max-w-sm border border-red-500/30">
            <h3 className="text-base font-bold text-ink mb-2">Delete this entry?</h3>
            <p className="text-sm text-neutral-600 mb-4">
              “{confirmDelete.description}” ({money(confirmDelete.amount)} from {confirmDelete.paid_by}) will be removed.
            </p>
            <div className="flex justify-end gap-2">
              <Button variant="outline" size="sm" onClick={() => setConfirmDelete(null)}>Cancel</Button>
              <button
                disabled={busy}
                onClick={() => remove(confirmDelete)}
                className="px-3 py-1.5 rounded-full bg-red-500 hover:bg-red-600 text-white text-xs font-semibold disabled:opacity-50"
              >
                {busy ? "Deleting…" : "Delete"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default PaidForMe;
