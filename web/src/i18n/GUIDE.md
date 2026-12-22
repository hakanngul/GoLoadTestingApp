# UI translation guide (English / Turkish)

The UI ships in English and Turkish. The user picks the language with the
EN | TR switch (sidebar footer, sign-in page); it is kept in localStorage
(`goload.lang`). Default: the saved choice, else Turkish when the browser
language is Turkish, else English.

## How text is translated

- Library: i18next + react-i18next, set up in `src/i18n/index.ts`.
- Text lives in `src/locales/en/<namespace>.ts` (an object `as const`) and
  `src/locales/tr/<namespace>.ts` (typed `Messages<typeof en>`, so a missing
  or extra key is a compile error). Namespaces: `common`, `nav`,
  `dashboard`, `tests`, `suites`, `runs`, `reports`, `settings`, `auth`.
- Components: `const { t } = useTranslation('runs')` then `t('page.title')`;
  another namespace: `t('common:actions.save')`.
- Plain helpers in `src/lib/*.ts` and anything outside React:
  `import { t } from '../i18n/index.ts'` (keep the `.ts` extension; node
  tests import these files directly).
- Keys are type checked: `t('runs:nope')` does not compile.
- Interpolation: `'{{count}} runs'` with `t('x', { count })`. Plurals:
  `x_one` / `x_other` keys and a `count` option (Turkish also needs both).
- Text with markup inside (bold, a link, `<code>`): `<Trans>` from
  react-i18next with the `components` prop, e.g. en
  `'Open <a>Settings</a> to add one.'` and
  `<Trans t={t} i18nKey="x" components={{ a: <Link to="/settings" /> }} />`.
  Do not name a tag `link` (an HTML void element: its content is lost); use `a`, `b`, `code`.
  Do not split one sentence into several keys.
- Changing the language re-mounts the app (`LangRoot` in `main.tsx`), so a
  helper that returns text is enough; no subscription needed.
- Numbers, durations, percentages and dates: use `lib/format.ts`
  (`fmtInt`, `fmtNum`, `fmtMs`, `fmtPct`, `fmtSeconds`, `fmtDateTime`,
  `timeAgo`); they follow the language (decimal comma, `%2,1`, `tr-TR`
  dates). For a raw `toFixed` value shown to people use `localDecimal()`
  from `src/i18n/lang.ts`; for `toLocaleString` use `numberLocale()` /
  `dateLocale()`.
- Messages that come from the server in English (API errors and details,
  scenario validation, test-request hints, run warnings, run and error
  group texts): show them through `trServer(msg)` from
  `src/i18n/server.ts`. The Turkish table is `src/locales/tr/server.ts`.
  `errorText()` / `<ErrorAlert>` already do this.

## Rules

- English output must stay exactly as it was (default language; existing
  tests assert English strings).
- Do not translate: code, YAML keys and values, API field names, CLI
  commands, env vars, units (`ms`, `s`), metric names (`p50`, `p95`, `p99`,
  `RPS`, `VU`), `CSV`, `JSON`, `YAML`, `URL`, `HTTP`, product names
  (GoLoad, Slack, AWS, Kubernetes), user data (test names, labels).
- Turkish apostrophe: `’` (U+2019), e.g. `token’ı`, `GoLoad’un`.
- Turkish is written for Turkish engineers: short, plain, no literal
  word-by-word translation.

## Turkish glossary

| English | Turkish |
|---|---|
| run (noun) / runs | koşum / koşumlar |
| run (verb), Run button | çalıştır, Çalıştır |
| test | test |
| suite / test suite | test paketi |
| schedule / schedules | zamanlama / zamanlamalar |
| baseline (run) | referans koşum |
| report / run report | rapor / koşum raporu |
| dashboard | Dashboard |
| worker | worker |
| load / load test | yük / yük testi |
| virtual users (VUs) | sanal kullanıcı (VU) |
| throughput | throughput |
| latency | gecikme |
| requests | istek |
| error rate | hata oranı |
| threshold | eşik |
| regression | regresyon |
| steady state | kararlı durum |
| full run | tüm koşum |
| window (time range) | aralık |
| ramp-up / hold / ramp-down | artış / sabit / azalış |
| step | adım |
| scenario | senaryo |
| target | hedef |
| card / cards, Customize | kart / kartlar, Özelleştir |
| label / notes | etiket / notlar |
| pin / pinned | sabitle / sabitlenmiş |
| settings, appearance, general | Ayarlar, Görünüm, Genel |
| users, API tokens, notifications, activity | Kullanıcılar, API token’ları, Bildirimler, Etkinlik |
| superadmin / member | superadmin / üye |
| sign in / sign out | giriş yap / çıkış yap |
| passed / failed / stopped / error / running / queued | başarılı / başarısız / durduruldu / hata / çalışıyor / sırada |
| export / share / compare / re-run | dışa aktar / paylaş / karşılaştır / yeniden çalıştır |
