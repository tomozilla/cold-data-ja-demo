-- Which tables are big? Table data, indexes, and the total (TOAST included in table_size).
select c.relname as table_name,
       pg_size_pretty(pg_table_size(c.oid))          as table_size,
       pg_size_pretty(pg_indexes_size(c.oid))        as index_size,
       pg_size_pretty(pg_total_relation_size(c.oid)) as total_size,
       c.reltuples::bigint                           as rows_estimate
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind = 'r'
order by pg_total_relation_size(c.oid) desc
limit 5;
