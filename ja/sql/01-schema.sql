-- コールドデータのデモ: 小さなサポート窓口の古いチケットを、データベースから
-- 非公開の Storage バケットにある月ごとの JSON ファイルへ移す。
-- SQL エディタで1回実行する（再実行しても安全）。続けて 02-demo-data.sql と 03-demo-users.sql。

-- 1) 誰がスタッフか。Data API に公開されないスキーマに置く。
create schema if not exists cold_private;
grant usage on schema cold_private to authenticated;

create table if not exists cold_private.staff (
  user_id uuid primary key references auth.users (id) on delete cascade,
  display_name text not null
);
alter table cold_private.staff enable row level security; -- ポリシーなし: ページからは読めない

create or replace function cold_private.is_staff()
returns boolean language sql stable security definer set search_path = ''
as $$ select exists (select 1 from cold_private.staff where user_id = (select auth.uid())) $$;
revoke all on function cold_private.is_staff() from public, anon;
grant execute on function cold_private.is_staff() to authenticated;

-- 2) サポートチケット（増え続けるデータ）。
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
-- insert/update/delete のポリシーはなし: デモデータは SQL エディタから書き込み、
-- アーカイブ済みの行は下の cold_delete_archived() だけが消す。

-- 3) アーカイブファイル1つにつき1行（ファイルを開く前に探す索引）。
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
-- 書き込むのは下の関数だけ。

-- 4) 棚卸し用のラベル: 各テーブル／バケットがどれだけ使われているか、いつ消してよいか。
create table if not exists public.cold_labels (
  item text primary key,              -- 例: 'public.support_tickets' や 'bucket:ticket-files'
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

-- 5) 棚卸し: public の全テーブルと全バケットの大きさ。スタッフ専用。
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
           case when c.reltuples >= 0 then c.reltuples::bigint end, -- -1 = 一度も ANALYZE されていない: 0 ではなく不明
           null::bigint
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p')
    union all
    select 'bucket', 'bucket:' || o.bucket_id,
           coalesce(sum((o.metadata->>'size')::bigint), 0)::bigint, -- bigint の sum() は numeric になる
           null, null, null, count(*)
    from storage.objects o
    group by o.bucket_id;
end;
$$;
revoke all on function public.cold_inventory() from public, anon;
grant execute on function public.cold_inventory() to authenticated;

-- 6) N か月より古いクローズ済みチケットの月（アーカイブの候補）。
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

-- 7) アーカイブ済みの月を1つ消す。次の条件がそろわなければ断る:
--    - 呼び出した人がスタッフである、
--    - アーカイブファイルが非公開バケットにある、
--    - テーブルに残っている行数が、ファイルに書いた行数と同じである。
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

  -- 小さな窓口の1か月分は数千行なので、ここでは1文で問題ない。
  -- 何百万行もあるなら、代わりにスクリプトから小分けに消す（sql/howto/05-batch-delete.sql を参照）。
  delete from public.support_tickets
  where status = 'closed'
    and created_at >= p_month and created_at < p_month + interval '1 month';
  get diagnostics deleted = row_count;
  -- 上の数え直しとこの削除のあいだに増えた行は、ファイルに入っていない。全部取り消す（例外で、削除も索引の行も元に戻る）。
  if deleted <> p_row_count then
    raise exception 'row count changed during the delete: % deleted, % in the file. Export again.', deleted, p_row_count;
  end if;
  return deleted;
end;
$$;
revoke all on function public.cold_delete_archived(date, integer, text, text, integer) from public, anon;
grant execute on function public.cold_delete_archived(date, integer, text, text, integer) to authenticated;

-- 8) アーカイブのファイルを削除済みとして記録する（ファイル自体は Storage API で消す）。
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

-- 9) 「アーカイブした人」の表示名。メンバー専用。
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

-- 10) 非公開バケット2つとそのポリシー: スタッフはアップロード・読み出し・削除ができる。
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
-- ファイルの上書き（upsert: true でのアップロード）には UPDATE ポリシーも必要。許可するのは
-- ticket-files だけ: cold-archive のアーカイブファイルは決して上書きしない。
drop policy if exists "ticket files: staff overwrite" on storage.objects;
create policy "ticket files: staff overwrite" on storage.objects
  for update to authenticated
  using (bucket_id = 'ticket-files' and (select cold_private.is_staff()))
  with check (bucket_id = 'ticket-files' and (select cold_private.is_staff()));
