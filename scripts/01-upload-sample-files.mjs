// Upload a few fake attachment files (random bytes) to the private bucket ticket-files,
// so the inventory has a bucket to measure.
import { randomBytes } from 'node:crypto';
import { signIn, mb } from './lib.mjs';

const sb = await signIn();
const files = ['2025-01/ticket-0412-screenshot.png', '2025-01/ticket-0577-log.txt', '2025-03/ticket-1103-recording.webm',
  '2025-06/ticket-2210-screenshot.png', '2026-02/ticket-5120-recording.webm', '2026-11/ticket-8801-log.txt'];
for (const path of files) {
  const size = (path.endsWith('.webm') ? 4 : 1) * 1048576; // recordings are bigger
  const { error } = await sb.storage.from('ticket-files').upload(path, randomBytes(size), { upsert: true, contentType: 'application/octet-stream' });
  console.log(path.padEnd(40), mb(size), error ? `ERROR ${error.message}` : 'ok');
}
