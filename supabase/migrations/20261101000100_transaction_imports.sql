-- =====================================================================
-- Statement / Google Pay transaction import
--
-- Google Pay has no public API for a consumer's transaction history, so
-- users upload an export (Google Pay "Get statement" PDF, Google Takeout,
-- or a bank statement CSV/XLSX). The browser parses the file, the user
-- reviews it, and this RPC writes the selected rows.
--
-- Duplicate protection
--   * Every imported row gets an import_fingerprint:
--       ref:<type>:<reference id>                       when a UPI/bank ref exists
--       txn:<type>:<date>:<amount>:<merchant>:<n>       otherwise (n = nth identical
--                                                        row in the same file)
--   * A partial UNIQUE index on (user_id, import_fingerprint) makes a second
--     upload of the same (or an overlapping) statement a no-op, even when two
--     uploads race each other.
--   * Rows imported earlier by UPI Sync (ref kept in the description) are also
--     detected.
-- =====================================================================

create table if not exists public.transaction_imports (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  source text not null check (source in ('google_pay_statement', 'google_takeout', 'bank_statement', 'upi_sms')),
  file_name text check (file_name is null or char_length(file_name) <= 255),
  file_hash text check (file_hash is null or file_hash ~ '^[0-9a-f]{64}$'),
  status text not null default 'processing' check (status in ('processing', 'completed', 'partial', 'failed', 'undone')),
  total_rows integer not null default 0 check (total_rows >= 0),
  imported_count integer not null default 0 check (imported_count >= 0),
  duplicate_count integer not null default 0 check (duplicate_count >= 0),
  failed_count integer not null default 0 check (failed_count >= 0),
  created_at timestamptz not null default now(),
  completed_at timestamptz
);
create index if not exists transaction_imports_user_idx on public.transaction_imports (user_id, created_at desc);

alter table public.transaction_imports enable row level security;
drop policy if exists "users read own imports" on public.transaction_imports;
create policy "users read own imports" on public.transaction_imports
  for select to authenticated using (user_id = auth.uid());
revoke insert, update, delete, truncate on public.transaction_imports from anon, authenticated;
revoke all on public.transaction_imports from anon;
grant select on public.transaction_imports to authenticated;

-- Source tracking on the existing transaction tables (nullable: manual entries are unaffected)
alter table public.expenses
  add column if not exists import_id uuid references public.transaction_imports (id) on delete set null,
  add column if not exists source text,
  add column if not exists external_ref text,
  add column if not exists merchant text,
  add column if not exists payment_method text,
  add column if not exists import_fingerprint text;

alter table public.income
  add column if not exists import_id uuid references public.transaction_imports (id) on delete set null,
  add column if not exists source text,
  add column if not exists external_ref text,
  add column if not exists merchant text,
  add column if not exists payment_method text,
  add column if not exists import_fingerprint text;

create unique index if not exists expenses_user_import_fingerprint_idx
  on public.expenses (user_id, import_fingerprint) where import_fingerprint is not null;
create unique index if not exists income_user_import_fingerprint_idx
  on public.income (user_id, import_fingerprint) where import_fingerprint is not null;
create index if not exists expenses_import_idx on public.expenses (import_id) where import_id is not null;
create index if not exists income_import_idx on public.income (import_id) where import_id is not null;
create index if not exists expenses_user_date_idx on public.expenses (user_id, date);
create index if not exists income_user_date_idx on public.income (user_id, date);

/** Deterministic duplicate key for an imported row (see header). */
create or replace function public.transaction_import_fingerprint(
  p_type text, p_date date, p_amount numeric, p_merchant text, p_external_ref text, p_occurrence integer
) returns text
language sql
immutable
as $$
  select case
    when nullif(btrim(coalesce(p_external_ref, '')), '') is not null then
      'ref:' || p_type || ':' || lower(regexp_replace(p_external_ref, '\s+', '', 'g'))
    else
      'txn:' || p_type || ':' || to_char(p_date, 'YYYY-MM-DD') || ':' ||
      to_char(p_amount, 'FM999999999990.00') || ':' ||
      left(btrim(regexp_replace(lower(coalesce(p_merchant, '')), '[^a-z0-9]+', ' ', 'g')), 60) || ':' ||
      greatest(coalesce(p_occurrence, 1), 1)::text
  end;
$$;

/**
 * Imports up to 500 reviewed rows for the signed-in user. Call repeatedly with
 * the returned import_id to import larger files in chunks.
 *
 * Row shape: {
 *   row_key, type: 'expense'|'income', amount, date: 'YYYY-MM-DD', description,
 *   merchant?, external_ref?, payment_method?, occurrence?,
 *   category_name? (expense), income_category_id? (income)
 * }
 * Each row is processed in its own sub-transaction: a bad row is reported as
 * failed without rolling back the others.
 */
create or replace function public.import_transactions(
  p_import_id uuid,
  p_source text,
  p_file_name text,
  p_file_hash text,
  p_rows jsonb
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_import_id uuid := p_import_id;
  v_row jsonb;
  v_results jsonb := '[]'::jsonb;
  v_type text;
  v_amount numeric;
  v_date date;
  v_desc text;
  v_merchant text;
  v_ref text;
  v_method text;
  v_fp text;
  v_cat_name text;
  v_cat_id uuid;
  v_income_cat uuid;
  v_record_id uuid;
  v_imported int := 0;
  v_dupes int := 0;
  v_failed int := 0;
  v_status text;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    raise exception 'rows must be an array' using errcode = '22023';
  end if;
  if jsonb_array_length(p_rows) > 500 then
    raise exception 'Import at most 500 rows per request' using errcode = '22023';
  end if;

  if v_import_id is null then
    insert into public.transaction_imports (user_id, source, file_name, file_hash)
    values (v_uid, p_source, left(p_file_name, 255), lower(p_file_hash))
    returning id into v_import_id;
  else
    perform 1 from public.transaction_imports
    where id = v_import_id and user_id = v_uid and status <> 'undone'
    for update;
    if not found then
      raise exception 'Import not found' using errcode = 'P0002';
    end if;
  end if;

  for v_row in select * from jsonb_array_elements(p_rows) loop
    begin
      v_type := v_row ->> 'type';
      if v_type not in ('expense', 'income') then
        raise exception 'type must be expense or income';
      end if;
      v_amount := (v_row ->> 'amount')::numeric;
      if v_amount is null or v_amount <= 0 then
        raise exception 'amount must be greater than zero';
      end if;
      if v_amount <> round(v_amount, 2) then
        raise exception 'amount has more than 2 decimals';
      end if;
      v_date := (v_row ->> 'date')::date;
      if v_date is null or v_date > current_date + 1 or v_date < date '2000-01-01' then
        raise exception 'date is missing or out of range';
      end if;
      v_merchant := nullif(left(btrim(coalesce(v_row ->> 'merchant', '')), 120), '');
      v_desc := left(btrim(coalesce(nullif(v_row ->> 'description', ''), v_merchant, '')), 200);
      if v_desc = '' then
        raise exception 'description is required';
      end if;
      v_ref := nullif(left(btrim(coalesce(v_row ->> 'external_ref', '')), 64), '');
      v_method := nullif(left(btrim(coalesce(v_row ->> 'payment_method', '')), 80), '');
      v_fp := public.transaction_import_fingerprint(
        v_type, v_date, v_amount, coalesce(v_merchant, v_desc), v_ref,
        coalesce((v_row ->> 'occurrence')::int, 1)
      );

      -- Already present? (this or an earlier import, or a legacy UPI Sync row with the ref in its description)
      if (v_type = 'expense' and exists (
            select 1 from public.expenses
            where user_id = v_uid
              and (import_fingerprint = v_fp
                   or (v_ref is not null and import_fingerprint is null and description ilike '%Ref ' || v_ref || '%'))))
         or (v_type = 'income' and exists (
            select 1 from public.income
            where user_id = v_uid
              and (import_fingerprint = v_fp
                   or (v_ref is not null and import_fingerprint is null and description ilike '%Ref ' || v_ref || '%')))) then
        v_dupes := v_dupes + 1;
        v_results := v_results || jsonb_build_object('row_key', v_row -> 'row_key', 'status', 'duplicate');
        continue;
      end if;

      if v_type = 'expense' then
        insert into public.expenses (amount, description, date, user_id, import_id, source, external_ref, merchant, payment_method, import_fingerprint)
        values (v_amount, v_desc, v_date, v_uid, v_import_id, p_source, v_ref, v_merchant, v_method, v_fp)
        returning id into v_record_id;

        v_cat_name := nullif(left(btrim(coalesce(v_row ->> 'category_name', '')), 60), '');
        if v_cat_name is not null then
          select id into v_cat_id from public.expense_categories
          where user_id = v_uid and lower(name) = lower(v_cat_name)
          order by id limit 1;
          if v_cat_id is null then
            insert into public.expense_categories (name, color, user_id)
            values (v_cat_name, '#64748b', v_uid)
            returning id into v_cat_id;
          end if;
          insert into public.expense_category_mappings (expense_id, category_id, user_id)
          values (v_record_id, v_cat_id, v_uid);

          -- Keep budgets.spent in step, as manual entry does
          update public.budgets
          set spent = coalesce(spent, 0) + v_amount
          where user_id = v_uid and category_id = v_cat_id
            and left(month::text, 7) = to_char(v_date, 'YYYY-MM');
        end if;
      else
        v_income_cat := null;
        if nullif(v_row ->> 'income_category_id', '') is not null then
          select id into v_income_cat from public.income_categories
          where id = (v_row ->> 'income_category_id')::uuid;
        end if;
        insert into public.income (amount, in_hand_amount, description, date, is_holiday, category_id, user_id,
                                   import_id, source, external_ref, merchant, payment_method, import_fingerprint)
        values (v_amount, v_amount, v_desc, v_date, false, v_income_cat, v_uid,
                v_import_id, p_source, v_ref, v_merchant, v_method, v_fp)
        returning id into v_record_id;
      end if;

      v_imported := v_imported + 1;
      v_results := v_results || jsonb_build_object('row_key', v_row -> 'row_key', 'status', 'imported', 'record_id', v_record_id);
    exception
      when unique_violation then
        -- A concurrent upload inserted the same transaction first
        v_dupes := v_dupes + 1;
        v_results := v_results || jsonb_build_object('row_key', v_row -> 'row_key', 'status', 'duplicate');
      when others then
        v_failed := v_failed + 1;
        v_results := v_results || jsonb_build_object('row_key', v_row -> 'row_key', 'status', 'failed', 'error', sqlerrm);
    end;
  end loop;

  update public.transaction_imports
  set total_rows = total_rows + jsonb_array_length(p_rows),
      imported_count = imported_count + v_imported,
      duplicate_count = duplicate_count + v_dupes,
      failed_count = failed_count + v_failed,
      completed_at = now()
  where id = v_import_id
  returning case
    when failed_count > 0 and imported_count + duplicate_count > 0 then 'partial'
    when failed_count > 0 then 'failed'
    else 'completed' end
  into v_status;
  update public.transaction_imports set status = v_status where id = v_import_id;

  return jsonb_build_object(
    'import_id', v_import_id,
    'status', v_status,
    'imported', v_imported,
    'duplicates', v_dupes,
    'failed', v_failed,
    'results', v_results
  );
end;
$$;

/** Removes every transaction created by one import (the user's own only) and marks it undone. */
create or replace function public.undo_transaction_import(p_import_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_expenses int;
  v_income int;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;
  perform 1 from public.transaction_imports where id = p_import_id and user_id = v_uid for update;
  if not found then
    raise exception 'Import not found' using errcode = 'P0002';
  end if;

  -- Reverse budget "spent" for categorised imported expenses
  update public.budgets b
  set spent = greatest(0, coalesce(b.spent, 0) - x.total)
  from (
    select m.category_id, left(e.date::text, 7) as ym, sum(e.amount) as total
    from public.expenses e
    join public.expense_category_mappings m on m.expense_id = e.id
    where e.import_id = p_import_id and e.user_id = v_uid
    group by m.category_id, left(e.date::text, 7)
  ) x
  where b.user_id = v_uid and b.category_id = x.category_id and left(b.month::text, 7) = x.ym;

  delete from public.expense_category_mappings m
  using public.expenses e
  where m.expense_id = e.id and e.import_id = p_import_id and e.user_id = v_uid;
  delete from public.expenses where import_id = p_import_id and user_id = v_uid;
  get diagnostics v_expenses = row_count;
  delete from public.income where import_id = p_import_id and user_id = v_uid;
  get diagnostics v_income = row_count;

  update public.transaction_imports set status = 'undone' where id = p_import_id;
  return jsonb_build_object('expenses_removed', v_expenses, 'income_removed', v_income);
end;
$$;

revoke execute on function public.import_transactions(uuid, text, text, text, jsonb) from public, anon;
revoke execute on function public.undo_transaction_import(uuid) from public, anon;
grant execute on function public.import_transactions(uuid, text, text, text, jsonb) to authenticated;
grant execute on function public.undo_transaction_import(uuid) to authenticated;
