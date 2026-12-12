import { describe, it, expect, beforeAll } from "vitest";
import { randomUUID } from "node:crypto";
import { createTestDb, createUser, asUser, rpc, TestDb } from "../helpers/pgdb";

let db: TestDb;
let A: string, B: string, C: string, D: string;
let groupId: string;

const today = new Date().toISOString().slice(0, 10);
const balances = async (as: string, gid = groupId) => {
  const rows = await asUser<any>(db, as, "select * from public.get_group_balances($1)", [gid]);
  return Object.fromEntries(rows.map((r) => [r.user_id, Number(r.net_balance)]));
};
const addExpense = (
  as: string,
  opts: { amount: number | string; paidBy: string; participants?: string[]; custom?: Record<string, number | string>; requestId?: string; gid?: string; description?: string }
) =>
  rpc<string>(db, as, "add_group_expense", [
    opts.gid ?? groupId,
    opts.description ?? "Dinner",
    opts.amount,
    today,
    opts.paidBy,
    opts.custom ? "custom" : "equal",
    opts.custom ? null : opts.participants,
    opts.custom ? JSON.stringify(opts.custom) : null,
    opts.requestId ?? randomUUID(),
  ]);

beforeAll(async () => {
  db = await createTestDb();
  A = await createUser(db, "a@example.com", "Asha");
  B = await createUser(db, "b@example.com", "Bala");
  C = await createUser(db, "c@example.com", "Chen");
  D = await createUser(db, "d@example.com", "Dev"); // never joins
}, 60000);

describe("group creation and invitations", () => {
  it("creates a group with the creator as owner", async () => {
    groupId = await rpc<string>(db, A, "create_expense_group", ["Goa trip", null, "INR"]);
    const members = await asUser<any>(db, A, "select * from public.get_group_members($1)", [groupId]);
    expect(members).toHaveLength(1);
    expect(members[0]).toMatchObject({ user_id: A, role: "owner", display_name: "Asha" });
  });

  it("requires authentication", async () => {
    await expect(rpc(db, null, "create_expense_group", ["x", null, "INR"])).rejects.toThrow(/Not authenticated/);
  });

  it("invites registered users only, and blocks duplicates and self-invites", async () => {
    await rpc(db, A, "invite_to_group", [groupId, "B@Example.com"]);
    await rpc(db, A, "invite_to_group", [groupId, "c@example.com"]);
    await expect(rpc(db, A, "invite_to_group", [groupId, "b@example.com"])).rejects.toThrow(/already pending/);
    await expect(rpc(db, A, "invite_to_group", [groupId, "nobody@example.com"])).rejects.toThrow(/No registered/);
    await expect(rpc(db, A, "invite_to_group", [groupId, "a@example.com"])).rejects.toThrow(/already in this group/);
    await expect(rpc(db, A, "invite_to_group", [groupId, "not-an-email"])).rejects.toThrow(/valid email/);
  });

  it("an invited user is NOT a member and cannot see the group until accepting", async () => {
    expect(await asUser(db, B, "select * from public.expense_groups")).toHaveLength(0);
    await expect(asUser(db, B, "select * from public.get_group_balances($1)", [groupId])).rejects.toThrow(/not a member/);
    const invites = await asUser<any>(db, B, "select * from public.list_my_group_invitations()");
    expect(invites).toHaveLength(1);
    expect(invites[0]).toMatchObject({ group_name: "Goa trip", inviter_name: "Asha" });
  });

  it("non-members cannot invite or read anything", async () => {
    await expect(rpc(db, D, "invite_to_group", [groupId, "d@example.com"])).rejects.toThrow(/not a member/);
    expect(await asUser(db, D, "select * from public.group_invitations")).toHaveLength(0);
  });

  it("only the invitee can respond; accept makes them a member, reject does not", async () => {
    const [invB] = await asUser<any>(db, B, "select invitation_id from public.list_my_group_invitations()");
    const [invC] = await asUser<any>(db, C, "select invitation_id from public.list_my_group_invitations()");
    await expect(rpc(db, C, "respond_to_group_invitation", [invB.invitation_id, true])).rejects.toThrow(/not found/);

    expect(await rpc(db, B, "respond_to_group_invitation", [invB.invitation_id, true])).toBe("accepted");
    expect(await rpc(db, C, "respond_to_group_invitation", [invC.invitation_id, false])).toBe("rejected");
    await expect(rpc(db, B, "respond_to_group_invitation", [invB.invitation_id, false])).rejects.toThrow(/already accepted/);

    expect(await asUser(db, B, "select * from public.expense_groups")).toHaveLength(1);
    expect(await asUser(db, C, "select * from public.expense_groups")).toHaveLength(0);
  });

  it("the creator sees accepted and rejected invitations", async () => {
    const rows = await asUser<any>(db, A, "select invitee_email, status from public.group_invitations where group_id = $1 order by invitee_email", [groupId]);
    expect(rows).toEqual([
      { invitee_email: "b@example.com", status: "accepted" },
      { invitee_email: "c@example.com", status: "rejected" },
    ]);
  });

  it("a rejected user can be re-invited and join", async () => {
    await rpc(db, B, "invite_to_group", [groupId, "c@example.com"]); // any member may invite
    const [inv] = await asUser<any>(db, C, "select invitation_id from public.list_my_group_invitations()");
    await rpc(db, C, "respond_to_group_invitation", [inv.invitation_id, true]);
    const members = await asUser<any>(db, C, "select user_id from public.get_group_members($1)", [groupId]);
    expect(members.map((m) => m.user_id).sort()).toEqual([A, B, C].sort());
  });

  it("clients cannot write group tables directly (RLS + revoked privileges)", async () => {
    await expect(
      asUser(db, B, "insert into public.group_members (group_id, user_id, role) values ($1, $2, 'owner')", [groupId, D])
    ).rejects.toThrow(/permission denied/);
    await expect(
      asUser(db, B, "update public.group_expense_splits set share_amount = 0 where group_id = $1", [groupId])
    ).rejects.toThrow(/permission denied/);
    await expect(rpc(db, B, "_group_net_balances", [groupId])).rejects.toThrow(/permission denied/);
  });
});

describe("expenses, splits and balances", () => {
  it("equal split: A pays ₹1,500 for three → B and C each owe A ₹500", async () => {
    await addExpense(A, { amount: 1500, paidBy: A, participants: [A, B, C] });
    const bal = await balances(B);
    expect(bal[A]).toBe(1000);
    expect(bal[B]).toBe(-500);
    expect(bal[C]).toBe(-500);
  });

  it("rounds equal splits to the paisa so shares add up exactly", async () => {
    const id = await addExpense(B, { amount: 100, paidBy: B, participants: [A, B, C], description: "Snacks" });
    const shares = await asUser<any>(db, A, "select share_amount from public.group_expense_splits where expense_id = $1", [id]);
    const values = shares.map((s) => Number(s.share_amount)).sort();
    expect(values).toEqual([33.33, 33.33, 33.34]);
    expect(values.reduce((a, b) => a + b, 0)).toBeCloseTo(100, 10);
    // net balances still sum to zero
    const bal = await balances(A);
    expect(Object.values(bal).reduce((a, b) => a + b, 0)).toBeCloseTo(0, 10);
    await rpc(db, B, "delete_group_expense", [id]);
  });

  it("custom split must add up to the total", async () => {
    await expect(
      addExpense(A, { amount: 900, paidBy: C, custom: { [A]: 300, [B]: 300, [C]: 200 } })
    ).rejects.toThrow(/add up to 800/);
    await expect(
      addExpense(A, { amount: 900, paidBy: C, custom: { [A]: 300.005, [B]: 300, [C]: 299.995 } })
    ).rejects.toThrow(/2 decimals/);
    await addExpense(A, { amount: "900.50", paidBy: C, custom: { [A]: "450.25", [B]: "450.25", [C]: 0 } });
    const bal = await balances(A);
    // A: +1000 - 450.25 ; B: -500 - 450.25 ; C: -500 + 900.50
    expect(bal[A]).toBe(549.75);
    expect(bal[B]).toBe(-950.25);
    expect(bal[C]).toBe(400.5);
  });

  it("only members can be payers or participants", async () => {
    await expect(addExpense(A, { amount: 50, paidBy: D, participants: [A] })).rejects.toThrow(/payer must be a member/);
    await expect(addExpense(A, { amount: 50, paidBy: A, participants: [A, D] })).rejects.toThrow(/participant must be a member/);
    await expect(addExpense(A, { amount: 50, paidBy: A, participants: [] })).rejects.toThrow(/at least one participant/);
    await expect(addExpense(A, { amount: -5, paidBy: A, participants: [A] })).rejects.toThrow(/greater than zero/);
  });

  it("non-members cannot add expenses to a group", async () => {
    await expect(addExpense(D, { amount: 50, paidBy: D, participants: [D] })).rejects.toThrow(/not a member/);
  });

  it("notifies everyone in the split except the person who added it", async () => {
    const requestId = randomUUID();
    const id = await addExpense(B, {
      amount: 90,
      paidBy: B,
      participants: [A, B, C],
      description: "Coffee",
      requestId,
    });
    await addExpense(B, {
      amount: 90,
      paidBy: B,
      participants: [A, B, C],
      description: "Coffee",
      requestId,
    });

    const mine = await asUser<any>(
      db,
      B,
      "select id from public.user_notifications where source_id = $1",
      [id]
    );
    const asha = await asUser<any>(
      db,
      A,
      "select id, kind, title, body, href, read_at from public.user_notifications where source_id = $1",
      [id]
    );
    const chen = await asUser<any>(
      db,
      C,
      "select body from public.user_notifications where source_id = $1",
      [id]
    );
    expect(mine).toHaveLength(0);
    expect(asha).toHaveLength(1);
    expect(chen).toHaveLength(1);
    expect(asha[0]).toMatchObject({
      kind: "split_added",
      title: "A split was added",
      href: `/groups/${groupId}`,
      read_at: null,
    });
    expect(asha[0].body).toContain('Bala added "Coffee" in Goa trip');
    expect(asha[0].body).toContain("INR 30.00");
    expect(await asUser(db, D, "select * from public.user_notifications")).toHaveLength(0);

    await expect(
      asUser(db, A, "insert into public.user_notifications (user_id, kind, title, body) values ($1, 'x', 't', 'b')", [A])
    ).rejects.toThrow(/permission denied/);

    await rpc(db, B, "mark_notification_read", [asha[0].id]);
    const stillUnread = await asUser<any>(db, A, "select read_at from public.user_notifications where id = $1", [asha[0].id]);
    expect(stillUnread[0].read_at).toBeNull();
    await rpc(db, A, "mark_notification_read", [asha[0].id]);
    const read = await asUser<any>(db, A, "select read_at is not null as read from public.user_notifications where id = $1", [asha[0].id]);
    expect(read[0].read).toBe(true);

    await rpc(db, B, "delete_group_expense", [id]);
  });

  it("duplicate submissions with the same request id create one expense", async () => {
    const requestId = randomUUID();
    const first = await addExpense(B, { amount: 60, paidBy: B, participants: [B, C], requestId, description: "Taxi" });
    const second = await addExpense(B, { amount: 60, paidBy: B, participants: [B, C], requestId, description: "Taxi" });
    expect(second).toBe(first);
    const rows = await asUser<any>(db, B, "select count(*)::int as n from public.group_expenses where client_request_id = $1", [requestId]);
    expect(rows[0].n).toBe(1);
    await rpc(db, B, "delete_group_expense", [first]);
  });

  it("editing recalculates balances and records who edited", async () => {
    const baseline = await balances(A);
    const id = await addExpense(B, { amount: 300, paidBy: B, participants: [A, B, C], description: "Fuel" });
    const before = await balances(A);
    await rpc(db, B, "update_group_expense", [id, "Fuel", 600, today, B, "equal", [A, B], null]);
    const after = await balances(A);
    // 300 split A/B/C paid by B → 600 split A/B: B +200 → +300, A -100 → -300, C -100 → 0
    expect(after[B] - before[B]).toBe(100);
    expect(after[A] - before[A]).toBe(-200);
    expect(after[C] - before[C]).toBe(100);
    const [row] = await asUser<any>(db, A, "select updated_by from public.group_expenses where id = $1", [id]);
    expect(row.updated_by).toBe(B);
    const log = await asUser<any>(db, A, "select action, details from public.group_activity_log where entity_id = $1 order by id", [id]);
    expect(log.map((l) => l.action)).toEqual(["expense_added", "expense_updated"]);
    expect(Number(log[1].details.before.amount)).toBe(300);
    expect(Number(log[1].details.after.amount)).toBe(600);
    await rpc(db, B, "delete_group_expense", [id]);
    expect(await balances(A)).toEqual(baseline);
  });

  it("only the creator, payer or owner may edit/delete", async () => {
    const id = await addExpense(B, { amount: 40, paidBy: B, participants: [B, C], description: "Chai" });
    await expect(rpc(db, C, "delete_group_expense", [id])).rejects.toThrow(/Only the person/);
    await rpc(db, A, "delete_group_expense", [id]); // owner
    const [row] = await asUser<any>(db, A, "select deleted_by, deleted_at is not null as deleted from public.group_expenses where id = $1", [id]);
    expect(row).toEqual({ deleted_by: A, deleted: true });
  });
});

describe("settlements", () => {
  it("rejects settlements by third parties, over-payments and wrong directions", async () => {
    // balances now: A +549.75, B -950.25, C +400.50
    await expect(rpc(db, C, "record_group_settlement", [groupId, B, A, 100, today, null, randomUUID()]))
      .rejects.toThrow(/only record settlements you paid or received/);
    await expect(rpc(db, B, "record_group_settlement", [groupId, B, A, 600, today, null, randomUUID()]))
      .rejects.toThrow(/exceeds the outstanding amount/);
    await expect(rpc(db, A, "record_group_settlement", [groupId, A, C, 10, today, null, randomUUID()]))
      .rejects.toThrow(/does not owe/);
  });

  it("recording a payback updates balances (idempotently)", async () => {
    const req = randomUUID();
    const id1 = await rpc(db, B, "record_group_settlement", [groupId, B, A, 549.75, today, "UPI", req]);
    const id2 = await rpc(db, B, "record_group_settlement", [groupId, B, A, 549.75, today, "UPI", req]);
    expect(id2).toBe(id1);
    // A can't record B→C (A is neither party); C (the recipient) can
    await expect(rpc(db, A, "record_group_settlement", [groupId, B, C, 400.5, today, null, randomUUID()]))
      .rejects.toThrow(/only record settlements/);
    await rpc(db, C, "record_group_settlement", [groupId, B, C, 400.5, today, null, randomUUID()]);
    const bal = await balances(C);
    expect(bal).toEqual({ [A]: 0, [B]: 0, [C]: 0 });
  });

  it("removing a settlement restores the debt", async () => {
    const [s] = await asUser<any>(db, B, "select id from public.group_settlements where from_user = $1 and to_user = $2 and deleted_at is null", [B, A]);
    await expect(rpc(db, A, "delete_group_settlement", [s.id])).rejects.toThrow(/Only the person who recorded/);
    await rpc(db, B, "delete_group_settlement", [s.id]);
    expect((await balances(A))[B]).toBe(-549.75);
  });

  it("list_my_groups reports each member's own net balance", async () => {
    const [g] = await asUser<any>(db, A, "select * from public.list_my_groups()");
    expect(g).toMatchObject({ name: "Goa trip", role: "owner" });
    expect(Number(g.member_count)).toBe(3);
    expect(Number(g.my_net_balance)).toBe(549.75);
    expect(Number(g.total_expenses)).toBe(2400.5);
  });

  it("a split total that doesn't match is impossible even for privileged writes", async () => {
    const [e] = await asUser<any>(db, A, "select id from public.group_expenses where deleted_at is null limit 1");
    await expect(
      db.transaction(async (tx) => {
        await tx.query("update public.group_expense_splits set share_amount = share_amount + 1 where expense_id = $1", [e.id]);
      })
    ).rejects.toThrow(/must add up/);
  });
});
