-- Which buckets are big? (Storage keeps file sizes in storage.objects.metadata)
select bucket_id,
       count(*) as files,
       pg_size_pretty(sum((metadata->>'size')::bigint)) as total_size
from storage.objects
group by bucket_id
order by sum((metadata->>'size')::bigint) desc;
