import {
  EVENT_ID_RE,
  emptyRoomMessage,
  type FetchedMessage,
  type MessagePreset,
  messageHasContent,
  ROOM_ID_RE,
  type RoomMessage,
  type SentMessage,
} from '@forseti/shared';
import { Copy, MessageSquareText, Pencil, Plus, Save, Send, Trash2 } from 'lucide-react';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { api, enc } from '../api';
import { MessageEditor, MessagePreview, PlaceholderHelp } from '../components/message';
import { ChannelSelect, useRoomName } from '../components/pickers';
import { useToast } from '../components/Toast';
import { Badge, Button, Card, Confirm, Field, Loading, Modal, PageHeader, relative, TextInput, Toggle } from '../components/ui';
import { useGuild } from '../context';
import { t } from '../i18n';

export function MessagesPage() {
  const { guildId } = useGuild();
  return <MessageSender key={guildId} />;
}

type EditTarget = { channelId: string; messageId: string };
type DeleteRequest = { kind: 'preset'; item: MessagePreset } | { kind: 'sent'; item: SentMessage };

function summary(m: RoomMessage): string {
  const line = m.text.split('\n').find((l) => l.trim()) ?? '';
  const text = line.replace(/^[#>\-*\s]+|[*_~`]/g, '').trim() || (m.imageUrl ? t('Bild') : t('(leer)'));
  return text.length > 70 ? `${text.slice(0, 69)}…` : text;
}

function parseMessageRef(raw: string): { channelId?: string; messageId: string } | null {
  const text = raw.trim();
  const link = /matrix\.to\/#\/([^/\s?]+)\/([^/\s?]+)/.exec(text);
  if (link) {
    try {
      const [channelId, messageId] = [decodeURIComponent(link[1]!), decodeURIComponent(link[2]!)];
      if (EVENT_ID_RE.test(messageId)) return ROOM_ID_RE.test(channelId) ? { channelId, messageId } : { messageId };
    } catch {
      return null;
    }
  }
  if (EVENT_ID_RE.test(text)) return { messageId: text };
  return null;
}

function MessageSender() {
  const { guildId, meta } = useGuild();
  const toast = useToast();
  const roomName = useRoomName();
  const base = `/guilds/${enc(guildId)}/messages`;
  const [msg, setMsg] = useState<RoomMessage>(emptyRoomMessage);
  const [baseline, setBaseline] = useState(() => JSON.stringify(emptyRoomMessage()));
  const channelKey = `messageRoom:${guildId}`;
  const [channelId, setChannelIdState] = useState<string | null>(() => localStorage.getItem(channelKey));
  const setChannelId = (id: string | null) => {
    setChannelIdState(id);
    if (id) localStorage.setItem(channelKey, id);
  };
  const [target, setTarget] = useState<EditTarget | null>(null);
  const [preset, setPreset] = useState<MessagePreset | null>(null);
  const [presets, setPresets] = useState<MessagePreset[] | null>(null);
  const [sent, setSent] = useState<SentMessage[] | null>(null);
  const [pending, setPending] = useState<(() => void) | null>(null);
  const [saveAs, setSaveAs] = useState(false);
  const [toDelete, setToDelete] = useState<DeleteRequest | null>(null);
  const [busy, setBusy] = useState<'send' | 'save' | 'fetch' | null>(null);
  const [ref, setRef] = useState('');
  const dirty = JSON.stringify(msg) !== baseline;

  const loadPresets = useCallback(async () => setPresets(await api.get<MessagePreset[]>(`${base}/presets`)), [base]);
  const loadSent = useCallback(async () => setSent(await api.get<SentMessage[]>(`${base}/sent`)), [base]);
  useEffect(() => {
    loadPresets().catch((e: Error) => toast.error(e.message));
    loadSent().catch((e: Error) => toast.error(e.message));
  }, [loadPresets, loadSent, toast]);

  // Editor-Zustand

  const replace = (m: RoomMessage) => {
    setMsg({ ...m });
    setBaseline(JSON.stringify(m));
  };
  const scrollToEditor = () => document.querySelector('.page-header')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  const guard = (fn: () => void) => (dirty ? setPending(() => fn) : fn());
  const set = (patch: Partial<RoomMessage>) => setMsg((m) => ({ ...m, ...patch }));

  const hasContent = messageHasContent(msg);
  const targetRoom = target?.channelId ?? channelId;

  const vars: Record<string, string> = {
    server: meta?.guild.name ?? t('Mein Space'),
    'server.id': guildId,
    'server.icon': meta?.guild.iconUrl ?? '',
    memberCount: String(meta?.guild.memberCount ?? 42),
    channel: targetRoom ? roomName(targetRoom) : `#${t('raum')}`,
  };

  // Aktionen

  const newMessage = () =>
    guard(() => {
      replace(emptyRoomMessage());
      setPreset(null);
      setTarget(null);
    });

  const loadPreset = (p: MessagePreset) =>
    guard(() => {
      replace(p.message);
      setPreset(p);
      setTarget(null);
      toast.info(t('Vorlage „{name}“ geladen', { name: p.name }));
    });

  const editSent = (s: SentMessage) =>
    guard(() => {
      replace(s.message);
      setTarget({ channelId: s.channelId, messageId: s.messageId });
      setChannelId(s.channelId);
      setPreset(null);
      scrollToEditor();
    });

  const savePreset = async (name: string, id?: number) => {
    setBusy('save');
    try {
      const body = { name, message: msg };
      const saved = id
        ? await api.put<MessagePreset>(`${base}/presets/${id}`, body)
        : await api.post<MessagePreset>(`${base}/presets`, body);
      setPreset(saved);
      setBaseline(JSON.stringify(msg));
      setSaveAs(false);
      toast.success(t('Vorlage „{name}“ gespeichert', { name: saved.name }));
      await loadPresets();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const send = async () => {
    if (!targetRoom) return toast.error(t('Bitte einen Raum wählen.'));
    if (!hasContent) return toast.error(t('Die Nachricht ist leer.'));
    setBusy('send');
    try {
      await api.post<SentMessage>(`${base}/send`, { channelId: targetRoom, message: msg, messageId: target?.messageId ?? null });
      toast.success(target ? t('Nachricht aktualisiert') : t('Nachricht gesendet'));
      if (!preset) setBaseline(JSON.stringify(msg));
      await loadSent();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const fetchMessage = async (e: FormEvent) => {
    e.preventDefault();
    const parsed = parseMessageRef(ref);
    if (!parsed) return toast.error(t('Bitte einen gültigen Nachrichtenlink (matrix.to) oder eine Nachrichten-ID ($…) eingeben.'));
    const ch = parsed.channelId ?? channelId;
    if (!ch) return toast.error(t('Bei einer reinen Nachrichten-ID bitte zuerst rechts den Raum wählen.'));
    setBusy('fetch');
    try {
      const res = await api.post<FetchedMessage>(`${base}/fetch`, { channelId: ch, messageId: parsed.messageId });
      guard(() => {
        replace(res.message);
        setChannelId(res.channelId);
        setTarget(res.editable ? { channelId: res.channelId, messageId: res.messageId } : null);
        setPreset(null);
        setRef('');
        scrollToEditor();
        toast.info(
          res.editable
            ? t('Nachricht geladen. Änderungen aktualisieren das Original.')
            : t('Nachricht als Kopie geladen. Sie stammt nicht vom Bot und kann nur neu gesendet werden.'),
        );
      });
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const confirmDelete = async () => {
    const req = toDelete;
    setToDelete(null);
    if (!req) return;
    try {
      if (req.kind === 'preset') {
        await api.del(`${base}/presets/${req.item.id}`);
        if (preset?.id === req.item.id) setPreset(null);
        toast.success(t('Vorlage gelöscht'));
        await loadPresets();
      } else {
        await api.del(`${base}/sent/${req.item.id}`);
        if (target?.messageId === req.item.messageId) setTarget(null);
        toast.success(t('Nachricht gelöscht'));
        await loadSent();
      }
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  // Darstellung

  return (
    <>
      <PageHeader
        title={t('Nachrichten')}
        description={t(
          'Schreibe formatierte Nachrichten im Namen des Bots, speichere sie als Vorlage und bearbeite sie später direkt im Raum.',
        )}
        icon={MessageSquareText}
        actions={
          <Button variant="secondary" onClick={newMessage}>
            <Plus size={16} /> {t('Neue Nachricht')}
          </Button>
        }
      />

      <Card
        title={t('Vorlagen')}
        description={
          preset ? (
            <>
              {t('Geladen: {name}', { name: preset.name })} {dirty && <Badge tone="warning">{t('Geändert')}</Badge>}
            </>
          ) : (
            t('Speichere Nachrichten als Vorlage und lade sie später mit einem Klick wieder.')
          )
        }
        actions={
          <>
            {preset && (
              <Button
                small
                variant="secondary"
                onClick={() => void savePreset(preset.name, preset.id)}
                loading={busy === 'save'}
                disabled={!dirty}
              >
                <Save size={15} /> {t('Speichern')}
              </Button>
            )}
            <Button small variant={preset ? 'ghost' : 'secondary'} onClick={() => setSaveAs(true)} disabled={!hasContent}>
              <Copy size={15} /> {preset ? t('Speichern unter …') : t('Als Vorlage speichern')}
            </Button>
          </>
        }
      >
        {presets === null ? (
          <Loading />
        ) : presets.length === 0 ? (
          <p className="muted small">{t('Noch keine Vorlagen. Gestalte unten eine Nachricht und speichere sie als Vorlage.')}</p>
        ) : (
          <div className="preset-grid">
            {presets.map((p) => (
              <div key={p.id} className={`preset-tile ${preset?.id === p.id ? 'active' : ''}`}>
                <button type="button" className="preset-load" onClick={() => loadPreset(p)} title={t('Vorlage laden')}>
                  <span className="preset-text">
                    <strong>{p.name}</strong>
                    <span className="muted small">{summary(p.message)}</span>
                    <span className="muted small">{t('geändert {when}', { when: relative(p.updatedAt) })}</span>
                  </span>
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={t('Vorlage „{name}“ löschen', { name: p.name })}
                  title={t('Löschen')}
                  onClick={() => setToDelete({ kind: 'preset', item: p })}
                >
                  <Trash2 size={16} />
                </button>
              </div>
            ))}
          </div>
        )}
      </Card>

      <div className="split">
        <Card title={t('Nachricht')}>
          <MessageEditor
            label={t('Text')}
            text={msg.text}
            onText={(text) => set({ text })}
            imageUrl={msg.imageUrl}
            onImageUrl={(imageUrl) => set({ imageUrl })}
            rows={10}
            placeholder={t('Markdown: **fett**, *kursiv*, ### Überschrift, - Liste, > Zitat, [Link](https://…)')}
          />
          <PlaceholderHelp
            items={[
              ['{server}', t('Name des Space')],
              ['{memberCount}', t('Mitgliederzahl')],
              ['{channel}', t('Raum, in den gesendet wird')],
              ['{server.icon}', t('Bild des Space (für das Bild-Feld)')],
              ['{random:a|b|c}', t('Zufällige Auswahl')],
            ]}
          />
          <Toggle
            checked={msg.mentions}
            onChange={(mentions) => set({ mentions })}
            label={t('Erwähnte benachrichtigen')}
            description={t(
              'Ein: genannte Nutzer (@name:server.tld) und @room bekommen eine Benachrichtigung. Aus: Sie stehen nur im Text.',
            )}
          />
          <Toggle
            checked={msg.notice}
            onChange={(notice) => set({ notice })}
            label={t('Als stillen Hinweis senden')}
            description={t('Nachrichtentyp m.notice: erscheint unauffälliger und löst keine Benachrichtigung aus.')}
          />
        </Card>

        {/* auf dem Handy direkt nach dem Editor */}
        <div className="sticky-preview">
          <div className="send-box">
            {target ? (
              <>
                <div className="alert alert-info">
                  {t('Du bearbeitest eine gesendete Nachricht in {channel}.', { channel: roomName(target.channelId) })}
                </div>
                <Button onClick={send} loading={busy === 'send'} disabled={!hasContent}>
                  <Pencil size={16} /> {t('Nachricht aktualisieren')}
                </Button>
                <Button variant="ghost" onClick={() => setTarget(null)}>
                  {t('Stattdessen als neue Nachricht senden')}
                </Button>
              </>
            ) : (
              <>
                <Field label={t('Raum')}>
                  <ChannelSelect value={channelId} onChange={setChannelId} allowNone={false} />
                </Field>
                <Button onClick={send} loading={busy === 'send'} disabled={!hasContent || !channelId}>
                  <Send size={16} /> {t('Senden')}
                </Button>
              </>
            )}
          </div>
          <div className="preview-label">{t('Vorschau')}</div>
          {hasContent ? (
            <MessagePreview content={msg.text} imageUrl={msg.imageUrl} notice={msg.notice} vars={vars} />
          ) : (
            <p className="muted small">{t('Die Nachricht ist noch leer.')}</p>
          )}
        </div>
      </div>

      <Card
        title={t('Zuletzt gesendet')}
        description={t('Nachrichten, die über das Dashboard gesendet wurden. Mit „Bearbeiten“ änderst du sie nachträglich im Raum.')}
      >
        <form className="load-row" onSubmit={fetchMessage}>
          <input
            className="input"
            value={ref}
            onChange={(e) => setRef(e.target.value)}
            placeholder={t('Nachrichtenlink oder -ID')}
            aria-label={t('Nachrichtenlink oder -ID')}
          />
          <Button type="submit" small variant="secondary" loading={busy === 'fetch'} disabled={!ref.trim()}>
            {t('Nachricht laden')}
          </Button>
        </form>
        <p className="field-hint">
          {t(
            'Lädt eine vorhandene Nachricht in den Editor. Nachrichten des Bots lassen sich danach direkt bearbeiten, andere werden als Kopie geladen.',
          )}
        </p>
        {sent === null ? (
          <Loading />
        ) : sent.length === 0 ? (
          <p className="muted small">{t('Noch nichts gesendet.')}</p>
        ) : (
          <div className="list">
            {sent.map((s) => (
              <div key={s.id} className="list-item">
                <div className="list-main">
                  <strong>{roomName(s.channelId)}</strong> <span className="muted">· {summary(s.message)}</span>
                  <div className="muted small">
                    {s.updatedAt > s.createdAt + 1000
                      ? t('bearbeitet {when}', { when: relative(s.updatedAt) })
                      : t('gesendet {when}', { when: relative(s.createdAt) })}
                  </div>
                </div>
                <div className="row-actions">
                  {target?.messageId === s.messageId && <Badge tone="accent">{t('Im Editor')}</Badge>}
                  <Button small variant="secondary" onClick={() => editSent(s)}>
                    <Pencil size={14} /> {t('Bearbeiten')}
                  </Button>
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label={t('Nachricht im Raum löschen')}
                    title={t('Nachricht im Raum löschen')}
                    onClick={() => setToDelete({ kind: 'sent', item: s })}
                  >
                    <Trash2 size={16} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>

      {saveAs && (
        <SaveAsDialog
          initialName={preset?.name ?? ''}
          presets={presets ?? []}
          saving={busy === 'save'}
          onSave={savePreset}
          onClose={() => setSaveAs(false)}
        />
      )}
      {pending && (
        <Confirm
          text={t('Du hast ungespeicherte Änderungen. Trotzdem verwerfen?')}
          confirmLabel={t('Verwerfen')}
          onConfirm={() => {
            const fn = pending;
            setPending(null);
            fn();
          }}
          onCancel={() => setPending(null)}
        />
      )}
      {toDelete && (
        <Confirm
          text={
            toDelete.kind === 'preset'
              ? t('Vorlage „{name}“ löschen?', { name: toDelete.item.name })
              : t('Diese Nachricht in {channel} löschen?', { channel: roomName(toDelete.item.channelId) })
          }
          confirmLabel={t('Löschen')}
          onConfirm={confirmDelete}
          onCancel={() => setToDelete(null)}
        />
      )}
    </>
  );
}

function SaveAsDialog({
  initialName,
  presets,
  saving,
  onSave,
  onClose,
}: {
  initialName: string;
  presets: MessagePreset[];
  saving: boolean;
  onSave(name: string, overwriteId?: number): void;
  onClose(): void;
}) {
  const [name, setName] = useState(initialName);
  const trimmed = name.trim();
  const existing = presets.find((p) => p.name.toLowerCase() === trimmed.toLowerCase());
  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    if (trimmed) onSave(trimmed, existing?.id);
  };
  return (
    <Modal
      title={t('Als Vorlage speichern')}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('Abbrechen')}
          </Button>
          <Button variant={existing ? 'danger' : 'primary'} onClick={() => submit()} loading={saving} disabled={!trimmed}>
            {existing ? t('Überschreiben') : t('Speichern')}
          </Button>
        </>
      }
    >
      <form onSubmit={submit}>
        <Field
          label={t('Name der Vorlage')}
          hint={existing ? t('Eine Vorlage mit diesem Namen gibt es schon, sie wird überschrieben.') : undefined}
        >
          <TextInput value={name} onChange={setName} maxLength={100} autoFocus placeholder={t('z. B. Regeln, Ankündigung, Event')} />
        </Field>
      </form>
    </Modal>
  );
}
