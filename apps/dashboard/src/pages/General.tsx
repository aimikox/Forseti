import { Settings } from 'lucide-react';
import { ChannelSelect, PowerSelect, powerLabel, UserListInput } from '../components/pickers';
import { Card, Field, Grid, PageHeader, SaveBar, TextInput, Toggle } from '../components/ui';
import { useGuild, useSection } from '../context';
import { t } from '../i18n';

export function GeneralPage() {
  const { draft, update, dirty, saving, save, reset } = useSection('general');
  const { meta } = useGuild();
  if (!draft) return null;
  return (
    <>
      <PageHeader title={t('Allgemein')} description={t('Grundeinstellungen des Bots. Sie gelten für alle Spaces.')} icon={Settings} />
      <Card title={t('Befehle')}>
        <Grid>
          <Field
            label={t('Befehls-Präfix')}
            hint={t('Befehle starten mit diesem Zeichen, z. B. {example}. Erwähnen des Bots funktioniert immer.', {
              example: `${draft.prefix}help`,
            })}
          >
            <TextInput value={draft.prefix} onChange={(prefix) => update({ prefix: prefix.replace(/\s/g, '') })} maxLength={5} />
          </Field>
        </Grid>
      </Card>

      <Card
        title={t('Moderatoren')}
        description={t(
          'Dürfen in allen Spaces Moderations-Befehle nutzen (z. B. !warn, !mute) und werden von der Auto-Moderation ignoriert. Maßgeblich ist das Power-Level im jeweiligen Space; Bot-Besitzer sind immer dabei.',
        )}
      >
        <Grid>
          <Field label={t('Moderator ab Power-Level')} hint={t('In Element ist „Moderator“ 50 und „Administrator“ 100.')}>
            <PowerSelect value={draft.modLevel} onChange={(modLevel) => update({ modLevel: Math.max(1, modLevel) })} />
          </Field>
          <Field label={t('Zusätzliche Moderatoren')} hint={t('Matrix-IDs, die unabhängig vom Power-Level dazugehören.')}>
            <UserListInput values={draft.modUserIds} onChange={(modUserIds) => update({ modUserIds })} />
          </Field>
        </Grid>
        <Field
          label={t('Zurzeit Moderatoren in „{space}“', { space: meta?.guild.name ?? '' })}
          hint={t(
            'Für den in der Seitenleiste gewählten Space, nach den gespeicherten Einstellungen. Das Power-Level änderst du unter „Räume & Rechte“.',
          )}
        >
          {meta?.moderators.length ? (
            <div className="chips">
              {meta.moderators.map((m) => (
                <span key={m.userId} className="chip chip-static" title={m.userId}>
                  {m.username} <span className="muted small">{m.power === null ? t('über die Liste') : powerLabel(m.power)}</span>
                </span>
              ))}
            </div>
          ) : (
            <span className="muted small">{t('Niemand außer den Bot-Besitzern.')}</span>
          )}
        </Field>
      </Card>

      <Card title={t('Protokoll')}>
        <Grid>
          <Field
            label={t('Log-Raum')}
            hint={t('Ein Raum für alle Spaces: Hier landen Moderations-Aktionen, Auto-Mod-Treffer und Ticket-Infos aus jedem Space.')}
          >
            <ChannelSelect value={draft.logChannelId} onChange={(logChannelId) => update({ logChannelId })} />
          </Field>
        </Grid>
        <Toggle
          checked={draft.dmOnPunish}
          onChange={(dmOnPunish) => update({ dmOnPunish })}
          label={t('Mitglieder per DM benachrichtigen')}
          description={t('Bei Verwarnung, Stummschaltung, Kick oder Bann bekommt das Mitglied eine Direktnachricht mit dem Grund.')}
        />
        <Toggle
          checked={draft.updateNotify}
          onChange={(updateNotify) => update({ updateNotify })}
          label={t('Update-Benachrichtigung')}
          description={
            draft.logChannelId
              ? t(
                  'Der Bot schaut jede Stunde auf GitHub nach einer neuen Version und meldet sie mit @room im Log-Raum, jede Version nur einmal.',
                )
              : t(
                  'Der Bot schaut jede Stunde auf GitHub nach einer neuen Version und meldet sie mit @room im Log-Raum. Dafür muss oben ein Log-Raum gewählt sein.',
                )
          }
        />
      </Card>
      <SaveBar dirty={dirty} saving={saving} onSave={save} onReset={reset} />
    </>
  );
}
