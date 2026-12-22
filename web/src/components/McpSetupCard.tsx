import { useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { claudeCodeCommand, mcpJsonConfig, mcpUrl, TOKEN_EXPORT_LINE } from '../lib/mcpConfig';
import { copyText } from './TokenDialog';
import { Icon } from './ui';

type Client = 'kiro' | 'cursor' | 'claude';
const CLIENTS: Client[] = ['kiro', 'cursor', 'claude'];

/** How to connect an AI agent (Kiro, Cursor, Claude Code) to this server's /mcp with an API token. */
export function McpSetupCard() {
  const { t } = useTranslation('settings');
  const origin = window.location.origin;
  const [client, setClient] = useState<Client>('kiro');
  const [copied, setCopied] = useState('');

  const snippet = client === 'claude' ? claudeCodeCommand(origin) : mcpJsonConfig(origin);
  const copy = async (id: string, text: string) => {
    if (await copyText(text)) {
      setCopied(id);
      window.setTimeout(() => setCopied((c) => (c === id ? '' : c)), 1500);
    }
  };

  return (
    <div className="card mcp-setup" style={{ marginTop: 16 }}>
      <div className="card-head">
        <h2>
          <Icon name="key" size={14} /> {t('tokens.mcp.title')}
        </h2>
      </div>
      <div style={{ padding: '12px 16px' }}>
        <p className="hint" style={{ marginTop: 0 }}>
          <Trans t={t} i18nKey="tokens.mcp.intro" values={{ url: mcpUrl(origin) }} components={{ code: <code /> }} />
        </p>
        <ol className="mcp-steps">
          <li>
            <Trans t={t} i18nKey="tokens.mcp.step1" components={{ b: <b /> }} />
          </li>
          <li>
            <Trans t={t} i18nKey="tokens.mcp.step2" components={{ code: <code /> }} />
            <div className="mcp-snippet">
              <pre className="code">{TOKEN_EXPORT_LINE}</pre>
              <button
                className="btn sm ghost"
                onClick={() => copy('export', TOKEN_EXPORT_LINE)}
                aria-label={t('tokens.mcp.copyExportAria')}
              >
                <Icon name={copied === 'export' ? 'check' : 'copy'} size={12} /> {copied === 'export' ? t('tokens.mcp.copied') : t('tokens.mcp.copy')}
              </button>
            </div>
          </li>
          <li>
            {t('tokens.mcp.step3')}
            <div className="tabs" role="tablist" aria-label={t('tokens.mcp.clientLabel')} style={{ margin: '8px 0' }}>
              {CLIENTS.map((c) => (
                <button key={c} role="tab" aria-selected={client === c} className={client === c ? 'on' : ''} onClick={() => setClient(c)}>
                  {t(`tokens.mcp.clients.${c}`)}
                </button>
              ))}
            </div>
            <p className="hint" style={{ margin: '0 0 6px' }}>
              <Trans t={t} i18nKey={`tokens.mcp.where.${client}`} components={{ code: <code /> }} />
            </p>
            <div className="mcp-snippet">
              <pre className="code" aria-label={t('tokens.mcp.snippetAria')}>
                {snippet}
              </pre>
              <button className="btn sm ghost" onClick={() => copy('snippet', snippet)} aria-label={t('tokens.mcp.copySnippetAria')}>
                <Icon name={copied === 'snippet' ? 'check' : 'copy'} size={12} /> {copied === 'snippet' ? t('tokens.mcp.copied') : t('tokens.mcp.copy')}
              </button>
            </div>
          </li>
          <li>{t('tokens.mcp.step4')}</li>
        </ol>
        <p className="hint" style={{ marginBottom: 0 }}>
          <Trans t={t} i18nKey="tokens.mcp.notes" components={{ b: <b />, code: <code /> }} />
        </p>
      </div>
    </div>
  );
}
