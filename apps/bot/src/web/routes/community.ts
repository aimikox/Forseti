import {
  customCommandInputSchema,
  eventId,
  type FetchedMessage,
  giveawayInputSchema,
  type MessagePreset,
  messagePresetInputSchema,
  messageSendSchema,
  pollInputSchema,
  roomId,
  type SentMessage,
} from '@forseti/shared';
import { z } from 'zod';
import { MessagesRepo } from '../../db/repos.js';
import { buildMessage, editRoomMessage, fromMessage, sendRoomMessage, spaceVars } from '../../modules/messages.js';
import { HttpError } from '../errors.js';
import type { RouteContext } from './context.js';

// Tickets, Umfragen, Gewinnspiele, Erinnerungen, eigene Befehle und Nachrichten
export function registerCommunityRoutes({ app, bot, s, guildOf, idOf, notFound, assertRoom, friendly }: RouteContext): void {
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
      if (bot.commands.has(n) && n !== before?.name && !before?.aliases.includes(n))
        throw new HttpError(409, `“${n}” is already a built-in command.`);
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
    if (bot.repos.messages.countPresets(guildId) >= MessagesRepo.MAX_PRESETS)
      throw new HttpError(400, `At most ${MessagesRepo.MAX_PRESETS} templates per space.`);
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
    const imageEventId = await friendly(() =>
      editRoomMessage(bot, input.channelId, messageId, body, { image, imageEventId: bot.repos.messages.imageEvent(messageId) }),
    );
    return bot.repos.messages.saveSent(guildId, input.channelId, messageId, input.message, imageEventId);
  });

  // Lädt eine vorhandene Nachricht ins Editor-Format (der gespeicherte Stand geht vor, damit Platzhalter erhalten bleiben).
  app.post('/api/guilds/:guildId/messages/fetch', async (req): Promise<FetchedMessage> => {
    const guildId = guildOf(req);
    const { channelId, messageId } = z.object({ channelId: roomId, messageId: eventId }).parse(req.body);
    assertRoom(channelId);
    const msg = await bot.rest.getMessage(channelId, messageId).catch(() => null);
    if (!msg || (msg.channel_id && msg.channel_id !== channelId))
      throw new HttpError(404, 'Message not found. Are the room and message link correct?');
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
}
