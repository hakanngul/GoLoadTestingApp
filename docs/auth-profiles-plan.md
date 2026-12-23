# Auth profilleri: uygulama planı

Durum: F0-F5 uygulandı (kararlar önerilen şekilde alındı). F6 (Example geçişi) DB kopyasında denendi, gerçek DB'ye uygulanmadı.

İlgili: [backlog.md](backlog.md) (yedek hesaba geçiş maddesi bu planın içinde çözülür).

## Amaç

Locust'taki `register_token()` davranışını GoLoad'a merkezi olarak taşımak:
token bir kez alınsın, tüm testler, test paketleri ve workerlar onu paylaşsın.
Aynı iş şu sorunları da çözer:

- Login'in testin host'undan farklı bir adrese gitmesi
  (`catalog.` testleri `api.stage.example.com/auth/login`'den token alır).
- Her test ve her worker için ayrı login, art arda denemelerde captcha.
- Yedek hesaba geçiş (fallback).
- Test YAML'larında düz metin duran Basic anahtarı ve şifreler.

Mevcut `auth: login / bearer / basic` aynen çalışmaya devam eder.

## Akış

```
Settings › Auth profilleri  (Basic + şifreler ŞİFRELİ)
        │ ① ilk ihtiyaçta TEK login (hesaplar sırayla, fallback)
        ▼
Master token cache  (401 veya TTL dolunca yenilenir)
        │ ② paylaş
        ├──► Test 1 ─┐
        ├──► Test 2 ─┼─► worker A, B, C… (login YOK, token master'dan)
        └──► Test N ─┘

step 401 ─► cache sil ─► TEK yeni login ─► herkes yeni token'ı kullanır
login hatası ─┬─ kalıcı (429/captcha/423) ─► sıradaki hesap
              ├─ geçici (timeout/5xx)    ─► sınırlı deneme + bekleme
              └─ hesaplar bitti           ─► koşum NET hatayla durur
```

## Tasarım kararları (önerilen)

| Konu | Öneri |
|---|---|
| Token nerede alınır | Sadece master. Workerlar login olmaz, token'ı master'dan alır. |
| Cache ömrü | Koşumlar arası paylaşılır. Yeniden login: 401 veya TTL (varsayılan 30 dk). |
| Cache nerede | Master belleğinde; restart'ta silinir. Token DB'ye yazılmaz. |
| Gizli bilgiler | `GOLOAD_SECRET_KEY` ile AES-GCM (webhook'larla aynı). UI/API/MCP'de `***`. |
| Kim yönetir | admin ve superadmin. Testler profili adıyla kullanır. |
| Geriye uyumluluk | Mevcut `auth` tipleri değişmez; profil yeni bir seçenek. |

## Profil örneği

```yaml
name: example-stage-member
login:
  method: POST
  url: https://api.stage.example.com/auth/login     # tam URL, allowlist kontrollü
  headers: {Authorization: "{{basic_auth}}", Content-Type: application/json}
  body: '{"loginName":"{{username}}","password":"{{password}}","refreshtoken":"true"}'
  extract: [{var: token, from: json, expr: data.token}]   # cookie'ler de saklanır (web login)
  success: [{type: status, value: "200"}]
accounts:                     # sırayla fallback
  - {username: "12874686", password: ***}
  - {username: "yedek1",   password: ***}
secret_vars:                  # step'lerde {{basic_auth}}
  basic_auth: ***
failure:
  permanent:                  # bu durumda aynı hesap tekrar denenmez, sıradakine geçilir
    - {type: status, value: "429"}
    - {type: json, expr: statusCode, value: "429"}
    - {type: json, expr: "exceptionInfoList[0].code", op: contains, value: "423"}
  retries: 3                  # geçici hatalar (timeout, 5xx)
  backoff: [1s, 2s]
  between_accounts: 1s
ttl: 30m
```

Test tarafı:

```yaml
auth: {profile: example-stage-member}
steps:
  - name: GET /Member/Get
    path: /Member/Get
    headers: {token: "{{token}}", Authorization: "{{basic_auth}}"}
```

## Fazlar

| # | Faz | İçerik | Dokunulan yerler |
|---|---|---|---|
| F0 | Login backoff | Başarısız login'den sonra aynı kullanıcı için tekrar deneme bekletilir (1s, 2s, 4s… en fazla 30s). VU'lar login servisini art arda dövmez. | `protocol/executor/auth.go` |
| F1 | Profil verisi | `auth_profiles` tablosu (spec JSON + şifreli secrets + version); SQLite/Postgres/MSSQL migration, memory store; CRUD API + "login'i dene"; audit `auth_profile.*`. | `store`, `model`, `api`, `secret` |
| F2 | Token sağlayıcı (master) | `AuthProvider`: profil başına singleflight tek login, hesap rotasyonu, hata politikası, hesaplar bitince koşumu hata ile bitirme. `auth.profile` alanı ve doğrulaması; login URL'si allowlist'e girer; `try_test` cache'i kullanır. | `scenario/types.go` (sözleşme), `executor`, `engine`, `runner`, `trial`, `allowlist` |
| F3 | Worker dağıtımı | `StartRun` içinde token + cookie; worker → `AuthExpired`, master → `AuthUpdate`. Workerlar şifre görmez. | `proto/cluster.proto`, `cluster` |
| F4 | UI | Settings › Auth profilleri (liste, form, hesaplar, "Login'i dene", cache durumu, "Token'ı unut"); test editöründe profil seçimi; EN/TR. | `web/src` |
| F5 | MCP + doküman | `list_auth_profiles` (gizli bilgi yok), guide, `docs/auth-profiles.md`, README. | `mcpserver`, `docs` |
| F6 | Example geçişi | `example-stage-member` (API token), `example-stage-web` (UI cookie) ve farklı hesaplı profiller; 150 test profile çevrilir, kalan 19 test yüklenir, yavaş tempoda doğrulanır. | GoLoad DB, dönüştürücü |

Kabul testi: sahte login sunucusu, 3 testlik paket, 2 worker → login sayısı tam 1;
401 → 1 yeniden login; kalıcı hata → sıradaki hesap; hesaplar bitti → koşum net hata ile durur.

## Riskler

- gRPC'de TLS yok: token master'dan workera düz gider. Bugün şifreler YAML'da aynı yoldan gidiyor; gRPC TLS bu işten sonra önceliklendirilmeli.
- `scenario/types.go` sözleşme dosyası; `auth.profile` alanı bu planla eklenir.
- `GOLOAD_SECRET_KEY` yoksa profiller düz metin saklanır, UI uyarır.
- Sunucusuz CLI `run` profil kullanamaz; açık hata verir.

## Alınan kararlar

1. Cache koşumlar arası paylaşılır (TTL varsayılan 30 dk); 30 sn'den genç token 401 ile düşürülmez.
2. Profilleri admin yetkisi yönetir (superadmin, master token, admin API token).
3. Workerlar token'ı master'dan alır; şifre görmez.
