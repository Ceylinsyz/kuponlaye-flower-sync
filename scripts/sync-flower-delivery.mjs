// Syncs live ÇiçekSepeti delivery day/time availability for queued locations.
// Runs in GitHub Actions every 10 minutes with system Chrome (headless, CDP).
// Queue + results live in Cloudflare KV via the KuponlaYe Worker; no D1 writes.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';

const BASE = (process.env.FLOWER_SYNC_URL || 'https://kuponlaye.com').replace(/\/$/, '');
const SECRET = process.env.FLOWER_SYNC_SECRET || '';
const PROBE_URL = 'https://www.ciceksepeti.com/2-dal-beyaz-orkide-cicegi-at6343';
const PROBE = {variantId: '1659251896', productId: '181620425'};
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const trKey = (city, district) => String(city || '').toLocaleLowerCase('tr-TR').trim() + '|' + String(district || '').toLocaleLowerCase('tr-TR').trim();

function istanbulDates(days = 7) {
 const shifted = new Date(Date.now() + 3 * 60 * 60 * 1000);
 const base = Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate());
 const list = [];
 for (let i = 0; i < days; i++) {
  const d = new Date(base + i * 86400000);
  const iso = d.toISOString().slice(0, 10);
  const dotted = String(d.getUTCDate()).padStart(2, '0') + '.' + String(d.getUTCMonth() + 1).padStart(2, '0') + '.' + d.getUTCFullYear();
  list.push({iso, dotted});
 }
 return list;
}

function findChrome() {
 const candidates = [
  process.env.CHROME_PATH,
  '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium-browser', '/usr/bin/chromium',
  '/opt/google/chrome/chrome',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
 ].filter(Boolean);
 for (const candidate of candidates) {
  try { if (fs.existsSync(candidate)) return candidate; } catch {}
 }
 return null;
}

async function workerJson(url, options = {}) {
 const response = await fetch(url, {...options, headers: {'Content-Type': 'application/json', 'X-Sync-Secret': SECRET, ...(options.headers || {})}, signal: AbortSignal.timeout(30000)});
 const body = await response.json().catch(() => ({}));
 if (!response.ok) throw new Error('Worker HTTP ' + response.status + ' ' + (body.error || ''));
 return body;
}

async function scrapeLocations(locations, dates) {
 const chromePath = findChrome();
 if (!chromePath) throw new Error('Chrome bulunamadı (CHROME_PATH ayarlanabilir).');
 const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-delivery-'));
 const port = 9333 + Math.floor(Math.random() * 400);
 const chrome = spawn(chromePath, [
  '--headless=new', '--disable-gpu', '--no-sandbox', '--disable-dev-shm-usage',
  '--no-first-run', '--no-default-browser-check', '--disable-extensions',
  '--remote-debugging-port=' + port, '--user-data-dir=' + userData,
  '--window-size=1366,900', '--lang=tr-TR', '--user-agent=' + UA, 'about:blank'
 ], {stdio: 'ignore'});
 let ws = null;
 try {
  let version = null;
  for (let i = 0; i < 60; i++) {
   try { version = await fetch('http://127.0.0.1:' + port + '/json/version').then(r => r.json()); break; }
   catch { await sleep(500); }
  }
  if (!version) throw new Error('Chrome başlatılamadı.');
  const target = await fetch('http://127.0.0.1:' + port + '/json/new?about:blank', {method: 'PUT'}).then(r => r.json());
  ws = new WebSocket(target.webSocketDebuggerUrl);
  let seq = 0;
  const pending = new Map();
  ws.onmessage = event => {
   const message = JSON.parse(event.data);
   if (message.id && pending.has(message.id)) { pending.get(message.id)(message); pending.delete(message.id); }
  };
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  const send = (method, params = {}) => new Promise(resolve => {
   const id = ++seq;
   pending.set(id, resolve);
   ws.send(JSON.stringify({id, method, params}));
  });
  const evaluate = async expression => {
   const result = await send('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true});
   if (result.result?.exceptionDetails) throw new Error(result.result.exceptionDetails.text || 'Chrome eval hatası');
   return result.result?.result?.value;
  };
  await send('Page.enable');
  await send('Runtime.enable');
  async function loadProbe() {
   await send('Page.navigate', {url: PROBE_URL});
   for (let i = 0; i < 50; i++) {
    await sleep(600);
    if (await evaluate(`!!document.querySelector('.js-product-datas')`)) return true;
   }
   return false;
  }
  let ready = await loadProbe();
  if (!ready) { await sleep(2500); ready = await loadProbe(); }
  if (!ready) throw new Error('CicekSepeti product page did not load');
  await sleep(1500);

  const payload = JSON.stringify({locations, dates, probe: PROBE});
  const result = await evaluate(`(async()=>{
   const payload = ${payload};
   const sleep = ms => new Promise(r => setTimeout(r, ms));
   const get = async (url) => {
    const r = await fetch(url, {headers: {'X-Requested-With': 'XMLHttpRequest'}, credentials: 'same-origin'});
    const text = await r.text();
    if (!r.ok) { const e = new Error('http_' + r.status); e.status = r.status; throw e; }
    try { return JSON.parse(text); } catch { throw new Error('non_json'); }
   };
   const out = {};
   let blocked = false;
   for (const loc of payload.locations) {
    if (blocked) break;
    const key = loc.key;
    try {
     const address = loc.district + ', ' + loc.city;
     let region = null, regionId = 0;
     for (let attempt = 0; attempt < 2 && !regionId; attempt++) {
      try {
       region = await get('/CitySelector/GetRegionIdByAddress?address=' + encodeURIComponent(address) + '&secondaryAddress=&addressId=&addressLat=&addressLong=');
       regionId = Number(region && region.RegionId);
       if (!regionId) {
        region = await get('/CitySelector/GetRegionIdByAddress?address=' + encodeURIComponent(loc.city) + '&secondaryAddress=&addressId=&addressLat=&addressLong=');
        regionId = Number(region && region.RegionId);
       }
      } catch (err) {
       if (err.status === 403 || err.status === 429) { blocked = true; throw err; }
       if (attempt === 1) throw err;
       await sleep(2000);
      }
     }
     if (!regionId) { out[key] = {error: 'region_not_found'}; continue; }
     document.cookie = 'regionlist=' + regionId + '; path=/';
     document.cookie = 'addressName=' + encodeURIComponent((region && region.SelectedAddress) || address) + '; path=/';
     document.cookie = 'locationFillType=' + ((region && region.LocationFillType) || 1) + '; path=/';
     if (region && region.SelectedCity) document.cookie = 'city=' + region.SelectedCity + '; path=/';
     document.cookie = 'csVarSelection=1; path=/';
     const days = [];
     for (let i = 0; i < payload.dates.length; i++) {
      const d = payload.dates[i];
      let dyn = null;
      for (let attempt = 0; attempt < 2; attempt++) {
       try {
        dyn = await get('/Product/GetDynamicValuesJson?variantId=' + payload.probe.variantId + '&productId=' + payload.probe.productId + '&regionId=' + regionId + '&date=' + encodeURIComponent(d.dotted) + '&isSameDay=false&isSubscription=undefined&addressId=');
        break;
       } catch (err) {
        if (err.status === 403 || err.status === 429) { blocked = true; throw err; }
        if (attempt === 1) throw err;
        await sleep(3000);
       }
      }
      const times = Array.isArray(dyn && dyn.DeliveryTimes) ? dyn.DeliveryTimes.map(x => ({value: String(x.Value || ''), text: String(x.Text || '')})).filter(x => x.text) : [];
      let available = true;
      if (!dyn) available = true;
      else {
       if (dyn.ShowDatePicker === false && !Array.isArray(dyn.DeliveryTimes)) available = false;
       const picker = String(dyn.DatePickerDate || '');
       const m = /^(\\d{2})\\.(\\d{2})\\.(\\d{4})$/.exec(picker);
       if (m) {
        const minIso = m[3] + '-' + m[2] + '-' + m[1];
        if (d.iso < minIso) available = false;
       }
       if (i === 0 && dyn.TodayIsDisabled === true) available = false;
      }
      days.push({date: d.iso, available, times});
      await sleep(350);
     }
     out[key] = {city: loc.city, district: loc.district, regionId, updatedAt: Math.floor(Date.now() / 1000), days};
    } catch (error) {
     out[key] = {error: String(error && error.message || error)};
    }
    await sleep(900);
   }
   return out;
  })()`);
  return result || {};
 } finally {
  try { ws?.close(); } catch {}
  try { chrome.kill(); } catch {}
  await sleep(300);
  try { fs.rmSync(userData, {recursive: true, force: true}); } catch {}
 }
}

try {
const dates = istanbulDates(7);
let locations = [];
let outputFile = process.env.DELIVERY_OUT || '';

if (outputFile) {
 for (const raw of String(process.env.DELIVERY_LOCATIONS || '').split(';')) {
  const [city, district] = raw.split('|').map(value => (value || '').trim());
  if (!city || !district) continue;
  locations.push({key: trKey(city, district), city, district});
 }
} else {
 if (SECRET.length < 16) { console.error('FLOWER_SYNC_SECRET is missing.'); process.exit(1); }
 const queueData = await workerJson(BASE + '/api/flower/delivery-queue');
 locations = (Array.isArray(queueData.queue) ? queueData.queue : [])
  .filter(item => item && item.city && item.district)
  .sort((a, b) => (a.lastQueuedAt || 0) - (b.lastQueuedAt || 0))
  .slice(0, 6)
  .map(item => ({key: item.key || trKey(item.city, item.district), city: item.city, district: item.district}));
}
if (!locations.length) {
 console.log('Delivery queue is empty; nothing to sync.');
 process.exit(0);
}
console.log('Syncing live delivery slots for', locations.length, 'location(s)...');
const rawResults = await scrapeLocations(locations, dates);
const schedules = {};
for (const loc of locations) {
 const item = rawResults[loc.key];
 if (!item || item.error || !Array.isArray(item.days)) {
  console.log('  skip', loc.city + ' / ' + loc.district, item?.error || 'no data');
  continue;
 }
 schedules[loc.key] = item;
 console.log('  ok', loc.city + ' / ' + loc.district, 'region', item.regionId, 'slots', item.days.map(d => d.times.length).join(','));
}
if (outputFile) {
 fs.writeFileSync(outputFile, JSON.stringify({updatedAt: Math.floor(Date.now() / 1000), schedules}, null, 1));
 console.log('Wrote', outputFile, Object.keys(schedules).length, 'schedule(s)');
} else {
 if (!Object.keys(schedules).length) { console.warn('No schedule fetched this run; queue kept for retry.'); process.exit(0); }
 try {
  const done = await workerJson(BASE + '/api/flower/delivery-ingest', {method: 'POST', body: JSON.stringify({schedules})});
  console.log('Delivery schedules saved:', done.updated, 'updated,', done.schedules, 'total');
 } catch (error) {
  console.warn('Delivery ingest failed; will retry next run:', error.message);
  process.exit(0);
 }
}

} catch (error) {
 console.warn('delivery_sync_skipped', error?.message || error);
 process.exit(0);
}
