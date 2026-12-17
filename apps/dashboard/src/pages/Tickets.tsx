import type { Ticket } from '@forseti/shared';
import { Ticket as TicketIcon } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { api, enc } from '../api';
import { MessageEditor, MessagePreview, PlaceholderHelp, usePreviewVars } from '../components/message';
import { ChannelSelect, EmojiInput, UserListInput } from '../components/pickers';
import { useToast } from '../components/Toast';
import {
  Badge,
  Button,
  Card,
  Empty,
  Field,
  formatDate,
  Grid,
  NumberInput,
  PageHeader,
  SaveBar,
  Tabs,
  TextArea,
  TextInput,
  Toggle,
} from '../components/ui';
import { useGuild, useSection } from '../context';
import { t } from '../i18n';

export function TicketsPage() {
  const { guildId, settings } = useGuild();
  const prefix = settings?.general.prefix ?? '!';
  const toast = useToast();
  const vars = usePreviewVars();
  const { draft, update, dirty, saving, save, reset } = useSection('tickets');
  const [tab, setTab] = useState<'settings' | 'open' | 'closed'>('settings');
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [publishing, setPublishing] = useState(false);

  const load = useCallback(async () => {
    if (tab === 'settings') return;
    setTickets(await api.get<Ticket[]>(`/guilds/${enc(guildId)}/tickets?status=${tab}`));
  }, [guildId, tab]);
  useEffect(() => {
    load().catch((e: Error) => toast.error(e.message));
  }, [load, toast]);

  if (!draft) return null;

  const publish = async () => {
    if (dirty) return toast.info(t('Bitte erst speichern.'));
    setPublishing(true);
    try {
      await api.post(`/guilds/${enc(guildId)}/tickets/panel`);
      toast.success(t('Ticket-Panel gesendet'));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setPublishing(false);
    }
  };

  const closeTicket = async (ticket: Ticket) => {
    await api.post(`/guilds/${enc(guildId)}/tickets/${enc(ticket.channelId)}/close`).catch((e: Error) => toast.error(e.message));
    toast.success(t('Ticket wird geschlossen'));
    setTimeout(() => load(), 4000);
  };

  return (
    <>
      <PageHeader
        title={t('Tickets')}
        description={t('Mitglieder öffnen per Reaktion oder Befehl einen privaten Support-Raum.')}
        icon={TicketIcon}
        actions={
          <Toggle checked={draft.enabled} onChange={(enabled) => update({ enabled })} label={draft.enabled ? t('Aktiv') : t('Inaktiv')} />
        }
      />
      <Tabs
        value={tab}
        onChange={setTab}
        tabs={[
          { value: 'settings', label: t('Einstellungen') },
          { value: 'open', label: t('Offene Tickets') },
          { value: 'closed', label: t('Geschlossen') },
        ]}
      />

      {tab === 'settings' ? (
        <>
          <Card title={t('Ticket-Räume')}>
            <Grid>
              <Field label={t('Unter-Space für neue Tickets')} hint={t('Leer = direkt im Space.')}>
                <ChannelSelect kind="category" value={draft.categoryId} onChange={(categoryId) => update({ categoryId })} />
              </Field>
              <Field label={t('Raumname')} hint={t('{number} = fortlaufende Nummer, {user} = Nutzername')}>
                <TextInput value={draft.namePattern} onChange={(namePattern) => update({ namePattern })} maxLength={90} />
              </Field>
              <Field label={t('Support-Team')} hint={t('Matrix-IDs, die in jedes neue Ticket eingeladen und dort erwähnt werden.')}>
                <UserListInput values={draft.supportUserIds} onChange={(supportUserIds) => update({ supportUserIds })} />
              </Field>
              <Field label={t('Max. offene Tickets pro Mitglied')}>
                <NumberInput value={draft.maxOpenPerUser} min={1} max={10} onChange={(maxOpenPerUser) => update({ maxOpenPerUser })} />
              </Field>
              <Field label={t('Transkript-Raum')} hint={t('Beim Schließen wird der Verlauf als Textdatei gesendet. Leer = Log-Raum.')}>
                <ChannelSelect value={draft.transcriptChannelId} onChange={(transcriptChannelId) => update({ transcriptChannelId })} />
              </Field>
              <Field label={t('Emoji zum Schließen')}>
                <EmojiInput value={draft.closeEmoji} onChange={(closeEmoji) => update({ closeEmoji })} />
              </Field>
            </Grid>
            <Toggle
              checked={draft.inviteMods}
              onChange={(inviteMods) => update({ inviteMods })}
              label={t('Moderatoren einladen')}
              description={t('Holt alle Moderatoren dieses Space in jedes Ticket. Wer dazuzählt, steht unter „Allgemein“.')}
            />
            <Field label={t('Begrüßung im Ticket')}>
              <TextArea value={draft.openMessage} onChange={(openMessage) => update({ openMessage })} maxLength={2000} rows={3} />
            </Field>
            <PlaceholderHelp
              extra={[
                ['{number}', t('Ticket-Nummer')],
                ['{prefix}', t('Befehls-Präfix')],
              ]}
            />
          </Card>

          <div className="split">
            <Card
              title={t('Ticket-Panel')}
              description={t('Die Nachricht, auf die Mitglieder reagieren, um ein Ticket zu öffnen.')}
              actions={
                <Button small onClick={publish} loading={publishing} disabled={!draft.panelChannelId}>
                  {t('Panel senden')}
                </Button>
              }
            >
              <Grid>
                <Field label={t('Raum')}>
                  <ChannelSelect value={draft.panelChannelId} onChange={(panelChannelId) => update({ panelChannelId })} />
                </Field>
                <Field label={t('Emoji zum Öffnen')}>
                  <EmojiInput value={draft.panelEmoji} onChange={(panelEmoji) => update({ panelEmoji })} />
                </Field>
              </Grid>
              <MessageEditor
                text={draft.panelText}
                onText={(panelText) => update({ panelText })}
                imageUrl={draft.panelImageUrl}
                onImageUrl={(panelImageUrl) => update({ panelImageUrl })}
              />
            </Card>
            <div className="sticky-preview">
              <div className="preview-label">{t('Vorschau')}</div>
              <MessagePreview
                content={draft.panelText}
                imageUrl={draft.panelImageUrl}
                vars={vars}
                reactions={[{ emoji: draft.panelEmoji, count: 1 }]}
              />
              <p className="muted small">
                {t('Alternativ:')} <code>{prefix}ticket</code> {t('im Chat. Im Ticket:')} <code>{prefix}close</code>,{' '}
                <code>
                  {prefix}tadd @{t('Nutzer')}
                </code>
                ,{' '}
                <code>
                  {prefix}tremove @{t('Nutzer')}
                </code>
                .
              </p>
            </div>
          </div>
        </>
      ) : (
        <Card>
          {tickets.length === 0 ? (
            <Empty icon={TicketIcon} title={tab === 'open' ? t('Keine offenen Tickets') : t('Noch keine geschlossenen Tickets')} />
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>{t('Mitglied')}</th>
                    <th>{t('Geöffnet')}</th>
                    {tab === 'closed' && <th>{t('Geschlossen')}</th>}
                    <th>{t('Status')}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {tickets.map((tk) => (
                    <tr key={tk.id}>
                      <td>{tk.number}</td>
                      <td className="mono small">{tk.userId}</td>
                      <td>{formatDate(tk.createdAt)}</td>
                      {tab === 'closed' && <td>{tk.closedAt ? formatDate(tk.closedAt) : '–'}</td>}
                      <td>
                        <Badge tone={tk.status === 'open' ? 'success' : 'default'}>
                          {tk.status === 'open' ? t('Offen') : t('Geschlossen')}
                        </Badge>
                      </td>
                      <td>
                        {tk.status === 'open' && (
                          <Button small variant="ghost" onClick={() => closeTicket(tk)}>
                            {t('Schließen')}
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}
      <SaveBar dirty={dirty} saving={saving} onSave={save} onReset={reset} />
    </>
  );
}
