-- 空いた領域を OS に返す。VACUUM FULL はテーブルを書き直し、
-- ACCESS EXCLUSIVE ロックを取る（読み書きが待たされる）ので、利用の少ない時間帯に実行する。
vacuum full public.support_tickets;
