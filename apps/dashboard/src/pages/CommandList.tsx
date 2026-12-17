import type { GuildSettings, GuildSummary } from '@forseti/shared';
import { BookOpen } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { api, enc } from '../api';
import { Badge, Card, Loading, PageHeader } from '../components/ui';
import { useGuild } from '../context';
import { t, tServer } from '../i18n';

interface BuiltinCommand {
  name: string;
  aliases: string[];
  description: string;
  usage: string;
  category: string;
  permission: 'everyone' | 'mod' | 'admin';
  module: string | null;
}

const PERM: Record<BuiltinCommand['permission'], { label: string; tone: 'default' | 'warning' | 'danger' }> = {
  everyone: { label: t('Alle'), tone: 'default' },
  mod: { label: t('Mods'), tone: 'warning' },
  admin: { label: t('Bot-Admins'), tone: 'danger' },
};

export function CommandListPage() {
  const { guildId, settings } = useGuild();
  const [cmds, setCmds] = useState<BuiltinCommand[] | null>(null);
  // Einstellungen aller Spaces: Module sind pro Space an oder aus
  const [spaces, setSpaces] = useState<GuildSettings[]>([]);
  const p = settings?.general.prefix ?? '!';

  useEffect(() => {
    api
      .get<BuiltinCommand[]>(`/guilds/${enc(guildId)}/builtin-commands`)
      .then(setCmds)
      .catch(() => setCmds([]));
    api
      .get<GuildSummary[]>('/guilds')
      .then((guilds) => Promise.all(guilds.map((g) => api.get<GuildSettings>(`/guilds/${enc(g.id)}/settings`))))
      .then(setSpaces)
      .catch(() => setSpaces([]));
  }, [guildId]);

  const enabledIn = (module: string) =>
    spaces.filter((s) => (s[module as keyof GuildSettings] as { enabled?: boolean } | undefined)?.enabled).length;

  const grouped = useMemo(() => {
    const map = new Map<string, BuiltinCommand[]>();
    for (const c of cmds ?? []) map.set(c.category, [...(map.get(c.category) ?? []), c]);
    return [...map];
  }, [cmds]);

  if (!cmds) return <Loading />;

  return (
    <>
      <PageHeader
        title={t('Befehlsliste')}
        description={t('Alle eingebauten Befehle, in allen Spaces gleich. Präfix: {p} oder den Bot erwähnen.', { p })}
        icon={BookOpen}
      />
      {grouped.map(([cat, list]) => (
        <Card key={cat} title={tServer(cat)}>
          <div className="cmd-list">
            {list.map((c) => {
              const on = c.module ? enabledIn(c.module) : spaces.length;
              const disabled = !!c.module && spaces.length > 0 && on === 0;
              const partly = !!c.module && on > 0 && on < spaces.length;
              return (
                <div key={c.name} className={`cmd ${disabled ? 'is-off' : ''}`}>
                  <div>
                    <code>
                      {p}
                      {c.name}
                      {c.usage && <span className="muted"> {tServer(c.usage)}</span>}
                    </code>
                    {c.aliases.length > 0 && <span className="muted small"> · {c.aliases.join(', ')}</span>}
                    <div className="muted small">{tServer(c.description)}</div>
                  </div>
                  <div className="row-actions">
                    {disabled && <Badge>{t('Modul aus')}</Badge>}
                    {partly && <Badge>{t('in {n} von {total} Spaces', { n: on, total: spaces.length })}</Badge>}
                    <Badge tone={PERM[c.permission].tone}>{PERM[c.permission].label}</Badge>
                  </div>
                </div>
              );
            })}
          </div>
        </Card>
      ))}
    </>
  );
}
