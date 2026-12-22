import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { App } from './App';
import { i18n } from './i18n/index.ts';
import './styles.css';

/**
 * Re-mounts the app when the language changes, so text computed outside
 * components (lib helpers, chart labels) is rebuilt in the new language.
 */
function LangRoot() {
  const [lang, setLang] = useState(i18n.language);
  useEffect(() => {
    const on = (l: string) => setLang(l);
    i18n.on('languageChanged', on);
    return () => i18n.off('languageChanged', on);
  }, []);
  return <App key={lang} />;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <LangRoot />
    </BrowserRouter>
  </StrictMode>,
);
