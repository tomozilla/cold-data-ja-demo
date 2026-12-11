// クローズ済みチケットを1か月分アーカイブする:
//   1. その月のクローズ済みチケットをすべて読み出す（1回のリクエストで1,000行ずつ）、
//   2. cold-archive/support_tickets/<YYYY-MM>/<書き出し時刻>.json に書き出す（実行のたびに新しい名前）、
//   3. ファイルをダウンロードし直して、SHA-256 と行数を照合する、
//   4. そこで初めてデータベースに行の削除を頼む（件数が変わっていれば断られる）。
// 使い方: node scripts/02-archive-month.mjs 2025-01 [保管する月数]
import { signIn, sha256, mb } from './lib.mjs';

const [monthArg, keepArg] = process.argv.slice(2);
if (!/^\d{4}-\d{2}$/.test(monthArg ?? '')) throw new Error('usage: 02-archive-month.mjs YYYY-MM [keep-months]');
const month = `${monthArg}-01`;
const next = new Date(Date.UTC(+monthArg.slice(0, 4), +monthArg.slice(5, 7), 1)).toISOString().slice(0, 10);
const keepMonths = Number(keepArg ?? 36);
const sb = await signIn();

// 1) ページに分けて読む（API は既定で1回のリクエストにつき最大1,000行しか返さない）
const rows = [];
for (let from = 0; ; from += 1000) {
  const { data, error } = await sb.from('support_tickets').select('*')
    .eq('status', 'closed').gte('created_at', month).lt('created_at', next)
    .order('id').range(from, from + 999);
  if (error) throw error;
  rows.push(...data);
  if (data.length < 1000) break;
}
const exportedAt = new Date().toISOString();
const body = JSON.stringify({ table: 'support_tickets', month: monthArg, exported_at: exportedAt, rows });
const hash = sha256(body);
// 実行のたびに新しいファイル名: 同じ月を2回実行しても、互いのファイルには触れない
const path = `support_tickets/${monthArg}/${exportedAt.replace(/[:.]/g, '-')}.json`;
console.log(`read ${rows.length} rows, file ${mb(Buffer.byteLength(body))}, sha256 ${hash.slice(0, 16)}...`);

// 2) アップロード（upsert なし: 何も上書きしない）
const { data: done } = await sb.from('cold_archives').select('id').eq('table_name', 'support_tickets').eq('month', month);
if (done?.length) throw new Error(`${monthArg} is already archived (see cold_archives); nothing to do`);
const up = await sb.storage.from('cold-archive').upload(path, new Blob([body], { type: 'application/json' }), { upsert: false });
if (up.error) throw new Error(`upload failed: ${up.error.message}`);
console.log(`uploaded cold-archive/${path}`);

// 3) 実際に保存された中身を照合する
const dl = await sb.storage.from('cold-archive').download(path);
if (dl.error) throw new Error(`download failed: ${dl.error.message}`);
const stored = await dl.data.text();
const parsed = JSON.parse(stored);
if (sha256(stored) !== hash || parsed.rows.length !== rows.length) {
  await sb.storage.from('cold-archive').remove([path]);
  throw new Error('verification failed: nothing deleted from the database, the uploaded file was removed');
}
console.log(`verified: sha256 matches, ${parsed.rows.length} rows in the file`);

// 4) データベースから消す（関数が数え直し、合わなければ断る）
const { data: deleted, error } = await sb.rpc('cold_delete_archived', {
  p_month: month, p_row_count: rows.length, p_sha256: hash, p_path: path, p_keep_months: keepMonths });
if (error) {
  // 何も消えていない。今回アップロードしたファイルを消す（名前が一意なので、自分のファイルだとわかる）
  await sb.storage.from('cold-archive').remove([path]);
  throw new Error(`delete refused (the uploaded file was removed again): ${error.message}`);
}
console.log(`deleted ${deleted} rows from support_tickets (archive kept ${keepMonths} months)`);
