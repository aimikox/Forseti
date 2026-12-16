import {
  ROOM_ID_RE,
  USER_ID_RE,
  botProfileSchema,
  customCommandInputSchema,
  isGlobalSection,
  type HomeOverview,
  giveawayInputSchema,
  guardGlobalSchema,
  guardHashImportSchema,
  guildSettingsSchema,
  normalizeTag,
  levelFromXp,
  messagePresetInputSchema,
  messageSendSchema,
  pollInputSchema,
  policyCreateSchema,
  policyGlobalSchema,
  policyRuleInputSchema,
  policyRuleRemoveSchema,
  policyWatchSchema,
  takedownInputSchema,
  whitelistInputSchema,
  whitelistRemoveSchema,
  type WhitelistRelease,
  type PolicyGuildStatus,
  type PolicyRuleInfo,
  type PolicyStatus,
  type RedactResult,
  roomCreateSchema,
  roomPowerSchema,
  roomUpdateSchema,
  userPowerSchema,
  settingsSections,
  eventId,
  roomId,
  userId as userIdSchema,
  welcomeCardSchema,
  type BotStatus,
  type ChannelInfo,
  type DailyStat,
  type FetchedMessage,
  type GuardHashPage,
  type GuardStatus,
  type GuildMeta,
  type GuildOverview,
  type GuildSettings,
  type GuildSummary,
  type InactivityStatus,
  type LeaderboardDetail,
  type MessagePreset,
  type RoomDetail,
  type RoomInfo,
  type SecurityStatus,
  type SentMessage,
  type ServerRoom,
  type SettingsSection,
} from '@forseti/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Bot } from '../core/bot.js';
import { RoomError } from '../core/roomadmin.js';
import { MessagesRepo } from '../db/repos.js';
import { buildMessage, editRoomMessage, fromMessage, sendRoomMessage, spaceVars } from '../modules/messages.js';
import { leaderboard } from '../modules/leveling.js';
import type { GiveawayService } from '../modules/giveaways.js';
import type { GuardService } from '../modules/guard/index.js';
import type { InactivityService } from '../modules/inactivity.js';
import type { ModerationService } from '../modules/moderation.js';
import type { PolicyService } from '../modules/policy/index.js';
import type { PollService } from '../modules/polls.js';
import type { TicketService } from '../modules/tickets.js';
import { buildWelcomeMessage, userVars } from '../modules/welcome.js';
import { renderWelcomeCard, type UploadStore } from '../modules/welcomecard.js';
import { renderTemplate } from '../core/format.js';
import type { ApiChannel } from '../matrix/types.js';
import { MAX_IMAGE_PIXELS, probeImage } from '../core/canvas.js';

import { MatrixApiError } from '../matrix/rest.js';
import { HttpError } from './errors.js';

export interface Services {
  moderation: ModerationService;
  inactivity: InactivityService;
  tickets: TicketService;
  polls: PollService;
  giveaways: GiveawayService;
  uploads: UploadStore;
  guard: GuardService;
  policy: PolicyService;
}

type GuildParams = { guildId: string };
type IdParams = GuildParams & { id: string };

const MEDIA_MAX_BYTES = 8 * 1024 * 1024;

export async function registerApiRoutes(app: FastifyInstance, bot: Bot, s: Services): Promise<void> {
  const guildOf = (req: FastifyRequest): string => {
    const { guildId } = req.params as GuildParams;
    if (!bot.cache.guilds.has(guildId)) throw new HttpError(404, 'The bot is not in this space.');
    return guildId;
  };
  const idOf = (req: FastifyRequest): number => {
    const id = Number((req.params as IdParams).id);
    if (!Number.isInteger(id) || id < 1) throw new HttpError(400, 'Invalid ID.');
    return id;
  };
  const notFound = (what: string) => new HttpError(404, `${what} not found.`);
  const userIdOf = (req: FastifyRequest): string => {
    const { userId } = req.params as { userId: string };
    if (!USER_ID_RE.test(userId)) throw new HttpError(400, 'Invalid user ID.');
    return userId;
  };

  const assertRoom = (channelId: string): void => {
    const room = bot.rooms.rooms.get(channelId);
    if (!room) throw new HttpError(400, 'The bot is not in this room.');
    if (room.isSpace) throw new HttpError(400, 'This is a space, not a room. Messages can only be sent to rooms.');
  };
  const friendly = async <T>(fn: () => T | Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof MatrixApiError || err instanceof HttpError) throw err;
      throw new HttpError(400, (err as Error).message);
    }
  };

  const summary = (guildId: string): GuildSummary => {
    const g = bot.cache.guilds.get(guildId)!;
    return { id: g.id, name: g.name, isSpace: g.isSpace, warnings: bot.permissionWarnings(guildId), iconUrl: bot.cdn.web(g.icon), memberCount: g.memberCount };
  };

  // Status & Spaces

  app.get('/api/status', async (): Promise<BotStatus> => ({
    connected: bot.connected,
    user: bot.user
      ? { id: bot.user.id, username: bot.user.global_name ?? bot.user.username, displayName: bot.user.global_name ?? null, avatarUrl: bot.cdn.web(bot.user.avatar) }
      : null,
    guildCount: bot.cache.guilds.size,
    uptimeSeconds: Math.floor((Date.now() - bot.startedAt) / 1000),
    instance: bot.http.baseUrl || bot.config.matrix.homeserverUrl,
    version: bot.config.version,
    inviteUrl: bot.inviteUrl(),
    encryption: bot.cryptoStatus(),
  }));

  app.get('/api/guilds', async (): Promise<GuildSummary[]> =>
    [...bot.cache.guilds.keys()].map(summary).sort((a, b) => a.name.localeCompare(b.name)),
  );

  app.get('/api/guilds/:guildId/meta', async (req): Promise<GuildMeta> => {
    const guildId = guildOf(req);
    const g = bot.cache.guilds.get(guildId)!;
    const channels: ChannelInfo[] = [];
    const seen = new Set<string>();
    const add = (space: { id: string; name: string } | null, list: Iterable<ApiChannel>) => {
      for (const c of [...list].sort((a, b) => (a.position ?? 0) - (b.position ?? 0))) {
        if (seen.has(c.id)) continue;
        seen.add(c.id);
        channels.push({ id: c.id, name: c.name ?? c.id, type: c.type, spaceId: space?.id ?? null, spaceName: space?.name ?? null, parentId: c.parent_id ?? null, position: channels.length });
      }
    };
    add(g.isSpace ? g : null, g.channels.values());
    const others = [...bot.cache.guilds.values()].filter((o) => o.id !== g.id).sort((a, b) => Number(b.isSpace) - Number(a.isSpace) || a.name.localeCompare(b.name));
    for (const o of others) add(o.isSpace ? o : null, o.channels.values());
    const direct = bot.rest.directRoomIds();
    const rest = [...bot.rooms.rooms.values()].filter((r) => !r.isSpace && !r.direct && !direct.has(r.id));
    add(null, rest.map((r) => ({ id: r.id, type: 0, name: bot.rooms.name(r.id) })));
    const moderators = bot.moderators(guildId).map((id) => {
      const power = bot.rooms.powerOf(guildId, id);
      return { userId: id, username: bot.displayName(id), power: power > 0 ? Math.min(power, 999) : null };
    });
    return { guild: summary(guildId), channels, moderators, synapseAdmin: bot.config.matrix.synapseAdmin, botUserId: bot.user?.id ?? '' };
  });

  // Bilder aus Matrix (Profil- und Raumbilder) für das Dashboard: Synapse gibt Medien nur angemeldet heraus.
  // Ausgeliefert werden nur echte Rasterbilder, nie HTML oder SVG.
  app.get('/api/media/:server/:mediaId', async (req, reply) => {
    const { server, mediaId } = req.params as { server: string; mediaId: string };
    const res = await bot.rest.downloadMedia(`mxc://${server}/${mediaId}`, MEDIA_MAX_BYTES, 128).catch(() => null);
    const info = res && probeImage(res.data);
    if (!res || !info) throw notFound('Image');
    return reply.type(`image/${info.type}`).header('Cache-Control', 'private, max-age=86400').send(res.data);
  });

  app.get('/api/guilds/:guildId/overview', async (req): Promise<GuildOverview> => {
    const guildId = guildOf(req);
    const stats = bot.repos.levels.stats(guildId);
    return {
      memberCount: bot.cache.guilds.get(guildId)!.memberCount,
      trackedMembers: stats.members,
      totalMessages: stats.messages,
      openTickets: bot.repos.tickets.countOpen(guildId),
      activeGiveaways: bot.repos.giveaways.countActive(guildId),
      activePolls: bot.repos.polls.countActive(guildId),
      pendingReminders: bot.repos.reminders.countPending(guildId),
      infractions7d: bot.repos.infractions.countSince(guildId, Date.now() - 7 * 86_400_000),
      customCommands: bot.repos.customCommands.count(guildId),
      topMembers: leaderboard(bot, guildId, 5),
    };
  });

  // Einstellungen

  app.get('/api/guilds/:guildId/settings', async (req): Promise<GuildSettings> => bot.settings(guildOf(req)));

  app.put('/api/guilds/:guildId/settings/:section', async (req): Promise<GuildSettings> => {
    const guildId = guildOf(req);
    const section = (req.params as { section: string }).section as SettingsSection;
    if (!settingsSections.includes(section)) throw new HttpError(404, 'Unknown section.');
    const schema = guildSettingsSchema.shape[section];
    const value = schema.parse(req.body);
    if (section === 'guard') {
      const guard = value as GuildSettings['guard'];
      guard.flagTags = [...new Set(guard.flagTags.map(normalizeTag))];
    }
    let saved: GuildSettings;
    if (isGlobalSection(section)) {
      bot.repos.settings.saveGlobal(section, value as GuildSettings[typeof section]);
      saved = bot.settings(guildId);
    } else {
      saved = bot.repos.settings.save(guildId, { ...bot.settings(guildId), [section]: value } as GuildSettings);
    }
    if (section === 'guard') s.guard.sync();
    if (section === 'policy') s.policy.schedule(500);
    return saved;
  });

  // Ganzer Homeserver: alle Spaces des Bots zusammen

  const sevenDays = (guildId: string) => {
    const rows = bot.repos.stats.range(guildId, 7);
    return { messages: rows.reduce((n, r) => n + r.messages, 0), joins: rows.reduce((n, r) => n + r.joins, 0) };
  };

  app.get('/api/home/overview', async (): Promise<HomeOverview> => {
    const weekAgo = Date.now() - 7 * 86_400_000;
    const spaces = [...bot.cache.guilds.values()]
      .map((g) => {
        const week = sevenDays(g.id);
        return {
          id: g.id,
          name: g.name,
          iconUrl: bot.cdn.web(g.icon),
          isSpace: g.isSpace,
          memberCount: g.memberCount,
          rooms: [...g.channels.values()].filter((c) => c.type !== 4).length,
          messages7d: week.messages,
          joins7d: week.joins,
          infractions7d: bot.repos.infractions.countSince(g.id, weekAgo),
          openTickets: bot.repos.tickets.countOpen(g.id),
          warnings: bot.permissionWarnings(g.id).length,
        };
      })
      .sort((a, b) => b.memberCount - a.memberCount || a.name.localeCompare(b.name));
    const direct = bot.rest.directRoomIds();
    const all = [...bot.rooms.rooms.values()].filter((r) => !r.isSpace);
    const isDirect = (r: (typeof all)[number]) => r.direct || direct.has(r.id);
    return {
      spaces,
      rooms: all.filter((r) => !isDirect(r)).length,
      directRooms: all.filter(isDirect).length,
      recentInfractions: bot.repos.infractions.recent(8).map((i) => ({
        ...i,
        username: bot.displayName(i.userId),
        moderatorName: i.moderatorId === bot.user?.id ? 'Auto-Mod' : bot.displayName(i.moderatorId),
        spaceName: bot.cache.guilds.get(i.guildId)?.name ?? i.guildId,
      })),
    };
  });

  // Tageswerte aller Spaces zusammengezählt
  app.get('/api/home/stats', async (req): Promise<DailyStat[]> => {
    const days = Math.min(90, Math.max(7, Number((req.query as { days?: string }).days) || 30));
    const out = new Map<string, DailyStat>();
    for (let i = days - 1; i >= 0; i--) {
      const day = new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10);
      out.set(day, { day, messages: 0, joins: 0, leaves: 0, memberCount: null });
    }
    for (const guildId of bot.cache.guilds.keys()) {
      let last: number | null = null;
      const rows = new Map(bot.repos.stats.range(guildId, days).map((r) => [r.day, r]));
      for (const d of out.values()) {
        const r = rows.get(d.day);
        if (r?.member_count != null) last = r.member_count;
        d.messages += r?.messages ?? 0;
        d.joins += r?.joins ?? 0;
        d.leaves += r?.leaves ?? 0;
        if (last !== null) d.memberCount = (d.memberCount ?? 0) + last;
      }
    }
    return [...out.values()];
  });

  // Profil des Bots: Anzeigename und Profilbild (gelten in allen Räumen)

  const profileChanged = async () => {
    if (!bot.user) return;
    const p = await bot.rest.getUser(bot.user.id).catch(() => null);
    if (p) bot.onProfile(bot.user.id, p.global_name ?? null, p.avatar ?? null);
  };

  const self = (): string => {
    if (!bot.user || !bot.connected) throw new HttpError(503, 'The bot is not connected.');
    return bot.user.id;
  };

  app.put('/api/bot/displayname', async (req) => {
    const { displayName } = botProfileSchema.parse(req.body);
    await bot.rest.setDisplayName(self(), displayName);
    await profileChanged();
    return { ok: true };
  });

  // Rohe Bytes, Content-Type image/png|jpeg|webp
  app.post('/api/bot/avatar', async (req) => {
    const userId = self();
    if (!Buffer.isBuffer(req.body)) throw new HttpError(415, 'Please send a PNG, JPEG or WebP image.');
    const info = probeImage(req.body);
    if (!info || info.type === 'gif') throw new HttpError(415, 'Please send a PNG, JPEG or WebP image.');
    if (info.width * info.height > MAX_IMAGE_PIXELS) throw new HttpError(400, 'The image is too large (max. 4096 × 4096 pixels).');
    const mxc = await bot.rest.uploadMedia(req.body, `image/${info.type}`, `avatar.${info.type === 'jpeg' ? 'jpg' : info.type}`);
    await bot.rest.setAvatarUrl(userId, mxc);
    await profileChanged();
    return { ok: true };
  });

  app.post('/api/guilds/:guildId/welcome/test', async (req) => {
    const guildId = guildOf(req);
    const { kind } = z.object({ kind: z.enum(['welcome', 'goodbye']) }).parse(req.body);
    const cfg = bot.settings(guildId).welcome;
    const channelId = kind === 'welcome' ? cfg.channelId : cfg.goodbyeChannelId;
    if (!channelId) throw new HttpError(400, 'No room configured.');
    if (!bot.user) throw new HttpError(503, 'The bot is not connected.');
    if (kind === 'welcome') {
      const { body, files } = await buildWelcomeMessage(bot, s.uploads, guildId, bot.user, '🧪 **Test:** ');
      body.allowed_mentions = { parse: [] };
      await bot.rest.sendMessage(channelId, body, files);
    } else {
      const content = `🧪 **Test:** ${renderTemplate(cfg.goodbyeMessage, userVars(bot, guildId, bot.user))}`;
      await bot.rest.sendMessage(channelId, { content, allowed_mentions: { parse: [] } });
    }
    return { ok: true };
  });

  // Vorschau der Willkommenskarte. Die (ungespeicherten) Karten-Einstellungen kommen per POST,
  // damit die Vorschau schon beim Bearbeiten stimmt. Beispiel-Mitglied ist der Bot selbst.
  app.post('/api/guilds/:guildId/welcome/card-preview', async (req, reply) => {
    const guildId = guildOf(req);
    const card = welcomeCardSchema.parse(req.body);
    const user = bot.user ?? { id: '@bot:matrix', username: 'Forseti', avatar: null };
    const vars = userVars(bot, guildId, user);
    const name = String(vars['user.name']);
    const cardVars = { ...vars, user: name, 'user.mention': `@${name}` };
    const png = await renderWelcomeCard(
      { ...card, enabled: true },
      {
        username: name,
        avatar: await bot.avatarImage(user.avatar, 512),
        title: renderTemplate(card.title, cardVars).trim(),
        subtitle: renderTemplate(card.subtitle, cardVars).trim(),
      },
      s.uploads,
    );
    if (!png) throw new HttpError(503, 'Image processing is not available.');
    return reply.type('image/png').send(png);
  });

  // Hintergrundbild hochladen (rohe Bytes, Content-Type image/png|jpeg|webp).
  app.post('/api/guilds/:guildId/uploads/background', async (req) => {
    const guildId = guildOf(req);
    if (!Buffer.isBuffer(req.body)) throw new HttpError(415, 'Please send a PNG, JPEG or WebP image.');
    let name: string;
    try {
      name = await s.uploads.saveBackground(req.body);
    } catch (err) {
      throw new HttpError(400, (err as Error).message);
    }
    const inUse = new Set<string>([name]);
    for (const id of bot.cache.guilds.keys()) {
      const img = bot.settings(id).welcome.card.backgroundImage;
      if (img) inUse.add(img);
    }
    inUse.add(bot.settings(guildId).welcome.card.backgroundImage ?? '');
    s.uploads.cleanup(inUse);
    return { name };
  });

  app.get('/api/uploads/:name', async (req, reply) => {
    const { name } = req.params as { name: string };
    const data = await s.uploads.read(name);
    if (!data) throw notFound('Image');
    return reply.type(name.endsWith('.png') ? 'image/png' : 'image/jpeg').header('Cache-Control', 'private, max-age=86400').send(data);
  });

  // Statistik

  app.get('/api/guilds/:guildId/stats', async (req): Promise<DailyStat[]> => {
    const guildId = guildOf(req);
    const days = Math.min(90, Math.max(7, Number((req.query as { days?: string }).days) || 30));
    const rows = new Map(bot.repos.stats.range(guildId, days).map((r) => [r.day, r]));
    const out: DailyStat[] = [];
    let lastCount: number | null = null;
    for (let i = days - 1; i >= 0; i--) {
      const day = new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10);
      const r = rows.get(day);
      if (r?.member_count != null) lastCount = r.member_count;
      out.push({ day, messages: r?.messages ?? 0, joins: r?.joins ?? 0, leaves: r?.leaves ?? 0, memberCount: r?.member_count ?? lastCount });
    }
    return out;
  });

  app.get('/api/security', async (): Promise<SecurityStatus> => {
    const admin = bot.repos.admin.get();
    return {
      twoFactor: !!admin,
      backupCodesLeft: bot.repos.admin.backupCodesLeft(),
      activeSessions: bot.repos.sessions.count(),
      cookieSecure: bot.config.web.cookieSecure,
      trustProxy: bot.config.web.trustProxy !== false,
      dashboardHost: bot.config.web.host,
      passwordChangedAt: admin?.updated_at ?? null,
    };
  });

  // Level

  app.get('/api/guilds/:guildId/leaderboard', async (req) => {
    const guildId = guildOf(req);
    const q = req.query as { page?: string; limit?: string };
    const limit = Math.min(100, Math.max(1, Number(q.limit) || 25));
    const page = Math.max(1, Math.min(10_000, Number(q.page) || 1));
    const summary = bot.repos.levels.summary(guildId);
    return {
      items: leaderboard(bot, guildId, limit, (page - 1) * limit),
      total: summary.ranked,
      page,
      limit,
      summary: { ...summary, avgLevel: Math.round(summary.avgLevel * 10) / 10 },
    };
  });

  app.get('/api/guilds/:guildId/leaderboard/:userId', async (req): Promise<LeaderboardDetail> => {
    const guildId = guildOf(req);
    const userId = userIdOf(req);
    const row = bot.repos.levels.get(guildId, userId);
    if (!row) throw notFound('Member');
    const p = levelFromXp(row.xp);
    const cached = bot.cache.users.get(userId);
    const stored = bot.repos.users.get(userId);
    const cfg = bot.settings(guildId).leveling;
    const rewards = [...cfg.rewards].sort((a, b) => a.level - b.level);
    const avgXp = (cfg.xpMin + cfg.xpMax) / 2;
    const remaining = p.levelXpNeeded - p.levelXp;
    return {
      rank: row.xp > 0 ? bot.repos.levels.rank(guildId, userId) : null,
      userId,
      username: bot.displayName(userId),
      avatarUrl: bot.cdn.web(cached?.avatar ?? stored?.avatar),
      xp: row.xp,
      level: p.level,
      levelXp: p.levelXp,
      levelXpNeeded: p.levelXpNeeded,
      messages: row.messages,
      lastXpAt: row.last_xp_at || null,
      messagesToNextLevel: Math.ceil(remaining / Math.max(1, avgXp)),
      earnedRewards: rewards.filter((r) => r.level <= p.level),
      nextReward: rewards.find((r) => r.level > p.level) ?? null,
      warnings: bot.repos.infractions.activeWarnings(guildId, userId),
    };
  });

  app.put('/api/guilds/:guildId/levels/:userId', async (req) => {
    const guildId = guildOf(req);
    const userId = userIdOf(req);
    const { xp } = z.object({ xp: z.number().int().min(0).max(1_000_000_000) }).parse(req.body);
    bot.repos.levels.setXp(guildId, userId, xp, levelFromXp(xp).level);
    return { ok: true };
  });

  app.delete('/api/guilds/:guildId/levels/:userId', async (req) => {
    const guildId = guildOf(req);
    bot.repos.levels.reset(guildId, userIdOf(req));
    return { ok: true };
  });

  app.delete('/api/guilds/:guildId/levels', async (req) => {
    const guildId = guildOf(req);
    return { ok: true, deleted: bot.repos.levels.reset(guildId) };
  });

  // Räume & Rechte

  const roomOf = (req: FastifyRequest): string => {
    const { roomId: id } = req.params as { roomId: string };
    if (!ROOM_ID_RE.test(id)) throw new HttpError(400, 'Invalid room ID.');
    return id;
  };
  const room = async <T>(fn: () => T | Promise<T>): Promise<T> => {
    if (!bot.user || !bot.connected) throw new HttpError(503, 'The bot is not connected.');
    try {
      return await fn();
    } catch (err) {
      if (err instanceof RoomError) throw new HttpError(400, err.message);
      if (err instanceof MatrixApiError && err.status === 403) throw new HttpError(403, `The bot doesn't have enough rights in this room for that (${err.detail.replace(/\.$/, '')}).`);
      throw err;
    }
  };

  app.get('/api/guilds/:guildId/rooms', async (req): Promise<RoomInfo[]> => room(() => bot.roomAdmin.list([guildOf(req)])));

  // Alle Räume des Bots über alle Spaces
  app.get('/api/rooms', async (): Promise<RoomInfo[]> => room(() => bot.roomAdmin.list([...bot.cache.guilds.keys()])));

  app.get('/api/rooms/:roomId', async (req): Promise<RoomDetail> => room(() => bot.roomAdmin.detail(roomOf(req))));

  app.post('/api/rooms', async (req) => {
    const input = roomCreateSchema.parse(req.body);
    return { id: await room(() => bot.roomAdmin.create(input)) };
  });

  app.post('/api/rooms/join', async (req) => {
    const { room: target } = z.object({ room: z.string().trim().regex(/^(?:![^\s<>"]+|#[^\s:<>"]+:[^\s<>"]+)$/, 'Enter a room ID (!…) or alias (#name:server.tld)') }).parse(req.body);
    return { id: await room(() => bot.roomAdmin.join(target)) };
  });

  app.put('/api/rooms/:roomId/settings', async (req) => {
    const input = roomUpdateSchema.parse(req.body);
    await room(() => bot.roomAdmin.update(roomOf(req), input));
    return { ok: true };
  });

  app.put('/api/rooms/:roomId/power', async (req) => {
    const input = roomPowerSchema.parse(req.body);
    await room(() => bot.roomAdmin.setLevels(roomOf(req), input));
    return { ok: true };
  });

  app.put('/api/rooms/:roomId/power/:userId', async (req) => {
    const { power } = userPowerSchema.parse(req.body);
    await room(() => bot.roomAdmin.setUserPower(roomOf(req), userIdOf(req), power));
    return { ok: true };
  });

  app.post('/api/rooms/:roomId/members', async (req) => {
    const input = z.object({ userId: userIdSchema, action: z.enum(['invite', 'kick', 'ban', 'unban']), reason: z.string().trim().max(512).default('') }).parse(req.body);
    await room(() => bot.roomAdmin.member(roomOf(req), input.userId, input.action, input.reason));
    return { ok: true };
  });

  app.put('/api/rooms/:roomId/settings-from', async (req) => {
    const { guildId } = z.object({ guildId: roomId }).parse(req.body);
    const id = roomOf(req);
    if (!bot.cache.guildsOf(id).includes(guildId)) throw new HttpError(400, 'The room does not belong to this space.');
    bot.setPrimary(id, guildId);
    return { ok: true };
  });

  app.post('/api/rooms/:roomId/leave', async (req) => {
    await room(() => bot.roomAdmin.leave(roomOf(req)));
    return { ok: true };
  });

  app.post('/api/rooms/:roomId/take-admin', async (req) => {
    await room(() => bot.roomAdmin.takeAdmin(roomOf(req)));
    return { ok: true };
  });

  app.put('/api/rooms/:roomId/children/:childId', async (req) => {
    await room(() => bot.roomAdmin.addToSpace(roomOf(req), roomId.parse((req.params as { childId: string }).childId)));
    return { ok: true };
  });

  app.delete('/api/rooms/:roomId/children/:childId', async (req) => {
    await room(() => bot.roomAdmin.removeFromSpace(roomOf(req), roomId.parse((req.params as { childId: string }).childId)));
    return { ok: true };
  });

  // Räume des Homeservers, in denen der Bot nicht ist (Synapse-Admin).
  app.get('/api/server-rooms', async (req): Promise<{ rooms: ServerRoom[]; total: number }> => {
    const { search } = z.object({ search: z.string().trim().max(200).default('') }).parse(req.query);
    return room(() => bot.roomAdmin.serverRooms(search));
  });

  // Tickets

  app.get('/api/guilds/:guildId/tickets', async (req) => {
    const status = (req.query as { status?: string }).status;
    return bot.repos.tickets.list(guildOf(req), status === 'open' || status === 'closed' ? status : undefined);
  });

  app.post('/api/guilds/:guildId/tickets/panel', async (req) => {
    const msg = await friendly(() => s.tickets.publishPanel(guildOf(req)));
    return { ok: true, messageId: msg.id };
  });

  app.post('/api/guilds/:guildId/tickets/:channelId/close', async (req) => {
    const guildId = guildOf(req);
    const { channelId } = req.params as { channelId: string };
    const ticket = bot.repos.tickets.byChannel(channelId);
    if (!ticket || ticket.guildId !== guildId) throw notFound('Ticket');
    const ok = await s.tickets.close(channelId, bot.user?.id ?? '0');
    if (!ok) throw notFound('Ticket');
    return { ok: true };
  });

  // Umfragen

  app.get('/api/guilds/:guildId/polls', async (req) => bot.repos.polls.list(guildOf(req)));

  app.post('/api/guilds/:guildId/polls', async (req) => {
    const guildId = guildOf(req);
    const input = pollInputSchema.parse(req.body);
    assertRoom(input.channelId);
    return s.polls.create(
      guildId,
      input.channelId,
      input.question,
      input.options,
      bot.user?.id ?? '0',
      input.durationMinutes ? input.durationMinutes * 60_000 : null,
    );
  });

  app.post('/api/guilds/:guildId/polls/:id/end', async (req) => {
    const guildId = guildOf(req);
    const poll = bot.repos.polls.get(idOf(req));
    if (!poll || poll.guildId !== guildId) throw notFound('Poll');
    if (poll.ended) throw new HttpError(400, 'The poll has already ended.');
    return { results: await s.polls.end(poll) };
  });

  app.delete('/api/guilds/:guildId/polls/:id', async (req) => {
    const guildId = guildOf(req);
    const poll = bot.repos.polls.get(idOf(req));
    if (!poll || poll.guildId !== guildId) throw notFound('Poll');
    if (poll.messageId) await bot.rest.deleteMessage(poll.channelId, poll.messageId).catch(() => undefined);
    bot.repos.polls.delete(guildId, poll.id);
    return { ok: true };
  });

  // Gewinnspiele

  app.get('/api/guilds/:guildId/giveaways', async (req) => bot.repos.giveaways.list(guildOf(req)));

  app.post('/api/guilds/:guildId/giveaways', async (req) => {
    const guildId = guildOf(req);
    const input = giveawayInputSchema.parse(req.body);
    assertRoom(input.channelId);
    if (input.requiredRoomId) assertRoom(input.requiredRoomId);
    return s.giveaways.start({
      guildId,
      channelId: input.channelId,
      prize: input.prize,
      description: input.description,
      winnerCount: input.winnerCount,
      requiredRoomId: input.requiredRoomId,
      hostId: bot.user?.id ?? '0',
      endsAt: Date.now() + input.durationMinutes * 60_000,
    });
  });

  app.post('/api/guilds/:guildId/giveaways/:id/end', async (req) => {
    const guildId = guildOf(req);
    const g = bot.repos.giveaways.get(idOf(req));
    if (!g || g.guildId !== guildId) throw notFound('Giveaway');
    if (g.ended) throw new HttpError(400, 'Already ended.');
    return { winners: await s.giveaways.end(g) };
  });

  app.post('/api/guilds/:guildId/giveaways/:id/reroll', async (req) => {
    const guildId = guildOf(req);
    const g = bot.repos.giveaways.get(idOf(req));
    if (!g || g.guildId !== guildId) throw notFound('Giveaway');
    if (!g.ended) throw new HttpError(400, 'The giveaway is still running.');
    return { winners: await s.giveaways.reroll(g, 1) };
  });

  app.delete('/api/guilds/:guildId/giveaways/:id', async (req) => {
    const guildId = guildOf(req);
    const g = bot.repos.giveaways.get(idOf(req));
    if (!g || g.guildId !== guildId) throw notFound('Giveaway');
    if (g.messageId && !g.ended) await bot.rest.deleteMessage(g.channelId, g.messageId).catch(() => undefined);
    bot.repos.giveaways.delete(guildId, g.id);
    return { ok: true };
  });

  // Erinnerungen

  app.get('/api/guilds/:guildId/reminders', async (req) => bot.repos.reminders.list(guildOf(req)));

  app.delete('/api/guilds/:guildId/reminders/:id', async (req) => {
    const ok = bot.repos.reminders.delete(idOf(req), guildOf(req));
    if (!ok) throw notFound('Reminder');
    return { ok: true };
  });

  // Eigene Befehle

  const checkCommandNames = (guildId: string, names: string[], exceptId?: number) => {
    const before = exceptId ? bot.repos.customCommands.get(guildId, exceptId) : undefined;
    for (const n of names.map((x) => x.toLowerCase())) {
      if (bot.commands.has(n) && n !== before?.name && !before?.aliases.includes(n)) throw new HttpError(409, `“${n}” is already a built-in command.`);
      const other = bot.repos.customCommands.find(guildId, n);
      if (other && other.id !== exceptId) throw new HttpError(409, `“${n}” is already used by “${other.name}”.`);
    }
  };

  app.get('/api/guilds/:guildId/commands', async (req) => bot.repos.customCommands.list(guildOf(req)));

  app.get('/api/guilds/:guildId/builtin-commands', async () =>
    [...new Set(bot.commands.values())].map((c) => ({
      name: c.name,
      aliases: c.aliases ?? [],
      description: c.description,
      usage: c.usage ?? '',
      category: c.category,
      permission: c.permission,
      module: c.module ?? null,
    })),
  );

  app.post('/api/guilds/:guildId/commands', async (req) => {
    const guildId = guildOf(req);
    const input = customCommandInputSchema.parse(req.body);
    checkCommandNames(guildId, [input.name, ...input.aliases]);
    return bot.repos.customCommands.create(guildId, input);
  });

  app.put('/api/guilds/:guildId/commands/:id', async (req) => {
    const guildId = guildOf(req);
    const id = idOf(req);
    if (!bot.repos.customCommands.get(guildId, id)) throw notFound('Command');
    const input = customCommandInputSchema.parse(req.body);
    checkCommandNames(guildId, [input.name, ...input.aliases], id);
    return bot.repos.customCommands.update(guildId, id, input);
  });

  app.delete('/api/guilds/:guildId/commands/:id', async (req) => {
    if (!bot.repos.customCommands.delete(guildOf(req), idOf(req))) throw notFound('Command');
    return { ok: true };
  });

  // Nachrichten

  app.get('/api/guilds/:guildId/messages/presets', async (req): Promise<MessagePreset[]> => bot.repos.messages.listPresets(guildOf(req)));

  const checkPresetName = (guildId: string, name: string, exceptId?: number) => {
    const other = bot.repos.messages.presetByName(guildId, name);
    if (other && other.id !== exceptId) throw new HttpError(409, `A template “${other.name}” already exists.`);
  };

  app.post('/api/guilds/:guildId/messages/presets', async (req): Promise<MessagePreset> => {
    const guildId = guildOf(req);
    const input = messagePresetInputSchema.parse(req.body);
    if (bot.repos.messages.countPresets(guildId) >= MessagesRepo.MAX_PRESETS) throw new HttpError(400, `At most ${MessagesRepo.MAX_PRESETS} templates per space.`);
    checkPresetName(guildId, input.name);
    return bot.repos.messages.createPreset(guildId, input);
  });

  app.put('/api/guilds/:guildId/messages/presets/:id', async (req): Promise<MessagePreset> => {
    const guildId = guildOf(req);
    const id = idOf(req);
    if (!bot.repos.messages.getPreset(guildId, id)) throw notFound('Template');
    const input = messagePresetInputSchema.parse(req.body);
    checkPresetName(guildId, input.name, id);
    return bot.repos.messages.updatePreset(guildId, id, input)!;
  });

  app.delete('/api/guilds/:guildId/messages/presets/:id', async (req) => {
    if (!bot.repos.messages.deletePreset(guildOf(req), idOf(req))) throw notFound('Template');
    return { ok: true };
  });

  app.get('/api/guilds/:guildId/messages/sent', async (req): Promise<SentMessage[]> => bot.repos.messages.listSent(guildOf(req)));

  app.post('/api/guilds/:guildId/messages/send', async (req): Promise<SentMessage> => {
    const guildId = guildOf(req);
    const input = messageSendSchema.parse(req.body);
    assertRoom(input.channelId);
    if (!bot.user) throw new HttpError(503, 'The bot is not connected.');
    const vars = spaceVars(bot, guildId, input.channelId);
    const body = buildMessage(input.message, vars);
    if (!body) throw new HttpError(400, 'The message is empty.');
    if (!input.messageId) {
      const sent = await friendly(() => sendRoomMessage(bot, input.channelId, body));
      return bot.repos.messages.saveSent(guildId, input.channelId, sent.messageId, input.message, sent.imageEventId);
    }
    const { messageId } = input;
    const existing = await bot.rest.getMessage(input.channelId, messageId).catch(() => null);
    if (!existing) throw new HttpError(404, 'Message not found. Are the room and message link correct?');
    if (existing.author.id !== bot.user.id) throw new HttpError(400, "This message wasn't sent by the bot and can't be edited.");
    const stored = bot.repos.messages.sentByMessage(guildId, messageId);
    const image = stored && buildMessage(stored.message, vars)?.image;
    const imageEventId = await friendly(() => editRoomMessage(bot, input.channelId, messageId, body, { image, imageEventId: bot.repos.messages.imageEvent(messageId) }));
    return bot.repos.messages.saveSent(guildId, input.channelId, messageId, input.message, imageEventId);
  });

  // Lädt eine vorhandene Nachricht ins Editor-Format (der gespeicherte Stand geht vor, damit Platzhalter erhalten bleiben).
  app.post('/api/guilds/:guildId/messages/fetch', async (req): Promise<FetchedMessage> => {
    const guildId = guildOf(req);
    const { channelId, messageId } = z.object({ channelId: roomId, messageId: eventId }).parse(req.body);
    assertRoom(channelId);
    const msg = await bot.rest.getMessage(channelId, messageId).catch(() => null);
    if (!msg || (msg.channel_id && msg.channel_id !== channelId)) throw new HttpError(404, 'Message not found. Are the room and message link correct?');
    const editable = !!bot.user && msg.author.id === bot.user.id;
    const stored = editable ? bot.repos.messages.sentByMessage(guildId, messageId) : undefined;
    return { channelId, messageId, editable, message: stored?.message ?? fromMessage(msg) };
  });

  app.delete('/api/guilds/:guildId/messages/sent/:id', async (req) => {
    const guildId = guildOf(req);
    const sent = bot.repos.messages.getSent(guildId, idOf(req));
    if (!sent) throw notFound('Entry');
    if ((req.query as { keepMessage?: string }).keepMessage !== '1') {
      const image = bot.repos.messages.imageEvent(sent.messageId);
      for (const id of [sent.messageId, ...(image ? [image] : [])]) await bot.rest.deleteMessage(sent.channelId, id).catch(() => undefined);
    }
    bot.repos.messages.deleteSent(guildId, sent.id);
    return { ok: true };
  });

  // Moderation

  app.get('/api/guilds/:guildId/infractions', async (req) => {
    const guildId = guildOf(req);
    const q = req.query as { page?: string; userId?: string };
    const page = Math.max(1, Number(q.page) || 1);
    const userId = q.userId && USER_ID_RE.test(q.userId) ? q.userId : undefined;
    const { items, total } = bot.repos.infractions.list(guildId, 50, (page - 1) * 50, userId);
    return {
      items: items.map((i) => ({ ...i, username: bot.displayName(i.userId), moderatorName: i.moderatorId === bot.user?.id ? 'Auto-Mod' : bot.displayName(i.moderatorId) })),
      total,
      page,
    };
  });

  app.post('/api/guilds/:guildId/infractions/:id/deactivate', async (req) => {
    if (!bot.repos.infractions.deactivate(guildOf(req), idOf(req))) throw notFound('Entry');
    return { ok: true };
  });

  app.delete('/api/guilds/:guildId/infractions/:id', async (req) => {
    if (!bot.repos.infractions.delete(guildOf(req), idOf(req))) throw notFound('Entry');
    return { ok: true };
  });

  app.post('/api/guilds/:guildId/moderation/action', async (req) => {
    const guildId = guildOf(req);
    const input = z
      .object({
        userId: userIdSchema,
        action: z.enum(['warn', 'mute', 'kick', 'ban', 'unmute', 'unban']),
        reason: z.string().max(512),
        durationMinutes: z.number().int().min(0).max(5_256_000).optional(),
      })
      .parse(req.body);
    const moderatorId = bot.user?.id ?? '0';
    const reason = input.reason ? `${input.reason} (Dashboard)` : 'Via the dashboard';
    if (input.action === 'unmute') {
      await friendly(() => s.moderation.unmute(guildId, input.userId, moderatorId, reason));
      return { ok: true };
    }
    if (input.action === 'unban') {
      await friendly(() => s.moderation.unban(guildId, input.userId, moderatorId, reason));
      return { ok: true };
    }
    const res = await s.moderation.punish({
      guildId,
      userId: input.userId,
      moderatorId,
      action: input.action,
      reason,
      durationMs: input.durationMinutes ? input.durationMinutes * 60_000 : undefined,
    });
    if (!res.ok) throw new HttpError(400, res.error ?? 'Action failed.');
    s.inactivity.refresh(guildId);
    return { ok: true };
  });

  // Inaktivität

  app.get('/api/guilds/:guildId/inactivity', async (req): Promise<InactivityStatus> => {
    const guildId = guildOf(req);
    if (!bot.connected) throw new HttpError(503, 'The bot is not connected.');
    return s.inactivity.status(guildId);
  });

  app.post('/api/guilds/:guildId/inactivity/check', async (req): Promise<InactivityStatus> => {
    const guildId = guildOf(req);
    if (!bot.connected) throw new HttpError(503, 'The bot is not connected.');
    if (!s.inactivity.start(guildId, false)) throw new HttpError(409, 'A check is already running.');
    return s.inactivity.status(guildId);
  });

  // Bild-Scanner (global)

  app.get('/api/guard', async (): Promise<GuardStatus> => s.guard.status());

  // Flag-Tags, die das geladene Modell nicht kennt (Tippfehler-Hinweis).
  app.post('/api/guard/check-tags', async (req) => {
    const { tags } = z.object({ tags: z.array(z.string().max(100)).max(50) }).parse(req.body);
    return { unknown: s.guard.unknownTags(tags) };
  });

  app.put('/api/guard/config', async (req): Promise<GuardStatus> => {
    const cfg = guardGlobalSchema.parse(req.body);
    if (cfg.dmGuildId && !bot.cache.guilds.has(cfg.dmGuildId)) throw new HttpError(400, 'The bot is not in this space.');
    await s.guard.saveConfig(cfg);
    return s.guard.status();
  });

  app.post('/api/guard/alert/test', async (): Promise<GuardStatus> => {
    await friendly(() => s.guard.testAlert());
    return s.guard.status();
  });

  app.post('/api/guard/model/restart', async (req): Promise<GuardStatus> => {
    const { redownload } = z.object({ redownload: z.boolean().default(false) }).parse(req.body ?? {});
    if (!s.guard.status().activeGuilds) throw new HttpError(400, 'The image scanner is not active in any space.');
    s.guard.restartTagger(redownload);
    return s.guard.status();
  });

  app.get('/api/guard/hashes', async (req): Promise<GuardHashPage> => {
    const q = z
      .object({
        search: z.string().trim().toLowerCase().regex(/^[a-f0-9]{0,64}$/, 'Only hex characters (0–9, a–f)').default(''),
        offset: z.coerce.number().int().min(0).default(0),
      })
      .parse(req.query);
    return bot.repos.guardHashes.list(50, q.offset, q.search);
  });

  app.post('/api/guard/hashes/import', async (req) => {
    const { text } = guardHashImportSchema.parse(req.body);
    const res = s.guard.importHashes(text);
    if (!res.found) throw new HttpError(400, 'No SHA-256 hashes found.');
    return res;
  });

  app.delete('/api/guard/hashes/:hash', async (req) => {
    const { hash } = req.params as { hash: string };
    if (!/^[a-f0-9]{64}$/.test(hash)) throw new HttpError(400, 'Invalid hash.');
    if (!s.guard.removeHash(hash)) throw notFound('Hash');
    return { ok: true };
  });

  app.delete('/api/guard/hashes', async () => ({ removed: s.guard.clearHashes() }));

  // Policy-Listen (global)

  const needConnected = () => {
    if (!bot.connected) throw new HttpError(503, 'The bot is not connected.');
  };

  app.get('/api/policy', async (): Promise<PolicyStatus> => s.policy.status());

  app.put('/api/policy/config', async (req): Promise<PolicyStatus> => {
    s.policy.saveConfig(policyGlobalSchema.parse(req.body));
    return s.policy.status();
  });

  app.post('/api/policy/own', async (req): Promise<PolicyStatus> => {
    needConnected();
    const input = policyCreateSchema.parse(req.body);
    await friendly(() => s.policy.createOwn(input));
    return s.policy.status();
  });

  app.post('/api/policy/own/forget', async (): Promise<PolicyStatus> => {
    s.policy.forgetOwn();
    return s.policy.status();
  });

  app.get('/api/policy/rules', async (req): Promise<PolicyRuleInfo[]> => {
    const { list } = z.object({ list: roomId }).parse(req.query);
    if (!s.policy.listIds().includes(list)) throw notFound('Policy list');
    return s.policy.rules(list);
  });

  app.post('/api/policy/rules', async (req): Promise<PolicyStatus> => {
    needConnected();
    const input = policyRuleInputSchema.parse(req.body);
    await friendly(() => s.policy.addRule(input));
    return s.policy.status();
  });

  app.post('/api/policy/rules/remove', async (req): Promise<PolicyStatus> => {
    needConnected();
    const { type, stateKey } = policyRuleRemoveSchema.parse(req.body);
    const removed = await friendly(() => s.policy.removeRule(type, stateKey));
    if (!removed) throw notFound('Rule');
    return s.policy.status();
  });

  app.post('/api/policy/watch', async (req): Promise<PolicyStatus> => {
    needConnected();
    const { room } = policyWatchSchema.parse(req.body);
    await friendly(() => s.policy.watch(room));
    return s.policy.status();
  });

  app.delete('/api/policy/watch/:roomId', async (req): Promise<PolicyStatus> => {
    await friendly(() => s.policy.unwatch(roomOf(req)));
    return s.policy.status();
  });

  app.post('/api/policy/sync', async (): Promise<PolicyStatus> => {
    needConnected();
    await s.policy.syncNow();
    return s.policy.status();
  });

  app.post('/api/policy/takedown/preview', async (req) => {
    needConnected();
    const { target } = takedownInputSchema.parse(req.body);
    return friendly(() => s.policy.describeTarget(target));
  });

  app.post('/api/policy/takedown', async (req): Promise<PolicyStatus> => {
    needConnected();
    const { target, reason } = takedownInputSchema.parse(req.body);
    await friendly(() => s.policy.takedown(target, reason, 'dashboard'));
    return s.policy.status();
  });

  app.post('/api/policy/takedown/:id/undo', async (req): Promise<PolicyStatus> => {
    needConnected();
    const { id } = req.params as { id: string };
    await friendly(() => s.policy.untakedown(id));
    return s.policy.status();
  });

  app.post('/api/policy/whitelist', async (req): Promise<{ status: PolicyStatus; released: WhitelistRelease }> => {
    needConnected();
    const { entity, note } = whitelistInputSchema.parse(req.body);
    const { released } = await friendly(() => s.policy.addWhitelist(entity, note, 'dashboard'));
    return { status: s.policy.status(), released };
  });

  app.post('/api/policy/whitelist/remove', async (req): Promise<PolicyStatus> => {
    const { entity } = whitelistRemoveSchema.parse(req.body);
    await friendly(() => s.policy.removeWhitelist(entity));
    return s.policy.status();
  });

  app.get('/api/guilds/:guildId/policy', async (req): Promise<PolicyGuildStatus> => {
    const guildId = guildOf(req);
    needConnected();
    return s.policy.guildStatus(guildId);
  });

  app.post('/api/guilds/:guildId/moderation/redact', async (req): Promise<RedactResult> => {
    const guildId = guildOf(req);
    needConnected();
    const input = z
      .object({ userId: userIdSchema, limitPerRoom: z.number().int().min(0).max(5000).default(0), channelId: roomId.nullable().default(null) })
      .parse(req.body);
    if (input.userId === bot.user?.id) throw new HttpError(400, 'The bot cannot delete its own messages this way.');
    if (input.channelId && !bot.cache.roomsOf(guildId).includes(input.channelId)) throw new HttpError(400, 'This room does not belong to this space.');
    const r = await s.policy.redactUser(guildId, input.userId, {
      limitPerRoom: input.limitPerRoom || undefined,
      roomId: input.channelId ?? undefined,
      reason: 'Deleted via the dashboard',
    });
    await s.moderation.logRedact(guildId, input.userId, bot.user?.id ?? '0', r);
    return r;
  });
}
