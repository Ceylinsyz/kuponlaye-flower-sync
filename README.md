# KuponlaYe — ÇiçekSepeti Katalog Senkronizasyonu (GitHub Actions)

Bu klasör tek başına bir GitHub reposu olarak kullanılır. Bilgisayar kapalıyken de
GitHub sunucularında her 10 dakikada bir ÇiçekSepeti API'sinden tüm katalogu
(fiyatlar, yeni ürünler, rozet/teslimat bilgileri) çeker ve KuponlaYe Worker'ına
gönderir; Worker katalogu tek seferde atomik olarak D1'e yazar.

## Kurulum

1. GitHub'da yeni bir repo aç.
   - **Public repo:** GitHub Actions dakikaları sınırsız → `*/10 * * * *` (10 dk) aynen kalabilir; `*/5 * * * *` da yapılabilir.
   - **Private repo:** ücretsiz 2.000 dk/ay → cron'u `0 * * * *` (saatlik) yap.
2. Bu `flower-sync` klasörünün içindeki her şeyi repo köküne yükle.
3. Repo → Settings → Secrets and variables → Actions → **New repository secret**:
   - Ad: `FLOWER_SYNC_SECRET`
   - Değer: KuponlaYe tarafından verilen senkronizasyon anahtarı.
4. Repo → Actions → “CicekSepeti Catalog Sync” → **Run workflow** ile bir kez çalıştır.
   Yeşil tik gelirse kurulum tamam; bundan sonra cron ile otomatik çalışır.

## Notlar
- Workflow yalnızca katalogu günceller; site deploy'u yapmaz.
- Katalog önce `flower_catalog_stage` tablosuna yazılır, sonra tek transaction'da `flower_catalog` ile yer değiştirir; yarıda kalan senkron canlı katalogu bozmaz.
- GitHub cron'ları yoğunlukta birkaç dakika gecikebilir. Anında güncelleme için Actions → Run workflow.
- `FLOWER_SYNC_SECRET` yalnızca katalog yazma yetkisi olan özel bir anahtardır; başka hiçbir işlem yapamaz.
