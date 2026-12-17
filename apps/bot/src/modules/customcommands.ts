import { type CustomCommand, MAX_MESSAGE } from '@forseti/shared';
import type { Bot } from '../core/bot.js';
import { imageUrl, renderText, type TemplateVars } from '../core/format.js';
import type { BotModule, CommandContext } from '../core/types.js';
import type { CreateMessageBody } from '../matrix/types.js';
import { userVars } from './welcome.js';

export function createCustomCommandsModule(bot: Bot): BotModule {
  const cooldowns = new Map<string, number>();

  async function run(cmd: CustomCommand, ctx: CommandContext): Promise<void> {
    const isMod = bot.isMod(cmd.guildId, ctx.author.id);
    if (cmd.modOnly && !isMod) return void (await ctx.reply('⛔ This command is for moderators only.'));
    if (cmd.minPower > 0 && !isMod && !bot.hasLevel(cmd.guildId, ctx.author.id, cmd.minPower)) {
      return void (await ctx.reply(`⛔ You need power level ${cmd.minPower} for this command.`));
    }
    if (cmd.allowedChannelIds.length && !cmd.allowedChannelIds.includes(ctx.channelId)) {
      const msg = await ctx.reply(`This command is only available in: ${cmd.allowedChannelIds.map((id) => `<#${id}>`).join(', ')}`);
      if (msg) bot.deleteLater(ctx.channelId, msg.id, 10_000);
      return;
    }

    if (cmd.cooldownSeconds > 0 && !isMod) {
      const now = Date.now();
      const key = `${cmd.id}:${ctx.author.id}`;
      const until = cooldowns.get(key) ?? 0;
      if (until > now) {
        const msg = await ctx.reply(`⏳ Please wait another ${Math.ceil((until - now) / 1000)} s.`);
        if (msg) bot.deleteLater(ctx.channelId, msg.id, 4000);
        return;
      }
      cooldowns.set(key, now + cmd.cooldownSeconds * 1000);
      if (cooldowns.size > 5000) for (const [k, t] of cooldowns) if (t <= now) cooldowns.delete(k);
    }

    bot.repos.customCommands.incrementUses(cmd.guildId, cmd.id);

    const target = ctx.message.mentions?.[0];
    const vars: TemplateVars = {
      ...userVars(bot, ctx.guildId, ctx.author),
      channel: `<#${ctx.channelId}>`,
      'channel.id': ctx.channelId,
      args: ctx.rest,
      target: target ? `<@${target.id}>` : `<@${ctx.author.id}>`,
      'target.name': target ? (target.global_name ?? target.username) : (ctx.author.global_name ?? ctx.author.username),
      uses: cmd.uses,
      prefix: ctx.prefix,
    };
    for (const [i, a] of ctx.args.slice(0, 9).entries()) vars[`args.${i + 1}`] = a;

    if (!cmd.deleteTrigger) {
      for (const emoji of cmd.reactions) {
        await bot.rest.addReaction(ctx.channelId, ctx.message.id, emoji.trim()).catch(() => undefined);
      }
    }

    if (cmd.responseType !== 'none') {
      const body: CreateMessageBody = {
        content: renderText(cmd.content, vars).trim().slice(0, MAX_MESSAGE) || undefined,
        image: imageUrl(cmd.imageUrl, vars),
        allowed_mentions: { parse: ['users'] },
      };
      if (body.content || body.image) {
        if (cmd.sendAsDm) {
          if (!(await bot.sendDm(ctx.author.id, body))) await ctx.reply("❌ I couldn't send you a direct message.");
        } else {
          const thread = ctx.message.message_reference?.thread_id;
          if (!cmd.deleteTrigger && (cmd.replyToUser || thread)) {
            body.message_reference = { message_id: ctx.message.id, channel_id: ctx.channelId, thread_id: thread };
          }
          const sent = await bot.send(ctx.channelId, body);
          if (sent && cmd.deleteResponseAfterSeconds > 0) bot.deleteLater(ctx.channelId, sent.id, cmd.deleteResponseAfterSeconds * 1000);
        }
      }
    }

    if (cmd.inviteRoomIds.length) await bot.roomAdmin.invite(cmd.inviteRoomIds, ctx.author.id, `Command ${ctx.prefix}${cmd.name}`);
    if (cmd.deleteTrigger) await bot.rest.deleteMessage(ctx.channelId, ctx.message.id).catch(() => undefined);
  }

  bot.runCustomCommand = run;
  return { name: 'customCommands' };
}
