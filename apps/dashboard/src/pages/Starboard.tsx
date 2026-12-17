import { Star } from 'lucide-react';
import { ChannelMultiSelect, ChannelSelect, EmojiInput } from '../components/pickers';
import { Card, Field, Grid, NumberInput, PageHeader, SaveBar, Toggle } from '../components/ui';
import { useSection } from '../context';
import { t } from '../i18n';

export function StarboardPage() {
  const { draft, update, dirty, saving, save, reset } = useSection('starboard');
  if (!draft) return null;
  return (
    <>
      <PageHeader
        title={t('Highlights')}
        description={t('Beliebte Nachrichten landen automatisch in einem Highlight-Raum.')}
        icon={Star}
        actions={
          <Toggle checked={draft.enabled} onChange={(enabled) => update({ enabled })} label={draft.enabled ? t('Aktiv') : t('Inaktiv')} />
        }
      />
      <Card title={t('Einstellungen')}>
        <Grid>
          <Field label={t('Highlight-Raum')}>
            <ChannelSelect value={draft.channelId} onChange={(channelId) => update({ channelId })} />
          </Field>
          <Field label={t('Emoji')}>
            <EmojiInput value={draft.emoji} onChange={(emoji) => update({ emoji })} />
          </Field>
          <Field label={t('Benötigte Reaktionen')} hint={t('Ab dieser Anzahl erscheint die Nachricht im Highlight-Raum.')}>
            <NumberInput value={draft.threshold} min={1} max={100} onChange={(threshold) => update({ threshold })} />
          </Field>
          <Field label={t('Ignorierte Räume')}>
            <ChannelMultiSelect values={draft.ignoredChannelIds} onChange={(ignoredChannelIds) => update({ ignoredChannelIds })} />
          </Field>
        </Grid>
        <Toggle
          checked={draft.allowSelfStar}
          onChange={(allowSelfStar) => update({ allowSelfStar })}
          label={t('Eigene Nachrichten zählen')}
          description={t('Wenn aus, zählt die Reaktion des Autors auf seine eigene Nachricht nicht.')}
        />
      </Card>
      <SaveBar dirty={dirty} saving={saving} onSave={save} onReset={reset} />
    </>
  );
}
