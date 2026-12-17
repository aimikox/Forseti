import type { DatabaseSync } from 'node:sqlite';

// Migration 7, von Rollen und Embeds auf das, was Matrix wirklich kennt:
// Power-Level, Raum-Einladungen, Nutzerlisten und formatierten Text.
//
// Frühere Einstellungen werden so weit wie möglich übersetzt. Die alten Tabellen `roles` und `role_members`
// bleiben unbenutzt liegen, damit nichts verloren geht.

type Obj = Record<string, unknown>;

interface OldRole {
  id: string;
  guild_id: string;
  name: string;
  data: string;
}

const obj = (v: unknown): Obj => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Obj) : {});
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const uniq = (v: string[], max: number): string[] => [...new Set(v)].slice(0, max);
const parse = (json: string): Obj => {
  try {
    return obj(JSON.parse(json));
  } catch {
    return {};
  }
};
const isImage = (s: string): boolean => /^(?:https?|mxc):\/\/\S+$/i.test(s) || /^\{[\w.]+\}$/.test(s);

export function embedToMarkdown(raw: unknown): { text: string; image: string } {
  const e = obj(raw);
  const link = (label: string, url: string) => (/^https?:\/\//i.test(url) ? `[${label}](${url})` : label);
  const parts: string[] = [];
  if (str(e.authorName)) parts.push(`**${link(str(e.authorName), str(e.authorUrl))}**`);
  if (str(e.title)) parts.push(`### ${link(str(e.title).replace(/\s*\n\s*/g, ' '), str(e.url))}`);
  if (str(e.description)) parts.push(str(e.description));
  for (const f of Array.isArray(e.fields) ? e.fields.map(obj) : []) {
    const body = [str(f.name) && `**${str(f.name)}**`, str(f.value)].filter(Boolean).join('\n');
    if (body) parts.push(body);
  }
  const footer = str(e.footer) || str(e.footerText);
  if (footer) parts.push(`*${footer}*`);
  const image = [str(e.imageUrl), str(e.thumbnailUrl)].find(isImage) ?? '';
  return { text: parts.join('\n\n').replace(/(^|\n)(### [^\n]*)\n\n/g, '$1$2\n'), image };
}

const joinText = (...parts: string[]): string =>
  parts
    .map((p) => p.trim())
    .filter(Boolean)
    .join('\n\n')
    .slice(0, 8000);

export class RoleTranslator {
  private readonly rooms = new Map<string, string[]>();
  private readonly users = new Map<string, string[]>();

  constructor(roles: OldRole[], members: { role_id: string; user_id: string }[]) {
    for (const r of roles) this.rooms.set(r.id, list(parse(r.data).inviteRoomIds));
    for (const m of members) this.users.set(m.role_id, [...(this.users.get(m.role_id) ?? []), m.user_id]);
  }

  roomsOf(ids: unknown, max: number): string[] {
    return uniq(
      list(ids).flatMap((id) => this.rooms.get(id) ?? []),
      max,
    );
  }

  usersOf(ids: unknown, max: number): string[] {
    return uniq(
      list(ids).flatMap((id) => this.users.get(id) ?? []),
      max,
    );
  }

  // Kleinstes Power-Level, das in der Liste stand (`pl:50`, `pl:100`); null = keins.
  levelOf(ids: unknown): number | null {
    const levels = list(ids).flatMap((id) => (/^pl:\d+$/.test(id) ? [Number(id.slice(3))] : []));
    return levels.length ? Math.min(100, ...levels) : null;
  }
}

export function upgradeSettings(old: Obj, roles: RoleTranslator): Obj {
  const out: Obj = { ...old };
  const section = (name: string, fn: (s: Obj) => Obj) => {
    if (out[name] !== undefined) out[name] = { ...obj(out[name]), ...fn(obj(out[name])) };
  };
  section('general', (s) => ({ modLevel: roles.levelOf(s.modRoleIds) ?? 100, modUserIds: roles.usersOf(s.modRoleIds, 50) }));
  section('automod', (s) => ({ exemptLevel: roles.levelOf(s.exemptRoleIds) ?? 0, exemptUserIds: roles.usersOf(s.exemptRoleIds, 50) }));
  section('welcome', (s) => {
    const embed = s.useEmbed === true ? embedToMarkdown(s.embed) : { text: '', image: '' };
    return { message: joinText(str(s.message), embed.text), imageUrl: embed.image, inviteRoomIds: roles.roomsOf(s.autoRoleIds, 10) };
  });
  section('leveling', (s) => ({
    noXpUserIds: roles.usersOf(s.noXpRoleIds, 50),
    rewards: (Array.isArray(s.rewards) ? s.rewards.map(obj) : [])
      .flatMap((r) => roles.roomsOf([str(r.roleId)], 10).map((inviteRoomId) => ({ level: r.level, inviteRoomId, power: null })))
      .slice(0, 50),
  }));
  section('tickets', (s) => {
    const panel = embedToMarkdown(s.panelEmbed);
    return {
      supportUserIds: roles.usersOf(s.supportRoleIds, 50),
      inviteMods: roles.levelOf(s.supportRoleIds) !== null,
      panelText: panel.text,
      panelImageUrl: panel.image,
    };
  });
  section('guard', (s) => ({ pingUserIds: roles.usersOf(s.pingRoleIds, 20), pingRoom: false }));
  section('inactivity', (s) => ({ exemptUserIds: uniq([...list(s.exemptUserIds), ...roles.usersOf(s.exemptRoleIds, 200)], 200) }));
  return out;
}

export function upgradeCommand(old: Obj, roles: RoleTranslator): Obj {
  const { embed, requiredRoleIds, addRoleIds, removeRoleIds: _r, toggleRoleIds, ...rest } = old;
  const box = old.responseType === 'embed' ? embedToMarkdown(embed) : { text: '', image: '' };
  return {
    ...rest,
    modOnly: old.modOnly === true || (list(requiredRoleIds).length > 0 && roles.levelOf(requiredRoleIds) === null),
    minPower: roles.levelOf(requiredRoleIds) ?? 0,
    everywhere: true,
    responseType: old.responseType === 'none' ? 'none' : 'text',
    content: joinText(str(old.content), box.text),
    imageUrl: box.image,
    inviteRoomIds: roles.roomsOf([...list(addRoleIds), ...list(toggleRoleIds)], 10),
  };
}

export function upgradeMessage(old: Obj): Obj {
  const embeds = (Array.isArray(old.embeds) ? old.embeds : []).map(embedToMarkdown);
  return {
    text: joinText(str(old.content).replace(/@(?:everyone|here)\b/g, '@room'), ...embeds.map((e) => e.text)),
    imageUrl: embeds.find((e) => e.image)?.image ?? '',
    mentions: old.allowMentions === true,
    notice: false,
  };
}

export function migrateToNative(db: DatabaseSync): void {
  const all = <T>(sql: string): T[] => db.prepare(sql).all() as T[];
  const roles = new RoleTranslator(all<OldRole>('SELECT * FROM roles'), all('SELECT role_id, user_id FROM role_members'));

  const rewrite = (table: string, key: string, fn: (data: Obj) => Obj) => {
    const update = db.prepare(`UPDATE ${table} SET data = ? WHERE ${key} = ?`);
    for (const row of all<{ key: string | number; data: string }>(`SELECT ${key} AS key, data FROM ${table}`))
      update.run(JSON.stringify(fn(parse(row.data))), row.key);
  };
  rewrite('guild_settings', 'guild_id', (d) => upgradeSettings(d, roles));
  rewrite('custom_commands', 'id', (d) => upgradeCommand(d, roles));
  rewrite('embed_presets', 'id', upgradeMessage);
  rewrite('embed_messages', 'id', upgradeMessage);

  db.exec(`
    ALTER TABLE embed_presets RENAME TO message_presets;
    ALTER TABLE embed_messages RENAME TO sent_messages;
    -- Event des Bildes, das zu einer gesendeten Nachricht gehört
    ALTER TABLE sent_messages ADD COLUMN image_event_id TEXT;
    ALTER TABLE giveaways ADD COLUMN required_room_id TEXT;
  `);
  const update = db.prepare('UPDATE giveaways SET required_room_id = ? WHERE id = ?');
  for (const g of all<{ id: number; role: string }>(
    'SELECT id, required_role_id AS role FROM giveaways WHERE required_role_id IS NOT NULL',
  )) {
    update.run(roles.roomsOf([g.role], 1)[0] ?? null, g.id);
  }
}
