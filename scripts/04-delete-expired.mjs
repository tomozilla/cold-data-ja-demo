// Delete archive files whose delete_after date has passed. Storage files must be removed
// through the Storage API (a SQL delete on storage.objects would orphan the file).
// Usage: node scripts/04-delete-expired.mjs [--dry-run]
import { signIn } from './lib.mjs';

const dry = process.argv.includes('--dry-run');
const sb = await signIn();
const today = new Date().toISOString().slice(0, 10);
const { data: due, error } = await sb.from('cold_archives').select('id, month, path, delete_after')
  .lt('delete_after', today).is('files_deleted_at', null).order('month');
if (error) throw error;
console.log(`${due.length} archive file(s) past their delete_after date (${today})`);
for (const a of due) {
  if (dry) { console.log(`  would delete ${a.path} (delete_after ${a.delete_after})`); continue; }
  const { data: removed, error: e2 } = await sb.storage.from('cold-archive').remove([a.path]);
  if (e2) { console.log(`  ${a.path}: ERROR ${e2.message}`); continue; }
  if (!removed.length) { console.log(`  ${a.path}: nothing removed (no permission or already gone)`); continue; }
  const { error: e3 } = await sb.rpc('cold_mark_files_deleted', { p_id: a.id });
  console.log(`  deleted ${a.path}`, e3 ? `but could not mark it: ${e3.message}` : '(marked in cold_archives)');
}
