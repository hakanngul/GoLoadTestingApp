# GoLoad

[English](README.md)

GoLoad, HTTP ve WebSocket servislerine yük testi yapan bir araçtır. Testleri web arayüzünde (ya da YAML ile) yazarsınız, çalıştırırsınız ve sonuçları canlı izlersiniz. Daha fazla yük gerektiğinde başka makinelere **worker** ekleyerek kapasiteyi büyütürsünüz.

Her şey tek bir Go binary'sidir (`goloadtest`). Aynı binary üç rolde çalışır:

| Rol | Komut | Ne yapar |
|---|---|---|
| **Master** | `goloadtest serve` | Arayüz, REST API, veritabanı, zamanlayıcı. Worker'lara iş dağıtır. |
| **Worker** | `goloadtest worker -master host:9090` | Master'a bağlanır, ona verilen payda yükü hedefe gönderir. Veritabanı ve disk gerekmez. |
| **CLI** | `goloadtest run senaryo.yaml` | Sunucusuz, tek seferlik koşum. CI için çıkış kodu döndürür. |

```
  Kullanıcılar, CI, MCP ──► master :8080 (arayüz + API)
                               ▲
                               │ gRPC :9090 (worker'lar master'a bağlanır)
           ┌───────────────────┼───────────────────┐
        worker-1            worker-2            worker-3
           └──────── HTTP / WebSocket yükü ────────┴──► hedef sistem
```

## Go ile senaryo yazmak (framework)

YAML yerine sanal kullanıcı davranışını Go ile yazabilirsiniz (`goload` paketi, Locust / Gatling tarzı). Aynı binary CLI, arayüz ve worker olarak çalışır.

```go
goload.Scenario("checkout", func(u *goload.User) error {
	u.Get("/products")
	u.ThinkBetween(200*time.Millisecond, time.Second)
	u.Post("/orders", map[string]int{"product_id": 1}, goload.Expect(201))
	return nil
}, goload.BaseURL("http://localhost:9000"),
	goload.Users(goload.Stage(5*time.Second, 10), goload.Stage(15*time.Second, 10)),
	goload.Threshold("latency.p95", "lt", 200))
goload.Main()
```

Örneği denemek için (önce `make ui`):

```bash
go run ./examples/go/demotarget              # ayrı terminalde
go run ./examples/go/checkout run checkout   # headless, CI için çıkış kodu
```

Arayüz için aynı binary `serve` ile başlatılır (ortam değişkenleri `make serve` ile aynıdır); her senaryo Tests sayfasında görünür. Yük profili ve eşikler arayüzden değiştirilebilir, adımlar koddadır. Worker'lar da aynı binary'yi `worker` komutuyla çalıştırmalıdır.

Ayrıca: `goload.OnStart` / `goload.OnStop` (kullanıcı başına login ve logout), `goload.CSV` (`go:embed` ile gömülen test verisi, `u.Var` ile okunur), `goload.Weighted` / `goload.Task` (ağırlıklı görevler), `goload.Mix` (ömür boyu aynı kalan kullanıcı tipleri), `u.WebSocket`, `goload/grpcload` (unary gRPC ölçümü) ve `u.Measure` (SQL, Redis, Kafka gibi her Go kodunun ölçümü; hedef allowlist'i bunları kapsamaz). Örnekler: `examples/go/shop`, `examples/go/usertypes`, `examples/go/grpc`. Başka bir projeye eklemek için `go get github.com/hakanngul/GoLoadTestingApp/goload@latest`. k6 ve Locust ile karşılaştırma: [docs/benchmark.md](docs/benchmark.md). Sürüm notları: [CHANGELOG.md](CHANGELOG.md).

Bilinen sınırlar:

- Go senaryoları sunucudaki auth profillerini kullanamaz; login'i `OnStart` içinde yapın.
- Açık modelde (`Rate`) her iterasyon yeni bir kullanıcıdır, `OnStart` ve `OnStop` her seferinde çalışır. `OnStop` en fazla 10 sn sürebilir.
- Kapalı modelde sabit `Think` süresi istekleri dalgalar halinde gönderebilir; `ThinkBetween` kullanın.
- 100'den fazla farklı adım adı `(other)` altında toplanır; id içeren path'lerde `goload.Name` verin.

## İçindekiler

1. Hızlı başlangıç: tek makine
2. Worker ekleme
3. Ortak sunucu kurulumu (Docker Compose)
4. Veri, yedek ve gizli anahtar
5. Senaryo formatı, auth profilleri, test isteği (`goloadtest try`)
6. Zamanlanmış testler, test suite'leri, CI'dan çalıştırma, MCP, bildirimler
7. Nasıl ölçer, güvenlik, geliştirme

Ayrıntılı dokümanlar `docs/` altında: [workers.md](docs/workers.md) (DevOps için worker kurulumu), [auth-profiles.md](docs/auth-profiles.md), [database.md](docs/database.md), [security.md](docs/security.md), [mcp.md](docs/mcp.md), [README (English)](README.md).

---

## 1. Hızlı başlangıç: tek makine

Gereksinimler: Go 1.24+, Node 22 ve pnpm 10 (arayüzü derlemek için). Veritabanı sunucusu gerekmez; varsayılan depolama tek bir SQLite dosyasıdır.

```bash
brew install go node pnpm
make serve                # arayüzü ve binary'yi derler, :8080'de başlatır
open http://localhost:8080
```

`make serve` yerel geliştirme içindir ve şunları kendisi ayarlar:

| Ne | Nasıl |
|---|---|
| Veri | `./goload.db` (SQLite). Yeniden başlatmada kaybolmaz. `GOLOAD_DB=memory make serve` geçici depolama kullanır. |
| Giriş token'ı | `GOLOAD_TOKEN` yoksa bir kez üretilir ve `.env.goload-token` dosyasına yazılır (izin 600, git'e girmez). |
| Gizli anahtar | `GOLOAD_SECRET_KEY` yoksa bir kez üretilir ve `.env.goload-secret` dosyasına yazılır. Auth profili şifreleri, webhook URL'leri ve Slack token'ı bu anahtarla şifrelenir. **Bu dosyayı veritabanından ayrı yedekleyin** (bkz. bölüm 4). |
| İlk kullanıcı | Boş veritabanında `admin@goload.local` oluşturulur. Parola `GOLOAD_ADMIN_PASSWORD` ile verilir; verilmezse rastgele üretilip terminale **bir kez** yazılır. Token ile girmek için giriş sayfasındaki "access token" bağlantısını kullanın. |
| Hedefler | Her hosta yük gönderilebilir (`GOLOAD_ALLOWED_TARGETS='*'`). Yalnızca yerel kullanım içindir. |
| Kayıt | Herkes hesap açabilir (`GOLOAD_REGISTER_DOMAINS='*'`). |
| MCP | `/mcp` açıktır; `GOLOAD_MCP=0 make serve` kapatır. |
| Worker | **Kabul etmez.** Yük master'ın içinde üretilir. Worker bağlamak için `make serve-cluster` (bölüm 2). |

Sunucu olmadan yalnızca CLI:

```bash
make build                                   # web/ ve ardından bin/goloadtest derlenir
./bin/goloadtest run examples/smoke.yaml
```

---

## 2. Worker ekleme

### Worker'a ne zaman ihtiyaç var?

Worker olmadan yük master'ın kendi içinde üretilir ve bu çoğu test için yeterlidir. Şu durumlarda worker ekleyin:

- Koşum sırasında **"Generator CPU"** (yük üreticinin CPU'su) %80'i geçiyor. Bu noktadan sonra ölçülen gecikme hedeften değil, yük üreticisinden gelebilir.
- Tek makinenin ağı ya da bağlantı sayısı yetmiyor.
- Yükün farklı makinelerden (farklı kaynak IP'lerden) gelmesi gerekiyor.

Aynı makinede birden çok worker çalıştırmak **kapasite artırmaz**; CPU'yu ve ağı paylaşırlar. Aynı makinede çalıştırmak yalnızca kurulumu denemek için anlamlıdır.

### Özet: 4 adım

| Adım | Nerede | Ne yapılır |
|---|---|---|
| 1 | Master | gRPC portu (9090) açık ve bir **worker token'ı** ile başlatılır. Yerelde: `make serve-cluster` |
| 2 | Her worker makinesi | Aynı token ile `goloadtest worker -master <master>:9090` çalıştırılır. Yerelde: `make worker` |
| 3 | Arayüz | **Ayarlar → Worker'lar** sayfasında worker'ların `idle` (boşta) göründüğü kontrol edilir. |
| 4 | Arayüz | Koşum başlatırken **Worker sayısı** seçilir. |

Master'da worker listesi tanımlanmaz. Worker'lar master'a kendileri bağlanır; worker eklemek için yeni bir worker başlatmak, çıkarmak için durdurmak yeter.

### Adım 1: Master'ı worker kabul edecek şekilde başlatın

Master iki şeye ihtiyaç duyar:

- **gRPC adresi:** `-grpc-addr :9090` (ya da `GOLOAD_GRPC_ADDR`). Varsayılan `:9090`'dır; `make serve` bunu kapatır.
- **Worker token'ı:** `GOLOAD_WORKER_TOKEN`. Master ve tüm worker'lar aynı değeri kullanır. Bu bir şifredir; `openssl rand -hex 32` ile üretin.

**Yerelde (geliştirme makinesi).** `make serve` yerine:

```bash
make serve-cluster        # make serve ile aynı, ek olarak worker'lar için :9090 açık
```

`make serve-cluster` token'ı ve gizli anahtarı `make serve` ile aynı dosyalardan okur (aynı veritabanı, aynı giriş). Worker token'ını ilk açılışta üretip `.env.goload-worker-token` dosyasına yazar (izin 600, git'e girmez). Açılışta şunu yazar: `goload: accepting workers on :9090` ve `worker coordinator listening on :9090`.

<details>
<summary>Make olmadan aynı komut</summary>

```bash
make build
[ -s .env.goload-worker-token ] || (umask 077 && openssl rand -hex 32 > .env.goload-worker-token)
export GOLOAD_WORKER_TOKEN="$(cat .env.goload-worker-token)"
export GOLOAD_TOKEN="$(cat .env.goload-token)"
export GOLOAD_SECRET_KEY="$(cat .env.goload-secret)"
GOLOAD_DB=sqlite:./goload.db GOLOAD_ALLOWED_TARGETS='*' GOLOAD_REGISTER_DOMAINS='*' \
  ./bin/goloadtest serve -grpc-addr :9090
```

`GOLOAD_SECRET_KEY` verilmezse master açılır ama veritabanındaki şifreli değerleri (auth profili şifreleri, Slack token'ı, webhook URL'leri) okuyamaz; bu profilleri kullanan testler login olamaz.
</details>

**Sunucuda (Docker Compose).** `.env` dosyasında `GOLOAD_WORKER_TOKEN` zorunludur; compose 9090'ı zaten açar (bkz. bölüm 3).

### Adım 2: Worker'ı başlatın

Worker'ın bilmesi gereken iki şey vardır: master'ın adresi ve worker token'ı.

| Değişken | Flag | Zorunlu | Açıklama |
|---|---|---|---|
| `GOLOAD_MASTER` | `-master` | evet | Master'ın gRPC adresi, ör. `10.0.1.5:9090` |
| `GOLOAD_WORKER_TOKEN` | `-token` | evet | Master'daki değerin aynısı. Ortam değişkenini tercih edin; flag'ler `ps` çıktısında görünür. |
| `GOLOAD_WORKER_ID` | `-id` | hayır | Arayüzde görünen ad. Varsayılan: hostname + rastgele ek. Benzersiz olmalı. |

**Aynı makinede (deneme).** Her worker için yeni bir terminal açın:

```bash
make worker WORKER_ID=worker-1
make worker WORKER_ID=worker-2     # ikinci terminalde
```

`make worker` token'ı `.env.goload-worker-token` dosyasından okur ve `127.0.0.1:9090`'a bağlanır. Başka bir master için `make worker MASTER=10.0.1.5:9090`.

**Başka bir makinede (binary ile).** Binary'yi hedef işletim sistemi için derleyip kopyalayın. Master ile **aynı sürüm** olmalı.

```bash
# Geliştirme makinesinde: Linux worker için
GOOS=linux GOARCH=amd64 CGO_ENABLED=0 go build -o goloadtest-linux ./cmd/goloadtest
scp goloadtest-linux kullanici@worker-host:/usr/local/bin/goloadtest

# Worker makinesinde (token: master'daki .env.goload-worker-token dosyasının içeriği)
export GOLOAD_WORKER_TOKEN=<master'daki token>
goloadtest worker -master <master-ip>:9090 -id worker-1
```

**Başka bir makinede (Docker ile).** Master'ın kullandığı imajın aynısını kullanın:

```bash
docker run -d --name goload-worker --restart unless-stopped \
  --network host --ulimit nofile=1048576:1048576 \
  -e GOLOAD_MASTER=<master-ip>:9090 \
  -e GOLOAD_WORKER_TOKEN="$GOLOAD_WORKER_TOKEN" \
  -e GOLOAD_WORKER_ID=worker-1 \
  registry.example.com/goloadtest:<sürüm> worker
```

Kubernetes, systemd ve AWS (koşum başına otomatik açılan spot worker) örnekleri: [docs/workers.md](docs/workers.md), [docs/workers.md](docs/workers.md).

**Ağ gereksinimleri:**

| Kimden | Kime | Port | Neden |
|---|---|---|---|
| worker | master | TCP 9090 | Kontrol bağlantısı (worker başına tek, uzun ömürlü bağlantı) |
| worker | hedef sistem | hedefin portu (genelde 443/80) | Yükün kendisi |
| kullanıcılar, CI | master | TCP 8080 | Arayüz ve API |

- Worker'ın gelen port açmasına gerek yoktur; bağlantıyı worker başlatır.
- 9090'ı **yalnızca worker ağına** açın. Bu port şu an şifresizdir (TLS yok); internete açmayın.
- Hedef sistem worker'ların kaynak IP'lerinden gelen trafiğe izin vermelidir. Hedef ekibine bu IP'leri bildirin (IP bazlı captcha ya da rate limit varsa özellikle).

### Adım 3: Bağlandığını kontrol edin

- **Arayüz:** **Ayarlar → Worker'lar** (Settings → Workers, superadmin). Her worker için durum, adres, CPU ve sürüm görünür. Sayfa 5 sn'de bir yenilenir.
- **Master log'u:** `cluster: worker connected worker=worker-1 addr=… version=…`
- **Worker log'u:** `goload worker <sürüm> connecting to <master>:9090`

Worker durumları:

| Durum | Anlamı |
|---|---|
| `idle` | Bağlı ve boşta; koşum alabilir. |
| `busy` | Bir koşumda yük üretiyor. |
| `lost` | 5 sn'dir sinyal gelmiyor (durduruldu, ağ koptu). Listede 5 dk kalır. |

### Adım 4: Testi worker'larla çalıştırın

Worker sayısı testin kendisinde değil, **koşumu başlatırken** seçilir:

| Nereden | Nasıl |
|---|---|
| Test → **Koşum başlat** | **Gelişmiş seçenekler → Worker sayısı**. Alanın yanında kaç worker'ın boşta olduğu yazar. |
| Test paketi (suite) | Her test satırında ayrı worker sayısı (`1` = master'da çalışır). |
| Zamanlanmış test | Zamanlama diyaloğunda **Worker** alanı (yalnızca tek test hedefinde). |
| CI | `goloadtest remote run --test "<ad>" --workers 3` |
| API | `POST /api/tests/{id}/runs` gövdesi `{"workers": 3}` |

Kurallar:

- Yük seçilen worker'lar arasında **tam olarak bölünür** (ramp'ler ve `unique` CSV satırları dahil). Örnek: 30 VU ve 3 worker = worker başına 10 VU. Senaryodaki yük toplam yüktür; worker sayısını artırmak toplam yükü artırmaz, yalnızca dağıtır.
- Koşum, istenen sayıda worker **o anda boştaysa** başlar. Değilse `not enough idle workers: 3 requested, 2 idle` hatasıyla hiç başlamaz. (AWS provisioner tanımlıysa master eksik worker'ları açar ve koşum sonunda kapatır.)
- En az bir uzak worker bağlıyken yük **yalnızca worker'larda** üretilir; master yük üretmez. Hiç uzak worker yoksa ve worker sayısı 1 ise koşum master'da çalışır.
- Auth profilleri worker'larda da çalışır: login'i master bir kez yapar ve token'ı worker'lara dağıtır; worker'lar login servisine gitmez.

### Worker çıkarma

Worker sürecini (ya da container'ı, pod'u) durdurun; master'da bir şey yapmaya gerek yoktur. Boştaki bir worker'ı durdurmak güvenlidir. Koşum sırasında durdurulan worker kendi payını bırakır: master bir uyarı yazar ve koşum kalan worker'larla, istenenden **daha az yükle** devam eder.

### Sorun giderme

| Belirti | Neden ve çözüm |
|---|---|
| Worker `master rejected worker: … invalid or missing worker token` ile kapanıyor | Token master'dakiyle aynı değil. İki taraftaki `GOLOAD_WORKER_TOKEN` değerini kontrol edin. |
| Worker sürekli `connection to master lost; reconnecting` yazıyor | 9090'a ulaşılamıyor (firewall, security group) ya da master `-grpc-addr ""` ile (ör. `make serve`) çalışıyor. Worker makinesinden `nc -vz <master> 9090` ile deneyin. |
| Master `serve: -worker-token … is required with -grpc-addr` ile açılmıyor | Master'da `GOLOAD_WORKER_TOKEN` tanımlı değil. |
| Koşum `not enough idle workers: N requested, M idle` hatası veriyor | Boştaki worker az. Worker ekleyin, worker sayısını düşürün ya da meşgul olanların bitmesini bekleyin. |
| Worker bağlı ama hedefe istekler bağlantı hatası alıyor | Hedef, worker'ın IP'sine izin vermiyor ya da worker makinesindeki DNS hedefi çözemiyor. |
| Worker listesinde farklı sürümler var | Master ve tüm worker'lara aynı sürümü kurun; karışık sürüm desteklenmez. |
| Koşum sırasında worker `lost` oldu | Ağ kopması ya da worker durduruldu. Koşum kalanlarla devam eder; worker'ın log'una bakın. |

### Arka planda ne olur

Worker'lar master'a gRPC ile bağlanır (`proto/cluster.proto`) ve tek bir stream'i açık tutar. Her koşum için master:

1. yükü worker'lar arasında tam olarak böler (ramp'ler dahil);
2. hiçbir satır iki kez kullanılmasın diye `unique` CSV satırlarını paylaştırır;
3. tüm worker'ları aynı anda başlatır;
4. her saniyenin metriklerini tüm worker'lar raporlayınca birleştirir (geç kalanlara 2 sn tanınır); yüzdelikler HDR histogramlarından hesaplanır, ortalanmaz.

Worker'lar master yeniden başlayınca kendiliğinden yeniden bağlanır (1 sn'den 30 sn'ye artan bekleme ile). Yeniden başlatma sırasında aktif olan koşumlar `error` olarak işaretlenir.

---

## 3. Ortak sunucu kurulumu (Docker Compose)

```bash
cp deploy/env.example .env      # doldurun; .env'yi asla commit etmeyin
docker compose up -d --build
docker compose logs master      # ilk superadmin parolası (üretildiyse) burada
```

`.env` değişkenleri:

| Değişken | Zorunlu | Açıklama |
|---|---|---|
| `GOLOAD_TOKEN` | evet | Master token (`admin` yetkisi). `openssl rand -hex 32` |
| `GOLOAD_WORKER_TOKEN` | evet | Worker'ların gRPC portunda sunduğu ortak şifre. `openssl rand -hex 32` |
| `GOLOAD_ALLOWED_TARGETS` | evet | Yük gönderilebilecek hostlar, ör. `api.stage.sirket.com,*.stage.sirket.com,10.0.0.0/8` |
| `GOLOAD_SECRET_KEY` | önerilir | Auth profili şifrelerini, webhook URL'lerini ve Slack token'ını veritabanında şifreler. `openssl rand -base64 32`. Boşsa bunlar düz metin saklanır. |
| `GOLOAD_ADMIN_EMAIL` | hayır | İlk superadmin e-postası (varsayılan `admin@goload.local`) |
| `GOLOAD_ADMIN_PASSWORD` | hayır | İlk superadmin parolası (en az 8 karakter). Boşsa rastgele üretilir ve log'a bir kez yazılır |
| `GOLOAD_REGISTER_DOMAINS` | hayır | Kendi hesabını açabilecek e-posta domainleri, ör. `sirket.com`. Boş: kapalı, kullanıcıları superadmin ekler |
| `GOLOAD_DB` | hayır | Varsayılan SQLite (`/data/goload.db`). PostgreSQL / SQL Server için bkz. [docs/database.md](docs/database.md) |
| `GOLOAD_RETENTION` | hayır | Eski koşumları silme süresi, ör. `90d`. Varsayılan: hiç silme |

- Arayüz ve API `:8080`, worker'lar için gRPC `:9090`. 9090'ı yalnızca worker ağına açın.
- Kullanıcılar: **Ayarlar → Kullanıcılar → Kullanıcı ekle**.
- Worker eklemek için bölüm 2; DevOps için Kubernetes/systemd ayrıntıları [docs/workers.md](docs/workers.md).
- AWS (koşum başına spot worker, Terraform): [docs/workers.md](docs/workers.md).
- TLS: arayüz için uygulamanın önüne bir reverse proxy / ingress koyun. Worker gRPC trafiği şu an şifresizdir; ayrıntı [docs/workers.md](docs/workers.md) içinde.

---

## 4. Veri, yedek ve gizli anahtar

### Depolama seçimi

`serve -db` (ya da `GOLOAD_DB`) depolamayı seçer:

| Değer | Depolama |
|---|---|
| `sqlite:./goload.db` (varsayılan), `sqlite:/data/goload.db` ya da `.db` ile biten bir yol | SQLite dosyası (saf Go, CGO yok); dizin gerekirse oluşturulur |
| `postgres://user:password@host:5432/goload` | PostgreSQL 13+ (sizin oluşturduğunuz boş bir veritabanı) |
| `sqlserver://user:password@host:1433?database=goload` | SQL Server 2016+ ya da Azure SQL (sizin oluşturduğunuz boş bir veritabanı) |
| `memory` | Bellekte, çıkışta kaybolur |

Veritabanı kurulumda bir kez seçilir; veriler aralarında taşınmaz. PostgreSQL ve SQL Server (bağlantı dizeleri, TLS) için [docs/database.md](docs/database.md). Worker'lar veritabanına hiç dokunmaz; bir veritabanını tek bir master kullanır.

Açılış log'u kullanılan depolamayı yazar. Şema migration'ları açılışta otomatik çalışır. SQLite WAL modunda çalışır; master çalışırken `goload.db` yanında `goload.db-wal` ve `goload.db-shm` dosyalarını görürsünüz, üçünü tek bir bütün sayın.

### Gizli anahtar (`GOLOAD_SECRET_KEY`)

Auth profili şifreleri, webhook URL'leri ve Slack token'ı bu anahtarla şifrelenip saklanır (veritabanında `enc:v1:` ile başlarlar). Anahtar ilk verildiğinde daha önce düz metin saklanmış değerler bir kez şifrelenir; log `encrypted stored secrets count=N` yazar.

- `make serve` anahtarı `.env.goload-secret` dosyasında tutar; sunucuda `.env` içinde ya da secret manager'da tutun.
- **Anahtarı veritabanından ayrı yedekleyin.** Anahtar kaybolursa şifreli değerler okunamaz: auth profillerinin şifrelerini ve bildirim kanallarını yeniden girmeniz gerekir. Eksik ya da yanlış anahtarla master açılır ama bu değerleri okuyamaz: auth profilli testler login olamaz, bildirimler gitmez (bildirim kanalları için açılışta log'a hata yazılır).
- Anahtar 32 rastgele byte olmalıdır: base64 (`openssl rand -base64 32`) ya da 64 hex karakter. Parola gibi serbest metin kabul edilmez; master açılmaz.

### SQLite yedeği

```bash
sqlite3 goload.db ".backup backups/goload-$(date +%Y%m%d-%H%M%S).db"   # master çalışırken güvenli
cp goload.db backup.db                                                  # yalnızca master durmuşken
```

`backups/` dizini git'e girmez. Geri yüklemek için master'ı durdurun, yedeği `goload.db` olarak yerine koyun (eski `goload.db-wal` / `goload.db-shm` dosyalarını silin). Testleri ayrıca ZIP olarak dışa aktarabilirsiniz: **Ayarlar → Veri temizliği → Testleri dışa aktar (ZIP)**.

### Saklama süresi (retention)

Her run saniyede bir metrik noktası (HDR histogramlarıyla) saklar, yani veritabanı her testle büyür: SQLite'ta run-saniyesi başına yaklaşık 4 KiB, 10 dakikalık bir run için yaklaşık 2,4 MiB. Siz açmadıkça hiçbir şey silinmez:

```bash
goloadtest serve -retention 90d ...        # ya da GOLOAD_RETENTION=90d; 720h, 1d12h da olur
goloadtest prune -older-than 30d -dry-run  # tek seferlik: neyin silineceğini listeler
goloadtest prune -older-than 30d           # ... ve siler (-db, serve'deki gibi)
```

`-retention` ile master açılışta ve sonra saatte bir temizlik yapar ve kaç run sildiğini log'a yazar. `0` (varsayılan) her şeyi saklar; `1h` altı değerler reddedilir. Bir run, bittiğinde (queued/running dışında her durum) ve bitiş zamanı (hiç kaydedilmediyse başlangıç zamanı) saklama süresinden eskiyse metrikleri, hata örnekleri ve hata gruplarıyla birlikte silinir. Bazı run'lar yaşından bağımsız hep saklanır: **testin baseline run'ı**, **her testin son biten run'ı** (Tests sayfası, trendler ve karşılaştırmalar hep bir şey göstersin diye) ve **sabitlediğiniz (pin)** run'lar (run sayfasındaki pin ikonu). Sabitlenmiş run'lar elle yine silinebilir. Bir testi silmek tüm run'larını siler. `GET /api/health` etkin ayarı `retention_seconds` olarak döndürür; Runs sayfası da gösterir.

SQLite, bir şey silen her temizlikten sonra alanı dosya sistemine geri verir (artımlı auto-vacuum, 16 MiB adımlarla). Bu özellikten önce oluşturulmuş bir veritabanı dosyasının bunu etkinleştirmek için bir kez tam `VACUUM` ile yeniden yazılması gerekir; bu, ilk temizlikte (silmeden sonra, yani daha küçük dosyada) olur, çalışırken master'ın yazmalarını bloklar ve kalan verinin bir kopyası kadar boş disk ister. Ölçüm: 50 run × 600 sn (119 MiB), 45 run silinerek 12 MiB'a indi; tek seferlik `VACUUM` ile 0,4 sn, artımlı yolla 1,3 sn.

---

## Senaryo formatı

Her test bir YAML dosyasıdır. Tek doğru kaynak `internal/scenario/types.go`. Örnekler `examples/` altında:

| Dosya | Gösterdiği |
|---|---|
| `smoke.yaml` | Açık model, basit GET'ler, eşikler |
| `login_flow.yaml` | Kapalı model, CSV kullanıcılar, token extract, think time |
| `spike.yaml` | Ramp ve ani spike |
| `websocket_chat.yaml` | WebSocket: bağlan, katıl, bekle, ping |
| `auth_login.yaml` | Senaryo düzeyinde auth: kullanıcı başına önbelleğe alınan login, eklenen header |

Arayüzdeki editör aynı YAML'ı üretir (Form ve YAML sekmeleri senkron kalır).

### Cookie'ler ve yönlendirmeler

GoLoad, Locust (`requests.Session`), JMeter (Cookie Manager + Follow Redirects) ve bir tarayıcı gibi davranır: her sanal kullanıcı kendi cookie'lerini tutar ve yönlendirmeler takip edilir. İkisi de varsayılan olarak açıktır ve YAML gerektirmez.

```yaml
target:
  base_url: https://www.example.com
  cookies: false            # varsayılan true: sanal kullanıcı başına cookie tut
  follow_redirects: false   # varsayılan true: 301/302/303/307/308 takip et
  max_redirects: 5          # varsayılan 10
steps:
  - name: old link
    path: /old
    follow_redirects: false # adım başına; target ayarını ezer
    assert: [{type: status, value: "301"}]
```

- **Cookie'ler.** Her yanıtın `Set-Cookie` değeri (her yönlendirme adımı, `auth.login` isteği ve WebSocket el sıkışmaları dahil) sanal kullanıcının cookie kavanozuna yazılır ve o siteye sonraki isteklerde (HTTP ve WebSocket) geri gönderilir. Kendi koyduğunuz `Cookie` header'ı kavanozla birleştirilir; aynı adda sizin cookie'niz kazanır.
  - *Kapalı model:* her sanal kullanıcının tüm ömrü boyunca, iterasyonlar arasında tek kavanozu vardır (Locust kullanıcısı ya da JMeter thread'i gibi). İlk yanıtı `302` + `Set-Cookie` olan bir site VU başına bir kez yönlendirir.
  - *Açık model:* her iterasyon yeni bir ziyaretçidir ve boş kavanozla başlar (iterasyon başına bir kez yönlendirilir). Cookie'ler o iterasyonun adımları arasında yine paylaşılır.
  - *`auth: {type: login}`:* login'in koyduğu cookie'ler token ile birlikte önbelleğe alınır ve önbellekteki login'i kullanan her sanal kullanıcıya verilir (bkz. **Kimlik doğrulama**).
- **Yönlendirmeler.** Bir adım **son** yanıtı raporlar: status, assertion'lar, `extract` (`from: header` dahil) ve byte'lar son yanıta aittir; gecikme (ve `target.timeout`) tüm zinciri kapsar. `303` ve GET/HEAD dışındaki isteklerden sonra gelen `301`/`302`, gövdesiz GET olarak devam eder; `307`/`308` metodu ve gövdeyi tekrarlar. Daha önce yaptığı bir isteği tekrarlayacak bir zincir hemen `redirect loop: /a → /b → /a` hatasıyla başarısız olur; daha uzun zincirler `max_redirects` adımdan sonra durur.
- **Yönlendirme nereye gidebilir.** Aynı host'ta kalan adım her zaman takip edilir. Başka bir host'a giden adım yalnızca sunucunun hedef allowlist'inde o host varsa takip edilir (yoksa `redirect to https://… not allowed (host not in allowlist)`); dağıtık worker'lar için bkz. [docs/security.md](docs/security.md). `Authorization`, `auth:` ile eklenen header, kendi `Cookie` header'ınız ve `Host` override'ı başka bir host'a asla gönderilmez.
- **User-Agent.** Bir target ya da adım header'ı `User-Agent` koymadıkça istekler `GoLoad/<version>` olarak gönderilir.

> **Davranış değişikliği.** Eski sürümler yönlendirmeleri hiç takip etmez ve cookie tutmazdı. Yönlendirme status'ü bekleyen bir adım (`assert: status 301/302` ya da `Location` header'ının `extract`'ı) artık son yanıtı görür: o adıma `follow_redirects: false` ekleyin. Elle `Cookie` header'ı gönderen senaryolar çalışmaya devam eder. Eski davranışı her yerde istiyorsanız `target.cookies: false` ve `target.follow_redirects: false` koyun.

### Baseline run'a göre regresyon kontrolü

Bir testin bir baseline run'ı olabilir (bir run'da **Set as baseline**). Baseline yalnızca **passed** durumundaki bir run olabilir. `regression` kurallarıyla biten run'ın tüm run özeti baseline'ınkiyle karşılaştırılır; ihlal edilen kural, başarısız bir eşik gibi run'ı fail eder.

```yaml
regression:
  - {metric: p95_ms, max_increase_pct: 20}      # p95 en fazla %20 yavaşlayabilir
  - {metric: error_rate, max_increase: 0.01}    # mutlak: en fazla +1 yüzde puan
  - {metric: rps, max_decrease_pct: 10}         # throughput en fazla %10 düşebilir
```

- `metric`: `p50_ms`, `p90_ms`, `p95_ms`, `p99_ms`, `mean_ms`, `max_ms`, `error_rate` (oran) ya da `rps`.
- Kural başına tam olarak bir sınır: `max_increase_pct` (run <= baseline × (1 + N/100)), `max_increase` (run <= baseline + N), `max_decrease_pct` (run >= baseline × (1 - N/100)) ya da `max_decrease` (run >= baseline - N). Değerler negatif olamaz.
- Her kural, run'ın eşiklerine `p95_ms vs baseline` gibi adlandırılmış bir sonuç ekler; hesaplanan sınır (3 ondalığa yuvarlanmış) ve baseline değeriyle. 0 olan bir baseline'da yüzde sınırı hiç harekete izin vermez (0'ın %N'i 0'dır).
- Run bittiğinde kontrol edilir, yerelde ve dağıtık modda; stopped ve error run'lar durumlarını korur. Kullanılabilir bir baseline yoksa (tanımlı değil, run'ın kendisi ya da özeti yok) kontrol bir run uyarısıyla atlanır ve run fail edilmez.
- `goloadtest run`'ın saklanmış baseline'ı yoktur; bir not basar ve kuralları atlar.

### Kimlik doğrulama (senaryo)

Bir `auth:` bloğu, login'i her iterasyonun bir adımı yapmadan iterasyonları doğrular:

```yaml
auth:
  type: login              # login | bearer | basic
  scope: per_user          # varsayılan; ya da shared (yük üreticisi başına bir login)
  refresh: 15m             # bu yaştan sonra yeniden login (0 = asla)
  login:                   # bir HTTP adımı; metod burada varsayılan POST
    path: /login
    body: '{"username":"{{username}}","password":"{{password}}"}'
    extract: [{var: token, from: json, expr: data.access_token}]
# header: Authorization    value: Bearer {{token}}   (varsayılanlar)
```

- `per_user`, render edilmiş her farklı login isteği için bir login önbelleğe alır (genellikle CSV satırı başına bir). Aynı kullanıcı için eşzamanlı iterasyonlar tek bir login'i bekler. Login'ler `auth:login` adımı olarak raporlanır; önbellekten gelenler raporlanmaz.
- Header, adım kendisi koymadıkça her HTTP adımına ve WebSocket el sıkışmasına eklenir. `inject: false` yalnızca extract edilen değişkenleri açar.
- Başarısız login iterasyonu fail eder. Aynı kullanıcı için bir sonraki login 1 sn, sonra 2 sn, 4 sn… (en fazla 30 sn) bekletilir; bu sürede login servisine istek atılmaz. Herhangi bir adımdan gelen `401` önbellekteki login'i düşürür.
- Oturum cookie'leri token gibi çalışır: login yeni bir ziyaretçi olarak çalışır, koyduğu cookie'ler extract edilen değişkenlerle önbelleğe alınır ve o login'i kullanan her sanal kullanıcı ilk adımından önce bunları kavanozuna alır. `scope: shared` ile tüm sanal kullanıcılar sunucu tarafında tek oturumu paylaşır; `per_user` ile farklı login başına bir oturum vardır. Yeniden login (`refresh` ya da `401` sonrası) bunları değiştirir. Yalnızca oturum cookie'si koyan bir login `extract` gerektirmez: `inject: false` koyun (cookie'ler açık kalmalı).
- `bearer` (`token: "{{api_key}}"`) ve `basic` (`username`, `password`) login gerektirmez; `{{var}}` değerleri CSV verisinden gelir.

### Auth profilleri (paylaşılan login)

Login tanımı, hesaplar ve gizli değerler sunucuda tutulur (**Settings › Auth profilleri**); test sadece adını verir:

```yaml
auth: {profile: example-stage-member}
steps:
  - name: GET /me
    path: /me
    headers: {token: "{{token}}", Authorization: "{{basic_auth}}"}
```

Master koşum başlamadan **bir kez** login olur (Locust'taki `test_start` gibi) ve sonucu tüm testler, paketler ve worker'larla paylaşır; `401` gelirse herkes için tek yeniden login yapılır. Login başka bir host'a gidebilir, hesaplar sırayla denenir (kalıcı hatada sıradaki hesap), hiçbir hesap login olamazsa koşum başlamaz ya da net bir hatayla biter. Şifreler YAML'da görünmez. Bir profil her ortam (stage / dev / prod) için kendi login adresini, hesaplarını ve gizli değerlerini tutabilir (`environments` varyantları); koşum ve "Login'i dene" seçilen ortamın bilgileriyle login olur ve her ortamın token'ı ayrı saklanır, stage token'ı dev'de kullanılmaz. Varyantı olmayan profiller aynen çalışır. Ayrıntılar: [docs/auth-profiles.md](docs/auth-profiles.md).

### Test isteği (`goloadtest try`)

Bir run başlatmadan önce TEK bir iterasyon gönderin ve hedefin tam olarak ne cevap verdiğini görün:

- **Arayüz:** iki editörde de Run / Save yanındaki **Test request** butonu, mevcut (kaydedilmemiş olabilir) senaryoyu gönderir. Bir çekmece her adımı gösterir (status, süre, render edilmiş URL, takip edilen her yönlendirme, gönderilen ve saklanan cookie adları, sırları maskelenmiş header'lar, gövde parçası, extract edilen değişkenler, her assertion) ve en üstte ipuçları verir. Düzeltme öneren ipuçlarında (ör. yeni bir `base_url`) formu düzenleyen bir **Apply** butonu vardır.
- **CLI:** `goloadtest try [-v] [-json] scenario.yaml` aynı raporu basar; her adım geçtiyse çıkış 0, değilse 1.
- **API:** `POST /api/tests/try` `{yaml, test_id?}` (bkz. `internal/api/doc.go`).

Login'i (varsa) ve her adımı sırayla bir kez, bir run ile aynı executor'larla çalıştırır ve run gibi ilk başarısız adımda durur. `{{vars}}` ilk CSV satırından gelir (dosya yüklenmiş kayıtlı testler; CLI senaryonun yanındaki dosyayı okur). Sunucunun hedef allowlist'i uygulanır. Sınırlar: toplam 30 sn, adım başına senaryo timeout'u, ilk 20 adım, think time ve WebSocket bekleme atlanır, gövde parçası en fazla 8 KiB metin, sunucu başına aynı anda en fazla 4 test isteği.

İpuçları, bir run'ın %100 hatayla başarısız olmasının olağan nedenlerini ve neyin değiştirilmeye değer olduğunu açıklar: takip edilen **başka host'a ya da şemaya yönlendirme** (ör. `https://example.com/` → `https://www.example.com:443/`: her istek bu ek adımı yapar, ipucu `base_url: https://www.example.com` önerir), **izin verilmeyen** ya da **döngüye giren** yönlendirme (cookie'ler kapalıysa: açın), cookie geri gelince çözülen aynı URL'ye yönlendirme (yalnızca bilgi), **WAF / bot koruması** engeli (Cloudflare, Akamai, …), **rate limit** (429), hiçbir şey tanımlamadığı için **olduğu gibi gönderilen** `{{var}}` değerleri, eşleşmeyen extract'lar, başarısız assertion'lar ve sade bir dille **TLS / DNS / bağlantı** hataları. `goloadtest validate` ve editörün Validation paneli de hiçbir CSV sütununun, önceki extract'ın ya da auth değişkeninin tanımlamadığı `{{var}}` referansları için uyarır.

Run'larda, `follow_redirects: false` olan bir adımın başarısız `3xx` yanıtı hedefini yazar, ör. `assert status: got 301, want eq 200 (redirects to https://www.example.com:443/)`.

### Ortamlar (dev / stage / prod ...)

Testler **temel ortam** (stage) için yazılır. Aynı testi başka bir ortamda çalıştırmak için testi kopyalamanız gerekmez: **Çalıştır** diyaloğunun en üstündeki **Ortam** seçeneğinden ortamı seçin (varsayılan: stage). Kayıtlı test hiç değişmez.

- **Ayarlar → Ortamlar** (superadmin): anahtar/değer tablosu. Satırlar anahtarlar (ör. `api`, `web`, `lang`), sütunlar ortamlar (stage, dev, prod, finance...). Her hücre o ortamdaki değerdir. Anahtar türleri:
  - **Adres (url):** yalnızca şema + host, ör. `api` = stage'de `https://api.stage.example.com`, dev'de `https://api.dev.example.com`.
  - **Değer (text):** dil, id, bayrak gibi serbest metin.
- **Testte kullanım:** `{{env.ANAHTAR}}`, ör. `base_url: "{{env.api}}"` ya da `path: "/x?lang={{env.lang}}"`. Koşum başlarken seçilen ortamın değeri yazılır. Tanımsız anahtar ya da o ortamda boş değer varsa koşum başlamaz.
- **Eski testler:** stage adresini doğrudan yazan testler de çalışır: stage dışı bir ortamda, aynı satırdaki adres kullanılır.
- **Güvenlik:** Temel olmayan bir ortamda, testin gideceği bir adres eşlenmemişse koşum **başlamaz** (diyalog bunu önceden uyarır). Böylece "dev seçtim, stage'e gitti" olmaz. Auth profilinin ortamları **Ayarlar → Auth profilleri**'nden yönetilir: profilin o ortam için sekmesinde hesaplar ve gizli değerler yoksa koşum başlamaz (bkz. [docs/auth-profiles.md](docs/auth-profiles.md#ortamlar)). Sunucunun hedef izin listesi (`GOLOAD_ALLOWED_TARGETS`) ayrıca uygulanır: ortak sunucuda dev adreslerinin de listeye eklenmesi gerekir.
- **Başlangıçta:** stage (temel, varsayılan), dev (örnek adresler) ve prod (**kapalı**, adresler bilinmiyor) tanımlıdır.
- Koşum sayfasında ve koşum listesinde ortam rozeti görünür. Koşumun donmuş YAML'ı ortamın değerleriyle oluşmuş adresleri içerir.
- Değiştirilmeyenler: CSV dosyalarının içeriği ve `{{değişken}}` ile sonradan oluşan adresler. `{{env.*}}` kullanan dosyalar CLI'daki `run`/`try` ile çalışmaz (sunucu gerekir).
- API: `GET/PUT /api/environments`; koşum başlatırken `POST /api/tests/{id}/runs` gövdesinde `"environment": "dev"`.
- Henüz yok: test paketi ve zamanlama koşumlarında ortam seçimi, `goloadtest remote run --env`, MCP. Bunlar varsayılan ortamda çalışır. Plan: [docs/environments-plan.md](docs/environments-plan.md).

### Sınır testi (API'nin çöktüğü yükü bulma)

Sabit bir yükle (ör. 10 VU) test etmek yerine, yükü verilen süre içinde **doğrusal artırıp** hedefin ne zaman bozulduğunu bulur. Hedef bozulunca koşum kendiliğinden durur ve rapor **kırılma noktasını** yazar.

**Nasıl kullanılır:** Testin **Çalıştır** diyaloğunda **Sınır testi** sekmesini seçin.

| Alan | Anlamı |
|---|---|
| Başlangıç | Koşumun başladığı yük (varsayılan 1) |
| Tavan | Yükün çıkabileceği en yüksek değer (varsayılan 200). Kapalı modelde VU, açık modelde it/s |
| Süre penceresi | Yükün başlangıçtan tavana çıktığı süre (5, 10, 15 dk ya da özel). En az: ısınma + art arda saniye + 5 sn; en çok 2 saat |

**"Çöktü" ne demek?** Art arda **10 saniye** boyunca şunlardan biri olursa (hepsi diyalogdaki **Çökme kriterleri** altında değiştirilebilir):
- hata oranı %5'in üstünde,
- p95 gecikme, ilk 30 saniyedeki (ısınma) p95'in 5 katını ve 200 ms'yi aşıyor (isterseniz mutlak bir p95 sınırı da verilir),
- hiç yanıt gelmiyor,
- açık modelde iterasyonlar başlatılamıyor (`max_vus` doldu).

Isınma bitmeden kırılma ilan edilmez. Tek saniyelik sıçramalar kırılma sayılmaz.

**Sonuç (koşum sayfasındaki "Kırılma noktası" kartı):**

| Sonuç | Anlamı |
|---|---|
| Kırıldı | Son sağlıklı saniyedeki yük (VU ya da it/s), o andaki RPS ve p95, koşumdaki en iyi sağlıklı RPS, ne bozulduğu ve ne zaman |
| Kırılma görülmedi | Tavana kadar bozulma yok. Tavanı yükseltin ya da pencereyi uzatın |
| Üretici doydu | Kırılma anında yük üreticinin CPU'su %80'in üstündeydi: bulunan sayı hedefin değil üreticinin sınırı olabilir. Worker ekleyip yeniden koşun |
| Durduruldu | Koşum elle durduruldu; o ana kadarki en yüksek sağlıklı yük gösterilir |

Notlar:
- Kırılma tespit edilince koşum **başarılı** biter (durduruldu sayılmaz). Testin eşikleri bu modda yalnızca raporlanır, koşumu fail etmez; baseline regresyon kuralları atlanır.
- Yalnızca tek test koşumu içindir. Zamanlamalarda ve test paketlerinde kullanılamaz.
- Login uç noktalarında kullanmayın: stage IP bazlı captcha uygulayabilir ve ölçtüğünüz şey API değil captcha olur. Paylaşılan ortamlarda tavanı ve süreyi dikkatli seçin.
- API: `POST /api/tests/{id}/runs` gövdesinde `load: {"mode":"stress","users":200,"from":1,"window_ms":300000,"stress":{...}}` (açık model için `users` yerine `rate`). Sonuç `summary.breakpoint` alanındadır. Ayrıntı ve tasarım: [docs/stress-test-plan.md](docs/stress-test-plan.md).
- Sonuç kartındaki RPS ve p95, son 5 saniyenin ortalaması ve medyanıdır; tek saniyelik bir tepe "en iyi RPS" olarak gösterilmez.
- Henüz yok: MCP `start_run` parametresi, `goloadtest remote run` bayrağı ve karşılaştırma raporlarında kırılma noktası.

## Zamanlanmış testler

Kayıtlı bir testin run'larını planlayın: bir tarih ve saatte **bir kez** ya da **tekrarlı** (her gün, hafta içi, seçilen günlerde HH:MM'de ya da `*/30 8-18 * * 1-5` gibi 5 alanlı herhangi bir cron ifadesi). Bir testteki (liste ya da editör) **Schedule** butonunu ya da **Schedules** sayfasını kullanın; API `/api/schedules` (bkz. `internal/api/doc.go`).

Her schedule, kayıtlı testi değiştirmeden bir run'ın ne yapacağını değiştirebilir:

- **Yük** — *Scenario load* (kaydedildiği gibi), *Scale peak* (stage şeklini ve modeli koru, her stage'i tepe N VU ya da N it/s olacak şekilde ölçekle; birim senaryonun modeliyle eşleşmeli) ya da *Ramp & hold* (stage'leri ramp-up → hold → isteğe bağlı ramp-down ile değiştir; VU kapalı modeli, it/s açık modeli seçer; ramp-up 0, 1 sn içinde tam yüke ulaşır). Override, schedule tetiklendiğinde senaryonun bir kopyasına uygulanır ve her run gibi doğrulanır; run'ın donmuş YAML'ı tam olarak neyin çalıştığını gösterir.
- **Workers**, **run etiketi** (varsayılan `scheduled: <name>`) ve **notlar**.
- **Çakışma** — sunucuda başka bir run aktifken: bu tekrarı *atla* (varsayılan) ya da N dakikaya kadar (varsayılan 30) *bekle* ve sonra çalıştır (ya da atlandı olarak kaydet).

Bir schedule'ın başlattığı run'lar `schedule_id` taşır ve ona bağlanan bir **scheduled** rozeti gösterir. *Run now*, schedule'ın ayarlarıyla hemen bir run başlatır (zamanlamayı ve çakışma kuralını yok sayar).

Bir schedule tek bir test yerine bir **test suite** de çalıştırabilir: diyalogda hedefi *Suite* yapıp birini seçin. Her tekrar bir suite run başlatır (etiket varsayılan `scheduled: <name>`; schedule'ın son sonucu `/suite-runs/{id}` adresine bağlanır). Suite schedule'larında yük override'ı ya da worker yoktur (suite'teki her test suite'te tanımlı yükü kullanır) ve çakışma kuralı aktif run'ların yanında aktif suite run'larını da dikkate alır. Bir suite schedule'ında *Run now* `201 {"suite_run": ...}` döndürür. Suite'i silmek schedule'larını da siler.

Bilinmesi gerekenler:

- **Tetiklenme anında sunucu çalışıyor olmalı.** Schedule'lar `goloadtest serve` içinde çalışır; harici cron yoktur.
- **Kaçırılan run'lar geç çalıştırılmaz.** Zamanından 1 dakikadan fazla sonra fark edilen bir tekrar (ör. sunucu kapalıydı) `missed` olarak kaydedilir ve schedule bir sonraki zamanına geçer. Sunucu durduğunda bekleyen (kuyruktaki) bir tekrar da `missed` olarak kaydedilir.
- **Tam olarak bir kez.** Bir run başlamadan önce bir sonraki tetiklenme zamanı veritabanında compare-and-set ile ilerletilir; böylece yeniden başlatmalar, eşzamanlı düzenlemeler ya da aynı veritabanındaki iki master bir tekrarı asla iki kez başlatmaz.
- **Tek seferlik schedule'lar** tekrarlarından sonra (started, skipped, missed ya da error) kendilerini devre dışı bırakır. Her schedule son sonucunu gösterir (`started`/`queued`/`skipped`/`missed`/`error`, bir mesaj ve run bağlantısıyla).
- **Saat dilimleri.** Saatler schedule'ın IANA dilimindeki duvar saatidir (varsayılan: tarayıcınızınki) ve yaz saati uygulamasıyla değerlendirilir: ileri alınan günde var olmayan bir saat (ör. 02:30) saatin atladığı anda (03:00) tetiklenir; geri alınan günde iki kez yaşanan bir saat ilk geldiğinde bir kez tetiklenir. Diyalog sonraki 5 tetiklenme zamanını önizler.
- Bir testi silmek schedule'larını siler; bir schedule'ı silmek run'larını korur.

## Test suite'leri

Bir **suite**, kayıtlı testleri (test case'leri) tek tıkla çalışacak şekilde gruplar: *Suites → New suite*, testleri sırayla ekleyin, nasıl çalışacaklarını seçin, sonra **Run**.

- **Sırayla** (varsayılan): her test bir öncekinin bitmesiyle başlar, isteğe bağlı aralarında bekleme olur. *Stop on first failure*, bir test fail ya da error olunca kalanları atlar.
- **Hepsi birden**: tüm testler birlikte başlar. Yük üreticisinin CPU'sunu ve ağını paylaşırlar; temiz, karşılaştırılabilir sayılar istiyorsanız worker ya da sıralı mod kullanın.

Her test varsayılan olarak kendi kayıtlı yük ayarlarıyla çalışır ve suite run'ın etiketiyle **Runs** altında da görünür. Test başına worker sayısı ve bir **yük override'ı** (schedule'larla aynı seçenekler: tepeyi ölçekle ya da kullanıcı veya hızla ramp-up → hold → ramp-down) verilebilir; ör. kademe/kapasite testi için aynı test 10 → 50 → 100 kullanıcıyla. Override senaryonun bir kopyasına uygulanır; kayıtlı test değişmez ve run'ın notları override ile çalıştığını yazar. Suite run sayfası test başına canlı durumu, istekleri, RPS, p95 ve hata oranını, her run'ın raporuna bağlantılarla gösterir. Bir suite run ancak her test geçtiyse geçer. Silinmiş bir test listede kalır ve suite çalıştığında error olarak raporlanır. Sunucu durduğunda aktif olan suite run'lar bir sonraki açılışta error olarak işaretlenir. Bir suite'in iki biten run'ı olunca sayfasında bir **Trend** kartı görünür: son 30 run'da test başına geçme oranı ve p95 (bir noktaya tıklayınca o run açılır).

API: `/api/suites` (CRUD), `POST /api/suites/{id}/runs`, `GET /api/suite-runs/{id}`, `POST /api/suite-runs/{id}/stop` (bkz. `internal/api/doc.go`).

## CI'dan çalıştırma

`goloadtest remote run`, bir GoLoad sunucusunda kayıtlı bir testi ya da suite'i başlatır, bitmesini bekler ve geçmediyse sıfırdan farklı bir kodla çıkar; böylece bir pipeline adımı deploy'u durdurabilir. Yalnızca sunucu URL'si ve bir API token'ı gerekir; yükü CI makinesi değil, sunucu ve worker'ları üretir.

```
export GOLOAD_TOKEN=...            # ya da --token (flag'ler ps'te görünür)
goloadtest remote run --server https://goload.example.com --suite post-deploy \
    --label "$GIT_SHA" --junit junit.xml --json suite-run.json
goloadtest remote run --server ... --test "checkout" --workers 3
```

- `--test` / `--suite` bir ad (tam eşleşme) ya da id alır. Belirsiz ya da bilinmeyen bir ad, eşleşen id'ler ya da en yakın adlarla reddedilir (çıkış 2). `--workers` yalnızca `--test` için geçerlidir.
- İlerleme, terminalde canlı bir satır, aksi halde 10 sn'de bir düz satırdır. Sonunda test başına bir tablo (status, istekler, rps, p95, hata oranı, başarısız eşikler) ve run URL'si gösterilir.
- `--junit FILE` JUnit XML yazar: test ya da suite adında bir `<testsuite>`, test başına bir `<testcase>`. Başarısız eşikler `<failure message="p95_ms lt 500 (actual 950)">` olur; error/stopped testler `<error>`, atlananlar `<skipped>`. `<system-out>` temel metrikleri ve run URL'sini içerir. `--json FILE` son run'ı ya da suite run'ı API'nin döndürdüğü haliyle yazar.
- `--timeout` (varsayılan 30m) ve Ctrl+C / SIGTERM, 3 ile çıkmadan önce uzak run'ı durdurur (`POST .../stop`); `--no-stop-on-cancel` çalışır halde bırakır. `--poll` yoklama aralığını ayarlar (varsayılan 2s).
- Her isteğin 30 sn timeout'u vardır. Yoklamalar ağ hatalarında ve 502/503/504/429'da tekrar denenir; kısa bir kesinti run'ı fail etmez. Token yalnızca `Authorization: Bearer` olarak gönderilir ve asla basılmaz.

Çıkış kodları: 0 geçti, 1 bir eşik başarısız ya da bir suite testi geçmedi, 2 kullanım hatası ya da bilinmeyen/belirsiz ad, 3 error, stopped, timeout, sunucuya ulaşılamadı ya da başlatma reddedildi (API mesajı ve ayrıntıları basılır).

[`examples/ci/github-actions.yml`](examples/ci/github-actions.yml) bir suite çalıştırır, JUnit dosyasını artifact olarak yükler ve bir test raporu yayınlar. `actions/checkout` ve `actions/setup-go` bu repo'nun CI'ı ile aynı commit SHA'larına sabitlenmiştir; `actions/upload-artifact` ve `dorny/test-reporter` major sürüm etiketleri kullanır, çünkü örnek yazılırken doğrulanmış SHA'lar yoktu. Politikanız gerektiriyorsa bunları da SHA'lara sabitleyin.

## Yapay zekâ ajanları (MCP)

`goloadtest mcp` bir MCP sunucusu (stdio) çalıştırır; böylece Claude Code, Kiro ve Cursor gibi yapay zekâ ajanları bir GoLoad sunucusunda yük testi taslağı hazırlayabilir, deneyebilir, kaydedebilir, çalıştırabilir ve sonuçları sade bir dille açıklayabilir. REST API ile bearer token üzerinden konuşur; yükü yine sunucu ve worker'ları üretir. Run'lar sınırlıdır ve yalnızca kullanıcı onayladıktan sonra başlar.

```
export GOLOAD_TOKEN=...
claude mcp add goload -e GOLOAD_TOKEN="$GOLOAD_TOKEN" -- goloadtest mcp --server https://goload.internal.example
```

Bir şeyi değiştiren her aracı gizlemek için `--read-only` kullanın. Uzak ajanların URL ile bağlanması için sunucuyu `serve -mcp` ile başlatın (uç nokta `/mcp`; çağıranın bearer token'ı API'ye iletilir). İstemci bazında kurulum, güvenlik notları ve araç listesi: [`docs/mcp.md`](docs/mcp.md); yapılandırma örnekleri [`examples/mcp/`](examples/mcp/) altında.

## Bildirimler

GoLoad bir run ya da suite run bittiğinde Slack'e ya da herhangi bir webhook'a mesaj gönderebilir (**Settings → Notifications**, ya da `/api/notifications`). Üç kanal tipi var:

| Tip | Ne gönderir | Gerekenler |
|---|---|---|
| **Slack webhook** | Kısa özet, run ve run report bağlantıları | Bir [incoming webhook](https://api.slack.com/messaging/webhooks) URL'si (`https://hooks.slack.com/services/...`) |
| **Slack app + HTML report** | Kısa özet, bağlantılar ve **HTML raporu dosya olarak** | Bir Slack App'in bot token'ı (`xoxb-…`) ve kanal ID'si (`C0123…`) |
| **Webhook** | `{"event": "run_finished", "run": {...}}` (YAML'sız run) ya da `{"event": "suite_finished", "suite_run": {...}}` | Herhangi bir `https://` uç noktası |

Bir kanalı denemek için *Send test* kullanın.

**Elle gönderme:** biten bir run'ın sayfasında ve Run report sayfasında **Send to Slack** butonu, run'ı seçilen kanala hemen gönderir (Slack app kanallarında HTML rapor ekli). Kanalın olay ve "only failures" filtreleri bu durumda uygulanmaz; kapalı (disabled) kanallar listelenmez. `run` yetkisi olan herkes (member'lar dahil) gönderebilir; kanalları yalnızca superadmin'ler ekler ve düzenler. Her gönderim audit log'a yazılır (`run.sent`). Aynı sayfalardaki **Download report** butonu aynı HTML raporu indirir.

**Slack App kurulumu** (Slack yöneticisi bir kez yapar):
1. <https://api.slack.com/apps> → *Create New App* → *From scratch*; bir ad (ör. `GoLoad`) ve workspace seçin.
2. *OAuth & Permissions* → *Bot Token Scopes*: `files:write` ve `chat:write` ekleyin.
3. *Install to Workspace* ile kurun ve *Bot User OAuth Token*'ı (`xoxb-…`) kopyalayın.
4. Slack'te raporların gideceği kanalda `/invite @GoLoad` yazarak botu kanala ekleyin.
5. Kanal ID'si: kanal adına tıklayın → *About*; en altta `C…` ile başlar.
6. GoLoad'da **Settings → Notifications → New channel → Slack app + HTML report**; kanal ID'sini ve token'ı girin, sonra *Send test*.

Sık hatalar: `not_in_channel` (bot kanala davet edilmemiş), `invalid_auth` (token yanlış ya da iptal edilmiş), `missing_scope` (2. adımdaki yetkiler eksik; ekledikten sonra app'i yeniden kurun). Rapor üretilemezse mesaj dosyasız gider ve bunu belirtir.

- **Olaylar:** `run_finished` (passed, failed, stopped ya da error) ve `suite_finished`. Bir suite'in başlattığı run'lar, suite'in kendi `suite_finished` mesajına ek olarak `run_finished` da gönderir; suite başına tek mesaj istiyorsanız kanalı yalnızca `suite_finished`'a abone edin.
- **Yalnızca hatalar:** yalnızca durum `failed` ya da `error` olduğunda gönder. `stopped` bir run hata sayılmaz.
- **Bağlantılar:** Slack mesajlarına run, run report ve suite run bağlantısı eklemek için **Settings → General**'da public URL'yi girin ya da sunucuyu `-public-url https://goload.example.com` (`GOLOAD_PUBLIC_URL`) ile başlatın. Bu olmadan mesajlarda bağlantı olmaz.
- **URL ve token birer sırdır.** API ve arayüz yalnızca maskelenmiş hallerini gösterir (`https://hooks.slack.com/…a1b2`, `xoxb-…a1b2`), asla log'a yazılmazlar ve boş bırakılarak düzenlenen bir kanal saklanan değeri korur. `GOLOAD_SECRET_KEY` tanımlıysa veritabanında şifreli saklanırlar. `http://` yalnızca `localhost` / `127.0.0.1` için kabul edilir.
- Gönderim asenkrondur ve bir run'ı asla yavaşlatmaz: istek başına 10 sn timeout, ağ hatalarında ve 5xx yanıtlarında backoff ile iki tekrar, 4xx'te tekrar yok.

## Nasıl ölçer

- **Açık model (varsayılan).** Hedef saniyedeki iterasyon sayısıdır. Varış zamanları ramp'in integralinden gelir, bu yüzden kayma olmaz. `max_vus` iterasyon zaten uçuştayken yeni bir varış kuyruğa alınmaz, düşürülür ve sayılır.
- **Kapalı model.** Hedef, adımları döngüyle çalıştıran sanal kullanıcı sayısıdır.
- **Coordinated omission.** Bir iterasyonun ilk adımının gecikmesi gönderildiği andan değil, *planlanan* başlangıcından ölçülür.
- **Sanal kullanıcılar eş zamanlı başlamaz.** Kapalı modelde her sanal kullanıcının ilk isteği, testteki en uzun `think_time` süresine yayılan düzgün aralıklı bir gecikmeyle başlar. Gecikme olmazsa sabit bekleme süresi yüzünden sanal kullanıcılar kendiliğinden gruplaşır ve RPS, her bekleme periyodunda tepe-çukur şeklinde dalgalanır (ortalama doğru kalır, anlık değerler yanıltır). Bu davranıştan önce alınmış koşumların ilk saniyeleri, sonrakilerle birebir karşılaştırılamaz. Bekleme süresi olmayan testler etkilenmez. Bekleme süresini sabit (`think_time: 3s`) ya da rastgele bir aralık olarak (`think_time: 1s-5s`) verebilirsiniz; aralıkta adım her çalıştığında iki sınır arasında rastgele bir süre seçilir (Locust'taki `between(1, 5)` gibi) ve sanal kullanıcılar birbirinden daha da bağımsız ilerler.
- **RPS grafikleri iki çizgi gösterir:** ham saniyelik değer ve son 5 saniyenin ortalaması. Tek bir saniye iki istek dalgası ya da hiç istek içerebilir. "Tepe RPS" de tek bir saniyenin değil, en iyi 5 saniyelik ortalamanın değeridir (Locust da son 10 saniyenin ortalamasını gösterir).
- **Sanal kullanıcılar cookie tutar.** Kapalı model: tüm run boyunca sanal kullanıcı başına bir cookie kavanozu. Açık model: her iterasyon boş kavanozlu yeni bir ziyaretçi. `target.cookies: false` ile kapatılır. Bkz. **Cookie'ler ve yönlendirmeler**.
- **Yönlendirmeler takip edilir** (en fazla 10 adım). Bir adım tek istek sayılır: status'ü son yanıtınkidir ve gecikmesi tüm zinciri kapsar; yani her istekte yönlendirilen bir adım iki gidiş-dönüş ölçer. 3xx'in kendisini ölçmek için adımda (ya da target'ta) `follow_redirects: false` kullanın.
- **Yüzdelikler.** Her worker saniyede bir HDR histogram gönderir. Master bunları birleştirir; yüzdelikler asla ortalanmaz.
- **Hatalar.** Adım status üzerinde açıkça assertion yapmadıkça HTTP 400 ve üzeri (son yanıtın) hata sayılır.
- **Hata grupları.** Her hata adım, status ve *normalize edilmiş* mesajdan oluşan bir grupta sayılır (run başına en fazla 100 grup, sonra tek bir "other errors" grubu). Bir nedenin tek grup kalması için isteğe özgü kısımlar değiştirilir: UUID'ler `{uuid}`, uzun hex/base64 token'lar `{id}`, 4+ haneli sayılar `{n}` (`status 503` korunur), uzun süreler `{dur}`, zaman damgaları `{ts}`, URL yolundaki sayılar `{n}`, query değerleri `{v}` (anahtarlar korunur) ve `127.0.0.1:54321->…` içindeki geçici yerel port `{port}`. Her grup ilk ham mesajını örnek olarak tutar: arayüz bunu "Show example" altında gösterir ve kopyalar.
- **Öz kontrol.** Üretici CPU'su raporlanır. %80'e ulaşan bir run uyarı alır, çünkü gecikme o zaman hedeften değil üreticiden geliyor olabilir.

Bu repo'nun ortamında ölçülenler (yerel hedef):
- Tek düğüm 2000 rps hedefini 1998–2003 rps'te tuttu.
- Üç worker 600 it/s × 2 adımı 1189–1211 req/s'de tuttu; 36.000/36.000 istek.

## Güvenlik

Bkz. [docs/security.md](docs/security.md). Kısaca:
- `serve`, hedef allowlist'i olmadan başlamaz; allowlist'te olmayan hostlara yönlendirmeler takip edilmez.
- `GOLOAD_TOKEN` API'yi ve arayüzü korur.
- `GOLOAD_WORKER_TOKEN` worker portunu korur.
- İlk superadmin, kullanıcı tablosu boşsa `GOLOAD_ADMIN_EMAIL` (varsayılan `admin@goload.local`) ve `GOLOAD_ADMIN_PASSWORD` ile oluşturulur. Parola verilmezse rastgele bir parola üretilir ve stderr'e bir kez yazılır; yerleşik bir varsayılan parola yoktur.
- Kendi hesabını açma (self sign-up) varsayılan olarak kapalıdır; superadmin'ler kullanıcıları **Settings → Users** sayfasından ekler. `GOLOAD_REGISTER_DOMAINS=sirket.com,diger.sirket.com` yalnızca bu e-posta domainleri için açar, `*` herkes için (`make serve` yerel geliştirme için `*` kullanır).
- Kullanıcı girişleri, ayar değişiklikleri, kullanıcı ve token işlemleri audit log'a yazılır (**Settings → Activity**).
- **Settings → Data cleanup** içindeki tam sıfırlama varsayılan olarak kapalıdır; yalnızca `GOLOAD_ALLOW_RESET=1` (veya `serve -allow-reset`) ile açılır, `make serve` yerel geliştirme için açar.

### API token'ları ve audit

`serve -token` **master token**'dır: `admin` yetkisine sahiptir ve sizin ve diğer token'ları oluşturmanız içindir. CI işleri ve yapay zekâ ajanları için bunun yerine **yetkisi sınırlı bir API token'ı** oluşturun; böylece her biri ayrı ayrı sınırlanabilir ve iptal edilebilir (`serve -token` gerekir; auth kapalıyken `/api/tokens` 409 döndürür):

```
curl -X POST -H "Authorization: Bearer $MASTER" -H 'Content-Type: application/json' \
  https://goload.example.com/api/tokens -d '{"name":"kiro-user","scope":"run","expires_in_days":90}'
# {"token":{"id":"…","name":"kiro-user","scope":"run","prefix":"glt_AbCd",…},"secret":"glt_AbCd…"}
```

`secret` **bir kez** gösterilir; yalnızca SHA-256'sı ve ilk 8 karakteri (`prefix`, tanımak için) saklanır. Master token gibi kullanın (`Authorization: Bearer glt_…`, ya da `remote run` ve `mcp` için `GOLOAD_TOKEN`; SSE stream'i `?access_token=` de kabul eder). `expires_in_days` isteğe bağlıdır (0 = hiç, en fazla 365); süresi dolmuş token 401 ile reddedilir. `DELETE /api/tokens/{id}` ile iptal edin, hemen geçerli olur; `GET /api/tokens` token'ları `last_used_at` ile listeler, `GET /api/me` çağıranın kim olarak doğrulandığını söyler.

| Yetki | İzin verdikleri |
| --- | --- |
| `read` | her `GET`, ayrıca `POST /api/validate` ve `POST /api/schedules/preview` |
| `run` | `read` + test isteği, run başlatma ve durdurma, suite run başlatma ve durdurma, schedule run-now |
| `write` | `run` + diğer tüm değişiklikler: testler, dosyalar, run etiketleri ve silmeler, baseline'lar, suite'ler, schedule'lar, bildirim kanalları |
| `admin` | her şey, `/api/tokens` ve `/api/users` dahil (master token) |

Token'ın yetkisini aşan bir istek 403 ile cevaplanır (`this token has scope "read"; "run" is needed`). Run'lar ve suite run'lar onları kimin başlattığını `started_by` alanına yazar; API'de ve Slack/webhook bildirimlerinde görünür: `admin` (master token), `token:<name>`, zamanlanmış tetiklenmeler için `schedule:<schedule name>` (elle *run now* çağıranı kaydeder); auth kapalıyken ya da bu özellikten önceki run'larda boştur.

## Geliştirme

```bash
make test                                    # go test -race ./...
cd web && pnpm mock & pnpm dev               # arayüz, :8080'deki mock API'ye karşı
make proto                                   # gRPC kodunu yeniden üret (protoc gerekir)
scripts/compare-k6.sh http://target/health 200 60s   # k6'ya karşı doğruluk kontrolü
```

| Paket | Sorumluluk |
|---|---|
| `internal/scenario` | YAML ayrıştırma, varsayılanlar, doğrulama, `{{var}}` render |
| `internal/data` | CSV besleyici (sequential / random / unique) |
| `internal/engine` | Açık ve kapalı yük modelleri |
| `internal/protocol/httpx`, `wsx`, `executor` | HTTP ve WebSocket adımları, extract ve assert |
| `internal/metrics` | Shard'lı HDR toplayıcı, birleştirme, eşikler |
| `internal/runner` | Run yaşam döngüsü: yerel ya da dağıtık, kalıcılık, canlı yayın |
| `internal/cluster` | gRPC master ve worker, yük bölme, saniye bazında birleştirme |
| `internal/provision` | AWS spot worker açma ve kapatma |
| `internal/store` | SQLite (varsayılan), PostgreSQL, SQL Server ve bellek içi depolar, migration'lar |
| `internal/api` | REST API, SSE canlı stream, gömülü arayüz |
| `internal/allowlist` | Hedef allowlist'i |
| `web/` | React + TypeScript arayüz |

`run` çıkış kodları: `0` geçti, `1` eşik başarısız, `2` geçersiz senaryo ya da kullanım hatası, `3` run hatası.
