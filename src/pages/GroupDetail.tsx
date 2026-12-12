import { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ArrowLeft, Plus, Loader2, Trash2, X, HandCoins, Receipt, History, Users, ArrowRight } from "lucide-react";
import SplitSheet from "../components/groups/SplitSheet";
import { supabase } from "../lib/supabase";
import Button from "../components/common/Button";
import { todayLocalStr } from "../utils/dateUtils";
import {
  GroupDetail as GroupDetailData,
  GroupExpense,
  SplitType,
  addGroupExpense,
  cancelInvitation,
  deleteGroupExpense,
  deleteSettlement,
  fetchGroupDetail,
  formatGroupMoney,
  inviteToGroup,
  newRequestId,
  previewEqualSplit,
  recordSettlement,
  simplifyDebts,
  updateGroupExpense,
} from "../services/groupService";

type Tab = "expenses" | "settlements" | "members" | "activity";

interface ExpenseForm {
  id: string | null; // null = new
  requestId: string; // idempotency key, fixed for the lifetime of the form
  description: string;
  amount: string;
  expenseDate: string;
  paidBy: string;
  splitType: SplitType;
  participants: string[];
  customShares: Record<string, string>;
}

interface SettlementForm {
  requestId: string;
  from: string;
  to: string;
  amount: string;
  settledOn: string;
  note: string;
  max: number;
}

const ACTIVITY_LABELS: Record<string, string> = {
  group_created: "created the group",
  invitation_sent: "sent an invitation",
  invitation_accepted: "joined the group",
  invitation_rejected: "declined an invitation",
  invitation_cancelled: "cancelled an invitation",
  expense_added: "added an expense",
  expense_updated: "edited an expense",
  expense_deleted: "deleted an expense",
  settlement_recorded: "recorded a payment",
  settlement_deleted: "removed a payment",
};

const toCents = (v: string) => Math.round(parseFloat(v || "0") * 100);

const GroupDetail = () => {
  const { groupId = "" } = useParams();
  const [me, setMe] = useState<string | null>(null);
  const [data, setData] = useState<GroupDetailData | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("expenses");
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const [inviteEmail, setInviteEmail] = useState("");
  const [expenseForm, setExpenseForm] = useState<ExpenseForm | null>(null);
  const [settlementForm, setSettlementForm] = useState<SettlementForm | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<{ kind: "expense" | "settlement"; id: string; label: string } | null>(null);
  // Gooey drag-to-split sheet: for a new equal-split expense, or re-splitting an existing one.
  const [splitSheet, setSplitSheet] = useState<
    | { kind: "new"; total: number; payerId: string; input: Parameters<typeof addGroupExpense>[1]; requestId: string }
    | { kind: "existing"; total: number; payerId: string; expense: GroupExpense; readOnly: boolean }
    | null
  >(null);

  const load = async () => {
    setLoadError(null);
    try {
      const [{ data: auth }, detail] = await Promise.all([supabase.auth.getUser(), fetchGroupDetail(groupId)]);
      setMe(auth.user?.id ?? null);
      setData(detail);
    } catch (err: any) {
      setLoadError(err.message || "Could not load this group.");
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    setIsLoading(true);
    load();
  }, [groupId]);

  const names = useMemo(
    () => Object.fromEntries((data?.members ?? []).map((m) => [m.user_id, m.user_id === me ? "You" : m.display_name])),
    [data, me]
  );
  const nameOf = (id: string) => names[id] ?? "Former member";
  const cur = data?.group.currency_code ?? "INR";
  const money = (n: number) => formatGroupMoney(n, cur);
  const myRole = data?.members.find((m) => m.user_id === me)?.role;
  const myBalance = data?.balances.find((b) => b.user_id === me);
  const debts = useMemo(() => simplifyDebts(data?.balances ?? []), [data]);
  const totalSpent = (data?.expenses ?? []).reduce((s, e) => s + e.amount, 0);

  const run = async (action: () => Promise<unknown>, success: string) => {
    setBusy(true);
    setMessage(null);
    try {
      await action();
      setMessage({ kind: "ok", text: success });
      await load();
      return true;
    } catch (err: any) {
      setMessage({ kind: "error", text: err.message || "Something went wrong." });
      return false;
    } finally {
      setBusy(false);
    }
  };

  // ── Expense form ──────────────────────────────────────────────
  const openNewExpense = () => {
    if (!data || !me) return;
    setExpenseForm({
      id: null,
      requestId: newRequestId(),
      description: "",
      amount: "",
      expenseDate: todayLocalStr(),
      paidBy: me,
      splitType: "equal",
      participants: data.members.map((m) => m.user_id),
      customShares: {},
    });
  };

  const openEditExpense = (e: GroupExpense) => {
    setExpenseForm({
      id: e.id,
      requestId: newRequestId(),
      description: e.description,
      amount: e.amount.toFixed(2),
      expenseDate: e.expense_date,
      paidBy: e.paid_by,
      splitType: e.split_type,
      participants: e.splits.map((s) => s.user_id),
      customShares: Object.fromEntries(e.splits.map((s) => [s.user_id, s.share_amount.toFixed(2)])),
    });
  };

  const formAmountCents = expenseForm ? toCents(expenseForm.amount) : 0;
  const customCents = expenseForm
    ? Object.values(expenseForm.customShares).reduce((s, v) => s + toCents(v), 0)
    : 0;
  const equalPreview = expenseForm
    ? previewEqualSplit(formAmountCents / 100, expenseForm.participants)
    : {};
  const expenseFormError = (() => {
    if (!expenseForm) return null;
    if (!expenseForm.description.trim()) return "Add a description.";
    if (!(formAmountCents > 0)) return "Enter an amount greater than zero.";
    if (!/^\d+(\.\d{1,2})?$/.test(expenseForm.amount.trim())) return "Amounts can have at most 2 decimals.";
    if (expenseForm.splitType === "equal" && expenseForm.participants.length === 0) return "Pick at least one person.";
    if (expenseForm.splitType === "custom") {
      const bad = Object.values(expenseForm.customShares).some((v) => v.trim() !== "" && !/^\d+(\.\d{1,2})?$/.test(v.trim()));
      if (bad) return "Shares must be positive numbers with at most 2 decimals.";
      if (customCents !== formAmountCents) {
        const diff = (formAmountCents - customCents) / 100;
        return diff > 0 ? `${money(diff)} still to assign.` : `Shares exceed the total by ${money(-diff)}.`;
      }
    }
    return null;
  })();

  const submitExpense = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!expenseForm || expenseFormError || busy) return;
    const customShares =
      expenseForm.splitType === "custom"
        ? Object.fromEntries(
            Object.entries(expenseForm.customShares)
              .filter(([, v]) => v.trim() !== "" && toCents(v) >= 0)
              .map(([k, v]) => [k, toCents(v) / 100])
          )
        : undefined;
    const input = {
      description: expenseForm.description.trim(),
      amount: formAmountCents / 100,
      expenseDate: expenseForm.expenseDate,
      paidBy: expenseForm.paidBy,
      splitType: expenseForm.splitType,
      participants: expenseForm.participants,
      customShares,
    };
    // New equal split: pick people by dragging them onto the bill.
    if (!expenseForm.id && expenseForm.splitType === "equal") {
      setSplitSheet({ kind: "new", total: input.amount, payerId: input.paidBy, input, requestId: expenseForm.requestId });
      return;
    }
    const ok = await run(
      () =>
        expenseForm.id
          ? updateGroupExpense(expenseForm.id, input)
          : addGroupExpense(groupId, input, expenseForm.requestId),
      expenseForm.id ? "Expense updated." : "Expense added."
    );
    if (ok) setExpenseForm(null);
  };

  const playSplit = (expense: GroupExpense) => {
    setSplitSheet({
      kind: "existing",
      total: expense.amount,
      payerId: expense.paid_by,
      expense,
      readOnly: !(me === expense.created_by || me === expense.paid_by || myRole === "owner"),
    });
  };

  const confirmSplit = async (participants: string[]) => {
    if (!splitSheet) return false;
    if (splitSheet.kind === "new") {
      const ok = await run(
        () => addGroupExpense(groupId, { ...splitSheet.input, participants, splitType: "equal" }, splitSheet.requestId),
        "Expense added."
      );
      if (ok) setExpenseForm(null);
      return ok;
    }
    const e = splitSheet.expense;
    return run(
      () =>
        updateGroupExpense(e.id, {
          description: e.description,
          amount: e.amount,
          expenseDate: e.expense_date,
          paidBy: e.paid_by,
          splitType: "equal",
          participants,
        }),
      "Split updated."
    );
  };

  // ── Settlement form ───────────────────────────────────────────
  const openSettlement = (from: string, to: string, amount: number) =>
    setSettlementForm({
      requestId: newRequestId(),
      from,
      to,
      amount: amount.toFixed(2),
      settledOn: todayLocalStr(),
      note: "",
      max: amount,
    });

  const submitSettlement = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!settlementForm || busy) return;
    const cents = toCents(settlementForm.amount);
    if (!(cents > 0)) return;
    const ok = await run(
      () =>
        recordSettlement(
          groupId,
          settlementForm.from,
          settlementForm.to,
          cents / 100,
          settlementForm.settledOn,
          settlementForm.note,
          settlementForm.requestId
        ),
      "Payment recorded."
    );
    if (ok) setSettlementForm(null);
  };

  const sendInvite = async (ev: React.FormEvent) => {
    ev.preventDefault();
    const email = inviteEmail.trim();
    if (!email) return;
    const ok = await run(() => inviteToGroup(groupId, email), `Invitation sent to ${email}.`);
    if (ok) setInviteEmail("");
  };

  if (isLoading) {
    return (
      <div className="container mx-auto px-4 py-16 flex justify-center text-neutral-600 gap-2">
        <Loader2 className="w-5 h-5 animate-spin" /> Loading group…
      </div>
    );
  }

  if (loadError || !data) {
    return (
      <div className="container mx-auto px-4 py-10 max-w-xl">
        <div className="glass-card p-6 text-center">
          
          <p className="text-ink font-semibold">This group isn't available</p>
          <p className="text-neutral-500 text-sm mt-1">
            {loadError || "It may not exist, or you haven't accepted an invitation to it."}
          </p>
          <Button href="/groups" variant="outline" size="sm" className="mt-4">
            Back to groups
          </Button>
        </div>
      </div>
    );
  }

  const canModify = (createdBy: string, paidBy?: string) =>
    me === createdBy || me === paidBy || myRole === "owner";

  return (
    <div className="container mx-auto px-4 py-8 max-w-6xl">
      <Link to="/groups" className="inline-flex items-center gap-1 text-sm text-neutral-500 hover:text-ink mb-4">
        <ArrowLeft className="w-4 h-4" /> All groups
      </Link>

      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 mb-6">
        <div className="min-w-0">
          <h1 className="text-3xl font-bold truncate">{data.group.name}</h1>
          <p className="text-neutral-500 text-sm">
            {data.members.length} member{data.members.length === 1 ? "" : "s"}
            {data.group.description ? ` · ${data.group.description}` : ""}
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => setTab("members")}>
             Invite
          </Button>
          <Button variant="primary" onClick={openNewExpense}>
            <Plus className="w-4 h-4 mr-2" /> Add expense
          </Button>
        </div>
      </div>

      {message && (
        <div
          className={`glass-inset p-3 px-4 mb-6 text-sm flex items-start justify-between gap-3 ${
            message.kind === "ok" ? "text-emerald-600" : "text-red-600"
          }`}
        >
          <span>{message.text}</span>
          <button onClick={() => setMessage(null)} className="text-neutral-500 hover:text-ink" aria-label="Dismiss">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Summary */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
        <div className="glass-card p-4">
          <p className="text-xs text-neutral-500">Total group spend</p>
          <p className="text-xl font-bold text-ink mt-1">{money(totalSpent)}</p>
        </div>
        <div className="glass-card p-4">
          <p className="text-xs text-neutral-500">You paid</p>
          <p className="text-xl font-bold text-ink mt-1">{money(myBalance?.total_paid ?? 0)}</p>
        </div>
        <div className="glass-card p-4">
          <p className="text-xs text-neutral-500">Your share</p>
          <p className="text-xl font-bold text-ink mt-1">{money(myBalance?.total_share ?? 0)}</p>
        </div>
        <div className="glass-card p-4">
          <p className="text-xs text-neutral-500">Your balance</p>
          <p
            className={`text-xl font-bold mt-1 ${
              (myBalance?.net_balance ?? 0) > 0
                ? "text-emerald-600"
                : (myBalance?.net_balance ?? 0) < 0
                ? "text-red-600"
                : "text-ink"
            }`}
          >
            {(myBalance?.net_balance ?? 0) > 0
              ? `+${money(myBalance!.net_balance)}`
              : (myBalance?.net_balance ?? 0) < 0
              ? `-${money(-myBalance!.net_balance)}`
              : "Settled"}
          </p>
        </div>
      </div>

      <div className="grid lg:grid-cols-2 gap-6 mb-6">
        {/* Who owes whom */}
        <div className="glass-card p-5">
          <h2 className="text-lg font-semibold mb-3 flex items-center gap-2">
             Pending settlements
          </h2>
          {debts.length === 0 ? (
            <p className="text-sm text-neutral-500">Everyone is settled up.</p>
          ) : (
            <div className="space-y-2">
              {debts.map((d) => {
                const involvesMe = d.from === me || d.to === me;
                return (
                  <div key={`${d.from}-${d.to}`} className="glass-inset p-3 flex items-center justify-between gap-3">
                    <p className="text-sm text-neutral-700 min-w-0">
                      <span className="font-semibold">{nameOf(d.from)}</span>
                      <ArrowRight className="inline w-3.5 h-3.5 mx-1.5 text-neutral-400" />
                      <span className="font-semibold">{nameOf(d.to)}</span>
                      <span className="block sm:inline sm:ml-2 text-yellow font-bold">{money(d.amount)}</span>
                    </p>
                    {involvesMe && (
                      <Button size="sm" variant="outline" onClick={() => openSettlement(d.from, d.to, d.amount)}>
                        {d.from === me ? "Record payment" : "Mark received"}
                      </Button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
          <p className="text-[11px] text-neutral-400 mt-3">
            Suggested payments are simplified to the fewest transfers that settle everyone.
          </p>
        </div>

        {/* Member balances */}
        <div className="glass-card p-5 overflow-x-auto">
          <h2 className="text-lg font-semibold mb-3 flex items-center gap-2">
             Balances
          </h2>
          <table className="w-full text-sm min-w-[420px]">
            <thead>
              <tr className="text-xs text-neutral-500 text-left">
                <th className="py-1.5 font-medium">Member</th>
                <th className="py-1.5 font-medium text-right">Paid</th>
                <th className="py-1.5 font-medium text-right">Share</th>
                <th className="py-1.5 font-medium text-right">Settled</th>
                <th className="py-1.5 font-medium text-right">Balance</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-black/[0.06]">
              {data.balances.map((b) => (
                <tr key={b.user_id}>
                  <td className="py-2 text-ink">{nameOf(b.user_id)}</td>
                  <td className="py-2 text-right text-neutral-600">{money(b.total_paid)}</td>
                  <td className="py-2 text-right text-neutral-600">{money(b.total_share)}</td>
                  <td className="py-2 text-right text-neutral-600">
                    {money(b.settlements_paid - b.settlements_received)}
                  </td>
                  <td
                    className={`py-2 text-right font-semibold ${
                      b.net_balance > 0 ? "text-emerald-600" : b.net_balance < 0 ? "text-red-600" : "text-neutral-600"
                    }`}
                  >
                    {b.net_balance > 0 ? "+" : b.net_balance < 0 ? "-" : ""}
                    {money(Math.abs(b.net_balance))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex gap-1 mb-4 overflow-x-auto">
        {(
          [
            ["expenses", "Expenses", Receipt],
            ["settlements", "Payments", HandCoins],
            ["members", "Members & invites", Users],
            ["activity", "Activity", History],
          ] as const
        ).map(([key, label, Icon]) => (
          <button
            key={key}
            onClick={() => setTab(key)}
            className={`px-3 py-1.5 rounded-full text-sm font-medium whitespace-nowrap flex items-center gap-1.5 transition-all ${
              tab === key
                ? "bg-ink hover:bg-neutral-800 text-white"
                : "text-neutral-600 hover:bg-black/[0.04]"
            }`}
          >
             {label}
          </button>
        ))}
      </div>

      {tab === "expenses" && (
        <div className="glass-card p-4 sm:p-5">
          {data.expenses.length === 0 ? (
            <div className="text-center py-8">
              <p className="text-neutral-600">No shared expenses yet.</p>
              <Button size="sm" variant="primary" className="mt-3" onClick={openNewExpense}>
                <Plus className="w-4 h-4 mr-1" /> Add the first one
              </Button>
            </div>
          ) : (
            <div className="space-y-3">
              {data.expenses.map((e) => {
                const myShare = e.splits.find((s) => s.user_id === me)?.share_amount ?? 0;
                return (
                  <div key={e.id} className="glass-inset p-4">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="font-semibold text-ink truncate">{e.description}</p>
                        <p className="text-xs text-neutral-500">
                          {new Date(`${e.expense_date}T00:00:00`).toLocaleDateString()} · {nameOf(e.paid_by)} paid ·{" "}
                          {e.split_type === "equal" ? "split equally" : "custom split"}
                          {e.updated_by && ` · edited by ${nameOf(e.updated_by)}`}
                        </p>
                      </div>
                      <div className="text-right flex-shrink-0">
                        <p className="font-bold text-ink">{money(e.amount)}</p>
                        <p className="text-xs text-neutral-500">your share {money(myShare)}</p>
                        <button
                          type="button"
                          onClick={() => playSplit(e)}
                          className="mt-1.5 inline-flex items-center gap-1 rounded-full bg-ink px-2.5 py-1 text-[11px] font-semibold text-white transition hover:bg-neutral-800"
                        >
                          <Plus className="h-3 w-3" strokeWidth={2.4} />
                          Split
                        </button>
                      </div>
                    </div>
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                      <p className="text-xs text-neutral-500">
                        {e.splits.map((s) => `${nameOf(s.user_id)} ${money(s.share_amount)}`).join(" · ")}
                      </p>
                      {canModify(e.created_by, e.paid_by) && (
                        <div className="flex gap-2">
                          <button
                            onClick={() => openEditExpense(e)}
                            className="text-xs px-2.5 py-1 rounded-lg bg-black/[0.04] hover:bg-black/[0.07] flex items-center gap-1"
                          >
                             Edit
                          </button>
                          <button
                            onClick={() => setConfirmDelete({ kind: "expense", id: e.id, label: e.description })}
                            className="text-xs px-2.5 py-1 rounded-lg bg-red-500/10 text-red-600 hover:bg-red-500/20 flex items-center gap-1"
                          >
                            <Trash2 className="w-3 h-3" /> Delete
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {tab === "settlements" && (
        <div className="glass-card p-4 sm:p-5">
          {data.settlements.length === 0 ? (
            <p className="text-neutral-500 text-sm text-center py-6">No payments recorded yet.</p>
          ) : (
            <div className="space-y-2">
              {data.settlements.map((s) => (
                <div key={s.id} className="glass-inset p-3 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm text-ink">
                      <span className="font-semibold">{nameOf(s.from_user)}</span> paid{" "}
                      <span className="font-semibold">{nameOf(s.to_user)}</span>{" "}
                      <span className="text-emerald-600 font-bold">{money(s.amount)}</span>
                    </p>
                    <p className="text-xs text-neutral-500">
                      {new Date(`${s.settled_on}T00:00:00`).toLocaleDateString()} · recorded by {nameOf(s.created_by)}
                      {s.note ? ` · ${s.note}` : ""}
                    </p>
                  </div>
                  {s.created_by === me && (
                    <button
                      onClick={() =>
                        setConfirmDelete({ kind: "settlement", id: s.id, label: `${money(s.amount)} payment` })
                      }
                      className="text-xs px-2.5 py-1 rounded-lg bg-red-500/10 text-red-600 hover:bg-red-500/20"
                    >
                      Remove
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {tab === "members" && (
        <div className="grid md:grid-cols-2 gap-6">
          <div className="glass-card p-5">
            <h3 className="font-semibold mb-3">Members</h3>
            <ul className="space-y-2">
              {data.members.map((m) => (
                <li key={m.user_id} className="glass-inset p-3 flex items-center justify-between">
                  <span className="text-ink">{nameOf(m.user_id)}</span>
                  <span className="text-xs text-neutral-500 capitalize">{m.role}</span>
                </li>
              ))}
            </ul>
          </div>
          <div className="glass-card p-5">
            <h3 className="font-semibold mb-3">Invite someone</h3>
            <form onSubmit={sendInvite} className="flex flex-col sm:flex-row gap-2 mb-4">
              <input
                type="email"
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
                placeholder="Their Expenso account email"
                className="flex-1 px-3 py-2"
                required
              />
              <Button type="submit" variant="primary" size="sm" disabled={busy || !inviteEmail.trim()}>
                Send invite
              </Button>
            </form>
            <p className="text-xs text-neutral-500 mb-4">
              They join only after accepting the invitation from their Groups page.
            </p>
            <h4 className="text-sm font-semibold mb-2">Invitations</h4>
            {data.invitations.length === 0 ? (
              <p className="text-sm text-neutral-500">No invitations sent yet.</p>
            ) : (
              <ul className="space-y-2">
                {data.invitations.map((inv) => (
                  <li key={inv.id} className="glass-inset p-3 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-sm text-ink truncate">{inv.invitee_email}</p>
                      <p className="text-xs text-neutral-500">
                        by {nameOf(inv.inviter_id)} · {new Date(inv.created_at).toLocaleDateString()}
                      </p>
                    </div>
                    <div className="flex items-center gap-2 flex-shrink-0">
                      <span
                        className={`text-[11px] font-semibold px-2 py-0.5 rounded-full border capitalize ${
                          inv.status === "pending"
                            ? "bg-amber-500/10 text-yellow-600 border-amber-500/30"
                            : inv.status === "accepted"
                            ? "bg-emerald-500/10 text-emerald-600 border-emerald-500/30"
                            : "bg-red-500/10 text-red-600 border-red-500/30"
                        }`}
                      >
                        {inv.status}
                      </span>
                      {inv.status === "pending" && (inv.inviter_id === me || myRole === "owner") && (
                        <button
                          onClick={() => run(() => cancelInvitation(inv.id), "Invitation cancelled.")}
                          className="text-xs text-neutral-500 hover:text-red-600"
                          disabled={busy}
                        >
                          Cancel
                        </button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}

      {tab === "activity" && (
        <div className="glass-card p-4 sm:p-5">
          {data.activity.length === 0 ? (
            <p className="text-neutral-500 text-sm">No activity yet.</p>
          ) : (
            <ul className="space-y-2">
              {data.activity.map((a) => (
                <li key={a.id} className="text-sm text-neutral-600 flex flex-wrap gap-x-2">
                  <span className="font-semibold text-ink">{nameOf(a.actor_id)}</span>
                  <span>{ACTIVITY_LABELS[a.action] ?? a.action}</span>
                  {a.details?.description && <span className="text-neutral-500">“{a.details.description}”</span>}
                  {a.details?.amount !== undefined && <span className="text-neutral-500">{money(Number(a.details.amount))}</span>}
                  {a.action === "expense_updated" && a.details?.before && (
                    <span className="text-neutral-500">
                      ({money(Number(a.details.before.amount))} → {money(Number(a.details.after.amount))})
                    </span>
                  )}
                  <span className="text-xs text-neutral-400">{new Date(a.created_at).toLocaleString()}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* Add / edit expense modal */}
      {expenseForm && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
          <form
            onSubmit={submitExpense}
            className="glass-card p-6 rounded-2xl w-full max-w-lg border border-black/10 space-y-4 my-8"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-ink">{expenseForm.id ? "Edit expense" : "Add expense"}</h3>
              <button type="button" onClick={() => setExpenseForm(null)} className="text-neutral-500 hover:text-ink">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="grid sm:grid-cols-2 gap-3">
              <div className="sm:col-span-2">
                <label className="block text-sm font-medium mb-1">Description</label>
                <input
                  value={expenseForm.description}
                  onChange={(e) => setExpenseForm({ ...expenseForm, description: e.target.value })}
                  maxLength={200}
                  placeholder="e.g. Dinner at Fisherman's Wharf"
                  className="w-full px-3 py-2"
                  required
                />
              </div>
              <div>
                <label className="block text-sm font-medium mb-1">Total ({cur})</label>
                <input
                  inputMode="decimal"
                  value={expenseForm.amount}
                  onChange={(e) => setExpenseForm({ ...expenseForm, amount: e.target.value })}
                  placeholder="0.00"
                  className="w-full px-3 py-2"
                  required
                />
              </div>
              <div>
                <label className="block text-sm font-medium mb-1">Date</label>
                <input
                  type="date"
                  value={expenseForm.expenseDate}
                  max={todayLocalStr()}
                  onChange={(e) => setExpenseForm({ ...expenseForm, expenseDate: e.target.value })}
                  className="w-full px-3 py-2"
                  required
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-sm font-medium mb-1">Paid by</label>
                <select
                  value={expenseForm.paidBy}
                  onChange={(e) => setExpenseForm({ ...expenseForm, paidBy: e.target.value })}
                  className="w-full px-3 py-2"
                >
                  {data.members.map((m) => (
                    <option key={m.user_id} value={m.user_id}>
                      {nameOf(m.user_id)}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="flex rounded-xl bg-black/[0.05] p-1 border border-black/[0.06]">
              {(["equal", "custom"] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setExpenseForm({ ...expenseForm, splitType: t })}
                  className={`flex-1 py-1.5 text-xs font-semibold rounded-lg transition-all ${
                    expenseForm.splitType === t
                      ? "bg-ink hover:bg-neutral-800 text-white"
                      : "text-neutral-500 hover:text-ink"
                  }`}
                >
                  {t === "equal" ? "Split equally" : "Custom amounts"}
                </button>
              ))}
            </div>

            {!expenseForm.id && expenseForm.splitType === "equal" ? (
              <p className="glass-inset p-3 text-sm text-neutral-600">
                Next you'll drag friends onto the bill to split it equally.
              </p>
            ) : (
            <div className="space-y-2 max-h-64 overflow-y-auto">
              {data.members.map((m) => {
                const included = expenseForm.participants.includes(m.user_id);
                return (
                  <div key={m.user_id} className="glass-inset p-2.5 flex items-center justify-between gap-3">
                    {expenseForm.splitType === "equal" ? (
                      <label className="flex items-center gap-2 text-sm cursor-pointer flex-1">
                        <input
                          type="checkbox"
                          checked={included}
                          onChange={() =>
                            setExpenseForm({
                              ...expenseForm,
                              participants: included
                                ? expenseForm.participants.filter((p) => p !== m.user_id)
                                : [...expenseForm.participants, m.user_id],
                            })
                          }
                          className="w-4 h-4 accent-amber-400"
                        />
                        {nameOf(m.user_id)}
                      </label>
                    ) : (
                      <span className="text-sm flex-1">{nameOf(m.user_id)}</span>
                    )}
                    {expenseForm.splitType === "equal" ? (
                      <span className="text-sm text-neutral-600">
                        {included ? money(equalPreview[m.user_id] ?? 0) : "—"}
                      </span>
                    ) : (
                      <input
                        inputMode="decimal"
                        value={expenseForm.customShares[m.user_id] ?? ""}
                        onChange={(e) =>
                          setExpenseForm({
                            ...expenseForm,
                            customShares: { ...expenseForm.customShares, [m.user_id]: e.target.value },
                          })
                        }
                        placeholder="0.00"
                        className="w-28 px-2 py-1 text-right"
                      />
                    )}
                  </div>
                );
              })}
            </div>
            )}

            {expenseFormError ? (
              <p className="text-xs text-yellow-600">{expenseFormError}</p>
            ) : (
              <p className="text-xs text-emerald-600">Shares add up to {money(formAmountCents / 100)}.</p>
            )}

            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setExpenseForm(null)}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" disabled={busy || !!expenseFormError}>
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : expenseForm.id ? "Save changes" : expenseForm.splitType === "equal" ? "Next: split" : "Add expense"}
              </Button>
            </div>
          </form>
        </div>
      )}

      {/* Settlement modal */}
      {settlementForm && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <form onSubmit={submitSettlement} className="glass-card p-6 rounded-2xl w-full max-w-md border border-black/10 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-ink">Record a payment</h3>
              <button type="button" onClick={() => setSettlementForm(null)} className="text-neutral-500 hover:text-ink">
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-sm text-neutral-600">
              <span className="font-semibold text-ink">{nameOf(settlementForm.from)}</span> paid{" "}
              <span className="font-semibold text-ink">{nameOf(settlementForm.to)}</span>
            </p>
            <div>
              <label className="block text-sm font-medium mb-1">Amount ({cur})</label>
              <input
                inputMode="decimal"
                value={settlementForm.amount}
                onChange={(e) => setSettlementForm({ ...settlementForm, amount: e.target.value })}
                className="w-full px-3 py-2"
                required
              />
              <p className="text-xs text-neutral-500 mt-1">Outstanding: {money(settlementForm.max)}</p>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-sm font-medium mb-1">Date</label>
                <input
                  type="date"
                  value={settlementForm.settledOn}
                  max={todayLocalStr()}
                  onChange={(e) => setSettlementForm({ ...settlementForm, settledOn: e.target.value })}
                  className="w-full px-3 py-2"
                />
              </div>
              <div>
                <label className="block text-sm font-medium mb-1">Note</label>
                <input
                  value={settlementForm.note}
                  maxLength={200}
                  onChange={(e) => setSettlementForm({ ...settlementForm, note: e.target.value })}
                  placeholder="e.g. UPI"
                  className="w-full px-3 py-2"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setSettlementForm(null)}>
                Cancel
              </Button>
              <Button
                type="submit"
                variant="primary"
                disabled={
                  busy ||
                  !(toCents(settlementForm.amount) > 0) ||
                  toCents(settlementForm.amount) > Math.round(settlementForm.max * 100)
                }
              >
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : "Record payment"}
              </Button>
            </div>
          </form>
        </div>
      )}

      {/* Delete confirmation */}
      {confirmDelete && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="glass-card p-6 rounded-2xl w-full max-w-sm border border-red-500/30">
            <h3 className="text-base font-bold text-ink mb-2">
              {confirmDelete.kind === "expense" ? "Delete expense?" : "Remove payment?"}
            </h3>
            <p className="text-sm text-neutral-600 mb-4">
              “{confirmDelete.label}” will be removed and everyone's balances recalculated. The change is kept in the
              activity log.
            </p>
            <div className="flex justify-end gap-2">
              <Button variant="outline" size="sm" onClick={() => setConfirmDelete(null)}>
                Cancel
              </Button>
              <button
                disabled={busy}
                onClick={async () => {
                  const target = confirmDelete;
                  await run(
                    () => (target.kind === "expense" ? deleteGroupExpense(target.id) : deleteSettlement(target.id)),
                    target.kind === "expense" ? "Expense deleted." : "Payment removed."
                  );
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

      {splitSheet && (
        <SplitSheet
          key={splitSheet.kind === "existing" ? splitSheet.expense.id : "new"}
          total={splitSheet.total}
          payer={{ id: splitSheet.payerId, name: nameOf(splitSheet.payerId) }}
          people={data.members
            .filter((m) => m.user_id !== splitSheet.payerId)
            .map((m) => ({ id: m.user_id, name: nameOf(m.user_id) }))}
          initial={splitSheet.kind === "existing" ? splitSheet.expense.splits.map((s) => s.user_id) : []}
          readOnly={splitSheet.kind === "existing" && splitSheet.readOnly}
          formatMoney={money}
          onConfirm={confirmSplit}
          onClose={() => setSplitSheet(null)}
        />
      )}
    </div>
  );
};

export default GroupDetail;
