-- どのバケットが大きい？（Storage はファイルサイズを storage.objects.metadata に持っている）
select bucket_id,
       count(*) as files,
       pg_size_pretty(sum((metadata->>'size')::bigint)) as total_size
from storage.objects
group by bucket_id
order by sum((metadata->>'size')::bigint) desc;
