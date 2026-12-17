import type { GuildSettings, ModAction } from '@forseti/shared';
import type { Bot } from '../core/bot.js';
import { COLORS, mention, truncate } from '../core/format.js';
import type { BotModule, MessageEventContext } from '../core/types.js';
import { createLogger } from '../logger.js';
import { parseMatrixTo } from '../matrix/markup.js';
import type { ModerationService } from './moderation.js';

const log = createLogger('automod');

interface Violation {
  filter: string;
  reason: string;
  action: ModAction;
  muteMinutes: number;
}

type AutomodSettings = GuildSettings['automod'];

const URL_RE = /\b((?:https?:\/\/)?(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[^\s<>]*)?)/gi;
const INVITE_RE =
  /\b(?:discord\.gg\/|discord(?:app)?\.com\/invite\/|matrix:(?:r|roomid)\/|[\w.-]+\/(?:[\w-]+\/)?#\/room\/(?:[!#]|%21|%23))[^\s<>]+/i;
const MATRIX_TO_RE = /https?:\/\/matrix\.to\/#\/[^\s<>()"']+/gi;
const MENTION_RE = /<[@#][^\s<>]+>|(?<![\w/])[@#][\w.=/+-]+:[\w.-]+(?::\d+)?/g;

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function wordPattern(word: string, wholeWords: boolean): string {
  let w = word.replace(/\*+/g, '*');
  if (!wholeWords) w = w.replace(/^\*|\*$/g, '');
  const pieces = w.split('*');
  if (!pieces.some((p) => p.length > 0)) return '';
  const head = pieces.slice(0, 3).map(escapeRegex);
  const tail = pieces.slice(3).join('');
  if (tail) head[head.length - 1] += escapeRegex(tail);
  return head.join('[\\p{L}\\p{N}]{0,32}');
}

// Leetspeak & Akzente vereinheitlichen, damit Wortfilter schwerer zu umgehen sind.
function normalize(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/0/g, 'o')
    .replace(/1/g, 'i')
    .replace(/3/g, 'e')
    .replace(/4/g, 'a')
    .replace(/5/g, 's')
    .replace(/7/g, 't')
    .replace(/@/g, 'a')
    .replace(/\$/g, 's');
}

export function createAutomodModule(bot: Bot, moderation: ModerationService): BotModule {
  const recent = new Map<string, { at: number; content: string }[]>();
  const wordRegexCache = new Map<string, RegExp | null>();

  setInterval(() => {
    const cutoff = Date.now() - 10 * 60_000;
    for (const [key, list] of recent) {
      const filtered = list.filter((m) => m.at > cutoff);
      if (filtered.length) recent.set(key, filtered);
      else recent.delete(key);
    }
  }, 60_000).unref();

  function wordRegex(guildId: string, cfg: AutomodSettings['badWords']): RegExp | null {
    const key = `${guildId}:${cfg.wholeWordsOnly}:${cfg.words.join('\u0000')}`;
    if (wordRegexCache.has(key)) return wordRegexCache.get(key)!;
    const words = cfg.words.map((w) => w.trim()).filter(Boolean);
    let re: RegExp | null = null;
    const parts = [...new Set(words.map((w) => wordPattern(normalize(w), cfg.wholeWordsOnly)))].filter(Boolean);
    if (parts.length) {
      const body = parts.join('|');
      re = cfg.wholeWordsOnly ? new RegExp(`(?<![\\p{L}\\p{N}])(?:${body})(?![\\p{L}\\p{N}])`, 'iu') : new RegExp(body, 'iu');
    }
    if (wordRegexCache.size > 200) wordRegexCache.clear();
    wordRegexCache.set(key, re);
    return re;
  }

  function inspectLinks(guildId: string, raw: string): { invite: boolean; text: string } {
    let invite = false;
    const text = raw
      .replace(MATRIX_TO_RE, (url) => {
        const id = parseMatrixTo(url)?.id;
        const room = id && !id.startsWith('@') ? bot.rooms.resolve(id) : undefined;
        if (!id?.startsWith('@') && (!room || !bot.cache.guildsOf(room.id).includes(guildId))) invite = true;
        return ' ';
      })
      .replace(MENTION_RE, ' ')
      .trim();
    return { invite, text };
  }

  function check(ctx: MessageEventContext): Violation | null {
    const cfg = ctx.settings.automod;
    const { message } = ctx;
    const content = message.content ?? '';
    const { invite, text } = inspectLinks(ctx.guildId, `${content}\n${message.formatted_text ?? ''}`);
    const clean = content.replace(MENTION_RE, ' ').trim();
    const key = `${ctx.guildId}:${message.author.id}`;
    const now = Date.now();

    const history = recent.get(key) ?? [];
    history.push({ at: now, content: content.trim().toLowerCase() });
    while (history.length > 50) history.shift();
    recent.set(key, history);

    if (cfg.badWords.enabled && text) {
      const re = wordRegex(ctx.guildId, cfg.badWords);
      if (re?.test(normalize(text))) {
        return { filter: 'Word filter', reason: 'Forbidden word', action: cfg.badWords.action, muteMinutes: cfg.badWords.muteMinutes };
      }
    }

    if (cfg.links.enabled && text) {
      if (cfg.links.blockInvitesOnly) {
        if (invite || INVITE_RE.test(text)) {
          return {
            filter: 'Invites',
            reason: 'Posted an invite to another room',
            action: cfg.links.action,
            muteMinutes: cfg.links.muteMinutes,
          };
        }
      } else {
        if (invite && !cfg.links.allowedDomains.some((d) => d.toLowerCase().trim() === 'matrix.to')) {
          return { filter: 'Link filter', reason: 'Link to another room', action: cfg.links.action, muteMinutes: cfg.links.muteMinutes };
        }
        const allowed = cfg.links.allowedDomains.map((d) => d.toLowerCase().replace(/^\*\./, '').trim()).filter(Boolean);
        for (const m of text.matchAll(URL_RE)) {
          const raw = m[1]!;
          if (!/^https?:\/\//i.test(raw) && !/\//.test(raw) && !/^www\./i.test(raw)) {
            if (!/\.(com|net|org|de|io|gg|app|me|tv|xyz|ru|info|co|moe|link|ly|to|sh|dev)$/i.test(raw)) continue;
          }
          let host: string;
          try {
            host = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`).hostname.toLowerCase();
          } catch {
            continue;
          }
          const ok = allowed.some((d) => host === d || host.endsWith(`.${d}`));
          if (!ok) {
            return {
              filter: 'Link filter',
              reason: `Link not allowed (${host})`,
              action: cfg.links.action,
              muteMinutes: cfg.links.muteMinutes,
            };
          }
        }
      }
    }

    if (cfg.mentions.enabled) {
      const count = new Set((message.mentions ?? []).map((u) => u.id)).size;
      if (count > cfg.mentions.maxMentions || (message.mention_room && cfg.mentions.maxMentions < 100)) {
        return {
          filter: 'Mass mentions',
          reason: message.mention_room ? '@room mention' : `${count} mentions in one message`,
          action: cfg.mentions.action,
          muteMinutes: cfg.mentions.muteMinutes,
        };
      }
    }

    if (cfg.caps.enabled && clean.length >= cfg.caps.minLength) {
      const letters = clean.replace(/[^\p{L}]/gu, '');
      if (letters.length >= cfg.caps.minLength) {
        const upper = letters.replace(/[^\p{Lu}]/gu, '').length;
        if ((upper / letters.length) * 100 >= cfg.caps.maxPercent) {
          return { filter: 'Caps', reason: 'Too many capital letters', action: cfg.caps.action, muteMinutes: cfg.caps.muteMinutes };
        }
      }
    }

    if (cfg.spam.enabled) {
      const windowStart = now - cfg.spam.intervalSeconds * 1000;
      const n = history.filter((h) => h.at >= windowStart).length;
      if (n > cfg.spam.maxMessages) {
        history.length = 0;
        return {
          filter: 'Spam',
          reason: `${n} messages in ${cfg.spam.intervalSeconds} s`,
          action: cfg.spam.action,
          muteMinutes: cfg.spam.muteMinutes,
        };
      }
    }

    if (cfg.duplicates.enabled && content.trim().length > 0) {
      const windowStart = now - cfg.duplicates.intervalSeconds * 1000;
      const normalized = content.trim().toLowerCase();
      const n = history.filter((h) => h.at >= windowStart && h.content === normalized).length;
      if (n >= cfg.duplicates.maxDuplicates) {
        history.length = 0;
        return {
          filter: 'Repeated messages',
          reason: 'Sent the same message several times',
          action: cfg.duplicates.action,
          muteMinutes: cfg.duplicates.muteMinutes,
        };
      }
    }

    return null;
  }

  async function notify(channelId: string, userId: string, reason: string): Promise<void> {
    const notice = await bot.send(channelId, {
      content: mention.user(userId),
      boxes: [{ description: `🛡️ Your message was removed: **${reason}**`, color: COLORS.warning }],
    });
    if (notice) bot.deleteLater(channelId, notice.id, 6000);
  }

  function exempt(ctx: MessageEventContext): boolean {
    const cfg = ctx.settings.automod;
    const userId = ctx.message.author.id;
    const room = ctx.message.channel_id;
    if (ctx.isMod || cfg.exemptChannelIds.includes(room) || cfg.exemptUserIds.includes(userId)) return true;
    const level = Math.min(ctx.settings.general.modLevel, cfg.exemptLevel || Infinity);
    return bot.hasLevel(room, userId, level) || bot.hasLevel(ctx.guildId, userId, level);
  }

  return {
    name: 'automod',
    async onMessage(ctx) {
      const cfg = ctx.settings.automod;
      if (!cfg.enabled || exempt(ctx)) return false;

      const violation = check(ctx);
      if (!violation) return false;

      const { message, guildId } = ctx;
      const userId = message.author.id;
      log.info(`${violation.filter}: ${message.author.username} (${userId}) in ${guildId}`);

      await bot.rest.deleteMessage(message.channel_id, message.id, `Auto-Mod: ${violation.reason}`).catch(() => undefined);

      // Nicht darauf warten, damit die Strafe sofort greift
      if (cfg.notifyInChannel) void notify(message.channel_id, userId, violation.reason);

      if (violation.action === 'delete') {
        await bot.log(guildId, {
          title: `Auto-Mod · ${violation.filter}`,
          color: COLORS.warning,
          fields: [
            { name: 'Member', value: `${mention.user(userId)} (${userId})`, inline: true },
            { name: 'Room', value: mention.channel(message.channel_id), inline: true },
            { name: 'Message', value: truncate(message.content || '*(empty)*', 1024) },
          ],
        });
      } else {
        await moderation.punish({
          guildId,
          userId,
          moderatorId: bot.user?.id ?? '0',
          action: violation.action,
          reason: `Auto-Mod (${violation.filter}): ${violation.reason}`,
          durationMs: violation.muteMinutes * 60_000,
          automod: true,
        });
      }
      return true;
    },
  };
}
