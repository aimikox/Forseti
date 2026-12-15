import type { BotStatus, GuildSummary } from '@forseti/shared';
import { AlarmClock, AlertTriangle, BookOpen, Copy, Gavel, Hand, Hourglass, Layers, LayoutDashboard, LogOut, type LucideIcon, Menu, MessageSquareText, PartyPopper, Plug, Puzzle, ScanEye, ScrollText, Settings, Shield, ShieldCheck, Star, Ticket, Trophy, Vote, X } from 'lucide-react';
import { Suspense, lazy, useCallback, useEffect, useState, type ComponentType, type ReactNode } from 'react';
import { api, onUnauthorized } from './api';
import { useToast } from './components/Toast';
import { Empty, Loading } from './components/ui';
import { GuildProvider, useGuild } from './context';
import { AccountPage } from './pages/Account';
import { LoginPage, SetupPage } from './pages/Auth';
import { AutomodPage } from './pages/Automod';
import { CommandListPage } from './pages/CommandList';
import { CustomCommandsPage } from './pages/CustomCommands';
import { GeneralPage } from './pages/General';
import { GiveawaysPage } from './pages/Giveaways';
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
import { t, tServer } from './i18n';

// Große, selten genutzte Seiten erst beim Öffnen laden (hält das Haupt-Bundle klein)
const MessagesPage = lazy(() => import('./pages/Messages').then((m) => ({ default: m.MessagesPage })));
const GuardPage = lazy(() => import('./pages/Guard').then((m) => ({ default: m.GuardPage })));
const PolicyPage = lazy(() => import('./pages/Policy').then((m) => ({ default: m.PolicyPage })));

interface NavItem {
  id: string;
  label: string;
  icon: LucideIcon;
  page: ComponentType;
  global?: boolean;
}

const NAV: { section: string; items: NavItem[] }[] = [
  {
    section: t('Space'),
    items: [
      { id: 'overview', label: t('Übersicht'), icon: LayoutDashboard, page: OverviewPage },
      { id: 'general', label: t('Allgemein'), icon: Settings, page: GeneralPage },
      { id: 'rooms', label: t('Räume & Rechte'), icon: Layers, page: RoomsPage },
      { id: 'commands', label: t('Befehlsliste'), icon: BookOpen, page: CommandListPage },
    ],
  },
  {
    section: t('Moderation'),
    items: [
      { id: 'automod', label: t('Auto-Moderation'), icon: Shield, page: AutomodPage },
      { id: 'moderation', label: t('Moderation'), icon: Gavel, page: ModerationPage },
      { id: 'policy', label: t('Policy-Listen'), icon: ScrollText, page: PolicyPage },
      { id: 'guard', label: t('Bild-Scanner'), icon: ScanEye, page: GuardPage },
      { id: 'inactivity', label: t('Inaktivität'), icon: Hourglass, page: InactivityPage },
    ],
  },
  {
    section: t('Community'),
    items: [
      { id: 'welcome', label: t('Willkommen'), icon: Hand, page: WelcomePage },
      { id: 'leveling', label: t('Level & XP'), icon: Trophy, page: LevelingPage },
      { id: 'tickets', label: t('Tickets'), icon: Ticket, page: TicketsPage },
      { id: 'starboard', label: t('Highlights'), icon: Star, page: StarboardPage },
    ],
  },
  {
    section: t('Extras'),
    items: [
      { id: 'polls', label: t('Umfragen'), icon: Vote, page: PollsPage },
      { id: 'giveaways', label: t('Gewinnspiele'), icon: PartyPopper, page: GiveawaysPage },
      { id: 'reminders', label: t('Erinnerungen'), icon: AlarmClock, page: RemindersPage },
      { id: 'custom-commands', label: t('Eigene Befehle'), icon: Puzzle, page: CustomCommandsPage },
      { id: 'messages', label: t('Nachrichten'), icon: MessageSquareText, page: MessagesPage },
    ],
  },
  {
    section: t('Dashboard'),
    items: [{ id: 'account', label: t('Konto & Sicherheit'), icon: ShieldCheck, page: AccountPage, global: true }],
  },
];

const ALL_ITEMS = NAV.flatMap((n) => n.items);

function usePageRoute(): [string, (id: string) => void] {
  const read = () => window.location.hash.replace(/^#\/?/, '') || 'overview';
  const [page, setPage] = useState(read);
  useEffect(() => {
    const onHash = () => setPage(read());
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
            toast.info(t('Backup-Code verwendet. Noch {n} übrig, erzeuge bei Bedarf neue unter „Konto & Sicherheit“.', { n: info.backupCodesLeft }));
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

  return (
    <div className={`shell ${menuOpen ? 'menu-open' : ''}`}>
      <aside className="sidebar">
        <div className="brand">
          <img src="/logo-64.png" alt="" width={40} height={40} />
          <div>
            <strong>{t('Forseti')}</strong>
            <span className={`status-dot ${status?.connected ? 'online' : 'offline'}`}>{status?.connected ? t('Online') : t('Offline')}</span>
          </div>
          <button className="icon-btn sidebar-close" onClick={() => setMenuOpen(false)} aria-label={t('Menü schließen')}>
            <X size={18} />
          </button>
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

        <nav>
          {NAV.map((group) => (
            <div key={group.section} className="nav-group">
              <div className="nav-section">{group.section}</div>
              {group.items.map((item) => {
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
              })}
            </div>
          ))}
        </nav>

        <div className="sidebar-foot">
          {status?.user && (
            <div className="bot-user">
              {status.user.avatarUrl ? <img src={status.user.avatarUrl} alt="" /> : <img src="/logo-64.png" alt="" />}
              <div>
                <strong title={status.user.id}>{status.user.username}</strong>
                <span className="muted small">v{status.version}</span>
              </div>
            </div>
          )}
          <button className="icon-btn" onClick={logout} title={t('Abmelden')} aria-label={t('Abmelden')}>
            <LogOut size={18} />
          </button>
        </div>
      </aside>
      <div className="sidebar-scrim" onClick={() => setMenuOpen(false)} aria-hidden="true" />

      <main className="content">
        <div className="topbar">
          <button className="icon-btn menu-toggle" onClick={() => setMenuOpen(true)} aria-label={t('Menü öffnen')}>
            <Menu size={20} />
          </button>
          <div className="topbar-title">
            {guild && !current.global && (
              <>
                <span className="muted">{guild.name}</span>
                <span className="muted">/</span>
              </>
            )}
            <strong>{current.label}</strong>
          </div>
        </div>
        <div className="content-inner">
          {current.global ? (
            pageElement
          ) : !guilds ? (
            <Loading />
          ) : !guildId ? (
            <NoGuilds status={status} />
          ) : (
            <GuildProvider guildId={guildId} key={guildId} reloadGuilds={reloadGuilds}>
              {guild?.warnings.map((w) => (
                <div key={w} className="alert alert-error">
                  {tServer(w)}
                </div>
              ))}
              <GuildGate>{pageElement}</GuildGate>
            </GuildProvider>
          )}
        </div>
      </main>
    </div>
  );
}

function GuildGate({ children }: { children: ReactNode }) {
  const { loading, error, settings, meta } = useGuild();
  if (loading) return <Loading />;
  if (error || !settings || !meta) return <Empty icon={AlertTriangle} title={t('Space konnte nicht geladen werden')}>{error}</Empty>;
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
        <li>{t('Gib ihm im Space und in allen Räumen Power-Level 100 („Administrator“), damit er moderieren, Räume anlegen und stummschalten kann.')}</li>
        <li>{t('Komm hierher zurück. Der Space erscheint spätestens nach 30 Sekunden automatisch.')}</li>
      </ol>
      {botId && (
        <button className="btn btn-primary" onClick={() => void navigator.clipboard?.writeText(botId).then(() => toast.success(t('Matrix-ID kopiert')))}>
          <Copy size={18} /> {botId}
        </button>
      )}
      <p className="muted small">{t('Der Bot nimmt nur Einladungen an, die MATRIX_INVITES in der .env erlaubt (Standard: alle Konten deines Homeservers).')}</p>
    </div>
  );
}
