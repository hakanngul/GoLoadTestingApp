# Ortamlar (environments) ve test yazma iyileştirmeleri: çalışma planı

Tarih: 2026-12-01. Durum: İş 2 (Ortamlar) Faz 1 ve İş 4 (Alan/Paket) tamamlandı; İş 1, 3 ve Ortamlar Faz 2 bekliyor.

Dört iş, bu sırayla:

| # | İş | Neden |
|---|---|---|
| 1 | Hızlı formda auth profili | Stage testleri yanlış (Bearer / Login isteği) yazılmasın |
| 2 | **Ortamlar** (dev / stage / prod / ...) | Testler aynı kalır, ortam koşum başlatılırken seçilir |
| 3 | CSV görüntüleme ve düzenleme | Bugün yalnızca yükle / sil var, içerik görülemiyor |
| 4 | Alan (UI/API) ve paket alanı | Gruplama bugün yalnızca adın elle yazılmasına bağlı |

## Kararlar (owner, 2026-12-01)

- Testler değişmez; ortam koşum başlatılırken **radio button** ile seçilir, varsayılan **stage**.
- Ortamlar **Ayarlar → Ortamlar** sayfasından tanımlanır; dev, stage, prod dışında ortamlar
  eklenebilir (ör. finance).
- **prod** tanımlanır ama adresleri bilinmiyor: **kapalı** ve eşlemesiz kalır. Prod çalışması,
  adresler ve izinler alındıktan sonra ayrıca yapılacak.
- dev adresleri örnek değerlerdir; her kurulum kendi adreslerini yazar.

## İş 2: Ortamlar

> **Güncel model (v2, 2026-12-01):** eşleme listeleri yerine anahtar/değer tablosu.
> `EnvironmentConfig{version:2, default, variables[{key,type url|profile|text}], environments[{name, base, enabled, values{key:value}}]}`.
> Testler `{{env.KEY}}` kullanır; tanımsız anahtar ya da boş değer koşumu durdurur. Stage adresi/profili
> doğrudan yazılmış testlerde aynı satırın değeri kullanılır (`hosts`/`profiles` okumada türetilir).
> v1 kayıtlar okunurken otomatik yükseltilir (`internal/environ`). Aşağıdaki "eşleme" anlatımı v1 içindir.

### Kavramlar

- **Temel ortam** (stage): testler bu ortamın adresleriyle yazılmıştır. Temel ortamda koşum,
  test nasıl yazıldıysa öyle çalışır (eşleme yok).
- **Diğer ortamlar** (dev, finance, prod, ...): iki eşleme listesi taşır:
  - **Adres eşlemesi**: `https://api.stage.example.com` → `https://api.dev.example.com`
    (şema + host [+ port]; yol korunur, ör. `orders…/api` → `orders…/api`).
  - **Auth profili eşlemesi**: `example-stage-member` → `example-dev-member`.
- Bir ortam **açık** ya da **kapalı** olabilir. Kapalı ortam koşum diyaloğunda seçilemez.
- Varsayılan ortam: arayüzde ön seçili olan ve ortam belirtilmeyen koşumların (eski
  çağrılar, CI, zamanlamalar) kullandığı ortam. Başlangıçta stage.

### Koşum başlarken

Ortam, kayıtlı testin **kopyasına** uygulanır (yük override'ı gibi); kayıtlı test değişmez.

1. Senaryodaki her metin değerinde (base_url, adım yolu, header değerleri, body, login isteği,
   assert değerleri) eşlemedeki kaynak adres geçiyorsa hedefle değiştirilir. WebSocket
   adresleri (`wss://host`) aynı host eşlemesiyle değişir. YAML yorumları ve anahtarları
   değişmez.
2. `auth.profile` eşlemedeyse yeni profil adı yazılır.
3. Temel ortam dışında **güvenlik kontrolleri**:
   - Testin gideceği her host, ortamın hedef adreslerinden biri olmalı. Eşlenmemiş bir host
     kalırsa koşum başlamaz: `environment dev: https://x.stage.example.com is not mapped`.
     Böylece "dev seçtim, stage'e gitti" olamaz.
   - Test bir auth profili kullanıyorsa profil eşlenmiş olmalı (stage profiliyle dev'e login
     olunmaz).
4. Sunucunun hedef izin listesi (`GOLOAD_ALLOWED_TARGETS`) her zamanki gibi uygulanır.
5. Koşum kaydı ortamın adını taşır (`run.environment`); donmuş YAML eşlenmiş hâlidir.

Eşlenmeyenler (bilinçli): CSV dosyalarının içeriği ve `{{değişken}}` ile sonradan gelen
adresler. Dokümana yazılır.

### Saklama

- Ortam tanımları ayarlar tablosunda tek bir JSON değeri olarak (`environments` anahtarı);
  yeni tablo gerekmez. Değişiklikler audit log'a yazılır.
- `runs.environment` sütunu (SQLite, PostgreSQL, SQL Server migration'ları).
- Faz 2: `schedules.environment`, `suite_runs.environment`.

### Yetki

- Ortamları görmek: okuma yetkisi. Değiştirmek: superadmin (admin scope).
- Koşumda ortam seçmek: koşum başlatma yetkisi.

### Arayüz

- **Ayarlar → Ortamlar**: liste (ad, açık/kapalı, temel, varsayılan, eşleme sayısı); düzenleme
  diyaloğu: ad, görünen ad, açıklama, açık/kapalı, adres eşlemesi tablosu, profil eşlemesi
  tablosu; "varsayılan yap". Temel ortam silinemez.
- **Çalıştır diyaloğu**: "Ortam" radio grubu (açık ortamlar; kapalılar soluk ve seçilemez),
  varsayılan ön seçili. Eşlenmemiş adres varsa başlatmadan önce uyarı.
- **Koşum sayfası / listesi**: ortam rozeti (stage dışındakiler belirgin).

### Başlangıç verisi

İlk açılışta ortam tanımı yoksa:

| Ad | Durum | Eşleme |
|---|---|---|
| stage | açık, temel, varsayılan | yok |
| dev | açık | örnek dev adresleri (8 servis); profil eşlemesi boş |
| prod | **kapalı** | boş (adresler bilinmiyor) |

dev için test hesabı / auth profili yok: dev'de profil kullanan testler, `example-dev-*`
profilleri açılıp eşlenene kadar net bir hatayla başlamaz.

### Faz 1 sonucu (2026-12-01)

- Yapıldı: `internal/environ` (eşleme, doğrulama, güvenlik kontrolleri), `GET/PUT /api/environments`,
  koşum başlatmada ortam (`Manager.Start`), `runs.environment` sütunu (SQLite, PostgreSQL, SQL Server),
  Ayarlar › Ortamlar sayfası, Çalıştır diyaloğunda radio grubu ve önceden uyarı, koşum rozeti.
- Doğrulandı: Go testleri (üç veritabanı dahil), 406 web testi, tarayıcıda uçtan uca deneme (iki yerel
  sahte sunucuyla: yeni ortam ekleme, eşlenmemiş adreste uyarı ve red, ortamdaki koşumun tüm isteklerinin
  yalnızca o ortamın sunucusuna gitmesi, varsayılan koşumun stage'de kalması). Gerçek dev ortamına istek
  atılmadı.

### Fazlar

- **Faz 1**: ortam tanımları (API + Ayarlar sayfası), koşum başlatma (API + diyalog), koşum
  kaydında ortam, testler.
- **Faz 2**: test paketi koşumu, zamanlama, `goloadtest remote run --env`, MCP `start_run`
  parametresi, raporlarda ortama göre filtre.

## İş 1: Hızlı formda auth profili

- Kimlik doğrulamada dördüncü seçenek: **Auth profili** (açılır liste).
- Seçilen profilin değişkenleri (`{{token}}`, `{{basic_auth}}`, ...) gösterilir ve tek tıkla
  header olarak eklenebilir.
- URL bir auth profilinin login host'una ait bir ortamdaysa ve "Bearer" / "Login isteği"
  seçildiyse uyarı: bu ortam için profil kullanın.
- Açık karar: profilin kendi header'larını taşıması (her teste otomatik eklenmesi).

## İş 3: CSV görüntüleme ve düzenleme

- Sunucu: `GET /api/tests/{id}/files/{name}`; kaydederken CSV kontrolü (başlık, sütun sayısı).
- Arayüz: satır / sütun sayısı, ilk 100 satır önizleme, ≤ 1 MB dosyalarda tablo ya da ham metin
  düzenleme, indirme, testin `{{değişken}}`lerinden yeni CSV oluşturma, eksik sütun uyarısı;
  kart hızlı formda da görünür.

## İş 4: Alan ve paket (tamamlandı 2026-12-01)

- Hızlı ve gelişmiş formda **Alan** (UI / API / mevcut diğer alanlar / "Diğer…" ile yeni alan / "Alan
  yok"), **Paket** (o alandaki mevcut paketler önerilir, yenisi yazılabilir) ve **Test adı** alanları;
  ad `API · Catalog · <ad>` olarak kurulur ve altında önizlenir. Veritabanı değişmez.
- Bir alana yazılan " · " ayırıcısı boşluğa çevrilir, böylece gruplama seçildiği gibi kalır.
- `web/src/components/TestNameFields.tsx`, `web/src/lib/testGroups.ts` (`composeName`, `nameParts`,
  `nameCatalog`); testler `web/test/testnames.test.mjs`.

## Doğrulama

Her iş için Go ve web birim testleri, üç veritabanı için store testleri (PostgreSQL / SQL
Server konteynerle), tarayıcıda uçtan uca kontrol. Stage'e yalnızca tek iterasyonluk deneme;
dev'e istek atılmaz (dev için profil ve izin yok).
