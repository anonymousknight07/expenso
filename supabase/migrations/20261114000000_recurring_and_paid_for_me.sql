-- =====================================================================
-- 1. Recurring expenses
--
-- A rule ("Rent ₹15,000 every month from 1 Jan") registers a normal row in
-- public.expenses for every due date. Occurrence n falls on
--   start_date + n × (interval_count × frequency)
-- computed from the start date (never from the previous run), so a rule on
-- the 31st lands on 28/29 Feb and returns to the 31st in March.
--
-- Generation is idempotent: the partial unique index on
-- (recurring_expense_id, recurring_occurrence_date) means the same occurrence
-- can never be inserted twice, even if two tabs and the daily job run at once.
--
-- Triggers:
--   * process_my_recurring_expenses(p_today) — called by the app on sign-in
--   * process_all_recurring_expenses()       — daily via pg_cron when enabled
-- =====================================================================

create table if not exists public.recurring_expenses (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  description text not null check (char_length(btrim(description)) between 1 and 200),
  amount numeric(12, 2) not null check (amount > 0),
  category_id uuid references public.expense_categories (id) on delete set null,
  frequency text not null check (frequency in ('daily', 'weekly', 'monthly', 'yearly')),
  interval_count integer not null default 1 check (interval_count between 1 and 365),
  start_date date not null,
  end_date date check (end_date is null or end_date >= start_date),
  -- index of the next occurrence to register, and its date (null once the rule has ended)
  next_occurrence integer not null default 0 check (next_occurrence >= 0),
  next_due_date date,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists recurring_expenses_user_idx on public.recurring_expenses (user_id);
create index if not exists recurring_expenses_due_idx
  on public.recurring_expenses (next_due_date) where is_active and next_due_date is not null;

alter table public.expenses
  add column if not exists recurring_expense_id uuid references public.recurring_expenses (id) on delete set null,
  add column if not exists recurring_occurrence_date date;

create unique index if not exists expenses_recurring_occurrence_idx
  on public.expenses (recurring_expense_id, recurring_occurrence_date)
  where recurring_expense_id is not null;

alter table public.recurring_expenses enable row level security;
drop policy if exists "users read own recurring expenses" on public.recurring_expenses;
create policy "users read own recurring expenses" on public.recurring_expenses
  for select to authenticated using (user_id = auth.uid());
-- Schedule bookkeeping (next_occurrence/next_due_date) is server-maintained: writes go through RPCs
revoke insert, update, delete, truncate on public.recurring_expenses from anon, authenticated;
revoke all on public.recurring_expenses from anon;
grant select on public.recurring_expenses to authenticated;

/** Date of occurrence p_n of a schedule (month/year steps clamp to the month end). */
create or replace function public.recurring_occurrence_date(
  p_start date, p_frequency text, p_interval integer, p_n integer
) returns date
language sql
immutable
as $$
  select case p_frequency
    when 'daily' then p_start + p_n * p_interval
    when 'weekly' then p_start + 7 * p_n * p_interval
    when 'monthly' then (p_start + make_interval(months => p_n * p_interval))::date
    when 'yearly' then (p_start + make_interval(years => p_n * p_interval))::date
  end;
$$;

/** Smallest occurrence index whose date is on or after p_date. */
create or replace function public._first_occurrence_on_or_after(
  p_start date, p_frequency text, p_interval integer, p_date date
) returns integer
language plpgsql
immutable
as $$
declare
  v_max_step_days integer := p_interval * case p_frequency
    when 'daily' then 1 when 'weekly' then 7 when 'monthly' then 31 else 366 end;
  v_n integer;
begin
  if p_date <= p_start then
    return 0;
  end if;
  -- Longest possible step → this estimate never overshoots; then walk forward
  v_n := greatest(0, ((p_date - p_start) / v_max_step_days) - 1);
  while public.recurring_occurrence_date(p_start, p_frequency, p_interval, v_n) < p_date loop
    v_n := v_n + 1;
  end loop;
  return v_n;
end;
$$;

create or replace function public._refresh_recurring_due_date(p_id uuid)
returns void
language sql
security definer
set search_path = public, pg_temp
as $$
  update public.recurring_expenses r
  set next_due_date = case
        when r.end_date is not null
         and public.recurring_occurrence_date(r.start_date, r.frequency, r.interval_count, r.next_occurrence) > r.end_date
        then null
        else public.recurring_occurrence_date(r.start_date, r.frequency, r.interval_count, r.next_occurrence)
      end
  where r.id = p_id;
$$;

/**
 * Registers every due occurrence of one rule up to p_through (inclusive).
 * Returns the number of expenses created. At most 500 per call.
 */
create or replace function public._generate_recurring_expenses(p_id uuid, p_through date)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_rule public.recurring_expenses%rowtype;
  v_date date;
  v_limit date;
  v_expense_id uuid;
  v_created integer := 0;
  v_steps integer := 0;
begin
  select * into v_rule from public.recurring_expenses where id = p_id for update;
  if not found or not v_rule.is_active then
    return 0;
  end if;
  v_limit := least(p_through, coalesce(v_rule.end_date, p_through));

  loop
    v_date := public.recurring_occurrence_date(v_rule.start_date, v_rule.frequency, v_rule.interval_count, v_rule.next_occurrence);
    exit when v_date > v_limit or v_steps >= 500;

    insert into public.expenses (amount, description, date, user_id, source, recurring_expense_id, recurring_occurrence_date)
    values (v_rule.amount, v_rule.description, v_date, v_rule.user_id, 'recurring', v_rule.id, v_date)
    on conflict (recurring_expense_id, recurring_occurrence_date) where recurring_expense_id is not null
    do nothing
    returning id into v_expense_id;

    if v_expense_id is not null then
      v_created := v_created + 1;
      if v_rule.category_id is not null then
        insert into public.expense_category_mappings (expense_id, category_id, user_id)
        values (v_expense_id, v_rule.category_id, v_rule.user_id);
        -- Keep budgets.spent in step, as manual entry does
        update public.budgets
        set spent = coalesce(spent, 0) + v_rule.amount
        where user_id = v_rule.user_id and category_id = v_rule.category_id
          and left(month::text, 7) = to_char(v_date, 'YYYY-MM');
      end if;
    end if;

    v_rule.next_occurrence := v_rule.next_occurrence + 1;
    v_steps := v_steps + 1;
    v_expense_id := null;
  end loop;

  update public.recurring_expenses set next_occurrence = v_rule.next_occurrence where id = p_id;
  perform public._refresh_recurring_due_date(p_id);
  return v_created;
end;
$$;

/** Registers the signed-in user's due recurring expenses up to their local "today". */
create or replace function public.process_my_recurring_expenses(p_today date default null)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  -- the browser sends its local date; never accept more than one day ahead of the server
  v_through date := least(coalesce(p_today, current_date), current_date + 1);
  v_id uuid;
  v_total integer := 0;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;
  for v_id in
    select id from public.recurring_expenses
    where user_id = v_uid and is_active and next_due_date is not null and next_due_date <= v_through
  loop
    v_total := v_total + public._generate_recurring_expenses(v_id, v_through);
  end loop;
  return v_total;
end;
$$;

/** Daily job for every user (scheduled below when pg_cron is available). */
create or replace function public.process_all_recurring_expenses()
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id uuid;
  v_total integer := 0;
begin
  for v_id in
    select id from public.recurring_expenses
    where is_active and next_due_date is not null and next_due_date <= current_date
  loop
    v_total := v_total + public._generate_recurring_expenses(v_id, current_date);
  end loop;
  return v_total;
end;
$$;

/**
 * Creates (p_id null) or updates a rule. Changing the schedule, or resuming a
 * paused rule, continues from p_today so already-registered or skipped dates
 * aren't recreated. On create, p_backfill registers past occurrences since
 * start_date; otherwise the first registered date is the first one >= today.
 */
create or replace function public.save_recurring_expense(
  p_id uuid,
  p_description text,
  p_amount numeric,
  p_category_id uuid,
  p_frequency text,
  p_interval_count integer,
  p_start_date date,
  p_end_date date,
  p_is_active boolean,
  p_backfill boolean default false,
  p_today date default null
) returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_today date := least(coalesce(p_today, current_date), current_date + 1);
  v_old public.recurring_expenses%rowtype;
  v_id uuid := p_id;
  v_next integer;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;
  if p_description is null or char_length(btrim(p_description)) = 0 then
    raise exception 'Description is required' using errcode = '22023';
  end if;
  if p_amount is null or p_amount <= 0 or p_amount <> round(p_amount, 2) then
    raise exception 'Amount must be greater than zero with at most 2 decimals' using errcode = '22023';
  end if;
  if p_frequency not in ('daily', 'weekly', 'monthly', 'yearly') then
    raise exception 'Frequency must be daily, weekly, monthly or yearly' using errcode = '22023';
  end if;
  if p_interval_count is null or p_interval_count not between 1 and 365 then
    raise exception 'Repeat interval must be between 1 and 365' using errcode = '22023';
  end if;
  if p_start_date is null then
    raise exception 'Start date is required' using errcode = '22023';
  end if;
  if p_end_date is not null and p_end_date < p_start_date then
    raise exception 'End date must be on or after the start date' using errcode = '22023';
  end if;
  if p_category_id is not null and not exists (
    select 1 from public.expense_categories where id = p_category_id and user_id = v_uid
  ) then
    raise exception 'Category not found' using errcode = '42501';
  end if;

  if v_id is null then
    v_next := case when coalesce(p_backfill, false) then 0
      else public._first_occurrence_on_or_after(p_start_date, p_frequency, p_interval_count, v_today) end;
    insert into public.recurring_expenses (
      user_id, description, amount, category_id, frequency, interval_count, start_date, end_date, is_active, next_occurrence
    ) values (
      v_uid, btrim(p_description), p_amount, p_category_id, p_frequency, p_interval_count, p_start_date, p_end_date,
      coalesce(p_is_active, true), v_next
    ) returning id into v_id;
  else
    select * into v_old from public.recurring_expenses where id = v_id and user_id = v_uid for update;
    if not found then
      raise exception 'Recurring expense not found' using errcode = 'P0002';
    end if;
    v_next := v_old.next_occurrence;
    if v_old.start_date <> p_start_date or v_old.frequency <> p_frequency or v_old.interval_count <> p_interval_count
       or (coalesce(p_is_active, true) and not v_old.is_active) then
      v_next := public._first_occurrence_on_or_after(p_start_date, p_frequency, p_interval_count, v_today);
    end if;
    update public.recurring_expenses
    set description = btrim(p_description), amount = p_amount, category_id = p_category_id,
        frequency = p_frequency, interval_count = p_interval_count, start_date = p_start_date,
        end_date = p_end_date, is_active = coalesce(p_is_active, true), next_occurrence = v_next,
        updated_at = now()
    where id = v_id;
  end if;

  perform public._refresh_recurring_due_date(v_id);
  -- Register anything already due (e.g. a rule starting today)
  perform public._generate_recurring_expenses(v_id, v_today);
  return v_id;
end;
$$;

/** Deletes a rule. Expenses it already registered stay in the user's history. */
create or replace function public.delete_recurring_expense(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;
  delete from public.recurring_expenses where id = p_id and user_id = auth.uid();
  if not found then
    raise exception 'Recurring expense not found' using errcode = 'P0002';
  end if;
end;
$$;

revoke execute on function
  public._first_occurrence_on_or_after(date, text, integer, date),
  public._refresh_recurring_due_date(uuid),
  public._generate_recurring_expenses(uuid, date),
  public.process_all_recurring_expenses()
  from public, anon, authenticated;
revoke execute on function
  public.process_my_recurring_expenses(date),
  public.save_recurring_expense(uuid, text, numeric, uuid, text, integer, date, date, boolean, boolean, date),
  public.delete_recurring_expense(uuid)
  from public, anon;
grant execute on function
  public.process_my_recurring_expenses(date),
  public.save_recurring_expense(uuid, text, numeric, uuid, text, integer, date, date, boolean, boolean, date),
  public.delete_recurring_expense(uuid)
  to authenticated;

-- Daily server-side run (00:30 UTC). Requires the pg_cron extension
-- (Supabase Dashboard → Database → Extensions). Without it, the app still
-- registers due expenses every time the user opens it.
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('expenso-recurring-expenses', '30 0 * * *', 'select public.process_all_recurring_expenses()');
  end if;
end;
$$;

-- =====================================================================
-- 2. Expenses paid by others ("spent on me")
--
-- Money family or friends spent on the user. Kept in its own table so it never
-- counts towards the user's own expenses, budgets or balances.
-- =====================================================================

create table if not exists public.expenses_paid_by_others (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  paid_by text not null check (char_length(btrim(paid_by)) between 1 and 80),
  tag text check (tag is null or char_length(tag) between 1 and 40),
  description text not null check (char_length(btrim(description)) between 1 and 200),
  amount numeric(12, 2) not null check (amount > 0),
  date date not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists expenses_paid_by_others_user_date_idx
  on public.expenses_paid_by_others (user_id, date desc);

create or replace function public.touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists expenses_paid_by_others_touch on public.expenses_paid_by_others;
create trigger expenses_paid_by_others_touch
  before update on public.expenses_paid_by_others
  for each row execute function public.touch_updated_at();

alter table public.expenses_paid_by_others enable row level security;
drop policy if exists "users manage own paid-for-me entries" on public.expenses_paid_by_others;
create policy "users manage own paid-for-me entries" on public.expenses_paid_by_others
  for all to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());
revoke all on public.expenses_paid_by_others from anon;
grant select, insert, update, delete on public.expenses_paid_by_others to authenticated;
