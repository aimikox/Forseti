import type { AccountInfo, SecurityStatus, TotpEnrollment } from '@forseti/shared';
import { KeyRound, LogOut, MonitorSmartphone, ShieldCheck, Smartphone } from 'lucide-react';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import { LanguageSwitch } from '../components/LanguageSwitch';
import { useToast } from '../components/Toast';
import { Badge, Button, Card, Field, formatDate, Grid, Loading, Modal, PageHeader } from '../components/ui';
import { t } from '../i18n';
import { BackupCodes, PASSWORD_MIN, TotpSetup } from './Auth';

export function AccountPage() {
  const toast = useToast();
  const [account, setAccount] = useState<AccountInfo | null>(null);
  const [security, setSecurity] = useState<SecurityStatus | null>(null);
  const [dialog, setDialog] = useState<'password' | 'codes' | 'totp' | null>(null);

  const load = useCallback(async () => {
    const [a, s] = await Promise.all([api.get<AccountInfo>('/account'), api.get<SecurityStatus>('/security')]);
    setAccount(a);
    setSecurity(s);
  }, []);

  useEffect(() => {
    load().catch((err) => toast.error((err as Error).message));
  }, [load, toast]);

  const logoutAll = async () => {
    try {
      await api.post('/account/logout-all');
      toast.success(t('Alle anderen Sitzungen wurden beendet.'));
      await load();
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  if (!account || !security) return <Loading />;

  return (
    <>
      <PageHeader title={t('Konto & Sicherheit')} icon={KeyRound} description={t('Zugang zum Dashboard verwalten.')} />
      <Grid cols={2}>
        <Card title={t('Admin-Konto')}>
          <div className="kv">
            <span className="muted">{t('Benutzername')}</span>
            <strong>{account.username}</strong>
            <span className="muted">{t('Angelegt')}</span>
            <span>{formatDate(account.createdAt)}</span>
            <span className="muted">{t('Aktive Sitzungen')}</span>
            <span>{account.activeSessions}</span>
            <span className="muted">{t('Sprache')}</span>
            <LanguageSwitch />
          </div>
          <div className="row gap wrap mt">
            <Button variant="secondary" onClick={() => setDialog('password')}>
              <KeyRound size={16} /> {t('Passwort ändern')}
            </Button>
            <Button variant="ghost" onClick={logoutAll}>
              <LogOut size={16} /> {t('Andere Sitzungen abmelden')}
            </Button>
          </div>
        </Card>

        <Card title={t('Zwei-Faktor-Anmeldung')} actions={<Badge tone="success">{t('Aktiv')}</Badge>}>
          <div className="kv">
            <span className="muted">{t('Methode')}</span>
            <span>{t('Authenticator-App (TOTP)')}</span>
            <span className="muted">{t('Backup-Codes übrig')}</span>
            <span>
              {t('{n} von 10', { n: account.backupCodesLeft })}{' '}
              {account.backupCodesLeft <= 3 && <Badge tone="warning">{t('Bald neue erzeugen')}</Badge>}
            </span>
          </div>
          <div className="row gap wrap mt">
            <Button variant="secondary" onClick={() => setDialog('codes')}>
              <ShieldCheck size={16} /> {t('Neue Backup-Codes')}
            </Button>
            <Button variant="ghost" onClick={() => setDialog('totp')}>
              <Smartphone size={16} /> {t('Neues Gerät einrichten')}
            </Button>
          </div>
        </Card>

        <Card title={t('Verbindung')} description={t('Empfehlungen für den Betrieb hinter einem Reverse-Proxy.')}>
          <ul className="checklist">
            <CheckItem
              ok={security.cookieSecure}
              label={t('HTTPS-Cookies (COOKIE_SECURE=true)')}
              hint={t('Setzen, sobald das Dashboard über HTTPS läuft.')}
            />
            <CheckItem ok label={t('2FA für alle Anmeldungen')} />
            <CheckItem
              ok={security.backupCodesLeft > 3}
              label={t('Genug Backup-Codes')}
              hint={t('Erzeuge neue, wenn nur noch wenige übrig sind.')}
            />
            <CheckItem ok label={t('Sitzungen nur als Hash gespeichert')} />
          </ul>
        </Card>

        <Card title={t('Notfall')} description={t('Passwort, Gerät und Backup-Codes verloren?')}>
          <p className="small">
            {t(
              'Auf dem Server ausführen, danach Bot neu starten und die Einrichtung erneut durchlaufen. Einstellungen und Level bleiben erhalten.',
            )}
          </p>
          <pre className="code-block">docker compose exec bot node apps/bot/scripts/reset-admin.mjs --yes</pre>
        </Card>
      </Grid>

      {dialog === 'password' && <PasswordDialog onClose={() => setDialog(null)} onDone={load} />}
      {dialog === 'codes' && <BackupCodesDialog onClose={() => setDialog(null)} onDone={load} />}
      {dialog === 'totp' && <TotpDialog onClose={() => setDialog(null)} />}
    </>
  );
}

function CheckItem({ ok, label, hint }: { ok: boolean; label: string; hint?: string }) {
  return (
    <li className={ok ? 'ok' : 'warn'}>
      <span className="check-icon">{ok ? <ShieldCheck size={16} /> : <MonitorSmartphone size={16} />}</span>
      <div>
        <strong>{label}</strong>
        {!ok && hint && <div className="muted small">{hint}</div>}
      </div>
    </li>
  );
}

function useSubmit() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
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
  return { busy, error, run, setError };
}

function PasswordDialog({ onClose, onDone }: { onClose(): void; onDone(): void }) {
  const toast = useToast();
  const { busy, error, run, setError } = useSubmit();
  const [currentPassword, setCurrent] = useState('');
  const [newPassword, setNew] = useState('');
  const [repeat, setRepeat] = useState('');
  const [code, setCode] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (newPassword !== repeat) return setError(t('Die neuen Passwörter stimmen nicht überein.'));
    void run(async () => {
      await api.post('/account/password', { currentPassword, newPassword, code });
      toast.success(t('Passwort geändert. Alle anderen Sitzungen wurden abgemeldet.'));
      onDone();
      onClose();
    });
  };
  return (
    <Modal title={t('Passwort ändern')} onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <Field label={t('Aktuelles Passwort')}>
          <input
            className="input"
            type="password"
            autoComplete="current-password"
            value={currentPassword}
            onChange={(e) => setCurrent(e.target.value)}
            required
          />
        </Field>
        <Field label={t('Neues Passwort')} hint={t('Mindestens {n} Zeichen.', { n: PASSWORD_MIN })}>
          <input
            className="input"
            type="password"
            autoComplete="new-password"
            minLength={PASSWORD_MIN}
            value={newPassword}
            onChange={(e) => setNew(e.target.value)}
            required
          />
        </Field>
        <Field label={t('Neues Passwort wiederholen')}>
          <input
            className="input"
            type="password"
            autoComplete="new-password"
            value={repeat}
            onChange={(e) => setRepeat(e.target.value)}
            required
          />
        </Field>
        <Field label={t('2FA-Code oder Backup-Code')}>
          <input
            className="input code-input"
            autoComplete="one-time-code"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            required
          />
        </Field>
        {error && <div className="alert alert-error">{error}</div>}
        <div className="row gap end">
          <Button variant="ghost" onClick={onClose}>
            {t('Abbrechen')}
          </Button>
          <Button type="submit" loading={busy}>
            {t('Speichern')}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function BackupCodesDialog({ onClose, onDone }: { onClose(): void; onDone(): void }) {
  const { busy, error, run } = useSubmit();
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const res = await api.post<{ backupCodes: string[] }>('/account/backup-codes', { code });
      setCodes(res.backupCodes);
      onDone();
    });
  };
  return (
    <Modal title={t('Neue Backup-Codes')} onClose={onClose}>
      {codes ? (
        <div className="stack">
          <p className="small">{t('Die alten Codes sind ab sofort ungültig. Speichere die neuen sicher ab.')}</p>
          <BackupCodes codes={codes} />
          <div className="row end">
            <Button onClick={onClose}>{t('Fertig')}</Button>
          </div>
        </div>
      ) : (
        <form className="stack" onSubmit={submit}>
          <p className="small">{t('Erzeugt 10 neue Codes und macht alle bisherigen ungültig.')}</p>
          <Field label={t('Aktueller 2FA-Code')}>
            <input
              className="input code-input"
              autoComplete="one-time-code"
              inputMode="numeric"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              required
            />
          </Field>
          {error && <div className="alert alert-error">{error}</div>}
          <div className="row gap end">
            <Button variant="ghost" onClick={onClose}>
              {t('Abbrechen')}
            </Button>
            <Button type="submit" loading={busy}>
              {t('Erzeugen')}
            </Button>
          </div>
        </form>
      )}
    </Modal>
  );
}

function TotpDialog({ onClose }: { onClose(): void }) {
  const toast = useToast();
  const { busy, error, run } = useSubmit();
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [enrollment, setEnrollment] = useState<TotpEnrollment | null>(null);
  const [newCode, setNewCode] = useState('');

  const start = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      setEnrollment(await api.post<TotpEnrollment>('/account/totp/start', { password, code }));
      setPassword('');
    });
  };
  const finish = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await api.post('/account/totp/finish', { code: newCode });
      toast.success(t('Neues 2FA-Gerät eingerichtet. Das alte funktioniert nicht mehr.'));
      onClose();
    });
  };

  return (
    <Modal title={t('Neues 2FA-Gerät')} onClose={onClose}>
      {!enrollment ? (
        <form className="stack" onSubmit={start}>
          <p className="small">{t('Zur Sicherheit: Passwort und ein Code vom bisherigen Gerät (oder ein Backup-Code).')}</p>
          <Field label={t('Passwort')}>
            <input
              className="input"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </Field>
          <Field label={t('Aktueller 2FA-Code oder Backup-Code')}>
            <input
              className="input code-input"
              autoComplete="one-time-code"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              required
            />
          </Field>
          {error && <div className="alert alert-error">{error}</div>}
          <div className="row gap end">
            <Button variant="ghost" onClick={onClose}>
              {t('Abbrechen')}
            </Button>
            <Button type="submit" loading={busy}>
              {t('Weiter')}
            </Button>
          </div>
        </form>
      ) : (
        <form className="stack" onSubmit={finish}>
          <TotpSetup enrollment={enrollment} />
          <Field label={t('Code aus der neuen App')}>
            <input
              className="input code-input"
              autoComplete="one-time-code"
              inputMode="numeric"
              value={newCode}
              onChange={(e) => setNewCode(e.target.value)}
              required
              autoFocus
            />
          </Field>
          {error && <div className="alert alert-error">{error}</div>}
          <div className="row gap end">
            <Button type="submit" loading={busy}>
              {t('Aktivieren')}
            </Button>
          </div>
        </form>
      )}
    </Modal>
  );
}
