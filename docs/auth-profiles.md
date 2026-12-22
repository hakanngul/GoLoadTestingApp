# Auth profilleri

Auth profili, merkezi olarak yönetilen ve paylaşılan bir login tanımıdır.
Locust'taki `register_token()` davranışının GoLoad karşılığıdır: token
**bir kez** alınır; aynı profili kullanan tüm testler, test paketleri ve
workerlar onu paylaşır.

Plan ve gerekçeler: [auth-profiles-plan.md](auth-profiles-plan.md).

## Ne zaman kullanılır

- Login, testin host'undan farklı bir adrese gidiyorsa
  (ör. `catalog.` testleri `api.…/auth/login`'den token alır).
- Aynı hesapla çok sayıda test çalışıyorsa (her test ayrı login olmasın,
  captcha / rate limit'e takılmasın).
- Yedek hesap (fallback) gerekiyorsa.
- Şifreler ve gateway anahtarları test YAML'larında görünmesin isteniyorsa.

Testin kendi login'i (`auth: {type: login}`) aynen çalışmaya devam eder.

## Akış

```
Settings › Auth profilleri  (şifreler ve gizli değişkenler ŞİFRELİ)
        │ ① koşum başlamadan TEK login (hesaplar sırayla)
        ▼
Master token cache  (401 veya TTL dolunca yenilenir)
        │ ② paylaş
        ├──► Test 1 ─┐
        ├──► Test 2 ─┼─► worker A, B… (login YOK, token master'dan)
        └──► Test N ─┘
```

- Koşum başlarken master login olur (veya cache'teki login'i kullanır).
  Login olamazsa koşum **başlamaz**, net bir hata döner.
- Bir step 401 dönerse login bir kez yenilenir ve herkes yenisini kullanır.
  Yeni login **sıradaki hesapla** yapılır; art arda 401'lerde yeniden login
  5 sn, 10 sn, 15 sn, sonra en fazla 20 sn bekletilir (1 dk sorunsuz yaşayan
  bir login sayacı sıfırlar). Böylece hep 401 dönen bir endpoint login
  fırtınası yaratamaz.
  Dağıtık koşumda worker `AuthExpired` gönderir, master tek login yapar,
  tüm workerlara `AuthUpdate` yollar.
- Hiçbir hesap login olamıyorsa (hepsi kalıcı hata) koşum `error`
  durumuyla ve sebebiyle biter; sonsuz login denemesi olmaz.
- `try_test` (Test isteği) de aynı cache'i kullanır; tekrar tekrar denemek
  yeni login yapmaz.
- Cache master belleğindedir; sunucu yeniden başlarsa ilk ihtiyaçta yeniden
  login olunur. Token DB'ye yazılmaz.

## Profil alanları

| Alan | Açıklama |
|---|---|
| `name` | Benzersiz ad; testler bununla kullanır. |
| `login.url` | Tam URL (`https://…`). Hedef allowlist'inden geçmelidir. |
| `login.method` | Varsayılan `POST`. |
| `login.headers`, `login.body` | `{{username}}`, `{{password}}` ve gizli değişkenler kullanılabilir. |
| `login.extract` | Yanıttan alınan değişkenler (`json`, `header`, `regex`). Login sadece cookie set ediyorsa boş olabilir; cookie'ler otomatik paylaşılır. |
| `login.expect_status` | Başarılı login'in status'ü; `0` = 400 altı her şey. |
| `accounts` | Sırayla denenen hesaplar (en az bir). |
| `secret_vars` | Gizli değişkenler (ör. `basic_auth`). Login'de ve testin her step'inde `{{ad}}` olarak kullanılır. |
| `failure.permanent_status` | Bu status'lerde hesap **kalıcı** başarısız sayılır (ör. `429`, `423`). |
| `failure.permanent_body` | Yanıt gövdesi bunlardan birini içeriyorsa kalıcı (ör. `captchaRequired`). |
| `failure.retries` | Geçici hatalarda (timeout, 5xx, extract hatası) aynı hesapla tekrar sayısı (varsayılan 2). Aralar 1 sn, 2 sn, 4 sn… |
| `failure.between_accounts_ms` | Sıradaki hesaba geçmeden bekleme (varsayılan 1000). |
| `ttl_seconds` | Login'in tekrar kullanılma süresi; `0` = 401 gelene kadar. |

Kalıcı hata alan hesap 15 dakika atlanır, sonra tekrar denenir. Geçici
hatayla biten bir denemeden sonra bir sonraki deneme 1 sn'den başlayıp
katlanan (en fazla 30 sn) bir süre bekler.

## Testte kullanım

```yaml
target:
  base_url: https://catalog.stage.example.com
auth:
  profile: example-stage-member
steps:
  - name: GET SlotGameStatsByMember
    path: /v1/GetSlotGameStatsByMember?memberId=12874686&isYearly=1
    headers:
      token: "{{token}}"
      Authorization: "{{basic_auth}}"
```

- Profilin değişkenleri (`extract` + `secret_vars`) her step'te kullanılabilir.
- Varsayılan olarak header eklenmez. Her step'e otomatik header eklemek için:
  `auth: {profile: x, header: Authorization, value: "Bearer {{token}}"}`.
- Login'in cookie'leri her sanal kullanıcıya verilir (web login'ler için).
- Profiller sunucu gerektirir: sunucusuz `goloadtest run` reddeder.

## Ortamlar

Tek profil her ortam (stage, dev, prod…) için kendi login adresini, hesaplarını
ve gizli değişkenlerini tutabilir. Üst düzey `login.url`, `accounts` ve
`secret_vars` **temel ortama** (stage) aittir; diğer ortamlar `environments`
altında varyant olarak yazılır. Varyantı olmayan profiller hiçbir değişiklik
olmadan eskisi gibi çalışır; veritabanı migration'ı gerekmez.

```json
{
  "name": "example-member",
  "login": {"url": "{{env.api}}/auth/login", "method": "POST", "...": "..."},
  "accounts": [{"username": "stage-user", "password": "…"}],
  "secret_vars": {"basic_auth": "Basic …"},
  "environments": {
    "dev": {
      "url": "",
      "accounts": [{"username": "dev-user", "password": "…"}],
      "secret_vars": {"basic_auth": "Basic …"}
    }
  }
}
```

| Alan | Açıklama |
|---|---|
| `environments.<ad>` | Ortam adı (`^[a-z0-9][a-z0-9-]{0,39}$`), **Ayarlar → Ortamlar**'da tanımlı olmalı ve temel ortam olamaz. Kapalı ortam için de varyant yazılabilir. |
| `environments.<ad>.url` | Boşsa üst düzey `login.url` kullanılır. Doluysa mutlak URL ya da `{{env.ANAHTAR}}` ile başlamalı. |
| `environments.<ad>.accounts` | En az bir hesap; kurallar üst düzeydekiyle aynı. |
| `environments.<ad>.secret_vars` | O ortamın gizli değerleri. **Kalıtım yok:** temel ortamın gizli değerleri başka ortama gönderilmez. |

`login.url` ve varyant `url` mutlak `http(s)` URL ya da `{{env.ANAHTAR}}` ile
başlayan bir değer olabilir (ör. `{{env.api}}/auth/login`).

### Hangi login kullanılır

Koşum (ve "Login'i dene") seçilen ortama göre şu sırayla karar verilir:

1. Ortam temel ortamsa, sunucuda ortam yoksa ya da ortam tablosu profili bu
   ortamın **kendi profiline** çevirdiyse (ya da testte zaten onun adı
   yazılıysa): üst düzey URL, hesaplar ve gizli değerler.
2. Aksi halde `environments.<ortam>` varyantı **olmalı**; yoksa koşum başlamaz:
   `auth profile "x" has no accounts for environment "dev"`. Hesaplar ve gizli
   değerler varyanttandır; URL varyantın `url`'i, boşsa üst düzey `login.url`.
3. URL'deki `{{env.ANAHTAR}}` ortamın değeriyle dolar; değer yoksa hata verilir.
4. Varyantlı ortamda, `{{env}}` içermeyen mutlak URL'nin adresi ortam
   tablosundaki eşleşmeyle çevrilir
   (`https://api.stage.example.com/auth/login` → dev'de
   `https://api.dev.example.com/auth/login`).
5. Sonuçtaki adres ortamın adreslerinden biri olmalı; değilse hata verilir
   (stage login adresi dev için kullanılamaz).
6. Sonra sunucunun hedef izin listesi uygulanır.

Ortam tablosundaki "auth profili" satırı (ör. `member`: stage'de
`example-stage-member`, dev'de `example-dev-member`) hâlâ çalışır: test dev'de
koşulurken profil adı çevrilir ve **o profilin** üst düzey ayarları kullanılır.
Çevrilmeyen bir profil artık koşumu reddettirmez; adı aynen kalır ve yukarıdaki
2. kural gereği varyantı aranır.

Önbellek ortam başınadır: stage login'i dev için asla kullanılmaz, her ortam
kendi token'ını, hatasını ve hesap atlama durumunu tutar. "Token'ı unut" tek
ortam için ya da hepsi için yapılabilir. Profil değişince tüm ortamların
önbelleği düşer.

### Gizli değerler

- Varyantların şifreleri ve gizli değerleri de API'de `***` döner.
  Güncellemede `***`, **aynı ortamdaki** aynı kullanıcı adının / anahtarın
  saklı değerini korur (stage'deki `u1` şifresi dev'deki `u1` için kullanılmaz).
  Yeni bir varyantta ya da yeniden adlandırılmış hesapta `***` gönderilirse
  `400` döner.
- Dışa aktarmada `auth_profiles.json` varyantları (adres, kullanıcı adları,
  anahtar adları) şifresiz taşır; parolalar ve gizli değerler parola ile
  şifrelenen `secrets.json`'a `{"accounts":[…],"secret_vars":{…},"environments":
  {"dev":{"accounts":[…],"secret_vars":{…}}}}` biçiminde girer.
- İçe aktarmada üzerine yazarken (`overwrite`) ZIP'te değeri olmayan her
  (ortam, kullanıcı) ve (ortam, anahtar) için hedefteki saklı değer korunur.
  İçe aktarma ortam adlarını yalnızca biçim olarak denetler; ortamlar ayarı
  aynı ZIP'ten geldiği için tanımlı olup olmadıkları kontrol edilmez.

## Yetki ve güvenlik

- Profil oluşturma, değiştirme, silme, "Login'i dene" ve "Token'ı unut":
  admin yetkisi (superadmin, master token, admin API token).
- Listeleme ve görüntüleme: read yetkisi; şifreler ve gizli değişkenler her
  zaman `***` döner. Güncellemede `***` göndermek mevcut değeri korur.
- `GOLOAD_SECRET_KEY` tanımlıysa gizli kısımlar AES-GCM ile şifreli saklanır;
  tanımlı değilse düz metin saklanır (webhook URL'leri gibi).
- Token, master'dan workerlara gRPC ile gider. gRPC TLS henüz yok; uzak
  workerlarda güvenli ağ kullanın.
- Audit: `auth_profile.created`, `.updated`, `.deleted`, `.tested`
  (gizli değer yazılmaz; ayrıntıya varyantı olan ortamların adları eklenir,
  ör. `envs dev,prod`).

## API

```
GET    /api/auth-profiles                 -> []AuthProfileView (maskeli, cache durumuyla)
POST   /api/auth-profiles                 AuthProfile -> 201 AuthProfileView
GET    /api/auth-profiles/{id}            -> AuthProfileView
PUT    /api/auth-profiles/{id}            AuthProfile -> AuthProfileView ("***" = değeri koru)
DELETE /api/auth-profiles/{id}            -> 204
POST   /api/auth-profiles/{id}/test[?environment=dev]    -> {ok, environment, account, error, status}
POST   /api/auth-profiles/{id}/forget[?environment=dev]  -> AuthProfileView
```

`AuthProfileView` = profil alanları + `status` (temel ortamın durumu) +
`env_status` (diğer ortamların durumu):
`{cached, account, obtained_at, expires_at, logins, last_error, last_error_at}`.
`?environment=` boşsa `test` temel ortam için çalışır, `forget` tüm ortamların
login'ini düşürür. Bilinmeyen ortam adı `400` döner; kapalı bir ortam denenebilir.

Örnek gövde:

```json
{
  "name": "example-stage-member",
  "description": "API token (auth/login)",
  "login": {
    "method": "POST",
    "url": "https://api.stage.example.com/auth/login",
    "headers": {"Authorization": "{{basic_auth}}", "Content-Type": "application/json"},
    "body": "{\"loginName\":\"{{username}}\",\"password\":\"{{password}}\",\"refreshtoken\":\"true\"}",
    "extract": [{"var": "token", "from": "json", "expr": "data.token"}],
    "expect_status": 200
  },
  "accounts": [{"username": "12874686", "password": "…"}],
  "secret_vars": {"basic_auth": "Basic …"},
  "failure": {"permanent_status": [429, 423], "permanent_body": ["captchaRequired"], "retries": 2, "between_accounts_ms": 1000},
  "ttl_seconds": 1800
}
```
