# Auth profillerinde ortamlar (stage / dev / prod) — sözleşme

Onay: owner, 2026-12-02. Amaç: tek bir auth profili her ortam için kendi login
adresini, hesaplarını ve gizli değişkenlerini tutar; koşum (ve "Login'i dene")
seçilen ortamın bilgileriyle login olur. Stage token'ı asla dev'de kullanılmaz.

Mevcut profiller hiçbir değişiklik olmadan aynen çalışır (geriye uyumlu). DB
migration yok: profiller zaten `spec` / `secrets` JSON kolonlarında.

## Model (internal/model/authprofiles.go)

```go
type AuthProfile struct {
    // ... mevcut alanlar: Name, Description, Login, Accounts, SecretVars, Failure, TTLSeconds ...
    // Environments: temel ortam dışındaki ortamlara özgü kısım (ortam adı → değer).
    // Üst düzey Login.URL / Accounts / SecretVars TEMEL ortama aittir.
    Environments map[string]AuthProfileEnv `json:"environments,omitempty"`
}

type AuthProfileEnv struct {
    // URL boşsa Login.URL kullanılır (aşağıdaki çözümleme kuralıyla).
    URL        string            `json:"url,omitempty"`
    Accounts   []AuthAccount     `json:"accounts"`    // en az 1
    SecretVars map[string]string `json:"secret_vars"` // kalıtım YOK: temel ortamın gizli değerleri başka ortama gönderilmez
}
```

`AuthProfileView` ek alan: `EnvStatus map[string]AuthProfileStatus json:"env_status"` —
temel ortam dışındaki her ortamın önbellek/hata durumu (yalnızca durumu olanlar ya da
varyantı olanlar). Üst düzey `status` temel ortamın durumudur (bugünkü gibi).

Maskeleme: varyantların parolaları ve gizli değerleri de `***` döner. PUT'ta `***`
= aynı ortamdaki aynı kullanıcı adının / aynı anahtarın saklı değerini koru (bugünkü
kuralın ortam başına hali). Yeni varyantta `***` → 400.

Doğrulama (`authprofile.Validate` + API):
- Varyant anahtarı ortam adı biçiminde olmalı (`^[a-z0-9][a-z0-9-]{0,39}$`), temel ortamın
  adı olamaz, ortamlar ayarında tanımlı olmalı (API katmanında; tanımsız → 400
  `environments.<ad>: there is no environment "<ad>" (Settings › Environments)`). Kapalı ortam olabilir.
- Varyantta en az bir hesap; hesap kuralları üst düzeyle aynı.
- `Login.URL` ve varyant `URL`: mutlak http(s) URL ya da `{{env.KEY}}` ile başlayan
  (ör. `{{env.api}}/auth/login`).

## Çözümleme: profil + ortam → login (internal/authprofile)

`Provider.Source(ctx, name, env Target)` ve `Provider.TryLogin(ctx, prof, env Target)`;
`Target` ortamı tanımlar:

```go
type Target struct {
    Name   string            // "" = ortamsız sunucu / temel
    Base   bool
    Values map[string]string // ortamın değişken değerleri ({{env.KEY}} için)
    Hosts  []model.HostMapping // temel → bu ortam (url değişkenleri)
    URLs   []string          // bu ortamın url değerleri (origin)
    UseTop bool              // true: profil ortam tablosuyla bu ortama özel profile çevrildi → üst düzey kullan
}
```

Kurallar (sırayla):
1. Temel ortam, `Name==""` ya da `UseTop` → üst düzey URL/hesaplar/gizli değerler.
2. Aksi halde `Environments[Name]` olmalı; yoksa hata
   `auth profile %q has no accounts for environment %q (Settings › Auth profiles)`.
   Varyant: hesaplar + gizli değerler varyanttan; URL = varyant URL'i, boşsa `Login.URL`.
3. URL'de `{{env.KEY}}` → `Values[KEY]`; tanımsız/boş → hata
   `auth profile %q: login URL: {{env.%s}} has no value in environment %q`.
4. Temel olmayan ortamda, `{{env}}` içermeyen mutlak URL'in origin'i `Hosts` ile çevrilir
   (testlerdeki kuralın aynısı: `https://api.stage.example.com/auth/login` → dev'de
   `https://api.dev.example.com/auth/login`).
5. Temel olmayan ortamda son URL'in origin'i `URLs` içinde olmalı; değilse hata
   `auth profile %q: login URL %s is not an address of environment %q (Settings › Environments)`.
6. Sonra mevcut `Allow` (hedef izin listesi) kontrolü.

Önbellek: girdi anahtarı `profileID + "\x00" + ortam adı` (temel ve ortamsız için ortam adı
temel ortamın adı ya da ""; ikisi aynı girdi olmalı → temel için hep "" kullanın). Ortamlar
birbirinin token'ını asla görmez. `Forget(id, env)`: env "" → temel; `ForgetAll(id)`/`Drop(id)`
tüm ortamlar. `Status(id, env)`, `EnvStatuses(id) map[string]AuthProfileStatus`.
Hata mesajları ortam adını içermez (zaten ortama göre ayrı saklanır); UI ortamı gösterir.

## Koşum (internal/runner, internal/environ)

- `environ.Apply`: temel olmayan ortamda auth.profile için bugünkü "mapped değilse reddet"
  kuralı değişir: profil ortam tablosunda çevriliyorsa yine çevrilir (ve runner `UseTop=true`
  kullanır); çevrilmiyorsa reddetmez, adı aynen bırakır — kontrolü Provider yapar (kural 2).
  `Apply` çevirdiğini bildirmeli (ör. `ApplyResult{YAML, ProfileRenamed bool}` ya da ayrı fonksiyon).
  Ortamın kendi profil değeri zaten yazılmışsa (own) `UseTop=true`.
- Runner `applyEnvironment` → çözülen ortamdan `Target` oluşturur; `profileSource` ve
  `TryIn` (test isteği) bunu Provider'a geçirir. Ortamsız sunucuda `Target{}`.
- Hata mesajı biçimi bugünkü gibi `auth.profile: ...` ValidationError.

## API (internal/api/authprofiles.go)

- `GET /api/auth-profiles`, `GET /{id}`: varyantlar maskeli + `env_status`.
- `PUT`/`POST`: `environments` alanı; yukarıdaki doğrulama ve `***` kuralı.
- `POST /api/auth-profiles/{id}/test?environment=<ad>` — boş = temel. Bilinmeyen/kapalı ortam:
  bilinmeyen → 400, kapalı → yine denenebilir. Yanıt bugünkü `AuthProfileTryResult` (+ `environment` alanı).
- `POST /api/auth-profiles/{id}/forget?environment=<ad>` — boş = tüm ortamlar.
- Audit detayına varyant ortam adları eklenir (`envs dev,prod`), sırlar asla.
- Kapsamlar değişmez (yazma/test/forget admin).

## İçe / dışa aktarma (internal/api/cleanup.go, importer.go)

- `auth_profiles.json`: `environments` varyantlarıyla, parolalar/gizli değerler boş.
- `secrets.json` profil girdisi: `{"accounts":[...],"secret_vars":{...},"environments":{"dev":{"accounts":[...],"secret_vars":{...}}}}`.
- Overwrite: ZIP'te sırrı olmayan (ortam, kullanıcı) / (ortam, anahtar) için hedefteki saklı değer korunur.

## Web

- `api/types.ts`: `AuthProfileEnv`, `AuthProfile.environments?`, `AuthProfileView.env_status?`,
  `AuthProfileTryResult.environment?`; client `testAuthProfile(id, env?)`, `forgetAuthProfile(id, env?)`.
- `AuthProfileDialog`: ortak alanlar (metot, başlıklar, gövde, extract, beklenen status, hata
  kuralları, süre) üstte bir kez. Altında **ortam sekmeleri**: temel ortam (stage) + ortamlar
  ayarındaki diğer ortamlar (kapalı olanlar "kapalı" etiketiyle). Her sekmede: login URL
  (temelde zorunlu; diğerlerinde boş bırakılabilir, placeholder çözümlenmiş URL'i gösterir,
  `{{env.api}}` gibi url anahtarı çipleri), hesaplar, gizli değişkenler. Temel olmayan sekmede
  "Bu ortamda kullan" anahtarı (kapalıyken varyant yok) ve "Stage'den kopyala" (kullanıcı adları
  ve gizli değişken anahtarlarını kopyalar, değerler boş — maskeli değer kopyalanamaz).
- `AuthProfilesPage`: her profilde ortam rozetleri (ör. `STAGE ✓ hazır`, `DEV — hesap yok`,
  `DEV ✗ login başarısız`) `env_status` + varyant varlığından; "Login'i dene" / "Unut" ortam
  seçimiyle (küçük seçim: varsayılan temel). Son hata satırı ortam adıyla.
- `lib/environments.ts` `checkEnvironment`: profilin seçilen ortam için varyantı varsa
  `unmappedProfile` uyarısı verilmez; yoksa ve ortam tablosunda da çevrilmiyorsa uyarı
  "auth profilinin <ortam> hesabı yok". RunStartDialog auth profillerini yükler.
- Saf yardımcılar `lib/authProfiles.ts` içinde, `node:test` ile test.
- tr/en çeviriler; yeni Go mesajları `locales/tr/server.ts`'e.

## Dokümanlar

`docs/auth-profiles.md` (ortamlar bölümü), README "Ortamlar" + "Auth profilleri" bölümleri.
