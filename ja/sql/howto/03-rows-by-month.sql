-- データはどれくらい古い？ 月ごとのクローズ済みチケット（アーカイブの候補は古い月）。
select date_trunc('month', created_at)::date as month,
       count(*) filter (where status = 'closed') as closed,
       count(*) filter (where status = 'open')   as open
from public.support_tickets
group by 1
order by 1
limit 8;
