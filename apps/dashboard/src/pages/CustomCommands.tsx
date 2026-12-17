import { type CustomCommand, type CustomCommandInput, defaultCustomCommand } from '@forseti/shared';
import { Puzzle } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { api, enc } from '../api';
import { MessageEditor, MessagePreview, PlaceholderHelp, usePreviewVars } from '../components/message';
import { ChannelMultiSelect, EmojiInput, PowerSelect } from '../components/pickers';
import { useToast } from '../components/Toast';
import {
  Badge,
  Button,
  Card,
  Confirm,
  Empty,
  Field,
  Grid,
  Loading,
  NumberInput,
  PageHeader,
  SaveBar,
  Select,
  TagInput,
  TextInput,
  Toggle,
} from '../components/ui';
import { useGuild, useSection } from '../context';
import { t } from '../i18n';

export function CustomCommandsPage() {
  const { guildId, settings } = useGuild();
  const toast = useToast();
  const module = useSection('customCommands');
  const [list, setList] = useState<CustomCommand[] | null>(null);
  const [editing, setEditing] = useState<{ id: number | null; data: CustomCommandInput } | null>(null);
  const [confirm, setConfirm] = useState<CustomCommand | null>(null);
  const p = settings?.general.prefix ?? '!';

  const load = useCallback(async () => setList(await api.get<CustomCommand[]>(`/guilds/${enc(guildId)}/commands`)), [guildId]);
  useEffect(() => {
    load().catch((e: Error) => toast.error(e.message));
  }, [load, toast]);

  const toggle = async (c: CustomCommand) => {
    await api
      .put(`/guilds/${enc(guildId)}/commands/${c.id}`, { ...strip(c), enabled: !c.enabled })
      .catch((e: Error) => toast.error(e.message));
    await load();
  };

  const remove = async (c: CustomCommand) => {
    setConfirm(null);
    await api.del(`/guilds/${enc(guildId)}/commands/${c.id}`).catch((e: Error) => toast.error(e.message));
    await load();
  };

  if (editing) {
    return (
      <CommandEditor
        id={editing.id}
        initial={editing.data}
        onClose={async (saved) => {
          setEditing(null);
          if (saved) await load();
        }}
      />
    );
  }

  return (
    <>
      <PageHeader
        title={t('Eigene Befehle')}
        description={t('Eigene Chat-Befehle mit Text, Bild, Platzhaltern, Raum-Einladungen, Abklingzeit und mehr.')}
        icon={Puzzle}
        actions={
          <>
            {module.draft && (
              <Toggle
                checked={module.draft.enabled}
                onChange={(enabled) => module.update({ enabled })}
                label={module.draft.enabled ? t('Aktiv') : t('Inaktiv')}
              />
            )}
            <Button onClick={() => setEditing({ id: null, data: defaultCustomCommand() })}>{t('+ Neuer Befehl')}</Button>
          </>
        }
      />
      <Card>
        {!list ? (
          <Loading />
        ) : list.length === 0 ? (
          <Empty icon={Puzzle} title={t('Noch keine eigenen Befehle')}>
            {t('Zum Beispiel')}{' '}
            <code>
              {p}
              {t('regeln')}
            </code>{' '}
            {t('oder')}{' '}
            <code>
              {p}
              {t('socials')}
            </code>
            .
          </Empty>
        ) : (
          <div className="list">
            {list.map((c) => (
              <div key={c.id} className={`list-item ${c.enabled ? '' : 'is-off'}`}>
                <div className="list-main">
                  <strong className="mono">
                    {p}
                    {c.name}
                  </strong>
                  {c.aliases.length > 0 && <span className="muted small"> · {c.aliases.map((a) => p + a).join(', ')}</span>}
                  <div className="muted small">{c.description || c.content.slice(0, 100) || c.imageUrl || '—'}</div>
                </div>
                <div className="row-actions">
                  {c.modOnly && <Badge tone="warning">{t('Mods')}</Badge>}
                  {c.inviteRoomIds.length > 0 && <Badge tone="accent">{t('Einladung')}</Badge>}
                  {!c.everywhere && <Badge>{t('Nur dieser Space')}</Badge>}
                  <span className="muted small">{t('{n}× genutzt', { n: c.uses })}</span>
                  <Toggle checked={c.enabled} onChange={() => toggle(c)} />
                  <Button small variant="secondary" onClick={() => setEditing({ id: c.id, data: strip(c) })}>
                    {t('Bearbeiten')}
                  </Button>
                  <Button small variant="ghost" onClick={() => setConfirm(c)}>
                    {t('Löschen')}
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>
      {confirm && (
        <Confirm
          text={t('Befehl {cmd} löschen?', { cmd: `${p}${confirm.name}` })}
          onConfirm={() => remove(confirm)}
          onCancel={() => setConfirm(null)}
          confirmLabel={t('Löschen')}
        />
      )}
      <SaveBar dirty={module.dirty} saving={module.saving} onSave={module.save} onReset={module.reset} />
    </>
  );
}

function strip(c: CustomCommand): CustomCommandInput {
  const { id: _i, guildId: _g, uses: _u, createdAt: _c, updatedAt: _up, ...rest } = c;
  return { ...defaultCustomCommand(), ...rest };
}

function CommandEditor({ id, initial, onClose }: { id: number | null; initial: CustomCommandInput; onClose(saved: boolean): void }) {
  const { guildId, settings } = useGuild();
  const toast = useToast();
  const vars = usePreviewVars();
  const [data, setData] = useState(initial);
  const [saving, setSaving] = useState(false);
  const set = (patch: Partial<CustomCommandInput>) => setData((d) => ({ ...d, ...patch }));
  const p = settings?.general.prefix ?? '!';
  const cleanName = (s: string) => {
    const name = s.toLowerCase().replace(/\s/g, '');
    return (name.startsWith(p.toLowerCase()) ? name.slice(p.length) : name).replace(/^[!/.?]+/, '');
  };

  const submit = async () => {
    if (!data.name.trim()) return toast.error(t('Bitte einen Namen angeben.'));
    setSaving(true);
    try {
      if (id) await api.put(`/guilds/${enc(guildId)}/commands/${id}`, data);
      else await api.post(`/guilds/${enc(guildId)}/commands`, data);
      toast.success(t('Befehl gespeichert'));
      onClose(true);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <PageHeader
        title={id ? t('{cmd} bearbeiten', { cmd: `${p}${initial.name}` }) : t('Neuer Befehl')}
        icon={Puzzle}
        actions={
          <Button variant="ghost" onClick={() => onClose(false)}>
            {t('← Zurück')}
          </Button>
        }
      />
      <div className="split">
        <div>
          <Card title={t('Befehl')}>
            <Grid>
              <Field label={t('Name')} hint={t('Aufruf mit {cmd}', { cmd: `${p}${data.name || 'name'}` })}>
                <TextInput value={data.name} onChange={(name) => set({ name: cleanName(name) })} maxLength={32} placeholder={t('regeln')} />
              </Field>
              <Field label={t('Aliase')}>
                <TagInput
                  values={data.aliases}
                  onChange={(aliases) => set({ aliases: [...new Set(aliases.map(cleanName).filter(Boolean))] })}
                  placeholder={t('z. B. rules')}
                  max={10}
                />
              </Field>
            </Grid>
            <Field label={t('Beschreibung (für die Hilfe)')}>
              <TextInput value={data.description} onChange={(description) => set({ description })} maxLength={200} />
            </Field>
            <Toggle
              checked={data.everywhere}
              onChange={(everywhere) => set({ everywhere })}
              label={t('In allen Räumen des Bots')}
              description={t(
                'Ein: Der Befehl funktioniert auch in Räumen außerhalb dieses Space und in Direktnachrichten. Aus: nur in diesem Space.',
              )}
            />
          </Card>

          <Card title={t('Antwort')}>
            <Field label={t('Art der Antwort')}>
              <Select
                value={data.responseType}
                onChange={(responseType) => set({ responseType })}
                options={[
                  { value: 'text', label: t('Nachricht') },
                  { value: 'none', label: t('Keine (nur Aktionen)') },
                ]}
              />
            </Field>
            {data.responseType !== 'none' && (
              <>
                <MessageEditor
                  text={data.content}
                  onText={(content) => set({ content })}
                  imageUrl={data.imageUrl}
                  onImageUrl={(imageUrl) => set({ imageUrl })}
                />
                <PlaceholderHelp
                  extra={[
                    ['{args}', t('Alles nach dem Befehl')],
                    ['{args.1}', t('Erstes Argument (bis .9)')],
                    ['{target}', t('Erste Erwähnung (sonst Autor)')],
                    ['{target.name}', t('Name der Erwähnung')],
                    ['{channel}', t('Aktueller Raum')],
                    ['{uses}', t('Wie oft genutzt')],
                    ['{range:1-100}', t('Zufallszahl')],
                  ]}
                />
                <Toggle checked={data.replyToUser} onChange={(replyToUser) => set({ replyToUser })} label={t('Als Antwort senden')} />
                <Toggle checked={data.sendAsDm} onChange={(sendAsDm) => set({ sendAsDm })} label={t('Per Direktnachricht senden')} />
                <Field label={t('Antwort automatisch löschen nach')} hint={t('0 = nie')}>
                  <NumberInput
                    value={data.deleteResponseAfterSeconds}
                    min={0}
                    max={3600}
                    onChange={(deleteResponseAfterSeconds) => set({ deleteResponseAfterSeconds })}
                    suffix={t('Sek.')}
                  />
                </Field>
              </>
            )}
          </Card>

          <Card title={t('Aktionen')}>
            <Grid>
              <Field label={t('In diese Räume einladen')} hint={t('Wer den Befehl nutzt, bekommt eine Einladung.')}>
                <ChannelMultiSelect values={data.inviteRoomIds} onChange={(inviteRoomIds) => set({ inviteRoomIds })} max={10} />
              </Field>
              <Field label={t('Reaktionen auf den Befehl')}>
                <ReactionsEditor values={data.reactions} onChange={(reactions) => set({ reactions })} />
              </Field>
            </Grid>
            <Toggle
              checked={data.deleteTrigger}
              onChange={(deleteTrigger) => set({ deleteTrigger })}
              label={t('Befehlsnachricht löschen')}
            />
          </Card>

          <Card title={t('Einschränkungen')}>
            <Grid>
              <Field label={t('Nötiges Power-Level im Space')}>
                <PowerSelect value={data.minPower} onChange={(minPower) => set({ minPower })} zeroLabel={t('Alle (0)')} />
              </Field>
              <Field label={t('Nur in diesen Räumen')} hint={t('Leer = überall.')}>
                <ChannelMultiSelect values={data.allowedChannelIds} onChange={(allowedChannelIds) => set({ allowedChannelIds })} max={25} />
              </Field>
              <Field label={t('Abklingzeit pro Mitglied')}>
                <NumberInput
                  value={data.cooldownSeconds}
                  min={0}
                  max={86400}
                  onChange={(cooldownSeconds) => set({ cooldownSeconds })}
                  suffix={t('Sek.')}
                />
              </Field>
            </Grid>
            <Toggle checked={data.modOnly} onChange={(modOnly) => set({ modOnly })} label={t('Nur für Moderatoren')} />
            <Toggle checked={data.enabled} onChange={(enabled) => set({ enabled })} label={t('Befehl aktiv')} />
          </Card>
        </div>
        <div className="sticky-preview">
          <div className="preview-label">{t('Vorschau')}</div>
          {data.responseType !== 'none' ? (
            <MessagePreview content={data.content} imageUrl={data.imageUrl} vars={vars} />
          ) : (
            <p className="muted small">{t('Dieser Befehl sendet keine Antwort.')}</p>
          )}
          <Button onClick={submit} loading={saving}>
            {t('Speichern')}
          </Button>
        </div>
      </div>
    </>
  );
}

function ReactionsEditor({ values, onChange }: { values: string[]; onChange(v: string[]): void }) {
  const [next, setNext] = useState('');
  return (
    <div>
      <div className="chips">
        {values.map((v, i) => (
          <span key={i} className="chip">
            {v}
            <button type="button" onClick={() => onChange(values.filter((_, j) => j !== i))}>
              ✕
            </button>
          </span>
        ))}
      </div>
      {values.length < 10 && (
        <div className="row-inline">
          <EmojiInput value={next} onChange={setNext} />
          <Button
            small
            variant="secondary"
            disabled={!next}
            onClick={() => {
              onChange([...values, next]);
              setNext('');
            }}
          >
            +
          </Button>
        </div>
      )}
    </div>
  );
}
