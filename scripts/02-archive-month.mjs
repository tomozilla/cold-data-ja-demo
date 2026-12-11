// Archive one month of closed tickets:
//   1. read every closed ticket of the month (1,000 rows per request),
//   2. write them to cold-archive/support_tickets/<YYYY-MM>/<export time>.json (a new name every run),
//   3. download the file again and compare the SHA-256 and the row count,
//   4. only then ask the database to delete the rows (it refuses if the count changed).
// Usage: node scripts/02-archive-month.mjs 2025-01 [keep-months]
import { signIn, sha256, mb } from './lib.mjs';

const [monthArg, keepArg] = process.argv.slice(2);
if (!/^\d{4}-\d{2}$/.test(monthArg ?? '')) throw new Error('usage: 02-archive-month.mjs YYYY-MM [keep-months]');
const month = `${monthArg}-01`;
const next = new Date(Date.UTC(+monthArg.slice(0, 4), +monthArg.slice(5, 7), 1)).toISOString().slice(0, 10);
const keepMonths = Number(keepArg ?? 36);
const sb = await signIn();

// 1) read in pages (the API returns at most 1,000 rows per request by default)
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
// a new file name for every run: two runs of the same month never touch each other's file
const path = `support_tickets/${monthArg}/${exportedAt.replace(/[:.]/g, '-')}.json`;
console.log(`read ${rows.length} rows, file ${mb(Buffer.byteLength(body))}, sha256 ${hash.slice(0, 16)}...`);

// 2) upload (no upsert: never overwrite anything)
const { data: done } = await sb.from('cold_archives').select('id').eq('table_name', 'support_tickets').eq('month', month);
if (done?.length) throw new Error(`${monthArg} is already archived (see cold_archives); nothing to do`);
const up = await sb.storage.from('cold-archive').upload(path, new Blob([body], { type: 'application/json' }), { upsert: false });
if (up.error) throw new Error(`upload failed: ${up.error.message}`);
console.log(`uploaded cold-archive/${path}`);

// 3) verify what is really stored
const dl = await sb.storage.from('cold-archive').download(path);
if (dl.error) throw new Error(`download failed: ${dl.error.message}`);
const stored = await dl.data.text();
const parsed = JSON.parse(stored);
if (sha256(stored) !== hash || parsed.rows.length !== rows.length) {
  await sb.storage.from('cold-archive').remove([path]);
  throw new Error('verification failed: nothing deleted from the database, the uploaded file was removed');
}
console.log(`verified: sha256 matches, ${parsed.rows.length} rows in the file`);

// 4) delete from the database (the function re-counts and refuses on a mismatch)
const { data: deleted, error } = await sb.rpc('cold_delete_archived', {
  p_month: month, p_row_count: rows.length, p_sha256: hash, p_path: path, p_keep_months: keepMonths });
if (error) {
  // nothing was deleted; remove the file this run uploaded (its name is unique, so it is ours)
  await sb.storage.from('cold-archive').remove([path]);
  throw new Error(`delete refused (the uploaded file was removed again): ${error.message}`);
}
console.log(`deleted ${deleted} rows from support_tickets (archive kept ${keepMonths} months)`);
