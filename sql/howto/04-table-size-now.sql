-- Size of the tickets table and of the whole database, right now.
select pg_size_pretty(pg_total_relation_size('public.support_tickets')) as tickets_total,
       (select count(*) from public.support_tickets)                     as rows_left,
       pg_size_pretty(pg_database_size(current_database()))              as database_size;
