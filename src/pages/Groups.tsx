import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Users, Plus, Check, X, Loader2, Mail, ChevronRight, AlertCircle } from "lucide-react";
import Button from "../components/common/Button";
import { useCurrency } from "../contexts/CurrencyContext";
import {
  GroupSummary,
  MyInvitation,
  createGroup,
  formatGroupMoney,
  listMyGroups,
  listMyInvitations,
  respondToInvitation,
} from "../services/groupService";

const Groups = () => {
  const navigate = useNavigate();
  const { currency } = useCurrency();
  const [groups, setGroups] = useState<GroupSummary[]>([]);
  const [invitations, setInvitations] = useState<MyInvitation[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [respondingId, setRespondingId] = useState<string | null>(null);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [form, setForm] = useState({ name: "", description: "" });
  const [isCreating, setIsCreating] = useState(false);

  const load = async () => {
    setIsLoading(true);
    setLoadError(null);
    try {
      const [g, inv] = await Promise.all([listMyGroups(), listMyInvitations()]);
      setGroups(g);
      setInvitations(inv);
    } catch (err: any) {
      setLoadError(err.message || "Could not load your groups.");
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim() || isCreating) return;
    setIsCreating(true);
    try {
      const id = await createGroup(form.name.trim(), form.description.trim(), currency.code);
      setIsCreateOpen(false);
      setForm({ name: "", description: "" });
      navigate(`/groups/${id}`);
    } catch (err: any) {
      setMessage({ kind: "error", text: err.message });
    } finally {
      setIsCreating(false);
    }
  };

  const respond = async (inv: MyInvitation, accept: boolean) => {
    setRespondingId(inv.invitation_id);
    try {
      await respondToInvitation(inv.invitation_id, accept);
      setMessage({
        kind: "ok",
        text: accept ? `You joined "${inv.group_name}".` : `Invitation to "${inv.group_name}" declined.`,
      });
      window.dispatchEvent(new Event("expenso:invitations-changed"));
      await load();
      if (accept) navigate(`/groups/${inv.group_id}`);
    } catch (err: any) {
      setMessage({ kind: "error", text: err.message });
    } finally {
      setRespondingId(null);
    }
  };

  return (
    <div className="container mx-auto px-4 py-8 max-w-5xl">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-2xl accent-gradient flex items-center justify-center shadow-md shadow-yellow/25">
            <Users className="w-5 h-5 text-ink" />
          </div>
          <div>
            <h1 className="text-3xl font-bold">Groups</h1>
            <p className="text-neutral-600 text-sm">Split shared expenses and settle up with friends.</p>
          </div>
        </div>
        <Button onClick={() => setIsCreateOpen(true)} variant="primary">
          <Plus className="w-4 h-4 mr-2" />
          New group
        </Button>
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

      {/* Invitations addressed to me */}
      {invitations.length > 0 && (
        <div className="glass-card p-5 mb-6 border border-yellow/30">
          <h2 className="text-lg font-semibold mb-3 flex items-center gap-2">
            <Mail className="w-5 h-5 text-yellow" />
            Invitations ({invitations.length})
          </h2>
          <div className="space-y-3">
            {invitations.map((inv) => (
              <div key={inv.invitation_id} className="glass-inset p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <p className="font-semibold text-ink">{inv.group_name}</p>
                  <p className="text-xs text-neutral-500">
                    {inv.inviter_name} invited you · {new Date(inv.created_at).toLocaleDateString()}
                  </p>
                </div>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={respondingId === inv.invitation_id}
                    onClick={() => respond(inv, true)}
                  >
                    {respondingId === inv.invitation_id ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <>
                        <Check className="w-4 h-4 mr-1" /> Accept
                      </>
                    )}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={respondingId === inv.invitation_id}
                    onClick={() => respond(inv, false)}
                  >
                    <X className="w-4 h-4 mr-1" /> Decline
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* My groups */}
      {isLoading ? (
        <div className="glass-card p-10 flex items-center justify-center text-neutral-600 gap-2">
          <Loader2 className="w-5 h-5 animate-spin" /> Loading groups…
        </div>
      ) : loadError ? (
        <div className="glass-card p-6 text-red-600 flex items-center justify-between gap-3">
          <span className="flex items-center gap-2">
            <AlertCircle className="w-5 h-5" /> {loadError}
          </span>
          <Button size="sm" variant="outline" onClick={load}>
            Retry
          </Button>
        </div>
      ) : groups.length === 0 ? (
        <div className="glass-card p-10 text-center">
          <Users className="w-10 h-10 mx-auto text-neutral-500 mb-3" />
          <p className="text-ink font-semibold">No groups yet</p>
          <p className="text-neutral-500 text-sm mt-1 mb-4">
            Create a group for a trip, your flat or a dinner, then invite people by their Expenso email.
          </p>
          <Button onClick={() => setIsCreateOpen(true)} variant="primary" size="sm">
            <Plus className="w-4 h-4 mr-1" /> Create your first group
          </Button>
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          {groups.map((g) => {
            const bal = g.my_net_balance;
            return (
              <Link
                key={g.group_id}
                to={`/groups/${g.group_id}`}
                className="glass-card p-5 hover:bg-black/[0.035] transition-colors group block"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-semibold text-ink truncate">{g.name}</p>
                    <p className="text-xs text-neutral-500 mt-0.5">
                      {g.member_count} member{g.member_count === 1 ? "" : "s"} ·{" "}
                      {formatGroupMoney(g.total_expenses, g.currency_code)} spent
                      {g.role === "owner" && g.pending_invitations > 0 && ` · ${g.pending_invitations} pending`}
                    </p>
                  </div>
                  <ChevronRight className="w-4 h-4 text-neutral-400 group-hover:text-ink flex-shrink-0" />
                </div>
                <p
                  className={`mt-3 text-sm font-semibold ${
                    bal > 0 ? "text-emerald-600" : bal < 0 ? "text-red-600" : "text-neutral-600"
                  }`}
                >
                  {bal > 0
                    ? `You are owed ${formatGroupMoney(bal, g.currency_code)}`
                    : bal < 0
                    ? `You owe ${formatGroupMoney(-bal, g.currency_code)}`
                    : "You're all settled up"}
                </p>
              </Link>
            );
          })}
        </div>
      )}

      {/* Create group modal */}
      {isCreateOpen && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <form onSubmit={handleCreate} className="glass-card p-6 rounded-2xl w-full max-w-md border border-black/10 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-ink">New group</h3>
              <button type="button" onClick={() => setIsCreateOpen(false)} className="text-neutral-500 hover:text-ink">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div>
              <label className="block text-sm font-medium mb-1">Group name</label>
              <input
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                maxLength={80}
                required
                placeholder="e.g. Goa trip, Flat 302"
                className="w-full px-3 py-2"
              />
            </div>
            <div>
              <label className="block text-sm font-medium mb-1">Description (optional)</label>
              <input
                value={form.description}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
                maxLength={300}
                className="w-full px-3 py-2"
              />
            </div>
            <p className="text-xs text-neutral-500">Amounts in this group use {currency.code}.</p>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setIsCreateOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" disabled={isCreating || !form.name.trim()}>
                {isCreating ? <Loader2 className="w-4 h-4 animate-spin" /> : "Create group"}
              </Button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};

export default Groups;
