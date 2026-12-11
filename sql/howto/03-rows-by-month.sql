-- How old is the data? Closed tickets per month (the archive candidates are the old ones).
select date_trunc('month', created_at)::date as month,
       count(*) filter (where status = 'closed') as closed,
       count(*) filter (where status = 'open')   as open
from public.support_tickets
group by 1
order by 1
limit 8;
