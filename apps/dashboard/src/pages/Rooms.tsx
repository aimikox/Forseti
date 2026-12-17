import {
  type GuildSummary,
  POWER_ACTIONS,
  type PowerAction,
  type RoomCreate,
  type RoomDetail,
  type RoomInfo,
  type RoomMember,
  type RoomUpdate,
  type ServerRoom,
  USER_ID_RE,
} from '@forseti/shared';
import { AlertTriangle, ArrowLeft, DoorOpen, Hash, KeyRound, Layers, Lock, LogIn, Plus, Search, Settings2, UserPlus } from 'lucide-react';
import { type FormEvent, type ReactNode, useCallback, useEffect, useMemo, useState } from 'react';
import { api, enc } from '../api';
import { PowerSelect, powerLabel, UserListInput } from '../components/pickers';
import { useToast } from '../components/Toast';
import {
  Badge,
  Button,
  Card,
  Confirm,
  Empty,
  Field,
  Grid,
  Loading,
  Modal,
  PageHeader,
  Select,
  Tabs,
  TextArea,
  TextInput,
  Toggle,
} from '../components/ui';
import { useGuild } from '../context';
import { t } from '../i18n';

const JOIN_LABEL: Record<string, string> = {
  public: t('Öffentlich'),
  invite: t('Nur mit Einladung'),
  private: t('Nur mit Einladung'),
  knock: t('Auf Anfrage'),
  restricted: t('Mitglieder des Space'),
  knock_restricted: t('Mitglieder des Space oder auf Anfrage'),
};

const ACTION_LABEL: Record<PowerAction, { label: string; hint?: string; short: string }> = {
  users_default: { label: t('Standard-Level neuer Mitglieder'), short: t('Standard') },
  events_default: {
    label: t('Nachrichten senden'),
    hint: t('Höher als 0 = nur ausgewählte Mitglieder dürfen schreiben.'),
    short: t('schreiben'),
  },
  invite: { label: t('Mitglieder einladen'), short: t('einladen') },
  redact: { label: t('Nachrichten anderer löschen'), short: t('Nachrichten löschen') },
  kick: { label: t('Mitglieder kicken'), short: t('kicken') },
  ban: { label: t('Mitglieder bannen'), short: t('bannen') },
  state_default: {
    label: t('Raum-Einstellungen ändern'),
    hint: t('Name, Thema, Bild und Ähnliches, wenn dafür nichts Eigenes festgelegt ist.'),
    short: t('Einstellungen ändern'),
  },
  'notifications.room': { label: t('Alle mit @room benachrichtigen'), short: '@room' },
};

const byName = (a: RoomInfo, b: RoomInfo) => Number(b.isSpace) - Number(a.isSpace) || a.name.localeCompare(b.name);

export function RoomsPage() {
  const [openId, setOpenId] = useState<string | null>(null);
  return openId ? <RoomView key={openId} roomId={openId} onBack={() => setOpenId(null)} /> : <RoomList onOpen={setOpenId} />;
}

// Overview of all of the bot's rooms, grouped by space

function RoomList({ onOpen }: { onOpen(id: string): void }) {
  const { meta, reloadMeta } = useGuild();
  const toast = useToast();
  const [rooms, setRooms] = useState<RoomInfo[] | null>(null);
  const [guilds, setGuilds] = useState<GuildSummary[]>([]);
  const [failed, setFailed] = useState<string | null>(null);
  const [dialog, setDialog] = useState<'create' | 'join' | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [r, g] = await Promise.all([api.get<RoomInfo[]>('/rooms'), api.get<GuildSummary[]>('/guilds')]);
      setRooms(r);
      setGuilds(g);
      setFailed(null);
    } catch (e) {
      setFailed((e as Error).message);
    }
  }, []);
  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 30_000);
    return () => clearInterval(timer);
  }, [load]);

  const run = async (id: string, fn: () => Promise<unknown>, done: string) => {
    setBusy(id);
    try {
      await fn();
      toast.success(done);
      await Promise.all([load(), reloadMeta()]);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const join = (id: string) => run(id, () => api.post('/rooms/join', { room: id }), t('Bot ist dem Raum beigetreten'));
  const takeAdmin = (id: string) => run(id, () => api.post(`/rooms/${enc(id)}/take-admin`), t('Der Bot hat jetzt Admin-Rechte'));

  const admin = !!meta?.synapseAdmin;
  const groups = useMemo(() => {
    const joined = (rooms ?? []).filter((r) => r.joined).sort(byName);
    const inSpace = (r: RoomInfo, id: string) => r.id === id || r.settingsFrom === id || r.settingsOptions.includes(id);
    const inAny = (r: RoomInfo) => guilds.some((g) => inSpace(r, g.id));
    return {
      spaces: guilds.map((g) => ({
        guild: g,
        rooms: joined.filter((r) => inSpace(r, g.id)).sort((a, b) => Number(b.id === g.id) - Number(a.id === g.id)),
      })),
      missing: (rooms ?? []).filter((r) => !r.joined).sort(byName),
      others: joined.filter((r) => !inAny(r) && !r.isDirect),
      direct: joined.filter((r) => !inAny(r) && r.isDirect),
    };
  }, [rooms, guilds]);
  const guildName = (id: string | null) => guilds.find((g) => g.id === id)?.name ?? id ?? '';

  const row = (r: RoomInfo, home: string | null = null) => (
    <RoomRow key={r.id} room={r} home={home} settingsFromName={r.settingsOptions.length > 1 ? guildName(r.settingsFrom) : null}>
      {r.missing.length > 0 && admin && (
        <Button
          small
          variant="secondary"
          loading={busy === r.id}
          onClick={() => void takeAdmin(r.id)}
          title={t('Über die Synapse-Admin-API')}
        >
          <KeyRound size={14} /> {t('Admin-Rechte holen')}
        </Button>
      )}
      <Button small variant="secondary" onClick={() => onOpen(r.id)}>
        <Settings2 size={14} /> {t('Verwalten')}
      </Button>
    </RoomRow>
  );

  return (
    <>
      <PageHeader
        title={t('Räume & Rechte')}
        description={t(
          'Alle Räume und Spaces, in denen der Bot ist, nach Space sortiert. Rechte vergibst du hier als Power-Level, genau wie in Element.',
        )}
        icon={Layers}
        actions={
          <>
            <Button variant="secondary" onClick={() => setDialog('join')}>
              <LogIn size={16} /> {t('Raum beitreten')}
            </Button>
            <Button onClick={() => setDialog('create')}>
              <Plus size={16} /> {t('Raum anlegen')}
            </Button>
          </>
        }
      />
      {failed && !rooms ? (
        <Empty icon={AlertTriangle} title={t('Räume konnten nicht geladen werden')}>
          {failed}
        </Empty>
      ) : !rooms ? (
        <Loading />
      ) : (
        <>
          {groups.spaces.map(({ guild, rooms: list }) => (
            <Card
              key={guild.id}
              title={guild.name}
              description={guild.isSpace ? t('{n} Räume', { n: list.filter((r) => !r.isSpace).length }) : t('Einzelner Raum ohne Space')}
            >
              <div className="list">{list.map((r) => row(r, guild.id))}</div>
            </Card>
          ))}

          {groups.missing.length > 0 && (
            <Card
              title={t('Hier fehlt der Bot')}
              description={t(
                'Diese Räume stehen in einem deiner Spaces, aber der Bot ist nicht Mitglied. Dort antwortet er nicht und moderiert nicht.',
              )}
            >
              <div className="list">
                {groups.missing.map((r) => (
                  <RoomRow key={r.id} room={r}>
                    <Button small variant="secondary" loading={busy === r.id} onClick={() => void join(r.id)}>
                      <LogIn size={14} /> {t('Beitreten')}
                    </Button>
                    {admin && (
                      <Button
                        small
                        variant="ghost"
                        loading={busy === r.id}
                        onClick={() => void takeAdmin(r.id)}
                        title={t('Über die Synapse-Admin-API')}
                      >
                        <KeyRound size={14} /> {t('Als Admin beitreten')}
                      </Button>
                    )}
                  </RoomRow>
                ))}
              </div>
            </Card>
          )}

          {groups.others.length > 0 && (
            <Card title={t('Weitere Räume des Bots')} description={t('Ohne Space. Sie stehen in den Auswahlfeldern der globalen Seiten.')}>
              <div className="list">{groups.others.map((r) => row(r))}</div>
            </Card>
          )}

          {groups.direct.length > 0 && (
            <Card>
              <details>
                <summary>{t('Direktnachrichten ({n})', { n: groups.direct.length })}</summary>
                <div className="list mt">{groups.direct.map((r) => row(r))}</div>
              </details>
            </Card>
          )}

          {admin && <ServerRooms busy={busy} onTake={takeAdmin} onJoin={join} reload={rooms} />}
        </>
      )}

      {dialog === 'create' && (
        <CreateDialog
          spaces={(rooms ?? []).filter((r) => r.isSpace && r.joined)}
          onClose={() => setDialog(null)}
          onDone={async () => {
            setDialog(null);
            await Promise.all([load(), reloadMeta()]);
          }}
        />
      )}
      {dialog === 'join' && (
        <JoinDialog
          onClose={() => setDialog(null)}
          onJoin={async (room) => {
            setDialog(null);
            await join(room);
          }}
        />
      )}
    </>
  );
}

function RoomRow({
  room: r,
  home = null,
  settingsFromName = null,
  children,
}: {
  room: RoomInfo;
  home?: string | null;
  settingsFromName?: string | null;
  children?: ReactNode;
}) {
  const { meta } = useGuild();
  const primaryElsewhere = home !== null && r.settingsOptions.length > 1 && r.settingsFrom !== home;
  return (
    <div className="list-item room-row">
      <span className="room-icon">
        {r.avatarUrl ? <img src={r.avatarUrl} alt="" /> : r.isSpace ? <Layers size={18} /> : <Hash size={18} />}
      </span>
      <div className="list-main">
        <strong>{r.name}</strong>
        {r.alias && <span className="muted small"> {r.alias}</span>}
        <div className="row gap wrap room-badges">
          {r.isSpace && <Badge tone="accent">{r.id === home ? t('Space') : t('Unter-Space')}</Badge>}
          {r.encrypted && (
            <Badge>
              <Lock size={11} /> {t('Verschlüsselt')}
            </Badge>
          )}
          {r.joinRule && <Badge>{JOIN_LABEL[r.joinRule] ?? r.joinRule}</Badge>}
          <span className="muted small">{t('{n} Mitglieder', { n: r.members })}</span>
          {r.joined && <span className="muted small">{t('Bot: {power}', { power: powerLabel(r.botPower) })}</span>}
        </div>
        {r.joined && !r.isDirect && r.missing.length > 0 && (
          <div className="small text-warning">
            {t('Der Bot darf hier nicht: {list}', { list: r.missing.map((a) => ACTION_LABEL[a].short).join(', ') })}
          </div>
        )}
        {primaryElsewhere && (
          <div className="muted small">
            {t('Liegt in mehreren Spaces. Es gelten die Space-Einstellungen von „{space}“; unter „Verwalten“ kannst du das ändern.', {
              space: settingsFromName ?? '?',
            })}
          </div>
        )}
        {!r.joined && !meta?.synapseAdmin && r.joinRule !== 'public' && (
          <div className="muted small">{t('Klappt „Beitreten“ nicht, lade den Bot im Raum ein.')}</div>
        )}
      </div>
      <div className="row-actions">{children}</div>
    </div>
  );
}

function ServerRooms({
  busy,
  onTake,
  onJoin,
  reload,
}: {
  busy: string | null;
  onTake(id: string): Promise<void>;
  onJoin(id: string): Promise<void>;
  reload: unknown;
}) {
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState<string | null>(null);
  const [result, setResult] = useState<{ rooms: ServerRoom[]; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reload ist der Auslöser zum Neuladen von außen
  useEffect(() => {
    if (query === null) return;
    let stale = false;
    api
      .get<{ rooms: ServerRoom[]; total: number }>(`/server-rooms?search=${enc(query)}`)
      .then((r) => {
        if (stale) return;
        setResult(r);
        setError(null);
      })
      .catch((e: Error) => !stale && setError(e.message));
    return () => {
      stale = true;
    };
  }, [query, reload]);

  return (
    <Card
      title={t('Räume auf dem Homeserver')}
      description={t(
        'Nur für Synapse-Admins: Räume, in denen der Bot noch nicht ist. „Als Admin beitreten“ gibt ihm gleich volle Rechte, wenn dort jemand von deinem Homeserver Admin ist.',
      )}
    >
      <form
        className="load-row"
        onSubmit={(e) => {
          e.preventDefault();
          setQuery(search.trim());
        }}
      >
        <input
          className="input"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={t('Name oder Adresse, leer = alle')}
          aria-label={t('Raum suchen')}
        />
        <Button type="submit" small variant="secondary">
          <Search size={15} /> {t('Suchen')}
        </Button>
      </form>
      {error && <div className="alert alert-error mt">{error}</div>}
      {result &&
        !error &&
        (result.rooms.length === 0 ? (
          <p className="muted small mt">{t('Keine Räume gefunden, in denen der Bot nicht schon ist.')}</p>
        ) : (
          <div className="list">
            {result.rooms.map((r) => (
              <div key={r.id} className="list-item">
                <div className="list-main">
                  <strong>{r.name}</strong>
                  <div className="muted small">
                    {[
                      r.alias,
                      r.isSpace ? t('Space') : null,
                      t('{n} Mitglieder', { n: r.members }),
                      r.joinRule ? (JOIN_LABEL[r.joinRule] ?? r.joinRule) : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </div>
                </div>
                <div className="row-actions">
                  {r.joinRule === 'public' && (
                    <Button small variant="secondary" loading={busy === r.id} onClick={() => void onJoin(r.id)}>
                      <LogIn size={14} /> {t('Beitreten')}
                    </Button>
                  )}
                  <Button small variant="ghost" loading={busy === r.id} onClick={() => void onTake(r.id)}>
                    <KeyRound size={14} /> {t('Als Admin beitreten')}
                  </Button>
                </div>
              </div>
            ))}
          </div>
        ))}
    </Card>
  );
}

function JoinDialog({ onClose, onJoin }: { onClose(): void; onJoin(room: string): Promise<void> }) {
  const [room, setRoom] = useState('');
  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    if (!room.trim()) return;
    const link = /matrix\.to\/#\/([^/?\s]+)/.exec(room);
    void onJoin(link ? decodeURIComponent(link[1]!) : room.trim());
  };
  return (
    <Modal
      title={t('Raum beitreten')}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('Abbrechen')}
          </Button>
          <Button onClick={() => submit()} disabled={!room.trim()}>
            {t('Beitreten')}
          </Button>
        </>
      }
    >
      <form onSubmit={submit}>
        <Field label={t('Raum-Adresse oder -ID')} hint={t('Private Räume kann der Bot nur betreten, wenn ihn dort jemand eingeladen hat.')}>
          <TextInput value={room} onChange={setRoom} placeholder="#raum:server.tld" autoFocus />
        </Field>
      </form>
    </Modal>
  );
}

function CreateDialog({ spaces, onClose, onDone }: { spaces: RoomInfo[]; onClose(): void; onDone(): Promise<void> }) {
  const { guildId, meta } = useGuild();
  const toast = useToast();
  const home = meta?.guild.isSpace ? guildId : null;
  const [draft, setDraft] = useState<RoomCreate>({
    name: '',
    topic: '',
    isSpace: false,
    access: home ? 'space' : 'invite',
    encrypted: false,
    parentId: home,
    adminUserIds: [],
  });
  const [saving, setSaving] = useState(false);
  const set = (patch: Partial<RoomCreate>) => setDraft((d) => ({ ...d, ...patch }));

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!draft.name.trim()) return toast.error(t('Bitte einen Namen angeben.'));
    setSaving(true);
    try {
      await api.post('/rooms', { ...draft, encrypted: draft.encrypted && !draft.isSpace });
      toast.success(draft.isSpace ? t('Space angelegt') : t('Raum angelegt'));
      await onDone();
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      title={draft.isSpace ? t('Space anlegen') : t('Raum anlegen')}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('Abbrechen')}
          </Button>
          <Button onClick={() => void submit()} loading={saving} disabled={!draft.name.trim()}>
            {t('Anlegen')}
          </Button>
        </>
      }
    >
      <form className="stack" onSubmit={submit}>
        <Field label={t('Art')}>
          <Select
            value={draft.isSpace ? 'space' : 'room'}
            onChange={(v) => set({ isSpace: v === 'space' })}
            options={[
              { value: 'room', label: t('Raum') },
              { value: 'space', label: t('Space') },
            ]}
          />
        </Field>
        <Field label={t('Name')}>
          <TextInput value={draft.name} onChange={(name) => set({ name })} maxLength={255} autoFocus />
        </Field>
        <Field label={t('Thema (optional)')}>
          <TextInput value={draft.topic} onChange={(topic) => set({ topic })} maxLength={4000} />
        </Field>
        <Field label={t('In diesen Space eintragen')}>
          <select
            className="input select"
            value={draft.parentId ?? ''}
            onChange={(e) =>
              set({
                parentId: e.target.value || null,
                ...(e.target.value ? {} : draft.access === 'space' ? { access: 'invite' as const } : {}),
              })
            }
          >
            <option value="">{t('— kein Space —')}</option>
            {spaces.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('Wer darf beitreten?')}>
          <Select
            value={draft.access}
            onChange={(access) => set({ access })}
            options={[
              ...(draft.parentId ? [{ value: 'space' as const, label: t('Mitglieder des Space') }] : []),
              { value: 'invite' as const, label: t('Nur mit Einladung') },
              { value: 'public' as const, label: t('Öffentlich') },
            ]}
          />
        </Field>
        <Field
          label={t('Administratoren')}
          hint={t('Werden eingeladen und bekommen Power-Level 100. Trag dich hier selbst ein, sonst ist nur der Bot Admin.')}
        >
          <UserListInput values={draft.adminUserIds} onChange={(adminUserIds) => set({ adminUserIds })} max={20} />
        </Field>
        {!draft.isSpace && (
          <Toggle
            checked={draft.encrypted}
            onChange={(encrypted) => set({ encrypted })}
            label={t('Verschlüsseln')}
            description={t('Lässt sich später nicht wieder abschalten.')}
          />
        )}
      </form>
    </Modal>
  );
}

// Single room

type Tab = 'members' | 'power' | 'settings';

function RoomView({ roomId, onBack }: { roomId: string; onBack(): void }) {
  const { reloadMeta, reloadGuilds } = useGuild();
  const toast = useToast();
  const [room, setRoom] = useState<RoomDetail | null>(null);
  const [all, setAll] = useState<RoomInfo[]>([]);
  const [tab, setTab] = useState<Tab>('members');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const path = `/rooms/${enc(roomId)}`;

  const load = useCallback(async () => {
    const [detail, list] = await Promise.all([api.get<RoomDetail>(path), api.get<RoomInfo[]>('/rooms')]);
    setRoom(detail);
    setAll(list);
  }, [path]);
  useEffect(() => {
    load().catch((e: Error) => setFailed(e.message));
  }, [load]);

  const run = async (fn: () => Promise<unknown>, done: string): Promise<boolean> => {
    setBusy(true);
    try {
      await fn();
      toast.success(done);
      await Promise.all([load(), reloadMeta()]);
      return true;
    } catch (e) {
      toast.error((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const leave = async () => {
    setBusy(true);
    try {
      await api.post(`${path}/leave`);
      toast.success(t('Der Bot hat den Raum verlassen'));
      reloadGuilds();
      await reloadMeta();
      onBack();
    } catch (e) {
      toast.error((e as Error).message);
      setBusy(false);
    }
  };

  const back = (
    <Button variant="ghost" onClick={onBack}>
      <ArrowLeft size={16} /> {t('Alle Räume')}
    </Button>
  );
  if (failed && !room) {
    return (
      <Empty icon={AlertTriangle} title={t('Raum konnte nicht geladen werden')}>
        {failed} {back}
      </Empty>
    );
  }
  if (!room) return <Loading />;

  return (
    <>
      <PageHeader title={room.name} description={room.alias ?? room.id} icon={room.isSpace ? Layers : Hash} actions={back} />
      {room.missing.length > 0 && !room.isDirect && (
        <div className="alert alert-warning row between wrap gap">
          <span>
            {t('Der Bot hat hier {power} und darf nicht: {list}. Gib ihm in Element Power-Level 100.', {
              power: powerLabel(room.botPower),
              list: room.missing.map((a) => ACTION_LABEL[a].short).join(', '),
            })}
          </span>
          {room.synapseAdmin && (
            <Button
              small
              variant="secondary"
              loading={busy}
              onClick={() => void run(() => api.post(`${path}/take-admin`), t('Der Bot hat jetzt Admin-Rechte'))}
            >
              <KeyRound size={14} /> {t('Admin-Rechte holen')}
            </Button>
          )}
        </div>
      )}
      <Tabs
        value={tab}
        onChange={setTab}
        tabs={[
          { value: 'members', label: t('Mitglieder') },
          { value: 'power', label: t('Rechte') },
          { value: 'settings', label: t('Einstellungen') },
        ]}
      />
      {tab === 'members' && <Members room={room} path={path} busy={busy} run={run} />}
      {tab === 'power' && <Power key={JSON.stringify(room.power)} room={room} path={path} busy={busy} run={run} />}
      {tab === 'settings' && (
        <RoomSettings
          key={`${room.name}|${room.topic}|${room.joinRule}|${room.historyVisibility}`}
          room={room}
          all={all}
          path={path}
          busy={busy}
          run={run}
          onLeave={leave}
        />
      )}
    </>
  );
}

interface TabProps {
  room: RoomDetail;
  path: string;
  busy: boolean;
  run(fn: () => Promise<unknown>, done: string): Promise<boolean>;
}

function Members({ room, path, busy, run }: TabProps) {
  const { meta, settings } = useGuild();
  const toast = useToast();
  const [query, setQuery] = useState('');
  const [invite, setInvite] = useState('');
  const [limit, setLimit] = useState(50);
  const [confirm, setConfirm] = useState<{ member: RoomMember; action: 'kick' | 'ban' } | null>(null);
  const [level, setLevel] = useState<{ member: RoomMember; power: number } | null>(null);

  const q = query.trim().toLowerCase();
  const list = room.memberList.filter((m) => !q || m.username.toLowerCase().includes(q) || m.userId.toLowerCase().includes(q));
  const act = (m: RoomMember, action: 'invite' | 'kick' | 'ban' | 'unban', done: string) =>
    run(() => api.post(`${path}/members`, { userId: m.userId, action }), done);

  const submitInvite = async (e: FormEvent) => {
    e.preventDefault();
    const id = invite.trim();
    if (!USER_ID_RE.test(id)) return toast.error(t('Bitte eine gültige Matrix-ID eingeben (@name:server.tld).'));
    if (await run(() => api.post(`${path}/members`, { userId: id, action: 'invite' }), t('{name} wurde eingeladen', { name: id })))
      setInvite('');
  };

  return (
    <Card
      title={t('Mitglieder')}
      description={t(
        'Wer ab Power-Level {level} im Space steht, gilt für den Bot als Moderator. Den Wert stellst du unter „Allgemein“ ein.',
        { level: settings?.general.modLevel ?? 50 },
      )}
    >
      <form className="load-row" onSubmit={submitInvite}>
        <input
          className="input"
          value={invite}
          onChange={(e) => setInvite(e.target.value)}
          placeholder="@name:server.tld"
          aria-label={t('Matrix-ID')}
        />
        <Button type="submit" small loading={busy} disabled={!invite.trim()}>
          <UserPlus size={15} /> {t('Einladen')}
        </Button>
      </form>
      <div className="load-row mt">
        <input
          className="input"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t('Mitglied suchen …')}
          aria-label={t('Mitglied suchen …')}
        />
      </div>
      {room.truncated && (
        <p className="muted small">
          {t('Der Raum hat mehr Mitglieder, als hier stehen. Gezeigt werden die mit den meisten Rechten zuerst.')}
        </p>
      )}
      <div className="list">
        {list.slice(0, limit).map((m) => {
          const self = m.userId === meta?.botUserId;
          // Synapse doesn't let anyone change someone who has the same or more power
          const locked = self || m.creator || m.power >= room.botPower || !room.canEdit;
          return (
            <div key={m.userId} className="list-item room-row">
              <span className="room-icon round">
                {m.avatarUrl ? <img src={m.avatarUrl} alt="" /> : (m.username[0] ?? '?').toUpperCase()}
              </span>
              <div className="list-main">
                <strong>{m.username}</strong> {self && <Badge tone="accent">{t('Der Bot')}</Badge>}
                {m.membership === 'invite' && <Badge>{t('Eingeladen')}</Badge>}
                {m.membership === 'knock' && <Badge tone="warning">{t('Möchte beitreten')}</Badge>}
                {m.membership === 'ban' && <Badge tone="danger">{t('Gebannt')}</Badge>}
                <div className="muted small mono">{m.userId}</div>
              </div>
              <div className="row-actions">
                {m.membership !== 'ban' && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={locked}
                    title={
                      m.creator
                        ? t('Ersteller haben unbegrenzte Rechte')
                        : locked && !self
                          ? t('Der Bot kann nur Mitglieder ändern, die weniger Rechte haben als er.')
                          : t('Rechte ändern')
                    }
                    onClick={() => setLevel({ member: m, power: Math.max(0, Math.min(m.power, 100)) })}
                  >
                    {powerLabel(m.power)}
                  </button>
                )}
                {m.membership === 'knock' && (
                  <Button
                    small
                    variant="success"
                    disabled={busy}
                    onClick={() => void act(m, 'invite', t('{name} wurde eingeladen', { name: m.username }))}
                  >
                    {t('Annehmen')}
                  </Button>
                )}
                {!self && m.membership !== 'ban' && m.power < room.botPower && (
                  <>
                    <Button small variant="ghost" disabled={busy} onClick={() => setConfirm({ member: m, action: 'kick' })}>
                      {m.membership === 'join' ? t('Kicken') : m.membership === 'knock' ? t('Ablehnen') : t('Zurückziehen')}
                    </Button>
                    <Button small variant="ghost" disabled={busy} onClick={() => setConfirm({ member: m, action: 'ban' })}>
                      {t('Bannen')}
                    </Button>
                  </>
                )}
                {m.membership === 'ban' && (
                  <Button
                    small
                    variant="ghost"
                    disabled={busy}
                    onClick={() => void act(m, 'unban', t('{name} wurde entbannt', { name: m.username }))}
                  >
                    {t('Entbannen')}
                  </Button>
                )}
              </div>
            </div>
          );
        })}
      </div>
      {list.length === 0 && <p className="muted small">{t('Keine Treffer')}</p>}
      {list.length > limit && (
        <Button small variant="ghost" onClick={() => setLimit(limit + 100)}>
          {t('Mehr anzeigen ({n})', { n: list.length - limit })}
        </Button>
      )}
      {confirm && (
        <Confirm
          text={
            confirm.action === 'ban'
              ? t('{name} aus „{room}“ bannen? Das gilt nur für diesen Raum. Für alle Räume nimm die Seite „Moderation“.', {
                  name: confirm.member.username,
                  room: room.name,
                })
              : t('{name} aus „{room}“ entfernen? Das gilt nur für diesen Raum. Für alle Räume nimm die Seite „Moderation“.', {
                  name: confirm.member.username,
                  room: room.name,
                })
          }
          onCancel={() => setConfirm(null)}
          onConfirm={() => {
            const { member, action } = confirm;
            setConfirm(null);
            void act(
              member,
              action,
              action === 'ban'
                ? t('{name} wurde gebannt', { name: member.username })
                : t('{name} wurde gekickt', { name: member.username }),
            );
          }}
        />
      )}
      {level && (
        <Modal
          title={t('Rechte von {name}', { name: level.member.username })}
          onClose={() => setLevel(null)}
          footer={
            <>
              {level.member.explicit && (
                <Button
                  variant="ghost"
                  loading={busy}
                  onClick={async () => {
                    if (await run(() => api.put(`${path}/power/${enc(level.member.userId)}`, { power: null }), t('Rechte geändert')))
                      setLevel(null);
                  }}
                >
                  {t('Auf Standard zurücksetzen')}
                </Button>
              )}
              <Button
                loading={busy}
                onClick={async () => {
                  if (await run(() => api.put(`${path}/power/${enc(level.member.userId)}`, { power: level.power }), t('Rechte geändert')))
                    setLevel(null);
                }}
              >
                {t('Speichern')}
              </Button>
            </>
          }
        >
          <Field
            label={t('Power-Level')}
            hint={
              room.isSpace
                ? t('Gilt für den Space selbst. In den einzelnen Räumen hat jeder eigene Rechte.')
                : t('Gilt nur in diesem Raum. Was ab welchem Level erlaubt ist, steht im Reiter „Rechte“.')
            }
          >
            <PowerSelect value={level.power} onChange={(power) => setLevel({ ...level, power })} />
          </Field>
          {level.power >= room.botPower && (
            <div className="alert alert-warning">
              {t('Danach kann der Bot dieses Mitglied nicht mehr ändern, weil es gleich viele Rechte hat wie er.')}
            </div>
          )}
        </Modal>
      )}
    </Card>
  );
}

function Power({ room, path, busy, run }: TabProps) {
  const [draft, setDraft] = useState(room.power);
  const changed = POWER_ACTIONS.filter((a) => draft[a] !== room.power[a]);
  const actions = room.isSpace
    ? POWER_ACTIONS.filter((a) => !['events_default', 'redact', 'notifications.room'].includes(a))
    : POWER_ACTIONS;
  return (
    <Card title={t('Wer darf was?')} description={t('Nötiges Power-Level je Aktion. 0 = alle, 50 = Moderatoren, 100 = Administratoren.')}>
      <Grid>
        {actions.map((a) => (
          <Field key={a} label={ACTION_LABEL[a].label} hint={ACTION_LABEL[a].hint}>
            <PowerSelect
              value={draft[a]}
              disabled={!room.canEdit}
              label={ACTION_LABEL[a].label}
              zeroLabel={a === 'users_default' ? undefined : t('Alle (0)')}
              onChange={(v) => setDraft((d) => ({ ...d, [a]: v }))}
            />
          </Field>
        ))}
      </Grid>
      {!room.canEdit && <p className="muted small">{t('Zum Ändern braucht der Bot hier mehr Rechte.')}</p>}
      <Button
        disabled={!changed.length}
        loading={busy}
        onClick={() =>
          void run(() => api.put(`${path}/power`, Object.fromEntries(changed.map((a) => [a, draft[a]]))), t('Rechte geändert'))
        }
      >
        {t('Rechte speichern')}
      </Button>
    </Card>
  );
}

function RoomSettings({ room, all, path, busy, run, onLeave }: TabProps & { all: RoomInfo[]; onLeave(): Promise<void> }) {
  const [name, setName] = useState(room.name);
  const [topic, setTopic] = useState(room.topic ?? '');
  const [joinRule, setJoinRule] = useState(room.joinRule);
  const [history, setHistory] = useState(room.historyVisibility);
  const [addTo, setAddTo] = useState('');
  const [confirm, setConfirm] = useState<'encrypt' | 'leave' | null>(null);
  const nameOf = (id: string) => all.find((r) => r.id === id)?.name ?? id;
  const spaces = all.filter((r) => r.isSpace && r.joined && r.id !== room.id && !room.spaceIds.includes(r.id));

  const patch: RoomUpdate = {
    ...(name.trim() !== room.name ? { name: name.trim() } : {}),
    ...(topic !== (room.topic ?? '') ? { topic } : {}),
    ...(joinRule !== room.joinRule ? { joinRule: joinRule as RoomUpdate['joinRule'] } : {}),
    ...(history !== room.historyVisibility ? { historyVisibility: history as RoomUpdate['historyVisibility'] } : {}),
  };
  const dirty = Object.keys(patch).length > 0;
  const joinOptions = ['public', 'invite', 'knock', ...(room.spaceIds.length || room.joinRule === 'restricted' ? ['restricted'] : [])];
  if (!joinOptions.includes(room.joinRule)) joinOptions.push(room.joinRule);

  return (
    <>
      <Card title={room.isSpace ? t('Space') : t('Raum')}>
        <Field label={t('Name')}>
          <TextInput value={name} onChange={setName} maxLength={255} />
        </Field>
        <Field label={t('Thema')}>
          <TextArea value={topic} onChange={setTopic} maxLength={4000} rows={2} />
        </Field>
        <Grid>
          <Field label={t('Wer darf beitreten?')}>
            <select className="input select" value={joinRule} onChange={(e) => setJoinRule(e.target.value)}>
              {joinOptions.map((j) => (
                <option key={j} value={j}>
                  {JOIN_LABEL[j] ?? j}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t('Wer darf den Verlauf lesen?')}>
            <select className="input select" value={history} onChange={(e) => setHistory(e.target.value)}>
              <option value="world_readable">{t('Jeder, auch ohne Beitritt')}</option>
              <option value="shared">{t('Mitglieder, kompletter Verlauf')}</option>
              <option value="invited">{t('Mitglieder, ab ihrer Einladung')}</option>
              <option value="joined">{t('Mitglieder, ab ihrem Beitritt')}</option>
            </select>
          </Field>
        </Grid>
        {!room.canEdit && <p className="muted small">{t('Zum Ändern braucht der Bot hier mehr Rechte.')}</p>}
        <Button
          disabled={!dirty || !room.canEdit || !name.trim()}
          loading={busy}
          onClick={() => void run(() => api.put(`${path}/settings`, patch), t('Gespeichert'))}
        >
          {t('Speichern')}
        </Button>
      </Card>

      {!room.isSpace && (
        <Card
          title={t('Verschlüsselung')}
          description={
            room.encrypted
              ? t('Dieser Raum ist Ende-zu-Ende-verschlüsselt. Matrix kann das nicht rückgängig machen.')
              : t('Dieser Raum ist nicht verschlüsselt.')
          }
        >
          {!room.encrypted && (
            <Button small variant="secondary" disabled={!room.canEdit || busy} onClick={() => setConfirm('encrypt')}>
              <Lock size={14} /> {t('Verschlüsselung einschalten')}
            </Button>
          )}
        </Card>
      )}

      <Card title={t('Spaces')} description={t('In welchen Spaces der Raum eingetragen ist.')}>
        {room.settingsOptions.length > 1 && (
          <Field
            label={t('Einstellungen kommen von')}
            hint={t(
              'Der Raum liegt in mehreren Spaces. Hier legst du fest, welche Einstellungen gelten (Auto-Moderation, Level, Scanner …). Eigene Befehle aller Spaces funktionieren trotzdem.',
            )}
          >
            <select
              className="input select"
              value={room.settingsFrom ?? ''}
              disabled={busy}
              onChange={(e) => void run(() => api.put(`${path}/settings-from`, { guildId: e.target.value }), t('Gespeichert'))}
            >
              {room.settingsOptions.map((id) => (
                <option key={id} value={id}>
                  {nameOf(id)}
                </option>
              ))}
            </select>
          </Field>
        )}
        {room.spaceIds.length === 0 ? (
          <p className="muted small">{t('Der Raum liegt in keinem Space.')}</p>
        ) : (
          <div className="list">
            {room.spaceIds.map((id) => (
              <div key={id} className="list-item">
                <div className="list-main">
                  <strong>{nameOf(id)}</strong>
                </div>
                <Button
                  small
                  variant="ghost"
                  disabled={busy}
                  onClick={() => void run(() => api.del(`/rooms/${enc(id)}/children/${enc(room.id)}`), t('Aus dem Space entfernt'))}
                >
                  {t('Herausnehmen')}
                </Button>
              </div>
            ))}
          </div>
        )}
        {spaces.length > 0 && (
          <div className="load-row mt">
            <select className="input select" value={addTo} onChange={(e) => setAddTo(e.target.value)} aria-label={t('Space wählen')}>
              <option value="">{t('Space wählen')}</option>
              {spaces.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
            <Button
              small
              variant="secondary"
              disabled={!addTo || busy}
              onClick={async () => {
                if (await run(() => api.put(`/rooms/${enc(addTo)}/children/${enc(room.id)}`, {}), t('In den Space eingetragen')))
                  setAddTo('');
              }}
            >
              {t('Eintragen')}
            </Button>
          </div>
        )}
      </Card>

      <Card
        title={t('Raum verlassen')}
        description={t(
          'Der Bot tritt aus und moderiert hier nicht mehr. Zurück kommt er nur mit einer Einladung oder über „Raum beitreten“.',
        )}
      >
        <Button small variant="danger" disabled={busy} onClick={() => setConfirm('leave')}>
          <DoorOpen size={14} /> {t('Bot austreten lassen')}
        </Button>
      </Card>

      {confirm === 'encrypt' && (
        <Confirm
          text={t(
            'Verschlüsselung in „{name}“ einschalten? Das lässt sich nicht rückgängig machen. Neue Mitglieder sehen ältere Nachrichten dann meist nicht.',
            { name: room.name },
          )}
          confirmLabel={t('Einschalten')}
          onCancel={() => setConfirm(null)}
          onConfirm={() => {
            setConfirm(null);
            void run(() => api.put(`${path}/settings`, { encrypted: true }), t('Verschlüsselung eingeschaltet'));
          }}
        />
      )}
      {confirm === 'leave' && (
        <Confirm
          text={t('Soll der Bot „{name}“ wirklich verlassen?', { name: room.name })}
          confirmLabel={t('Austreten')}
          onCancel={() => setConfirm(null)}
          onConfirm={() => {
            setConfirm(null);
            void onLeave();
          }}
        />
      )}
    </>
  );
}
