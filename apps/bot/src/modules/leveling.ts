import { type LevelEntry, levelFromXp, totalXpForLevel } from '@forseti/shared';
import type { Bot } from '../core/bot.js';
import { COLORS, mention, parseUserId, progressBar, renderText } from '../core/format.js';
import type { BotModule, Command } from '../core/types.js';
import { createLogger } from '../logger.js';
import { renderRankCard } from './rankcard.js';
import { userVars } from './welcome.js';

const log = createLogger('leveling');

function compactNumber(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (n >= 10_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return n.toLocaleString('en-GB');
}

export function leaderboard(bot: Bot, guildId: string, limit: number, offset = 0): LevelEntry[] {
  return bot.repos.levels.top(guildId, limit, offset).map((row, i) => {
    const p = levelFromXp(row.xp);
    const cached = bot.cache.users.get(row.user_id);
    const avatar = cached?.avatar ?? row.avatar;
    return {
      rank: offset + i + 1,
      userId: row.user_id,
      username: cached?.displayName ?? row.username ?? bot.displayName(row.user_id),
      avatarUrl: bot.cdn.web(avatar),
      xp: row.xp,
      level: p.level,
      messages: row.messages,
      levelXp: p.levelXp,
      levelXpNeeded: p.levelXpNeeded,
    };
  });
}

export function createLevelingModule(bot: Bot): BotModule {
  async function applyRewards(guildId: string, userId: string, before: number, level: number): Promise<void> {
    const earned = bot.settings(guildId).leveling.rewards.filter((r) => r.level <= level);
    const rooms = earned.filter((r) => r.level > before).flatMap((r) => r.inviteRoomId ?? []);
    if (rooms.length) await bot.roomAdmin.invite([...new Set(rooms)], userId, `Reached level ${level}`);
    const power = Math.max(0, ...earned.map((r) => r.power ?? 0));
    if (power) await bot.roomAdmin.raisePower(guildId, userId, power);
  }

  const commands: Command[] = [
    {
      name: 'rank',
      aliases: ['level', 'xp'],
      description: "Shows your rank card (or another member's).",
      usage: '[@user]',
      category: 'Levels',
      permission: 'everyone',
      module: 'leveling',
      async run(ctx) {
        const userId = parseUserId(ctx.args[0]) ?? ctx.message.mentions?.[0]?.id ?? ctx.author.id;
        const row = bot.repos.levels.get(ctx.guildId, userId);
        if (!row || row.xp === 0) {
          await ctx.reply(userId === ctx.author.id ? "You haven't earned any XP yet. Write something! ✍️" : 'This member has no XP yet.');
          return;
        }
        const p = levelFromXp(row.xp);
        const rank = bot.repos.levels.rank(ctx.guildId, userId);
        const cached = bot.cache.users.get(userId);
        const name = cached?.displayName ?? bot.displayName(userId);
        const avatarHash = cached?.avatar ?? bot.repos.users.get(userId)?.avatar ?? null;
        const accent = ctx.settings.leveling.cardAccentColor;

        const png = await renderRankCard({
          username: name,
          avatar: await bot.avatarImage(avatarHash),
          rank,
          level: p.level,
          levelXp: p.levelXp,
          levelXpNeeded: p.levelXpNeeded,
          totalXp: row.xp,
          accentColor: accent,
        }).catch((err) => {
          log.warn('Rank-Card konnte nicht gerendert werden:', err);
          return null;
        });

        if (png) {
          try {
            await bot.rest.sendMessage(
              ctx.channelId,
              {
                message_reference: { message_id: ctx.message.id, thread_id: ctx.message.message_reference?.thread_id },
                allowed_mentions: { parse: [], replied_user: false },
              },
              [{ name: 'rank.png', data: png, contentType: 'image/png' }],
            );
            return;
          } catch (err) {
            log.warn('Bild-Upload fehlgeschlagen, sende Text:', (err as Error).message);
          }
        }
        await ctx.reply({
          boxes: [
            {
              author: { name, icon_url: bot.cdn.avatar(userId, avatarHash) ?? undefined },
              color: accent,
              description: `**Rank #${rank}** · **Level ${p.level}**\n\`${progressBar(p.levelXp, p.levelXpNeeded, 16)}\`\n${p.levelXp} / ${p.levelXpNeeded} XP · ${row.xp} XP total · ${row.messages} messages`,
            },
          ],
        });
      },
    },
    {
      name: 'leader',
      aliases: ['leaderboard', 'top', 'lb', 'levels'],
      description: 'Shows the top 10 of the leaderboard.',
      usage: '[page]',
      category: 'Levels',
      permission: 'everyone',
      module: 'leveling',
      async run(ctx) {
        const total = bot.repos.levels.countRanked(ctx.guildId);
        const pages = Math.max(1, Math.ceil(total / 10));
        const page = Math.min(pages, Math.max(1, Number(ctx.args[0]) || 1));
        const entries = leaderboard(bot, ctx.guildId, 10, (page - 1) * 10);
        if (!entries.length) {
          await ctx.reply('Nobody has earned any XP yet. 📭');
          return;
        }
        const medal = (r: number) => (r === 1 ? '🥇' : r === 2 ? '🥈' : r === 3 ? '🥉' : `\`#${String(r).padStart(2, ' ')}\``);
        const guild = bot.cache.guilds.get(ctx.guildId);
        const own = bot.repos.levels.get(ctx.guildId, ctx.author.id);
        const ownText = own && own.xp > 0 ? `Your rank: #${bot.repos.levels.rank(ctx.guildId, ctx.author.id)} · ` : '';
        await ctx.reply({
          boxes: [
            {
              author: { name: `Leaderboard · ${guild?.name ?? ''}`, icon_url: bot.cdn.guildIcon(ctx.guildId, guild?.icon) ?? undefined },
              description: entries
                .map((e) => `${medal(e.rank)} ${mention.user(e.userId)} · Lvl **${e.level}** · ${compactNumber(e.xp)} XP`)
                .join('\n'),
              footer: { text: `${ownText}Page ${page}/${pages}` },
              color: ctx.settings.leveling.cardAccentColor,
            },
          ],
          allowed_mentions: { parse: [] },
        });
      },
    },
    {
      name: 'setlevel',
      description: "Sets a member's level.",
      usage: '@user <level>',
      category: 'Levels',
      permission: 'mod',
      module: 'leveling',
      async run(ctx) {
        const userId = parseUserId(ctx.args[0]);
        const level = Number(ctx.args[1]);
        if (!userId || !Number.isInteger(level) || level < 0 || level > 1000) {
          await ctx.reply(`Example: \`${ctx.prefix}setlevel @user 10\``);
          return;
        }
        const before = bot.repos.levels.get(ctx.guildId, userId)?.level ?? 0;
        bot.repos.levels.setXp(ctx.guildId, userId, totalXpForLevel(level), level);
        await applyRewards(ctx.guildId, userId, before, level);
        await ctx.reply({ boxes: [{ description: `✅ ${mention.user(userId)} is now level **${level}**.`, color: COLORS.success }] });
      },
    },
    {
      name: 'givexp',
      aliases: ['addxp'],
      description: 'Gives XP (or takes it away with a negative value).',
      usage: '@user <XP>',
      category: 'Levels',
      permission: 'mod',
      module: 'leveling',
      async run(ctx) {
        const userId = parseUserId(ctx.args[0]);
        const amount = Number(ctx.args[1]);
        if (!userId || !Number.isInteger(amount)) {
          await ctx.reply(`Example: \`${ctx.prefix}givexp @user 500\``);
          return;
        }
        const current = bot.repos.levels.get(ctx.guildId, userId);
        const xp = Math.max(0, (current?.xp ?? 0) + amount);
        const { level } = levelFromXp(xp);
        bot.repos.levels.setXp(ctx.guildId, userId, xp, level);
        await applyRewards(ctx.guildId, userId, current?.level ?? 0, level);
        await ctx.reply({
          boxes: [{ description: `✅ ${mention.user(userId)} now has **${xp} XP** (level ${level}).`, color: COLORS.success }],
        });
      },
    },
  ];

  return {
    name: 'leveling',
    commands,

    async afterMessage(ctx) {
      const cfg = ctx.settings.leveling;
      if (!cfg.enabled) return;
      const { message, guildId } = ctx;
      const userId = message.author.id;
      if (cfg.noXpChannelIds.includes(message.channel_id)) return;
      if (cfg.noXpUserIds.includes(userId)) return;

      const now = Date.now();
      const row = bot.repos.levels.get(guildId, userId) ?? {
        guild_id: guildId,
        user_id: userId,
        xp: 0,
        level: 0,
        messages: 0,
        last_xp_at: 0,
      };
      row.messages++;

      if (now - row.last_xp_at < cfg.cooldownSeconds * 1000) {
        bot.repos.levels.incrementMessages(guildId, userId);
        return;
      }

      const min = Math.min(cfg.xpMin, cfg.xpMax);
      const max = Math.max(cfg.xpMin, cfg.xpMax);
      row.xp += Math.floor(Math.random() * (max - min + 1)) + min;
      row.last_xp_at = now;
      const { level } = levelFromXp(row.xp);
      const before = row.level;
      row.level = level;
      bot.repos.levels.upsert(row);

      if (level <= before) return;
      await applyRewards(guildId, userId, before, level);

      if (cfg.announce === 'off') return;
      const text = renderText(cfg.levelUpMessage, { ...userVars(bot, guildId, message.author), level });
      const body = { content: text, allowed_mentions: { users: [userId] } };
      if (cfg.announce === 'dm') await bot.sendDm(userId, text);
      else if (cfg.announce === 'channel' && cfg.announceChannelId) await bot.send(cfg.announceChannelId, body);
      else await bot.send(message.channel_id, body);
    },
  };
}
