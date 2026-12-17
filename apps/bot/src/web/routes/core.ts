import {
  type BotStatus,
  botProfileSchema,
  type ChannelInfo,
  type DailyStat,
  type GuildMeta,
  type GuildOverview,
  type GuildSettings,
  type GuildSummary,
  guildSettingsSchema,
  type HomeOverview,
  isGlobalSection,
  type LeaderboardDetail,
  levelFromXp,
  normalizeTag,
  type SecurityStatus,
  type SettingsSection,
  settingsSections,
  welcomeCardSchema,
} from '@forseti/shared';
import { z } from 'zod';
import { MAX_IMAGE_PIXELS, probeImage } from '../../core/canvas.js';
import { renderTemplate } from '../../core/format.js';
import type { ApiChannel } from '../../matrix/types.js';
import { leaderboard } from '../../modules/leveling.js';
import { buildWelcomeMessage, userVars } from '../../modules/welcome.js';
import { renderWelcomeCard } from '../../modules/welcomecard.js';
import { HttpError } from '../errors.js';
import type { RouteContext } from './context.js';

const MEDIA_MAX_BYTES = 8 * 1024 * 1024;

// Status, Spaces, Medien, Einstellungen, Homeserver-Übersicht, Bot-Profil, Willkommenskarte, Statistik und Level
export function registerCoreRoutes({ app, bot, s, guildOf, notFound, userIdOf, summary }: RouteContext): void {
  // Status & Spaces

  app.get(
    '/api/status',
    async (): Promise<BotStatus> => ({
      connected: bot.connected,
      user: bot.user
        ? {
            id: bot.user.id,
            username: bot.user.global_name ?? bot.user.username,
            displayName: bot.user.global_name ?? null,
            avatarUrl: bot.cdn.web(bot.user.avatar),
          }
        : null,
      guildCount: bot.cache.guilds.size,
      uptimeSeconds: Math.floor((Date.now() - bot.startedAt) / 1000),
      instance: bot.http.baseUrl || bot.config.matrix.homeserverUrl,
      version: bot.config.version,
      inviteUrl: bot.inviteUrl(),
      encryption: bot.cryptoStatus(),
    }),
  );

  app.get(
    '/api/guilds',
    async (): Promise<GuildSummary[]> => [...bot.cache.guilds.keys()].map(summary).sort((a, b) => a.name.localeCompare(b.name)),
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
        channels.push({
          id: c.id,
          name: c.name ?? c.id,
          type: c.type,
          spaceId: space?.id ?? null,
          spaceName: space?.name ?? null,
          parentId: c.parent_id ?? null,
          position: channels.length,
        });
      }
    };
    add(g.isSpace ? g : null, g.channels.values());
    const others = [...bot.cache.guilds.values()]
      .filter((o) => o.id !== g.id)
      .sort((a, b) => Number(b.isSpace) - Number(a.isSpace) || a.name.localeCompare(b.name));
    for (const o of others) add(o.isSpace ? o : null, o.channels.values());
    const direct = bot.rest.directRoomIds();
    const rest = [...bot.rooms.rooms.values()].filter((r) => !r.isSpace && !r.direct && !direct.has(r.id));
    add(
      null,
      rest.map((r) => ({ id: r.id, type: 0, name: bot.rooms.name(r.id) })),
    );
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
    return reply
      .type(name.endsWith('.png') ? 'image/png' : 'image/jpeg')
      .header('Cache-Control', 'private, max-age=86400')
      .send(data);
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
      out.push({
        day,
        messages: r?.messages ?? 0,
        joins: r?.joins ?? 0,
        leaves: r?.leaves ?? 0,
        memberCount: r?.member_count ?? lastCount,
      });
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
}
