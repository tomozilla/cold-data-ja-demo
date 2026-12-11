// 保管コスト棚卸し: 表とバケットの大きさを見て、古いクローズ済みチケットを月ごとに
// 非公開バケットの JSON ファイルへ移す（書き出す → 保存されたものを読み直して照合 → それから消す）。
// 前提: sql/01-schema.sql → 02-demo-data.sql → 03-demo-users.sql を実行済み。

// ---- 画面の文言（英語版 app/ との違いはこのブロックとコメントだけ） ----
const T = {
  locale: 'ja-JP',
  signedInAs: (email, name) => `${email}（${name}）`,
  notStaff: 'このアカウントはスタッフではありません。表は空に見え、操作はすべて断られます。',
  invHint: (db, st) => `単価は Pro プランで含まれる量を超えた分（ディスク $${db}/GB・月、ファイル置き場 $${st}/GB・月、2026-12-11 のドキュメント）。含まれる量の内側なら追加料金はかかりません。ディスクは「確保したサイズ」で請求され、データを消しても自動では小さくなりません。`,
  cols: ['対象', '大きさ', '行数／ファイル数', '超過時の目安（月）', 'ラベル', '消してよい日', 'メモ', ''],
  tiers: { hot: 'よく使う', warm: 'たまに', delete: '削除予定' },
  table: '表', bucket: 'バケット',
  rows: (n) => n == null ? '未集計' : `約${Number(n).toLocaleString('ja-JP')}行`,
  small: (n, size) => `その他 ${n} 件（1件あたり1 MB未満、合計 ${size}）`,
  files: (n) => `${n.toLocaleString('ja-JP')}ファイル`,
  save: '保存', saved: (item) => `「${item}」のラベルを保存しました。`,
  needDate: '「削除予定」には消してよい日を入れてください。',
  candHint: (m) => `${m}か月より前の月だけ出しています。アーカイブすると、その月のクローズ済みチケットはデータベースから消え、ファイルだけが残ります。`,
  noCandidates: 'アーカイブできる月はありません。',
  month: '月', count: '件数', keep: '保管（月）',
  archive: 'この月をアーカイブ',
  confirmArchive: (m, n, k) => `${m} のクローズ済みチケット ${n} 件をファイルに書き出し、照合できたらデータベースから消します。ファイルは ${k} か月後に削除対象になります。続けますか？`,
  steps: {
    read: (n) => `読み出し: ${n} 件`,
    upload: (p, size) => `保存: cold-archive/${p}（${size}）`,
    verify: (n) => `照合: SHA-256 一致・ファイル内 ${n} 件`,
    delete: (n) => `削除: データベースから ${n} 件`,
  },
  done: (m, n) => `${m} をアーカイブしました（${n} 件）。`,
  already: (m) => `${m} はアーカイブ済みです。`,
  refused: (msg) => `削除は断られました。このとき保存したファイルは消しました。理由: ${msg}`,
  verifyFailed: '照合に失敗しました。データベースからは何も消さず、保存したファイルも消しました。',
  archCols: ['月', '件数', 'SHA-256', '保管期限', 'アーカイブした人', '状態', ''],
  kept: '保管中', deletedOn: (d) => `${d} に削除`, expired: '期限切れ',
  find: 'この月から探す',
  enterId: '先にチケット番号を入れてください。',
  found: (id, ms, n) => `チケット ${id} が見つかりました（${n} 件のファイルを ${ms} ms で取得）。`,
  notInFile: (id, n) => `チケット ${id} はこのファイル（${n} 件）にはありません。`,
  goneForGood: (m) => `${m} のファイルは削除済みです。この月のチケットはもう取り出せません。`,
  noArchives: 'まだアーカイブはありません。',
  noneDue: '期限切れのファイルはありません。',
  confirmCleanup: (list) => `次のファイルを削除します。元に戻せません。\n${list}`,
  cleaned: (n) => `${n} 件のファイルを削除し、索引に記録しました。`,
  someone: '（不明）',
  error: (msg) => `エラー: ${msg}`,
};
// -----------------------------------------------------------------------------------------

const PRICE = { diskPerGB: 0.125, storagePerGB: 0.0213 }; // ドキュメントの単価（2026-12-11）。含まれる量を超えた分だけにかかる
const SMALL_BYTES = 1048576; // 1 MB 未満はまとめて折りたたむ
const MIN_AGE_MONTHS = 6;   // これより新しい月はアーカイブ候補に出さない
const KEEP_MONTHS = 36;     // アーカイブファイルを残す期間
const cfg = window.APP_CONFIG || {};
const sb = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_PUBLISHABLE_KEY);
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtBytes = (b) => b >= 1073741824 ? (b / 1073741824).toFixed(2) + ' GB' : b >= 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' kB';
const usd = (v) => v > 0 && v < 0.0001 ? '<$0.0001' : '$' + (v < 0.01 ? v.toFixed(4) : v.toFixed(2));
const monthLabel = (d) => d.slice(0, 7);
let names = new Map();
let busy = false; // アーカイブ・削除の実行中は他のボタンを押せないようにする

function status(msg, isError = false) { const s = $('status'); s.textContent = msg; s.className = isError ? 'error' : ''; }
async function sha256(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// ---- ログイン ----
$('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const { error } = await sb.auth.signInWithPassword({ email: $('email').value, password: $('password').value });
  if (error) return status(T.error(error.message), true);
  start();
});
$('logout').addEventListener('click', async () => { await sb.auth.signOut(); location.reload(); });

async function start() {
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return;
  const { data: staff, error } = await sb.rpc('cold_staff_names');
  if (error) {
    $('who-text').textContent = user.email; $('who').hidden = false; $('login').hidden = true;
    status(T.notStaff, true); return;
  }
  names = new Map(staff.map((s) => [s.user_id, s.display_name]));
  $('who-text').textContent = T.signedInAs(user.email, names.get(user.id) || T.someone);
  $('who').hidden = false; $('login').hidden = true; $('board').hidden = false;
  $('inv-hint').textContent = T.invHint(PRICE.diskPerGB, PRICE.storagePerGB);
  $('cand-hint').textContent = T.candHint(MIN_AGE_MONTHS);
  await refresh();
}
async function refresh() { await Promise.all([loadInventory(), loadCandidates(), loadArchives()]); }

// ---- 1. 棚卸し ----
async function loadInventory() {
  const [{ data: inv, error }, { data: labels, error: e2 }] = await Promise.all([
    sb.rpc('cold_inventory'), sb.from('cold_labels').select('*')]);
  if (error || e2) return status(T.error((error || e2).message), true);
  const lab = new Map(labels.map((l) => [l.item, l]));
  inv.sort((a, b) => b.total_bytes - a.total_bytes);
  const rows = inv.map((r) => {
    const l = lab.get(r.item) || { tier: 'hot', delete_after: '', note: '' };
    const gb = r.total_bytes / 1073741824;
    const cost = gb * (r.kind === 'table' ? PRICE.diskPerGB : PRICE.storagePerGB);
    const size = r.kind === 'table' ? T.rows(r.row_estimate) : T.files(Number(r.object_count));
    const small = r.total_bytes < SMALL_BYTES;
    return `<tr data-item="${esc(r.item)}" class="${small ? 'small' : ''}" ${small ? 'hidden' : ''}>
      <td><span class="badge ${r.kind}">${r.kind === 'table' ? T.table : T.bucket}</span> ${esc(r.item.replace(/^bucket:/, ''))}</td>
      <td class="num">${fmtBytes(Number(r.total_bytes))}</td><td class="num">${size}</td><td class="num">${usd(cost)}</td>
      <td><select class="tier">${Object.entries(T.tiers).map(([k, v]) => `<option value="${k}" ${k === l.tier ? 'selected' : ''}>${v}</option>`).join('')}</select></td>
      <td><input type="date" class="until" value="${esc(l.delete_after || '')}"></td>
      <td><input type="text" class="note" value="${esc(l.note)}"></td>
      <td><button class="secondary save">${T.save}</button></td></tr>`;
  }).join('');
  const smalls = inv.filter((r) => r.total_bytes < SMALL_BYTES);
  const smallRow = smalls.length ? `<tr><td colspan="8"><button class="link" id="show-small">${T.small(smalls.length, fmtBytes(smalls.reduce((s, r) => s + Number(r.total_bytes), 0)))}</button></td></tr>` : '';
  $('inventory').innerHTML = `<table><thead><tr>${T.cols.map((c) => `<th>${c}</th>`).join('')}</tr></thead><tbody>${rows}${smallRow}</tbody></table>`;
  $('show-small')?.addEventListener('click', (e) => { $('inventory').querySelectorAll('tr.small').forEach((t) => { t.hidden = !t.hidden; }); });
  $('inventory').querySelectorAll('button.save').forEach((b) => b.addEventListener('click', () => saveLabel(b.closest('tr'))));
}
async function saveLabel(tr) {
  const item = tr.dataset.item, tier = tr.querySelector('.tier').value, until = tr.querySelector('.until').value || null;
  if (tier === 'delete' && !until) return status(T.needDate, true);
  const { data, error } = await sb.from('cold_labels')
    .upsert({ item, tier, delete_after: until, note: tr.querySelector('.note').value }, { onConflict: 'item' }).select();
  if (error) return status(T.error(error.message), true);
  if (!data?.length) return status(T.error('0 rows'), true);
  status(T.saved(item.replace(/^bucket:/, '')));
}

// ---- 2. アーカイブ候補 ----
async function loadCandidates() {
  const { data, error } = await sb.rpc('cold_archivable_months', { min_age_months: MIN_AGE_MONTHS });
  if (error) return status(T.error(error.message), true);
  if (!data.length) { $('candidates').innerHTML = `<p class="muted">${T.noCandidates}</p>`; return; }
  $('candidates').innerHTML = `<table><thead><tr><th>${T.month}</th><th>${T.count}</th><th>${T.keep}</th><th></th></tr></thead><tbody>${
    data.map((r) => `<tr><td>${monthLabel(r.month)}</td><td class="num">${Number(r.row_count).toLocaleString(T.locale)}</td><td class="num">${KEEP_MONTHS}</td>
      <td><button class="archive" data-month="${r.month}" data-count="${r.row_count}">${T.archive}</button></td></tr>`).join('')}</tbody></table>`;
  $('candidates').querySelectorAll('button.archive').forEach((b) => b.addEventListener('click', () => archiveMonth(b.dataset.month, Number(b.dataset.count))));
}
function step(text, cls = '') { const li = document.createElement('li'); li.textContent = text; li.className = cls; $('progress').append(li); }
function setBusy(on) { busy = on; document.querySelectorAll('#board button').forEach((b) => { b.disabled = on; }); }

async function archiveMonth(month, shownCount) {
  if (busy) return;
  const m = monthLabel(month);
  if (!confirm(T.confirmArchive(m, shownCount, KEEP_MONTHS))) return;
  setBusy(true); $('progress').innerHTML = ''; $('progress').hidden = false; status('');
  const bucket = sb.storage.from('cold-archive');
  try {
    const { data: done } = await sb.from('cold_archives').select('id').eq('month', month);
    if (done?.length) { status(T.already(m)); return; }
    // 1) 読み出し（1回に最大1,000行）
    const next = new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 1)).toISOString().slice(0, 10);
    const rows = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await sb.from('support_tickets').select('*').eq('status', 'closed')
        .gte('created_at', month).lt('created_at', next).order('id').range(from, from + 999);
      if (error) throw error;
      rows.push(...data);
      if (data.length < 1000) break;
    }
    step(T.steps.read(rows.length));
    const exportedAt = new Date().toISOString();
    const body = JSON.stringify({ table: 'support_tickets', month: m, exported_at: exportedAt, rows });
    const hash = await sha256(body);
    // 2) 保存。1回ごとに別のファイル名にする（同じ月を2つのタブで同時に押しても、互いのファイルに触らない）
    const path = `support_tickets/${m}/${exportedAt.replace(/[:.]/g, '-')}.json`;
    const up = await bucket.upload(path, new Blob([body], { type: 'application/json' }), { upsert: false });
    if (up.error) throw up.error;
    step(T.steps.upload(path, fmtBytes(new Blob([body]).size)));
    // 3) 保存されたものを読み直して照合
    const dl = await bucket.download(path);
    if (dl.error) throw dl.error;
    const stored = await dl.data.text();
    if (await sha256(stored) !== hash || JSON.parse(stored).rows.length !== rows.length) { await bucket.remove([path]); step(T.verifyFailed, 'bad'); return; }
    step(T.steps.verify(rows.length));
    // 4) データベースから削除（関数が件数を数え直し、違えば断る）
    const { data: deleted, error } = await sb.rpc('cold_delete_archived', {
      p_month: month, p_row_count: rows.length, p_sha256: hash, p_path: path, p_keep_months: KEEP_MONTHS });
    if (error) { await bucket.remove([path]); step(T.refused(error.message), 'bad'); return; }
    step(T.steps.delete(deleted), 'ok');
    status(T.done(m, deleted));
  } catch (err) {
    status(T.error(err.message), true);
  } finally {
    setBusy(false);
    await refresh();
  }
}

// ---- 3. アーカイブ済み ----
async function loadArchives() {
  const { data, error } = await sb.from('cold_archives').select('*').order('month');
  if (error) return status(T.error(error.message), true);
  if (!data.length) { $('archives').innerHTML = `<p class="muted">${T.noArchives}</p>`; return; }
  const today = new Date().toISOString().slice(0, 10);
  $('archives').innerHTML = `<table><thead><tr>${T.archCols.map((c) => `<th>${c}</th>`).join('')}</tr></thead><tbody>${
    data.map((a) => {
      const state = a.files_deleted_at ? `<span class="badge muted-badge">${T.deletedOn(a.files_deleted_at.slice(0, 10))}</span>`
        : a.delete_after < today ? `<span class="badge warn">${T.expired}</span>` : `<span class="badge">${T.kept}</span>`;
      return `<tr><td>${monthLabel(a.month)}</td><td class="num">${a.row_count.toLocaleString(T.locale)}</td><td><code>${a.sha256.slice(0, 12)}…</code></td>
        <td>${a.delete_after}</td><td>${esc(names.get(a.created_by) || T.someone)}</td><td>${state}</td>
        <td><button class="secondary find" data-id="${a.id}">${T.find}</button></td></tr>`;
    }).join('')}</tbody></table>`;
  const byId = new Map(data.map((a) => [String(a.id), a]));
  $('archives').querySelectorAll('button.find').forEach((b) => b.addEventListener('click', () => findTicket(byId.get(b.dataset.id))));
}
async function findTicket(a) {
  const id = Number($('find-id').value);
  if (!id) return status(T.enterId, true);
  $('found').hidden = true;
  if (a.files_deleted_at) return status(T.goneForGood(monthLabel(a.month)));
  const t0 = performance.now();
  const { data, error } = await sb.storage.from('cold-archive').download(a.path);
  if (error) return status(T.error(error.message), true);
  const file = JSON.parse(await data.text());
  const ms = Math.round(performance.now() - t0);
  const hit = file.rows.find((r) => r.id === id);
  if (!hit) return status(T.notInFile(id, file.rows.length));
  $('found').textContent = JSON.stringify(hit, null, 2); $('found').hidden = false;
  status(T.found(id, ms, file.rows.length));
}
$('cleanup').addEventListener('click', async () => {
  if (busy) return;
  const today = new Date().toISOString().slice(0, 10);
  const { data: due, error } = await sb.from('cold_archives').select('id, month, path, delete_after')
    .lt('delete_after', today).is('files_deleted_at', null).order('month');
  if (error) return status(T.error(error.message), true);
  if (!due.length) return status(T.noneDue);
  if (!confirm(T.confirmCleanup(due.map((a) => `${a.path}（${a.delete_after}）`).join('\n')))) return;
  setBusy(true);
  try {
    for (const a of due) {
      // ファイルは Storage API で消す（SQL で storage.objects を消すことはできない）
      const { error: e1 } = await sb.storage.from('cold-archive').remove([a.path]);
      if (e1) throw e1;
      const { error: e2 } = await sb.rpc('cold_mark_files_deleted', { p_id: a.id });
      if (e2) throw e2;
    }
    status(T.cleaned(due.length));
  } catch (err) { status(T.error(err.message), true); } finally { setBusy(false); await refresh(); }
});

start();
