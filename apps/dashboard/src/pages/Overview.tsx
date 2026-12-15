import type { BotStatus, DailyStat, GuildOverview, Infraction, SecurityStatus } from '@forseti/shared';
import { AlarmClock, Check, Hand, Hourglass, KeyRound, LayoutDashboard, Lock, type LucideIcon, MessageSquare, PartyPopper, Puzzle, ScanEye, Shield, ShieldAlert, ShieldCheck, Smile, Star, Table2, Ticket, TrendingUp, Trophy, UserPlus, Users, Vote } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, enc } from '../api';
import { BarChart, ChartTable, LineChart } from '../components/Charts';
import { Icon } from '../components/Icon';
import { Badge, Card, Empty, Loading, PageHeader, StatCard, formatNumber, relative } from '../components/ui';
import { useGuild } from '../context';
import { t } from '../i18n';

const MEMBER_COLOR = '#9887ef';
const MESSAGE_COLOR = '#00a888';

const MODULES: { key: string; label: string; icon: LucideIcon; page: string }[] = [
  { key: 'automod', label: t('Auto-Moderation'), icon: Shield, page: 'automod' },
  { key: 'welcome', label: t('Willkommen'), icon: Hand, page: 'welcome' },
  { key: 'leveling', label: t('Level & XP'), icon: Trophy, page: 'leveling' },
  { key: 'tickets', label: t('Tickets'), icon: Ticket, page: 'tickets' },
  { key: 'starboard', label: t('Highlights'), icon: Star, page: 'starboard' },
  { key: 'guard', label: t('Bild-Scanner'), icon: ScanEye, page: 'guard' },
  { key: 'inactivity', label: t('Inaktivität'), icon: Hourglass, page: 'inactivity' },
  { key: 'polls', label: t('Umfragen'), icon: Vote, page: 'polls' },
  { key: 'giveaways', label: t('Gewinnspiele'), icon: PartyPopper, page: 'giveaways' },
  { key: 'reminders', label: t('Erinnerungen'), icon: AlarmClock, page: 'reminders' },
  { key: 'customCommands', label: t('Eigene Befehle'), icon: Puzzle, page: 'custom-commands' },
];

const RANGES = [7, 30, 90] as const;

type AuditItem = Infraction & { username: string; moderatorName: string };

const ACTION_LABEL: Record<string, string> = {
  warn: t('Verwarnung'),
  automod: t('Auto-Mod'),
  mute: t('Stummgeschaltet'),
  unmute: t('Stummschaltung aufgehoben'),
  kick: t('Rauswurf'),
  ban: t('Bann'),
  unban: t('Entbannt'),
};

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const pct = (now: number, before: number) => (before > 0 ? ((now - before) / before) * 100 : null);

export function OverviewPage() {
  const { guildId, meta, settings } = useGuild();
  const [range, setRange] = useState<(typeof RANGES)[number]>(30);
  const [data, setData] = useState<GuildOverview | null>(null);
  const [stats, setStats] = useState<DailyStat[] | null>(null);
  const [trend, setTrend] = useState<DailyStat[] | null>(null);
  const [security, setSecurity] = useState<SecurityStatus | null>(null);
  const [status, setStatus] = useState<BotStatus | null>(null);
  const [audit, setAudit] = useState<AuditItem[] | null>(null);
  const [memberView, setMemberView] = useState<'chart' | 'table'>('chart');
  const [msgView, setMsgView] = useState<'chart' | 'table'>('chart');
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    api.get<GuildOverview>(`/guilds/${enc(guildId)}/overview`).then(setData).catch(() => undefined);
    api.get<DailyStat[]>(`/guilds/${enc(guildId)}/stats?days=14`).then(setTrend).catch(() => undefined);
    api.get<SecurityStatus>('/security').then(setSecurity).catch(() => undefined);
    api.get<BotStatus>('/status').then(setStatus).catch(() => undefined);
    api
      .get<{ items: AuditItem[] }>(`/guilds/${enc(guildId)}/infractions?page=1`)
      .then((r) => setAudit(r.items.slice(0, 6)))
      .catch(() => setAudit([]));
  }, [guildId]);

  useEffect(() => {
    setRefreshing(true);
    api
      .get<DailyStat[]>(`/guilds/${enc(guildId)}/stats?days=${range}`)
      .then(setStats)
      .catch(() => undefined)
      .finally(() => setRefreshing(false));
  }, [guildId, range]);

  if (!data || !stats) return <Loading />;

  const last7 = trend?.slice(-7) ?? [];
  const prev7 = trend?.slice(0, 7) ?? [];
  const msgDelta = pct(sum(last7.map((d) => d.messages)), sum(prev7.map((d) => d.messages)));
  const joinDelta = pct(sum(last7.map((d) => d.joins)), sum(prev7.map((d) => d.joins)));
  const memberWeekAgo = prev7.at(-1)?.memberCount ?? null;
  const memberDelta = memberWeekAgo ? pct(data.memberCount, memberWeekAgo) : null;

  const memberSeries = stats.map((d) => ({ x: d.day, y: d.memberCount }));
  const memberPoints = memberSeries.filter((p) => p.y !== null).length;
  const msgSeries = stats.map((d) => ({ x: d.day, y: d.messages }));
  const rangeMessages = sum(stats.map((d) => d.messages));
  const rangeJoins = sum(stats.map((d) => d.joins));
  const rangeLeaves = sum(stats.map((d) => d.leaves));

  return (
    <>
      <PageHeader title={meta?.guild.name ?? t('Übersicht')} description={t('Alles Wichtige zu deinem Space auf einen Blick.')} icon={LayoutDashboard} />

      <div className="stats">
        <StatCard icon={Users} label={t('Mitglieder')} value={formatNumber(data.memberCount)} delta={memberDelta} />
        <StatCard icon={MessageSquare} label={t('Nachrichten (7 Tage)')} value={formatNumber(sum(last7.map((d) => d.messages)))} delta={msgDelta} tone="info" />
        <StatCard icon={UserPlus} label={t('Neue Mitglieder (7 Tage)')} value={formatNumber(sum(last7.map((d) => d.joins)))} delta={joinDelta} tone="success" />
        <StatCard icon={ShieldAlert} label={t('Mod-Einträge (7 Tage)')} value={data.infractions7d} tone="danger" />
      </div>

      <div className="filter-row" role="group" aria-label={t('Zeitraum')}>
        {RANGES.map((r) => (
          <button key={r} className={`seg ${range === r ? 'active' : ''}`} onClick={() => setRange(r)} aria-pressed={range === r}>
            {range === r && <Check size={14} strokeWidth={3} />}
            {t('Letzte {n} Tage', { n: r })}
          </button>
        ))}
      </div>

      <div className={`grid grid-2 charts ${refreshing ? 'refreshing' : ''}`}>
        <Card
          title={t('Mitgliederwachstum')}
          description={t('Mitgliederzahl pro Tag · {joins} Beitritte, {leaves} Austritte', { joins: rangeJoins, leaves: rangeLeaves })}
          actions={<ViewToggle view={memberView} onChange={setMemberView} />}
        >
          {memberPoints < 2 ? (
            <Empty icon={TrendingUp} title={t('Noch zu wenig Daten')}>
              {t('Der Bot erfasst die Mitgliederzahl ab jetzt täglich. Schau in ein paar Tagen wieder vorbei.')}
            </Empty>
          ) : memberView === 'chart' ? (
            <LineChart data={memberSeries} color={MEMBER_COLOR} unit={t('Mitglieder')} ariaLabel={t('Mitgliederzahl der letzten {n} Tage. Pfeiltasten zeigen einzelne Tage.', { n: range })} />
          ) : (
            <ChartTable data={memberSeries} unit={t('Mitglieder')} />
          )}
        </Card>

        <Card
          title={t('Nachrichtenaktivität')}
          description={t('Nachrichten pro Tag · {n} im Zeitraum', { n: formatNumber(rangeMessages) })}
          actions={<ViewToggle view={msgView} onChange={setMsgView} />}
        >
          {rangeMessages === 0 ? (
            <Empty icon={MessageSquare} title={t('Noch keine Nachrichten erfasst')}>
              {t('Sobald in den Räumen geschrieben wird, erscheint hier die Aktivität.')}
            </Empty>
          ) : msgView === 'chart' ? (
            <BarChart data={msgSeries} color={MESSAGE_COLOR} unit={t('Nachrichten')} ariaLabel={t('Nachrichten pro Tag, letzte {n} Tage. Pfeiltasten zeigen einzelne Tage.', { n: range })} />
          ) : (
            <ChartTable data={msgSeries} unit={t('Nachrichten')} />
          )}
        </Card>
      </div>

      <div className="grid grid-3-1">
        <Card title={t('Letzte Moderations-Einträge')} actions={<a href="#/moderation" className="link small">{t('Alle anzeigen')}</a>}>
          {!audit ? (
            <Loading />
          ) : audit.length === 0 ? (
            <Empty icon={Smile} title={t('Alles ruhig')}>
              {t('Bisher gab es keine Moderationsaktionen.')}
            </Empty>
          ) : (
            <ul className="audit-list">
              {audit.map((i) => (
                <li key={i.id}>
                  <span className={`audit-dot type-${i.type}`} aria-hidden="true" />
                  <div className="audit-main">
                    <div>
                      <strong>{ACTION_LABEL[i.type] ?? i.type}</strong> · {i.username}
                    </div>
                    <div className="muted small">
                      {i.reason || t('Kein Grund angegeben')} · {t('von {name}', { name: i.moderatorName })}
                    </div>
                  </div>
                  <span className="muted small nowrap">{relative(i.createdAt)}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card title={t('Sicherheitsstatus')}>
          {!security ? (
            <Loading />
          ) : (
            <div className="security">
              <div className={`security-badge ${security.cookieSecure ? 'ok' : 'warn'}`}>
                <ShieldCheck size={32} />
                <div>
                  <strong>{security.cookieSecure ? t('Geschützt') : t('Fast geschützt')}</strong>
                  <span className="muted small">{security.cookieSecure ? t('Alle Empfehlungen erfüllt') : t('HTTPS-Cookies noch aus')}</span>
                </div>
              </div>
              <ul className="security-list">
                <li>
                  <ShieldCheck size={16} /> {t('2FA aktiv')} <Badge tone="success">{t('An')}</Badge>
                </li>
                <li>
                  <KeyRound size={16} /> {t('Backup-Codes')}{' '}
                  <Badge tone={security.backupCodesLeft > 3 ? 'default' : 'warning'}>{t('{n} übrig', { n: security.backupCodesLeft })}</Badge>
                </li>
                {status && (
                  <li title={status.encryption.error ?? status.encryption.fingerprint ?? undefined}>
                    <Lock size={16} /> {t('Verschlüsselte Räume')}{' '}
                    <Badge tone={status.encryption.error ? 'danger' : status.encryption.enabled ? 'success' : 'default'}>
                      {status.encryption.error ? t('Fehler') : status.encryption.enabled ? t('An') : t('Aus')}
                    </Badge>
                  </li>
                )}
                <li>
                  <Users size={16} /> {t('Aktive Sitzungen')} <Badge>{security.activeSessions}</Badge>
                </li>
                <li>
                  <Ticket size={16} /> {t('Offene Tickets')} <Badge tone={data.openTickets ? 'warning' : 'default'}>{data.openTickets}</Badge>
                </li>
              </ul>
              <a href="#/account" className="btn btn-secondary btn-sm">
                {t('Konto & Sicherheit')}
              </a>
            </div>
          )}
        </Card>
      </div>

      <div className="grid grid-2">
        <Card title={t('Module')} description={t('Klicke auf ein Modul, um es einzurichten.')}>
          <div className="module-list">
            {MODULES.map((m) => {
              const enabled = (settings?.[m.key as keyof typeof settings] as { enabled?: boolean } | undefined)?.enabled;
              return (
                <a key={m.key} href={`#/${m.page}`} className="module-item">
                  <span className="module-icon">
                    <Icon name={m.icon} size={18} />
                  </span>
                  <span>{m.label}</span>
                  <span className={`pill ${enabled ? 'on' : 'off'}`}>{enabled ? t('Aktiv') : t('Aus')}</span>
                </a>
              );
            })}
          </div>
        </Card>

        <Card title={t('Top-Mitglieder')} description={t('Nach gesammelter XP')} actions={<a href="#/leveling" className="link small">{t('Rangliste')}</a>}>
          {data.topMembers.length === 0 ? (
            <Empty icon={Trophy} title={t('Noch keine XP gesammelt')}>
              {t('Aktiviere das Level-System, damit Aktivität gezählt wird.')}
            </Empty>
          ) : (
            <div className="leader-mini">
              {data.topMembers.map((m) => (
                <div key={m.userId} className="leader-row">
                  <span className={`rank rank-${m.rank}`}>{m.rank}</span>
                  {m.avatarUrl ? <img src={m.avatarUrl} alt="" /> : <span className="avatar-fallback">{m.username[0]}</span>}
                  <span className="leader-name">{m.username}</span>
                  <span className="muted small">{t('Level')} {m.level}</span>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>
    </>
  );
}

function ViewToggle({ view, onChange }: { view: 'chart' | 'table'; onChange(v: 'chart' | 'table'): void }) {
  return (
    <button className="icon-btn" onClick={() => onChange(view === 'chart' ? 'table' : 'chart')} title={view === 'chart' ? t('Als Tabelle anzeigen') : t('Als Diagramm anzeigen')} aria-label={view === 'chart' ? t('Als Tabelle anzeigen') : t('Als Diagramm anzeigen')}>
      {view === 'chart' ? <Table2 size={16} /> : <TrendingUp size={16} />}
    </button>
  );
}
