import { type GuildSettings, type LevelReward, totalXpForLevel } from '@forseti/shared';
import { Trophy } from 'lucide-react';
import { useState } from 'react';
import { MessagePreview, PlaceholderHelp, usePreviewVars } from '../components/message';
import { ChannelMultiSelect, ChannelSelect, ColorPicker, hexColor, UserListInput } from '../components/pickers';
import { Button, Card, Field, Grid, NumberInput, PageHeader, SaveBar, Select, Tabs, TextArea, Toggle } from '../components/ui';
import { useSection } from '../context';
import { locale, t } from '../i18n';
import { Leaderboard } from './LevelLeaderboard';

export function LevelingPage() {
  const [tab, setTab] = useState<'settings' | 'leaderboard'>(() =>
    sessionStorage.getItem('levelTab') === 'leaderboard' ? 'leaderboard' : 'settings',
  );
  const { draft, update, dirty, saving, save, reset } = useSection('leveling');
  if (!draft) return null;

  return (
    <>
      <PageHeader
        title={t('Level & XP')}
        description={t(
          'Mitglieder sammeln XP durchs Schreiben, steigen im Level auf und bekommen dafür Zutritt zu Räumen oder mehr Rechte.',
        )}
        icon={Trophy}
        actions={
          <Toggle checked={draft.enabled} onChange={(enabled) => update({ enabled })} label={draft.enabled ? t('Aktiv') : t('Inaktiv')} />
        }
      />
      <Tabs
        value={tab}
        onChange={(t) => {
          sessionStorage.setItem('levelTab', t);
          setTab(t);
        }}
        tabs={[
          { value: 'settings', label: t('Einstellungen') },
          { value: 'leaderboard', label: t('Rangliste') },
        ]}
      />
      {tab === 'settings' ? <Settings draft={draft} update={update} /> : <Leaderboard />}
      <SaveBar dirty={dirty} saving={saving} onSave={save} onReset={reset} />
    </>
  );
}

type Draft = GuildSettings['leveling'];

function Settings({ draft, update }: { draft: Draft; update(p: Partial<Draft>): void }) {
  const vars = usePreviewVars();
  const rewards = [...draft.rewards].sort((a, b) => a.level - b.level);
  return (
    <>
      <Card
        title={t('XP-Vergabe')}
        description={t('Pro Nachricht gibt es zufällig XP zwischen Minimum und Maximum, höchstens einmal pro Abklingzeit.')}
      >
        <Grid cols={3}>
          <Field label={t('XP Minimum')}>
            <NumberInput value={draft.xpMin} min={1} max={1000} onChange={(xpMin) => update({ xpMin })} />
          </Field>
          <Field label={t('XP Maximum')}>
            <NumberInput value={draft.xpMax} min={1} max={1000} onChange={(xpMax) => update({ xpMax })} />
          </Field>
          <Field label={t('Abklingzeit')}>
            <NumberInput
              value={draft.cooldownSeconds}
              min={0}
              max={3600}
              onChange={(cooldownSeconds) => update({ cooldownSeconds })}
              suffix={t('Sek.')}
            />
          </Field>
        </Grid>
        <Grid>
          <Field label={t('Keine XP in diesen Räumen')}>
            <ChannelMultiSelect values={draft.noXpChannelIds} onChange={(noXpChannelIds) => update({ noXpChannelIds })} />
          </Field>
          <Field label={t('Keine XP für diese Konten')}>
            <UserListInput values={draft.noXpUserIds} onChange={(noXpUserIds) => update({ noXpUserIds })} />
          </Field>
        </Grid>
      </Card>

      <div className="split">
        <Card title={t('Level-Up-Nachricht')}>
          <Field label={t('Wo ankündigen?')}>
            <Select
              value={draft.announce}
              onChange={(announce) => update({ announce })}
              options={[
                { value: 'current', label: t('Im aktuellen Raum') },
                { value: 'channel', label: t('In einem festen Raum') },
                { value: 'dm', label: t('Per Direktnachricht') },
                { value: 'off', label: t('Gar nicht') },
              ]}
            />
          </Field>
          {draft.announce === 'channel' && (
            <Field label={t('Raum')}>
              <ChannelSelect value={draft.announceChannelId} onChange={(announceChannelId) => update({ announceChannelId })} />
            </Field>
          )}
          {draft.announce !== 'off' && (
            <>
              <Field label={t('Nachricht')}>
                <TextArea
                  value={draft.levelUpMessage}
                  onChange={(levelUpMessage) => update({ levelUpMessage })}
                  maxLength={2000}
                  rows={2}
                />
              </Field>
              <PlaceholderHelp extra={[['{level}', t('Neues Level')]]} />
            </>
          )}
          <Field label={t('Farbe der Rank-Card')}>
            <ColorPicker value={draft.cardAccentColor} onChange={(cardAccentColor) => update({ cardAccentColor })} />
          </Field>
        </Card>
        <div className="sticky-preview">
          <div className="preview-label">{t('Vorschau')}</div>
          {draft.announce !== 'off' && <MessagePreview content={draft.levelUpMessage} vars={vars} />}
          <RankCardPreview color={draft.cardAccentColor} name={t('Neuling')} />
        </div>
      </div>

      <Card
        title={t('Belohnungen')}
        description={t(
          'Was es ab einem Level gibt: eine Einladung in einen Raum, ein höheres Power-Level oder beides. Belohnungen bleiben, auch wenn XP später sinken.',
        )}
      >
        {rewards.length === 0 && <p className="muted small">{t('Noch keine Belohnungen.')}</p>}
        <div className="rows">
          {rewards.map((r) => {
            const idx = draft.rewards.indexOf(r);
            const set = (patch: Partial<LevelReward>) =>
              update({ rewards: draft.rewards.map((x, j) => (j === idx ? { ...x, ...patch } : x)) });
            return (
              <div key={idx} className="reward-row">
                <Field label={t('Ab Level')} hint={t('{xp} XP', { xp: totalXpForLevel(r.level).toLocaleString(locale) })}>
                  <NumberInput value={r.level} min={1} max={1000} onChange={(level) => set({ level })} />
                </Field>
                <Field label={t('Einladen in')}>
                  <ChannelSelect value={r.inviteRoomId} onChange={(inviteRoomId) => set({ inviteRoomId })} />
                </Field>
                <Field label={t('Power-Level (0 = unverändert)')}>
                  <NumberInput value={r.power ?? 0} min={0} max={49} onChange={(power) => set({ power: power || null })} />
                </Field>
                <Button small variant="ghost" onClick={() => update({ rewards: draft.rewards.filter((_, j) => j !== idx) })}>
                  {t('Entfernen')}
                </Button>
              </div>
            );
          })}
        </div>
        <Button
          small
          variant="secondary"
          disabled={draft.rewards.length >= 50}
          onClick={() =>
            update({
              rewards: [...draft.rewards, { level: Math.min(1000, (rewards.at(-1)?.level ?? 0) + 5), inviteRoomId: null, power: null }],
            })
          }
        >
          {t('+ Belohnung')}
        </Button>
        <p className="field-hint mt">
          {t(
            'Mit dem Power-Level schaltest du in Matrix Dinge frei, z. B. „Alle mit @room benachrichtigen“ ab 10. Was ab welchem Level geht, legst du unter „Räume & Rechte“ fest. Es gilt in allen Räumen des Space und geht nur bis 49, damit niemand durch Schreiben Moderator wird.',
          )}
        </p>
      </Card>
    </>
  );
}

function RankCardPreview({ color, name }: { color: number; name: string }) {
  const c = hexColor(color);
  return (
    <div className="rankcard" style={{ ['--accent' as string]: c }}>
      <div className="rankcard-avatar">{name[0]}</div>
      <div className="rankcard-body">
        <div className="rankcard-top">
          <span>
            RANG <b>#1</b>
          </span>
          <span>
            LEVEL <b style={{ color: c }}>12</b>
          </span>
        </div>
        <div className="rankcard-name">
          <strong>{name}</strong>
          <span className="muted small">1.2K / 1.8K XP</span>
        </div>
        <div className="rankcard-bar">
          <div style={{ width: '66%', background: c }} />
        </div>
      </div>
    </div>
  );
}
