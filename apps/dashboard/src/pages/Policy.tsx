import {
  type GuildSummary,
  type PolicyGlobalConfig,
  type PolicyGuildStatus,
  type PolicyKind,
  type PolicyListInfo,
  type PolicyRuleInfo,
  type PolicyStatus,
  type TakedownEntry,
  USER_ID_RE,
  type WhitelistEntry,
  type WhitelistRelease,
} from '@forseti/shared';
import { Copy, Eye, Hammer, Plus, RefreshCw, ScrollText, ShieldCheck, Trash2, Undo2 } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, enc } from '../api';
import { UserListInput } from '../components/pickers';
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
  Loading,
  PageHeader,
  SaveBar,
  Select,
  TextInput,
  Toggle,
} from '../components/ui';
import { useGuild, useSection } from '../context';
import { t, tServer } from '../i18n';

const KIND_LABEL: Record<PolicyKind, string> = { user: t('Benutzer'), room: t('Raum'), server: t('Server') };
const REC_LABEL: Record<string, { label: string; tone: 'danger' | 'warning' | 'success' | 'default' }> = {
  ban: { label: t('Bann'), tone: 'warning' },
  takedown: { label: t('Takedown'), tone: 'danger' },
  allow: { label: t('Ausnahme'), tone: 'success' },
  unknown: { label: t('Unbekannt'), tone: 'default' },
};

export function PolicyPage() {
  const toast = useToast();
  const [status, setStatus] = useState<PolicyStatus | null>(null);

  const load = useCallback(() => {
    api
      .get<PolicyStatus>('/policy')
      .then(setStatus)
      .catch((e: Error) => toast.error(e.message));
  }, [toast]);

  const pending = status?.takedowns.some((d) => d.state === 'pending');
  useEffect(() => {
    load();
    const timer = setInterval(load, pending ? 5000 : 30_000);
    return () => clearInterval(timer);
  }, [load, pending]);

  return (
    <>
      <SpaceCard onSynced={setStatus} />
      {!status ? (
        <Loading />
      ) : (
        <>
          <OwnListCard status={status} onStatus={setStatus} />
          <WatchedCard status={status} onStatus={setStatus} />
          <WhitelistCard status={status} onStatus={setStatus} />
          <TakedownCard status={status} onStatus={setStatus} />
          <GlobalCard status={status} onStatus={setStatus} />
        </>
      )}
    </>
  );
}

// Für diesen Space

function SpaceCard({ onSynced }: { onSynced(s: PolicyStatus): void }) {
  const { draft, update, dirty, saving, save, reset } = useSection('policy');
  const { settings } = useGuild();
  const toast = useToast();
  const [info, setInfo] = useState<PolicyGuildStatus | null>(null);
  const [syncing, setSyncing] = useState(false);
  const saved = JSON.stringify(settings?.policy);

  // Zustand aller Spaces zusammengefasst (die Regeln gelten überall gleich)
  const loadInfo = useCallback(() => {
    api
      .get<GuildSummary[]>('/guilds')
      .then((guilds) => Promise.all(guilds.map((g) => api.get<PolicyGuildStatus>(`/guilds/${enc(g.id)}/policy`).catch(() => null))))
      .then((list) => {
        const all = list.filter((x): x is PolicyGuildStatus => !!x);
        if (!all.length) return setInfo(null);
        const matches = new Map(all.flatMap((x) => x.matches).map((m) => [m.userId, m]));
        setInfo({
          ...all[0]!,
          deny: [...new Set(all.flatMap((x) => x.deny))],
          rooms: all.flatMap((x) => x.rooms),
          matches: [...matches.values()],
        });
      })
      .catch(() => setInfo(null));
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: nach dem Speichern (saved) neu laden
  useEffect(() => {
    loadInfo();
  }, [loadInfo, saved]);

  const sync = async () => {
    setSyncing(true);
    try {
      const s = await api.post<PolicyStatus>('/policy/sync');
      onSynced(s);
      if (s.lastSync) {
        toast.success(
          t('Abgeglichen: {banned} gebannt, ACL in {rooms} Räumen aktualisiert', { banned: s.lastSync.banned, rooms: s.lastSync.aclRooms }),
        );
        for (const e of s.lastSync.errors.slice(0, 3)) toast.error(tServer(e));
      }
      loadInfo();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSyncing(false);
    }
  };

  if (!draft) return null;
  const outOfSync = info?.rooms.filter((r) => !r.inSync) ?? [];

  return (
    <>
      <PageHeader
        title={t('Policy-Listen')}
        description={t(
          'Bann-Listen nach Matrix-Standard (MSC2313), kompatibel mit Draupnir und Mjölnir. Regeln aus der eigenen und aus abonnierten Listen gelten in allen Spaces.',
        )}
        icon={ScrollText}
        actions={
          <Toggle checked={draft.enabled} onChange={(enabled) => update({ enabled })} label={draft.enabled ? t('Aktiv') : t('Inaktiv')} />
        }
      />
      <Card
        title={t('Wirkung der Regeln')}
        description={t('Gilt für alle Spaces. Was passiert, wenn eine Regel auf ein Mitglied oder einen Server zutrifft.')}
        actions={
          <Button variant="secondary" small loading={syncing} disabled={dirty} onClick={() => void sync()}>
            <RefreshCw size={14} /> {t('Jetzt abgleichen')}
          </Button>
        }
      >
        <Toggle
          checked={draft.banUsers}
          onChange={(banUsers) => update({ banUsers })}
          label={t('Gesperrte Nutzer bannen')}
          description={t(
            'Mitglieder mit einer Bann- oder Takedown-Regel werden in allen Räumen deiner Spaces gebannt, auch wenn sie später beitreten. Bot-Admins sind ausgenommen.',
          )}
        />
        <Toggle
          checked={draft.redactOnBan}
          onChange={(redactOnBan) => update({ redactOnBan })}
          label={t('Nachrichten der letzten Stunde löschen')}
          description={t('Räumt Spam gleich mit auf, wenn jemand wegen einer Regel gebannt wird.')}
        />
        <Toggle
          checked={draft.serverAcl}
          onChange={(serverAcl) => update({ serverAcl })}
          label={t('Gesperrte Server per Server-ACL aussperren')}
          description={t(
            'Schreibt m.room.server_acl in alle Räume deiner Spaces. Gesperrte Server können dann nichts mehr senden oder beitreten. Dein eigener Homeserver wird nie gesperrt. Beim Abschalten setzt der Bot die ACL wieder zurück.',
          )}
        />
        {info && (
          <div className="kv mt">
            <span className="muted">{t('Gesperrte Server')}</span>
            <span className="mono small">
              {info.deny.length ? info.deny.slice(0, 20).join(', ') + (info.deny.length > 20 ? ' …' : '') : t('keine')}
            </span>
            <span className="muted">{t('Server-ACL')}</span>
            <span>
              {outOfSync.length ? (
                <Badge tone="warning">{t('{n} Räume nicht aktuell', { n: outOfSync.length })}</Badge>
              ) : (
                <Badge tone="success">{t('Aktuell')}</Badge>
              )}{' '}
              {info.rooms.some((r) => !r.canEdit) && (
                <span className="muted small">{t('In manchen Räumen fehlt dem Bot das Recht für m.room.server_acl.')}</span>
              )}
            </span>
            <span className="muted">{t('Treffer unter den Mitgliedern')}</span>
            <span>
              {info.matches.length ? (
                info.matches.map((m) => (
                  <div key={m.userId} className="small">
                    <span className="mono">{m.userId}</span>{' '}
                    <span className="muted">
                      · {m.list}
                      {m.reason ? ` · ${m.reason}` : ''}
                    </span>
                  </div>
                ))
              ) : (
                <span className="muted small">{t('keine')}</span>
              )}
            </span>
          </div>
        )}
      </Card>
      <SaveBar dirty={dirty} saving={saving} onSave={save} onReset={reset} />
    </>
  );
}

// Regeln einer Liste

function RulesTable({
  listId,
  own,
  version,
  onRemoved,
}: {
  listId: string;
  own: boolean;
  version: string;
  onRemoved(s: PolicyStatus): void;
}) {
  const toast = useToast();
  const [rules, setRules] = useState<PolicyRuleInfo[] | null>(null);
  const [search, setSearch] = useState('');
  const [toRemove, setToRemove] = useState<PolicyRuleInfo | null>(null);
  const [limit, setLimit] = useState(50);

  // biome-ignore lint/correctness/useExhaustiveDependencies: version ändert sich, wenn Regeln dazukommen oder wegfallen
  useEffect(() => {
    api
      .get<PolicyRuleInfo[]>(`/policy/rules?list=${enc(listId)}`)
      .then(setRules)
      .catch((e: Error) => toast.error(e.message));
  }, [listId, version, toast]);

  const remove = async (r: PolicyRuleInfo) => {
    try {
      onRemoved(await api.post<PolicyStatus>('/policy/rules/remove', { type: r.type, stateKey: r.stateKey }));
      setRules((list) => list?.filter((x) => x !== r) ?? null);
      toast.success(t('Regel entfernt'));
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  if (!rules) return <Loading />;
  const q = search.trim().toLowerCase();
  const shown = rules.filter((r) => !q || (r.entity ?? r.hash ?? '').toLowerCase().includes(q) || r.reason.toLowerCase().includes(q));
  return (
    <div className="mt">
      {rules.length > 10 && (
        <input
          className="input"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={t('Regeln durchsuchen …')}
          aria-label={t('Regeln durchsuchen …')}
        />
      )}
      {shown.length === 0 ? (
        <p className="muted small mt">{rules.length ? t('Keine passende Regel.') : t('Diese Liste hat noch keine Regeln.')}</p>
      ) : (
        <div className="table-wrap mt">
          <table className="table">
            <thead>
              <tr>
                <th>{t('Art')}</th>
                <th>{t('Entität')}</th>
                <th>{t('Empfehlung')}</th>
                <th>{t('Grund')}</th>
                <th>{t('Datum')}</th>
                {own && <th />}
              </tr>
            </thead>
            <tbody>
              {shown.slice(0, limit).map((r) => {
                const rec = REC_LABEL[r.recommendation] ?? REC_LABEL.unknown!;
                return (
                  <tr key={`${r.type}|${r.stateKey}`}>
                    <td>{KIND_LABEL[r.kind]}</td>
                    <td className="mono small wrap">
                      {r.entity ?? (
                        <span className="muted" title={r.hash ?? ''}>
                          {t('nur Hash')} · {r.hash?.slice(0, 12)}…
                        </span>
                      )}
                    </td>
                    <td>
                      <Badge tone={rec.tone}>{rec.label}</Badge>
                    </td>
                    <td className="wrap small">{r.reason}</td>
                    <td className="nowrap small">{r.ts ? formatDate(r.ts) : ''}</td>
                    {own && (
                      <td>
                        <button
                          type="button"
                          className="icon-btn"
                          onClick={() => setToRemove(r)}
                          aria-label={t('Regel entfernen')}
                          title={t('Regel entfernen')}
                        >
                          <Trash2 size={16} />
                        </button>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {shown.length > limit && (
        <div className="row end mt">
          <Button variant="ghost" small onClick={() => setLimit((l) => l + 100)}>
            {t('Mehr laden ({n} weitere)', { n: shown.length - limit })}
          </Button>
        </div>
      )}
      {toRemove && (
        <Confirm
          text={t('Regel für „{entity}“ aus der Liste entfernen? Bänne, die der Bot wegen dieser Regel verhängt hat, werden aufgehoben.', {
            entity: toRemove.entity ?? toRemove.hash ?? '',
          })}
          confirmLabel={t('Entfernen')}
          onCancel={() => setToRemove(null)}
          onConfirm={() => {
            const r = toRemove;
            setToRemove(null);
            void remove(r);
          }}
        />
      )}
    </div>
  );
}

const countLabel = (l: PolicyListInfo) =>
  t('Nutzer: {u} · Räume: {r} · Server: {s}', {
    u: formatNumber(l.rules.user),
    r: formatNumber(l.rules.room),
    s: formatNumber(l.rules.server),
  });

// Eigene Liste

function OwnListCard({ status, onStatus }: { status: PolicyStatus; onStatus(s: PolicyStatus): void }) {
  const toast = useToast();
  const own = status.own;
  const [name, setName] = useState('');
  const [alias, setAlias] = useState('');
  const [shortcode, setShortcode] = useState('');
  const [busy, setBusy] = useState(false);
  const [kind, setKind] = useState<PolicyKind>('user');
  const [entity, setEntity] = useState('');
  const [rec, setRec] = useState<'ban' | 'allow' | 'takedown'>('ban');
  const [reason, setReason] = useState('');
  const [forget, setForget] = useState(false);

  const create = async () => {
    setBusy(true);
    try {
      onStatus(
        await api.post<PolicyStatus>('/policy/own', {
          name: name.trim(),
          alias: alias.trim().replace(/^#/, '').split(':')[0],
          shortcode: shortcode.trim(),
        }),
      );
      toast.success(t('Policy-Liste angelegt'));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const add = async () => {
    setBusy(true);
    try {
      onStatus(await api.post<PolicyStatus>('/policy/rules', { kind, entity: entity.trim(), recommendation: rec, reason: reason.trim() }));
      toast.success(t('Regel hinzugefügt'));
      setEntity('');
      setReason('');
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!own) {
    return (
      <Card
        title={t('Eigene Policy-Liste')}
        description={t(
          'Ein öffentlicher Raum (Typ m.policy), in dem deine Regeln stehen. Andere Bots wie Draupnir oder Mjölnir können ihn abonnieren und deine Bänne übernehmen.',
        )}
      >
        <Grid cols={3}>
          <Field label={t('Name')}>
            <TextInput value={name} onChange={setName} maxLength={255} placeholder={t('z. B. Mochi Bannliste')} />
          </Field>
          <Field label={t('Alias (optional)')} hint={t('Nur der Teil vor dem Doppelpunkt, z. B. banlist → #banlist:dein-server')}>
            <TextInput value={alias} onChange={setAlias} maxLength={100} placeholder="banlist" />
          </Field>
          <Field label={t('Kurzname (optional)')} hint={t('Draupnir zeigt die Liste unter diesem Namen an.')}>
            <TextInput value={shortcode} onChange={setShortcode} maxLength={50} placeholder="mochi" />
          </Field>
        </Grid>
        <Button onClick={() => void create()} loading={busy} disabled={!name.trim()}>
          <Plus size={16} /> {t('Liste anlegen')}
        </Button>
      </Card>
    );
  }

  return (
    <Card
      title={t('Eigene Policy-Liste')}
      description={t('Hier landen Bänne und Takedowns, die du mit !policy, !takedown oder in diesem Dashboard einträgst.')}
      actions={
        <Button variant="ghost" small onClick={() => setForget(true)}>
          {t('Vergessen')}
        </Button>
      }
    >
      <div className="kv">
        <span className="muted">{t('Raum')}</span>
        <span className="row gap wrap">
          <strong>{own.shortcode ?? own.name}</strong>
          <span className="mono small">{own.alias ?? own.roomId}</span>
          <button
            type="button"
            className="icon-btn"
            title={t('Kopieren')}
            aria-label={t('Kopieren')}
            onClick={() => void navigator.clipboard?.writeText(own.alias ?? own.roomId).then(() => toast.success(t('Kopiert')))}
          >
            <Copy size={14} />
          </button>
        </span>
        <span className="muted">{t('Regeln')}</span>
        <span>{countLabel(own)}</span>
        <span className="muted">{t('Status')}</span>
        <span>
          {!own.joined ? (
            <Badge tone="danger">{t('Bot ist nicht im Raum')}</Badge>
          ) : own.canWrite ? (
            <Badge tone="success">{t('Bereit')}</Badge>
          ) : (
            <Badge tone="danger">{t('Bot darf nicht schreiben')}</Badge>
          )}
        </span>
      </div>
      <p className="muted small mt">
        {t('Zum Abonnieren: !draupnir watch {room} (Draupnir) oder !mjolnir watch {room} (Mjölnir)', { room: own.alias ?? own.roomId })}
      </p>

      <div className="mt">
        <Grid cols={3}>
          <Field label={t('Art')}>
            <Select
              value={kind}
              onChange={setKind}
              options={[
                { value: 'user', label: t('Benutzer') },
                { value: 'server', label: t('Server') },
                { value: 'room', label: t('Raum') },
              ]}
            />
          </Field>
          <Field label={t('Entität')} hint={t('* und ? sind als Platzhalter erlaubt, z. B. @*:spam.example oder *.spam.example')}>
            <TextInput
              value={entity}
              onChange={setEntity}
              maxLength={500}
              placeholder={kind === 'user' ? '@spammer:example.org' : kind === 'server' ? 'spam.example' : '!raum:example.org'}
            />
          </Field>
          <Field label={t('Empfehlung')}>
            <Select
              value={rec}
              onChange={setRec}
              options={[
                { value: 'ban', label: t('Bann') },
                { value: 'allow', label: t('Ausnahme') },
                { value: 'takedown', label: t('Takedown') },
              ]}
            />
          </Field>
        </Grid>
        <Field label={t('Grund')}>
          <TextInput value={reason} onChange={setReason} maxLength={500} placeholder={t('Optional, ist öffentlich lesbar')} />
        </Field>
        <Button onClick={() => void add()} loading={busy} disabled={!entity.trim() || !own.canWrite}>
          <Plus size={16} /> {t('Regel hinzufügen')}
        </Button>
      </div>

      <RulesTable listId={own.roomId} own version={JSON.stringify(own.rules)} onRemoved={onStatus} />
      {forget && (
        <Confirm
          text={t(
            'Die Liste vergessen? Der Raum bleibt bestehen und andere Bots können ihm weiter folgen, der Bot nutzt ihn nur nicht mehr. Danach kannst du eine neue Liste anlegen.',
          )}
          confirmLabel={t('Vergessen')}
          onCancel={() => setForget(false)}
          onConfirm={() => {
            setForget(false);
            api
              .post<PolicyStatus>('/policy/own/forget')
              .then(onStatus)
              .catch((e: Error) => toast.error(e.message));
          }}
        />
      )}
    </Card>
  );
}

// Abonnierte Listen

function WatchedCard({ status, onStatus }: { status: PolicyStatus; onStatus(s: PolicyStatus): void }) {
  const toast = useToast();
  const [room, setRoom] = useState('');
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [toRemove, setToRemove] = useState<PolicyListInfo | null>(null);

  const watch = async () => {
    setBusy(true);
    try {
      onStatus(await api.post<PolicyStatus>('/policy/watch', { room: room.trim() }));
      toast.success(t('Liste abonniert'));
      setRoom('');
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const unwatch = async (l: PolicyListInfo) => {
    try {
      onStatus(await api.del<PolicyStatus>(`/policy/watch/${enc(l.roomId)}`));
      toast.success(t('Abo beendet'));
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  return (
    <Card
      title={t('Abonnierte Listen')}
      description={t(
        'Policy-Listen anderer Communities (z. B. von Draupnir- oder Mjölnir-Betreibern). Der Bot tritt dem Raum bei und übernimmt neue Regeln sofort.',
      )}
    >
      <div className="row gap">
        <div style={{ flex: 1 }}>
          <TextInput
            value={room}
            onChange={setRoom}
            maxLength={500}
            placeholder={t('#liste:server.tld, !raum:server.tld oder matrix.to-Link')}
          />
        </div>
        <Button onClick={() => void watch()} loading={busy} disabled={!room.trim()}>
          <Eye size={16} /> {t('Abonnieren')}
        </Button>
      </div>
      {status.watched.length === 0 ? (
        <p className="muted small mt">{t('Noch keine Liste abonniert.')}</p>
      ) : (
        <div className="list mt">
          {status.watched.map((l) => (
            <div key={l.roomId}>
              <div className="list-item">
                <div className="list-main">
                  <div>
                    <strong>{l.shortcode ?? l.name}</strong> <span className="mono small muted">{l.alias ?? l.roomId}</span>
                  </div>
                  <div className="muted small">
                    {l.joined ? countLabel(l) : <span className="text-danger">{tServer(l.error ?? '')}</span>}
                  </div>
                </div>
                <div className="row-actions">
                  <Button variant="ghost" small onClick={() => setOpen(open === l.roomId ? null : l.roomId)}>
                    {open === l.roomId ? t('Regeln ausblenden') : t('Regeln zeigen')}
                  </Button>
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => setToRemove(l)}
                    aria-label={t('Abo beenden')}
                    title={t('Abo beenden')}
                  >
                    <Trash2 size={16} />
                  </button>
                </div>
              </div>
              {open === l.roomId && <RulesTable listId={l.roomId} own={false} version={JSON.stringify(l.rules)} onRemoved={onStatus} />}
            </div>
          ))}
        </div>
      )}
      {toRemove && (
        <Confirm
          text={t('Das Abo von „{name}“ beenden? Der Bot verlässt den Raum. Bereits verhängte Bänne bleiben bestehen.', {
            name: toRemove.shortcode ?? toRemove.name,
          })}
          confirmLabel={t('Abo beenden')}
          onCancel={() => setToRemove(null)}
          onConfirm={() => {
            const l = toRemove;
            setToRemove(null);
            void unwatch(l);
          }}
        />
      )}
    </Card>
  );
}

// Whitelist

function WhitelistCard({ status, onStatus }: { status: PolicyStatus; onStatus(s: PolicyStatus): void }) {
  const toast = useToast();
  const [entity, setEntity] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [toRemove, setToRemove] = useState<WhitelistEntry | null>(null);

  const add = async () => {
    setBusy(true);
    try {
      const res = await api.post<{ status: PolicyStatus; released: WhitelistRelease }>('/policy/whitelist', {
        entity: entity.trim(),
        note: note.trim(),
      });
      onStatus(res.status);
      const r = res.released;
      const parts = [
        r.takedowns ? t('{n} Takedowns aufgehoben', { n: r.takedowns }) : '',
        r.rooms ? t('{n} Räume entsperrt', { n: r.rooms }) : '',
        r.bans ? t('{n} Bänne aufgehoben', { n: r.bans }) : '',
      ].filter(Boolean);
      toast.success(parts.length ? `${t('Zur Whitelist hinzugefügt')}: ${parts.join(', ')}` : t('Zur Whitelist hinzugefügt'));
      setEntity('');
      setNote('');
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (w: WhitelistEntry) => {
    try {
      onStatus(await api.post<PolicyStatus>('/policy/whitelist/remove', { entity: w.entity }));
      toast.success(t('Von der Whitelist entfernt'));
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  return (
    <Card
      title={t('Whitelist')}
      description={t(
        'Was hier steht, wird nie gesperrt, gebannt oder per Server-ACL ausgesperrt, egal was eine Policy-Liste oder ein Takedown sagt. Die Whitelist gilt nur für deinen Homeserver und wird nicht veröffentlicht. Beim Eintragen hebt der Bot auf, was er deswegen schon gesperrt hat.',
      )}
    >
      <Grid>
        <Field label={t('Raum, Nutzer oder Server')} hint={t('Bei Nutzern und Servern sind Platzhalter erlaubt, z. B. *.example.org')}>
          <TextInput
            value={entity}
            onChange={setEntity}
            maxLength={500}
            placeholder={t('!raum:server.tld, #alias:server.tld, @nutzer:server.tld oder server.tld')}
          />
        </Field>
        <Field label={t('Notiz')}>
          <TextInput value={note} onChange={setNote} maxLength={500} placeholder={t('Optional, nur für dich sichtbar')} />
        </Field>
      </Grid>
      <Button onClick={() => void add()} loading={busy} disabled={!entity.trim()}>
        <ShieldCheck size={16} /> {t('Zur Whitelist hinzufügen')}
      </Button>

      {status.whitelist.length === 0 ? (
        <p className="muted small mt">{t('Die Whitelist ist leer.')}</p>
      ) : (
        <div className="table-wrap mt">
          <table className="table">
            <thead>
              <tr>
                <th>{t('Eintrag')}</th>
                <th>{t('Notiz')}</th>
                <th>{t('Datum')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {status.whitelist.map((w) => (
                <tr key={`${w.kind}|${w.entity}`}>
                  <td className="wrap">
                    <div>
                      {KIND_LABEL[w.kind]} {w.name && <strong>{w.name}</strong>}
                    </div>
                    <div className="mono small muted">{w.entity}</div>
                  </td>
                  <td className="small wrap">{w.note}</td>
                  <td className="nowrap small">{formatDate(w.at)}</td>
                  <td>
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => setToRemove(w)}
                      aria-label={t('Von der Whitelist entfernen')}
                      title={t('Von der Whitelist entfernen')}
                    >
                      <Trash2 size={16} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {toRemove && (
        <Confirm
          text={t(
            '{entity} von der Whitelist entfernen? Danach greifen Bänne, Server-ACL und Takedowns aus Listen wieder. Ein laufender Server-Takedown sperrt den Raum dann erneut.',
            {
              entity: toRemove.name ?? toRemove.entity,
            },
          )}
          confirmLabel={t('Entfernen')}
          onCancel={() => setToRemove(null)}
          onConfirm={() => {
            const w = toRemove;
            setToRemove(null);
            void remove(w);
          }}
        />
      )}
    </Card>
  );
}

// Takedown

interface TakedownPreview {
  kind: PolicyKind;
  id: string;
  name: string | null;
  local: number | null;
  ownRoom: boolean;
}

const STATE_LABEL: Record<TakedownEntry['state'], { label: string; tone: 'success' | 'warning' | 'danger' | 'default' }> = {
  done: { label: t('Gesperrt'), tone: 'success' },
  pending: { label: t('Läuft'), tone: 'warning' },
  failed: { label: t('Fehlgeschlagen'), tone: 'danger' },
  policy: { label: t('Nur Policy'), tone: 'default' },
};

function TakedownCard({ status, onStatus }: { status: PolicyStatus; onStatus(s: PolicyStatus): void }) {
  const toast = useToast();
  const [target, setTarget] = useState('');
  const [reason, setReason] = useState('');
  const [preview, setPreview] = useState<TakedownPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [toUndo, setToUndo] = useState<TakedownEntry | null>(null);

  const check = async () => {
    setBusy(true);
    try {
      setPreview(await api.post<TakedownPreview>('/policy/takedown/preview', { target: target.trim(), reason }));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const run = async () => {
    setPreview(null);
    setBusy(true);
    try {
      const s = await api.post<PolicyStatus>('/policy/takedown', { target: target.trim(), reason: reason.trim() });
      onStatus(s);
      const e = s.takedowns[0];
      if (e?.state === 'failed') toast.error(tServer(e.error ?? ''));
      else toast.success(t('Takedown ausgeführt'));
      if (e?.error && e.state !== 'failed') toast.info(tServer(e.error));
      setTarget('');
      setReason('');
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const undo = async (e: TakedownEntry) => {
    try {
      onStatus(await api.post<PolicyStatus>(`/policy/takedown/${enc(e.id)}/undo`));
      toast.success(t('Takedown aufgehoben'));
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  const previewText = (p: TakedownPreview): string => {
    if (p.kind === 'room') {
      const base =
        p.local == null
          ? t('Der Raum „{name}“ wird auf deinem Homeserver gesperrt: Niemand von deinem Server kann ihm beitreten oder ihn lesen.', {
              name: p.name ?? p.id,
            })
          : t(
              'Der Raum „{name}“ wird auf deinem Homeserver gesperrt: Alle lokalen Mitglieder ({n}) werden entfernt, der Inhalt gelöscht und niemand von deinem Server kann wieder beitreten.',
              {
                name: p.name ?? p.id,
                n: p.local,
              },
            );
      return p.ownRoom ? `${base} ${t('Achtung: Dieser Raum gehört zu einem deiner Spaces!')}` : base;
    }
    if (p.kind === 'user') return t('{id} wird in jedem Space mit aktiven Policy-Listen gebannt.', { id: p.id });
    const acl = t('{id} wird in jedem Space mit aktiven Policy-Listen per Server-ACL ausgesperrt.', { id: p.id });
    if (!status.synapseAdmin) return acl;
    return `${acl} ${t('Außerdem sperrt der Bot auf deinem Homeserver alle Räume dieses Servers (aus seinem öffentlichen Raumverzeichnis und alle dort erstellten Räume): Niemand von deinem Server kann ihnen beitreten, lokale Mitglieder werden entfernt und die Räume gelöscht. Neue Räume prüft der Bot alle 30 Sekunden.')}`;
  };

  return (
    <Card
      title={t('Takedown')}
      description={t(
        'Für Räume mit illegalen Inhalten: Der Raum wird auf deinem Homeserver komplett gesperrt (Synapse-Admin-API), und die Regel landet in deiner Policy-Liste. Raum-Takedowns werden standardmäßig nur als Hash veröffentlicht, damit die Liste nicht zum Wegweiser wird. Server und Nutzer stehen lesbar in der Liste, damit Draupnir und Mjölnir sie übernehmen können.',
      )}
    >
      {!status.synapseAdmin && (
        <div className="alert alert-error">
          {t(
            'Das Bot-Konto ist kein Synapse-Admin (SYNAPSE_ADMIN=true). Räume können dann nicht gesperrt werden, es wird nur die Regel veröffentlicht.',
          )}
        </div>
      )}
      <Grid>
        <Field label={t('Raum, Nutzer oder Server')}>
          <TextInput
            value={target}
            onChange={setTarget}
            maxLength={500}
            placeholder={t('!raum:server.tld, #alias:server.tld, @nutzer:server.tld oder server.tld')}
          />
        </Field>
        <Field label={t('Grund')}>
          <TextInput value={reason} onChange={setReason} maxLength={500} placeholder={t('Optional, nur für dich sichtbar')} />
        </Field>
      </Grid>
      <Button variant="danger" onClick={() => void check()} loading={busy} disabled={!target.trim()}>
        <Hammer size={16} /> {t('Takedown …')}
      </Button>

      {status.takedowns.length > 0 && (
        <div className="table-wrap mt">
          <table className="table">
            <thead>
              <tr>
                <th>{t('Ziel')}</th>
                <th>{t('Status')}</th>
                <th>{t('Quelle')}</th>
                <th>{t('Datum')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {status.takedowns.map((d) => (
                <tr key={d.id}>
                  <td className="wrap">
                    <div>
                      {KIND_LABEL[d.kind]} {d.name && <strong>{d.name}</strong>}
                    </div>
                    <div className="mono small muted">{d.target}</div>
                    {d.kind === 'server' && d.roomCount != null && d.state !== 'policy' && (
                      <div className="small">{t('{n} Räume auf deinem Homeserver gesperrt', { n: d.roomCount })}</div>
                    )}
                    {d.reason && <div className="small">{d.reason}</div>}
                    {d.error && <div className="small text-danger">{tServer(d.error)}</div>}
                  </td>
                  <td>
                    <Badge tone={STATE_LABEL[d.state].tone}>{STATE_LABEL[d.state].label}</Badge>
                  </td>
                  <td className="small">
                    {d.source === 'manual' ? t('Manuell') : (status.watched.find((w) => w.roomId === d.source)?.name ?? d.source)}
                  </td>
                  <td className="nowrap small">{formatDate(d.at)}</td>
                  <td>
                    <Button variant="ghost" small onClick={() => setToUndo(d)}>
                      <Undo2 size={14} /> {t('Aufheben')}
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {preview && (
        <Confirm
          text={previewText(preview)}
          confirmLabel={t('Takedown ausführen')}
          onCancel={() => setPreview(null)}
          onConfirm={() => void run()}
        />
      )}
      {toUndo && (
        <Confirm
          text={
            toUndo.kind === 'server'
              ? t(
                  'Takedown von {target} aufheben? Die gesperrten Räume dieses Servers werden entsperrt und die Regel aus deiner Liste entfernt. Gelöschte Inhalte kommen nicht zurück.',
                  { target: toUndo.target },
                )
              : t(
                  'Takedown von {target} aufheben? Der Raum wird entsperrt und die Regel aus deiner Liste entfernt. Gelöschte Inhalte kommen nicht zurück.',
                  { target: toUndo.name ?? toUndo.target },
                )
          }
          confirmLabel={t('Aufheben')}
          onCancel={() => setToUndo(null)}
          onConfirm={() => {
            const d = toUndo;
            setToUndo(null);
            void undo(d);
          }}
        />
      )}
    </Card>
  );
}

// Globale Einstellungen

function GlobalCard({ status, onStatus }: { status: PolicyStatus; onStatus(s: PolicyStatus): void }) {
  const toast = useToast();
  const [draft, setDraft] = useState<PolicyGlobalConfig>(status.config);
  const [saving, setSaving] = useState(false);
  const savedKey = JSON.stringify(status.config);
  const savedRef = useRef(savedKey);

  useEffect(() => {
    if (savedRef.current !== savedKey) {
      savedRef.current = savedKey;
      setDraft(JSON.parse(savedKey) as PolicyGlobalConfig);
    }
  }, [savedKey]);

  const dirty = JSON.stringify(draft) !== savedKey;
  const save = async () => {
    const wrong = draft.adminUserIds.find((a) => !USER_ID_RE.test(a));
    if (wrong) return toast.error(t('„{id}“ ist keine gültige Matrix-ID (@name:server.tld).', { id: wrong }));
    setSaving(true);
    try {
      onStatus(await api.put<PolicyStatus>('/policy/config', draft));
      toast.success(t('Gespeichert'));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card title={t('Weitere Einstellungen')}>
      <Field
        label={t('Bot-Admins')}
        hint={t(
          'Dürfen !policy, !whitelist, !takedown und !untakedown benutzen. Die Konten aus BOT_OWNER_IDS dürfen das immer. Bot-Admins werden von Policy-Bännen nie getroffen.',
        )}
      >
        <UserListInput values={draft.adminUserIds} onChange={(adminUserIds) => setDraft((d) => ({ ...d, adminUserIds }))} max={20} />
      </Field>
      <Toggle
        checked={draft.hashTakedowns}
        onChange={(hashTakedowns) => setDraft((d) => ({ ...d, hashTakedowns }))}
        label={t('Raum-Takedowns nur als Hash veröffentlichen')}
        description={t(
          'Andere Bots erkennen den Raum trotzdem, aber wer die Liste liest, erfährt nicht, um welchen Raum es geht. Takedowns von Servern und Nutzern stehen immer lesbar in der Liste, zusätzlich als Bann, weil Mjölnir keine Takedowns und keine Hashes kennt. Eine Änderung hier stellt auch die bestehenden Regeln um.',
        )}
      />
      <Toggle
        checked={draft.applyRoomTakedowns}
        onChange={(applyRoomTakedowns) => setDraft((d) => ({ ...d, applyRoomTakedowns }))}
        label={t('Takedowns aus abonnierten Listen automatisch umsetzen')}
        description={t(
          'Räume und Server mit einer Takedown-Regel werden dann ohne Rückfrage auf deinem Homeserver gesperrt. Räume deiner eigenen Spaces sind ausgenommen. Nur einschalten, wenn du den Listen voll vertraust.',
        )}
      />
      {status.lastSync && (
        <p className="muted small mt">
          {t('Letzter Abgleich: {date} · {banned} gebannt · ACL in {rooms} Räumen', {
            date: formatDate(status.lastSync.at),
            banned: status.lastSync.banned,
            rooms: status.lastSync.aclRooms,
          })}
        </p>
      )}
      {dirty && (
        <div className="row gap end mt">
          <Button variant="ghost" onClick={() => setDraft(status.config)} disabled={saving}>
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
