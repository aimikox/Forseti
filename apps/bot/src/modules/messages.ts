import { emptyRoomMessage, MAX_MESSAGE, type RoomMessage } from '@forseti/shared';
import type { Bot } from '../core/bot.js';
import { imageUrl, renderText, type TemplateVars } from '../core/format.js';
import type { BotModule } from '../core/types.js';
import type { ApiMessage, CreateMessageBody, MatrixId } from '../matrix/types.js';

// Nachrichten aus dem Dashboard: formatierter Text und ein Bild, die in einen Raum gesendet und später
// bearbeitet werden können. Das Bild ist ein eigenes Event, denn Matrix kennt keine Nachricht mit beidem,
// die alle Clients anzeigen. Vorlagen und Verlauf liegen in der Datenbank (MessagesRepo).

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

// Baut den Nachrichten-Body. null = nichts zu senden.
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
  if (body.image) await bot.rest.loadImage(body.image); // Fehler melden, bevor der Text schon im Raum steht
  const sent = await bot.rest.sendMessage(roomId, body);
  return { messageId: sent.id, imageEventId: sent.companion_ids?.[0] ?? null };
}

// Bearbeitet eine gesendete Nachricht samt ihrem Bild: Das Bild wird je nachdem ersetzt, gelöscht oder neu
// gesendet. `before` ist der bisherige Stand (falls bekannt), damit ein unverändertes Bild stehen bleibt.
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
