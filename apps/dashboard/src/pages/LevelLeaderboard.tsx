import type { LeaderboardDetail, LeaderboardPage, LevelEntry, LevelReward } from '@forseti/shared';
import { ChevronLeft, ChevronRight, Crown, Gift, MessageSquare, RotateCcw, Search, Sparkles, Trophy, Users } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { api, enc } from '../api';
import { useRoomName } from '../components/pickers';
import { useToast } from '../components/Toast';
import {
  Badge,
  Button,
  Card,
  Confirm,
  Empty,
  Field,
  formatDate,
  formatNumber,
  Loading,
  Modal,
  NumberInput,
  relative,
  StatCard,
} from '../components/ui';
import { useGuild } from '../context';
import { locale, t } from '../i18n';

const PAGE_SIZE = 25;

function Avatar({ url, name, size = 40 }: { url: string | null; name: string; size?: number }) {
  return url ? (
    <img src={url} alt="" className="avatar" width={size} height={size} />
  ) : (
    <span className="avatar avatar-fallback" style={{ width: size, height: size }}>
      {name[0]?.toUpperCase() ?? '?'}
    </span>
  );
}

const pctOf = (e: Pick<LevelEntry, 'levelXp' | 'levelXpNeeded'>) =>
  e.levelXpNeeded > 0 ? Math.round((e.levelXp / e.levelXpNeeded) * 100) : 0;

export function Leaderboard() {
  const { guildId } = useGuild();
  const toast = useToast();
  const [data, setData] = useState<LeaderboardPage | null>(null);
  const [page, setPage] = useState(1);
  const [filter, setFilter] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [confirmAll, setConfirmAll] = useState(false);

  const load = useCallback(async () => {
    setData(await api.get<LeaderboardPage>(`/guilds/${enc(guildId)}/leaderboard?page=${page}&limit=${PAGE_SIZE}`));
  }, [guildId, page]);

  useEffect(() => {
    load().catch((e: Error) => toast.error(e.message));
  }, [load, toast]);

  const resetAll = async () => {
    setConfirmAll(false);
    try {
      await api.del(`/guilds/${enc(guildId)}/levels`);
      toast.success(t('Alle XP zurückgesetzt'));
      setPage(1);
      await load();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  if (!data) return <Loading />;
  const pages = Math.max(1, Math.ceil(data.total / PAGE_SIZE));
  const podium = page === 1 && !filter ? data.items.slice(0, 3) : [];
  const rows = data.items.filter((e) => !filter || e.username.toLowerCase().includes(filter.toLowerCase()));

  return (
    <>
      <div className="stats">
        <StatCard icon={Users} label={t('Mitglieder in der Rangliste')} value={formatNumber(data.summary.ranked)} />
        <StatCard icon={Sparkles} label={t('XP gesamt')} value={formatNumber(data.summary.totalXp)} tone="info" />
        <StatCard icon={Trophy} label={t('Höchstes Level')} value={data.summary.maxLevel} tone="warning" />
        <StatCard icon={MessageSquare} label={t('Ø Level')} value={data.summary.avgLevel.toLocaleString(locale)} tone="success" />
      </div>

      {data.items.length === 0 ? (
        <Card>
          <Empty icon={Trophy} title={t('Noch niemand hat XP')}>
            {t('Sobald Mitglieder schreiben (und das Level-System aktiv ist), erscheint hier die Rangliste. Im Chat zeigt')}{' '}
            <code>!leader</code> {t('die Top 10.')}
          </Empty>
        </Card>
      ) : (
        <>
          {podium.length > 0 && (
            <div className="podium">
              {[podium[1], podium[0], podium[2]].map(
                (e) =>
                  e && (
                    <button type="button" key={e.userId} className={`podium-spot place-${e.rank}`} onClick={() => setSelected(e.userId)}>
                      {e.rank === 1 && <Crown className="podium-crown" size={26} />}
                      <Avatar url={e.avatarUrl} name={e.username} size={e.rank === 1 ? 84 : 68} />
                      <strong className="ellipsis">{e.username}</strong>
                      <span className="muted small">{t('Level {level} · {xp} XP', { level: e.level, xp: formatNumber(e.xp) })}</span>
                      <span className="podium-rank">{e.rank}</span>
                    </button>
                  ),
              )}
            </div>
          )}

          <Card
            title={t('Rangliste')}
            description={t('{n} Mitglieder · Klick auf eine Zeile für Details', { n: data.total.toLocaleString(locale) })}
            actions={
              <>
                <div className="search">
                  <Search size={16} aria-hidden="true" />
                  <input
                    className="input"
                    placeholder={t('Auf dieser Seite suchen')}
                    value={filter}
                    onChange={(e) => setFilter(e.target.value)}
                    aria-label={t('Mitglied suchen')}
                  />
                </div>
                <Button small variant="danger" onClick={() => setConfirmAll(true)}>
                  <RotateCcw size={14} /> {t('Alle zurücksetzen')}
                </Button>
              </>
            }
          >
            <div className="table-wrap">
              <table className="table leaderboard-table">
                <thead>
                  <tr>
                    <th className="num">{t('Rang')}</th>
                    <th>{t('Mitglied')}</th>
                    <th>{t('Fortschritt')}</th>
                    <th className="num">{t('Level')}</th>
                    <th className="num">{t('XP')}</th>
                    <th className="num">{t('Nachrichten')}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((e) => (
                    <tr
                      key={e.userId}
                      className="clickable"
                      tabIndex={0}
                      onClick={() => setSelected(e.userId)}
                      onKeyDown={(ev) => ev.key === 'Enter' && setSelected(e.userId)}
                    >
                      <td className="num">
                        <span className={`rank rank-${e.rank}`}>{e.rank}</span>
                      </td>
                      <td>
                        <div className="member-cell">
                          <Avatar url={e.avatarUrl} name={e.username} size={32} />
                          <span className="ellipsis">{e.username}</span>
                        </div>
                      </td>
                      <td>
                        <div className="progress-cell">
                          <div
                            className="progress"
                            role="progressbar"
                            aria-valuemin={0}
                            aria-valuemax={100}
                            aria-valuenow={pctOf(e)}
                            aria-label={t('{pct} % bis Level {level}', { pct: pctOf(e), level: e.level + 1 })}
                          >
                            <div style={{ width: `${pctOf(e)}%` }} />
                          </div>
                          <span className="muted small">{pctOf(e)} %</span>
                        </div>
                      </td>
                      <td className="num">
                        <span className="level-badge">{e.level}</span>
                      </td>
                      <td className="num">{e.xp.toLocaleString(locale)}</td>
                      <td className="num">{e.messages.toLocaleString(locale)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {pages > 1 && (
              <div className="pager">
                <Button small variant="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>
                  <ChevronLeft size={16} /> {t('Zurück')}
                </Button>
                <span className="muted">{t('Seite {page} von {pages}', { page, pages })}</span>
                <Button small variant="secondary" disabled={page >= pages} onClick={() => setPage(page + 1)}>
                  {t('Weiter')} <ChevronRight size={16} />
                </Button>
              </div>
            )}
          </Card>
        </>
      )}

      {selected && <MemberDetail userId={selected} onClose={() => setSelected(null)} onChanged={load} />}
      {confirmAll && (
        <Confirm
          text={t('Wirklich die XP aller Mitglieder löschen? Das kann nicht rückgängig gemacht werden.')}
          onConfirm={resetAll}
          onCancel={() => setConfirmAll(false)}
          confirmLabel={t('Alle zurücksetzen')}
        />
      )}
    </>
  );
}

function MemberDetail({ userId, onClose, onChanged }: { userId: string; onClose(): void; onChanged(): Promise<void> }) {
  const { guildId } = useGuild();
  const roomName = useRoomName();
  const toast = useToast();
  const [d, setD] = useState<LeaderboardDetail | null>(null);
  const [editXp, setEditXp] = useState<number | null>(null);
  const [confirm, setConfirm] = useState(false);

  const load = useCallback(
    async () => setD(await api.get<LeaderboardDetail>(`/guilds/${enc(guildId)}/leaderboard/${enc(userId)}`)),
    [guildId, userId],
  );
  useEffect(() => {
    load().catch((e: Error) => {
      toast.error(e.message);
      onClose();
    });
  }, [load, toast, onClose]);

  const rewardText = (r: LevelReward) =>
    [r.inviteRoomId ? roomName(r.inviteRoomId) : null, r.power ? t('Power-Level {power}', { power: r.power }) : null]
      .filter(Boolean)
      .join(' + ');

  const saveXp = async () => {
    if (editXp === null) return;
    try {
      await api.put(`/guilds/${enc(guildId)}/levels/${enc(userId)}`, { xp: editXp });
      toast.success(t('XP gespeichert'));
      setEditXp(null);
      await Promise.all([load(), onChanged()]);
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  const reset = async () => {
    setConfirm(false);
    try {
      await api.del(`/guilds/${enc(guildId)}/levels/${enc(userId)}`);
      toast.success(t('XP zurückgesetzt'));
      await onChanged();
      onClose();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  return (
    <Modal title={t('Mitglied')} onClose={onClose} wide>
      {!d ? (
        <Loading />
      ) : (
        <div className="member-detail">
          <div className="member-head">
            <Avatar url={d.avatarUrl} name={d.username} size={72} />
            <div>
              <h3>{d.username}</h3>
              <div className="row gap wrap">
                {d.rank && <Badge tone="accent">{t('Rang #{rank}', { rank: d.rank })}</Badge>}
                <Badge>{t('Level {level}', { level: d.level })}</Badge>
                {d.warnings > 0 && <Badge tone="warning">{t('{n} aktive Verwarnung(en)', { n: d.warnings })}</Badge>}
              </div>
              <span className="muted small mono">{d.userId}</span>
            </div>
          </div>

          <div className="level-progress">
            <div className="row between small">
              <span>{t('Level {level}', { level: d.level })}</span>
              <span className="muted">
                {d.levelXp.toLocaleString(locale)} / {d.levelXpNeeded.toLocaleString(locale)} XP
              </span>
              <span>{t('Level {level}', { level: d.level + 1 })}</span>
            </div>
            <div className="progress big">
              <div style={{ width: `${pctOf(d)}%` }} />
            </div>
            <span className="muted small">
              {t('Noch ca. {n} Nachrichten bis zum nächsten Level', { n: d.messagesToNextLevel.toLocaleString(locale) })}
            </span>
          </div>

          <div className="mini-stats">
            <div>
              <span className="muted small">{t('XP gesamt')}</span>
              <strong>{d.xp.toLocaleString(locale)}</strong>
            </div>
            <div>
              <span className="muted small">{t('Nachrichten')}</span>
              <strong>{d.messages.toLocaleString(locale)}</strong>
            </div>
            <div>
              <span className="muted small">{t('Zuletzt XP erhalten')}</span>
              <strong title={d.lastXpAt ? formatDate(d.lastXpAt) : undefined}>{d.lastXpAt ? relative(d.lastXpAt) : '–'}</strong>
            </div>
          </div>

          <div>
            <h4>
              <Gift size={16} /> {t('Belohnungen')}
            </h4>
            {d.earnedRewards.length === 0 && !d.nextReward ? (
              <p className="muted small">{t('Keine Belohnungen eingerichtet.')}</p>
            ) : (
              <div className="row gap wrap">
                {d.earnedRewards.map((r, i) => (
                  <span key={i} className="reward-entry">
                    {rewardText(r)}{' '}
                    <span className="muted small">
                      {t('Lvl')} {r.level}
                    </span>
                  </span>
                ))}
                {d.nextReward && (
                  <span className="reward-entry next">
                    {t('Nächste: {reward} ab Level {level}', { reward: rewardText(d.nextReward), level: d.nextReward.level })}
                  </span>
                )}
              </div>
            )}
          </div>

          {editXp !== null ? (
            <div className="edit-xp">
              <Field label={t('Gesamt-XP')} hint={t('Das Level wird automatisch berechnet.')}>
                <NumberInput value={editXp} min={0} max={1_000_000_000} onChange={setEditXp} />
              </Field>
              <div className="row gap end">
                <Button variant="ghost" onClick={() => setEditXp(null)}>
                  {t('Abbrechen')}
                </Button>
                <Button onClick={saveXp}>{t('Speichern')}</Button>
              </div>
            </div>
          ) : (
            <div className="row gap end">
              <Button variant="ghost" onClick={() => setConfirm(true)}>
                <RotateCcw size={16} /> {t('Zurücksetzen')}
              </Button>
              <Button variant="secondary" onClick={() => setEditXp(d.xp)}>
                {t('XP bearbeiten')}
              </Button>
            </div>
          )}
        </div>
      )}
      {confirm && d && (
        <Confirm
          text={t('XP von {name} zurücksetzen?', { name: d.username })}
          onConfirm={reset}
          onCancel={() => setConfirm(false)}
          confirmLabel={t('Zurücksetzen')}
        />
      )}
    </Modal>
  );
}
