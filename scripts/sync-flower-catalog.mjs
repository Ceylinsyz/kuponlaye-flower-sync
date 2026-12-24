// Pulls the public ÇiçekSepeti storefront API into a SQL file for D1:
//   node scripts/sync-flower-catalog.mjs
//   npx wrangler d1 execute kuponlaye-db --remote --file=work/flower-catalog.sql
// Safe to re-run; replaces flower_catalog rows, signed cart tokens keep working because
// prices come from the same catalog snapshot.
import fs from 'node:fs';
import {mapUpstreamProduct} from '../server/flower-ciceksepeti.mjs';

const API = 'https://cs-web.ciceksepeti.com/store/api/v1';
const REGION = '1500046742';
const HEADERS = {
 Accept: 'application/json', 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
 Origin: 'https://www.ciceksepeti.com', Referer: 'https://www.ciceksepeti.com/'
};
const CATEGORIES = {
 all: {handle: 'cicek', maxPages: 80},
 buket: {handle: 'cicek-buketleri', maxPages: 20},
 gul: {handle: 'guller', maxPages: 30},
 saksi: {handle: 'saksi-cicekleri', maxPages: 30},
 gurme: {handle: 'bonnyfood', maxPages: 27},
 hediye: {handle: 'her-gun-ayni-gun-teslim-hediye-setleri', maxPages: 12},
 indirim: {handle: 'indirimli-urunler', maxPages: 20}
};
const fold = value => String(value || '').toLocaleLowerCase('tr-TR')
 .replace(/ç/g, 'c').replace(/ğ/g, 'g').replace(/ı/g, 'i').replace(/ö/g, 'o').replace(/ş/g, 's').replace(/ü/g, 'u')
 .replace(/[âà]/g, 'a').replace(/[îï]/g, 'i').replace(/[ûù]/g, 'u')
 .replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let lastRelayAt = 0;
async function relayPace() {
 const wait = lastRelayAt + 3300 - Date.now();
 if (wait > 0) await sleep(wait);
 lastRelayAt = Date.now();
}

async function fetchJson(url) {
 // Local direct call first; when Cloudflare shows its challenge, use the read-only relay.
 try {
  const response = await fetch(url, {headers: HEADERS, signal: AbortSignal.timeout(7000)});
  if (response.ok) return await response.json();
 } catch {}
 for (let attempt = 0; attempt < 5; attempt++) {
  await relayPace();
  try {
   const response = await fetch('https://r.jina.ai/' + url, {signal: AbortSignal.timeout(25000)});
   if (response.status === 429) {
    console.log('  relay 429, waiting 15s');
    await sleep(15000);
    continue;
   }
   if (!response.ok) throw new Error('relay_' + response.status);
   const text = await response.text();
   const marker = text.indexOf('Markdown Content:');
   let jsonText = marker >= 0 ? text.slice(marker + 'Markdown Content:'.length) : text;
   const brace = jsonText.indexOf('{');
   if (brace > 0) jsonText = jsonText.slice(brace);
   return JSON.parse(jsonText);
  } catch (error) {
   console.log('  relay retry:', error.message);
   await sleep(4000 * (attempt + 1));
  }
 }
 throw new Error('fetch_failed');
}

async function getPage(handle, page) {
 const url = `${API}/listing/ch/products?url=${encodeURIComponent(handle)}&regionList=${REGION}${page > 1 ? `&page=${page}` : ''}`;
 return await fetchJson(url);
}

async function syncCategory(key, handle, maxPages) {
 const rows = [], seen = new Set();
 let position = 0, hasNext = true;
 for (let page = 1; page <= maxPages && hasNext; page++) {
  const data = await getPage(handle, page);
  const products = Array.isArray(data?.products) ? data.products : [];
  for (const raw of products) {
   const item = mapUpstreamProduct(raw, key);
   if (!item || seen.has(item.id) || item.priceCents > 9000000) continue;
   seen.add(item.id);
   rows.push({...item, position: position++, searchText: fold(item.name)});
  }
  hasNext = data?.hasNextPage === true && products.length > 0;
  if (page % 10 === 0) console.log(`  ${key}: page ${page}, ${rows.length} products`);
 }
 console.log(`${key}: ${rows.length} products (${Math.ceil((position) / 30)} pages)`);
 return rows;
}

const q = value => value === null || value === undefined ? 'NULL' : `'${String(value).replace(/'/g, "''")}'`;
const n = value => value === null || value === undefined || !Number.isFinite(Number(value)) ? 'NULL' : String(value);
const syncedAt = Math.floor(Date.now() / 1000);
const allRows = [];
for (const [key, config] of Object.entries(CATEGORIES)) {
 const rows = await syncCategory(key, config.handle, config.maxPages);
 for (const row of rows) allRows.push({...row, category: key, productCategory: row.category});
}

const columns = 'category,id,position,product_category,name,price_cents,old_price_cents,image,url,review_count,rating,badge,delivery,synced_at,search_text';
const statements = ['DELETE FROM flower_catalog;'];
for (let i = 0; i < allRows.length; i += 100) {
 const values = allRows.slice(i, i + 100).map(row => '(' + [
  q(row.category), q(row.id), n(row.position), q(row.productCategory), q(row.name), n(row.priceCents),
  n(row.oldPriceCents), q(row.image), q(row.url), q(row.reviewCount ?? null),
  n(row.rating), q(row.badge ?? null), q(row.delivery || 'Aynı Gün Ücretsiz Teslimat'), syncedAt, q(row.searchText || fold(row.name))
 ].join(',') + ')');
 statements.push(`INSERT OR REPLACE INTO flower_catalog(${columns}) VALUES ${values.join(',')};`);
}
fs.mkdirSync('work', {recursive: true});
fs.writeFileSync('work/flower-catalog.sql', statements.join('\n') + '\n');
const jsonRows = allRows.map(row => ({
 category: row.category, id: row.id, position: row.position, productCategory: row.productCategory,
 name: row.name, priceCents: row.priceCents, oldPriceCents: row.oldPriceCents ?? null,
 image: row.image, url: row.url, reviewCount: row.reviewCount ?? null, rating: row.rating ?? null,
 badge: row.badge ?? null, delivery: row.delivery || 'Aynı Gün Ücretsiz Teslimat',
 syncedAt, searchText: row.searchText
}));
fs.writeFileSync('work/flower-catalog.json', JSON.stringify({rows: jsonRows}));
console.log(`Wrote work/flower-catalog.sql + work/flower-catalog.json: ${allRows.length} rows, ${(fs.statSync('work/flower-catalog.sql').size / 1024).toFixed(0)} KB`);
