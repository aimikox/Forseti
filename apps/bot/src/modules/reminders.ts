import type { Bot } from '../core/bot.js';
import { parseDuration, relativeTimestamp } from '../core/duration.js';
import { COLORS, mention, truncate } from '../core/format.js';
import type { BotModule, Command } from '../core/types.js';
import { createLogger } from '../logger.js';

const log = createLogger('reminders');
const MAX_DURATION = 365 * 86_400_000;

export function createRemindersModule(bot: Bot): BotModule {
  const commands: Command[] = [
    {
      name: 'remind',
      aliases: ['reminder', 'erinnere'],
      description: 'Reminds you after a certain time.',
      usage: '<duration> <text>',
      category: 'Tools',
      permission: 'everyone',
      module: 'reminders',
      async run(ctx) {
        const duration = parseDuration(ctx.args[0]);
        const text = ctx.rest.replace(/^\S+\s*/, '').trim();
        if (!duration || !text) {
          await ctx.reply(`Example: \`${ctx.prefix}remind 2h Take the pizza out of the oven\``);
          return;
        }
        if (duration > MAX_DURATION) return void (await ctx.reply('One year ahead at most, please. 📅'));
        const existing = bot.repos.reminders.forUser(ctx.guildId, ctx.author.id).length;
        if (existing >= ctx.settings.reminders.maxPerUser) {
          await ctx.reply(`You already have ${existing} open reminders (maximum ${ctx.settings.reminders.maxPerUser}).`);
          return;
        }
        const due = Date.now() + duration;
        const r = bot.repos.reminders.create(ctx.guildId, ctx.channelId, ctx.author.id, truncate(text, 1500), due);
        await ctx.reply({
          boxes: [{ description: `⏰ Got it! I will remind you ${relativeTimestamp(due)}. \`#${r.id}\``, color: COLORS.success }],
        });
      },
    },
    {
      name: 'reminders',
      aliases: ['erinnerungen'],
      description: 'Shows your open reminders.',
      category: 'Tools',
      permission: 'everyone',
      module: 'reminders',
      async run(ctx) {
        const list = bot.repos.reminders.forUser(ctx.guildId, ctx.author.id);
        await ctx.reply({
          boxes: [
            {
              title: '⏰ Your reminders',
              description: list.length
                ? list.map((r) => `\`#${r.id}\` ${relativeTimestamp(r.dueAt)}: ${truncate(r.text, 80)}`).join('\n')
                : 'No open reminders.',
              footer: list.length ? { text: `Delete with ${ctx.prefix}delreminder <no.>` } : undefined,
              color: COLORS.info,
            },
          ],
        });
      },
    },
    {
      name: 'delreminder',
      aliases: ['unremind'],
      description: 'Deletes one of your reminders.',
      usage: '<no.>',
      category: 'Tools',
      permission: 'everyone',
      module: 'reminders',
      async run(ctx) {
        const id = Number(ctx.args[0]?.replace('#', ''));
        const ok = Number.isInteger(id) && bot.repos.reminders.delete(id, ctx.guildId, ctx.author.id);
        await ctx.reply(ok ? `🗑️ Reminder #${id} deleted.` : 'Reminder not found.');
      },
    },
  ];

  return {
    name: 'reminders',
    commands,
    async onTick(now) {
      for (const r of bot.repos.reminders.due(now)) {
        bot.repos.reminders.delete(r.id);
        const sent = await bot.send(r.channelId, {
          content: `⏰ ${mention.user(r.userId)}, you asked me to remind you:`,
          boxes: [
            {
              description: r.text,
              color: COLORS.accent,
              footer: { text: `Reminder #${r.id}` },
              timestamp: new Date(r.createdAt).toISOString(),
            },
          ],
          allowed_mentions: { users: [r.userId] },
        });
        if (!sent) {
          const ok = await bot.sendDm(r.userId, `⏰ Reminder: ${r.text}`);
          if (!ok) log.warn(`Reminder #${r.id} konnte nicht zugestellt werden.`);
        }
      }
    },
  };
}
