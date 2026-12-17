import type { TotpEnrollment } from '@forseti/shared';
import { Check, Copy, Download, KeyRound, ShieldCheck, Smartphone } from 'lucide-react';
import { type FormEvent, type ReactNode, useState } from 'react';
import { api } from '../api';
import { LanguageSwitch } from '../components/LanguageSwitch';
import { Button } from '../components/ui';
import { locale, t } from '../i18n';

export const PASSWORD_MIN = 12;

function AuthShell({
  title,
  subtitle,
  children,
  step,
  languageSwitch = false,
}: {
  title: string;
  subtitle?: ReactNode;
  children: ReactNode;
  step?: { current: number; total: number };
  languageSwitch?: boolean;
}) {
  return (
    <div className="login">
      {languageSwitch && <LanguageSwitch className="login-lang" />}
      <div className="login-card">
        <img src="/logo-192.png" alt="" className="login-logo" width={96} height={96} />
        {step && (
          <div className="steps-dots" role="img" aria-label={t('Schritt {current} von {total}', step)}>
            {Array.from({ length: step.total }, (_, i) => (
              <span key={i} className={i < step.current ? 'done' : ''} />
            ))}
          </div>
        )}
        <h1>{title}</h1>
        {subtitle && <p className="muted center">{subtitle}</p>}
        {children}
      </div>
    </div>
  );
}

function ErrorBox({ error }: { error: string | null }) {
  return error ? (
    <div className="alert alert-error" role="alert">
      {error}
    </div>
  ) : null;
}

function CodeInput({ value, onChange, backup }: { value: string; onChange(v: string): void; backup?: boolean }) {
  return (
    <input
      className="input code-input"
      inputMode={backup ? 'text' : 'numeric'}
      autoComplete="one-time-code"
      placeholder={backup ? 'xxxxx-xxxxx' : '123 456'}
      maxLength={backup ? 24 : 7}
      value={value}
      onChange={(e) => onChange(backup ? e.target.value : e.target.value.replace(/[^\d ]/g, ''))}
      autoFocus
      required
    />
  );
}

export function BackupCodes({ codes }: { codes: string[] }) {
  const [copied, setCopied] = useState(false);
  const text = codes.join('\n');
  const copy = async () => {
    await navigator.clipboard.writeText(text).catch(() => undefined);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };
  const download = () => {
    const blob = new Blob(
      [
        `${t('Forseti: Backup-Codes (je Code nur einmal nutzbar)')}\n${t('Erstellt: {date}', { date: new Date().toLocaleString(locale) })}\n\n${text}\n`,
      ],
      { type: 'text/plain' },
    );
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'forseti-backup-codes.txt';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return (
    <div className="backup-codes">
      <ol>
        {codes.map((c) => (
          <li key={c}>
            <code>{c}</code>
          </li>
        ))}
      </ol>
      <div className="row gap">
        <Button variant="secondary" small onClick={copy}>
          {copied ? <Check size={16} /> : <Copy size={16} />}
          {copied ? t('Kopiert') : t('Kopieren')}
        </Button>
        <Button variant="secondary" small onClick={download}>
          <Download size={16} />
          {t('Als Datei')}
        </Button>
      </div>
    </div>
  );
}

export function TotpSetup({ enrollment }: { enrollment: TotpEnrollment }) {
  const [showSecret, setShowSecret] = useState(false);
  return (
    <div className="totp-setup">
      <div className="qr">
        <img
          src={`data:image/svg+xml;utf8,${encodeURIComponent(enrollment.qrSvg)}`}
          alt={t('QR-Code für die Authenticator-App')}
          width={200}
          height={200}
        />
      </div>
      <ol className="steps small">
        <li>{t('Öffne eine Authenticator-App (z. B. Aegis, 2FAS, Google Authenticator, 1Password, Bitwarden).')}</li>
        <li>{t('Scanne den QR-Code.')}</li>
        <li>{t('Gib den 6-stelligen Code aus der App ein.')}</li>
      </ol>
      <button type="button" className="link-btn" onClick={() => setShowSecret(!showSecret)}>
        {showSecret ? t('Schlüssel ausblenden') : t('QR-Code geht nicht? Schlüssel manuell eingeben')}
      </button>
      {showSecret && <code className="secret">{enrollment.secret.replace(/(.{4})/g, '$1 ').trim()}</code>}
    </div>
  );
}

// Ersteinrichtung

export function SetupPage({ onDone }: { onDone(): void }) {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [setupCode, setSetupCode] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [password2, setPassword2] = useState('');
  const [enrollment, setEnrollment] = useState<TotpEnrollment | null>(null);
  const [code, setCode] = useState('');
  const [backupCodes, setBackupCodes] = useState<string[]>([]);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const submitAccount = (e: FormEvent) => {
    e.preventDefault();
    if (password !== password2) return setError(t('Die Passwörter stimmen nicht überein.'));
    if (password.length < PASSWORD_MIN) return setError(t('Das Passwort muss mindestens {n} Zeichen lang sein.', { n: PASSWORD_MIN }));
    void run(async () => {
      setEnrollment(await api.post<TotpEnrollment>('/auth/setup/start', { setupCode, username, password }));
      setStep(2);
    });
  };

  const submitCode = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const res = await api.post<{ backupCodes: string[] }>('/auth/setup/finish', { code });
      setPassword('');
      setPassword2('');
      setBackupCodes(res.backupCodes);
      setStep(3);
    });
  };

  if (step === 1) {
    return (
      <AuthShell
        title={t('Willkommen!')}
        subtitle={t('Lege dein Admin-Konto für das Dashboard an.')}
        step={{ current: 1, total: 3 }}
        languageSwitch
      >
        <form className="stack" onSubmit={submitAccount}>
          <label className="field">
            <span className="field-label">{t('Einrichtungscode')}</span>
            <input
              className="input mono"
              value={setupCode}
              onChange={(e) => setSetupCode(e.target.value.toUpperCase())}
              placeholder="XXXX-XXXX-XXXX"
              autoFocus
              required
            />
            <span className="field-hint">
              {t('Steht im Log des Containers:')} <code>docker compose logs bot</code>
            </span>
          </label>
          <label className="field">
            <span className="field-label">{t('Benutzername')}</span>
            <input
              className="input"
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              minLength={3}
              maxLength={32}
              pattern="[a-zA-Z0-9._\-]+"
              required
            />
          </label>
          <label className="field">
            <span className="field-label">{t('Passwort')}</span>
            <input
              className="input"
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              minLength={PASSWORD_MIN}
              required
            />
            <PasswordMeter value={password} />
          </label>
          <label className="field">
            <span className="field-label">{t('Passwort wiederholen')}</span>
            <input
              className="input"
              type="password"
              autoComplete="new-password"
              value={password2}
              onChange={(e) => setPassword2(e.target.value)}
              required
            />
          </label>
          <ErrorBox error={error} />
          <Button type="submit" loading={busy}>
            {t('Weiter')}
          </Button>
        </form>
      </AuthShell>
    );
  }

  if (step === 2 && enrollment) {
    return (
      <AuthShell
        title={t('Zwei-Faktor-Anmeldung')}
        subtitle={t('2FA ist Pflicht und schützt das Dashboard, selbst wenn dein Passwort bekannt wird.')}
        step={{ current: 2, total: 3 }}
      >
        <form className="stack" onSubmit={submitCode}>
          <TotpSetup enrollment={enrollment} />
          {/* biome-ignore lint/a11y/noLabelWithoutControl: CodeInput rendert das Eingabefeld */}
          <label className="field">
            <span className="field-label">{t('Code aus der App')}</span>
            <CodeInput value={code} onChange={setCode} />
          </label>
          <ErrorBox error={error} />
          <Button type="submit" loading={busy}>
            <ShieldCheck size={18} />
            {t('2FA aktivieren')}
          </Button>
        </form>
      </AuthShell>
    );
  }

  return (
    <AuthShell
      title={t('Backup-Codes sichern')}
      subtitle={t('Falls du dein Handy verlierst, kommst du mit diesen Codes noch rein. Jeder Code funktioniert nur einmal.')}
      step={{ current: 3, total: 3 }}
    >
      <div className="stack">
        <BackupCodes codes={backupCodes} />
        <label className="check-row">
          <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />
          {t('Ich habe die Codes an einem sicheren Ort gespeichert.')}
        </label>
        <Button disabled={!saved} onClick={onDone}>
          {t('Zum Dashboard')}
        </Button>
      </div>
    </AuthShell>
  );
}

function PasswordMeter({ value }: { value: string }) {
  let score = 0;
  if (value.length >= PASSWORD_MIN) score++;
  if (value.length >= 16) score++;
  if (/[a-z]/.test(value) && /[A-Z]/.test(value)) score++;
  if (/\d/.test(value)) score++;
  if (/[^a-zA-Z0-9]/.test(value)) score++;
  const labels = [t('Zu kurz'), t('Schwach'), t('Okay'), t('Gut'), t('Stark'), t('Sehr stark')];
  const level = value.length < PASSWORD_MIN ? 0 : score;
  return (
    <div className="pw-meter" data-level={level}>
      <div className="pw-bar">
        <span style={{ width: `${(level / 5) * 100}%` }} />
      </div>
      <span className="field-hint">{value ? labels[level] : t('Mindestens {n} Zeichen', { n: PASSWORD_MIN })}</span>
    </div>
  );
}

// Anmeldung

export function LoginPage({ onLogin }: { onLogin(info: { usedBackupCode: boolean; backupCodesLeft: number }): void }) {
  const [step, setStep] = useState<1 | 2>(1);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [useBackup, setUseBackup] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (step === 1) {
        await api.post('/auth/login', { username, password });
        setPassword('');
        setStep(2);
      } else {
        const res = await api.post<{ usedBackupCode: boolean; backupCodesLeft: number }>('/auth/2fa', { code });
        onLogin(res);
      }
    } catch (err) {
      const msg = (err as Error).message;
      setError(msg);
      if (step === 2 && /abgelaufen/i.test(msg)) {
        setStep(1);
        setCode('');
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthShell
      title={t('Forseti')}
      subtitle={
        step === 1
          ? t('Admin-Dashboard')
          : useBackup
            ? t('Gib einen deiner Backup-Codes ein.')
            : t('Gib den Code aus deiner Authenticator-App ein.')
      }
      languageSwitch={step === 1}
    >
      <form className="stack" onSubmit={submit}>
        {step === 1 ? (
          <>
            <label className="field">
              <span className="field-label">{t('Benutzername')}</span>
              <input
                className="input"
                autoComplete="username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                autoFocus
                required
              />
            </label>
            <label className="field">
              <span className="field-label">{t('Passwort')}</span>
              <input
                className="input"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
            </label>
          </>
        ) : (
          <>
            <div className="auth-factor">{useBackup ? <KeyRound size={28} /> : <Smartphone size={28} />}</div>
            {/* biome-ignore lint/a11y/noLabelWithoutControl: CodeInput rendert das Eingabefeld */}
            <label className="field">
              <span className="field-label">{useBackup ? t('Backup-Code') : t('Bestätigungscode')}</span>
              <CodeInput key={String(useBackup)} value={code} onChange={setCode} backup={useBackup} />
            </label>
            <button
              type="button"
              className="link-btn"
              onClick={() => {
                setUseBackup(!useBackup);
                setCode('');
                setError(null);
              }}
            >
              {useBackup ? t('Doch die Authenticator-App verwenden') : t('Kein Zugriff auf die App? Backup-Code verwenden')}
            </button>
          </>
        )}
        <ErrorBox error={error} />
        <Button type="submit" loading={busy}>
          {step === 1 ? t('Weiter') : t('Anmelden')}
        </Button>
      </form>
    </AuthShell>
  );
}
