import type { Giveaway } from '@forseti/shared';
import { Gift, PartyPopper } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { api, enc } from '../api';
import { ChannelSelect, EmojiInput, useRoomName } from '../components/pickers';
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
  relative,
  SaveBar,
  Select,
  TextArea,
  TextInput,
  Toggle,
} from '../components/ui';
import { useGuild, useSection } from '../context';
import { t } from '../i18n';

const UNITS = [
  { value: '1', label: t('Minuten') },
  { value: '60', label: t('Stunden') },
  { value: '1440', label: t('Tage') },
];

export function GiveawaysPage() {
  const { guildId, settings } = useGuild();
  const roomName = useRoomName();
  const toast = useToast();
  const module = useSection('giveaways');
  const [list, setList] = useState<Giveaway[]>([]);
  const [channelId, setChannelId] = useState<string | null>(null);
  const [prize, setPrize] = useState('');
  const [description, setDescription] = useState('');
  const [winners, setWinners] = useState(1);
  const [amount, setAmount] = useState(1);
  const [unit, setUnit] = useState('1440');
  const [requiredRoomId, setRequiredRoomId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => setList(await api.get<Giveaway[]>(`/guilds/${enc(guildId)}/giveaways`)), [guildId]);
  useEffect(() => {
    load().catch((e: Error) => toast.error(e.message));
  }, [load, toast]);

  const start = async () => {
    if (!channelId || !prize.trim()) return toast.error(t('Raum und Preis angeben.'));
    setBusy(true);
    try {
      await api.post(`/guilds/${enc(guildId)}/giveaways`, {
        channelId,
        prize: prize.trim(),
        description,
        winnerCount: winners,
        durationMinutes: amount * Number(unit),
        requiredRoomId,
      });
      toast.success(t('Gewinnspiel gestartet'));
      setPrize('');
      setDescription('');
      await load();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const action = async (g: Giveaway, what: 'end' | 'reroll' | 'delete') => {
    try {
      if (what === 'delete') await api.del(`/guilds/${enc(guildId)}/giveaways/${g.id}`);
      else await api.post(`/guilds/${enc(guildId)}/giveaways/${g.id}/${what}`);
      await load();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  const p = settings?.general.prefix ?? '!';

  return (
    <>
      <PageHeader
        title={t('Gewinnspiele')}
        description={t('Mitglieder nehmen per Reaktion teil, Gewinner werden automatisch ausgelost. Im Chat: {example}', {
          example: `${p}giveaway 1d 1 ${t('Preis')}`,
        })}
        icon={PartyPopper}
        actions={
          module.draft && (
            <Toggle
              checked={module.draft.enabled}
              onChange={(enabled) => module.update({ enabled })}
              label={module.draft.enabled ? t('Aktiv') : t('Inaktiv')}
            />
          )
        }
      />
      {module.draft && (
        <Card>
          <Field label={t('Teilnahme-Emoji')}>
            <EmojiInput value={module.draft.emoji} onChange={(emoji) => module.update({ emoji })} />
          </Field>
        </Card>
      )}

      <Card title={t('Neues Gewinnspiel')}>
        <Grid>
          <Field label={t('Preis')}>
            <TextInput value={prize} onChange={setPrize} maxLength={200} placeholder={t('z. B. Steam-Gutschein 20 €')} />
          </Field>
          <Field label={t('Raum')}>
            <ChannelSelect value={channelId} onChange={setChannelId} allowNone={false} />
          </Field>
          <Field label={t('Dauer')}>
            <div className="row-inline">
              <NumberInput value={amount} min={1} max={1000} onChange={setAmount} />
              <Select value={unit} onChange={setUnit} options={UNITS} />
            </div>
          </Field>
          <Field label={t('Anzahl Gewinner')}>
            <NumberInput value={winners} min={1} max={20} onChange={setWinners} />
          </Field>
          <Field label={t('Nur für Mitglieder dieses Raums (optional)')} hint={t('Beim Auslosen zählt nur, wer in diesem Raum ist.')}>
            <ChannelSelect value={requiredRoomId} onChange={setRequiredRoomId} />
          </Field>
        </Grid>
        <Field label={t('Beschreibung (optional)')}>
          <TextArea value={description} onChange={setDescription} maxLength={1000} rows={2} />
        </Field>
        <Button onClick={start} loading={busy}>
          {t('Gewinnspiel starten')}
        </Button>
      </Card>

      <Card title={t('Gewinnspiele')}>
        {list.length === 0 ? (
          <Empty icon={Gift} title={t('Noch keine Gewinnspiele')} />
        ) : (
          <div className="list">
            {list.map((g) => (
              <div key={g.id} className="list-item">
                <div className="list-main">
                  <strong>{g.prize}</strong>
                  <div className="muted small">
                    {roomName(g.channelId)} · {t('{n} Gewinner', { n: g.winnerCount })} ·{' '}
                    {g.ended ? t('endete {when}', { when: formatDate(g.endsAt) }) : t('endet {when}', { when: relative(g.endsAt) })}
                  </div>
                  {g.ended && (
                    <div className="small">
                      {g.winners.length ? (
                        <>
                          {t('Gewinner:')} <span className="mono">{g.winners.join(', ')}</span>
                        </>
                      ) : (
                        <span className="muted">{t('Keine gültigen Teilnehmer')}</span>
                      )}
                    </div>
                  )}
                </div>
                <div className="row-actions">
                  {g.ended ? <Badge>{t('Beendet')}</Badge> : <Badge tone="success">{t('Läuft')}</Badge>}
                  {!g.ended && (
                    <Button small variant="secondary" onClick={() => action(g, 'end')}>
                      {t('Jetzt auslosen')}
                    </Button>
                  )}
                  {g.ended && (
                    <Button small variant="secondary" onClick={() => action(g, 'reroll')}>
                      {t('Neu auslosen')}
                    </Button>
                  )}
                  <Button small variant="ghost" onClick={() => action(g, 'delete')}>
                    {t('Löschen')}
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>
      <SaveBar dirty={module.dirty} saving={module.saving} onSave={module.save} onReset={module.reset} />
    </>
  );
}
