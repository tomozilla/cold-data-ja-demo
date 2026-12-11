-- 先にデモユーザーを作る: Authentication -> Users -> Add user -> Create new user
-- （demo-cold-staff@example.com と demo-cold-agent@example.com、"Auto confirm user" はオン）。そのあとでこれを実行する。
-- スタッフになるのは staff ユーザーだけ。agent はアクセス権のないサインイン済みユーザーのまま。
insert into cold_private.staff (user_id, display_name)
select id, 'Support lead (sample)' from auth.users where email = 'demo-cold-staff@example.com'
on conflict (user_id) do update set display_name = excluded.display_name;

select s.display_name, u.email from cold_private.staff s join auth.users u on u.id = s.user_id;
