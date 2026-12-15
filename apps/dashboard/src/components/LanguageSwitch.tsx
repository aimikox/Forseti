import { Languages } from 'lucide-react';
import { LANGUAGES, lang, setLang, t } from '../i18n';

export function LanguageSwitch({ className = '' }: { className?: string }) {
  return (
    <div className={`lang-switch ${className}`} role="group" aria-label={t('Sprache')}>
      <Languages size={16} aria-hidden="true" className="lang-switch-icon" />
      {LANGUAGES.map((l) => (
        <button
          key={l.code}
          type="button"
          lang={l.code}
          className={`lang-switch-btn ${l.code === lang ? 'active' : ''}`}
          aria-pressed={l.code === lang}
          onClick={() => l.code !== lang && setLang(l.code)}
        >
          {l.label}
        </button>
      ))}
    </div>
  );
}
