import { type GuardGlobalConfig, type GuardHashPage, type GuardStatus, type GuildSummary, normalizeTag, USER_ID_RE } from '@forseti/shared';
import { BellRing, Cpu, Fingerprint, type LucideIcon, RefreshCw, ScanEye, Siren, Trash2, Upload } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { ChannelMultiSelect, ChannelSelect, UserListInput } from '../components/pickers';
import { useToast } from '../components/Toast';
import {
  Badge,
  Button,
  Card,
  Confirm,
  Field,
  formatDate,
  formatNumber,
  Grid,
  Modal,
  NumberInput,
  PageHeader,
  SaveBar,
  TagInput,
  TextArea,
  TextInput,
  Toggle,
} from '../components/ui';
import { useGuild, useSection } from '../context';
import { t, tServer } from '../i18n';

const mb = (bytes: number) => Math.round(bytes / 1_000_000);

export function GuardPage() {
  const { draft, update, dirty, saving, save, reset } = useSection('guard');
  const { settings } = useGuild();
  const toast = useToast();
  const [status, setStatus] = useState<GuardStatus | null>(null);
  const [unknownTags, setUnknownTags] = useState<string[]>([]);

  const load = useCallback(() => {
    api
      .get<GuardStatus>('/guard')
      .then(setStatus)
      .catch((e: Error) => toast.error(e.message));
  }, [toast]);

  const busy = status?.model.state === 'downloading' || status?.model.state === 'loading';
  useEffect(() => {
    load();
    const timer = setInterval(load, busy ? 2000 : 15_000);
    return () => clearInterval(timer);
  }, [load, busy]);

  const savedEnabled = settings?.guard.enabled;
  // biome-ignore lint/correctness/useExhaustiveDependencies: nach dem Speichern (savedEnabled) den Status neu laden
  useEffect(() => {
    load();
  }, [savedEnabled, load]);

  const tagsKey = draft?.flagTags.join(',') ?? '';
  const modelReady = status?.model.state === 'ready';
  useEffect(() => {
    if (!modelReady || !tagsKey) {
      setUnknownTags([]);
      return;
    }
    const timer = setTimeout(() => {
      api
        .post<{ unknown: string[] }>('/guard/check-tags', { tags: tagsKey.split(',') })
        .then((r) => setUnknownTags(r.unknown))
        .catch(() => setUnknownTags([]));
    }, 400);
    return () => clearTimeout(timer);
  }, [tagsKey, modelReady]);

  if (!draft) return null;
  const modChannelFallback = settings?.general.logChannelId ?? null;
  const nobodyInformed = status !== null && status.alert.state !== 'ok' && !draft.modChannelId && !modChannelFallback;

  return (
    <>
      <PageHeader
        title={t('Bild-Scanner')}
        description={t(
          'Prüft jedes Bild mit dem WD-Tagger. Bei einem Treffer pingt der Bot die Server-Admins im festen Alarm-Raum und löscht die Nachricht.',
        )}
        icon={ScanEye}
        actions={
          <Toggle checked={draft.enabled} onChange={(enabled) => update({ enabled })} label={draft.enabled ? t('Aktiv') : t('Inaktiv')} />
        }
      />

      {status && <StatusTiles status={status} />}

      {draft.enabled && nobodyInformed && (
        <div className="alert alert-error">
          {t(
            'Der Alarm-Raum ist nicht bereit und es gibt auch keinen Mod- oder Log-Raum. Treffer werden dann zwar gelöscht, aber niemand wird informiert.',
          )}
        </div>
      )}

      {status && <AlertCard status={status} onStatus={setStatus} />}

      <Card title={t('Treffer & Reaktion')} description={t('Gilt für alle Spaces. Wann ein Bild als Treffer zählt und was dann passiert.')}>
        <Grid>
          <Field
            label={t('Zusätzlicher Mod-Raum (optional)')}
            hint={t(
              'Bekommt jede Meldung zusätzlich zum Alarm-Raum. Ist der Alarm-Raum nicht erreichbar, springt dieser Raum ein, sonst der Log-Raum.',
            )}
          >
            <ChannelSelect value={draft.modChannelId} onChange={(modChannelId) => update({ modChannelId })} />
          </Field>
          <Field label={t('Im Mod-Raum anpingen')} hint={t('Matrix-IDs, die im zusätzlichen Mod-Raum erwähnt werden.')}>
            <UserListInput values={draft.pingUserIds} onChange={(pingUserIds) => update({ pingUserIds })} max={20} />
          </Field>
          <Field
            label={t('Flag-Tags')}
            hint={
              unknownTags.length ? (
                <span className="text-danger">{t('Diese Tags kennt das Modell nicht: {tags}', { tags: unknownTags.join(', ') })}</span>
              ) : (
                t('Tags des WD-Taggers, die einen Alarm auslösen. Leerzeichen werden zu _.')
              )
            }
          >
            <TagInput
              values={draft.flagTags}
              onChange={(v) => update({ flagTags: [...new Set(v.map(normalizeTag).filter(Boolean))] })}
              placeholder={t('z. B. loli')}
              max={50}
            />
          </Field>
          <Field
            label={t('Schwellenwert')}
            hint={t(
              'Ab dieser Wahrscheinlichkeit zählt ein Tag als Treffer. Niedriger = vorsichtiger, aber mehr Fehlalarme. Standard: 35 %.',
            )}
          >
            <NumberInput
              value={Math.round(draft.threshold * 100)}
              min={1}
              max={99}
              suffix="%"
              onChange={(v) => update({ threshold: v / 100 })}
            />
          </Field>
          <Field label={t('Ignorierte Räume')} wide>
            <ChannelMultiSelect values={draft.ignoredChannelIds} onChange={(ignoredChannelIds) => update({ ignoredChannelIds })} />
          </Field>
        </Grid>
        {draft.modChannelId && (
          <Toggle
            checked={draft.pingRoom}
            onChange={(pingRoom) => update({ pingRoom })}
            label={t('Im Mod-Raum alle benachrichtigen (@room)')}
            description={t('Klappt nur, wenn der Bot dort @room benutzen darf (normalerweise ab Power-Level 50).')}
          />
        )}
        <Toggle
          checked={draft.deleteOnHit}
          onChange={(deleteOnHit) => update({ deleteOnHit })}
          label={t('Nachricht löschen')}
          description={t('Passiert sofort, noch vor dem Alarm. Der Bot braucht dafür das Recht, Nachrichten anderer zu entfernen.')}
        />
        <Toggle
          checked={draft.quarantine}
          onChange={(quarantine) => update({ quarantine })}
          label={t('Datei auf dem Homeserver sperren (Quarantäne)')}
          description={t(
            'Danach kann niemand mehr die Datei laden, auch nicht über einen direkten Link. Das Bot-Konto muss dafür Synapse-Admin sein (SYNAPSE_ADMIN=true).',
          )}
        />
        <Toggle
          checked={draft.scanLinks}
          onChange={(scanLinks) => update({ scanLinks })}
          label={t('Bilder aus Link-Vorschauen scannen')}
          description={t(
            'Nutzt die URL-Vorschau deines Homeservers (url_preview_enabled). In verschlüsselten Räumen werden Links nie geprüft, weil der Homeserver sie sonst erfahren würde.',
          )}
        />
      </Card>

      {status && (
        <>
          <GlobalCard status={status} onStatus={setStatus} />
          <BlocklistCard count={status.blocklistCount} onChanged={load} />
        </>
      )}

      <Card title={t('Grenzen & Hinweise')}>
        <ul className="guard-notes">
          <li>
            {t(
              'Der WD-Tagger wurde auf Anime- und Illustrationsbildern trainiert. Echte Fotos erkennt er dafür nicht zuverlässig, dafür braucht es Hash-Abgleich gegen bekannte Datenbanken (z. B. das CSAM-Scanning-Tool von Cloudflare).',
            )}
          </li>
          <li>
            {t(
              'Die Tags schlagen auch bei harmlosen Bildern an, etwa bei Chibi- oder jung wirkenden Figuren. Jede Meldung sollte ein Mensch prüfen; das Rating in der Meldung hilft bei der Einordnung.',
            )}
          </li>
          <li>{t('Videos werden nicht gescannt, nur Bilder und animierte Bildformate (GIF, WebP, APNG).')}</li>
          <li>
            {t(
              'Bilder werden nur im Arbeitsspeicher verarbeitet und nie gespeichert oder weitergeleitet. Nur ihr SHA-256 landet bei Treffern auf der Blockliste.',
            )}
          </li>
        </ul>
        <div className="alert alert-info">
          <strong>{t('Bei echtem Verdacht:')}</strong>{' '}
          {t(
            'Die Datei nicht herunterladen, nicht weiterleiten und nicht selbst aufbewahren. Notiere Nachrichten-ID, User-ID, Zeitpunkt und Hash (alles steht in der Meldung) und melde den Fall z. B. bei jugendschutz.net, der eco-Beschwerdestelle oder der Onlinewache der Polizei.',
          )}
        </div>
      </Card>

      <SaveBar dirty={dirty} saving={saving} onSave={save} onReset={reset} />
    </>
  );
}

// Status

function modelLabel(s: GuardStatus['model']): string {
  switch (s.state) {
    case 'ready':
      return t('Bereit');
    case 'downloading':
      return s.total ? t('Download {pct} %', { pct: Math.floor((s.downloaded / s.total) * 100) }) : t('Download läuft');
    case 'loading':
      return t('Wird geladen');
    case 'error':
      return t('Fehler');
    default:
      return t('Nicht geladen');
  }
}

function alertLabel(a: GuardStatus['alert']): string {
  switch (a.state) {
    case 'ok':
      return a.roomName ?? a.room ?? t('Bereit');
    case 'missing':
      return t('Nicht erreichbar');
    default:
      return t('Nicht eingestellt');
  }
}

function Tile({
  label,
  value,
  sub,
  icon: TileIcon,
  tone,
}: {
  label: string;
  value: ReactNode;
  sub?: ReactNode;
  icon: LucideIcon;
  tone: string;
}) {
  return (
    <div className={`stat stat-${tone}`}>
      <div className="stat-top">
        <span className="stat-label">{label}</span>
        <span className="stat-icon">
          <TileIcon size={20} />
        </span>
      </div>
      <div className="stat-value stat-value-text">{value}</div>
      {sub && <div className="muted small guard-sub">{sub}</div>}
    </div>
  );
}

function StatusTiles({ status }: { status: GuardStatus }) {
  const m = status.model;
  const a = status.alert;
  const toneOf = (state: string) =>
    state === 'ready' || state === 'ok'
      ? 'success'
      : state === 'error' || state === 'missing' || state === 'unset'
        ? 'danger'
        : state === 'off'
          ? 'idle'
          : 'warning';
  return (
    <div className="stats">
      <Tile
        label={t('Modell')}
        value={modelLabel(m)}
        tone={toneOf(m.state)}
        icon={Cpu}
        sub={
          m.state === 'downloading' && m.total ? (
            <div
              className="progress"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(Math.min(100, (m.downloaded / m.total) * 100))}
              aria-label={t('Download-Fortschritt')}
            >
              <div style={{ width: `${Math.min(100, (m.downloaded / m.total) * 100)}%` }} />
            </div>
          ) : m.state === 'off' ? (
            t('Wird geladen, sobald der Scanner aktiv ist.')
          ) : (
            m.repo
          )
        }
      />
      <Tile
        label={t('Alarm-Raum')}
        value={alertLabel(a)}
        tone={toneOf(a.state)}
        icon={BellRing}
        sub={t('{n} Admin(s) werden gepingt', { n: a.admins.length })}
      />
      <Tile
        label={t('Hash-Blockliste')}
        value={formatNumber(status.blocklistCount)}
        tone="info"
        icon={Fingerprint}
        sub={t('bekannte Dateien')}
      />
      <Tile
        label={t('Treffer seit Start')}
        value={formatNumber(status.stats.hits)}
        tone={status.stats.hits ? 'danger' : 'info'}
        icon={Siren}
        sub={t('{n} Bilder geprüft · {r} Meldungen', { n: formatNumber(status.stats.scanned), r: formatNumber(status.stats.alerts) })}
      />
    </div>
  );
}

// Alarm-Raum

function AlertCard({ status, onStatus }: { status: GuardStatus; onStatus(s: GuardStatus): void }) {
  const toast = useToast();
  const { alert, config } = status;
  const [room, setRoom] = useState(config.alertRoom);
  const [admins, setAdmins] = useState(config.adminUserIds);
  const [busy, setBusy] = useState<'save' | 'test' | null>(null);
  const savedKey = JSON.stringify([config.alertRoom, config.adminUserIds]);
  const savedRef = useRef(savedKey);

  useEffect(() => {
    if (savedRef.current === savedKey) return;
    savedRef.current = savedKey;
    const [r, a] = JSON.parse(savedKey) as [string, string[]];
    setRoom(r);
    setAdmins(a);
  }, [savedKey]);

  const dirty = JSON.stringify([room.trim(), admins]) !== savedKey;

  const save = async () => {
    const wrong = admins.find((a) => !USER_ID_RE.test(a));
    if (wrong) return toast.error(t('„{id}“ ist keine gültige Matrix-ID (@name:server.tld).', { id: wrong }));
    setBusy('save');
    try {
      onStatus(await api.put<GuardStatus>('/guard/config', { ...config, alertRoom: room.trim(), adminUserIds: admins }));
      toast.success(t('Gespeichert'));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const test = async () => {
    setBusy('test');
    try {
      onStatus(await api.post<GuardStatus>('/guard/alert/test'));
      toast.success(t('Probe-Alarm gesendet'));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card
      title={t('Alarm-Raum')}
      description={t('Gilt für alle Spaces. Hierhin gehen alle Treffer, und hier werden die Server-Admins gepingt.')}
      actions={
        <Button variant="secondary" small loading={busy === 'test'} disabled={dirty || busy !== null} onClick={() => void test()}>
          <BellRing size={14} /> {t('Probe-Alarm senden')}
        </Button>
      }
    >
      <div className="kv">
        <span className="muted">{t('Status')}</span>
        <span>
          <Badge tone={alert.state === 'ok' ? 'success' : 'danger'}>{alertLabel(alert)}</Badge>{' '}
          {alert.source === 'env' && <span className="muted small">{t('aus der .env (GUARD_ALERT_ROOM)')}</span>}
        </span>
        <span className="muted">{t('Gepingt werden')}</span>
        <span className="mono small">
          {alert.admins.length ? alert.admins.join(', ') : t('niemand, bitte mindestens einen Admin eintragen')}
        </span>
      </div>
      {alert.error && <div className="alert alert-error mt">{tServer(alert.error)}</div>}
      <div className="mt">
        <Grid>
          <Field label={t('Raum')} hint={t('Raum-ID oder Alias. Lade den Bot vorher in diesen Raum ein. Leer = Wert aus der .env.')}>
            <TextInput value={room} onChange={setRoom} maxLength={255} placeholder={t('!abc…:server.tld oder #alarm:server.tld')} />
          </Field>
          <Field
            label={t('Server-Admins')}
            hint={t('Matrix-IDs, die bei jedem Treffer gepingt werden. Leer = GUARD_ADMIN_IDS bzw. BOT_OWNER_IDS aus der .env.')}
          >
            <TagInput values={admins} onChange={setAdmins} placeholder="@admin:server.tld" max={20} />
          </Field>
        </Grid>
      </div>
      {dirty && (
        <div className="row gap end mt">
          <Button
            variant="ghost"
            disabled={busy !== null}
            onClick={() => {
              setRoom(config.alertRoom);
              setAdmins(config.adminUserIds);
            }}
          >
            {t('Zurücksetzen')}
          </Button>
          <Button variant="success" loading={busy === 'save'} onClick={() => void save()}>
            {t('Speichern')}
          </Button>
        </div>
      )}
    </Card>
  );
}

// Modell & globale Einstellungen

function GlobalCard({ status, onStatus }: { status: GuardStatus; onStatus(s: GuardStatus): void }) {
  const toast = useToast();
  const [draft, setDraft] = useState<GuardGlobalConfig>(status.config);
  const [saving, setSaving] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [guilds, setGuilds] = useState<GuildSummary[]>([]);
  const savedKey = JSON.stringify(status.config);
  const savedRef = useRef(savedKey);

  useEffect(() => {
    if (savedRef.current !== savedKey) {
      savedRef.current = savedKey;
      setDraft(JSON.parse(savedKey) as GuardGlobalConfig);
    }
  }, [savedKey]);

  useEffect(() => {
    api
      .get<GuildSummary[]>('/guilds')
      .then(setGuilds)
      .catch(() => undefined);
  }, []);

  const dirty = JSON.stringify(draft) !== savedKey;
  const patch = (p: Partial<GuardGlobalConfig>) => setDraft((d) => ({ ...d, ...p }));

  const save = async () => {
    setSaving(true);
    try {
      onStatus(
        await api.put<GuardStatus>('/guard/config', {
          ...draft,
          alertRoom: status.config.alertRoom,
          adminUserIds: status.config.adminUserIds,
        }),
      );
      toast.success(t('Gespeichert'));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const restart = async (redownload: boolean) => {
    setRestarting(true);
    try {
      onStatus(await api.post<GuardStatus>('/guard/model/restart', { redownload }));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setRestarting(false);
    }
  };

  const m = status.model;
  return (
    <Card
      title={t('Modell & Grenzen')}
      description={t(
        'Gilt für alle Spaces. Das Modell (~470 MB) wird beim ersten Aktivieren einmalig von Hugging Face geladen und braucht im Betrieb etwa 1 GB RAM.',
      )}
      actions={
        dirty ? (
          <Button variant="success" small loading={saving} onClick={() => void save()}>
            {t('Speichern')}
          </Button>
        ) : undefined
      }
    >
      <div className="kv">
        <span className="muted">{t('Status')}</span>
        <span className="row gap wrap">
          <Badge tone={m.state === 'ready' ? 'success' : m.state === 'error' ? 'danger' : m.state === 'off' ? 'default' : 'warning'}>
            {modelLabel(m)}
          </Badge>
          {m.state === 'downloading' && m.total ? (
            <span className="muted small">
              {mb(m.downloaded)} / {mb(m.total)} MB
            </span>
          ) : null}
          {m.tagCount ? <span className="muted small">{t('{n} Tags', { n: formatNumber(m.tagCount) })}</span> : null}
        </span>
      </div>
      {m.state === 'error' && m.error && <div className="alert alert-error mt">{tServer(m.error)}</div>}
      {status.activeGuilds > 0 && (m.state === 'error' || m.state === 'ready') && (
        <div className="row gap wrap mt">
          <Button variant="secondary" small loading={restarting} onClick={() => void restart(false)}>
            <RefreshCw size={14} /> {t('Neu laden')}
          </Button>
          <Button variant="ghost" small disabled={restarting} onClick={() => void restart(true)}>
            {t('Neu herunterladen')}
          </Button>
        </div>
      )}

      <div className="mt">
        <Grid>
          <Field
            label={t('Modell (Hugging Face)')}
            hint={t('z. B. SmilingWolf/wd-eva02-large-tagger-v3 (genauer, aber langsamer und größer).')}
          >
            <TextInput value={draft.modelRepo} onChange={(modelRepo) => patch({ modelRepo })} maxLength={120} />
          </Field>
          <Field label={t('Analyse-Threads')} hint={t('Parallele Analysen. Jeder weitere Thread lädt das Modell erneut (≈ 0,5–1 GB RAM).')}>
            <NumberInput value={draft.workers} min={1} max={8} onChange={(workers) => patch({ workers })} />
          </Field>
          <Field label={t('Maximale Bildgröße')} hint={t('Größere Dateien werden übersprungen.')}>
            <NumberInput value={draft.maxImageMb} min={1} max={100} suffix="MB" onChange={(maxImageMb) => patch({ maxImageMb })} />
          </Field>
          <Field label={t('Frames pro Animation')} hint={t('So viele gleichmäßig verteilte Frames werden bei GIF/WebP geprüft.')}>
            <NumberInput value={draft.maxFrames} min={1} max={32} onChange={(maxFrames) => patch({ maxFrames })} />
          </Field>
        </Grid>
        <Toggle
          checked={!!draft.dmGuildId}
          disabled={!draft.dmGuildId && guilds.length === 0}
          onChange={(on) => patch({ dmGuildId: on ? (guilds[0]?.id ?? null) : null })}
          label={t('Direktnachrichten an den Bot scannen')}
          description={t('Bilder in DMs werden mit denselben Einstellungen geprüft. Die Meldung geht in den Alarm-Raum.')}
        />
      </div>
      {dirty && (
        <div className="row gap end mt">
          <Button variant="ghost" onClick={() => setDraft(JSON.parse(savedKey) as GuardGlobalConfig)} disabled={saving}>
            {t('Zurücksetzen')}
          </Button>
          <Button variant="success" loading={saving} onClick={() => void save()}>
            {t('Speichern')}
          </Button>
        </div>
      )}
    </Card>
  );
}

// Hash-Blockliste

function sourceLabel(source: string): string {
  if (source === 'hit') return t('Treffer');
  if (source === 'import') return t('Import');
  if (source === 'file') return t('hash_blocklist.json');
  return source;
}

function BlocklistCard({ count, onChanged }: { count: number; onChanged(): void }) {
  const toast = useToast();
  const [search, setSearch] = useState('');
  const [page, setPage] = useState<GuardHashPage | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState('');
  const [importing, setImporting] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [toDelete, setToDelete] = useState<string | null>(null);

  const query = search.trim().toLowerCase();
  const valid = /^[a-f0-9]*$/.test(query);

  const fetchPage = useCallback(
    (offset: number) => api.get<GuardHashPage>(`/guard/hashes?offset=${offset}${query ? `&search=${query}` : ''}`),
    [query],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: count ändert sich beim Import/Löschen, dann neu laden
  useEffect(() => {
    if (!valid) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      fetchPage(0)
        .then((p) => !cancelled && setPage(p))
        .catch((e: Error) => toast.error(e.message));
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [fetchPage, valid, count, toast]);

  const more = async () => {
    if (!page) return;
    setLoadingMore(true);
    try {
      const next = await fetchPage(page.items.length);
      setPage({ items: [...page.items, ...next.items], total: next.total });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setLoadingMore(false);
    }
  };

  const doImport = async () => {
    setImporting(true);
    try {
      const res = await api.post<{ found: number; added: number }>('/guard/hashes/import', { text: importText });
      toast.success(t('{added} von {found} Hashes neu hinzugefügt', { added: res.added, found: res.found }));
      setImportOpen(false);
      setImportText('');
      onChanged();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setImporting(false);
    }
  };

  const remove = async (hash: string) => {
    try {
      await api.del(`/guard/hashes/${hash}`);
      setPage((p) => (p ? { items: p.items.filter((i) => i.hash !== hash), total: p.total - 1 } : p));
      onChanged();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  const clear = async () => {
    try {
      const res = await api.del<{ removed: number }>('/guard/hashes');
      toast.success(t('{n} Hashes gelöscht', { n: res.removed }));
      onChanged();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  return (
    <Card
      title={t('Hash-Blockliste')}
      description={t(
        'Gilt für alle Spaces. SHA-256 erkannter Dateien. Wird dieselbe Datei erneut hochgeladen, schlägt der Scanner sofort an. Fehlalarme kannst du hier wieder entfernen.',
      )}
      actions={
        <>
          <Button variant="secondary" small onClick={() => setImportOpen(true)}>
            <Upload size={14} /> {t('Importieren')}
          </Button>
          {count > 0 && (
            <Button variant="danger" small onClick={() => setConfirmClear(true)}>
              {t('Alle löschen')}
            </Button>
          )}
        </>
      }
    >
      <input
        className="input"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        placeholder={t('Nach Hash suchen …')}
        aria-label={t('Nach Hash suchen …')}
        spellCheck={false}
      />
      {!valid && <p className="text-danger small">{t('Nur Hex-Zeichen (0–9, a–f)')}</p>}
      {page && page.items.length === 0 ? (
        <p className="muted small mt">{query ? t('Kein Hash gefunden.') : t('Die Blockliste ist leer.')}</p>
      ) : (
        <div className="list mt">
          {page?.items.map((h) => (
            <div key={h.hash} className="list-item">
              <div className="list-main">
                <div className="mono guard-hash">{h.hash}</div>
                <div className="muted small">
                  {sourceLabel(h.source)} · {formatDate(h.createdAt)}
                </div>
              </div>
              <div className="row-actions">
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => setToDelete(h.hash)}
                  aria-label={t('Hash entfernen')}
                  title={t('Hash entfernen')}
                >
                  <Trash2 size={16} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
      {page && page.items.length < page.total && (
        <div className="row end mt">
          <Button variant="ghost" small loading={loadingMore} onClick={() => void more()}>
            {t('Mehr laden ({n} weitere)', { n: page.total - page.items.length })}
          </Button>
        </div>
      )}

      {importOpen && (
        <Modal
          title={t('Hashes importieren')}
          onClose={() => setImportOpen(false)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setImportOpen(false)}>
                {t('Abbrechen')}
              </Button>
              <Button onClick={() => void doImport()} loading={importing} disabled={!importText.trim()}>
                {t('Importieren')}
              </Button>
            </>
          }
        >
          <p className="small">
            {t('Füge SHA-256-Hashes ein, eine pro Zeile oder den Inhalt der alten hash_blocklist.json. Alles andere wird ignoriert.')}
          </p>
          <TextArea value={importText} onChange={setImportText} rows={8} placeholder={'["3f5a…", "9c1b…"]'} />
        </Modal>
      )}
      {confirmClear && (
        <Confirm
          text={t('Alle {n} Hashes werden gelöscht. Bereits erkannte Dateien würden dann nur noch über das Modell erkannt.', { n: count })}
          confirmLabel={t('Alle löschen')}
          onCancel={() => setConfirmClear(false)}
          onConfirm={() => {
            setConfirmClear(false);
            void clear();
          }}
        />
      )}
      {toDelete && (
        <Confirm
          text={t('Diesen Hash von der Blockliste entfernen? Die Datei wird danach wieder normal vom Modell geprüft.')}
          confirmLabel={t('Entfernen')}
          onCancel={() => setToDelete(null)}
          onConfirm={() => {
            const h = toDelete;
            setToDelete(null);
            void remove(h);
          }}
        />
      )}
    </Card>
  );
}
