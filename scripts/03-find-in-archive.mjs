// Find one ticket in an archive file without putting it back into the database.
// Usage: node scripts/03-find-in-archive.mjs 2025-01 <ticket id>
import { signIn } from './lib.mjs';

const [monthArg, idArg] = process.argv.slice(2);
const sb = await signIn();
const { data: idx, error: e1 } = await sb.from('cold_archives').select('path, row_count, sha256, delete_after, files_deleted_at').eq('month', `${monthArg}-01`).single();
if (e1) throw new Error(`no archive for ${monthArg}: ${e1.message}`);
if (idx.files_deleted_at) {
  console.log(`the archive for ${monthArg} was deleted on ${idx.files_deleted_at.slice(0, 10)} (delete_after ${idx.delete_after}); the ${idx.row_count} tickets are gone for good`);
  process.exit(0);
}
const t0 = Date.now();
const { data, error } = await sb.storage.from('cold-archive').download(idx.path);
if (error) throw error;
const file = JSON.parse(await data.text());
const hit = file.rows.find((r) => r.id === Number(idArg));
console.log(`downloaded ${idx.path} (${file.rows.length} rows) in ${Date.now() - t0} ms`);
console.log(hit ? JSON.stringify({ ...hit, body: hit.body.slice(0, 60) + '...' }, null, 2) : `ticket ${idArg} is not in this file`);
