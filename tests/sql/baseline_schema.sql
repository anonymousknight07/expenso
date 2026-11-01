-- Test fixture only — NOT a migration.
-- A minimal stand-in for the Supabase environment plus the existing Expenso
-- tables, reconstructed from how the app queries them (the production schema
-- predates this repo's migrations folder). It lets the new migrations run
-- against real Postgres (PGlite) with RLS and auth.uid() behaving as in Supabase.

create role anon nologin;
create role authenticated nologin;

create schema if not exists auth;
grant usage on schema auth to anon, authenticated;
grant usage on schema public to anon, authenticated;

create table auth.users (
  id uuid primary key default gen_random_uuid(),
  email text unique
);

create or replace function auth.uid() returns uuid
language sql stable
as $$
  select nullif(current_setting('request.jwt.claims', true)::jsonb ->> 'sub', '')::uuid
$$;
grant execute on function auth.uid() to anon, authenticated;

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  first_name text,
  last_name text,
  avatar_url text,
  xp integer default 0,
  level integer default 1,
  health_score integer
);

create table public.expense_categories (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  color text,
  user_id uuid references auth.users (id),
  created_at timestamptz default now()
);

create table public.expenses (
  id uuid primary key default gen_random_uuid(),
  amount numeric not null,
  description text,
  date date not null,
  user_id uuid not null references auth.users (id),
  category_id uuid,
  created_at timestamptz default now()
);

create table public.expense_category_mappings (
  id uuid primary key default gen_random_uuid(),
  expense_id uuid references public.expenses (id) on delete cascade,
  category_id uuid references public.expense_categories (id),
  user_id uuid references auth.users (id)
);

create table public.income_categories (
  id uuid primary key default gen_random_uuid(),
  name text not null
);

create table public.income (
  id uuid primary key default gen_random_uuid(),
  amount numeric not null default 0,
  in_hand_amount numeric,
  description text,
  date date not null,
  category_id uuid references public.income_categories (id),
  is_holiday boolean default false,
  holiday_type text,
  holiday_reason text,
  user_id uuid references auth.users (id),
  created_at timestamptz default now()
);

create table public.budgets (
  id uuid primary key default gen_random_uuid(),
  category_id uuid references public.expense_categories (id),
  amount numeric not null,
  spent numeric default 0,
  month date not null,
  notification_threshold numeric,
  user_id uuid references auth.users (id)
);

-- Supabase grants table privileges to API roles; RLS does the row filtering
grant select, insert, update, delete on all tables in schema public to authenticated;

alter table public.expenses enable row level security;
alter table public.income enable row level security;
alter table public.expense_categories enable row level security;
alter table public.expense_category_mappings enable row level security;
alter table public.budgets enable row level security;
create policy own_expenses on public.expenses for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy own_income on public.income for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy own_categories on public.expense_categories for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy own_mappings on public.expense_category_mappings for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy own_budgets on public.budgets for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
