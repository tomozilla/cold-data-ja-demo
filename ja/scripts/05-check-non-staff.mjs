// スタッフではないユーザーでサインインし、アーカイブ用スクリプトがすることを全部試す。
// どの行も "blocked" か 0 行になるはず。
// 環境変数: AGENT_EMAIL, AGENT_PASSWORD（cold_private.staff に行がないデモユーザー）、
//      それにスタッフ用の変数（本物のアーカイブファイルのパスを調べるために1回だけ使う）
import { signIn } from './lib.mjs';

const staff = await signIn();
const { data: one } = await staff.from('cold_archives').select('path').is('files_deleted_at', null).limit(1);
const realPath = one?.[0]?.path ?? 'support_tickets/none.json';
const sb = await signIn(process.env.AGENT_EMAIL, process.env.AGENT_PASSWORD);
const show = (label, { data, error }) =>
  console.log(label.padEnd(36), error ? `blocked: ${error.message}` : `${Array.isArray(data) ? data.length : JSON.stringify(data)} row(s)`);

show('read support_tickets', await sb.from('support_tickets').select('id').limit(5));
show('read cold_archives', await sb.from('cold_archives').select('id'));
show('list cold-archive/support_tickets', await sb.storage.from('cold-archive').list('support_tickets'));
show('download a real archive file', await sb.storage.from('cold-archive').download(realPath));
show('upload to cold-archive', await sb.storage.from('cold-archive').upload('support_tickets/2025-03/fake.json', new Blob(['{}']), { upsert: false }));
show('rpc cold_inventory', await sb.rpc('cold_inventory'));
show('rpc cold_delete_archived', await sb.rpc('cold_delete_archived', {
  p_month: '2025-03-01', p_row_count: 1, p_sha256: 'x', p_path: 'support_tickets/2025-03/fake.json', p_keep_months: 36 }));
