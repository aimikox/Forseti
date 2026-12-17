import type { Poll } from '@forseti/shared';
import { Vote } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { api, enc } from '../api';
import { ChannelSelect } from '../components/pickers';
import { useToast } from '../components/Toast';
import { Badge, Button, Card, Empty, Field, Grid, NumberInput, PageHeader, relative, SaveBar, TextInput, Toggle } from '../components/ui';
import { useGuild, useSection } from '../context';
import { t } from '../i18n';

const NUMBERS = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣', '7️⃣', '8️⃣', '9️⃣', '🔟'];

export function PollsPage() {
  const { guildId, meta, settings } = useGuild();
  const toast = useToast();
  const module = useSection('polls');
  const [polls, setPolls] = useState<Poll[]>([]);
  const [channelId, setChannelId] = useState<string | null>(null);
  const [question, setQuestion] = useState('');
  const [options, setOptions] = useState(['', '']);
  const [minutes, setMinutes] = useState(60);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => setPolls(await api.get<Poll[]>(`/guilds/${enc(guildId)}/polls`)), [guildId]);
  useEffect(() => {
    load().catch((e: Error) => toast.error(e.message));
  }, [load, toast]);

  const create = async () => {
    const opts = options.map((o) => o.trim()).filter(Boolean);
    if (!channelId || !question.trim() || opts.length < 2) return toast.error(t('Raum, Frage und mindestens zwei Optionen angeben.'));
    setBusy(true);
    try {
      await api.post(`/guilds/${enc(guildId)}/polls`, { channelId, question: question.trim(), options: opts, durationMinutes: minutes });
      toast.success(t('Umfrage gestartet'));
      setQuestion('');
      setOptions(['', '']);
      await load();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const end = async (p: Poll) => {
    await api.post(`/guilds/${enc(guildId)}/polls/${p.id}/end`).catch((e: Error) => toast.error(e.message));
    await load();
  };
  const remove = async (p: Poll) => {
    await api.del(`/guilds/${enc(guildId)}/polls/${p.id}`).catch((e: Error) => toast.error(e.message));
    await load();
  };

  const channelName = (id: string) => meta?.channels.find((c) => c.id === id)?.name ?? id;

  return (
    <>
      <PageHeader
        title={t('Umfragen')}
        description={t('Schnelle Abstimmungen per Reaktion. Im Chat: {example}', {
          example: `${settings?.general.prefix}poll 1h ${t('Frage | Option A | Option B')}`,
        })}
        icon={Vote}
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
          <Toggle
            checked={module.draft.everyoneCanCreate}
            onChange={(everyoneCanCreate) => module.update({ everyoneCanCreate })}
            label={t('Alle Mitglieder dürfen Umfragen starten')}
            description={t('Wenn aus, können nur Moderatoren den Befehl nutzen.')}
          />
        </Card>
      )}

      <Card title={t('Neue Umfrage')}>
        <Grid>
          <Field label={t('Raum')}>
            <ChannelSelect value={channelId} onChange={setChannelId} allowNone={false} />
          </Field>
          <Field label={t('Dauer')} hint={t('0 = ohne Zeitlimit (manuell beenden)')}>
            <NumberInput value={minutes} min={0} max={43200} onChange={setMinutes} suffix={t('Minuten')} />
          </Field>
        </Grid>
        <Field label={t('Frage')}>
          <TextInput value={question} onChange={setQuestion} maxLength={256} placeholder={t('Was sollen wir als Nächstes spielen?')} />
        </Field>
        <div className="rows">
          {options.map((o, i) => (
            <div key={i} className="row-inline">
              <span className="option-num">{NUMBERS[i]}</span>
              <input
                className="input"
                value={o}
                maxLength={100}
                placeholder={t('Option {n}', { n: i + 1 })}
                onChange={(e) => setOptions(options.map((x, j) => (j === i ? e.target.value : x)))}
              />
              {options.length > 2 && (
                <Button small variant="ghost" onClick={() => setOptions(options.filter((_, j) => j !== i))}>
                  ✕
                </Button>
              )}
            </div>
          ))}
        </div>
        <div className="button-row">
          {options.length < 10 && (
            <Button variant="secondary" small onClick={() => setOptions([...options, ''])}>
              {t('+ Option')}
            </Button>
          )}
          <Button onClick={create} loading={busy}>
            {t('Umfrage starten')}
          </Button>
        </div>
      </Card>

      <Card title={t('Umfragen')}>
        {polls.length === 0 ? (
          <Empty icon={Vote} title={t('Noch keine Umfragen')} />
        ) : (
          <div className="list">
            {polls.map((p) => {
              const total = p.results?.reduce((a, b) => a + b, 0) ?? 0;
              return (
                <div key={p.id} className="list-item">
                  <div className="list-main">
                    <strong>{p.question}</strong>
                    <div className="muted small">
                      #{channelName(p.channelId)} ·{' '}
                      {p.ended
                        ? t('beendet · {n} Stimmen', { n: total })
                        : p.endsAt
                          ? t('endet {when}', { when: relative(p.endsAt) })
                          : t('ohne Zeitlimit')}
                    </div>
                    {p.results && (
                      <div className="poll-results">
                        {p.options.map((o, i) => {
                          const pct = total ? Math.round(((p.results![i] ?? 0) / total) * 100) : 0;
                          return (
                            <div key={i} className="poll-row">
                              <span>{o}</span>
                              <div className="progress">
                                <div style={{ width: `${pct}%` }} />
                              </div>
                              <span className="muted small">{pct} %</span>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                  <div className="row-actions">
                    {p.ended ? <Badge>{t('Beendet')}</Badge> : <Badge tone="success">{t('Läuft')}</Badge>}
                    {!p.ended && (
                      <Button small variant="secondary" onClick={() => end(p)}>
                        {t('Beenden')}
                      </Button>
                    )}
                    <Button small variant="ghost" onClick={() => remove(p)}>
                      {t('Löschen')}
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Card>
      <SaveBar dirty={module.dirty} saving={module.saving} onSave={module.save} onReset={module.reset} />
    </>
  );
}
