// Pushes work/flower-catalog.json (written by sync-flower-catalog.mjs) to the
// KuponlaYe Worker staging endpoint, then swaps it into flower_catalog atomically.
// Needs FLOWER_SYNC_SECRET in the environment (GitHub Actions secret in CI).
import fs from 'node:fs';
import {randomUUID} from 'node:crypto';

const secret = process.env.FLOWER_SYNC_SECRET || '';
if (secret.length < 16) { console.error('FLOWER_SYNC_SECRET is missing.'); process.exit(1); }
const base = (process.env.FLOWER_SYNC_URL || 'https://kuponlaye.com').replace(/\/$/, '');
const endpoint = base + '/api/flower/sync-ingest';
if (!fs.existsSync('work/flower-catalog.json')) { console.error('work/flower-catalog.json not found. Run sync first.'); process.exit(1); }
const data = JSON.parse(fs.readFileSync('work/flower-catalog.json', 'utf8'));
const rows = Array.isArray(data.rows) ? data.rows : [];
if (!rows.length) { console.error('Catalog is empty; refusing to push.'); process.exit(1); }

async function send(payload) {
 const response = await fetch(endpoint, {
  method: 'POST',
  headers: {'Content-Type': 'application/json', 'X-Sync-Secret': secret},
  body: JSON.stringify(payload),
  signal: AbortSignal.timeout(30000)
 });
 const body = await response.json().catch(() => ({}));
 if (!response.ok) throw new Error('HTTP ' + response.status + ' ' + (body.error || ''));
 return body;
}

const batchId = randomUUID(), CHUNK = 80;
for (let i = 0; i < rows.length; i += CHUNK) {
 await send({batchId, start: i === 0, rows: rows.slice(i, i + CHUNK)});
 if (i % (CHUNK * 10) === 0) console.log(`Uploaded ${Math.min(i + CHUNK, rows.length)} / ${rows.length}`);
}
const done = await send({batchId, finalize: true});
console.log('Catalog finalized:', done.total, 'products');
