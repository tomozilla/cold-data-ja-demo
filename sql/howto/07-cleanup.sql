-- Remove the demo.
-- 1) First delete the files in cold-archive and ticket-files through the Storage API or the
--    dashboard (Storage -> bucket -> select all -> Delete). A SQL delete on storage.objects is
--    refused ("Direct deletion from storage tables is not allowed").
-- 2) Run this file.
-- 3) Delete the two empty buckets in the dashboard, and the demo users in Authentication -> Users.
drop function if exists public.cold_inventory();
drop function if exists public.cold_archivable_months(integer);
drop function if exists public.cold_delete_archived(date, integer, text, text, integer);
drop function if exists public.cold_mark_files_deleted(bigint);
drop function if exists public.cold_staff_names();
drop table if exists public.cold_labels;
drop table if exists public.cold_archives;
drop table if exists public.support_tickets;
drop policy if exists "cold buckets: staff read" on storage.objects;
drop policy if exists "cold buckets: staff upload" on storage.objects;
drop policy if exists "cold buckets: staff delete" on storage.objects;
drop policy if exists "ticket files: staff overwrite" on storage.objects;
drop schema if exists cold_private cascade;
