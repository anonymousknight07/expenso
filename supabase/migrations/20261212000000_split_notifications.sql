-- When a group expense is added, everyone in the split except the person who
-- added it gets an in-app notification. Clients can read and mark their own
-- rows; only the expense RPC (security definer) inserts them.

create table if not exists public.user_notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  kind text not null,
  title text not null,
  body text not null,
  href text,
  source_id uuid,
  read_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists user_notifications_user_idx
  on public.user_notifications (user_id, created_at desc);

create unique index if not exists user_notifications_source_uidx
  on public.user_notifications (user_id, kind, source_id);

alter table public.user_notifications enable row level security;

drop policy if exists "read own notifications" on public.user_notifications;
create policy "read own notifications" on public.user_notifications
  for select to authenticated
  using (user_id = auth.uid());

revoke all on table public.user_notifications from public, anon, authenticated;
grant select on table public.user_notifications to authenticated;

create or replace function public._notify_split_added(p_expense_id uuid, p_actor uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_exp public.group_expenses%rowtype;
  v_actor_name text;
  v_group_name text;
  v_currency text;
begin
  select * into v_exp from public.group_expenses where id = p_expense_id;
  if not found then
    return;
  end if;

  select coalesce(nullif(btrim(coalesce(p.first_name, '') || ' ' || coalesce(p.last_name, '')), ''), 'Someone')
    into v_actor_name
  from public.profiles p
  where p.id = p_actor;
  if v_actor_name is null then
    v_actor_name := 'Someone';
  end if;

  select g.name, g.currency_code into v_group_name, v_currency
  from public.expense_groups g
  where g.id = v_exp.group_id;

  insert into public.user_notifications (user_id, kind, title, body, href, source_id)
  select
    s.user_id,
    'split_added',
    'A split was added',
    v_actor_name || ' added "' || v_exp.description || '" in ' || coalesce(v_group_name, 'a group')
      || '. Your share is ' || coalesce(v_currency, '') || ' ' || trim(to_char(s.share_amount, 'FM999999990.00')) || '.',
    '/groups/' || v_exp.group_id::text,
    v_exp.id
  from public.group_expense_splits s
  where s.expense_id = p_expense_id
    and s.user_id <> p_actor
  on conflict (user_id, kind, source_id) do nothing;
end;
$$;

create or replace function public.mark_notification_read(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := public._require_user();
begin
  update public.user_notifications
  set read_at = coalesce(read_at, now())
  where id = p_id and user_id = v_uid;
end;
$$;

create or replace function public.mark_all_notifications_read()
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := public._require_user();
begin
  update public.user_notifications
  set read_at = now()
  where user_id = v_uid and read_at is null;
end;
$$;

-- Same body as the original add_group_expense, plus the split notification.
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

  select id into v_expense_id from public.group_expenses
  where group_id = p_group_id and created_by = v_uid and client_request_id = p_client_request_id;
  if v_expense_id is not null then
    return v_expense_id;
  end if;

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

  perform public._notify_split_added(v_expense_id, v_uid);
  return v_expense_id;
end;
$$;

revoke execute on function public._notify_split_added(uuid, uuid) from public, anon, authenticated;

revoke execute on function
  public.mark_notification_read(uuid),
  public.mark_all_notifications_read()
  from public, anon;

grant execute on function
  public.mark_notification_read(uuid),
  public.mark_all_notifications_read()
  to authenticated;
