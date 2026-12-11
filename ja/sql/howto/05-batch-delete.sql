-- 大きなテーブル向け: 5,000行ずつ消し、0行と表示されるまで同じ文を繰り返し
-- 実行する（1回ごとに短いトランザクションになる）。消すのはアーカイブ済みの分だけ！
delete from public.support_tickets
where id in (
  select id from public.support_tickets
  where status = 'closed' and created_at < '2025-01-01'
  limit 5000
);
