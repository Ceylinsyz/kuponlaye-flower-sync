// ÇiçekSepeti storefront catalog. Prices and availability live on the server so
// the browser cannot alter a cart total or add an item that is not deliverable.

export const FLOWER_PRODUCT = 'ciceksepeti-1500-altlimitsiz';
export const FLOWER_MAX_CART_CENTS = 150000;
export const FLOWER_MAX_QTY = 10;

export const TR_CITIES = [
 'Adana','Adıyaman','Afyonkarahisar','Ağrı','Aksaray','Amasya','Ankara','Antalya','Ardahan','Artvin',
 'Aydın','Balıkesir','Bartın','Batman','Bayburt','Bilecik','Bingöl','Bitlis','Bolu','Burdur',
 'Bursa','Çanakkale','Çankırı','Çorum','Denizli','Diyarbakır','Düzce','Edirne','Elazığ','Erzincan',
 'Erzurum','Eskişehir','Gaziantep','Giresun','Gümüşhane','Hakkâri','Hatay','Iğdır','Isparta','İstanbul',
 'İzmir','Kahramanmaraş','Karabük','Karaman','Kars','Kastamonu','Kayseri','Kırıkkale','Kırklareli','Kırşehir',
 'Kilis','Kocaeli','Konya','Kütahya','Malatya','Manisa','Mardin','Mersin','Muğla','Muş',
 'Nevşehir','Niğde','Ordu','Osmaniye','Rize','Sakarya','Samsun','Şanlıurfa','Siirt','Sinop',
 'Sivas','Şırnak','Tekirdağ','Tokat','Trabzon','Tunceli','Uşak','Van','Yalova','Yozgat','Zonguldak'
];

export const SAME_DAY_CITIES = new Set([
 'Adana','Ankara','Antalya','Aydın','Balıkesir','Bursa','Denizli','Diyarbakır','Eskişehir','Gaziantep',
 'Hatay','İstanbul','İzmir','Kayseri','Kocaeli','Konya','Manisa','Mersin','Muğla','Sakarya',
 'Samsun','Şanlıurfa','Tekirdağ','Trabzon'
]);

import {FLOWER_PRODUCTS} from './flower-products.mjs';
import {verifyFlowerItem} from './flower-tokens.mjs';
export {FLOWER_PRODUCTS};

export const FLOWER_CATEGORIES = [
 {id:'buket',name:'Çiçek Buketleri'},
 {id:'gul',name:'Güller'},
 {id:'saksi',name:'Orkide & Saksı Çiçekleri'},
 {id:'gurme',name:'Gurme Lezzetler'},
 {id:'hediye',name:'Hediye Setleri'}
];

const PRODUCT_MAP = new Map(FLOWER_PRODUCTS.map(product => [product.id, product]));

export function isFlowerCity(city) {
 return typeof city === 'string' && TR_CITIES.includes(city);
}

export function buildFlowerCatalog(city, product) {
 const cleanCity = isFlowerCity(city) ? city : '';
 const sameDay = cleanCity ? SAME_DAY_CITIES.has(cleanCity) : null;
 const items = FLOWER_PRODUCTS
  .filter(product => !product.sameDayOnly || sameDay !== false)
  .map(product => ({
   ...product,
   delivery: sameDay === null ? 'Konumuna göre teslimat'
    : sameDay ? (product.sameDayOnly ? 'Aynı gün teslimat' : 'Aynı gün / hızlı teslimat')
    : '1-3 iş günü teslimat'
  }));
 const categories = [{id:'all',name:'Tümü'}, ...FLOWER_CATEGORIES]
  .map(category => ({...category, count: category.id === 'all' ? items.length : items.filter(item => item.category === category.id).length}));
 return {
  cities: TR_CITIES,
  city: cleanCity,
  sameDay,
  categories,
  items,
  maxCartCents: FLOWER_MAX_CART_CENTS,
  maxQty: FLOWER_MAX_QTY,
  product
 };
}

export class FlowerCartError extends Error {
 constructor(status, message) { super(message); this.status = status; }
}

export async function validateFlowerCart(env, rawItems, city) {
 if (!isFlowerCity(city)) throw new FlowerCartError(400, 'Teslimat ilini seç.');
 if (!Array.isArray(rawItems) || rawItems.length < 1 || rawItems.length > 30)
  throw new FlowerCartError(400, 'Sepetin boş veya çok fazla ürün içeriyor.');
 const merged = new Map();
 for (const raw of rawItems) {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id || raw.id.length > 120)
   throw new FlowerCartError(400, 'Sepetteki bir ürün geçersiz.');
  if (!Number.isInteger(raw.qty) || raw.qty < 1 || raw.qty > FLOWER_MAX_QTY)
   throw new FlowerCartError(400, 'Ürün adedi 1 ile ' + FLOWER_MAX_QTY + ' arasında olmalı.');
  // Every cart line carries a catalog-signed token; price, name and link come from the token.
  const payload = await verifyFlowerItem(env, raw.sig);
  if (!payload || payload.id !== raw.id || typeof payload.name !== 'string' || !payload.name ||
      !Number.isSafeInteger(payload.priceCents) || payload.priceCents < 1)
   throw new FlowerCartError(400, 'Sepetteki bir ürün doğrulanamadı. Sayfayı yenileyip sepetini tekrar oluştur.');
  const previous = merged.get(payload.id);
  const qty = (previous?.qty || 0) + raw.qty;
  if (qty > FLOWER_MAX_QTY)
   throw new FlowerCartError(400, payload.name + ' için en fazla ' + FLOWER_MAX_QTY + ' adet ekleyebilirsin.');
  merged.set(payload.id, {payload, qty});
 }
 const items = [...merged.values()].map(({payload, qty}) => ({
  id: payload.id, name: payload.name, qty, unitPriceCents: payload.priceCents,
  lineTotalCents: payload.priceCents * qty,
  image: typeof payload.image === 'string' ? payload.image.slice(0, 500) : '',
  url: typeof payload.url === 'string' ? payload.url.slice(0, 200) : ''
 }));
 const totalCents = items.reduce((sum, item) => sum + item.lineTotalCents, 0);
 if (totalCents > FLOWER_MAX_CART_CENTS)
  throw new FlowerCartError(400, 'Sepet tutarı 1.500 TL’yi aşamaz.');
 return {items, totalCents};
}
