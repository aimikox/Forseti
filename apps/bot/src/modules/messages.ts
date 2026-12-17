import { emptyRoomMessage, MAX_MESSAGE, type RoomMessage } from '@forseti/shared';
import type { Bot } from '../core/bot.js';
import { imageUrl, renderText, type TemplateVars } from '../core/format.js';
import type { BotModule } from '../core/types.js';
import type { ApiMessage, CreateMessageBody, MatrixId } from '../matrix/types.js';

// Messages from the dashboard: formatted text and an image that are sent to a room and can be edited
// later. The image is its own event, because Matrix has no message with both
// that all clients display. Templates and history are stored in the database (MessagesRepo).

export function spaceVars(bot: Bot, guildId: string, channelId: string): TemplateVars {
  const guild = bot.cache.guilds.get(guildId);
  return {
    server: guild?.name ?? '',
    'server.id': guildId,
    'server.icon': bot.cdn.guildIcon(guildId, guild?.icon) ?? '',
    memberCount: guild?.memberCount ?? '',
    channel: `<#${channelId}>`,
  };
}

// Builds the message body. null = nothing to send.
export function buildMessage(msg: RoomMessage, vars: TemplateVars): CreateMessageBody | null {
  const content = renderText(msg.text, vars).trim().slice(0, MAX_MESSAGE);
  const image = imageUrl(msg.imageUrl, vars);
  if (!content && !image) return null;
  return {
    content: content || undefined,
    image,
    msgtype: msg.notice ? 'm.notice' : 'm.text',
    allowed_mentions: { parse: msg.mentions ? ['users', 'room'] : [] },
  };
}

export function fromMessage(m: ApiMessage): RoomMessage {
  const image = m.attachments?.find((a) => !a.file && a.content_type?.startsWith('image/'));
  return { ...emptyRoomMessage(), text: m.content, imageUrl: image?.url ?? '' };
}

export async function sendRoomMessage(
  bot: Bot,
  roomId: MatrixId,
  body: CreateMessageBody,
): Promise<{ messageId: MatrixId; imageEventId: MatrixId | null }> {
  if (body.image) await bot.rest.loadImage(body.image); // Report errors before the text is already in the room
  const sent = await bot.rest.sendMessage(roomId, body);
  return { messageId: sent.id, imageEventId: sent.companion_ids?.[0] ?? null };
}

// Edits a sent message together with its image: depending on the case the image is replaced, deleted or sent
// again. `before` is the previous state (if known), so an unchanged image stays in place.
export async function editRoomMessage(
  bot: Bot,
  roomId: MatrixId,
  messageId: MatrixId,
  body: CreateMessageBody,
  before: { image: string | undefined; imageEventId: MatrixId | null },
): Promise<MatrixId | null> {
  if (body.image) await bot.rest.loadImage(body.image);
  const { image, ...text } = body;
  if (!text.content) {
    await bot.rest.editMessage(roomId, messageId, { image });
    if (before.imageEventId) await bot.rest.deleteMessage(roomId, before.imageEventId).catch(() => undefined);
    return null;
  }
  await bot.rest.editMessage(roomId, messageId, text);
  if (!image) {
    if (before.imageEventId) await bot.rest.deleteMessage(roomId, before.imageEventId).catch(() => undefined);
    return null;
  }
  if (!before.imageEventId) return (await bot.rest.sendMessage(roomId, { image })).id;
  if (image !== before.image) await bot.rest.editMessage(roomId, before.imageEventId, { image });
  return before.imageEventId;
}

export function createMessagesModule(bot: Bot): BotModule {
  return {
    name: 'messages',
    async onMessageDelete(e) {
      bot.repos.messages.forgetMessage(e.id);
    },
  };
}
