import {
  type CustomCommand,
  type CustomCommandInput,
  defaultCustomCommand,
  emptyRoomMessage,
  type Giveaway,
  GLOBAL_SECTIONS,
  type GlobalSection,
  type GuardHash,
  type GuardHashPage,
  type GuildSettings,
  guildSettingsSchema,
  type Infraction,
  type InfractionType,
  type MessagePreset,
  type MessagePresetInput,
  mergeWithDefaults,
  type Poll,
  type Reminder,
  type RoomMessage,
  type SentMessage,
  type Ticket,
} from '@forseti/shared';
import { createLogger } from '../logger.js';
import type { Database } from './database.js';

const log = createLogger('db');
const now = () => Date.now();
const parse = <T>(json: unknown, fallback: T): T => {
  try {
    return typeof json === 'string' ? (JSON.parse(json) as T) : fallback;
  } catch {
    return fallback;
  }
};

const GLOBAL_KEY = 'settings.global';
type GlobalSettings = Pick<GuildSettings, GlobalSection>;

export class SettingsRepo {
  private readonly cache = new Map<string, GuildSettings>();
  private global: GlobalSettings | null = null;
  constructor(private readonly db: Database) {}

  // Pro-Space-Einstellungen mit den globalen Bereichen darüber
  get(guildId: string): GuildSettings {
    const cached = this.cache.get(guildId);
    if (cached) return cached;
    const settings = { ...this.own(guildId), ...this.globals() };
    this.cache.set(guildId, settings);
    return settings;
  }

  save(guildId: string, settings: GuildSettings): GuildSettings {
    const valid = guildSettingsSchema.parse(settings);
    this.db.run(
      `INSERT INTO guild_settings (guild_id, data, updated_at) VALUES (?, ?, ?)
       ON CONFLICT (guild_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`,
      guildId,
      JSON.stringify(valid),
      now(),
    );
    this.cache.delete(guildId);
    return this.get(guildId);
  }

  globals(): GlobalSettings {
    this.global ??= this.loadGlobals();
    return this.global;
  }

  saveGlobal<K extends GlobalSection>(section: K, value: GuildSettings[K]): void {
    const next = { ...this.globals(), [section]: guildSettingsSchema.shape[section].parse(value) } as GlobalSettings;
    this.storeGlobals(next);
  }

  private own(guildId: string): GuildSettings {
    const row = this.db.get<{ data: string }>('SELECT data FROM guild_settings WHERE guild_id = ?', guildId);
    return mergeWithDefaults(row ? parse(row.data, {}) : {});
  }

  private storeGlobals(value: GlobalSettings): void {
    this.db.run(
      `INSERT INTO kv (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      GLOBAL_KEY,
      JSON.stringify(value),
      now(),
    );
    this.global = value;
    this.cache.clear();
  }

  private loadGlobals(): GlobalSettings {
    const row = this.db.get<{ value: string }>('SELECT value FROM kv WHERE key = ?', GLOBAL_KEY);
    if (row) {
      const merged = mergeWithDefaults(parse(row.value, {}));
      return Object.fromEntries(GLOBAL_SECTIONS.map((s) => [s, merged[s]])) as GlobalSettings;
    }
    // Erster Start mit globalen Bereichen: Werte aus dem Space übernehmen, in dem das Modul an ist
    // (bei mehreren der zuletzt gespeicherte), sonst aus dem zuletzt geänderten, sonst Standard.
    const rows = this.db
      .all<{ guild_id: string; data: string }>('SELECT guild_id, data FROM guild_settings ORDER BY updated_at DESC')
      .map((r) => ({ id: r.guild_id, s: mergeWithDefaults(parse(r.data, {})) }));
    const defaults = mergeWithDefaults({});
    const value = {} as Record<GlobalSection, unknown>;
    for (const section of GLOBAL_SECTIONS) {
      const changed = (s: GuildSettings) => JSON.stringify(s[section]) !== JSON.stringify(defaults[section]);
      const enabled = (s: GuildSettings) => (s[section] as { enabled?: boolean }).enabled === true;
      const from = rows.find((r) => enabled(r.s)) ?? rows.find((r) => changed(r.s));
      value[section] = from ? from.s[section] : defaults[section];
      if (from) log.info(`Globale Einstellungen „${section}“ aus Space ${from.id} übernommen`);
    }
    const globals = value as GlobalSettings;
    this.storeGlobals(globals);
    return globals;
  }
}

export interface LevelRow {
  guild_id: string;
  user_id: string;
  xp: number;
  level: number;
  messages: number;
  last_xp_at: number;
}

export class LevelsRepo {
  constructor(private readonly db: Database) {}

  get(guildId: string, userId: string): LevelRow | undefined {
    return this.db.get<LevelRow>('SELECT * FROM levels WHERE guild_id = ? AND user_id = ?', guildId, userId);
  }

  upsert(row: LevelRow): void {
    this.db.run(
      `INSERT INTO levels (guild_id, user_id, xp, level, messages, last_xp_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (guild_id, user_id) DO UPDATE SET xp = excluded.xp, level = excluded.level,
         messages = excluded.messages, last_xp_at = excluded.last_xp_at`,
      row.guild_id,
      row.user_id,
      row.xp,
      row.level,
      row.messages,
      row.last_xp_at,
    );
  }

  incrementMessages(guildId: string, userId: string): void {
    this.db.run(
      `INSERT INTO levels (guild_id, user_id, messages) VALUES (?, ?, 1)
       ON CONFLICT (guild_id, user_id) DO UPDATE SET messages = messages + 1`,
      guildId,
      userId,
    );
  }

  rank(guildId: string, userId: string): number {
    const row = this.db.get<{ rank: number }>(
      `SELECT COUNT(*) + 1 AS rank FROM levels
       WHERE guild_id = ? AND xp > COALESCE((SELECT xp FROM levels WHERE guild_id = ? AND user_id = ?), 0)`,
      guildId,
      guildId,
      userId,
    );
    return row?.rank ?? 1;
  }

  top(guildId: string, limit: number, offset = 0): (LevelRow & { username: string | null; avatar: string | null })[] {
    return this.db.all(
      `SELECT l.*, u.username, u.avatar FROM levels l LEFT JOIN users u ON u.user_id = l.user_id
       WHERE l.guild_id = ? AND l.xp > 0 ORDER BY l.xp DESC, l.user_id ASC LIMIT ? OFFSET ?`,
      guildId,
      limit,
      offset,
    );
  }

  stats(guildId: string): { members: number; messages: number } {
    const r = this.db.get<{ members: number; messages: number }>(
      'SELECT COUNT(*) AS members, COALESCE(SUM(messages), 0) AS messages FROM levels WHERE guild_id = ?',
      guildId,
    );
    return r ?? { members: 0, messages: 0 };
  }

  countRanked(guildId: string): number {
    return this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM levels WHERE guild_id = ? AND xp > 0', guildId)?.n ?? 0;
  }

  summary(guildId: string): { ranked: number; totalXp: number; avgLevel: number; maxLevel: number; messages: number } {
    const r = this.db.get<{ ranked: number; totalXp: number; avgLevel: number; maxLevel: number; messages: number }>(
      `SELECT COUNT(CASE WHEN xp > 0 THEN 1 END) AS ranked, COALESCE(SUM(xp), 0) AS totalXp,
              COALESCE(AVG(CASE WHEN xp > 0 THEN level END), 0) AS avgLevel, COALESCE(MAX(level), 0) AS maxLevel,
              COALESCE(SUM(messages), 0) AS messages
       FROM levels WHERE guild_id = ?`,
      guildId,
    );
    return r ?? { ranked: 0, totalXp: 0, avgLevel: 0, maxLevel: 0, messages: 0 };
  }

  setXp(guildId: string, userId: string, xp: number, level: number): void {
    this.db.run(
      `INSERT INTO levels (guild_id, user_id, xp, level) VALUES (?, ?, ?, ?)
       ON CONFLICT (guild_id, user_id) DO UPDATE SET xp = excluded.xp, level = excluded.level`,
      guildId,
      userId,
      xp,
      level,
    );
  }

  reset(guildId: string, userId?: string): number {
    if (userId) return this.db.run('DELETE FROM levels WHERE guild_id = ? AND user_id = ?', guildId, userId).changes;
    return this.db.run('DELETE FROM levels WHERE guild_id = ?', guildId).changes;
  }
}

export class UsersRepo {
  constructor(private readonly db: Database) {}

  remember(userId: string, username: string, avatar: string | null): void {
    this.db.run(
      `INSERT INTO users (user_id, username, avatar, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (user_id) DO UPDATE SET username = excluded.username, avatar = excluded.avatar, updated_at = excluded.updated_at`,
      userId,
      username,
      avatar,
      now(),
    );
  }

  get(userId: string): { username: string; avatar: string | null } | undefined {
    return this.db.get('SELECT username, avatar FROM users WHERE user_id = ?', userId);
  }
}

interface InfractionRow {
  id: number;
  guild_id: string;
  user_id: string;
  moderator_id: string;
  type: InfractionType;
  reason: string;
  created_at: number;
  active: number;
}

const toInfraction = (r: InfractionRow): Infraction => ({
  id: r.id,
  guildId: r.guild_id,
  userId: r.user_id,
  moderatorId: r.moderator_id,
  type: r.type,
  reason: r.reason,
  createdAt: r.created_at,
  active: !!r.active,
});

export class InfractionsRepo {
  constructor(private readonly db: Database) {}

  add(guildId: string, userId: string, moderatorId: string, type: InfractionType, reason: string): Infraction {
    const { lastId } = this.db.run(
      'INSERT INTO infractions (guild_id, user_id, moderator_id, type, reason, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      guildId,
      userId,
      moderatorId,
      type,
      reason,
      now(),
    );
    return this.byId(guildId, lastId)!;
  }

  byId(guildId: string, id: number): Infraction | undefined {
    const r = this.db.get<InfractionRow>('SELECT * FROM infractions WHERE guild_id = ? AND id = ?', guildId, id);
    return r ? toInfraction(r) : undefined;
  }

  forUser(guildId: string, userId: string): Infraction[] {
    return this.db
      .all<InfractionRow>('SELECT * FROM infractions WHERE guild_id = ? AND user_id = ? ORDER BY id DESC LIMIT 50', guildId, userId)
      .map(toInfraction);
  }

  activeWarnings(guildId: string, userId: string): number {
    const r = this.db.get<{ n: number }>(
      "SELECT COUNT(*) AS n FROM infractions WHERE guild_id = ? AND user_id = ? AND active = 1 AND type IN ('warn', 'automod')",
      guildId,
      userId,
    );
    return r?.n ?? 0;
  }

  list(guildId: string, limit: number, offset: number, userId?: string): { items: Infraction[]; total: number } {
    const where = userId ? 'guild_id = ? AND user_id = ?' : 'guild_id = ?';
    const params = userId ? [guildId, userId] : [guildId];
    const items = this.db
      .all<InfractionRow>(`SELECT * FROM infractions WHERE ${where} ORDER BY id DESC LIMIT ? OFFSET ?`, ...params, limit, offset)
      .map(toInfraction);
    const total = this.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM infractions WHERE ${where}`, ...params)?.n ?? 0;
    return { items, total };
  }

  recent(limit: number): Infraction[] {
    return this.db.all<InfractionRow>('SELECT * FROM infractions ORDER BY id DESC LIMIT ?', limit).map(toInfraction);
  }

  countSince(guildId: string, since: number): number {
    return (
      this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM infractions WHERE guild_id = ? AND created_at >= ?', guildId, since)?.n ?? 0
    );
  }

  deactivate(guildId: string, id: number): boolean {
    return this.db.run('UPDATE infractions SET active = 0 WHERE guild_id = ? AND id = ?', guildId, id).changes > 0;
  }

  clearWarnings(guildId: string, userId: string): number {
    return this.db.run(
      "UPDATE infractions SET active = 0 WHERE guild_id = ? AND user_id = ? AND type IN ('warn', 'automod')",
      guildId,
      userId,
    ).changes;
  }

  delete(guildId: string, id: number): boolean {
    return this.db.run('DELETE FROM infractions WHERE guild_id = ? AND id = ?', guildId, id).changes > 0;
  }
}

interface TicketRow {
  id: number;
  guild_id: string;
  number: number;
  channel_id: string;
  user_id: string;
  status: 'open' | 'closed';
  created_at: number;
  closed_at: number | null;
  closed_by: string | null;
}

const toTicket = (r: TicketRow): Ticket => ({
  id: r.id,
  guildId: r.guild_id,
  number: r.number,
  channelId: r.channel_id,
  userId: r.user_id,
  status: r.status,
  createdAt: r.created_at,
  closedAt: r.closed_at,
  closedBy: r.closed_by,
});

export class TicketsRepo {
  constructor(private readonly db: Database) {}

  nextNumber(guildId: string): number {
    return this.db.get<{ n: number }>('SELECT COALESCE(MAX(number), 0) + 1 AS n FROM tickets WHERE guild_id = ?', guildId)?.n ?? 1;
  }

  create(guildId: string, number: number, channelId: string, userId: string): Ticket {
    const { lastId } = this.db.run(
      'INSERT INTO tickets (guild_id, number, channel_id, user_id, created_at) VALUES (?, ?, ?, ?, ?)',
      guildId,
      number,
      channelId,
      userId,
      now(),
    );
    return toTicket(this.db.get<TicketRow>('SELECT * FROM tickets WHERE id = ?', lastId)!);
  }

  openRooms(): Map<string, string> {
    return new Map(this.db.all<TicketRow>("SELECT * FROM tickets WHERE status = 'open'").map((r) => [r.channel_id, r.guild_id]));
  }

  byChannel(channelId: string): Ticket | undefined {
    const r = this.db.get<TicketRow>("SELECT * FROM tickets WHERE channel_id = ? AND status = 'open'", channelId);
    return r ? toTicket(r) : undefined;
  }

  openCountForUser(guildId: string, userId: string): number {
    return (
      this.db.get<{ n: number }>(
        "SELECT COUNT(*) AS n FROM tickets WHERE guild_id = ? AND user_id = ? AND status = 'open'",
        guildId,
        userId,
      )?.n ?? 0
    );
  }

  list(guildId: string, status?: 'open' | 'closed'): Ticket[] {
    const rows = status
      ? this.db.all<TicketRow>('SELECT * FROM tickets WHERE guild_id = ? AND status = ? ORDER BY id DESC LIMIT 200', guildId, status)
      : this.db.all<TicketRow>('SELECT * FROM tickets WHERE guild_id = ? ORDER BY id DESC LIMIT 200', guildId);
    return rows.map(toTicket);
  }

  close(channelId: string, closedBy: string): void {
    this.db.run("UPDATE tickets SET status = 'closed', closed_at = ?, closed_by = ? WHERE channel_id = ?", now(), closedBy, channelId);
  }

  countOpen(guildId: string): number {
    return this.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM tickets WHERE guild_id = ? AND status = 'open'", guildId)?.n ?? 0;
  }
}

export interface StarRow {
  guild_id: string;
  message_id: string;
  channel_id: string;
  author_id: string;
  star_message_id: string | null;
  stars: number;
}

export class StarboardRepo {
  constructor(private readonly db: Database) {}

  get(guildId: string, messageId: string): StarRow | undefined {
    return this.db.get<StarRow>('SELECT * FROM starboard WHERE guild_id = ? AND message_id = ?', guildId, messageId);
  }

  upsert(row: StarRow): void {
    this.db.run(
      `INSERT INTO starboard (guild_id, message_id, channel_id, author_id, star_message_id, stars) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (guild_id, message_id) DO UPDATE SET star_message_id = excluded.star_message_id, stars = excluded.stars`,
      row.guild_id,
      row.message_id,
      row.channel_id,
      row.author_id,
      row.star_message_id,
      row.stars,
    );
  }

  delete(guildId: string, messageId: string): void {
    this.db.run('DELETE FROM starboard WHERE guild_id = ? AND message_id = ?', guildId, messageId);
  }
}

export type SanctionKind = 'mute' | 'ban';

export interface Sanction {
  guildId: string;
  userId: string;
  kind: SanctionKind;
  // null = unbefristet
  until: number | null;
  // Nur bei mute: Raum → vorheriger Power-Level-Eintrag (null = keiner)
  previous: Record<string, number | null>;
}

interface SanctionRow {
  guild_id: string;
  user_id: string;
  kind: SanctionKind;
  until: number | null;
  data: string;
}

const toSanction = (r: SanctionRow): Sanction => ({
  guildId: r.guild_id,
  userId: r.user_id,
  kind: r.kind,
  until: r.until,
  previous: parse(r.data, {}),
});

export class SanctionsRepo {
  constructor(private readonly db: Database) {}

  get(guildId: string, userId: string, kind: SanctionKind): Sanction | undefined {
    const r = this.db.get<SanctionRow>('SELECT * FROM sanctions WHERE guild_id = ? AND user_id = ? AND kind = ?', guildId, userId, kind);
    return r && toSanction(r);
  }

  save(s: Sanction): void {
    this.db.run(
      `INSERT INTO sanctions (guild_id, user_id, kind, until, data) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (guild_id, user_id, kind) DO UPDATE SET until = excluded.until, data = excluded.data`,
      s.guildId,
      s.userId,
      s.kind,
      s.until,
      JSON.stringify(s.previous),
    );
  }

  delete(guildId: string, userId: string, kind: SanctionKind): void {
    this.db.run('DELETE FROM sanctions WHERE guild_id = ? AND user_id = ? AND kind = ?', guildId, userId, kind);
  }

  due(at: number): Sanction[] {
    return this.db
      .all<SanctionRow>('SELECT * FROM sanctions WHERE until IS NOT NULL AND until <= ? ORDER BY until LIMIT 50', at)
      .map(toSanction);
  }
}

interface PollRow {
  id: number;
  guild_id: string;
  channel_id: string;
  message_id: string | null;
  question: string;
  options: string;
  created_by: string;
  ends_at: number | null;
  ended: number;
  results: string | null;
  created_at: number;
}

const toPoll = (r: PollRow): Poll => ({
  id: r.id,
  guildId: r.guild_id,
  channelId: r.channel_id,
  messageId: r.message_id,
  question: r.question,
  options: parse<string[]>(r.options, []),
  createdBy: r.created_by,
  endsAt: r.ends_at,
  ended: !!r.ended,
  results: r.results ? parse<number[]>(r.results, []) : null,
  createdAt: r.created_at,
});

export class PollsRepo {
  constructor(private readonly db: Database) {}

  create(guildId: string, channelId: string, question: string, options: string[], createdBy: string, endsAt: number | null): Poll {
    const { lastId } = this.db.run(
      'INSERT INTO polls (guild_id, channel_id, question, options, created_by, ends_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      guildId,
      channelId,
      question,
      JSON.stringify(options),
      createdBy,
      endsAt,
      now(),
    );
    return this.get(lastId)!;
  }

  get(id: number): Poll | undefined {
    const r = this.db.get<PollRow>('SELECT * FROM polls WHERE id = ?', id);
    return r ? toPoll(r) : undefined;
  }

  setMessage(id: number, messageId: string): void {
    this.db.run('UPDATE polls SET message_id = ? WHERE id = ?', messageId, id);
  }

  list(guildId: string): Poll[] {
    return this.db.all<PollRow>('SELECT * FROM polls WHERE guild_id = ? ORDER BY id DESC LIMIT 100', guildId).map(toPoll);
  }

  due(at: number): Poll[] {
    return this.db.all<PollRow>('SELECT * FROM polls WHERE ended = 0 AND ends_at IS NOT NULL AND ends_at <= ?', at).map(toPoll);
  }

  finish(id: number, results: number[]): void {
    this.db.run('UPDATE polls SET ended = 1, results = ? WHERE id = ?', JSON.stringify(results), id);
  }

  countActive(guildId: string): number {
    return this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM polls WHERE guild_id = ? AND ended = 0', guildId)?.n ?? 0;
  }

  delete(guildId: string, id: number): boolean {
    return this.db.run('DELETE FROM polls WHERE guild_id = ? AND id = ?', guildId, id).changes > 0;
  }
}

interface GiveawayRow {
  id: number;
  guild_id: string;
  channel_id: string;
  message_id: string | null;
  prize: string;
  description: string;
  winner_count: number;
  required_room_id: string | null;
  host_id: string;
  ends_at: number;
  ended: number;
  winners: string;
  created_at: number;
}

const toGiveaway = (r: GiveawayRow): Giveaway => ({
  id: r.id,
  guildId: r.guild_id,
  channelId: r.channel_id,
  messageId: r.message_id,
  prize: r.prize,
  description: r.description,
  winnerCount: r.winner_count,
  requiredRoomId: r.required_room_id,
  hostId: r.host_id,
  endsAt: r.ends_at,
  ended: !!r.ended,
  winners: parse<string[]>(r.winners, []),
  createdAt: r.created_at,
});

export class GiveawaysRepo {
  constructor(private readonly db: Database) {}

  create(g: Omit<Giveaway, 'id' | 'messageId' | 'ended' | 'winners' | 'createdAt'>): Giveaway {
    const { lastId } = this.db.run(
      `INSERT INTO giveaways (guild_id, channel_id, prize, description, winner_count, required_room_id, host_id, ends_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      g.guildId,
      g.channelId,
      g.prize,
      g.description,
      g.winnerCount,
      g.requiredRoomId,
      g.hostId,
      g.endsAt,
      now(),
    );
    return this.get(lastId)!;
  }

  get(id: number): Giveaway | undefined {
    const r = this.db.get<GiveawayRow>('SELECT * FROM giveaways WHERE id = ?', id);
    return r ? toGiveaway(r) : undefined;
  }

  byMessage(messageId: string): Giveaway | undefined {
    const r = this.db.get<GiveawayRow>('SELECT * FROM giveaways WHERE message_id = ?', messageId);
    return r ? toGiveaway(r) : undefined;
  }

  setMessage(id: number, messageId: string): void {
    this.db.run('UPDATE giveaways SET message_id = ? WHERE id = ?', messageId, id);
  }

  list(guildId: string): Giveaway[] {
    return this.db.all<GiveawayRow>('SELECT * FROM giveaways WHERE guild_id = ? ORDER BY id DESC LIMIT 100', guildId).map(toGiveaway);
  }

  due(at: number): Giveaway[] {
    return this.db.all<GiveawayRow>('SELECT * FROM giveaways WHERE ended = 0 AND ends_at <= ?', at).map(toGiveaway);
  }

  finish(id: number, winners: string[], endedAt?: number): void {
    this.db.run(
      'UPDATE giveaways SET ended = 1, winners = ?, ends_at = MIN(ends_at, COALESCE(?, ends_at)) WHERE id = ?',
      JSON.stringify(winners),
      endedAt ?? null,
      id,
    );
  }

  countActive(guildId: string): number {
    return this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM giveaways WHERE guild_id = ? AND ended = 0', guildId)?.n ?? 0;
  }

  delete(guildId: string, id: number): boolean {
    return this.db.run('DELETE FROM giveaways WHERE guild_id = ? AND id = ?', guildId, id).changes > 0;
  }
}

interface ReminderRow {
  id: number;
  guild_id: string;
  channel_id: string;
  user_id: string;
  text: string;
  due_at: number;
  created_at: number;
}

const toReminder = (r: ReminderRow): Reminder => ({
  id: r.id,
  guildId: r.guild_id,
  channelId: r.channel_id,
  userId: r.user_id,
  text: r.text,
  dueAt: r.due_at,
  createdAt: r.created_at,
});

export class RemindersRepo {
  constructor(private readonly db: Database) {}

  create(guildId: string, channelId: string, userId: string, text: string, dueAt: number): Reminder {
    const { lastId } = this.db.run(
      'INSERT INTO reminders (guild_id, channel_id, user_id, text, due_at, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      guildId,
      channelId,
      userId,
      text,
      dueAt,
      now(),
    );
    return toReminder(this.db.get<ReminderRow>('SELECT * FROM reminders WHERE id = ?', lastId)!);
  }

  forUser(guildId: string, userId: string): Reminder[] {
    return this.db
      .all<ReminderRow>('SELECT * FROM reminders WHERE guild_id = ? AND user_id = ? ORDER BY due_at', guildId, userId)
      .map(toReminder);
  }

  list(guildId: string): Reminder[] {
    return this.db.all<ReminderRow>('SELECT * FROM reminders WHERE guild_id = ? ORDER BY due_at LIMIT 500', guildId).map(toReminder);
  }

  due(at: number): Reminder[] {
    return this.db.all<ReminderRow>('SELECT * FROM reminders WHERE due_at <= ? ORDER BY due_at LIMIT 50', at).map(toReminder);
  }

  delete(id: number, guildId?: string, userId?: string): boolean {
    if (guildId && userId) {
      return this.db.run('DELETE FROM reminders WHERE id = ? AND guild_id = ? AND user_id = ?', id, guildId, userId).changes > 0;
    }
    if (guildId) return this.db.run('DELETE FROM reminders WHERE id = ? AND guild_id = ?', id, guildId).changes > 0;
    return this.db.run('DELETE FROM reminders WHERE id = ?', id).changes > 0;
  }

  countPending(guildId: string): number {
    return this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM reminders WHERE guild_id = ?', guildId)?.n ?? 0;
  }
}

interface CommandRow {
  id: number;
  guild_id: string;
  name: string;
  data: string;
  uses: number;
  created_at: number;
  updated_at: number;
}

const toCommand = (r: CommandRow): CustomCommand => ({
  ...defaultCustomCommand(),
  ...parse<Partial<CustomCommandInput>>(r.data, {}),
  name: r.name,
  id: r.id,
  guildId: r.guild_id,
  uses: r.uses,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

export class CustomCommandsRepo {
  private readonly cache = new Map<string, CustomCommand[]>();
  constructor(private readonly db: Database) {}

  list(guildId: string): CustomCommand[] {
    let list = this.cache.get(guildId);
    if (!list) {
      list = this.db.all<CommandRow>('SELECT * FROM custom_commands WHERE guild_id = ? ORDER BY name', guildId).map(toCommand);
      this.cache.set(guildId, list);
    }
    return list;
  }

  resolve(own: string[], others: Iterable<string>, nameOrAlias: string): CustomCommand | undefined {
    const n = nameOrAlias.toLowerCase();
    const match = (c: CustomCommand) => c.enabled && (c.name === n || c.aliases.includes(n));
    for (const id of own) {
      const hit = this.list(id).find(match);
      if (hit) return hit;
    }
    for (const id of others) {
      const hit = own.includes(id) ? undefined : this.list(id).find((c) => c.everywhere && match(c));
      if (hit) return hit;
    }
    return undefined;
  }

  find(guildId: string, nameOrAlias: string): CustomCommand | undefined {
    const n = nameOrAlias.toLowerCase();
    return this.list(guildId).find((c) => c.name === n || c.aliases.includes(n));
  }

  get(guildId: string, id: number): CustomCommand | undefined {
    return this.list(guildId).find((c) => c.id === id);
  }

  create(guildId: string, input: CustomCommandInput): CustomCommand {
    const data = normalizeCommand(input);
    const { lastId } = this.db.run(
      'INSERT INTO custom_commands (guild_id, name, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
      guildId,
      data.name,
      JSON.stringify(data),
      now(),
      now(),
    );
    this.cache.delete(guildId);
    return this.get(guildId, lastId)!;
  }

  update(guildId: string, id: number, input: CustomCommandInput): CustomCommand | undefined {
    const data = normalizeCommand(input);
    this.db.run(
      'UPDATE custom_commands SET name = ?, data = ?, updated_at = ? WHERE guild_id = ? AND id = ?',
      data.name,
      JSON.stringify(data),
      now(),
      guildId,
      id,
    );
    this.cache.delete(guildId);
    return this.get(guildId, id);
  }

  incrementUses(guildId: string, id: number): void {
    this.db.run('UPDATE custom_commands SET uses = uses + 1 WHERE guild_id = ? AND id = ?', guildId, id);
    const c = this.get(guildId, id);
    if (c) c.uses++;
  }

  delete(guildId: string, id: number): boolean {
    const ok = this.db.run('DELETE FROM custom_commands WHERE guild_id = ? AND id = ?', guildId, id).changes > 0;
    this.cache.delete(guildId);
    return ok;
  }

  count(guildId: string): number {
    return this.list(guildId).length;
  }
}

function normalizeCommand(input: CustomCommandInput): CustomCommandInput {
  return {
    ...input,
    name: input.name.toLowerCase(),
    aliases: [...new Set(input.aliases.map((a) => a.toLowerCase()))].filter((a) => a !== input.name.toLowerCase()),
  };
}

interface PresetRow {
  id: number;
  guild_id: string;
  name: string;
  data: string;
  created_at: number;
  updated_at: number;
}

interface SentRow {
  id: number;
  guild_id: string;
  channel_id: string;
  message_id: string;
  image_event_id: string | null;
  data: string;
  created_at: number;
  updated_at: number;
}

const toPreset = (r: PresetRow): MessagePreset => ({
  id: r.id,
  guildId: r.guild_id,
  name: r.name,
  message: { ...emptyRoomMessage(), ...parse<Partial<RoomMessage>>(r.data, {}) },
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

const toSent = (r: SentRow): SentMessage => ({
  id: r.id,
  guildId: r.guild_id,
  channelId: r.channel_id,
  messageId: r.message_id,
  message: { ...emptyRoomMessage(), ...parse<Partial<RoomMessage>>(r.data, {}) },
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

export class MessagesRepo {
  static readonly MAX_PRESETS = 100;
  static readonly KEEP_SENT = 50;

  constructor(private readonly db: Database) {}

  listPresets(guildId: string): MessagePreset[] {
    return this.db.all<PresetRow>('SELECT * FROM message_presets WHERE guild_id = ? ORDER BY name COLLATE NOCASE', guildId).map(toPreset);
  }

  getPreset(guildId: string, id: number): MessagePreset | undefined {
    const r = this.db.get<PresetRow>('SELECT * FROM message_presets WHERE guild_id = ? AND id = ?', guildId, id);
    return r && toPreset(r);
  }

  presetByName(guildId: string, name: string): MessagePreset | undefined {
    const r = this.db.get<PresetRow>('SELECT * FROM message_presets WHERE guild_id = ? AND name = ? COLLATE NOCASE', guildId, name);
    return r && toPreset(r);
  }

  countPresets(guildId: string): number {
    return this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM message_presets WHERE guild_id = ?', guildId)?.n ?? 0;
  }

  createPreset(guildId: string, input: MessagePresetInput): MessagePreset {
    const { lastId } = this.db.run(
      'INSERT INTO message_presets (guild_id, name, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
      guildId,
      input.name,
      JSON.stringify(input.message),
      now(),
      now(),
    );
    return this.getPreset(guildId, lastId)!;
  }

  updatePreset(guildId: string, id: number, input: MessagePresetInput): MessagePreset | undefined {
    this.db.run(
      'UPDATE message_presets SET name = ?, data = ?, updated_at = ? WHERE guild_id = ? AND id = ?',
      input.name,
      JSON.stringify(input.message),
      now(),
      guildId,
      id,
    );
    return this.getPreset(guildId, id);
  }

  deletePreset(guildId: string, id: number): boolean {
    return this.db.run('DELETE FROM message_presets WHERE guild_id = ? AND id = ?', guildId, id).changes > 0;
  }

  listSent(guildId: string): SentMessage[] {
    return this.db.all<SentRow>('SELECT * FROM sent_messages WHERE guild_id = ? ORDER BY updated_at DESC, id DESC', guildId).map(toSent);
  }

  getSent(guildId: string, id: number): SentMessage | undefined {
    const r = this.db.get<SentRow>('SELECT * FROM sent_messages WHERE guild_id = ? AND id = ?', guildId, id);
    return r && toSent(r);
  }

  sentByMessage(guildId: string, messageId: string): SentMessage | undefined {
    const r = this.db.get<SentRow>('SELECT * FROM sent_messages WHERE guild_id = ? AND message_id = ?', guildId, messageId);
    return r && toSent(r);
  }

  saveSent(guildId: string, channelId: string, messageId: string, message: RoomMessage, imageEventId: string | null): SentMessage {
    const data = JSON.stringify(message);
    this.db.run(
      `INSERT INTO sent_messages (guild_id, channel_id, message_id, image_event_id, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (message_id) DO UPDATE SET data = excluded.data, image_event_id = excluded.image_event_id, updated_at = excluded.updated_at`,
      guildId,
      channelId,
      messageId,
      imageEventId,
      data,
      now(),
      now(),
    );
    this.db.run(
      'DELETE FROM sent_messages WHERE guild_id = ? AND id NOT IN (SELECT id FROM sent_messages WHERE guild_id = ? ORDER BY updated_at DESC, id DESC LIMIT ?)',
      guildId,
      guildId,
      MessagesRepo.KEEP_SENT,
    );
    const r = this.db.get<SentRow>('SELECT * FROM sent_messages WHERE message_id = ?', messageId)!;
    return toSent(r);
  }

  deleteSent(guildId: string, id: number): boolean {
    return this.db.run('DELETE FROM sent_messages WHERE guild_id = ? AND id = ?', guildId, id).changes > 0;
  }

  imageEvent(messageId: string): string | null {
    return this.db.get<{ id: string | null }>('SELECT image_event_id AS id FROM sent_messages WHERE message_id = ?', messageId)?.id ?? null;
  }

  forgetMessage(messageId: string): void {
    this.db.run('DELETE FROM sent_messages WHERE message_id = ?', messageId);
  }
}

interface GuardHashRow {
  hash: string;
  source: string;
  guild_id: string | null;
  created_at: number;
}

const toGuardHash = (r: GuardHashRow): GuardHash => ({ hash: r.hash, source: r.source, guildId: r.guild_id, createdAt: r.created_at });

export class GuardHashesRepo {
  constructor(private readonly db: Database) {}

  all(): string[] {
    return this.db.all<{ hash: string }>('SELECT hash FROM guard_hashes').map((r) => r.hash);
  }

  count(): number {
    return this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM guard_hashes')!.n;
  }

  list(limit: number, offset: number, search = ''): GuardHashPage {
    const where = search ? 'WHERE hash LIKE ?' : '';
    const params = search ? [`${search}%`] : [];
    const items = this.db
      .all<GuardHashRow>(`SELECT * FROM guard_hashes ${where} ORDER BY created_at DESC, hash LIMIT ? OFFSET ?`, ...params, limit, offset)
      .map(toGuardHash);
    const total = this.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM guard_hashes ${where}`, ...params)!.n;
    return { items, total };
  }

  add(hashes: string[], source: string, guildId: string | null = null): number {
    if (!hashes.length) return 0;
    const stmt = this.db.db.prepare('INSERT OR IGNORE INTO guard_hashes (hash, source, guild_id, created_at) VALUES (?, ?, ?, ?)');
    return this.db.transaction(() => {
      let added = 0;
      for (const h of hashes) added += Number(stmt.run(h, source, guildId, now()).changes);
      return added;
    });
  }

  delete(hash: string): boolean {
    return this.db.run('DELETE FROM guard_hashes WHERE hash = ?', hash).changes > 0;
  }

  clear(): number {
    return this.db.run('DELETE FROM guard_hashes').changes;
  }
}

export class KvRepo {
  constructor(private readonly db: Database) {}

  get<T>(key: string): T | null {
    const row = this.db.get<{ value: string }>('SELECT value FROM kv WHERE key = ?', key);
    return row ? parse<T | null>(row.value, null) : null;
  }

  set(key: string, value: unknown): void {
    this.db.run(
      `INSERT INTO kv (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      key,
      JSON.stringify(value),
      now(),
    );
  }

  delete(key: string): void {
    this.db.run('DELETE FROM kv WHERE key = ?', key);
  }
}

export interface ActivityRow {
  user_id: string;
  last_active: number | null;
  warned_at: number | null;
  checked_at: number | null;
}

export class ActivityRepo {
  constructor(private readonly db: Database) {}

  get(guildId: string, userId: string): ActivityRow | undefined {
    return this.db.get<ActivityRow>(
      'SELECT user_id, last_active, warned_at, checked_at FROM member_activity WHERE guild_id = ? AND user_id = ?',
      guildId,
      userId,
    );
  }

  forGuild(guildId: string): Map<string, ActivityRow> {
    const rows = this.db.all<ActivityRow>(
      'SELECT user_id, last_active, warned_at, checked_at FROM member_activity WHERE guild_id = ?',
      guildId,
    );
    return new Map(rows.map((r) => [r.user_id, r]));
  }

  // Aktivität merken; ältere Zeitpunkte überschreiben nie neuere.
  touch(guildId: string, userId: string, at: number): void {
    this.db.run(
      `INSERT INTO member_activity (guild_id, user_id, last_active) VALUES (?, ?, ?)
       ON CONFLICT (guild_id, user_id) DO UPDATE SET last_active = MAX(COALESCE(last_active, 0), excluded.last_active)`,
      guildId,
      userId,
      at,
    );
  }

  // Ergebnis der Suche im Verlauf (null = nichts gefunden).
  verified(guildId: string, userId: string, lastActive: number | null): void {
    if (lastActive !== null) this.touch(guildId, userId, lastActive);
    this.db.run(
      `INSERT INTO member_activity (guild_id, user_id, checked_at) VALUES (?, ?, ?)
       ON CONFLICT (guild_id, user_id) DO UPDATE SET checked_at = excluded.checked_at`,
      guildId,
      userId,
      now(),
    );
  }

  setWarned(guildId: string, userId: string, at: number): void {
    this.db.run(
      `INSERT INTO member_activity (guild_id, user_id, warned_at) VALUES (?, ?, ?)
       ON CONFLICT (guild_id, user_id) DO UPDATE SET warned_at = excluded.warned_at`,
      guildId,
      userId,
      at,
    );
  }

  delete(guildId: string, userId: string): void {
    this.db.run('DELETE FROM member_activity WHERE guild_id = ? AND user_id = ?', guildId, userId);
  }

  prune(guildId: string, present: ReadonlySet<string>): void {
    this.db.transaction(() => {
      for (const id of this.forGuild(guildId).keys()) if (!present.has(id)) this.delete(guildId, id);
    });
  }
}

export class SessionsRepo {
  constructor(private readonly db: Database) {}

  create(id: string, ttlMs: number, ip: string): void {
    this.db.run('INSERT INTO sessions (id, created_at, expires_at, ip) VALUES (?, ?, ?, ?)', id, now(), now() + ttlMs, ip);
  }

  valid(id: string): boolean {
    return !!this.db.get('SELECT 1 FROM sessions WHERE id = ? AND expires_at > ?', id, now());
  }

  delete(id: string): void {
    this.db.run('DELETE FROM sessions WHERE id = ?', id);
  }

  purgeExpired(): void {
    this.db.run('DELETE FROM sessions WHERE expires_at <= ?', now());
  }

  deleteAll(): void {
    this.db.run('DELETE FROM sessions');
  }

  count(): number {
    return this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM sessions WHERE expires_at > ?', now())?.n ?? 0;
  }
}

export interface AdminRow {
  username: string;
  password_hash: string;
  totp_secret: string;
  totp_last_step: number;
  created_at: number;
  updated_at: number;
}

export class AdminRepo {
  constructor(private readonly db: Database) {}

  get(): AdminRow | undefined {
    return this.db.get<AdminRow>('SELECT * FROM admin_account WHERE id = 1');
  }

  exists(): boolean {
    return !!this.db.get('SELECT 1 FROM admin_account WHERE id = 1');
  }

  create(username: string, passwordHash: string, totpSecret: string, totpStep: number, backupHashes: string[]): void {
    this.db.transaction(() => {
      this.db.run(
        'INSERT INTO admin_account (id, username, password_hash, totp_secret, totp_last_step, created_at, updated_at) VALUES (1, ?, ?, ?, ?, ?, ?)',
        username,
        passwordHash,
        totpSecret,
        totpStep,
        now(),
        now(),
      );
      this.replaceBackupCodes(backupHashes);
    });
  }

  setPassword(hash: string): void {
    this.db.run('UPDATE admin_account SET password_hash = ?, updated_at = ? WHERE id = 1', hash, now());
  }

  setTotp(secret: string, step: number): void {
    this.db.run('UPDATE admin_account SET totp_secret = ?, totp_last_step = ?, updated_at = ? WHERE id = 1', secret, step, now());
  }

  // Setzt den zuletzt genutzten TOTP-Schritt, nur wenn er größer ist (Schutz vor Wiederverwendung).
  consumeTotpStep(step: number): boolean {
    return this.db.run('UPDATE admin_account SET totp_last_step = ? WHERE id = 1 AND totp_last_step < ?', step, step).changes > 0;
  }

  replaceBackupCodes(hashes: string[]): void {
    this.db.run('DELETE FROM admin_backup_codes');
    for (const h of hashes) this.db.run('INSERT INTO admin_backup_codes (code_hash) VALUES (?)', h);
  }

  // Verbraucht einen Backup-Code. true, wenn er gültig und unbenutzt war.
  consumeBackupCode(hash: string): boolean {
    return this.db.run('UPDATE admin_backup_codes SET used_at = ? WHERE code_hash = ? AND used_at IS NULL', now(), hash).changes > 0;
  }

  backupCodesLeft(): number {
    return this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM admin_backup_codes WHERE used_at IS NULL')?.n ?? 0;
  }
}

export interface DailyStatRow {
  day: string;
  messages: number;
  joins: number;
  leaves: number;
  member_count: number | null;
}

const today = () => new Date().toISOString().slice(0, 10);

export class StatsRepo {
  constructor(private readonly db: Database) {}

  private bump(guildId: string, column: 'messages' | 'joins' | 'leaves', memberCount?: number): void {
    this.db.run(
      `INSERT INTO daily_stats (guild_id, day, ${column}, member_count) VALUES (?, ?, 1, ?)
       ON CONFLICT (guild_id, day) DO UPDATE SET ${column} = ${column} + 1,
         member_count = COALESCE(excluded.member_count, member_count)`,
      guildId,
      today(),
      memberCount ?? null,
    );
  }

  message(guildId: string): void {
    this.bump(guildId, 'messages');
  }

  join(guildId: string, memberCount: number): void {
    this.bump(guildId, 'joins', memberCount);
  }

  leave(guildId: string, memberCount: number): void {
    this.bump(guildId, 'leaves', memberCount);
  }

  snapshot(guildId: string, memberCount: number): void {
    this.db.run(
      `INSERT INTO daily_stats (guild_id, day, member_count) VALUES (?, ?, ?)
       ON CONFLICT (guild_id, day) DO UPDATE SET member_count = excluded.member_count`,
      guildId,
      today(),
      memberCount,
    );
  }

  range(guildId: string, days: number): DailyStatRow[] {
    const since = new Date(Date.now() - (days - 1) * 86_400_000).toISOString().slice(0, 10);
    return this.db.all<DailyStatRow>(
      'SELECT day, messages, joins, leaves, member_count FROM daily_stats WHERE guild_id = ? AND day >= ? ORDER BY day',
      guildId,
      since,
    );
  }
}

export class Repos {
  readonly settings: SettingsRepo;
  readonly levels: LevelsRepo;
  readonly users: UsersRepo;
  readonly infractions: InfractionsRepo;
  readonly tickets: TicketsRepo;
  readonly starboard: StarboardRepo;
  readonly sanctions: SanctionsRepo;
  readonly polls: PollsRepo;
  readonly giveaways: GiveawaysRepo;
  readonly reminders: RemindersRepo;
  readonly customCommands: CustomCommandsRepo;
  readonly messages: MessagesRepo;
  readonly guardHashes: GuardHashesRepo;
  readonly activity: ActivityRepo;
  readonly sessions: SessionsRepo;
  readonly kv: KvRepo;
  readonly admin: AdminRepo;
  readonly stats: StatsRepo;

  constructor(readonly db: Database) {
    this.kv = new KvRepo(db);
    this.admin = new AdminRepo(db);
    this.stats = new StatsRepo(db);
    this.settings = new SettingsRepo(db);
    this.levels = new LevelsRepo(db);
    this.users = new UsersRepo(db);
    this.infractions = new InfractionsRepo(db);
    this.tickets = new TicketsRepo(db);
    this.starboard = new StarboardRepo(db);
    this.sanctions = new SanctionsRepo(db);
    this.polls = new PollsRepo(db);
    this.giveaways = new GiveawaysRepo(db);
    this.reminders = new RemindersRepo(db);
    this.customCommands = new CustomCommandsRepo(db);
    this.messages = new MessagesRepo(db);
    this.guardHashes = new GuardHashesRepo(db);
    this.activity = new ActivityRepo(db);
    this.sessions = new SessionsRepo(db);
  }
}
