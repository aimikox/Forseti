import { type GuildSummary, ROOM_ID_RE, USER_ID_RE } from '@forseti/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Bot } from '../../core/bot.js';
import { RoomError } from '../../core/roomadmin.js';
import { MatrixApiError } from '../../matrix/rest.js';
import type { GiveawayService } from '../../modules/giveaways.js';
import type { GuardService } from '../../modules/guard/index.js';
import type { InactivityService } from '../../modules/inactivity.js';
import type { ModerationService } from '../../modules/moderation.js';
import type { PolicyService } from '../../modules/policy/index.js';
import type { PollService } from '../../modules/polls.js';
import type { TicketService } from '../../modules/tickets.js';
import type { UploadStore } from '../../modules/welcomecard.js';
import { HttpError } from '../errors.js';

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

// Was alle Routen brauchen: App, Bot, Dienste und die Helfer zum Prüfen von Parametern
export function createRouteContext(app: FastifyInstance, bot: Bot, s: Services) {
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
    return {
      id: g.id,
      name: g.name,
      isSpace: g.isSpace,
      warnings: bot.permissionWarnings(guildId),
      iconUrl: bot.cdn.web(g.icon),
      memberCount: g.memberCount,
    };
  };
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
      if (err instanceof MatrixApiError && err.status === 403)
        throw new HttpError(403, `The bot doesn't have enough rights in this room for that (${err.detail.replace(/\.$/, '')}).`);
      throw err;
    }
  };
  const needConnected = () => {
    if (!bot.connected) throw new HttpError(503, 'The bot is not connected.');
  };

  return { app, bot, s, guildOf, idOf, notFound, userIdOf, assertRoom, friendly, summary, roomOf, room, needConnected };
}

export type RouteContext = ReturnType<typeof createRouteContext>;
