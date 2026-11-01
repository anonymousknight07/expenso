-- =====================================================================
-- Group expense splitting
--
-- Groups, invitation-based membership, shared expenses with equal/custom
-- splits, settlements and an audit log.
--
-- Security model
--   * Every table has RLS. Only accepted members can SELECT group data;
--     invitees can see their own invitations.
--   * There are NO insert/update/delete policies: all writes go through the
--     SECURITY DEFINER functions below, which check auth.uid(), membership,
--     split totals and settlement limits. A modified frontend request cannot
--     write rows directly or change another member's balance.
--   * Money is numeric(12,2); equal splits are computed in paise so the
--     shares always add up to the total exactly.
-- =====================================================================


-- ---------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------

create table if not exists public.expense_groups (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 1 and 80),
  description text check (description is null or char_length(description) <= 300),
  currency_code text not null default 'INR' check (currency_code ~ '^[A-Z]{3}$'),
  created_by uuid not null references auth.users (id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.group_members (
  group_id uuid not null references public.expense_groups (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete restrict,
  role text not null default 'member' check (role in ('owner', 'member')),
  joined_at timestamptz not null default now(),
  primary key (group_id, user_id)
);
create index if not exists group_members_user_idx on public.group_members (user_id);

create table if not exists public.group_invitations (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.expense_groups (id) on delete cascade,
  inviter_id uuid not null references auth.users (id) on delete cascade,
  invitee_id uuid not null references auth.users (id) on delete cascade,
  invitee_email text not null,
  status text not null default 'pending'
    check (status in ('pending', 'accepted', 'rejected', 'cancelled')),
  created_at timestamptz not null default now(),
  responded_at timestamptz,
  check (inviter_id <> invitee_id),
  check ((status = 'pending') = (responded_at is null))
);
-- At most one open invitation per person per group (prevents duplicates, including concurrent ones)
create unique index if not exists group_invitations_one_pending_idx
  on public.group_invitations (group_id, invitee_id) where status = 'pending';
create index if not exists group_invitations_invitee_idx on public.group_invitations (invitee_id, status);
create index if not exists group_invitations_group_idx on public.group_invitations (group_id, status);

create table if not exists public.group_expenses (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.expense_groups (id) on delete cascade,
  description text not null check (char_length(btrim(description)) between 1 and 200),
  amount numeric(12, 2) not null check (amount > 0),
  expense_date date not null,
  paid_by uuid not null,
  split_type text not null check (split_type in ('equal', 'custom')),
  client_request_id uuid not null,
  created_by uuid not null references auth.users (id) on delete restrict,
  updated_by uuid references auth.users (id) on delete restrict,
  deleted_by uuid references auth.users (id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  -- the payer must be a member of the same group
  foreign key (group_id, paid_by) references public.group_members (group_id, user_id) on delete restrict,
  -- idempotency: a retried/double-clicked submission returns the original expense
  unique (group_id, created_by, client_request_id),
  check ((deleted_at is null) = (deleted_by is null))
);
create index if not exists group_expenses_group_date_idx
  on public.group_expenses (group_id, expense_date desc) where deleted_at is null;

create table if not exists public.group_expense_splits (
  expense_id uuid not null references public.group_expenses (id) on delete cascade,
  group_id uuid not null,
  user_id uuid not null,
  share_amount numeric(12, 2) not null check (share_amount >= 0),
  primary key (expense_id, user_id),
  -- participants must be members of the same group
  foreign key (group_id, user_id) references public.group_members (group_id, user_id) on delete restrict
);
create index if not exists group_expense_splits_group_user_idx on public.group_expense_splits (group_id, user_id);

create table if not exists public.group_settlements (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.expense_groups (id) on delete cascade,
  from_user uuid not null,
  to_user uuid not null,
  amount numeric(12, 2) not null check (amount > 0),
  settled_on date not null default current_date,
  note text check (note is null or char_length(note) <= 200),
  client_request_id uuid not null,
  created_by uuid not null references auth.users (id) on delete restrict,
  created_at timestamptz not null default now(),
  deleted_by uuid references auth.users (id) on delete restrict,
  deleted_at timestamptz,
  check (from_user <> to_user),
  check ((deleted_at is null) = (deleted_by is null)),
  foreign key (group_id, from_user) references public.group_members (group_id, user_id) on delete restrict,
  foreign key (group_id, to_user) references public.group_members (group_id, user_id) on delete restrict,
  unique (group_id, created_by, client_request_id)
);
create index if not exists group_settlements_group_idx
  on public.group_settlements (group_id, settled_on desc) where deleted_at is null;

create table if not exists public.group_activity_log (
  id bigint generated always as identity primary key,
  group_id uuid not null references public.expense_groups (id) on delete cascade,
  actor_id uuid not null references auth.users (id) on delete restrict,
  action text not null,
  entity_type text not null check (entity_type in ('group', 'invitation', 'expense', 'settlement')),
  entity_id uuid,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists group_activity_log_group_idx on public.group_activity_log (group_id, created_at desc);

-- Splits of a live expense must always add up to its amount (checked at commit,
-- so a function can replace all splits inside one transaction).
create or replace function public.check_group_expense_split_total()
returns trigger
language plpgsql
as $$
declare
  v_expense_id uuid;
  v_amount numeric;
  v_deleted timestamptz;
  v_sum numeric;
begin
  if tg_table_name = 'group_expenses' then
    v_expense_id := new.id;
  elsif tg_op = 'DELETE' then
    v_expense_id := old.expense_id;
  else
    v_expense_id := new.expense_id;
  end if;

  select amount, deleted_at into v_amount, v_deleted
  from public.group_expenses where id = v_expense_id;
  if not found or v_deleted is not null then
    return null;
  end if;
  select coalesce(sum(share_amount), 0) into v_sum
  from public.group_expense_splits where expense_id = v_expense_id;
  if v_sum <> v_amount then
    raise exception 'Split shares (%) must add up to the expense amount (%)', v_sum, v_amount
      using errcode = '23514';
  end if;
  return null;
end;
$$;

drop trigger if exists group_expense_splits_total_chk on public.group_expense_splits;
create constraint trigger group_expense_splits_total_chk
  after insert or update or delete on public.group_expense_splits
  deferrable initially deferred
  for each row execute function public.check_group_expense_split_total();

drop trigger if exists group_expenses_total_chk on public.group_expenses;
create constraint trigger group_expenses_total_chk
  after insert or update of amount, deleted_at on public.group_expenses
  deferrable initially deferred
  for each row execute function public.check_group_expense_split_total();

-- ---------------------------------------------------------------------
-- Row level security (read-only for accepted members)
-- ---------------------------------------------------------------------

create or replace function public.is_group_member(p_group_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.group_members
    where group_id = p_group_id and user_id = auth.uid()
  );
$$;

alter table public.expense_groups enable row level security;
alter table public.group_members enable row level security;
alter table public.group_invitations enable row level security;
alter table public.group_expenses enable row level security;
alter table public.group_expense_splits enable row level security;
alter table public.group_settlements enable row level security;
alter table public.group_activity_log enable row level security;

drop policy if exists "members read groups" on public.expense_groups;
create policy "members read groups" on public.expense_groups
  for select to authenticated using (public.is_group_member(id));

drop policy if exists "members read members" on public.group_members;
create policy "members read members" on public.group_members
  for select to authenticated using (public.is_group_member(group_id));

drop policy if exists "members and invitee read invitations" on public.group_invitations;
create policy "members and invitee read invitations" on public.group_invitations
  for select to authenticated
  using (invitee_id = auth.uid() or public.is_group_member(group_id));

drop policy if exists "members read expenses" on public.group_expenses;
create policy "members read expenses" on public.group_expenses
  for select to authenticated using (public.is_group_member(group_id));

drop policy if exists "members read splits" on public.group_expense_splits;
create policy "members read splits" on public.group_expense_splits
  for select to authenticated using (public.is_group_member(group_id));

drop policy if exists "members read settlements" on public.group_settlements;
create policy "members read settlements" on public.group_settlements
  for select to authenticated using (public.is_group_member(group_id));

drop policy if exists "members read activity" on public.group_activity_log;
create policy "members read activity" on public.group_activity_log
  for select to authenticated using (public.is_group_member(group_id));

revoke insert, update, delete, truncate on
  public.expense_groups, public.group_members, public.group_invitations,
  public.group_expenses, public.group_expense_splits, public.group_settlements,
  public.group_activity_log
  from anon, authenticated;
revoke all on
  public.expense_groups, public.group_members, public.group_invitations,
  public.group_expenses, public.group_expense_splits, public.group_settlements,
  public.group_activity_log
  from anon;
grant select on
  public.expense_groups, public.group_members, public.group_invitations,
  public.group_expenses, public.group_expense_splits, public.group_settlements,
  public.group_activity_log
  to authenticated;

-- ---------------------------------------------------------------------
-- Internal helpers (not callable by clients)
-- ---------------------------------------------------------------------

create or replace function public._require_user()
returns uuid
language plpgsql
stable
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;
  return v_uid;
end;
$$;

create or replace function public._require_group_member(p_group_id uuid, p_user uuid)
returns text
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_role text;
begin
  select role into v_role from public.group_members
  where group_id = p_group_id and user_id = p_user;
  if v_role is null then
    raise exception 'You are not a member of this group' using errcode = '42501';
  end if;
  return v_role;
end;
$$;

create or replace function public._validate_money(p_amount numeric, p_label text)
returns numeric
language plpgsql
immutable
as $$
begin
  if p_amount is null or p_amount <= 0 then
    raise exception '% must be greater than zero', p_label using errcode = '22023';
  end if;
  if p_amount <> round(p_amount, 2) then
    raise exception '% can have at most 2 decimal places', p_label using errcode = '22023';
  end if;
  if p_amount > 9999999999.99 then
    raise exception '% is too large', p_label using errcode = '22023';
  end if;
  return round(p_amount, 2);
end;
$$;

create or replace function public._log_group_activity(
  p_group_id uuid, p_actor uuid, p_action text, p_entity_type text, p_entity_id uuid, p_details jsonb
) returns void
language sql
security definer
set search_path = public, pg_temp
as $$
  insert into public.group_activity_log (group_id, actor_id, action, entity_type, entity_id, details)
  values (p_group_id, p_actor, p_action, p_entity_type, p_entity_id, coalesce(p_details, '{}'::jsonb));
$$;

/** Net position per member: positive = others owe them, negative = they owe. */
create or replace function public._group_net_balances(p_group_id uuid)
returns table (
  user_id uuid,
  total_paid numeric,
  total_share numeric,
  settlements_paid numeric,
  settlements_received numeric,
  net_balance numeric
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with m as (
    select gm.user_id from public.group_members gm where gm.group_id = p_group_id
  ),
  paid as (
    select e.paid_by as user_id, sum(e.amount) as amt
    from public.group_expenses e
    where e.group_id = p_group_id and e.deleted_at is null
    group by e.paid_by
  ),
  share as (
    select s.user_id, sum(s.share_amount) as amt
    from public.group_expense_splits s
    join public.group_expenses e on e.id = s.expense_id
    where s.group_id = p_group_id and e.deleted_at is null
    group by s.user_id
  ),
  sent as (
    select from_user as user_id, sum(amount) as amt
    from public.group_settlements
    where group_id = p_group_id and deleted_at is null
    group by from_user
  ),
  recv as (
    select to_user as user_id, sum(amount) as amt
    from public.group_settlements
    where group_id = p_group_id and deleted_at is null
    group by to_user
  )
  select
    m.user_id,
    coalesce(paid.amt, 0)::numeric(12, 2),
    coalesce(share.amt, 0)::numeric(12, 2),
    coalesce(sent.amt, 0)::numeric(12, 2),
    coalesce(recv.amt, 0)::numeric(12, 2),
    (coalesce(paid.amt, 0) - coalesce(share.amt, 0) + coalesce(sent.amt, 0) - coalesce(recv.amt, 0))::numeric(12, 2)
  from m
  left join paid on paid.user_id = m.user_id
  left join share on share.user_id = m.user_id
  left join sent on sent.user_id = m.user_id
  left join recv on recv.user_id = m.user_id;
$$;

/**
 * Validates participants/shares and writes the split rows for an expense.
 * Equal split: amount in paise divided by participant count; the leftover
 * paise go one each to participants in a stable order, so shares sum exactly.
 */
create or replace function public._write_group_expense_splits(
  p_expense_id uuid,
  p_group_id uuid,
  p_amount numeric,
  p_split_type text,
  p_participants uuid[],
  p_custom_shares jsonb
) returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_participants uuid[];
  v_count int;
  v_cents bigint;
  v_base bigint;
  v_rem int;
  v_i int := 0;
  v_uid uuid;
  v_share numeric;
  v_sum numeric := 0;
  v_key text;
begin
  if p_split_type = 'equal' then
    select array_agg(distinct x order by x) into v_participants
    from unnest(coalesce(p_participants, '{}'::uuid[])) as x where x is not null;
  elsif p_split_type = 'custom' then
    if p_custom_shares is null or jsonb_typeof(p_custom_shares) <> 'object' then
      raise exception 'Custom split needs a share for each participant' using errcode = '22023';
    end if;
    select array_agg(k::uuid order by k::uuid) into v_participants
    from jsonb_object_keys(p_custom_shares) as k;
  else
    raise exception 'Split type must be equal or custom' using errcode = '22023';
  end if;

  v_count := coalesce(array_length(v_participants, 1), 0);
  if v_count = 0 then
    raise exception 'Choose at least one participant' using errcode = '22023';
  end if;

  if exists (
    select 1 from unnest(v_participants) as p(uid)
    where not exists (
      select 1 from public.group_members gm where gm.group_id = p_group_id and gm.user_id = p.uid
    )
  ) then
    raise exception 'Every participant must be a member of the group' using errcode = '42501';
  end if;

  delete from public.group_expense_splits where expense_id = p_expense_id;

  if p_split_type = 'equal' then
    v_cents := (p_amount * 100)::bigint;
    v_base := v_cents / v_count;
    v_rem := (v_cents % v_count)::int;
    foreach v_uid in array v_participants loop
      v_i := v_i + 1;
      insert into public.group_expense_splits (expense_id, group_id, user_id, share_amount)
      values (p_expense_id, p_group_id, v_uid, (v_base + case when v_i <= v_rem then 1 else 0 end) / 100.0);
    end loop;
  else
    for v_key in select jsonb_object_keys(p_custom_shares) loop
      begin
        v_share := (p_custom_shares ->> v_key)::numeric;
      exception when others then
        raise exception 'Invalid share amount for a participant' using errcode = '22023';
      end;
      if v_share is null or v_share < 0 or v_share <> round(v_share, 2) then
        raise exception 'Shares must be zero or positive with at most 2 decimals' using errcode = '22023';
      end if;
      v_sum := v_sum + v_share;
      insert into public.group_expense_splits (expense_id, group_id, user_id, share_amount)
      values (p_expense_id, p_group_id, v_key::uuid, v_share);
    end loop;
    if v_sum <> p_amount then
      raise exception 'Custom shares add up to %, but the expense is %', v_sum, p_amount
        using errcode = '22023';
    end if;
  end if;
end;
$$;

-- ---------------------------------------------------------------------
-- Client API (RPC)
-- ---------------------------------------------------------------------

create or replace function public.create_expense_group(
  p_name text,
  p_description text default null,
  p_currency_code text default 'INR'
) returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := public._require_user();
  v_group_id uuid;
begin
  if p_name is null or char_length(btrim(p_name)) = 0 then
    raise exception 'Group name is required' using errcode = '22023';
  end if;
  insert into public.expense_groups (name, description, currency_code, created_by)
  values (btrim(p_name), nullif(btrim(coalesce(p_description, '')), ''), upper(coalesce(p_currency_code, 'INR')), v_uid)
  returning id into v_group_id;

  insert into public.group_members (group_id, user_id, role) values (v_group_id, v_uid, 'owner');
  perform public._log_group_activity(v_group_id, v_uid, 'group_created', 'group', v_group_id,
    jsonb_build_object('name', btrim(p_name)));
  return v_group_id;
end;
$$;

create or replace function public.invite_to_group(p_group_id uuid, p_email text)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := public._require_user();
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_invitee uuid;
  v_inv_id uuid;
begin
  perform public._require_group_member(p_group_id, v_uid);
  if v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'Enter a valid email address' using errcode = '22023';
  end if;

  select id into v_invitee from auth.users where lower(email) = v_email limit 1;
  if v_invitee is null then
    raise exception 'No registered Expenso user has that email' using errcode = 'P0002';
  end if;
  if v_invitee = v_uid then
    raise exception 'You are already in this group' using errcode = '22023';
  end if;
  if exists (select 1 from public.group_members where group_id = p_group_id and user_id = v_invitee) then
    raise exception 'That person is already a member of this group' using errcode = '23505';
  end if;
  if exists (
    select 1 from public.group_invitations
    where group_id = p_group_id and invitee_id = v_invitee and status = 'pending'
  ) then
    raise exception 'An invitation is already pending for that person' using errcode = '23505';
  end if;

  begin
    insert into public.group_invitations (group_id, inviter_id, invitee_id, invitee_email)
    values (p_group_id, v_uid, v_invitee, v_email)
    returning id into v_inv_id;
  exception when unique_violation then
    -- lost a race with a concurrent identical invite
    raise exception 'An invitation is already pending for that person' using errcode = '23505';
  end;

  perform public._log_group_activity(p_group_id, v_uid, 'invitation_sent', 'invitation', v_inv_id,
    jsonb_build_object('invitee_email', v_email));
  return v_inv_id;
end;
$$;

create or replace function public.respond_to_group_invitation(p_invitation_id uuid, p_accept boolean)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := public._require_user();
  v_inv public.group_invitations%rowtype;
  v_status text := case when p_accept then 'accepted' else 'rejected' end;
begin
  select * into v_inv from public.group_invitations where id = p_invitation_id for update;
  if not found or v_inv.invitee_id <> v_uid then
    raise exception 'Invitation not found' using errcode = 'P0002';
  end if;
  if v_inv.status <> 'pending' then
    raise exception 'This invitation was already %', v_inv.status using errcode = '22023';
  end if;

  update public.group_invitations
  set status = v_status, responded_at = now()
  where id = p_invitation_id;

  if p_accept then
    insert into public.group_members (group_id, user_id, role)
    values (v_inv.group_id, v_uid, 'member')
    on conflict (group_id, user_id) do nothing;
  end if;

  perform public._log_group_activity(v_inv.group_id, v_uid, 'invitation_' || v_status, 'invitation', p_invitation_id, '{}'::jsonb);
  return v_status;
end;
$$;

create or replace function public.cancel_group_invitation(p_invitation_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := public._require_user();
  v_inv public.group_invitations%rowtype;
  v_role text;
begin
  select * into v_inv from public.group_invitations where id = p_invitation_id for update;
  if not found then
    raise exception 'Invitation not found' using errcode = 'P0002';
  end if;
  v_role := public._require_group_member(v_inv.group_id, v_uid);
  if v_inv.inviter_id <> v_uid and v_role <> 'owner' then
    raise exception 'Only the inviter or the group owner can cancel this invitation' using errcode = '42501';
  end if;
  if v_inv.status <> 'pending' then
    raise exception 'Only pending invitations can be cancelled' using errcode = '22023';
  end if;
  update public.group_invitations set status = 'cancelled', responded_at = now() where id = p_invitation_id;
  perform public._log_group_activity(v_inv.group_id, v_uid, 'invitation_cancelled', 'invitation', p_invitation_id, '{}'::jsonb);
end;
$$;

/** Pending invitations addressed to the current user, with group and inviter names. */
create or replace function public.list_my_group_invitations()
returns table (
  invitation_id uuid,
  group_id uuid,
  group_name text,
  inviter_name text,
  created_at timestamptz
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select i.id, g.id, g.name,
    coalesce(nullif(btrim(coalesce(p.first_name, '') || ' ' || coalesce(p.last_name, '')), ''), 'An Expenso user'),
    i.created_at
  from public.group_invitations i
  join public.expense_groups g on g.id = i.group_id
  left join public.profiles p on p.id = i.inviter_id
  where i.invitee_id = auth.uid() and i.status = 'pending'
  order by i.created_at desc;
$$;

/** Groups the current user belongs to, with their own net balance. */
create or replace function public.list_my_groups()
returns table (
  group_id uuid,
  name text,
  description text,
  currency_code text,
  role text,
  member_count bigint,
  total_expenses numeric,
  my_net_balance numeric,
  pending_invitations bigint,
  created_at timestamptz
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select g.id, g.name, g.description, g.currency_code, me.role,
    (select count(*) from public.group_members m where m.group_id = g.id),
    (select coalesce(sum(e.amount), 0) from public.group_expenses e where e.group_id = g.id and e.deleted_at is null),
    coalesce((select b.net_balance from public._group_net_balances(g.id) b where b.user_id = auth.uid()), 0),
    (select count(*) from public.group_invitations i where i.group_id = g.id and i.status = 'pending'),
    g.created_at
  from public.expense_groups g
  join public.group_members me on me.group_id = g.id and me.user_id = auth.uid()
  order by g.created_at desc;
$$;

/** Members with display names (names only — emails are never exposed here). */
create or replace function public.get_group_members(p_group_id uuid)
returns table (user_id uuid, display_name text, role text, joined_at timestamptz)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  perform public._require_group_member(p_group_id, public._require_user());
  return query
  select m.user_id,
    coalesce(
      nullif(btrim(coalesce(p.first_name, '') || ' ' || coalesce(p.last_name, '')), ''),
      (select i.invitee_email from public.group_invitations i
        where i.group_id = m.group_id and i.invitee_id = m.user_id and i.status = 'accepted'
        order by i.responded_at desc limit 1),
      'Member'
    ),
    m.role, m.joined_at
  from public.group_members m
  left join public.profiles p on p.id = m.user_id
  where m.group_id = p_group_id
  order by m.joined_at;
end;
$$;

create or replace function public.get_group_balances(p_group_id uuid)
returns table (
  user_id uuid,
  total_paid numeric,
  total_share numeric,
  settlements_paid numeric,
  settlements_received numeric,
  net_balance numeric
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  perform public._require_group_member(p_group_id, public._require_user());
  return query select * from public._group_net_balances(p_group_id);
end;
$$;

create or replace function public.add_group_expense(
  p_group_id uuid,
  p_description text,
  p_amount numeric,
  p_expense_date date,
  p_paid_by uuid,
  p_split_type text,
  p_participants uuid[] default null,
  p_custom_shares jsonb default null,
  p_client_request_id uuid default null
) returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := public._require_user();
  v_amount numeric;
  v_expense_id uuid;
begin
  perform public._require_group_member(p_group_id, v_uid);
  if p_client_request_id is null then
    raise exception 'client_request_id is required' using errcode = '22023';
  end if;

  -- Idempotent retries / double submits return the original expense
  select id into v_expense_id from public.group_expenses
  where group_id = p_group_id and created_by = v_uid and client_request_id = p_client_request_id;
  if v_expense_id is not null then
    return v_expense_id;
  end if;

  -- Serialise writes per group so balances are computed on consistent data
  perform 1 from public.expense_groups where id = p_group_id for update;

  v_amount := public._validate_money(p_amount, 'Amount');
  if p_description is null or char_length(btrim(p_description)) = 0 then
    raise exception 'Description is required' using errcode = '22023';
  end if;
  if p_expense_date is null or p_expense_date > current_date + 1 then
    raise exception 'Expense date cannot be in the future' using errcode = '22023';
  end if;
  if not exists (select 1 from public.group_members where group_id = p_group_id and user_id = p_paid_by) then
    raise exception 'The payer must be a member of the group' using errcode = '42501';
  end if;

  insert into public.group_expenses (
    group_id, description, amount, expense_date, paid_by, split_type, client_request_id, created_by
  ) values (
    p_group_id, btrim(p_description), v_amount, p_expense_date, p_paid_by, p_split_type, p_client_request_id, v_uid
  ) returning id into v_expense_id;

  perform public._write_group_expense_splits(v_expense_id, p_group_id, v_amount, p_split_type, p_participants, p_custom_shares);

  perform public._log_group_activity(p_group_id, v_uid, 'expense_added', 'expense', v_expense_id,
    jsonb_build_object(
      'description', btrim(p_description), 'amount', v_amount, 'paid_by', p_paid_by,
      'split_type', p_split_type,
      'splits', (select jsonb_object_agg(user_id, share_amount) from public.group_expense_splits where expense_id = v_expense_id)
    ));
  return v_expense_id;
end;
$$;

create or replace function public.update_group_expense(
  p_expense_id uuid,
  p_description text,
  p_amount numeric,
  p_expense_date date,
  p_paid_by uuid,
  p_split_type text,
  p_participants uuid[] default null,
  p_custom_shares jsonb default null
) returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := public._require_user();
  v_exp public.group_expenses%rowtype;
  v_role text;
  v_amount numeric;
  v_before jsonb;
begin
  select * into v_exp from public.group_expenses where id = p_expense_id;
  if not found or v_exp.deleted_at is not null then
    raise exception 'Expense not found' using errcode = 'P0002';
  end if;
  v_role := public._require_group_member(v_exp.group_id, v_uid);
  if v_uid not in (v_exp.created_by, v_exp.paid_by) and v_role <> 'owner' then
    raise exception 'Only the person who added or paid this expense, or the group owner, can edit it' using errcode = '42501';
  end if;

  perform 1 from public.expense_groups where id = v_exp.group_id for update;
  select * into v_exp from public.group_expenses where id = p_expense_id for update;

  v_amount := public._validate_money(p_amount, 'Amount');
  if p_description is null or char_length(btrim(p_description)) = 0 then
    raise exception 'Description is required' using errcode = '22023';
  end if;
  if p_expense_date is null or p_expense_date > current_date + 1 then
    raise exception 'Expense date cannot be in the future' using errcode = '22023';
  end if;
  if not exists (select 1 from public.group_members where group_id = v_exp.group_id and user_id = p_paid_by) then
    raise exception 'The payer must be a member of the group' using errcode = '42501';
  end if;

  v_before := jsonb_build_object(
    'description', v_exp.description, 'amount', v_exp.amount, 'expense_date', v_exp.expense_date,
    'paid_by', v_exp.paid_by, 'split_type', v_exp.split_type,
    'splits', (select jsonb_object_agg(user_id, share_amount) from public.group_expense_splits where expense_id = p_expense_id)
  );

  update public.group_expenses
  set description = btrim(p_description), amount = v_amount, expense_date = p_expense_date,
      paid_by = p_paid_by, split_type = p_split_type, updated_by = v_uid, updated_at = now()
  where id = p_expense_id;

  perform public._write_group_expense_splits(p_expense_id, v_exp.group_id, v_amount, p_split_type, p_participants, p_custom_shares);

  perform public._log_group_activity(v_exp.group_id, v_uid, 'expense_updated', 'expense', p_expense_id,
    jsonb_build_object(
      'before', v_before,
      'after', jsonb_build_object(
        'description', btrim(p_description), 'amount', v_amount, 'expense_date', p_expense_date,
        'paid_by', p_paid_by, 'split_type', p_split_type,
        'splits', (select jsonb_object_agg(user_id, share_amount) from public.group_expense_splits where expense_id = p_expense_id)
      )
    ));
end;
$$;

create or replace function public.delete_group_expense(p_expense_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := public._require_user();
  v_exp public.group_expenses%rowtype;
  v_role text;
begin
  select * into v_exp from public.group_expenses where id = p_expense_id;
  if not found or v_exp.deleted_at is not null then
    raise exception 'Expense not found' using errcode = 'P0002';
  end if;
  v_role := public._require_group_member(v_exp.group_id, v_uid);
  if v_uid not in (v_exp.created_by, v_exp.paid_by) and v_role <> 'owner' then
    raise exception 'Only the person who added or paid this expense, or the group owner, can delete it' using errcode = '42501';
  end if;

  perform 1 from public.expense_groups where id = v_exp.group_id for update;
  -- Soft delete keeps the audit trail; balances ignore deleted expenses
  update public.group_expenses set deleted_at = now(), deleted_by = v_uid where id = p_expense_id;
  perform public._log_group_activity(v_exp.group_id, v_uid, 'expense_deleted', 'expense', p_expense_id,
    jsonb_build_object('description', v_exp.description, 'amount', v_exp.amount, 'paid_by', v_exp.paid_by));
end;
$$;

/**
 * Records that p_from paid p_to back. The caller must be one of the two people,
 * and the amount cannot exceed what p_from owes / what p_to is owed.
 */
create or replace function public.record_group_settlement(
  p_group_id uuid,
  p_from_user uuid,
  p_to_user uuid,
  p_amount numeric,
  p_settled_on date default current_date,
  p_note text default null,
  p_client_request_id uuid default null
) returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := public._require_user();
  v_amount numeric;
  v_from_net numeric;
  v_to_net numeric;
  v_id uuid;
begin
  perform public._require_group_member(p_group_id, v_uid);
  if p_client_request_id is null then
    raise exception 'client_request_id is required' using errcode = '22023';
  end if;
  select id into v_id from public.group_settlements
  where group_id = p_group_id and created_by = v_uid and client_request_id = p_client_request_id;
  if v_id is not null then
    return v_id;
  end if;

  if v_uid not in (p_from_user, p_to_user) then
    raise exception 'You can only record settlements you paid or received' using errcode = '42501';
  end if;
  if p_from_user = p_to_user then
    raise exception 'Payer and recipient must be different people' using errcode = '22023';
  end if;
  v_amount := public._validate_money(p_amount, 'Settlement amount');
  if p_settled_on is null or p_settled_on > current_date + 1 then
    raise exception 'Settlement date cannot be in the future' using errcode = '22023';
  end if;

  perform 1 from public.expense_groups where id = p_group_id for update;

  select net_balance into v_from_net from public._group_net_balances(p_group_id) where user_id = p_from_user;
  select net_balance into v_to_net from public._group_net_balances(p_group_id) where user_id = p_to_user;
  if v_from_net is null or v_to_net is null then
    raise exception 'Both people must be members of the group' using errcode = '42501';
  end if;
  if v_from_net >= 0 then
    raise exception 'The payer does not owe anything in this group' using errcode = '22023';
  end if;
  if v_to_net <= 0 then
    raise exception 'The recipient is not owed anything in this group' using errcode = '22023';
  end if;
  if v_amount > least(-v_from_net, v_to_net) then
    raise exception 'Settlement exceeds the outstanding amount (max %)', least(-v_from_net, v_to_net)
      using errcode = '22023';
  end if;

  insert into public.group_settlements (group_id, from_user, to_user, amount, settled_on, note, client_request_id, created_by)
  values (p_group_id, p_from_user, p_to_user, v_amount, p_settled_on, nullif(btrim(coalesce(p_note, '')), ''), p_client_request_id, v_uid)
  returning id into v_id;

  perform public._log_group_activity(p_group_id, v_uid, 'settlement_recorded', 'settlement', v_id,
    jsonb_build_object('from_user', p_from_user, 'to_user', p_to_user, 'amount', v_amount));
  return v_id;
end;
$$;

create or replace function public.delete_group_settlement(p_settlement_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := public._require_user();
  v_s public.group_settlements%rowtype;
begin
  select * into v_s from public.group_settlements where id = p_settlement_id for update;
  if not found or v_s.deleted_at is not null then
    raise exception 'Settlement not found' using errcode = 'P0002';
  end if;
  perform public._require_group_member(v_s.group_id, v_uid);
  if v_s.created_by <> v_uid then
    raise exception 'Only the person who recorded this settlement can remove it' using errcode = '42501';
  end if;
  update public.group_settlements set deleted_at = now(), deleted_by = v_uid where id = p_settlement_id;
  perform public._log_group_activity(v_s.group_id, v_uid, 'settlement_deleted', 'settlement', p_settlement_id,
    jsonb_build_object('from_user', v_s.from_user, 'to_user', v_s.to_user, 'amount', v_s.amount));
end;
$$;

-- ---------------------------------------------------------------------
-- Function privileges: helpers are internal, the API is for signed-in users
-- ---------------------------------------------------------------------

revoke execute on function
  public._require_user(),
  public._require_group_member(uuid, uuid),
  public._validate_money(numeric, text),
  public._log_group_activity(uuid, uuid, text, text, uuid, jsonb),
  public._group_net_balances(uuid),
  public._write_group_expense_splits(uuid, uuid, numeric, text, uuid[], jsonb),
  public.check_group_expense_split_total()
  from public, anon, authenticated;

revoke execute on function
  public.is_group_member(uuid),
  public.create_expense_group(text, text, text),
  public.invite_to_group(uuid, text),
  public.respond_to_group_invitation(uuid, boolean),
  public.cancel_group_invitation(uuid),
  public.list_my_group_invitations(),
  public.list_my_groups(),
  public.get_group_members(uuid),
  public.get_group_balances(uuid),
  public.add_group_expense(uuid, text, numeric, date, uuid, text, uuid[], jsonb, uuid),
  public.update_group_expense(uuid, text, numeric, date, uuid, text, uuid[], jsonb),
  public.delete_group_expense(uuid),
  public.record_group_settlement(uuid, uuid, uuid, numeric, date, text, uuid),
  public.delete_group_settlement(uuid)
  from public, anon;

grant execute on function
  public.is_group_member(uuid),
  public.create_expense_group(text, text, text),
  public.invite_to_group(uuid, text),
  public.respond_to_group_invitation(uuid, boolean),
  public.cancel_group_invitation(uuid),
  public.list_my_group_invitations(),
  public.list_my_groups(),
  public.get_group_members(uuid),
  public.get_group_balances(uuid),
  public.add_group_expense(uuid, text, numeric, date, uuid, text, uuid[], jsonb, uuid),
  public.update_group_expense(uuid, text, numeric, date, uuid, text, uuid[], jsonb),
  public.delete_group_expense(uuid),
  public.record_group_settlement(uuid, uuid, uuid, numeric, date, text, uuid),
  public.delete_group_settlement(uuid)
  to authenticated;
