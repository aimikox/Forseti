import type { GuildSettings, ModAction } from '@forseti/shared';
import { CaseUpper, Link2, type LucideIcon, Megaphone, MessageSquareWarning, Repeat, Shield, Zap } from 'lucide-react';
import type { ReactNode } from 'react';
import { Icon } from '../components/Icon';
import { ChannelMultiSelect, PowerSelect, UserListInput } from '../components/pickers';
import { Button, Card, Field, Grid, NumberInput, PageHeader, SaveBar, Select, TagInput, Toggle } from '../components/ui';
import { useSection } from '../context';
import { t } from '../i18n';

type Automod = GuildSettings['automod'];
type FilterKey = 'spam' | 'duplicates' | 'mentions' | 'caps' | 'badWords' | 'links';

const ACTIONS: { value: ModAction; label: string }[] = [
  { value: 'delete', label: t('Nur löschen') },
  { value: 'warn', label: t('Löschen + Verwarnen') },
  { value: 'mute', label: t('Löschen + Stummschalten') },
  { value: 'kick', label: t('Löschen + Kicken') },
  { value: 'ban', label: t('Löschen + Bannen') },
];

function FilterCard<K extends FilterKey>({
  title,
  icon,
  description,
  filter,
  onChange,
  children,
}: {
  title: string;
  icon: LucideIcon;
  description: string;
  filter: Automod[K];
  onChange(patch: Partial<Automod[K]>): void;
  children?: ReactNode;
}) {
  return (
    <Card
      className={`filter-card ${filter.enabled ? '' : 'is-off'}`}
      title={
        <>
          <span className="card-icon">
            <Icon name={icon} size={18} />
          </span>
          {title}
        </>
      }
      description={description}
      actions={<Toggle checked={filter.enabled} onChange={(enabled) => onChange({ enabled } as Partial<Automod[K]>)} />}
    >
      {filter.enabled && (
        <>
          {children}
          <Grid>
            <Field label={t('Aktion')}>
              <Select value={filter.action} onChange={(action) => onChange({ action } as Partial<Automod[K]>)} options={ACTIONS} />
            </Field>
            {filter.action === 'mute' && (
              <Field label={t('Stummschaltung')}>
                <NumberInput
                  value={filter.muteMinutes}
                  min={1}
                  max={40320}
                  onChange={(muteMinutes) => onChange({ muteMinutes } as Partial<Automod[K]>)}
                  suffix={t('Minuten')}
                />
              </Field>
            )}
          </Grid>
        </>
      )}
    </Card>
  );
}

export function AutomodPage() {
  const { draft, update, dirty, saving, save, reset } = useSection('automod');
  if (!draft) return null;
  const patch =
    <K extends FilterKey>(key: K) =>
    (p: Partial<Automod[K]>) =>
      update({ [key]: { ...draft[key], ...p } } as Partial<Automod>);

  return (
    <>
      <PageHeader
        title={t('Auto-Moderation')}
        description={t('Filtert Spam, Beleidigungen und Links automatisch. Moderatoren werden nie gefiltert.')}
        icon={Shield}
        actions={
          <Toggle checked={draft.enabled} onChange={(enabled) => update({ enabled })} label={draft.enabled ? t('Aktiv') : t('Inaktiv')} />
        }
      />

      <Card title={t('Ausnahmen')}>
        <Grid>
          <Field
            label={t('Nicht filtern ab Power-Level')}
            hint={t('Moderatoren sind immer ausgenommen. Gemeint ist das Level im Space oder im jeweiligen Raum.')}
          >
            <PowerSelect
              value={draft.exemptLevel}
              onChange={(exemptLevel) => update({ exemptLevel })}
              zeroLabel={t('Nur Moderatoren ausnehmen')}
            />
          </Field>
          <Field label={t('Ignorierte Konten')}>
            <UserListInput values={draft.exemptUserIds} onChange={(exemptUserIds) => update({ exemptUserIds })} />
          </Field>
          <Field label={t('Ignorierte Räume')}>
            <ChannelMultiSelect values={draft.exemptChannelIds} onChange={(exemptChannelIds) => update({ exemptChannelIds })} />
          </Field>
        </Grid>
        <Toggle
          checked={draft.notifyInChannel}
          onChange={(notifyInChannel) => update({ notifyInChannel })}
          label={t('Hinweis im Raum')}
          description={t('Zeigt kurz an, warum eine Nachricht entfernt wurde (verschwindet nach 6 Sekunden).')}
        />
      </Card>

      <div className="grid grid-2 filters">
        <FilterCard<'spam'>
          title={t('Spam')}
          icon={Zap}
          description={t('Zu viele Nachrichten in kurzer Zeit.')}
          filter={draft.spam}
          onChange={patch('spam')}
        >
          <Grid>
            <Field label={t('Max. Nachrichten')}>
              <NumberInput value={draft.spam.maxMessages} min={2} max={50} onChange={(maxMessages) => patch('spam')({ maxMessages })} />
            </Field>
            <Field label={t('Zeitraum')}>
              <NumberInput
                value={draft.spam.intervalSeconds}
                min={1}
                max={120}
                onChange={(intervalSeconds) => patch('spam')({ intervalSeconds })}
                suffix={t('Sek.')}
              />
            </Field>
          </Grid>
        </FilterCard>

        <FilterCard<'duplicates'>
          title={t('Wiederholungen')}
          icon={Repeat}
          description={t('Dieselbe Nachricht mehrfach hintereinander.')}
          filter={draft.duplicates}
          onChange={patch('duplicates')}
        >
          <Grid>
            <Field label={t('Ab Wiederholungen')}>
              <NumberInput
                value={draft.duplicates.maxDuplicates}
                min={2}
                max={20}
                onChange={(maxDuplicates) => patch('duplicates')({ maxDuplicates })}
              />
            </Field>
            <Field label={t('Zeitraum')}>
              <NumberInput
                value={draft.duplicates.intervalSeconds}
                min={5}
                max={600}
                onChange={(intervalSeconds) => patch('duplicates')({ intervalSeconds })}
                suffix={t('Sek.')}
              />
            </Field>
          </Grid>
        </FilterCard>

        <FilterCard<'mentions'>
          title={t('Massen-Erwähnungen')}
          icon={Megaphone}
          description={t('Zu viele @-Erwähnungen in einer Nachricht.')}
          filter={draft.mentions}
          onChange={patch('mentions')}
        >
          <Field label={t('Max. Erwähnungen pro Nachricht')}>
            <NumberInput
              value={draft.mentions.maxMentions}
              min={1}
              max={100}
              onChange={(maxMentions) => patch('mentions')({ maxMentions })}
            />
          </Field>
        </FilterCard>

        <FilterCard<'caps'>
          title={t('Großbuchstaben')}
          icon={CaseUpper}
          description={t('NACHRICHTEN, DIE NUR SCHREIEN.')}
          filter={draft.caps}
          onChange={patch('caps')}
        >
          <Grid>
            <Field label={t('Ab Länge')}>
              <NumberInput
                value={draft.caps.minLength}
                min={5}
                max={500}
                onChange={(minLength) => patch('caps')({ minLength })}
                suffix={t('Zeichen')}
              />
            </Field>
            <Field label={t('Max. Anteil')}>
              <NumberInput
                value={draft.caps.maxPercent}
                min={10}
                max={100}
                onChange={(maxPercent) => patch('caps')({ maxPercent })}
                suffix="%"
              />
            </Field>
          </Grid>
        </FilterCard>

        <FilterCard<'badWords'>
          title={t('Wortfilter')}
          icon={MessageSquareWarning}
          description={t('Verbotene Wörter. * als Platzhalter, z. B. idiot*.')}
          filter={draft.badWords}
          onChange={patch('badWords')}
        >
          <Field label={t('Wörter')} hint={t('Mit Enter oder Komma trennen. Leetspeak (z. B. 1d10t) wird erkannt.')}>
            <TagInput values={draft.badWords.words} onChange={(words) => patch('badWords')({ words })} placeholder={t('Wort eingeben …')} />
          </Field>
          <Toggle
            checked={draft.badWords.wholeWordsOnly}
            onChange={(wholeWordsOnly) => patch('badWords')({ wholeWordsOnly })}
            label={t('Nur ganze Wörter')}
            description={t('Verhindert Treffer in längeren Wörtern.')}
          />
        </FilterCard>

        <FilterCard<'links'>
          title={t('Links')}
          icon={Link2}
          description={t('Links blockieren, mit Ausnahmeliste.')}
          filter={draft.links}
          onChange={patch('links')}
        >
          <Toggle
            checked={draft.links.blockInvitesOnly}
            onChange={(blockInvitesOnly) => patch('links')({ blockInvitesOnly })}
            label={t('Nur Einladungslinks blockieren')}
          />
          {!draft.links.blockInvitesOnly && (
            <Field label={t('Erlaubte Domains')} hint={t('Subdomains sind automatisch erlaubt.')}>
              <TagInput
                values={draft.links.allowedDomains}
                onChange={(allowedDomains) => patch('links')({ allowedDomains })}
                placeholder={t('z. B. youtube.com')}
              />
            </Field>
          )}
        </FilterCard>
      </div>

      <Card
        title={t('Eskalation')}
        description={t('Automatische Strafen, wenn ein Mitglied eine bestimmte Anzahl aktiver Verwarnungen erreicht.')}
      >
        <div className="rows">
          {draft.escalation.map((step, i) => (
            <div key={i} className="row-inline">
              <span>{t('Bei')}</span>
              <NumberInput
                value={step.warnings}
                min={1}
                max={100}
                onChange={(warnings) => update({ escalation: draft.escalation.map((s, j) => (j === i ? { ...s, warnings } : s)) })}
              />
              <span>{t('Verwarnungen')}</span>
              <Select
                value={step.action}
                onChange={(action) => update({ escalation: draft.escalation.map((s, j) => (j === i ? { ...s, action } : s)) })}
                options={[
                  { value: 'mute', label: t('Stummschalten') },
                  { value: 'kick', label: t('Kicken') },
                  { value: 'ban', label: t('Bannen') },
                ]}
              />
              {step.action === 'mute' && (
                <NumberInput
                  value={step.muteMinutes}
                  min={1}
                  max={40320}
                  suffix={t('Min.')}
                  onChange={(muteMinutes) => update({ escalation: draft.escalation.map((s, j) => (j === i ? { ...s, muteMinutes } : s)) })}
                />
              )}
              <Button variant="ghost" small onClick={() => update({ escalation: draft.escalation.filter((_, j) => j !== i) })}>
                {t('Entfernen')}
              </Button>
            </div>
          ))}
        </div>
        {draft.escalation.length < 10 && (
          <Button
            variant="secondary"
            small
            onClick={() =>
              update({
                escalation: [
                  ...draft.escalation,
                  { warnings: (draft.escalation.at(-1)?.warnings ?? 2) + 1, action: 'mute', muteMinutes: 60 },
                ],
              })
            }
          >
            {t('+ Stufe hinzufügen')}
          </Button>
        )}
      </Card>
      <SaveBar dirty={dirty} saving={saving} onSave={save} onReset={reset} />
    </>
  );
}
