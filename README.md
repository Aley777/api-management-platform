# API Management Platform

Geliştiricilerin API'lerini kaydedip, anahtar üretip, limit koyup, kullanımını izleyebildiği bir platform.
Node.js · Express · PostgreSQL · Redis · JWT · Docker · OpenAPI/Swagger

## Nasıl çalışır?

```
Tüketici ──x-api-key──▶  /gateway/{slug}/...  ──▶  Upstream API (senin sunucun)
                          │  1. anahtar doğrula (Redis cache → Postgres)
                          │  2. rate limit (sliding window, Redis Lua, atomik)
                          │  3. günlük/aylık kota (Redis Lua, atomik)
                          │  4. isteği proxy'le (stream, timeout, SSRF koruması)
                          └─ 5. log'u belleğe yaz → toplu olarak Postgres'e (istek yolunu yavaşlatmaz)

Geliştirici ──JWT──▶  /api/v1/...   (API, anahtar, endpoint dokümanı, istatistik, log yönetimi)
Panel                 /               (yönetim arayüzü)
Dokümantasyon         /docs           (platformun kendi API'si)
                      /docs/{slug}    (kullanıcının API'si için otomatik üretilen Swagger UI)
```

## Özellikler

| İstenen | Karşılığı |
|---|---|
| API oluşturma | `POST /api/v1/apis` (ad, upstream URL, limitler, sürüm, durum) |
| API key üretme | `POST /api/v1/apis/:id/keys`. Secret yalnızca bir kez gösterilir, DB'de SHA-256 hash'i tutulur. İptal, yenileme (rotate), son kullanma tarihi var |
| Rate limiting | Anahtar başına dakikalık sliding-window limit. API varsayılanı + anahtar bazlı override. `X-RateLimit-*` ve `Retry-After` başlıkları |
| Kullanım limitleri | Günlük ve aylık kota (anahtar başına, UTC). Aşılınca `429 quota_exceeded` |
| İstatistikler | `GET /apis/:id/stats?range=1h\|24h\|7d\|30d`: toplam, hata oranı, ort./p95 gecikme, zaman serisi, top endpoint'ler, durum kodları, top anahtarlar |
| İstek ve hata logları | `request_logs` (her gateway isteği) ve `error_logs` (gateway hataları, upstream 5xx). Filtre + cursor sayfalama. Saklama süresi `LOG_RETENTION_DAYS` |
| Dokümantasyon | Endpoint'leri tanımla → `/docs/{slug}` altında OpenAPI 3 + Swagger UI (try-it-out dahil) |
| JWT | 15 dk access token + döndürülen (rotating) refresh token, yeniden kullanım tespiti |

## Hızlı başlangıç (Docker)

```bash
docker compose up --build
# Panel:  http://localhost:3000     Docs: http://localhost:3000/docs
```

Yerel geliştirme (Node 20+, çalışan Postgres + Redis):

```bash
cp .env.example .env     # DATABASE_URL, REDIS_URL ve JWT secret'larını düzenle
npm install
npm run dev              # migration'lar açılışta otomatik çalışır
npm test                 # birim testleri
npm run smoke            # çalışan sunucuya karşı uçtan uca test (ALLOW_PRIVATE_UPSTREAMS=true gerekir)
```

## Kullanım örneği

```bash
# 1) hesap + API
TOKEN=$(curl -s localhost:3000/api/v1/auth/register -H 'content-type: application/json' \
  -d '{"email":"me@example.com","password":"supersecret1","name":"Me"}' | jq -r .accessToken)

API=$(curl -s localhost:3000/api/v1/apis -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"name":"Todos","upstreamUrl":"https://jsonplaceholder.typicode.com","rateLimitPerMinute":30,"dailyQuota":1000}')
ID=$(echo $API | jq -r .id); SLUG=$(echo $API | jq -r .slug)

# 2) anahtar
KEY=$(curl -s localhost:3000/api/v1/apis/$ID/keys -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"name":"web"}' | jq -r .secret)

# 3) gateway üzerinden çağır
curl -i localhost:3000/gateway/$SLUG/todos/1 -H "x-api-key: $KEY"
```

## Render'a deploy (önerilen)

1. Projeyi bir GitHub reposuna push et.
2. Render → **New → Blueprint** → repoyu seç. `render.yaml` şunları birlikte oluşturur: web servisi (Docker), PostgreSQL, Redis (Key Value). `DATABASE_URL`, `REDIS_URL` ve JWT secret'ları otomatik bağlanır/üretilir.
3. Deploy bitince açılışta migration'lar otomatik çalışır (`AUTO_MIGRATE=true`). Kontrol: `https://<servis>.onrender.com/ready`
4. `PUBLIC_URL` vermen gerekmez, Render'ın `RENDER_EXTERNAL_URL` değeri kullanılır. Özel domain bağlarsan `PUBLIC_URL`'i o domain yap.

Plan notları (güncel planları Render panelinden doğrula):
- **Free web servisi** boşta uyur, ilk istek yavaş olur. Gateway sürekli açık olmalıysa en az Starter kullan.
- **Free Postgres** 30 gün sonra silinir. Gerçek kullanımda ücretli plana geç.
- Redis'te rate limit/kota sayaçları durur. Persistence için ücretli Key Value planı kullan.

### Vercel hakkında

Bu proje Vercel'e uygun değil: gateway uzun süren stream'li proxy bağlantıları, kalıcı Postgres/Redis bağlantıları ve bellekte toplu log yazımı kullanıyor. Bunlar serverless fonksiyon modeliyle çalışmaz. Önerilen yapı: backend Render'da, istersen ayrı bir frontend'i Vercel'de yayınlayıp `CORS_ORIGINS` ile izin vermek.

## Ortam değişkenleri

`.env.example` dosyasında hepsi var. Önemliler:

| Değişken | Açıklama |
|---|---|
| `DATABASE_URL`, `REDIS_URL` | Bağlantılar (zorunlu) |
| `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` | En az 32 karakter. Production'da yoksa uygulama açılmaz |
| `TRUST_PROXY` | Önündeki proxy sayısı (Render: `1`). IP bazlı limitler buna bağlı |
| `ALLOW_PRIVATE_UPSTREAMS` | Production'da `false` kalmalı (SSRF koruması) |
| `GATEWAY_FAIL_OPEN` | Redis çökerse trafiği geçir (`true`) ya da 503 dön (`false`) |
| `LOG_RETENTION_DAYS` | Log saklama süresi (varsayılan 30) |
| `ALLOW_REGISTRATION` | Kayıtları kapatmak için `false` |

## Güvenlik notları

- API key'ler hash'li saklanır, secret yalnızca oluşturulurken görünür. Geçersiz key denemeleri IP başına sınırlanır.
- Upstream URL'ler özel/loopback/metadata adreslerine (SSRF) karşı hem kayıt sırasında hem **bağlantı anında** (DNS rebinding) kontrol edilir. Redirect'ler takip edilmez.
- Gateway path traversal'ı (`..`) reddeder, istek gövdesi `GATEWAY_MAX_BODY_BYTES` ile sınırlıdır, `x-api-key` upstream'e iletilmez.
- Login, kayıt ve yönetim API'si Redis tabanlı limitlerle korunur. Parolalar bcrypt (cost 12).
- Refresh token rotasyonu: kullanılmış token tekrar gelirse kullanıcının tüm oturumları iptal edilir.

## Ölçekleme ve sonraki adımlar

- Çok yüksek trafikte `request_logs` için tarih bazlı partition ve saatlik özet tablosu (rollup) ekle. Şu an istatistikler ham log üzerinden hesaplanıyor.
- Birden fazla instance çalıştırabilirsin: limitler Redis'te, cache Redis'te, retention job'ı advisory lock'la tek çalışır.
- Fikirler: takım/organizasyon, webhook ile kota uyarıları, OpenAPI dosyası import, Prometheus metrikleri, ücretlendirme planları.
