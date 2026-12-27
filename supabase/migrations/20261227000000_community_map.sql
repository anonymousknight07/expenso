-- =====================================================================
-- The homepage globe and the live leaderboard.
--
-- user_countries        which country each real account was last seen in.
--                       Nobody can read this table through the API.
-- community_countries   how many people per country. Public, totals only,
--                       kept by a trigger, so it can't be edited by clients.
-- leaderboard_pulse     one row whose timestamp moves when anyone's XP does.
--                       Browsers watch it and then re-read the leaderboard,
--                       so profile rows themselves are never broadcast.
-- =====================================================================

create table if not exists public.user_countries (
  user_id uuid primary key references auth.users (id) on delete cascade,
  country_code text not null check (country_code ~ '^[A-Z]{2}$'),
  updated_at timestamptz not null default now()
);

create table if not exists public.community_countries (
  country_code text primary key check (country_code ~ '^[A-Z]{2}$'),
  people integer not null default 0 check (people >= 0)
);

create table if not exists public.leaderboard_pulse (
  id smallint primary key default 1 check (id = 1),
  changed_at timestamptz not null default clock_timestamp()
);
insert into public.leaderboard_pulse (id) values (1) on conflict do nothing;

alter table public.user_countries enable row level security;
alter table public.community_countries enable row level security;
alter table public.leaderboard_pulse enable row level security;

drop policy if exists "anyone can read country totals" on public.community_countries;
create policy "anyone can read country totals" on public.community_countries
  for select to anon, authenticated using (true);

drop policy if exists "signed-in users can watch the pulse" on public.leaderboard_pulse;
create policy "signed-in users can watch the pulse" on public.leaderboard_pulse
  for select to authenticated using (true);

revoke all on table public.user_countries, public.community_countries, public.leaderboard_pulse
  from public, anon, authenticated;
grant select on table public.community_countries to anon, authenticated;
grant select on table public.leaderboard_pulse to authenticated;

-- ── Country totals ───────────────────────────────────────────────────
create or replace function public._count_user_country()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if tg_op in ('UPDATE', 'DELETE') then
    update public.community_countries
    set people = greatest(people - 1, 0)
    where country_code = old.country_code;
  end if;
  if tg_op in ('INSERT', 'UPDATE') then
    insert into public.community_countries as c (country_code, people)
    values (new.country_code, 1)
    on conflict (country_code) do update set people = c.people + 1;
  end if;
  return null;
end;
$$;

drop trigger if exists count_user_country on public.user_countries;
create trigger count_user_country
  after insert or delete or update of country_code on public.user_countries
  for each row execute function public._count_user_country();

-- Called by the app when a signed-in user opens it.
create or replace function public.set_my_country(p_country text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := public._require_user();
  v_country text := upper(btrim(coalesce(p_country, '')));
begin
  -- XX and ZZ are what networks send when they don't know the country.
  if v_country !~ '^[A-Z]{2}$' or v_country in ('XX', 'ZZ') then
    raise exception 'Unknown country code' using errcode = '22023';
  end if;
  insert into public.user_countries as u (user_id, country_code)
  values (v_uid, v_country)
  on conflict (user_id) do update
    set country_code = excluded.country_code, updated_at = now()
    where u.country_code <> excluded.country_code;
end;
$$;

-- ── Leaderboard pulse ────────────────────────────────────────────────
create or replace function public._pulse_leaderboard()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  update public.leaderboard_pulse set changed_at = clock_timestamp() where id = 1;
  return null;
end;
$$;

drop trigger if exists pulse_leaderboard_change on public.profiles;
create trigger pulse_leaderboard_change
  after update on public.profiles
  for each row
  when (
    (old.xp, old.level, old.first_name, old.last_name, old.avatar_url)
      is distinct from (new.xp, new.level, new.first_name, new.last_name, new.avatar_url)
  )
  execute function public._pulse_leaderboard();

drop trigger if exists pulse_leaderboard_join on public.profiles;
create trigger pulse_leaderboard_join
  after insert or delete on public.profiles
  for each row execute function public._pulse_leaderboard();

revoke all on function
  public._count_user_country(),
  public._pulse_leaderboard(),
  public.set_my_country(text)
from public, anon, authenticated;
grant execute on function public.set_my_country(text) to authenticated;

-- Send live changes of the two public tables to browsers (Supabase Realtime).
do $$
declare
  t text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime' and not puballtables) then
    foreach t in array array['community_countries', 'leaderboard_pulse'] loop
      if not exists (
        select 1 from pg_publication_tables
        where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
      ) then
        execute format('alter publication supabase_realtime add table public.%I', t);
      end if;
    end loop;
  end if;
end;
$$;
