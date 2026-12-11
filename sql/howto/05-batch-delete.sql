-- For big tables: delete in batches of 5,000 rows and run the statement again until it
-- reports 0 rows (each run is its own short transaction). Only delete what is archived!
delete from public.support_tickets
where id in (
  select id from public.support_tickets
  where status = 'closed' and created_at < '2025-01-01'
  limit 5000
);
