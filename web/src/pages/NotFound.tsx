import { Link } from 'react-router-dom';
import { t } from '../i18n/index.ts';

export function NotFound() {
  return (
    <div className="empty" style={{ paddingTop: 80 }}>
      <strong>{t('nav:notFound.title')}</strong>
      <Link to="/tests">{t('nav:notFound.back')}</Link>
    </div>
  );
}
