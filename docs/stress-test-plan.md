# Sınır testi (breakpoint) planı

Amaç: bir API'nin ya da sayfanın **ne zaman çöktüğünü** bulmak. Sabit "10 VU" yerine
yük, verilen süre penceresi (ör. 5 dk, 10 dk) içinde doğrusal artar. Sistem
bozulunca koşum kendiliğinden durur ve rapor kırılma noktasını yazar.

Durum: uygulandı (2026-12-01): API, runner, dedektör ve arayüz hazır; MCP ve CLI sonraya kaldı. Karar sahibi: owner; aşağıdaki
varsayılanlar önerilerdi ve onaylandı (madde 3'e bakın).

## Kararlar

| # | Konu | Karar |
|---|---|---|
| 1 | "Çöktü" tanımı | Art arda **10 sn** boyunca şunlardan biri: hata oranı >= %5; p95 >= max(ısınma p95 x 5, 200 ms); hiç yanıt gelmiyor (stalled); open modelde iterasyon düşüyor (`dropped`). Hepsi diyalogda değiştirilebilir. |
| 2 | Birim | Testin modeline göre: kapalı model = VU, açık model = it/s. Yeni model yok. |
| 3 | Test eşikleri | Bu modda koşumu fail etmez, yalnızca raporlanır. Kırılma beklenen sonuçtur. Koşum `passed` biter, sonuç kartı kırılma noktasını gösterir. Elle durdurulursa `stopped`. |
| 4 | Güvenlik tavanı | Tavan (maks VU / it/s) zorunlu, varsayılan 200. Süre penceresi 1 dk - 2 saat. |
| 5 | Üretici sınırı | Kırılma anında üretici CPU >= %80 ise sonuç "üretici doydu" olur ve API'ye yazılmaz. |
| 6 | Kapsam | Yalnızca tek test koşumu (API + arayüz). Zamanlama ve test paketlerinde reddedilir. |

## Tasarım

Yük şekli yeni bir motor özelliği gerektirmez: mevcut aşamalar doğrusal artıyor.
Mod "stress" olunca `ApplyLoad` şu aşamaları üretir: 1 sn `from` seviyesi, sonra
pencere süresi boyunca `tavan`'a doğrusal artış.

Kırılma tespiti saniyelik metrik noktasında yapılır. Hem yerel hem worker'lı
koşum `Manager.emit` fonksiyonunu paylaştığı için tek yerde çalışır.

```
LoadOverride{mode: stress, users|rate: tavan, from, window_ms, stress: {...}}
   -> API (CheckRunLoad + ApplyLoad)    : yük aşamaları
   -> Manager.Start                     : dedektör kurulur (activeRun.stress)
   -> Manager.emit (her saniye)         : dedektör.Observe(nokta)
         kırılma -> activeRun.stressStop (run "passed" biter, durdurma Stop sayılmaz)
   -> finalRun                          : Summary.Breakpoint yazılır
```

### Kırılma sonucu (`model.Breakpoint`)

`Summary` JSON'una isteğe bağlı alan olarak eklenir (veritabanı migration'ı yok;
üç store da `summary` sütununu JSON olarak saklıyor).

| Alan | Anlamı |
|---|---|
| `verdict` | `broke` kırıldı, `not_reached` tavana kadar kırılmadı, `generator_limited` üretici doydu, `stopped` elle durduruldu |
| `reason` | `errors`, `latency`, `stalled`, `dropped` |
| `at_s` | Bozulmanın başladığı saniye |
| `level` / `unit` | Son sağlıklı saniyedeki VU ya da it/s |
| `rps`, `p95_ms` | Son sağlıklı saniyedeki değerler |
| `peak_rps` | Sağlıklı saniyeler içindeki en yüksek RPS |
| `baseline_p95_ms` | Isınma p95'i |
| `error_rate`, `breach_p95_ms` | Kırılma anındaki değerler |
| `generator_cpu` | Kırılma anındaki üretici CPU |
| `ceiling`, `message` | Tavan ve insan okur özet |

### Dedektör kuralları (`internal/stress`)

- Isınma (varsayılan 30 sn): p95 değerlerinin medyanı taban çizgisi olur.
  Isınma bitmeden kırılma ilan edilmez.
- Bir saniye "sağlıksız": isteği olan saniyede hata oranı eşiği aşıyor ya da p95
  eşiği aşıyor; ya da ısınmadan sonra hedef > 0 iken hiç yanıt yok (stalled);
  ya da `dropped > 0`.
- `sustain` (varsayılan 10) ardışık sağlıksız saniye = kırılma. Kırılma noktası,
  bu serinin **ilk saniyesinden bir önceki** sağlıklı saniyedir.
- Sağlıklı bir saniye seriyi sıfırlar.

## İşler

| Adım | Dosya | Çıktı |
|---|---|---|
| 1 | `internal/model/model.go` | `LoadStress`, `LoadOverride` alanları, `StressSpec`, `Breakpoint`, `Summary.Breakpoint` |
| 2 | `internal/stress/` | Dedektör + birim testleri |
| 3 | `internal/scheduler/override.go` | stress doğrulama, `ApplyLoad` aşamaları, `CheckRunLoad`; zamanlama ve suite'te reddetme |
| 4 | `internal/runner/` | `activeRun.stress`, `emit` kancası, `finalRun` (durum, eşikler, sonuç) |
| 5 | `internal/api/runs.go` | `CheckRunLoad` kullanımı |
| 6 | Entegrasyon testi | Yük arttıkça bozulan yerel sahte sunucuya karşı gerçek koşum |
| 7 | `web/` | Diyalogta 4. sekme "Sınır testi", koşum sayfasında sonuç kartı, TR/EN metin, testler |
| 8 | Dokümantasyon | README bölümü, bu plan |

Sonraya bırakılanlar: MCP `start_run` parametresi, `goloadtest remote run` bayrağı,
raporlarda ve karşılaştırmada kırılma noktası trendi, zamanlanmış sınır testi.

## Doğrulama

- Dedektör: sentetik saniyelik noktalarla tablo testi (hata, gecikme, stalled,
  tek seferlik sıçrama, ısınma, üretici CPU).
- Koşum: `httptest` sunucusu eşzamanlı istek 15'i geçince 503 verir ve
  yavaşlar. Beklenen: sonuç `broke`, seviye 15 civarı, koşum `passed`, pencere
  dolmadan biter.
- Arayüz: `tsc`, `npm test`, `npm run build`.
- Stage'e sınır testi koşulmaz; gerçek sistemde ilk deneme kullanıcı kararıyla.

## Doğrulanan sonuçlar

- `go test ./...` geçti; stress kodu için `-race` ile de geçti.
- Dedektör: 14 birim testi. Koşum: hedef 15'ten fazla eşzamanlı isteğe 503 veriyor;
  üç ardışık koşumda kırılma 14, 17 ve 17 VU olarak bulundu, koşum pencere dolmadan
  `passed` bitti.
- Tarayıcı (headless Chromium, yerel bozulan hedef): diyalogdaki 4. sekme, form,
  başlatma ve koşum sayfasındaki "Kırılma noktası" kartı çalıştı; hedefin gerçek sınırı
  15 iken sonuç ≈16 VU, koşum 61 sn'lik pencerenin 19. saniyesinde bitti.
- Stage'e karşı sınır testi çalıştırılmadı.

## Riskler

- Üretici CPU'su kırılma noktasını kendisi belirleyebilir (madde 5).
- Login uç noktalarında IP bazlı captcha sınırı ölçülür, API değil.
- Paylaşılan stage ortamına yük biner; tavan ve süre bilinçli seçilmeli.
