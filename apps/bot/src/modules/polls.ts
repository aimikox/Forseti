import type { Poll } from '@forseti/shared';
import type { Bot } from '../core/bot.js';
import { formatDuration, parseDuration, relativeTimestamp } from '../core/duration.js';
import { COLORS, countReaction, NUMBER_EMOJIS, parseMessageId, plural, progressBar } from '../core/format.js';
import type { BotModule, Command } from '../core/types.js';
import { createLogger } from '../logger.js';
import type { MessageBox } from '../matrix/types.js';

const log = createLogger('polls');

export class PollService {
  constructor(private readonly bot: Bot) {}

  private box(poll: Poll, results?: number[]): MessageBox {
    const total = results?.reduce((a, b) => a + b, 0) ?? 0;
    const lines = poll.options.map((opt, i) => {
      if (!results) return `${NUMBER_EMOJIS[i]} ${opt}`;
      const votes = results[i] ?? 0;
      const pct = total ? Math.round((votes / total) * 100) : 0;
      return `${NUMBER_EMOJIS[i]} **${opt}**\n\`${progressBar(votes, total, 14)}\` ${plural(votes, 'vote')} · ${pct}%`;
    });
    const footer = results
      ? `Ended · ${plural(total, 'vote')}`
      : poll.endsAt
        ? 'Vote with the reactions'
        : 'Vote with the reactions · no time limit';
    return {
      title: `📊 ${poll.question}`,
      description: lines.join(results ? '\n\n' : '\n') + (!results && poll.endsAt ? `\n\nEnds ${relativeTimestamp(poll.endsAt)}` : ''),
      color: results ? COLORS.success : COLORS.info,
      footer: { text: footer },
    };
  }

  async create(
    guildId: string,
    channelId: string,
    question: string,
    options: string[],
    createdBy: string,
    durationMs: number | null,
  ): Promise<Poll> {
    const poll = this.bot.repos.polls.create(guildId, channelId, question, options, createdBy, durationMs ? Date.now() + durationMs : null);
    const msg = await this.bot.rest.sendMessage(channelId, { boxes: [this.box(poll)], allowed_mentions: { parse: [] } });
    this.bot.repos.polls.setMessage(poll.id, msg.id);
    for (let i = 0; i < options.length; i++) {
      await this.bot.rest.addReaction(channelId, msg.id, NUMBER_EMOJIS[i]!).catch(() => undefined);
    }
    return { ...poll, messageId: msg.id };
  }

  async end(poll: Poll): Promise<number[]> {
    let results = poll.options.map(() => 0);
    if (poll.messageId) {
      try {
        const msg = await this.bot.rest.getMessage(poll.channelId, poll.messageId);
        results = poll.options.map((_, i) => Math.max(0, countReaction(msg.reactions, NUMBER_EMOJIS[i]!) - 1));
        await this.bot.rest.editMessage(poll.channelId, poll.messageId, { boxes: [this.box(poll, results)] });
      } catch (err) {
        log.warn(`Umfrage #${poll.id} konnte nicht ausgewertet werden:`, (err as Error).message);
      }
    }
    this.bot.repos.polls.finish(poll.id, results);
    const max = Math.max(...results);
    if (poll.messageId) {
      // Auch ohne Stimmen melden, sonst sieht es bei !endpoll so aus, als hätte der Befehl nichts getan
      const winners = poll.options.filter((_, i) => results[i] === max);
      const outcome =
        max > 0 ? `${winners.length > 1 ? 'Tie' : 'Winner'}: **${winners.join(', ')}** with ${plural(max, 'vote')}.` : 'Nobody voted.';
      await this.bot.send(poll.channelId, {
        boxes: [{ description: `📊 The poll **${poll.question}** has ended!\n${outcome}`, color: max > 0 ? COLORS.success : COLORS.info }],
        message_reference: { message_id: poll.messageId, channel_id: poll.channelId },
      });
    }
    return results;
  }
}

export function createPollsModule(bot: Bot, service: PollService): BotModule {
  const commands: Command[] = [
    {
      name: 'poll',
      aliases: ['umfrage'],
      description: 'Starts a poll. Separate options with |, optionally with a duration.',
      usage: '[duration] question | option 1 | option 2 …',
      category: 'Polls',
      permission: 'everyone',
      module: 'polls',
      async run(ctx) {
        if (!ctx.settings.polls.everyoneCanCreate && !ctx.isMod) {
          await ctx.reply('⛔ Only moderators can create polls here.');
          return;
        }
        let text = ctx.rest.trim();
        const first = text.split(/\s+/)[0];
        const duration = parseDuration(first);
        if (duration) text = text.slice(first!.length).trim();
        const parts = text
          .split('|')
          .map((s) => s.trim())
          .filter(Boolean);
        let question = parts[0];
        let options = parts.slice(1);
        if (question && options.length === 0) options = ['Yes', 'No'];
        if (!question || options.length < 2 || options.length > 10) {
          await ctx.reply(`Example: \`${ctx.prefix}poll 1h Pizza or burger? | Pizza | Burger\` (2–10 options)`);
          return;
        }
        question = question.slice(0, 256);
        options = options.map((o) => o.slice(0, 100));
        await service.create(ctx.guildId, ctx.channelId, question, options, ctx.author.id, duration);
        await bot.rest.deleteMessage(ctx.channelId, ctx.message.id).catch(() => undefined);
        if (duration) log.info(`Umfrage für ${formatDuration(duration)} gestartet.`);
      },
    },
    {
      name: 'endpoll',
      description: 'Ends a poll immediately (reply to the poll or give a link to the message).',
      usage: '<message link> (or as a reply)',
      category: 'Polls',
      permission: 'mod',
      module: 'polls',
      async run(ctx) {
        const id = parseMessageId(ctx.args[0]) ?? ctx.message.message_reference?.message_id;
        const poll = bot.repos.polls.list(ctx.guildId).find((p) => p.messageId === id && !p.ended);
        if (!poll) return void (await ctx.reply('No running poll found. Reply to the poll or give the link to the message.'));
        await service.end(poll);
      },
    },
  ];

  return {
    name: 'polls',
    commands,
    async onTick(now) {
      for (const poll of bot.repos.polls.due(now)) {
        await service.end(poll);
        log.info(`Umfrage #${poll.id} in ${bot.rooms.name(poll.channelId)} beendet.`);
      }
    },
  };
}
