import type { BotStatus, GuildSummary } from '@forseti/shared';
import {
  AlarmClock,
  AlertTriangle,
  BookOpen,
  Camera,
  Copy,
  Gavel,
  Globe,
  Hand,
  Hourglass,
  Layers,
  LayoutDashboard,
  LogOut,
  type LucideIcon,
  Menu,
  MessageSquareText,
  PartyPopper,
  Pencil,
  Plug,
  Puzzle,
  ScanEye,
  ScrollText,
  Server,
  Settings,
  Shield,
  ShieldCheck,
  Star,
  Ticket,
  Trophy,
  Vote,
  X,
} from 'lucide-react';
import { type ComponentType, lazy, type ReactNode, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { api, onUnauthorized } from './api';
import { RoomScopeProvider } from './components/pickers';
import { useToast } from './components/Toast';
import { Button, Empty, Field, Loading, Modal, TextInput } from './components/ui';
import { GuildProvider, useGuild } from './context';
import { t, tServer } from './i18n';
import { AccountPage } from './pages/Account';
import { LoginPage, SetupPage } from './pages/Auth';
import { AutomodPage } from './pages/Automod';
import { CommandListPage } from './pages/CommandList';
import { CustomCommandsPage } from './pages/CustomCommands';
import { GeneralPage } from './pages/General';
import { GiveawaysPage } from './pages/Giveaways';
import { HomePage, SELECT_GUILD_EVENT } from './pages/Home';
import { InactivityPage } from './pages/Inactivity';
import { LevelingPage } from './pages/Leveling';
import { ModerationPage } from './pages/Moderation';
import { OverviewPage } from './pages/Overview';
import { PollsPage } from './pages/Polls';
import { RemindersPage } from './pages/Reminders';
import { RoomsPage } from './pages/Rooms';
import { StarboardPage } from './pages/Starboard';
import { TicketsPage } from './pages/Tickets';
import { WelcomePage } from './pages/Welcome';

// Große, selten genutzte Seiten erst beim Öffnen laden (hält das Haupt-Bundle klein)
const MessagesPage = lazy(() => import('./pages/Messages').then((m) => ({ default: m.MessagesPage })));
const GuardPage = lazy(() => import('./pages/Guard').then((m) => ({ default: m.GuardPage })));
const PolicyPage = lazy(() => import('./pages/Policy').then((m) => ({ default: m.PolicyPage })));

// global = gilt für alle Spaces (braucht trotzdem einen Space für Raumliste und Einstellungen),
// space = nur für den gewählten Space, standalone = ohne Space (Konto, Homeserver-Übersicht)
type Scope = 'global' | 'space' | 'standalone';

interface NavItem {
  id: string;
  label: string;
  icon: LucideIcon;
  page: ComponentType;
  scope: Scope;
}

interface NavGroup {
  section: string;
  items: NavItem[];
}

const GLOBAL_NAV: NavItem[] = [
  { id: 'home', label: t('Homeserver'), icon: Server, page: HomePage, scope: 'standalone' },
  { id: 'general', label: t('Allgemein'), icon: Settings, page: GeneralPage, scope: 'global' },
  { id: 'rooms', label: t('Räume & Rechte'), icon: Layers, page: RoomsPage, scope: 'global' },
  { id: 'commands', label: t('Befehlsliste'), icon: BookOpen, page: CommandListPage, scope: 'global' },
  { id: 'guard', label: t('Bild-Scanner'), icon: ScanEye, page: GuardPage, scope: 'global' },
  { id: 'policy', label: t('Policy-Listen'), icon: ScrollText, page: PolicyPage, scope: 'global' },
];

const SPACE_NAV: NavGroup[] = [
  {
    section: '',
    items: [{ id: 'overview', label: t('Übersicht'), icon: LayoutDashboard, page: OverviewPage, scope: 'space' }],
  },
  {
    section: t('Moderation'),
    items: [
      { id: 'automod', label: t('Auto-Moderation'), icon: Shield, page: AutomodPage, scope: 'space' },
      { id: 'moderation', label: t('Moderation'), icon: Gavel, page: ModerationPage, scope: 'space' },
      { id: 'inactivity', label: t('Inaktivität'), icon: Hourglass, page: InactivityPage, scope: 'space' },
    ],
  },
  {
    section: t('Community'),
    items: [
      { id: 'welcome', label: t('Willkommen'), icon: Hand, page: WelcomePage, scope: 'space' },
      { id: 'leveling', label: t('Level & XP'), icon: Trophy, page: LevelingPage, scope: 'space' },
      { id: 'tickets', label: t('Tickets'), icon: Ticket, page: TicketsPage, scope: 'space' },
      { id: 'starboard', label: t('Highlights'), icon: Star, page: StarboardPage, scope: 'space' },
    ],
  },
  {
    section: t('Extras'),
    items: [
      { id: 'polls', label: t('Umfragen'), icon: Vote, page: PollsPage, scope: 'space' },
      { id: 'giveaways', label: t('Gewinnspiele'), icon: PartyPopper, page: GiveawaysPage, scope: 'space' },
      { id: 'reminders', label: t('Erinnerungen'), icon: AlarmClock, page: RemindersPage, scope: 'space' },
      { id: 'custom-commands', label: t('Eigene Befehle'), icon: Puzzle, page: CustomCommandsPage, scope: 'space' },
      { id: 'messages', label: t('Nachrichten'), icon: MessageSquareText, page: MessagesPage, scope: 'space' },
    ],
  },
];

const ACCOUNT_NAV: NavItem[] = [
  { id: 'account', label: t('Konto & Sicherheit'), icon: ShieldCheck, page: AccountPage, scope: 'standalone' },
];

const ALL_ITEMS = [...GLOBAL_NAV, ...SPACE_NAV.flatMap((n) => n.items), ...ACCOUNT_NAV];

const readHash = () => window.location.hash.replace(/^#\/?/, '') || 'home';

function usePageRoute(): [string, (id: string) => void] {
  const [page, setPage] = useState(readHash);
  useEffect(() => {
    const onHash = () => setPage(readHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  return [page, (id) => (window.location.hash = `/${id}`)];
}

type AuthState = 'loading' | 'setup' | 'login' | 'in';

export function App() {
  const toast = useToast();
  const [auth, setAuth] = useState<AuthState>('loading');

  const check = useCallback(() => {
    api
      .get<{ setupRequired: boolean; authenticated: boolean }>('/auth/state')
      .then((s) => setAuth(s.setupRequired ? 'setup' : s.authenticated ? 'in' : 'login'))
      .catch(() => setAuth('login'));
  }, []);

  useEffect(() => {
    check();
    return onUnauthorized(() => setAuth('login'));
  }, [check]);

  if (auth === 'loading') return <Loading label={t('Verbinde …')} />;
  if (auth === 'setup') return <SetupPage onDone={() => setAuth('in')} />;
  if (auth === 'login') {
    return (
      <LoginPage
        onLogin={(info) => {
          if (info.usedBackupCode) {
            toast.info(
              t('Backup-Code verwendet. Noch {n} übrig, erzeuge bei Bedarf neue unter „Konto & Sicherheit“.', { n: info.backupCodesLeft }),
            );
          }
          setAuth('in');
        }}
      />
    );
  }
  return <Shell onLogout={() => setAuth('login')} />;
}

function Shell({ onLogout }: { onLogout(): void }) {
  const [status, setStatus] = useState<BotStatus | null>(null);
  const [guilds, setGuilds] = useState<GuildSummary[] | null>(null);
  const [guildId, setGuildId] = useState<string | null>(() => localStorage.getItem('guildId'));
  const [page, setPage] = usePageRoute();
  const [menuOpen, setMenuOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);

  const load = useCallback(async () => {
    const [s, g] = await Promise.all([api.get<BotStatus>('/status'), api.get<GuildSummary[]>('/guilds')]);
    setStatus(s);
    setGuilds(g);
    setGuildId((current) => (current && g.some((x) => x.id === current) ? current : (g[0]?.id ?? null)));
  }, []);

  const reloadGuilds = useCallback(() => void load().catch(() => undefined), [load]);

  useEffect(() => {
    load().catch(() => undefined);
    const timer = setInterval(() => load().catch(() => undefined), 30_000);
    return () => clearInterval(timer);
  }, [load]);

  useEffect(() => {
    if (guildId) localStorage.setItem('guildId', guildId);
  }, [guildId]);

  useEffect(() => {
    const select = (e: Event) => setGuildId((e as CustomEvent<string>).detail);
    window.addEventListener(SELECT_GUILD_EVENT, select);
    return () => window.removeEventListener(SELECT_GUILD_EVENT, select);
  }, []);

  const logout = async () => {
    await api.post('/auth/logout').catch(() => undefined);
    onLogout();
  };

  const current = ALL_ITEMS.find((i) => i.id === page) ?? ALL_ITEMS[0]!;
  const Page = current.page;
  const pageElement = (
    <Suspense fallback={<Loading />}>
      <Page />
    </Suspense>
  );
  const guild = guilds?.find((g) => g.id === guildId);

  const navLink = (item: NavItem) => {
    const ItemIcon = item.icon;
    return (
      <a
        key={item.id}
        href={`#/${item.id}`}
        className={`nav-item ${item.id === current.id ? 'active' : ''}`}
        aria-current={item.id === current.id ? 'page' : undefined}
        onClick={() => {
          setPage(item.id);
          setMenuOpen(false);
        }}
      >
        <ItemIcon size={18} className="nav-icon" aria-hidden="true" />
        <span>{item.label}</span>
      </a>
    );
  };

  return (
    <div className={`shell ${menuOpen ? 'menu-open' : ''}`}>
      <aside className="sidebar">
        <div className="brand">
          <img src="/logo-64.png" alt="" width={40} height={40} />
          <div>
            <strong>{t('Forseti')}</strong>
            <span className={`status-dot ${status?.connected ? 'online' : 'offline'}`}>
              {status?.connected ? t('Online') : t('Offline')}
            </span>
          </div>
          <button type="button" className="icon-btn sidebar-close" onClick={() => setMenuOpen(false)} aria-label={t('Menü schließen')}>
            <X size={18} />
          </button>
        </div>

        <nav>
          <div className="nav-block nav-block-global">
            <div className="nav-block-head">
              <Globe size={14} aria-hidden="true" />
              <span>{t('Global')}</span>
              <span className="nav-block-note">{t('alle Spaces')}</span>
            </div>
            {GLOBAL_NAV.map(navLink)}
          </div>

          <div className="nav-block nav-block-space">
            <div className="nav-block-head">
              <Layers size={14} aria-hidden="true" />
              <span>{t('Space')}</span>
              <span className="nav-block-note">{t('nur dieser')}</span>
            </div>
            {guilds && guilds.length > 0 && (
              <div className="guild-select">
                {guild?.iconUrl ? <img src={guild.iconUrl} alt="" /> : <span className="guild-initial">{guild?.name[0] ?? '?'}</span>}
                <select value={guildId ?? ''} onChange={(e) => setGuildId(e.target.value)} aria-label={t('Space wählen')}>
                  {guilds.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
            {SPACE_NAV.map((group) => (
              <div key={group.section || 'top'} className="nav-group">
                {group.section && <div className="nav-section">{group.section}</div>}
                {group.items.map(navLink)}
              </div>
            ))}
          </div>

          <div className="nav-group">
            <div className="nav-section">{t('Dashboard')}</div>
            {ACCOUNT_NAV.map(navLink)}
          </div>
        </nav>

        <div className="sidebar-foot">
          {status?.user && (
            <button type="button" className="bot-user" onClick={() => setProfileOpen(true)} title={t('Profil des Bots bearbeiten')}>
              {status.user.avatarUrl ? <img src={status.user.avatarUrl} alt="" /> : <img src="/logo-64.png" alt="" />}
              <div>
                <strong title={status.user.id}>{status.user.username}</strong>
                <span className="muted small">v{status.version}</span>
              </div>
              <Pencil size={14} className="bot-user-edit" aria-hidden="true" />
            </button>
          )}
          <button type="button" className="icon-btn" onClick={logout} title={t('Abmelden')} aria-label={t('Abmelden')}>
            <LogOut size={18} />
          </button>
        </div>
      </aside>
      <div className="sidebar-scrim" onClick={() => setMenuOpen(false)} aria-hidden="true" />

      <main className="content">
        <div className="topbar">
          <button type="button" className="icon-btn menu-toggle" onClick={() => setMenuOpen(true)} aria-label={t('Menü öffnen')}>
            <Menu size={20} />
          </button>
          <div className="topbar-title">
            {current.scope === 'global' || current.id === 'home' ? (
              <>
                <span className="scope-tag">
                  <Globe size={13} aria-hidden="true" /> {t('Global')}
                </span>
                <span className="muted">/</span>
              </>
            ) : (
              guild &&
              current.scope === 'space' && (
                <>
                  <span className="muted">{guild.name}</span>
                  <span className="muted">/</span>
                </>
              )
            )}
            <strong>{current.label}</strong>
          </div>
        </div>
        <div className="content-inner">
          {current.scope === 'standalone' ? (
            pageElement
          ) : !guilds ? (
            <Loading />
          ) : !guildId ? (
            <NoGuilds status={status} />
          ) : (
            <GuildProvider guildId={guildId} key={guildId} reloadGuilds={reloadGuilds}>
              {current.scope === 'space' &&
                guild?.warnings.map((w) => (
                  <div key={w} className="alert alert-error">
                    {tServer(w)}
                  </div>
                ))}
              <RoomScopeProvider value={current.scope === 'global' ? 'global' : 'space'}>
                <GuildGate>{pageElement}</GuildGate>
              </RoomScopeProvider>
            </GuildProvider>
          )}
        </div>
      </main>
      {profileOpen && status?.user && (
        <BotProfileDialog user={status.user} onClose={() => setProfileOpen(false)} onSaved={() => void load().catch(() => undefined)} />
      )}
    </div>
  );
}

// Profil des Bots: Bild und Anzeigename gelten in allen Räumen
function BotProfileDialog({ user, onClose, onSaved }: { user: NonNullable<BotStatus['user']>; onClose(): void; onSaved(): void }) {
  const toast = useToast();
  const [name, setName] = useState(user.displayName ?? '');
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!file) return setPreview(null);
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const nameChanged = name.trim() !== (user.displayName ?? '') && name.trim() !== '';
  const pick = (f: File | undefined) => {
    if (!f) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(f.type)) return toast.error(t('Bitte ein PNG-, JPEG- oder WebP-Bild wählen.'));
    if (f.size > 8 * 1024 * 1024) return toast.error(t('Das Bild ist zu groß (max. 8 MB).'));
    setFile(f);
  };

  const save = async () => {
    setSaving(true);
    try {
      if (file) await api.upload('/bot/avatar', file);
      if (nameChanged) await api.put('/bot/displayname', { displayName: name.trim() });
      toast.success(t('Profil gespeichert'));
      onSaved();
      onClose();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      title={t('Profil des Bots')}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('Abbrechen')}
          </Button>
          <Button loading={saving} disabled={!file && !nameChanged} onClick={() => void save()}>
            {t('Speichern')}
          </Button>
        </>
      }
    >
      <div className="profile-edit">
        <button type="button" className="profile-avatar" onClick={() => input.current?.click()} title={t('Profilbild ändern')}>
          <img src={preview ?? user.avatarUrl ?? '/logo-192.png'} alt="" />
          <span className="profile-avatar-overlay">
            <Camera size={20} aria-hidden="true" />
          </span>
        </button>
        <input ref={input} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(e) => pick(e.target.files?.[0])} />
        <div className="profile-fields">
          <Field
            label={t('Anzeigename')}
            hint={t('So heißt der Bot in allen Räumen. Matrix-Clients zeigen die Änderung nach wenigen Sekunden.')}
          >
            <TextInput value={name} onChange={setName} maxLength={100} placeholder={user.id} />
          </Field>
          <div className="muted small mono">{user.id}</div>
          <div className="row gap wrap mt">
            <Button small variant="secondary" onClick={() => input.current?.click()}>
              <Camera size={14} /> {t('Bild wählen')}
            </Button>
            {file && (
              <Button small variant="ghost" onClick={() => setFile(null)}>
                {t('Auswahl verwerfen')}
              </Button>
            )}
          </div>
          <p className="muted small">{t('PNG, JPEG oder WebP, höchstens 8 MB. Quadratische Bilder sehen am besten aus.')}</p>
        </div>
      </div>
    </Modal>
  );
}

function GuildGate({ children }: { children: ReactNode }) {
  const { loading, error, settings, meta } = useGuild();
  if (loading) return <Loading />;
  if (error || !settings || !meta)
    return (
      <Empty icon={AlertTriangle} title={t('Space konnte nicht geladen werden')}>
        {error}
      </Empty>
    );
  return <>{children}</>;
}

function NoGuilds({ status }: { status: BotStatus | null }) {
  const toast = useToast();
  if (!status?.connected) {
    return (
      <Empty icon={Plug} title={t('Der Bot ist nicht verbunden')}>
        {t('Prüfe MATRIX_HOMESERVER_URL, MATRIX_USER und MATRIX_PASSWORD in der .env und sieh in die Logs (docker compose logs -f bot).')}
      </Empty>
    );
  }
  const botId = status.user?.id;
  return (
    <div className="invite-box">
      <img src="/logo-192.png" alt="" width={96} height={96} />
      <h2>{t('Der Bot ist noch in keinem Raum')}</h2>
      <p className="muted small">{t('Am besten lädst du ihn in deinen Space ein. Ein einzelner Raum ohne Space funktioniert auch.')}</p>
      <ol className="steps">
        <li>{t('Öffne deinen Space in Element (oder einem anderen Matrix-Client) und lade den Bot mit seiner Matrix-ID ein.')}</li>
        <li>
          {t(
            'Gib ihm im Space und in allen Räumen Power-Level 100 („Administrator“), damit er moderieren, Räume anlegen und stummschalten kann.',
          )}
        </li>
        <li>{t('Komm hierher zurück. Der Space erscheint spätestens nach 30 Sekunden automatisch.')}</li>
      </ol>
      {botId && (
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => void navigator.clipboard?.writeText(botId).then(() => toast.success(t('Matrix-ID kopiert')))}
        >
          <Copy size={18} /> {botId}
        </button>
      )}
      <p className="muted small">
        {t('Der Bot nimmt nur Einladungen an, die MATRIX_INVITES in der .env erlaubt (Standard: alle Konten deines Homeservers).')}
      </p>
    </div>
  );
}
