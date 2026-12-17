import type { Bot } from '../core/bot.js';
import { formatDuration } from '../core/duration.js';
import { COLORS, parseUserId } from '../core/format.js';
import type { BotModule, Command } from '../core/types.js';
import { ChannelType } from '../matrix/types.js';

export function createGeneralModule(bot: Bot): BotModule {
  const commands: Command[] = [
    {
      name: 'help',
      aliases: ['hilfe', 'commands', 'befehle'],
      description: 'Shows all available commands.',
      usage: '[command]',
      category: 'General',
      permission: 'everyone',
      async run(ctx) {
        const p = ctx.prefix;
        const query = ctx.args[0]?.toLowerCase().replace(p, '');
        if (query) {
          const cmd = bot.commands.get(query);
          if (!cmd) return void (await ctx.reply(`Unknown command \`${query}\`.`));
          await ctx.reply({
            boxes: [
              {
                title: `${p}${cmd.name}`,
                description: cmd.description,
                fields: [
                  { name: 'Usage', value: `\`${p}${cmd.name}${cmd.usage ? ` ${cmd.usage}` : ''}\`` },
                  ...(cmd.aliases?.length ? [{ name: 'Aliases', value: cmd.aliases.map((a) => `\`${a}\``).join(', ') }] : []),
                ],
                color: COLORS.accent,
              },
            ],
          });
          return;
        }

        const visible = [...new Set(bot.commands.values())].filter((c) => {
          if (c.module && !(ctx.settings[c.module] as { enabled: boolean }).enabled) return false;
          if (c.permission === 'admin') return bot.isAdmin(ctx.author.id);
          if (c.permission === 'mod') return ctx.isMod;
          return true;
        });
        const byCategory = new Map<string, Command[]>();
        for (const c of visible) byCategory.set(c.category, [...(byCategory.get(c.category) ?? []), c]);

        const fields = [...byCategory].map(([cat, cmds]) => ({
          name: cat,
          value: cmds.map((c) => `\`${p}${c.name}\``).join(' '),
        }));
        if (ctx.settings.customCommands.enabled) {
          const own = bot.repos.customCommands.list(ctx.guildId);
          const elsewhere = [...bot.cache.guilds.keys()]
            .filter((g) => g !== ctx.guildId && bot.settings(g).customCommands.enabled)
            .flatMap((g) => bot.repos.customCommands.list(g).filter((c) => c.everywhere));
          const names = [...own, ...elsewhere]
            .filter(
              (c) => c.enabled && (!c.modOnly || bot.isMod(c.guildId, ctx.author.id)) && bot.hasLevel(c.guildId, ctx.author.id, c.minPower),
            )
            .map((c) => `\`${p}${c.name}\``);
          if (names.length) fields.push({ name: 'Custom commands', value: [...new Set(names)].join(' ') });
        }
        await ctx.reply({
          boxes: [
            {
              title: '📖 Commands',
              description: `Details about a command: \`${p}help <command>\``,
              fields,
              color: COLORS.accent,
            },
          ],
        });
      },
    },
    {
      name: 'ping',
      description: 'Checks whether the bot responds.',
      category: 'General',
      permission: 'everyone',
      async run(ctx) {
        const start = Date.now();
        const msg = await ctx.reply('🏓 Pong!');
        if (msg) {
          await bot.rest
            .editMessage(ctx.channelId, msg.id, {
              content: `🏓 Pong! API: ${Date.now() - start} ms · Uptime: ${formatDuration(Date.now() - bot.startedAt)}`,
            })
            .catch(() => undefined);
        }
      },
    },
    {
      name: 'avatar',
      aliases: ['av'],
      description: "Shows a member's avatar.",
      usage: '[@user]',
      category: 'General',
      permission: 'everyone',
      async run(ctx) {
        const userId = parseUserId(ctx.args[0]) ?? ctx.message.mentions?.[0]?.id ?? ctx.author.id;
        const user = userId === ctx.author.id ? ctx.author : await bot.rest.getUser(userId).catch(() => null);
        const url = bot.cdn.avatar(userId, user?.avatar);
        if (!url) return void (await ctx.reply('This member has no avatar.'));
        await ctx.reply({ boxes: [{ title: user?.global_name ?? user?.username ?? 'Avatar', image: { url }, color: COLORS.accent }] });
      },
    },
    {
      name: 'spaceinfo',
      aliases: ['space', 'serverinfo'],
      description: 'Information about this space.',
      category: 'General',
      permission: 'everyone',
      async run(ctx) {
        const g = bot.cache.guilds.get(ctx.guildId);
        if (!g) return;
        await ctx.reply({
          boxes: [
            {
              title: g.name,
              thumbnail: g.icon ? { url: g.icon } : undefined,
              fields: [
                { name: 'Members', value: String(g.memberCount), inline: true },
                { name: 'Rooms', value: String([...g.channels.values()].filter((c) => c.type === ChannelType.Text).length), inline: true },
                { name: 'Moderators', value: String(bot.moderators(g.id).length), inline: true },
                { name: 'Created by', value: g.ownerId ? `<@${g.ownerId}>` : '–', inline: true },
                { name: 'Created on', value: g.createdAt ? `<t:${Math.floor(g.createdAt / 1000)}:D>` : '–', inline: true },
              ],
              color: COLORS.accent,
            },
          ],
          allowed_mentions: { parse: [] },
        });
      },
    },
  ];

  return { name: 'general', commands };
}
