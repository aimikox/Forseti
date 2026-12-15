import type { Bot } from '../core/bot.js';
import { COLORS, countReaction, emojiMatches, truncate } from '../core/format.js';
import type { BotModule } from '../core/types.js';
import type { MessageBox, ApiMessage, ReactionEvent } from '../matrix/types.js';
import { createLogger } from '../logger.js';

const log = createLogger('starboard');

const IMAGE_RE = /\.(png|jpe?g|gif|webp)(\?|$)/i;

export function createStarboardModule(bot: Bot): BotModule {
  // Pro Nachricht nacheinander abarbeiten, damit keine doppelten Posts entstehen.
  const locks = new Map<string, Promise<void>>();

  function withLock(key: string, fn: () => Promise<void>): Promise<void> {
    const prev = locks.get(key) ?? Promise.resolve();
    const next = prev.then(fn, fn).finally(() => {
      if (locks.get(key) === next) locks.delete(key);
    });
    locks.set(key, next);
    return next;
  }

  function buildStarBox(guildId: string, msg: ApiMessage): MessageBox {
    const user = bot.cache.users.get(msg.author.id);
    const box: MessageBox = {
      author: {
        name: user?.displayName ?? msg.author.global_name ?? msg.author.username,
        icon_url: bot.cdn.avatar(msg.author.id, msg.author.avatar ?? user?.avatar) ?? undefined,
      },
      description: truncate(msg.content || '', 3800) || undefined,
      color: COLORS.gold,
      timestamp: msg.timestamp,
      fields: [{ name: 'Original', value: `[Jump to message](${bot.messageLink(guildId, msg.channel_id, msg.id)})` }],
    };
    const image = msg.attachments?.find((a) => a.content_type?.startsWith('image/') || IMAGE_RE.test(a.filename));
    if (image?.file) box.description = `${box.description ?? ''}\n🖼️ *See the image in the original message*`.trim();
    else if (image) box.image = { url: image.url };
    return box;
  }

  async function update(e: ReactionEvent & { guild_id: string }): Promise<void> {
    const cfg = bot.settings(e.guild_id).starboard;
    if (!cfg.enabled || !cfg.channelId) return;
    if (!emojiMatches(cfg.emoji, e.emoji)) return;
    if (e.channel_id === cfg.channelId || cfg.ignoredChannelIds.includes(e.channel_id)) return;

    await withLock(`${e.guild_id}:${e.message_id}`, async () => {
      let msg: ApiMessage;
      try {
        msg = await bot.rest.getMessage(e.channel_id, e.message_id);
      } catch {
        return;
      }
      if (msg.author.bot) return;

      let stars = countReaction(msg.reactions, cfg.emoji);
      if (!cfg.allowSelfStar && stars > 0) {
        try {
          const users = await bot.rest.getAllReactionUsers(e.channel_id, e.message_id, cfg.emoji, 1000);
          if (users.some((u) => u.id === msg.author.id)) stars--;
        } catch {
          /* ignorieren */
        }
      }

      const existing = bot.repos.starboard.get(e.guild_id, e.message_id);
      const header = `${cfg.emoji.trim()} **${stars}** · <#${e.channel_id}>`;

      if (stars >= cfg.threshold) {
        if (existing?.star_message_id) {
          await bot.rest
            .editMessage(cfg.channelId!, existing.star_message_id, { content: header, boxes: [buildStarBox(e.guild_id, msg)] })
            .catch((err) => log.debug('Highlights: Bearbeiten fehlgeschlagen:', (err as Error).message));
          bot.repos.starboard.upsert({ ...existing, stars });
        } else {
          const posted = await bot.send(cfg.channelId!, {
            content: header,
            boxes: [buildStarBox(e.guild_id, msg)],
            allowed_mentions: { parse: [] },
          });
          bot.repos.starboard.upsert({
            guild_id: e.guild_id,
            message_id: e.message_id,
            channel_id: e.channel_id,
            author_id: msg.author.id,
            star_message_id: posted?.id ?? null,
            stars,
          });
        }
      } else if (existing?.star_message_id) {
        await bot.rest.deleteMessage(cfg.channelId!, existing.star_message_id).catch(() => undefined);
        bot.repos.starboard.delete(e.guild_id, e.message_id);
      }
    });
  }

  return {
    name: 'starboard',
    onReactionAdd: update,
    onReactionRemove: update,
    async onMessageDelete(e) {
      if (!e.guild_id) return;
      const existing = bot.repos.starboard.get(e.guild_id, e.id);
      const cfg = bot.settings(e.guild_id).starboard;
      if (existing?.star_message_id && cfg.channelId) {
        await bot.rest.deleteMessage(cfg.channelId, existing.star_message_id).catch(() => undefined);
        bot.repos.starboard.delete(e.guild_id, e.id);
      }
    },
  };
}
