-- Fake support tickets: 30,000 rows spread over the last 24 months, each with a long body
-- (about 1.6 KB of random text), so the table is big enough to measure.
-- All customers and texts are fictional. Run once.
insert into public.support_tickets (customer, subject, body, status, created_at, closed_at)
select
  'Customer ' || lpad((1 + (random() * 499)::int)::text, 3, '0') || ' (fictional)',
  (array['Cannot sign in', 'Invoice question', 'Export is slow', 'Change of address', 'Bug report', 'Feature request'])[1 + (random() * 5)::int],
  (select string_agg(md5(random()::text || g || i), ' ') from generate_series(1, 48) i),
  case when is_closed then 'closed' else 'open' end,
  created,
  case when is_closed then created + make_interval(days => (random() * 10)::int) end
from (
  select g, created, (created < now() - interval '1 month' or random() < 0.7) as is_closed
  from (select g, now() - (random() * interval '730 days') as created
        from generate_series(1, 30000) g) x
) s;

select count(*) as tickets,
       count(*) filter (where status = 'closed') as closed,
       min(created_at)::date as oldest,
       pg_size_pretty(pg_total_relation_size('public.support_tickets')) as total_size
from public.support_tickets;
