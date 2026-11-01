import { supabase } from "../lib/supabase";

/**
 * Client for group expense splitting. Every write goes through a Postgres RPC
 * (see supabase/migrations/20261101000000_group_expenses.sql) that re-checks
 * membership, split totals and settlement limits — nothing here is trusted.
 */

export type SplitType = "equal" | "custom";
export type InvitationStatus = "pending" | "accepted" | "rejected" | "cancelled";

export interface GroupSummary {
  group_id: string;
  name: string;
  description: string | null;
  currency_code: string;
  role: "owner" | "member";
  member_count: number;
  total_expenses: number;
  my_net_balance: number;
  pending_invitations: number;
  created_at: string;
}

export interface MyInvitation {
  invitation_id: string;
  group_id: string;
  group_name: string;
  inviter_name: string;
  created_at: string;
}

export interface GroupMember {
  user_id: string;
  display_name: string;
  role: "owner" | "member";
  joined_at: string;
}

export interface GroupInvitation {
  id: string;
  invitee_email: string;
  inviter_id: string;
  status: InvitationStatus;
  created_at: string;
  responded_at: string | null;
}

export interface MemberBalance {
  user_id: string;
  total_paid: number;
  total_share: number;
  settlements_paid: number;
  settlements_received: number;
  net_balance: number;
}

export interface GroupExpense {
  id: string;
  description: string;
  amount: number;
  expense_date: string;
  paid_by: string;
  split_type: SplitType;
  created_by: string;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
  splits: { user_id: string; share_amount: number }[];
}

export interface GroupSettlement {
  id: string;
  from_user: string;
  to_user: string;
  amount: number;
  settled_on: string;
  note: string | null;
  created_by: string;
  created_at: string;
}

export interface GroupActivity {
  id: number;
  actor_id: string;
  action: string;
  entity_type: string;
  details: Record<string, any>;
  created_at: string;
}

export interface GroupDetail {
  group: { id: string; name: string; description: string | null; currency_code: string; created_by: string };
  members: GroupMember[];
  balances: MemberBalance[];
  expenses: GroupExpense[];
  settlements: GroupSettlement[];
  invitations: GroupInvitation[];
  activity: GroupActivity[];
}

export interface Debt {
  from: string;
  to: string;
  amount: number;
}

/** Turns Postgres/PostgREST errors into the human message raised by the RPC. */
export class GroupServiceError extends Error {}

function unwrap<T>(res: { data: T | null; error: { message: string } | null }, fallback: string): T {
  if (res.error) throw new GroupServiceError(res.error.message || fallback);
  if (res.data === null) throw new GroupServiceError(fallback);
  return res.data;
}

const num = (v: unknown) => Number(v ?? 0);

export async function listMyGroups(): Promise<GroupSummary[]> {
  const rows = unwrap(await supabase.rpc("list_my_groups"), "Could not load groups") as any[];
  return rows.map((r) => ({
    ...r,
    member_count: num(r.member_count),
    total_expenses: num(r.total_expenses),
    my_net_balance: num(r.my_net_balance),
    pending_invitations: num(r.pending_invitations),
  }));
}

export async function listMyInvitations(): Promise<MyInvitation[]> {
  return unwrap(await supabase.rpc("list_my_group_invitations"), "Could not load invitations") as MyInvitation[];
}

export async function createGroup(name: string, description: string, currencyCode: string): Promise<string> {
  return unwrap(
    await supabase.rpc("create_expense_group", {
      p_name: name,
      p_description: description || null,
      p_currency_code: currencyCode,
    }),
    "Could not create group"
  ) as string;
}

export async function inviteToGroup(groupId: string, email: string): Promise<string> {
  return unwrap(
    await supabase.rpc("invite_to_group", { p_group_id: groupId, p_email: email }),
    "Could not send invitation"
  ) as string;
}

export async function respondToInvitation(invitationId: string, accept: boolean): Promise<InvitationStatus> {
  return unwrap(
    await supabase.rpc("respond_to_group_invitation", { p_invitation_id: invitationId, p_accept: accept }),
    "Could not respond to invitation"
  ) as InvitationStatus;
}

export async function cancelInvitation(invitationId: string): Promise<void> {
  const { error } = await supabase.rpc("cancel_group_invitation", { p_invitation_id: invitationId });
  if (error) throw new GroupServiceError(error.message);
}

export interface ExpenseInput {
  description: string;
  amount: number;
  expenseDate: string;
  paidBy: string;
  splitType: SplitType;
  participants: string[];
  customShares?: Record<string, number>;
}

export async function addGroupExpense(groupId: string, input: ExpenseInput, clientRequestId: string): Promise<string> {
  return unwrap(
    await supabase.rpc("add_group_expense", {
      p_group_id: groupId,
      p_description: input.description,
      p_amount: input.amount,
      p_expense_date: input.expenseDate,
      p_paid_by: input.paidBy,
      p_split_type: input.splitType,
      p_participants: input.splitType === "equal" ? input.participants : null,
      p_custom_shares: input.splitType === "custom" ? input.customShares : null,
      p_client_request_id: clientRequestId,
    }),
    "Could not add expense"
  ) as string;
}

export async function updateGroupExpense(expenseId: string, input: ExpenseInput): Promise<void> {
  const { error } = await supabase.rpc("update_group_expense", {
    p_expense_id: expenseId,
    p_description: input.description,
    p_amount: input.amount,
    p_expense_date: input.expenseDate,
    p_paid_by: input.paidBy,
    p_split_type: input.splitType,
    p_participants: input.splitType === "equal" ? input.participants : null,
    p_custom_shares: input.splitType === "custom" ? input.customShares : null,
  });
  if (error) throw new GroupServiceError(error.message);
}

export async function deleteGroupExpense(expenseId: string): Promise<void> {
  const { error } = await supabase.rpc("delete_group_expense", { p_expense_id: expenseId });
  if (error) throw new GroupServiceError(error.message);
}

export async function recordSettlement(
  groupId: string,
  fromUser: string,
  toUser: string,
  amount: number,
  settledOn: string,
  note: string,
  clientRequestId: string
): Promise<string> {
  return unwrap(
    await supabase.rpc("record_group_settlement", {
      p_group_id: groupId,
      p_from_user: fromUser,
      p_to_user: toUser,
      p_amount: amount,
      p_settled_on: settledOn,
      p_note: note || null,
      p_client_request_id: clientRequestId,
    }),
    "Could not record settlement"
  ) as string;
}

export async function deleteSettlement(settlementId: string): Promise<void> {
  const { error } = await supabase.rpc("delete_group_settlement", { p_settlement_id: settlementId });
  if (error) throw new GroupServiceError(error.message);
}

/** Loads everything the group dashboard needs. RLS limits every query to accepted members. */
export async function fetchGroupDetail(groupId: string): Promise<GroupDetail> {
  const [groupRes, membersRes, balancesRes, expensesRes, settlementsRes, invitationsRes, activityRes] =
    await Promise.all([
      supabase.from("expense_groups").select("id, name, description, currency_code, created_by").eq("id", groupId).maybeSingle(),
      supabase.rpc("get_group_members", { p_group_id: groupId }),
      supabase.rpc("get_group_balances", { p_group_id: groupId }),
      supabase
        .from("group_expenses")
        .select(
          "id, description, amount, expense_date, paid_by, split_type, created_by, updated_by, created_at, updated_at, group_expense_splits (user_id, share_amount)"
        )
        .eq("group_id", groupId)
        .is("deleted_at", null)
        .order("expense_date", { ascending: false })
        .order("created_at", { ascending: false }),
      supabase
        .from("group_settlements")
        .select("id, from_user, to_user, amount, settled_on, note, created_by, created_at")
        .eq("group_id", groupId)
        .is("deleted_at", null)
        .order("settled_on", { ascending: false }),
      supabase
        .from("group_invitations")
        .select("id, invitee_email, inviter_id, status, created_at, responded_at")
        .eq("group_id", groupId)
        .order("created_at", { ascending: false }),
      supabase
        .from("group_activity_log")
        .select("id, actor_id, action, entity_type, details, created_at")
        .eq("group_id", groupId)
        .order("created_at", { ascending: false })
        .limit(50),
    ]);

  const group = unwrap(groupRes as any, "Group not found or you are not a member") as GroupDetail["group"];
  return {
    group,
    members: unwrap(membersRes as any, "Could not load members") as GroupMember[],
    balances: (unwrap(balancesRes as any, "Could not load balances") as any[]).map((b) => ({
      user_id: b.user_id,
      total_paid: num(b.total_paid),
      total_share: num(b.total_share),
      settlements_paid: num(b.settlements_paid),
      settlements_received: num(b.settlements_received),
      net_balance: num(b.net_balance),
    })),
    expenses: (unwrap(expensesRes as any, "Could not load expenses") as any[]).map((e) => ({
      ...e,
      amount: num(e.amount),
      splits: (e.group_expense_splits || []).map((s: any) => ({ user_id: s.user_id, share_amount: num(s.share_amount) })),
    })),
    settlements: (unwrap(settlementsRes as any, "Could not load settlements") as any[]).map((s) => ({
      ...s,
      amount: num(s.amount),
    })),
    invitations: unwrap(invitationsRes as any, "Could not load invitations") as GroupInvitation[],
    activity: unwrap(activityRes as any, "Could not load activity") as GroupActivity[],
  };
}

/**
 * Minimal set of payments that clears everyone's net balance (greedy: largest
 * debtor pays largest creditor). Works in paise to avoid float drift.
 */
export function simplifyDebts(balances: { user_id: string; net_balance: number }[]): Debt[] {
  const creditors = balances
    .map((b) => ({ id: b.user_id, cents: Math.round(b.net_balance * 100) }))
    .filter((b) => b.cents > 0)
    .sort((a, b) => b.cents - a.cents || a.id.localeCompare(b.id));
  const debtors = balances
    .map((b) => ({ id: b.user_id, cents: -Math.round(b.net_balance * 100) }))
    .filter((b) => b.cents > 0)
    .sort((a, b) => b.cents - a.cents || a.id.localeCompare(b.id));

  const debts: Debt[] = [];
  let i = 0;
  let j = 0;
  while (i < debtors.length && j < creditors.length) {
    const pay = Math.min(debtors[i].cents, creditors[j].cents);
    if (pay > 0) debts.push({ from: debtors[i].id, to: creditors[j].id, amount: pay / 100 });
    debtors[i].cents -= pay;
    creditors[j].cents -= pay;
    if (debtors[i].cents === 0) i++;
    if (creditors[j].cents === 0) j++;
  }
  return debts;
}

/** Equal split preview, identical to the server rule (leftover paise to participants in id order). */
export function previewEqualSplit(amount: number, participants: string[]): Record<string, number> {
  const sorted = [...new Set(participants)].sort();
  if (sorted.length === 0 || !(amount > 0)) return {};
  const cents = Math.round(amount * 100);
  const base = Math.floor(cents / sorted.length);
  const rem = cents % sorted.length;
  return Object.fromEntries(sorted.map((id, i) => [id, (base + (i < rem ? 1 : 0)) / 100]));
}

/** Formats an amount in the group's currency. */
export function formatGroupMoney(amount: number, currencyCode: string): string {
  try {
    return new Intl.NumberFormat(undefined, { style: "currency", currency: currencyCode }).format(amount);
  } catch {
    return `${currencyCode} ${amount.toFixed(2)}`;
  }
}

/** Generates an idempotency key for a submission (stable across retries of the same form). */
export function newRequestId(): string {
  return crypto.randomUUID();
}
