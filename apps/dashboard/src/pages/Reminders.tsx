import type { Reminder } from '@forseti/shared';
import { AlarmClock } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { api, enc } from '../api';
import { useToast } from '../components/Toast';
import { Button, Card, Empty, Field, formatDate, NumberInput, PageHeader, relative, SaveBar, Toggle } from '../components/ui';
import { useGuild, useSection } from '../context';
import { t } from '../i18n';

export function RemindersPage() {
  const { guildId, meta, settings } = useGuild();
  const toast = useToast();
  const { draft, update, dirty, saving, save, reset } = useSection('reminders');
  const [list, setList] = useState<Reminder[]>([]);

  const load = useCallback(async () => setList(await api.get<Reminder[]>(`/guilds/${enc(guildId)}/reminders`)), [guildId]);
  useEffect(() => {
    load().catch((e: Error) => toast.error(e.message));
  }, [load, toast]);

  if (!draft) return null;
  const p = settings?.general.prefix ?? '!';
  const channelName = (id: string) => meta?.channels.find((c) => c.id === id)?.name ?? id;

  const remove = async (r: Reminder) => {
    await api.del(`/guilds/${enc(guildId)}/reminders/${r.id}`).catch((e: Error) => toast.error(e.message));
    await load();
  };

  return (
    <>
      <PageHeader
        title={t('Erinnerungen')}
        description={t('Mitglieder lassen sich erinnern: {a} · {b} · {c}', {
          a: `${p}remind 2h ${t('Pizza aus dem Ofen')}`,
          b: `${p}reminders`,
          c: `${p}delreminder <${t('Nr.')}>`,
        })}
        icon={AlarmClock}
        actions={
          <Toggle checked={draft.enabled} onChange={(enabled) => update({ enabled })} label={draft.enabled ? t('Aktiv') : t('Inaktiv')} />
        }
      />
      <Card>
        <Field label={t('Max. offene Erinnerungen pro Mitglied')}>
          <NumberInput value={draft.maxPerUser} min={1} max={100} onChange={(maxPerUser) => update({ maxPerUser })} />
        </Field>
      </Card>
      <Card title={t('Offene Erinnerungen ({n})', { n: list.length })}>
        {list.length === 0 ? (
          <Empty icon={AlarmClock} title={t('Keine offenen Erinnerungen')} />
        ) : (
          <div className="list">
            {list.map((r) => (
              <div key={r.id} className="list-item">
                <div className="list-main">
                  <strong>{r.text}</strong>
                  <div className="muted small">
                    <span className="mono">{r.userId}</span> · #{channelName(r.channelId)} · {relative(r.dueAt)} ({formatDate(r.dueAt)})
                  </div>
                </div>
                <Button small variant="ghost" onClick={() => remove(r)}>
                  {t('Löschen')}
                </Button>
              </div>
            ))}
          </div>
        )}
      </Card>
      <SaveBar dirty={dirty} saving={saving} onSave={save} onReset={reset} />
    </>
  );
}
