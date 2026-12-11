# cold-data-ja-demo

[English](README.md) | 日本語

Supabase（Postgres）のデータベースから、**古い行を月ごとのJSONファイルにしてSupabase Storageへ移す**学習用デモです。何が大きいかを測る、締め済みの問い合わせを1か月分書き出す、ファイルを確かめる（件数とSHA-256）、途中で何も変わっていないときだけ行を消す、あとでファイルの中から1件さがす、保管期限を過ぎたファイルを消す。あわせて、表とバケットの大きさ・ラベル（よく使う／たまに／削除予定、消してよい日）・移せる月・ワンクリックの書き出し・アーカイブ内の検索・期限切れファイルの削除をまとめた小さなWebアプリ「**保管コスト棚卸し**」を入れています。

> **個人の学習記録・非公式**です。どの会社の公式ツールでもありません。プランの条件や料金は変わります。ここの内容はすべて 2026-12-11 に確認したものです。

Qiitaの2本の記事（手順編：測る・移す・消す・詰める／アプリ編：棚卸しアプリ）のコードです。

画面の文言とコードのコメントは英語が基本で、日本語版（日本語のコメント・画面）は [`ja/`](ja/) にあります。データはすべて架空です。

## ファイル

| ファイル | 内容 |
|---|---|
| `sql/01-schema.sql` | スキーマ（何度実行してもよい）：`cold_private.staff`、`public.support_tickets`、`public.cold_archives`（書き出した月ごとに1行）、`public.cold_labels`、RLSポリシー、関数 `cold_inventory()`・`cold_archivable_months()`・`cold_delete_archived()`・`cold_mark_files_deleted()`・`cold_staff_names()`、スタッフだけが使える非公開バケット `cold-archive` / `ticket-files` |
| `sql/02-demo-data.sql` | 直近24か月の架空の問い合わせ30,000件（約60 MB）。1回だけ実行 |
| `sql/03-demo-users.sql` | `demo-cold-staff@example.com` をスタッフにする（先にダッシュボードでユーザーを作成） |
| `sql/howto/01-size-by-table.sql` | 表ごとのデータ・インデックス・合計サイズ |
| `sql/howto/02-size-by-bucket.sql` | バケットごとのファイル数と合計サイズ |
| `sql/howto/03-rows-by-month.sql` | 月ごとの締め済み／未完了の件数 |
| `sql/howto/04-table-size-now.sql` | 今の問い合わせ表とデータベース全体のサイズ |
| `sql/howto/05-batch-delete.sql` | 5,000件ずつ消す（大きな表向け） |
| `sql/howto/06-vacuum-full.sql` | `VACUUM FULL`（表がロックされます。コメント参照） |
| `sql/howto/07-cleanup.sql` | デモの片付け（先にコメントを読んでください：ファイルはStorage APIで消します） |
| `scripts/lib.mjs` | ログイン用の共通処理（公開用キー＋スタッフのデモユーザー） |
| `scripts/01-upload-sample-files.mjs` | 架空の添付ファイル6個（中身はランダム、計12 MB）を `ticket-files` に置く |
| `scripts/02-archive-month.mjs` | 1か月分を移す：書き出す → 置く（毎回新しいファイル名）→ 読み直して照合 → データベースで消す |
| `scripts/03-find-in-archive.mjs` | アーカイブファイルから1件さがす |
| `scripts/04-delete-expired.mjs` | `delete_after` を過ぎたアーカイブファイルを消す（まず `--dry-run`） |
| `scripts/05-check-non-staff.mjs` | スタッフでないユーザーでログインして全部の操作を試す：すべて止められるはず |
| `app/index.html`, `app/app.js`, `app/style.css` | 棚卸しの画面（素のHTML/JS、supabase-jsはCDNから） |
| `app/config.example.js` | `config.js`（gitに入らない）にコピーして、プロジェクトのURLと**公開用キー**を入れる |
| `ja/` | 同じファイルの日本語コメント・日本語画面版 |

## 前提

- Supabaseのプロジェクト。どのプランでも動くはずですが、試したのはProだけです。この規模（データベース約60 MB、ファイル約15 MB）なら、どのプランでも含まれる量の内側です（費用を参照）。
- Node.js 22以上（`npm install` で入る `@supabase/supabase-js` 2.120.0 が `node >=22` を求めます。私の実行は v24.20.0）。
- **Authentication → Users → Add user → Create new user**（「Auto confirm user」をオン）で作ったデモユーザー2人：`demo-cold-staff@example.com` と `demo-cold-agent@example.com`。パスワードは手元だけに。

## 手順（手順編）

1. `sql/01-schema.sql`、`sql/02-demo-data.sql`（1回だけ）、`sql/03-demo-users.sql` の順に実行。
2. スクリプト用の環境変数（コミットしないこと）：
   `export SUPABASE_URL=https://<PROJECT_REF>.supabase.co SUPABASE_PUBLISHABLE_KEY=<公開用キー> STAFF_EMAIL=demo-cold-staff@example.com STAFF_PASSWORD=<パスワード>`
3. `node scripts/01-upload-sample-files.mjs`
4. 測る：`sql/howto/01`、`02`、`03`。大量に入れた直後の `rows_estimate` は `-1`（まだ一度も集計していない）で、意味は「**分からない**」です。0件ではありません。
5. **Database → Settings → Disk** を見る：ディスクは使った量ではなく、確保したサイズで請求されます。
6. 1か月分を移す：`node scripts/02-archive-month.mjs 2024-12`。件数・ファイルのパス・`deleted N rows` が出ます。実行中にその月の問い合わせが増えたり締められたりすると、データベースが削除を断り（`row count changed`）、スクリプトは自分のファイルを消すので、もう一度実行すれば大丈夫です。移し終えた月をもう一度実行すると「already archived」で止まります。
7. 1件さがす：`node scripts/03-find-in-archive.mjs 2024-12 <チケットID>`
8. 権限を確かめる：`AGENT_EMAIL=demo-cold-agent@example.com AGENT_PASSWORD=<パスワード> node scripts/05-check-non-staff.mjs`。全部の行が blocked か 0 rows になるはずです。
9. `sql/howto/04-table-size-now.sql`：消した直後は表のサイズは**減りません**（消した行はVACUUMまで残る）。`sql/howto/06-vacuum-full.sql` で表のサイズは戻りました（私の環境で 60 MB → 53 MB）が、確保したディスクはそのままでした（ディスクは自動では縮みません）。
10. 期限切れのファイル：`node scripts/02-archive-month.mjs 2025-02 0`（保管0か月）のあと、`node scripts/04-delete-expired.mjs --dry-run`、`node scripts/04-delete-expired.mjs`。`03-find-in-archive.mjs` は「完全に消えた」と答えるようになります。

## アプリ（`app/`）

1. 上の手順1〜3を済ませる（同じスキーマを使います）。
2. `cp app/config.example.js app/config.js` して、URLと公開用キーを入れる（日本語版は `ja/app/`）。
3. `cd app && python3 -m http.server 8730 --bind 127.0.0.1` で `http://127.0.0.1:8730/` を開き、スタッフのデモユーザーでログイン。

できること：`public` の全部の表と全部のバケットの大きさ、含まれる量を超えていたら月いくらかを表示（1 MB未満の項目は「その他 N 件」にまとめる）、項目ごとのラベル（よく使う／たまに／削除予定、消してよい日）の保存、6か月より古い締め済みの月の一覧、スクリプトと同じ手順での1か月分の書き出し、アーカイブ内の検索、期限切れファイルの削除。スタッフでないユーザーには、自分のメールアドレス・ログアウトボタン・説明だけが出ます。

2026-12-11、Proのプロジェクトできれいなコピーから確認：ラベルの保存と再読み込み後の保持、1か月分の書き出し、アーカイブ内の検索、期限切れファイルの削除、スタッフでない人の画面、2つのタブで同じ月を同時に書き出す（片方は断られて自分のファイルだけを消す。ファイルは1つだけ残り、ハッシュは台帳と一致）。`cold_delete_archived()` の「消したあとの比較」（`deleted <> p_row_count`）だけは、Supabaseのプロジェクトではなく、手元のPostgreSQL 17（Docker。ロール・`auth.uid()`・`storage.objects` は代わりのものを用意）で別に確認しました：件数が違えば断る／数え直しと削除の間に1件が入ると `row count changed during the delete: 51 deleted, 50 in the file` で失敗し、行も台帳の行も元に戻る／通常の流れでは消して記録する。

## 費用

料金は2026-12-11時点のSupabaseの料金ページとドキュメントです。使う前にもう一度確認してください。

| 項目 | Proに含まれる量（$25/月〜） | 超えた分（Pro） | 無料プラン |
|---|---|---|---|
| データベースのディスク | 8 GB | $0.125 / GB・月、**確保したサイズ**で請求 | データベース500 MBまで、超えると読み取り専用 |
| Storage（ファイル） | 100 GB | $0.0213 / GB・月 | 1 GB |
| 転送（egress、ダウンロード） | キャッシュなし250 GB＋キャッシュ250 GB | キャッシュなし $0.09 / GB、キャッシュ $0.03 / GB | 5 GB＋5 GB |

- 私の環境で測った量：データベース約60 MB（`VACUUM FULL` 後 53 MB）、添付12 MB、アーカイブ数MB、照合と検索の転送が数十MB。すべて含まれる量の内側なので、追加料金はありませんでした。
- 計算（測っていない）：1 GBあたりでは、データベースのディスクはStorageの約6倍（$0.125 と $0.0213）。差が出るのは含まれる量を超えてからです。
- ディスクは使用率90%で自動的に50%広がり（24時間に4回まで）、縮みません。支出上限（Spend Cap）がオンのあいだは8 GBで止まり、ディスクの超過分が請求されるのはオフにしている場合です。古いデータを移す効果は「ディスクを広げない」ことで、請求をすぐ下げることではありません。
- アプリは定期的な問い合わせ（ポーリング）をしません。開くとデータAPIを数回呼び、書き出しでは照合のためにその月を1回ダウンロード、検索ではアーカイブファイルを1つダウンロードします。
- 使ったのはProのプロジェクト（Microのコンピュート、ダッシュボード表示で $0.01344/時）を数時間です。

## セキュリティの注意

- スクリプトも画面も**公開用キー**と、ログインしたデモユーザーで動きます。読める・消せるを決めているのは `01-schema.sql` のRLSポリシーと関数の中のチェックだけです。`service_role`／シークレットキーは使わないでください。
- `cold_delete_archived()` は `SECURITY DEFINER` です。スタッフ以外を断り、件数を数え直し、ファイルが `cold-archive` にあること、パスがその月のフォルダの中であることを確かめてから消します。消したあとにも、消えた件数をファイルの件数と比べ、違えば例外を出します（削除も台帳の行も取り消されます）。ファイルの中身が正しいことまでは証明できないので、スクリプト／画面が呼ぶ前にSHA-256を照合しています。
- バケットは2つとも**非公開**です。権限のないユーザーがダウンロードすると「permission denied」ではなく「Object not found」が返るので、メッセージからはファイルがあるかどうか分かりません。
- SQLでファイルを消す（`delete from storage.objects`）ことはできません。Storage APIかダッシュボードで消してください。
- `VACUUM FULL` の実行中は、その表の読み書きが止まります。

## 確認していないこと

- 件数が同じまま中身が入れ替わる場合（書き出しから削除までの間に、その月の1件がなくなり別の1件が増える）。関数が比べているのは件数で、行のIDではありません。
- 移した月を表に戻す（ファイル内の検索だけ試しました）。
- 大きな表（数百万行・数GB）での書き出し・照合・削除・VACUUMの時間、`VACUUM FULL` の代わりの `pg_repack`。
- ディスクが自動で広がったあとの請求（ディスクは広げていません）。
- 無料プラン、スマートフォン、3人以上が同時に使う場合のアプリ。

## 片付け

1. `cold-archive` と `ticket-files` のファイルを消す（Storage → バケット → 全選択 → Delete、またはStorage API）。
2. `sql/howto/07-cleanup.sql` を実行。
3. 空になった2つのバケットをダッシュボードで消し、Authentication → Users でデモユーザーを消す。

## ライセンス

MIT（[LICENSE](LICENSE) を参照）。
