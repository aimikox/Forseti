import { type Infraction, type RedactResult, USER_ID_RE } from '@forseti/shared';
import { Gavel, Smile } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { api, enc } from '../api';
import { useToast } from '../components/Toast';
import {
  Badge,
  Button,
  Card,
  Confirm,
  Empty,
  Field,
  formatDate,
  Grid,
  Loading,
  NumberInput,
  PageHeader,
  Select,
  TextInput,
} from '../components/ui';
import { useGuild } from '../context';
import { t } from '../i18n';

type Row = Infraction & { username: string; moderatorName: string };

const TYPE_LABEL: Record<string, { label: string; tone: 'warning' | 'danger' | 'success' | 'accent' }> = {
  warn: { label: t('Verwarnung'), tone: 'warning' },
  automod: { label: t('Auto-Mod'), tone: 'warning' },
  mute: { label: t('Stumm'), tone: 'accent' },
  unmute: { label: t('Entstummt'), tone: 'success' },
  kick: { label: t('Kick'), tone: 'danger' },
  ban: { label: t('Bann'), tone: 'danger' },
  unban: { label: t('Entbannt'), tone: 'success' },
};

type Action = 'warn' | 'mute' | 'kick' | 'ban' | 'unmute' | 'unban' | 'redact';

export function ModerationPage() {
  const { guildId } = useGuild();
  const toast = useToast();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [filter, setFilter] = useState('');
  const [confirmDelete, setConfirmDelete] = useState<Row | null>(null);

  const [action, setAction] = useState<Action>('warn');
  const [userId, setUserId] = useState('');
  const [reason, setReason] = useState('');
  const [minutes, setMinutes] = useState(60);
  const [busy, setBusy] = useState(false);
  const [perRoom, setPerRoom] = useState(0);
  const [confirmRedact, setConfirmRedact] = useState(false);

  const load = useCallback(async () => {
    const q = new URLSearchParams({ page: String(page) });
    if (USER_ID_RE.test(filter)) q.set('userId', filter);
    const data = await api.get<{ items: Row[]; total: number }>(`/guilds/${enc(guildId)}/infractions?${q}`);
    setRows(data.items);
    setTotal(data.total);
  }, [guildId, page, filter]);

  useEffect(() => {
    load().catch((e: Error) => toast.error(e.message));
  }, [load, toast]);

  const redact = async () => {
    setConfirmRedact(false);
    setBusy(true);
    try {
      const r = await api.post<RedactResult>(`/guilds/${enc(guildId)}/moderation/redact`, { userId: userId.trim(), limitPerRoom: perRoom });
      toast.success(t('{n} Nachrichten in {rooms} Räumen gelöscht', { n: r.deleted, rooms: r.rooms }));
      if (r.failed) toast.error(t('In {n} Räumen fehlt dem Bot das Recht zum Löschen oder der Verlauf ist nicht lesbar.', { n: r.failed }));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const runAction = async () => {
    if (!USER_ID_RE.test(userId.trim())) return toast.error(t('Bitte eine gültige Matrix-ID eingeben (@name:server.tld).'));
    if (action === 'redact') return setConfirmRedact(true);
    setBusy(true);
    try {
      await api.post(`/guilds/${enc(guildId)}/moderation/action`, {
        userId: userId.trim(),
        action,
        reason,
        durationMinutes: action === 'mute' || action === 'ban' ? minutes : undefined,
      });
      toast.success(t('Aktion ausgeführt'));
      setReason('');
      await load();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const deactivate = async (r: Row) => {
    await api.post(`/guilds/${enc(guildId)}/infractions/${r.id}/deactivate`).catch((e: Error) => toast.error(e.message));
    await load();
  };

  const remove = async (r: Row) => {
    setConfirmDelete(null);
    await api.del(`/guilds/${enc(guildId)}/infractions/${r.id}`).catch((e: Error) => toast.error(e.message));
    await load();
  };

  return (
    <>
      <PageHeader
        title={t('Moderation')}
        description={t('Alle Verwarnungen, Stummschaltungen, Kicks, Banns und manuelle Aktionen.')}
        icon={Gavel}
      />

      <Card
        title={t('Manuelle Aktion')}
        description={t(
          'Gilt im Space und in allen seinen Räumen. Die Matrix-ID siehst du in Element, wenn du das Profil des Mitglieds öffnest.',
        )}
      >
        <Grid cols={3}>
          <Field label={t('Matrix-ID')}>
            <TextInput value={userId} onChange={setUserId} placeholder="@name:server.tld" />
          </Field>
          <Field label={t('Aktion')}>
            <Select
              value={action}
              onChange={setAction}
              options={[
                { value: 'warn', label: t('Verwarnen') },
                { value: 'mute', label: t('Stummschalten') },
                { value: 'unmute', label: t('Stummschaltung aufheben') },
                { value: 'kick', label: t('Kicken') },
                { value: 'ban', label: t('Bannen') },
                { value: 'unban', label: t('Entbannen') },
                { value: 'redact', label: t('Alle Nachrichten löschen') },
              ]}
            />
          </Field>
          {action === 'redact' && (
            <Field label={t('Höchstens pro Raum (0 = alle)')}>
              <NumberInput value={perRoom} min={0} max={5000} onChange={setPerRoom} />
            </Field>
          )}
          {(action === 'mute' || action === 'ban') && (
            <Field label={action === 'ban' ? t('Dauer (0 = dauerhaft)') : t('Dauer')}>
              <NumberInput value={minutes} min={action === 'ban' ? 0 : 1} max={5_256_000} onChange={setMinutes} suffix={t('Minuten')} />
            </Field>
          )}
        </Grid>
        {action !== 'redact' && (
          <Field label={t('Grund')}>
            <TextInput value={reason} onChange={setReason} maxLength={400} placeholder={t('Optional')} />
          </Field>
        )}
        <Button
          variant={action === 'ban' || action === 'kick' || action === 'redact' ? 'danger' : 'primary'}
          onClick={runAction}
          loading={busy}
        >
          {t('Ausführen')}
        </Button>
      </Card>

      <Card
        title={t('Einträge ({n})', { n: total })}
        actions={
          <input
            className="input input-sm"
            placeholder={t('Nach Matrix-ID filtern')}
            value={filter}
            onChange={(e) => {
              setFilter(e.target.value.trim());
              setPage(1);
            }}
          />
        }
      >
        {!rows ? (
          <Loading />
        ) : rows.length === 0 ? (
          <Empty icon={Smile} title={t('Keine Einträge')}>
            {t('Hier ist alles friedlich.')}
          </Empty>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>{t('Typ')}</th>
                  <th>{t('Mitglied')}</th>
                  <th>{t('Grund')}</th>
                  <th>{t('Von')}</th>
                  <th>{t('Datum')}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const type = TYPE_LABEL[r.type] ?? { label: r.type, tone: 'accent' as const };
                  return (
                    <tr key={r.id} className={r.active ? '' : 'inactive'}>
                      <td className="muted">{r.id}</td>
                      <td>
                        <Badge tone={type.tone}>{type.label}</Badge>
                      </td>
                      <td>
                        <div>{r.username}</div>
                        <div className="muted small mono">{r.userId}</div>
                      </td>
                      <td className="wrap">{r.reason}</td>
                      <td>{r.moderatorName}</td>
                      <td className="nowrap">{formatDate(r.createdAt)}</td>
                      <td className="nowrap">
                        {r.active && (r.type === 'warn' || r.type === 'automod') && (
                          <Button small variant="ghost" onClick={() => deactivate(r)} title={t('Zählt nicht mehr für die Eskalation')}>
                            {t('Aufheben')}
                          </Button>
                        )}
                        <Button small variant="ghost" onClick={() => setConfirmDelete(r)}>
                          {t('Löschen')}
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {total > 50 && (
          <div className="pager">
            <Button small variant="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>
              {t('← Zurück')}
            </Button>
            <span className="muted">{t('Seite {page} von {pages}', { page, pages: Math.ceil(total / 50) })}</span>
            <Button small variant="secondary" disabled={page >= Math.ceil(total / 50)} onClick={() => setPage(page + 1)}>
              {t('Weiter →')}
            </Button>
          </div>
        )}
      </Card>
      {confirmRedact && (
        <Confirm
          text={t('Alle Nachrichten von {user} in allen Räumen dieses Space löschen? Das lässt sich nicht rückgängig machen.', {
            user: userId.trim(),
          })}
          confirmLabel={t('Löschen')}
          onConfirm={() => void redact()}
          onCancel={() => setConfirmRedact(false)}
        />
      )}
      {confirmDelete && (
        <Confirm
          text={t('Eintrag #{id} endgültig löschen?', { id: confirmDelete.id })}
          onConfirm={() => remove(confirmDelete)}
          onCancel={() => setConfirmDelete(null)}
          confirmLabel={t('Löschen')}
        />
      )}
    </>
  );
}
