import {
  type GuardHashPage,
  type GuardStatus,
  guardGlobalSchema,
  guardHashImportSchema,
  type InactivityStatus,
  type PolicyGuildStatus,
  type PolicyRuleInfo,
  type PolicyStatus,
  policyCreateSchema,
  policyGlobalSchema,
  policyRuleInputSchema,
  policyRuleRemoveSchema,
  policyWatchSchema,
  type RedactResult,
  roomId,
  takedownInputSchema,
  USER_ID_RE,
  userId as userIdSchema,
  type WhitelistRelease,
  whitelistInputSchema,
  whitelistRemoveSchema,
} from '@forseti/shared';
import { z } from 'zod';
import { redactUser } from '../../modules/policy/index.js';
import { HttpError } from '../errors.js';
import type { RouteContext } from './context.js';

// Moderation, Inaktivität, Bild-Scanner und Policy-Listen
export function registerModerationRoutes({ app, bot, s, guildOf, idOf, notFound, friendly, roomOf, needConnected }: RouteContext): void {
  // Moderation

  app.get('/api/guilds/:guildId/infractions', async (req) => {
    const guildId = guildOf(req);
    const q = req.query as { page?: string; userId?: string };
    const page = Math.max(1, Number(q.page) || 1);
    const userId = q.userId && USER_ID_RE.test(q.userId) ? q.userId : undefined;
    const { items, total } = bot.repos.infractions.list(guildId, 50, (page - 1) * 50, userId);
    return {
      items: items.map((i) => ({
        ...i,
        username: bot.displayName(i.userId),
        moderatorName: i.moderatorId === bot.user?.id ? 'Auto-Mod' : bot.displayName(i.moderatorId),
      })),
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
        search: z
          .string()
          .trim()
          .toLowerCase()
          .regex(/^[a-f0-9]{0,64}$/, 'Only hex characters (0–9, a–f)')
          .default(''),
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
    return friendly(() => s.policy.takedowns.describe(target));
  });

  app.post('/api/policy/takedown', async (req): Promise<PolicyStatus> => {
    needConnected();
    const { target, reason } = takedownInputSchema.parse(req.body);
    await friendly(() => s.policy.takedowns.create(target, reason, 'dashboard'));
    return s.policy.status();
  });

  app.post('/api/policy/takedown/:id/undo', async (req): Promise<PolicyStatus> => {
    needConnected();
    const { id } = req.params as { id: string };
    await friendly(() => s.policy.takedowns.lift(id));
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
      .object({
        userId: userIdSchema,
        limitPerRoom: z.number().int().min(0).max(5000).default(0),
        channelId: roomId.nullable().default(null),
      })
      .parse(req.body);
    if (input.userId === bot.user?.id) throw new HttpError(400, 'The bot cannot delete its own messages this way.');
    if (input.channelId && !bot.cache.roomsOf(guildId).includes(input.channelId))
      throw new HttpError(400, 'This room does not belong to this space.');
    const r = await redactUser(bot, guildId, input.userId, {
      limitPerRoom: input.limitPerRoom || undefined,
      roomId: input.channelId ?? undefined,
      reason: 'Deleted via the dashboard',
    });
    await s.moderation.logRedact(guildId, input.userId, bot.user?.id ?? '0', r);
    return r;
  });
}
