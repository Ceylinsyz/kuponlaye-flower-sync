// Pushes work/flower-catalog.json (the compact KV snapshot written by
// sync-flower-catalog.mjs) to the KuponlaYe Worker. One POST = one KV write;
// no D1 rows are touched. Needs FLOWER_SYNC_SECRET in the environment.
import fs from 'node:fs';

const secret = process.env.FLOWER_SYNC_SECRET || '';
if (secret.length < 16) { console.error('FLOWER_SYNC_SECRET is missing.'); process.exit(1); }
const base = (process.env.FLOWER_SYNC_URL || 'https://kuponlaye.com').replace(/\/$/, '');
const endpoint = base + '/api/flower/sync-ingest';
if (!fs.existsSync('work/flower-catalog.json')) { console.error('work/flower-catalog.json not found. Run sync first.'); process.exit(1); }
const data = JSON.parse(fs.readFileSync('work/flower-catalog.json', 'utf8'));
const rows = Array.isArray(data.rows) ? data.rows : Array.isArray(data.products) ? data.products : [];
if (!rows.length) { console.error('Catalog is empty; refusing to push.'); process.exit(1); }
if (!Number.isSafeInteger(data.syncedAt)) data.syncedAt = Math.floor(Date.now() / 1000);

const response = await fetch(endpoint, {
 method: 'POST',
 headers: {'Content-Type': 'application/json', 'X-Sync-Secret': secret},
 body: JSON.stringify(data),
 signal: AbortSignal.timeout(90000)
});
const body = await response.json().catch(() => ({}));
if (!response.ok) { console.error('HTTP ' + response.status + ' ' + (body.error || '')); process.exit(1); }
console.log('Catalog finalized in KV:', body.total, 'products');
