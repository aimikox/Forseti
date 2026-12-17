import {
  type RoomDetail,
  type RoomInfo,
  roomCreateSchema,
  roomId,
  roomPowerSchema,
  roomUpdateSchema,
  type ServerRoom,
  userId as userIdSchema,
  userPowerSchema,
} from '@forseti/shared';
import { z } from 'zod';
import { HttpError } from '../errors.js';
import type { RouteContext } from './context.js';

// Räume und Rechte
export function registerRoomsRoutes({ app, bot, guildOf, userIdOf, roomOf, room }: RouteContext): void {
  // Räume & Rechte

  app.get('/api/guilds/:guildId/rooms', async (req): Promise<RoomInfo[]> => room(() => bot.roomAdmin.list([guildOf(req)])));

  // Alle Räume des Bots über alle Spaces
  app.get('/api/rooms', async (): Promise<RoomInfo[]> => room(() => bot.roomAdmin.list([...bot.cache.guilds.keys()])));

  app.get('/api/rooms/:roomId', async (req): Promise<RoomDetail> => room(() => bot.roomAdmin.detail(roomOf(req))));

  app.post('/api/rooms', async (req) => {
    const input = roomCreateSchema.parse(req.body);
    return { id: await room(() => bot.roomAdmin.create(input)) };
  });

  app.post('/api/rooms/join', async (req) => {
    const { room: target } = z
      .object({
        room: z
          .string()
          .trim()
          .regex(/^(?:![^\s<>"]+|#[^\s:<>"]+:[^\s<>"]+)$/, 'Enter a room ID (!…) or alias (#name:server.tld)'),
      })
      .parse(req.body);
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
    const input = z
      .object({ userId: userIdSchema, action: z.enum(['invite', 'kick', 'ban', 'unban']), reason: z.string().trim().max(512).default('') })
      .parse(req.body);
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
}
