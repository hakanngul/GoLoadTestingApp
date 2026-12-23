import type en from '../en/nav.ts';
import type { Messages } from '../types.ts';

const nav: Messages<typeof en> = {
  menu: {
    dashboard: 'Dashboard',
    tests: 'Testler',
    suites: 'Test paketleri',
    runs: 'Koşumlar',
    schedules: 'Zamanlamalar',
    reports: 'Raporlar',
    reportsOverview: 'Genel bakış',
    capacity: 'Kapasite',
    runReport: 'Koşum raporu',
    settings: 'Ayarlar',
  },
  signOut: 'Çıkış yap',
  api: {
    connecting: 'bağlanıyor…',
    version: 'API {{version}}',
    reachable: 'API erişilebilir',
    unreachable: 'API erişilemiyor',
  },
  sidebar: {
    expand: 'Kenar çubuğunu genişlet',
    collapse: 'Kenar çubuğunu daralt',
    collapseLabel: 'Daralt',
    openNav: 'Menüyü aç',
  },
  readOnly: '<b>Salt okunur erişim.</b> Her şeyi görüntüleyebilirsiniz ama koşum başlatamaz veya bir şeyi değiştiremezsiniz.',
  notFound: {
    title: 'Sayfa bulunamadı',
    back: 'Testlere dön',
  },
  theme: {
    group: 'Renk teması',
    system: 'Sistem teması',
    light: 'Açık tema',
    dark: 'Koyu tema',
  },
};

export default nav;
