import type { BotStatus, DailyStat, HomeOverview, SecurityStatus } from '@forseti/shared';
import {
  AlertTriangle,
  Check,
  Clock,
  Hash,
  KeyRound,
  Layers,
  Lock,
  MessageSquare,
  Server,
  ShieldAlert,
  ShieldCheck,
  Smile,
  Ticket,
  TrendingUp,
  Users,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '../api';
import { BarChart, ChartTable, LineChart } from '../components/Charts';
import { Badge, Card, Empty, formatNumber, Loading, PageHeader, relative, StatCard } from '../components/ui';
import { t } from '../i18n';
import { ACTION_LABEL, ViewToggle } from './Overview';

const MEMBER_COLOR = '#9887ef';
const MESSAGE_COLOR = '#00a888';
const RANGES = [7, 30, 90] as const;

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

// Wechselt in der Seitenleiste auf einen Space und öffnet dessen Übersicht
export const SELECT_GUILD_EVENT = 'forseti:select-guild';
const openSpace = (id: string) => {
  window.dispatchEvent(new CustomEvent(SELECT_GUILD_EVENT, { detail: id }));
  window.location.hash = '/overview';
};

function uptime(seconds: number): string {
  const d = Math.floor(seconds / 86_400);
  const h = Math.floor((seconds % 86_400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return d ? t('{d} Tg. {h} Std.', { d, h }) : h ? t('{h} Std. {m} Min.', { h, m }) : t('{m} Min.', { m });
}

export function HomePage() {
  const [data, setData] = useState<HomeOverview | null>(null);
  const [status, setStatus] = useState<BotStatus | null>(null);
  const [security, setSecurity] = useState<SecurityStatus | null>(null);
  const [range, setRange] = useState<(typeof RANGES)[number]>(30);
  const [stats, setStats] = useState<DailyStat[] | null>(null);
  const [memberView, setMemberView] = useState<'chart' | 'table'>('chart');
  const [msgView, setMsgView] = useState<'chart' | 'table'>('chart');
  const [failed, setFailed] = useState<string | null>(null);

  useEffect(() => {
    api
      .get<HomeOverview>('/home/overview')
      .then(setData)
      .catch((e: Error) => setFailed(e.message));
    api
      .get<BotStatus>('/status')
      .then(setStatus)
      .catch(() => undefined);
    api
      .get<SecurityStatus>('/security')
      .then(setSecurity)
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    api
      .get<DailyStat[]>(`/home/stats?days=${range}`)
      .then(setStats)
      .catch(() => undefined);
  }, [range]);

  if (failed && !data) {
    return (
      <Empty icon={AlertTriangle} title={t('Übersicht konnte nicht geladen werden')}>
        {failed}
      </Empty>
    );
  }
  if (!data || !stats) return <Loading />;

  const spaces = data.spaces;
  const members = sum(spaces.map((s) => s.memberCount));
  const memberSeries = stats.map((d) => ({ x: d.day, y: d.memberCount }));
  const memberPoints = memberSeries.filter((p) => p.y !== null).length;
  const msgSeries = stats.map((d) => ({ x: d.day, y: d.messages }));
  const rangeMessages = sum(stats.map((d) => d.messages));
  const openTickets = sum(spaces.map((s) => s.openTickets));

  return (
    <>
      <PageHeader
        title={t('Homeserver')}
        description={t('Alle Spaces des Bots zusammen. Einzelheiten zu einem Space findest du in seiner eigenen Übersicht.')}
        icon={Server}
      />

      <div className="stats">
        <StatCard icon={Layers} label={t('Spaces')} value={formatNumber(spaces.length)} />
        <StatCard icon={Users} label={t('Mitglieder (alle Spaces)')} value={formatNumber(members)} tone="info" />
        <StatCard
          icon={MessageSquare}
          label={t('Nachrichten (7 Tage)')}
          value={formatNumber(sum(spaces.map((s) => s.messages7d)))}
          tone="success"
        />
        <StatCard
          icon={ShieldAlert}
          label={t('Mod-Einträge (7 Tage)')}
          value={formatNumber(sum(spaces.map((s) => s.infractions7d)))}
          tone="danger"
        />
      </div>

      <Card title={t('Spaces')} description={t('Klicke auf einen Space, um ihn in der Seitenleiste auszuwählen.')}>
        {spaces.length === 0 ? (
          <Empty icon={Layers} title={t('Der Bot ist noch in keinem Space')} />
        ) : (
          <div className="table-wrap">
            <table className="table home-spaces">
              <thead>
                <tr>
                  <th>{t('Space')}</th>
                  <th className="num">{t('Mitglieder')}</th>
                  <th className="num">{t('Räume')}</th>
                  <th className="num">{t('Nachrichten (7 T.)')}</th>
                  <th className="num">{t('Beitritte (7 T.)')}</th>
                  <th className="num">{t('Mod-Einträge (7 T.)')}</th>
                  <th className="num">{t('Offene Tickets')}</th>
                </tr>
              </thead>
              <tbody>
                {spaces.map((s) => (
                  <tr key={s.id} className="clickable" onClick={() => openSpace(s.id)}>
                    <td>
                      <span className="home-space-name">
                        {s.iconUrl ? <img src={s.iconUrl} alt="" /> : <span className="guild-initial">{s.name[0] ?? '?'}</span>}
                        {/* biome-ignore lint/a11y/useValidAnchor: echter Link, der vorher noch den Space auswählt */}
                        <a
                          href="#/overview"
                          onClick={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            openSpace(s.id);
                          }}
                        >
                          {s.name}
                        </a>
                        {!s.isSpace && <Badge>{t('Einzelner Raum')}</Badge>}
                        {s.warnings > 0 && (
                          <Badge tone="warning">
                            <AlertTriangle size={11} /> {t('{n} Hinweise', { n: s.warnings })}
                          </Badge>
                        )}
                      </span>
                    </td>
                    <td className="num">{formatNumber(s.memberCount)}</td>
                    <td className="num">{s.rooms}</td>
                    <td className="num">{formatNumber(s.messages7d)}</td>
                    <td className="num">{s.joins7d}</td>
                    <td className="num">{s.infractions7d}</td>
                    <td className="num">{s.openTickets}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <div className="filter-row" role="group" aria-label={t('Zeitraum')}>
        {RANGES.map((r) => (
          <button
            type="button"
            key={r}
            className={`seg ${range === r ? 'active' : ''}`}
            onClick={() => setRange(r)}
            aria-pressed={range === r}
          >
            {range === r && <Check size={14} strokeWidth={3} />}
            {t('Letzte {n} Tage', { n: r })}
          </button>
        ))}
      </div>

      <div className="grid grid-2 charts">
        <Card
          title={t('Mitglieder aller Spaces')}
          description={t('Wer in mehreren Spaces ist, zählt mehrfach.')}
          actions={<ViewToggle view={memberView} onChange={setMemberView} />}
        >
          {memberPoints < 2 ? (
            <Empty icon={TrendingUp} title={t('Noch zu wenig Daten')}>
              {t('Der Bot erfasst die Mitgliederzahl ab jetzt täglich. Schau in ein paar Tagen wieder vorbei.')}
            </Empty>
          ) : memberView === 'chart' ? (
            <LineChart
              data={memberSeries}
              color={MEMBER_COLOR}
              unit={t('Mitglieder')}
              ariaLabel={t('Mitgliederzahl der letzten {n} Tage. Pfeiltasten zeigen einzelne Tage.', { n: range })}
            />
          ) : (
            <ChartTable data={memberSeries} unit={t('Mitglieder')} />
          )}
        </Card>
        <Card
          title={t('Nachrichten aller Spaces')}
          description={t('Nachrichten pro Tag · {n} im Zeitraum', { n: formatNumber(rangeMessages) })}
          actions={<ViewToggle view={msgView} onChange={setMsgView} />}
        >
          {rangeMessages === 0 ? (
            <Empty icon={MessageSquare} title={t('Noch keine Nachrichten erfasst')}>
              {t('Sobald in den Räumen geschrieben wird, erscheint hier die Aktivität.')}
            </Empty>
          ) : msgView === 'chart' ? (
            <BarChart
              data={msgSeries}
              color={MESSAGE_COLOR}
              unit={t('Nachrichten')}
              ariaLabel={t('Nachrichten pro Tag, letzte {n} Tage. Pfeiltasten zeigen einzelne Tage.', { n: range })}
            />
          ) : (
            <ChartTable data={msgSeries} unit={t('Nachrichten')} />
          )}
        </Card>
      </div>

      <div className="grid grid-3-1">
        <Card title={t('Letzte Moderations-Einträge')} description={t('Aus allen Spaces')}>
          {data.recentInfractions.length === 0 ? (
            <Empty icon={Smile} title={t('Alles ruhig')}>
              {t('Bisher gab es keine Moderationsaktionen.')}
            </Empty>
          ) : (
            <ul className="audit-list">
              {data.recentInfractions.map((i) => (
                <li key={i.id}>
                  <span className={`audit-dot type-${i.type}`} aria-hidden="true" />
                  <div className="audit-main">
                    <div>
                      <strong>{ACTION_LABEL[i.type] ?? i.type}</strong> · {i.username} <span className="muted small">· {i.spaceName}</span>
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

        <Card title={t('Bot & Sicherheit')}>
          {!security ? (
            <Loading />
          ) : (
            <div className="security">
              <div className={`security-badge ${security.cookieSecure ? 'ok' : 'warn'}`}>
                <ShieldCheck size={32} />
                <div>
                  <strong>{security.cookieSecure ? t('Geschützt') : t('Fast geschützt')}</strong>
                  <span className="muted small">
                    {security.cookieSecure ? t('Alle Empfehlungen erfüllt') : t('HTTPS-Cookies noch aus')}
                  </span>
                </div>
              </div>
              <ul className="security-list">
                {status && (
                  <li>
                    <Clock size={16} /> {t('Läuft seit')} <Badge>{uptime(status.uptimeSeconds)}</Badge>
                  </li>
                )}
                <li>
                  <Hash size={16} /> {t('Räume des Bots')} <Badge>{data.rooms}</Badge>
                </li>
                <li>
                  <ShieldCheck size={16} /> {t('2FA aktiv')} <Badge tone="success">{t('An')}</Badge>
                </li>
                <li>
                  <KeyRound size={16} /> {t('Backup-Codes')}{' '}
                  <Badge tone={security.backupCodesLeft > 3 ? 'default' : 'warning'}>
                    {t('{n} übrig', { n: security.backupCodesLeft })}
                  </Badge>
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
                  <Ticket size={16} /> {t('Offene Tickets')} <Badge tone={openTickets ? 'warning' : 'default'}>{openTickets}</Badge>
                </li>
              </ul>
              <a href="#/account" className="btn btn-secondary btn-sm">
                {t('Konto & Sicherheit')}
              </a>
            </div>
          )}
        </Card>
      </div>
    </>
  );
}
