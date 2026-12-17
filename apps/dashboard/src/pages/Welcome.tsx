import { Hand } from 'lucide-react';
import { useState } from 'react';
import { api, enc } from '../api';
import { MessageEditor, MessagePreview, PlaceholderHelp, usePreviewVars } from '../components/message';
import { ChannelMultiSelect, ChannelSelect } from '../components/pickers';
import { useToast } from '../components/Toast';
import { Button, Card, Field, Grid, PageHeader, SaveBar, TextArea, Toggle } from '../components/ui';
import { WelcomeCardEditor, WelcomeCardPreview } from '../components/WelcomeCardEditor';
import { useGuild, useSection } from '../context';
import { t } from '../i18n';

export function WelcomePage() {
  const { guildId } = useGuild();
  const toast = useToast();
  const vars = usePreviewVars();
  const { draft, update, dirty, saving, save, reset } = useSection('welcome');
  const [testing, setTesting] = useState<string | null>(null);
  if (!draft) return null;

  const test = async (kind: 'welcome' | 'goodbye') => {
    if (dirty) return toast.info(t('Bitte erst speichern, dann testen.'));
    setTesting(kind);
    try {
      await api.post(`/guilds/${enc(guildId)}/welcome/test`, { kind });
      toast.success(t('Testnachricht gesendet'));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setTesting(null);
    }
  };

  return (
    <>
      <PageHeader
        title={t('Willkommen & Abschied')}
        description={t('Begrüße neue Mitglieder mit einer eigenen Nachricht, einem Bild und Einladungen in weitere Räume.')}
        icon={Hand}
        actions={
          <Toggle checked={draft.enabled} onChange={(enabled) => update({ enabled })} label={draft.enabled ? t('Aktiv') : t('Inaktiv')} />
        }
      />

      <div className="split">
        <div>
          <Card
            title={t('Willkommensnachricht')}
            actions={
              <Button small variant="secondary" onClick={() => test('welcome')} loading={testing === 'welcome'}>
                {t('Test senden')}
              </Button>
            }
          >
            <Field label={t('Raum')}>
              <ChannelSelect value={draft.channelId} onChange={(channelId) => update({ channelId })} />
            </Field>
            <MessageEditor
              text={draft.message}
              onText={(message) => update({ message })}
              imageUrl={draft.imageUrl}
              onImageUrl={(imageUrl) => update({ imageUrl })}
            />
            <PlaceholderHelp />
          </Card>

          <Card
            title={t('Willkommensbild')}
            description={t('Ein Banner mit dem Profilbild des neuen Mitglieds in der Mitte, wird an die Willkommensnachricht angehängt.')}
            actions={<Toggle checked={draft.card.enabled} onChange={(enabled) => update({ card: { ...draft.card, enabled } })} />}
          >
            {draft.card.enabled && (
              <WelcomeCardEditor guildId={guildId} value={draft.card} onChange={(patch) => update({ card: { ...draft.card, ...patch } })} />
            )}
          </Card>

          <Card
            title={t('In weitere Räume einladen')}
            description={t(
              'Wer dem Space beitritt, bekommt automatisch Einladungen in diese Räume. Für öffentliche Räume oder solche mit Zutritt für Space-Mitglieder ist das nicht nötig.',
            )}
          >
            <ChannelMultiSelect values={draft.inviteRoomIds} onChange={(inviteRoomIds) => update({ inviteRoomIds })} max={10} />
          </Card>

          <Card title={t('Direktnachricht')} actions={<Toggle checked={draft.dmEnabled} onChange={(dmEnabled) => update({ dmEnabled })} />}>
            {draft.dmEnabled && (
              <Field label={t('DM-Text')} hint={t('Z. B. Regeln, Links oder Event-Infos.')}>
                <TextArea value={draft.dmMessage} onChange={(dmMessage) => update({ dmMessage })} maxLength={2000} />
              </Field>
            )}
          </Card>

          <Card
            title={t('Abschiedsnachricht')}
            actions={
              <>
                {draft.goodbyeEnabled && (
                  <Button small variant="secondary" onClick={() => test('goodbye')} loading={testing === 'goodbye'}>
                    {t('Test senden')}
                  </Button>
                )}
                <Toggle checked={draft.goodbyeEnabled} onChange={(goodbyeEnabled) => update({ goodbyeEnabled })} />
              </>
            }
          >
            {draft.goodbyeEnabled && (
              <Grid cols={1}>
                <Field label={t('Raum')}>
                  <ChannelSelect value={draft.goodbyeChannelId} onChange={(goodbyeChannelId) => update({ goodbyeChannelId })} />
                </Field>
                <Field label={t('Nachricht')}>
                  <TextArea
                    value={draft.goodbyeMessage}
                    onChange={(goodbyeMessage) => update({ goodbyeMessage })}
                    maxLength={2000}
                    rows={2}
                  />
                </Field>
              </Grid>
            )}
          </Card>
        </div>

        <div className="sticky-preview">
          <div className="preview-label">{t('Vorschau')}</div>
          <MessagePreview content={draft.message} imageUrl={draft.imageUrl} vars={vars} />
          {draft.card.enabled && <WelcomeCardPreview guildId={guildId} value={draft.card} />}
          {draft.card.enabled && (
            <p className="muted small">
              {t('Beispiel mit dem Bot als neuem Mitglied. „Test senden“ schickt die echte Nachricht samt Bild.')}
            </p>
          )}
        </div>
      </div>
      <SaveBar dirty={dirty} saving={saving} onSave={save} onReset={reset} />
    </>
  );
}
