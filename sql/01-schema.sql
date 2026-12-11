-- Cold data demo: a small support desk whose old tickets move from the database
-- into monthly JSON files in a private Storage bucket.
-- Run once in the SQL editor (safe to re-run). Then 02-demo-data.sql and 03-demo-users.sql.

-- 1) Who is staff. Kept in a schema the Data API does not expose.
create schema if not exists cold_private;
grant usage on schema cold_private to authenticated;

create table if not exists cold_private.staff (
  user_id uuid primary key references auth.users (id) on delete cascade,
  display_name text not null
);
alter table cold_private.staff enable row level security; -- no policies: not readable from the page

create or replace function cold_private.is_staff()
returns boolean language sql stable security definer set search_path = ''
as $$ select exists (select 1 from cold_private.staff where user_id = (select auth.uid())) $$;
revoke all on function cold_private.is_staff() from public, anon;
grant execute on function cold_private.is_staff() to authenticated;

-- 2) The support tickets (the data that keeps growing).
create table if not exists public.support_tickets (
  id bigint generated always as identity primary key,
  customer text not null,
  subject text not null,
  body text not null,
  status text not null default 'open' check (status in ('open', 'closed')),
  created_at timestamptz not null default now(),
  closed_at timestamptz
);
create index if not exists support_tickets_created_at_idx on public.support_tickets (created_at);
alter table public.support_tickets enable row level security;
drop policy if exists "tickets: staff read" on public.support_tickets;
create policy "tickets: staff read" on public.support_tickets
  for select to authenticated using ((select cold_private.is_staff()));
-- No insert/update/delete policies: the demo data is written from the SQL editor,
-- and archived rows are deleted only by cold_delete_archived() below.

-- 3) One row per archive file (the index you search before opening a file).
create table if not exists public.cold_archives (
  id bigint generated always as identity primary key,
  table_name text not null default 'support_tickets',
  month date not null,
  row_count integer not null,
  sha256 text not null,
  path text not null,
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  delete_after date not null,
  files_deleted_at timestamptz,
  unique (table_name, month)
);
alter table public.cold_archives enable row level security;
drop policy if exists "archives: staff read" on public.cold_archives;
create policy "archives: staff read" on public.cold_archives
  for select to authenticated using ((select cold_private.is_staff()));
-- Written only by the functions below.

-- 4) Labels for the inventory: how hot each table/bucket is and when it may go.
create table if not exists public.cold_labels (
  item text primary key,              -- e.g. 'public.support_tickets' or 'bucket:ticket-files'
  tier text not null default 'hot' check (tier in ('hot', 'warm', 'delete')),
  delete_after date,
  note text not null default '',
  updated_by uuid default auth.uid() references auth.users (id) on delete set null,
  updated_at timestamptz not null default now()
);
alter table public.cold_labels enable row level security;
drop policy if exists "labels: staff read" on public.cold_labels;
create policy "labels: staff read" on public.cold_labels
  for select to authenticated using ((select cold_private.is_staff()));
drop policy if exists "labels: staff write" on public.cold_labels;
create policy "labels: staff write" on public.cold_labels
  for insert to authenticated with check ((select cold_private.is_staff()));
drop policy if exists "labels: staff update" on public.cold_labels;
create policy "labels: staff update" on public.cold_labels
  for update to authenticated
  using ((select cold_private.is_staff())) with check ((select cold_private.is_staff()));

create or replace function cold_private.touch()
returns trigger language plpgsql set search_path = ''
as $$ begin new.updated_by := (select auth.uid()); new.updated_at := now(); return new; end; $$;
drop trigger if exists cold_labels_touch on public.cold_labels;
create trigger cold_labels_touch before insert or update on public.cold_labels
  for each row execute function cold_private.touch();

-- 5) Inventory: size of every table in public and of every bucket. Staff only.
create or replace function public.cold_inventory()
returns table (kind text, item text, total_bytes bigint, table_bytes bigint,
               index_bytes bigint, row_estimate bigint, object_count bigint)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not cold_private.is_staff() then
    raise exception 'staff only' using errcode = '42501';
  end if;
  return query
    select 'table', format('%I.%I', n.nspname, c.relname),
           pg_catalog.pg_total_relation_size(c.oid),
           pg_catalog.pg_table_size(c.oid),
           pg_catalog.pg_indexes_size(c.oid),
           case when c.reltuples >= 0 then c.reltuples::bigint end, -- -1 = never analyzed: unknown, not 0
           null::bigint
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p')
    union all
    select 'bucket', 'bucket:' || o.bucket_id,
           coalesce(sum((o.metadata->>'size')::bigint), 0)::bigint, -- sum() of bigint is numeric
           null, null, null, count(*)
    from storage.objects o
    group by o.bucket_id;
end;
$$;
revoke all on function public.cold_inventory() from public, anon;
grant execute on function public.cold_inventory() to authenticated;

-- 6) Months of closed tickets older than N months (candidates for the archive).
create or replace function public.cold_archivable_months(min_age_months integer default 6)
returns table (month date, row_count bigint)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not cold_private.is_staff() then
    raise exception 'staff only' using errcode = '42501';
  end if;
  return query
    select date_trunc('month', t.created_at)::date, count(*)
    from public.support_tickets t
    where t.status = 'closed'
      and t.created_at < date_trunc('month', now()) - make_interval(months => min_age_months)
    group by 1
    order by 1;
end;
$$;
revoke all on function public.cold_archivable_months(integer) from public, anon;
grant execute on function public.cold_archivable_months(integer) to authenticated;

-- 7) Delete one archived month. Refuses unless:
--    - the caller is staff,
--    - the archive file exists in the private bucket,
--    - the number of rows still in the table equals the number written to the file.
create or replace function public.cold_delete_archived(
  p_month date, p_row_count integer, p_sha256 text, p_path text, p_keep_months integer default 36)
returns integer
language plpgsql volatile security definer set search_path = ''
as $$
declare
  current_count integer;
  deleted integer;
begin
  if not cold_private.is_staff() then
    raise exception 'staff only' using errcode = '42501';
  end if;
  if p_path not like 'support_tickets/' || to_char(p_month, 'YYYY-MM') || '/%' then
    raise exception 'archive path % does not belong to %', p_path, to_char(p_month, 'YYYY-MM');
  end if;
  if not exists (select 1 from storage.objects where bucket_id = 'cold-archive' and name = p_path) then
    raise exception 'archive file % not found in cold-archive', p_path;
  end if;
  select count(*) into current_count
  from public.support_tickets
  where status = 'closed'
    and created_at >= p_month and created_at < p_month + interval '1 month';
  if current_count <> p_row_count then
    raise exception 'row count changed: % in the table, % in the file. Export again.', current_count, p_row_count;
  end if;

  insert into public.cold_archives (month, row_count, sha256, path, delete_after)
  values (p_month, p_row_count, p_sha256, p_path, (p_month + make_interval(months => p_keep_months))::date);

  -- One month of a small desk is a few thousand rows, so one statement is fine here.
  -- For millions of rows, delete in batches from a script instead (see sql/howto/05-batch-delete.sql).
  delete from public.support_tickets
  where status = 'closed'
    and created_at >= p_month and created_at < p_month + interval '1 month';
  get diagnostics deleted = row_count;
  -- A row that arrived between the count above and this delete is not in the file: undo everything (the exception rolls back the delete and the index row).
  if deleted <> p_row_count then
    raise exception 'row count changed during the delete: % deleted, % in the file. Export again.', deleted, p_row_count;
  end if;
  return deleted;
end;
$$;
revoke all on function public.cold_delete_archived(date, integer, text, text, integer) from public, anon;
grant execute on function public.cold_delete_archived(date, integer, text, text, integer) to authenticated;

-- 8) Mark an archive's file as deleted (the file itself is removed through the Storage API).
create or replace function public.cold_mark_files_deleted(p_id bigint)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
begin
  if not cold_private.is_staff() then
    raise exception 'staff only' using errcode = '42501';
  end if;
  if exists (select 1 from public.cold_archives a
             join storage.objects o on o.bucket_id = 'cold-archive' and o.name = a.path
             where a.id = p_id) then
    raise exception 'the file still exists; remove it through the Storage API first';
  end if;
  update public.cold_archives set files_deleted_at = now() where id = p_id;
end;
$$;
revoke all on function public.cold_mark_files_deleted(bigint) from public, anon;
grant execute on function public.cold_mark_files_deleted(bigint) to authenticated;

-- 9) Display names for "archived by", members only.
create or replace function public.cold_staff_names()
returns table (user_id uuid, display_name text)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not cold_private.is_staff() then
    raise exception 'staff only' using errcode = '42501';
  end if;
  return query select s.user_id, s.display_name from cold_private.staff s;
end;
$$;
revoke all on function public.cold_staff_names() from public, anon;
grant execute on function public.cold_staff_names() to authenticated;

-- 10) Two private buckets and their policies: staff may upload, read and delete.
insert into storage.buckets (id, name, public)
values ('cold-archive', 'cold-archive', false), ('ticket-files', 'ticket-files', false)
on conflict (id) do nothing;

drop policy if exists "cold buckets: staff read" on storage.objects;
create policy "cold buckets: staff read" on storage.objects
  for select to authenticated
  using (bucket_id in ('cold-archive', 'ticket-files') and (select cold_private.is_staff()));
drop policy if exists "cold buckets: staff upload" on storage.objects;
create policy "cold buckets: staff upload" on storage.objects
  for insert to authenticated
  with check (bucket_id in ('cold-archive', 'ticket-files') and (select cold_private.is_staff()));
drop policy if exists "cold buckets: staff delete" on storage.objects;
create policy "cold buckets: staff delete" on storage.objects
  for delete to authenticated
  using (bucket_id in ('cold-archive', 'ticket-files') and (select cold_private.is_staff()));
-- Overwriting a file (upload with upsert: true) also needs an UPDATE policy. Allowed for
-- ticket-files only: archive files in cold-archive are never overwritten.
drop policy if exists "ticket files: staff overwrite" on storage.objects;
create policy "ticket files: staff overwrite" on storage.objects
  for update to authenticated
  using (bucket_id = 'ticket-files' and (select cold_private.is_staff()))
  with check (bucket_id = 'ticket-files' and (select cold_private.is_staff()));
