import { type InactiveMember, type InactivityStatus, USER_PATTERN_RE } from '@forseti/shared';
import { AlertTriangle, Hourglass, SearchCheck, ShieldCheck, Smile, UserMinus, Users } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { api, enc } from '../api';
import { UserListInput } from '../components/pickers';
import { useToast } from '../components/Toast';
import {
  Badge,
  Button,
  Card,
  Confirm,
  Empty,
  Field,
  formatDate,
  formatNumber,
  Grid,
  Loading,
  NumberInput,
  PageHeader,
  SaveBar,
  StatCard,
  TextArea,
  Toggle,
} from '../components/ui';
import { useGuild, useSection } from '../context';
import { fmtDate, t, tServer } from '../i18n';

const DAY = 86_400_000;
const daysSince = (ms: number) => Math.max(0, Math.floor((Date.now() - ms) / DAY));

export function InactivityPage() {
  const { draft, update, dirty, saving, save, reset } = useSection('inactivity');
  const { guildId, settings } = useGuild();
  const toast = useToast();
  const [status, setStatus] = useState<InactivityStatus | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [toKick, setToKick] = useState<InactiveMember | null>(null);
  const [kicking, setKicking] = useState(false);
  const base = `/guilds/${enc(guildId)}/inactivity`;

  const load = useCallback(async () => {
    try {
      setStatus(await api.get<InactivityStatus>(base));
      setFailed(null);
    } catch (e) {
      setFailed((e as Error).message);
    }
  }, [base]);

  const running = !!status?.running;
  const saved = settings?.inactivity;
  // biome-ignore lint/correctness/useExhaustiveDependencies: nach dem Speichern (saved) den Status neu laden
  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), running ? 1500 : 30_000);
    return () => clearInterval(timer);
  }, [load, running, saved]);

  if (!draft || !saved) return null;

  const check = async () => {
    try {
      setStatus(await api.post<InactivityStatus>(`${base}/check`));
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  const kick = async (m: InactiveMember) => {
    setToKick(null);
    setKicking(true);
    try {
      await api.post(`/guilds/${enc(guildId)}/moderation/action`, {
        userId: m.userId,
        action: 'kick',
        reason: `Inaktiv seit ${daysSince(m.since)} Tagen`,
      });
      toast.success(t('{name} wurde gekickt', { name: m.username }));
      setStatus(
        (s) => s && { ...s, inactive: s.inactive - 1, members: s.members - 1, items: s.items.filter((x) => x.userId !== m.userId) },
      );
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setKicking(false);
    }
  };

  return (
    <>
      <PageHeader
        title={t('Inaktivität')}
        description={t('Kickt Mitglieder, die lange nichts geschrieben, nichts geschickt und auf nichts reagiert haben.')}
        icon={Hourglass}
        actions={
          <Toggle checked={draft.enabled} onChange={(enabled) => update({ enabled })} label={draft.enabled ? t('Aktiv') : t('Inaktiv')} />
        }
      />

      {status && (
        <div className="stats">
          <StatCard label={t('Mitglieder')} value={formatNumber(status.members)} icon={Users} />
          <StatCard label={t('Inaktiv')} value={formatNumber(status.inactive)} icon={Hourglass} tone="warning" />
          <StatCard label={t('Ausgenommen')} value={formatNumber(status.exempt)} icon={ShieldCheck} tone="success" />
        </div>
      )}

      {!!status?.missingRooms && (
        <div className="alert alert-error">
          {t(
            'Der Bot ist in {n} Räumen dieses Space nicht dabei. Wer nur dort aktiv ist, gilt als inaktiv. Lade den Bot dort ein, bevor du den Tracker einschaltest.',
            { n: status.missingRooms },
          )}
        </div>
      )}

      <Card
        title={t('Einstellungen')}
        description={t(
          'Als aktiv zählt jede Nachricht, jedes Bild oder andere Medium, jede Reaktion und jede Umfrage-Stimme in einem Raum dieses Space. Nur Mitlesen zählt nicht.',
        )}
      >
        <Grid>
          <Field
            label={t('Kicken nach')}
            hint={t(
              'Ohne bekannte Aktivität zählt der Beitritt. Gekickt wird aus dem Space und allen Räumen; wer wieder beitritt, beginnt von vorn.',
            )}
          >
            <NumberInput
              value={draft.days}
              min={2}
              max={1095}
              suffix={t('Tagen')}
              onChange={(days) => update({ days, warnDays: Math.min(draft.warnDays, Math.max(1, days - 1)) })}
            />
          </Field>
          {draft.warn && (
            <Field label={t('Vorwarnung')} hint={t('So viel Zeit bleibt nach der Warnung mindestens, um sich zu melden.')}>
              <NumberInput
                value={draft.warnDays}
                min={1}
                max={Math.min(90, draft.days - 1)}
                suffix={t('Tage vorher')}
                onChange={(warnDays) => update({ warnDays })}
              />
            </Field>
          )}
        </Grid>
        <Toggle
          checked={draft.warn}
          onChange={(warn) => update({ warn, warnDays: Math.min(draft.warnDays, Math.max(1, draft.days - 1)) })}
          label={t('Vorher per Direktnachricht warnen')}
          description={t('Empfohlen. Auch wer beim Einschalten schon lange inaktiv ist, wird dann erst gewarnt und nicht sofort gekickt.')}
        />
        {draft.warn ? (
          <Field
            label={t('Text der Warnung')}
            hint={
              <>
                {t('Platzhalter:')} <code>{'{user.name}'}</code> <code>{'{server}'}</code> <code>{'{idle}'}</code> {t('(Tage inaktiv)')}{' '}
                <code>{'{days}'}</code> {t('(erlaubte Tage)')} <code>{'{left}'}</code> {t('(verbleibende Zeit)')}{' '}
                <code>{'{deadline}'}</code> {t('(Datum des Kicks)')}
              </>
            }
          >
            <TextArea value={draft.warnMessage} onChange={(warnMessage) => update({ warnMessage })} maxLength={2000} rows={5} />
          </Field>
        ) : (
          <div className="alert alert-error">
            {t(
              'Ohne Warnung wird nach dem Einschalten jeder sofort gekickt, der die Frist schon überschritten hat. Sieh dir vorher die Liste unten an.',
            )}
          </div>
        )}
      </Card>

      <Card
        title={t('Ausnahmen')}
        description={t('Moderatoren, Admins, der Besitzer des Space und die Bot-Besitzer sind immer ausgenommen.')}
      >
        <Field
          label={t('Einzelne Konten')}
          hint={t(
            'Trage hier auch andere Bots ein. Mit Sternchen gilt der Eintrag für ganze Gruppen, z. B. @telegram_*:server.tld für eine Bridge.',
          )}
        >
          <UserListInput
            values={draft.exemptUserIds}
            onChange={(exemptUserIds) => update({ exemptUserIds })}
            pattern={USER_PATTERN_RE}
            max={200}
          />
        </Field>
      </Card>

      <Card
        title={t('Inaktive Mitglieder')}
        description={t(
          '„Jetzt prüfen“ durchsucht den Verlauf aller Räume und aktualisiert die Liste. Dabei wird niemand gewarnt oder gekickt. Es gelten die gespeicherten Einstellungen.',
        )}
        actions={
          <Button
            small
            variant="secondary"
            onClick={() => void check()}
            loading={running}
            disabled={dirty || !status}
            title={dirty ? t('Erst speichern') : undefined}
          >
            <SearchCheck size={15} /> {t('Jetzt prüfen')}
          </Button>
        }
      >
        <RunInfo status={status} enabled={saved.enabled} />
        {failed && !status ? (
          <Empty icon={AlertTriangle} title={t('Liste konnte nicht geladen werden')}>
            {failed}
          </Empty>
        ) : !status ? (
          <Loading />
        ) : status.items.length === 0 ? (
          <Empty icon={Smile} title={t('Niemand ist inaktiv')}>
            {t('Alle waren in letzter Zeit aktiv oder sind noch nicht lange genug dabei.')}
          </Empty>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>{t('Mitglied')}</th>
                  <th>{t('Letzte Aktivität')}</th>
                  <th>{t('Status')}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {status.items.map((m) => (
                  <tr key={m.userId}>
                    <td>
                      <div>{m.username}</div>
                      <div className="muted small mono">{m.userId}</div>
                    </td>
                    <td className="nowrap">
                      <div title={formatDate(m.since)}>{t('vor {n} Tagen', { n: daysSince(m.since) })}</div>
                      <div className="muted small">
                        {m.lastActive ? fmtDate(m.lastActive) : t('nie, dabei seit {date}', { date: fmtDate(m.since) })}
                      </div>
                    </td>
                    <td>
                      <MemberState m={m} enabled={saved.enabled} warn={saved.warn} />
                    </td>
                    <td className="nowrap">
                      <Button
                        small
                        variant="ghost"
                        disabled={draft.exemptUserIds.includes(m.userId)}
                        onClick={() => update({ exemptUserIds: [...draft.exemptUserIds, m.userId] })}
                      >
                        {t('Ausnehmen')}
                      </Button>
                      <Button small variant="ghost" disabled={kicking} onClick={() => setToKick(m)}>
                        <UserMinus size={14} /> {t('Kicken')}
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {status && status.inactive > status.items.length && (
          <p className="muted small mt">{t('Es werden die {n} am längsten Inaktiven angezeigt.', { n: status.items.length })}</p>
        )}
      </Card>

      <SaveBar dirty={dirty} saving={saving} onSave={save} onReset={reset} />
      {toKick && (
        <Confirm
          text={t('{name} jetzt aus dem Space und allen Räumen kicken?', { name: `${toKick.username} (${toKick.userId})` })}
          confirmLabel={t('Kicken')}
          onConfirm={() => void kick(toKick)}
          onCancel={() => setToKick(null)}
        />
      )}
    </>
  );
}

function RunInfo({ status, enabled }: { status: InactivityStatus | null; enabled: boolean }) {
  if (!status) return null;
  if (status.running) {
    const { checked, total } = status.running;
    return (
      <div className="guard-sub">
        <span className="muted small">{t('Prüfe Verlauf: {checked} von {total} Mitgliedern', { checked, total })}</span>
        <div className="progress">
          <div style={{ width: `${total ? Math.round((checked / total) * 100) : 0}%` }} />
        </div>
      </div>
    );
  }
  const last = status.lastRun;
  return (
    <p className="muted small">
      {enabled
        ? t('Der Bot prüft stündlich und warnt oder kickt höchstens 30 Mitglieder pro Durchgang.')
        : t('Der Tracker ist aus. Es wird niemand gewarnt oder gekickt.')}
      {last && ` ${t('Letzte Prüfung: {date}', { date: formatDate(last.at) })}`}
      {last?.act && ` (${t('{warned} gewarnt, {kicked} gekickt', { warned: last.warned, kicked: last.kicked })})`}
      {last?.error && (
        <>
          <br />
          <span className="text-danger">{t('Nicht alles hat geklappt: {error}', { error: tServer(last.error) })}</span>
        </>
      )}
    </p>
  );
}

function MemberState({ m, enabled, warn }: { m: InactiveMember; enabled: boolean; warn: boolean }) {
  const unchecked = !m.checked && <div className="muted small">{t('Verlauf noch nicht geprüft')}</div>;
  if (!enabled) {
    return (
      <>
        <Badge>{t('Inaktiv')}</Badge>
        {unchecked}
      </>
    );
  }
  if (m.warnedAt) {
    return (
      <>
        <Badge tone="warning">{t('Gewarnt am {date}', { date: fmtDate(m.warnedAt) })}</Badge>
        <div className="muted small">
          {m.kickAt > Date.now() ? t('Kick ab {date}', { date: formatDate(m.kickAt) }) : t('Kick beim nächsten Durchgang')}
        </div>
      </>
    );
  }
  return (
    <>
      <Badge tone={warn ? 'accent' : 'danger'}>{warn ? t('Wird gewarnt') : t('Wird gekickt')}</Badge>
      {unchecked}
    </>
  );
}
