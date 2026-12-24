// ÇiçekSepeti storefront catalog backed by the synced `flower_catalog` table.
// scripts/sync-flower-catalog.mjs pulls the public ciceksepeti.com storefront API
// into D1; the Worker then serves categories/pages from D1 and signs every item.
// When the table is empty or the request has no location yet, the embedded
// snapshot catalog is served instead, so the page always has products.
import {
 TR_CITIES, FLOWER_CATEGORIES, FLOWER_MAX_CART_CENTS, FLOWER_MAX_QTY,
 isFlowerCity, buildFlowerCatalog
} from './flower-catalog.mjs';
import {signFlowerItem} from './flower-tokens.mjs';

const PAGE_SIZE = 30;

export const FLOWER_CATEGORY_HANDLES = {
 all: 'cicek',
 buket: 'cicek-buketleri',
 gul: 'guller',
 saksi: 'saksi-cicekleri',
 gurme: 'bonnyfood',
 hediye: 'her-gun-ayni-gun-teslim-hediye-setleri',
 indirim: 'indirimli-urunler'
};

function trPriceToNumber(text) {
 if (typeof text !== 'string') return null;
 let clean = text.replace(/[^\d.,]/g, '');
 if (!clean) return null;
 if (clean.includes(',') && clean.includes('.')) clean = clean.replace(/\./g, '').replace(',', '.');
 else if (clean.includes(',')) clean = clean.replace(',', '.');
 else if (clean.includes('.')) {
  const parts = clean.split('.');
  // "1.449" is a thousands separator; "899.99" is a decimal point.
  if (parts.length > 1 && parts[parts.length - 1].length === 3 && parts.slice(0, -1).every(part => part.length <= 3)) clean = parts.join('');
 }
 const value = Number(clean);
 return Number.isFinite(value) && value > 0 ? value : null;
}

// Converts one upstream listing product into our catalog item shape. Used by the
// sync script; also keeps price, photo, review, badge and delivery text identical.
export function mapUpstreamProduct(product, requestedCategory) {
 const price = product?.price?.finalPrice;
 const link = typeof product?.link === 'string' ? product.link.replace(/^\//, '').trim() : '';
 if (typeof product?.name !== 'string' || !product.name.trim() || !link || link.length > 110) return null;
 if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0) return null;
 const priceCents = Math.round(price * 100);
 const oldPrice = trPriceToNumber(product.price?.strikeoutDiscountPrice?.oldPriceText);
 const oldPriceCents = oldPrice ? Math.round(oldPrice * 100) : null;
 const reviewCount = typeof product.reviewCount === 'string' ? product.reviewCount.replace(/[()]/g, '').trim().slice(0, 20) : '';
 const ratingNumber = typeof product.ratingAverage === 'string' ? Number(product.ratingAverage.replace(',', '.')) : null;
 const rating = Number.isFinite(ratingNumber) && ratingNumber > 0 ? ratingNumber : null;
 const treeNames = Array.isArray(product.categoryTree) ? product.categoryTree.map(node => String(node?.name || '').toLocaleLowerCase('tr-TR')) : [];
 let category = requestedCategory;
 if (requestedCategory === 'all') {
  category = treeNames.some(name => /gül|gul/.test(name)) ? 'gul'
   : treeNames.some(name => /orkide|saksı|saksi/.test(name)) ? 'saksi'
   : treeNames.some(name => /çikolata|gurme|lezzet|yenilebilir/.test(name)) ? 'gurme'
   : treeNames.some(name => /hediye|set/.test(name)) ? 'hediye'
   : 'buket';
 }
 const image = typeof product.image === 'string' && /^https:\/\//.test(product.image) ? product.image : '';
 const badge = typeof product.customBadge?.text === 'string' ? product.customBadge.text.trim().slice(0, 40) : '';
 const delivery = typeof product.deliveryInfo?.text === 'string' && product.deliveryInfo.text.trim()
  ? product.deliveryInfo.text.trim().slice(0, 60) : 'Aynı Gün Ücretsiz Teslimat';
 return {
  id: link, name: product.name.trim().slice(0, 160), category, priceCents,
  ...(oldPriceCents && oldPriceCents > priceCents ? {oldPriceCents} : {}),
  image, url: '/' + link, ...(reviewCount ? {reviewCount} : {}), ...(rating ? {rating} : {}),
  ...(badge ? {badge} : {}), delivery
 };
}

async function signCatalogItem(env, item) {
 const payload = {
  id: item.id, name: item.name, priceCents: item.priceCents, image: item.image, url: item.url, category: item.category,
  ...(item.oldPriceCents ? {oldPriceCents: item.oldPriceCents} : {}),
  ...(item.badge ? {badge: item.badge} : {})
 };
 return {...item, sig: await signFlowerItem(env, payload)};
}

function buildCategories(counts) {
 const list = [{id: 'all', name: 'Tümü'}, ...FLOWER_CATEGORIES, {id: 'indirim', name: 'İndirimli Ürünler'}];
 return list.map(category => ({...category, count: counts && Number.isFinite(counts[category.id]) ? counts[category.id] : null}));
}

async function fallbackCatalog(env, {city, district, category, page, product}) {
 const base = buildFlowerCatalog(city, product);
 const allItems = base.items.map(item => {
  const delivery = item.sameDayOnly ? 'Aynı Gün Ücretsiz Teslimat'
   : base.sameDay === false ? '1-3 İş Günü Teslimat'
   : base.sameDay === true ? 'Aynı Gün Ücretsiz Teslimat' : 'Konumuna Göre Teslimat';
  return {...item, delivery};
 });
 const counts = {
  all: allItems.length,
  indirim: allItems.filter(item => item.oldPriceCents && item.oldPriceCents > item.priceCents).length,
  ...Object.fromEntries(FLOWER_CATEGORIES.map(cat => [cat.id, allItems.filter(item => item.category === cat.id).length]))
 };
 let items = allItems;
 if (category === 'indirim') items = allItems.filter(item => item.oldPriceCents && item.oldPriceCents > item.priceCents);
 else if (category !== 'all') items = allItems.filter(item => item.category === category);
 const totalCount = items.length;
 const start = (page - 1) * PAGE_SIZE;
 const pageItems = await Promise.all(items.slice(start, start + PAGE_SIZE).map(item => signCatalogItem(env, item)));
 return {
  live: false, source: 'snapshot', city: base.city, district, category, page, totalCount,
  hasNextPage: start + PAGE_SIZE < totalCount, items: pageItems, categories: buildCategories(counts),
  cities: TR_CITIES, maxCartCents: FLOWER_MAX_CART_CENTS, maxQty: FLOWER_MAX_QTY, product
 };
}

async function syncedCatalog(env, {city, district, category, page, product}) {
 try {
  const countRow = await env.DB.prepare('SELECT COUNT(*) AS total FROM flower_catalog WHERE category=?').bind(category).first();
  const total = Number(countRow?.total || 0);
  if (!total) return null;
  const start = (page - 1) * PAGE_SIZE;
  const rows = await env.DB.prepare('SELECT * FROM flower_catalog WHERE category=? ORDER BY position LIMIT ? OFFSET ?')
   .bind(category, PAGE_SIZE, start).all();
  const items = await Promise.all((rows.results || []).map(row => signCatalogItem(env, {
   id: row.id, name: row.name, category: row.product_category || category, priceCents: row.price_cents,
   ...(row.old_price_cents && row.old_price_cents > row.price_cents ? {oldPriceCents: row.old_price_cents} : {}),
   image: row.image, url: row.url,
   ...(row.review_count ? {reviewCount: row.review_count} : {}),
   ...(Number.isFinite(row.rating) && row.rating > 0 ? {rating: row.rating} : {}),
   ...(row.badge ? {badge: row.badge} : {}),
   delivery: row.delivery || 'Aynı Gün Ücretsiz Teslimat'
  })));
  const countRows = await env.DB.prepare('SELECT category, COUNT(*) AS total FROM flower_catalog GROUP BY category').all();
  const counts = Object.fromEntries((countRows.results || []).map(row => [row.category, Number(row.total)]));
  return {
   live: true, source: 'flower_catalog', city, district, category, page, totalCount: total,
   hasNextPage: start + PAGE_SIZE < total, items, categories: buildCategories(counts),
   cities: TR_CITIES, maxCartCents: FLOWER_MAX_CART_CENTS, maxQty: FLOWER_MAX_QTY, product
  };
 } catch (error) {
  console.warn('flower_catalog_db_failed', error?.message || 'error');
  return null;
 }
}

function foldSearch(value) {
 return String(value || '').toLocaleLowerCase('tr-TR')
  .replace(/ç/g, 'c').replace(/ğ/g, 'g').replace(/ı/g, 'i').replace(/ö/g, 'o').replace(/ş/g, 's').replace(/ü/g, 'u')
  .replace(/[âà]/g, 'a').replace(/[îï]/g, 'i').replace(/[ûù]/g, 'u')
  .replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function rowToCatalogItem(row, fallbackCategory) {
 return {
  id: row.id, name: row.name, category: row.product_category || fallbackCategory, priceCents: row.price_cents,
  ...(row.old_price_cents && row.old_price_cents > row.price_cents ? {oldPriceCents: row.old_price_cents} : {}),
  image: row.image, url: row.url,
  ...(row.review_count ? {reviewCount: row.review_count} : {}),
  ...(Number.isFinite(row.rating) && row.rating > 0 ? {rating: row.rating} : {}),
  ...(row.badge ? {badge: row.badge} : {}),
  delivery: row.delivery || 'Aynı Gün Ücretsiz Teslimat'
 };
}

export async function flowerSearchCatalog(env, {q, page, city, district, category, product}) {
 const raw = String(q || '').trim().slice(0, 80);
 const phrase = foldSearch(raw);
 const tokens = [...new Set(phrase.split(' ').filter(token => token.length >= 2))].slice(0, 8);
 const cleanPage = Number.isSafeInteger(page) && page >= 1 && page <= 500 ? page : 1;
 const cleanCity = isFlowerCity(city) ? city : '';
 const cleanDistrict = typeof district === 'string' ? district.trim().slice(0, 60) : '';
 const cleanCategory = Object.prototype.hasOwnProperty.call(FLOWER_CATEGORY_HANDLES, category) ? category : 'all';
 const start = (cleanPage - 1) * PAGE_SIZE;

 let dbOk = false, scoredRows = [], counts = {};
 if (env.DB && tokens.length) {
  try {
   const placeholders = tokens.map(() => 'search_text LIKE ?').join(' OR ');
   const result = await env.DB.prepare(
    'SELECT id,name,product_category,price_cents,old_price_cents,image,url,review_count,rating,badge,delivery,search_text FROM flower_catalog WHERE ' + placeholders + ' LIMIT 4000'
   ).bind(...tokens.map(token => '%' + token + '%')).all();
   dbOk = true;
   const unique = new Map();
   for (const row of result.results || []) if (!unique.has(row.id)) unique.set(row.id, row);
   for (const row of unique.values()) {
    const text = row.search_text || foldSearch(row.name);
    let score = 0;
    for (const token of tokens) if (text.includes(token)) score += token.length >= 4 ? 3 : 1;
    if (phrase && text.includes(phrase)) score += 8;
    if (score > 0) scoredRows.push({row, score});
   }
   scoredRows.sort((a, b) => b.score - a.score || (Number(b.row.rating) || 0) - (Number(a.row.rating) || 0) ||
    String(a.row.name).localeCompare(String(b.row.name), 'tr'));
   const countRows = await env.DB.prepare('SELECT category, COUNT(*) AS total FROM flower_catalog GROUP BY category').all();
   counts = Object.fromEntries((countRows.results || []).map(row => [row.category, Number(row.total)]));
  } catch (error) {
   console.warn('flower_search_db_failed', error?.message || 'error');
   dbOk = false;
  }
 }

 if (!dbOk) {
  const base = buildFlowerCatalog(cleanCity, product);
  const matched = [];
  for (const item of base.items) {
   const text = foldSearch(item.name);
   let score = 0;
   for (const token of tokens) if (text.includes(token)) score += token.length >= 4 ? 3 : 1;
   if (phrase && text.includes(phrase)) score += 8;
   if (score > 0) matched.push({item, score});
  }
  matched.sort((a, b) => b.score - a.score);
  const totalCount = matched.length;
  const items = await Promise.all(matched.slice(start, start + PAGE_SIZE).map(({item}) => {
   const delivery = item.sameDayOnly ? 'Aynı Gün Ücretsiz Teslimat'
    : base.sameDay === false ? '1-3 İş Günü Teslimat'
    : base.sameDay === true ? 'Aynı Gün Ücretsiz Teslimat' : 'Konumuna Göre Teslimat';
   return signCatalogItem(env, {...item, delivery});
  }));
  const fallbackCounts = {
   all: base.items.length,
   indirim: base.items.filter(item => item.oldPriceCents && item.oldPriceCents > item.priceCents).length,
   ...Object.fromEntries(FLOWER_CATEGORIES.map(cat => [cat.id, base.items.filter(item => item.category === cat.id).length]))
  };
  return {
   live: false, source: 'snapshot', search: raw, city: base.city, district: cleanDistrict, category: cleanCategory,
   page: cleanPage, totalCount, hasNextPage: start + PAGE_SIZE < totalCount, items,
   categories: buildCategories(fallbackCounts), cities: TR_CITIES, maxCartCents: FLOWER_MAX_CART_CENTS, maxQty: FLOWER_MAX_QTY, product
  };
 }

 const totalCount = scoredRows.length;
 const items = await Promise.all(scoredRows.slice(start, start + PAGE_SIZE).map(({row}) =>
  signCatalogItem(env, rowToCatalogItem(row, cleanCategory))));
 return {
  live: true, source: 'flower_catalog', search: raw, city: cleanCity, district: cleanDistrict, category: cleanCategory,
  page: cleanPage, totalCount, hasNextPage: start + PAGE_SIZE < totalCount, items,
  categories: buildCategories(counts), cities: TR_CITIES, maxCartCents: FLOWER_MAX_CART_CENTS, maxQty: FLOWER_MAX_QTY, product
 };
}

const geoCache = new Map();
function geoCacheGet(key) {
 const hit = geoCache.get(key);
 if (hit && hit.expires > Date.now()) return hit.value;
 if (hit) geoCache.delete(key);
 return undefined;
}
function geoCacheSet(key, value) {
 if (geoCache.size > 400) geoCache.clear();
 geoCache.set(key, {expires: Date.now() + 60 * 60 * 1000, value});
}
// Proxied OpenStreetMap geocoding for the map pin picker (Nominatim usage policy friendly:
// Norwegian egress is not blocked and results are cached; the browser never talks to OSM directly).
export async function flowerGeocode(kind, {q, lat, lon}) {
 const key = kind === 'search'
  ? 'search:' + String(q).toLocaleLowerCase('tr-TR')
  : 'reverse:' + (Math.round(Number(lat) * 10000) / 10000) + ',' + (Math.round(Number(lon) * 10000) / 10000);
 const cached = geoCacheGet(key);
 if (cached !== undefined) return cached;
 const url = kind === 'search'
  ? 'https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&countrycodes=tr&limit=6&accept-language=tr&q=' + encodeURIComponent(q)
  : 'https://nominatim.openstreetmap.org/reverse?format=jsonv2&addressdetails=1&accept-language=tr&lat=' + encodeURIComponent(lat) + '&lon=' + encodeURIComponent(lon);
 let data = null;
 try {
  const response = await fetch(url, {
   headers: {Accept: 'application/json', 'Accept-Language': 'tr', 'User-Agent': 'KuponlaYe/1.0 (https://kuponlaye.com)'},
   signal: AbortSignal.timeout(9000)
  });
  if (response.ok) data = await response.json();
 } catch {}
 if (data) geoCacheSet(key, data);
 return data;
}

export async function flowerStoreCatalog(env, {city, district, category, page, product}) {
 const cleanCity = isFlowerCity(city) ? city : '';
 const cleanDistrict = typeof district === 'string' ? district.trim().slice(0, 60) : '';
 const cleanCategory = Object.prototype.hasOwnProperty.call(FLOWER_CATEGORY_HANDLES, category) ? category : 'all';
 const cleanPage = Number.isSafeInteger(page) && page >= 1 && page <= 500 ? page : 1;
 if (cleanCity && env.DB) {
  const synced = await syncedCatalog(env, {city: cleanCity, district: cleanDistrict, category: cleanCategory, page: cleanPage, product});
  if (synced) return synced;
 }
 return fallbackCatalog(env, {city: cleanCity, district: cleanDistrict, category: cleanCategory, page: cleanPage, product});
}
