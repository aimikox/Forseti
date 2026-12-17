import { randomInt } from 'node:crypto';
import type { Giveaway } from '@forseti/shared';
import type { Bot } from '../core/bot.js';
import { formatDuration, parseDuration, relativeTimestamp } from '../core/duration.js';
import { COLORS, mention, parseMessageId, plural } from '../core/format.js';
import type { BotModule, Command } from '../core/types.js';
import { createLogger } from '../logger.js';
import type { MessageBox } from '../matrix/types.js';

const log = createLogger('giveaways');

export class GiveawayService {
  constructor(private readonly bot: Bot) {}

  private emoji(guildId: string): string {
    return this.bot.settings(guildId).giveaways.emoji.trim();
  }

  private box(g: Giveaway): MessageBox {
    const lines = [
      g.description,
      '',
      g.ended
        ? g.winners.length
          ? `🏆 **Winners:** ${g.winners.map(mention.user).join(', ')}`
          : '😢 There were no valid entries.'
        : `React with ${this.emoji(g.guildId)} to enter!`,
      g.requiredRoomId && !g.ended ? `🔒 Only for members of ${mention.channel(g.requiredRoomId)}` : '',
      `${g.ended ? 'Ended' : 'Ends'} ${relativeTimestamp(g.endsAt)}`,
      `Hosted by ${mention.user(g.hostId)} · ${plural(g.winnerCount, 'winner')}`,
    ];
    return {
      title: `🎉 ${g.prize}`,
      description: lines
        .filter((l, i) => l !== '' || i === 1)
        .join('\n')
        .trim(),
      color: g.ended ? 0x7f8c8d : COLORS.gold,
      footer: { text: g.ended ? 'Giveaway ended' : 'Giveaway running' },
      timestamp: new Date(g.endsAt).toISOString(),
    };
  }

  async start(input: Omit<Giveaway, 'id' | 'messageId' | 'ended' | 'winners' | 'createdAt'>): Promise<Giveaway> {
    const g = this.bot.repos.giveaways.create(input);
    const msg = await this.bot.rest.sendMessage(g.channelId, { boxes: [this.box(g)], allowed_mentions: { parse: [] } });
    this.bot.repos.giveaways.setMessage(g.id, msg.id);
    await this.bot.rest.addReaction(g.channelId, msg.id, this.emoji(g.guildId)).catch(() => undefined);
    return { ...g, messageId: msg.id };
  }

  private async draw(g: Giveaway, exclude: string[] = []): Promise<string[]> {
    if (!g.messageId) return [];
    const users = await this.bot.rest.getAllReactionUsers(g.channelId, g.messageId, this.emoji(g.guildId));
    let pool = users.filter((u) => !u.bot && u.id !== this.bot.user?.id && !exclude.includes(u.id)).map((u) => u.id);
    pool = [...new Set(pool)];
    const winners: string[] = [];
    while (winners.length < g.winnerCount && pool.length) {
      const idx = randomInt(pool.length);
      const candidate = pool.splice(idx, 1)[0]!;
      if (g.requiredRoomId) {
        const m = await this.bot.rest.membership(g.requiredRoomId, candidate);
        if (m?.membership !== 'join') continue;
      }
      winners.push(candidate);
    }
    return winners;
  }

  async end(g: Giveaway): Promise<string[]> {
    let winners: string[] = [];
    try {
      winners = await this.draw(g);
    } catch (err) {
      log.warn(`Auslosung für Gewinnspiel #${g.id} fehlgeschlagen:`, (err as Error).message);
    }
    // Vorzeitig beendet: die tatsächliche Endzeit anzeigen
    const endsAt = Math.min(g.endsAt, Date.now());
    this.bot.repos.giveaways.finish(g.id, winners, endsAt);
    const ended = { ...g, ended: true, winners, endsAt };
    if (g.messageId) {
      await this.bot.rest.editMessage(g.channelId, g.messageId, { boxes: [this.box(ended)] }).catch(() => undefined);
    }
    await this.bot.send(g.channelId, {
      content: winners.length
        ? `🎉 Congratulations ${winners.map(mention.user).join(', ')}! You won **${g.prize}**!`
        : `The giveaway for **${g.prize}** has ended, but there were no valid entries.`,
      message_reference: g.messageId ? { message_id: g.messageId, channel_id: g.channelId } : undefined,
      allowed_mentions: { users: winners },
    });
    return winners;
  }

  async reroll(g: Giveaway, count = 1): Promise<string[]> {
    const winners = await this.draw({ ...g, winnerCount: count }, g.winners);
    if (winners.length) {
      this.bot.repos.giveaways.finish(g.id, [...g.winners, ...winners]);
      await this.bot.send(g.channelId, {
        content: `🎲 New draw: ${winners.map(mention.user).join(', ')} won **${g.prize}**!`,
        allowed_mentions: { users: winners },
      });
    }
    return winners;
  }
}

export function createGiveawaysModule(bot: Bot, service: GiveawayService): BotModule {
  const commands: Command[] = [
    {
      name: 'giveaway',
      aliases: ['gstart'],
      description: 'Starts a giveaway.',
      usage: '<duration> <winners> <prize>',
      category: 'Giveaways',
      permission: 'mod',
      module: 'giveaways',
      async run(ctx) {
        const duration = parseDuration(ctx.args[0]);
        const winners = Number(ctx.args[1]);
        const prize = ctx.args.slice(2).join(' ').trim();
        if (!duration || !Number.isInteger(winners) || winners < 1 || winners > 20 || !prize) {
          await ctx.reply(`Example: \`${ctx.prefix}giveaway 1d 1 Cinema voucher\``);
          return;
        }
        await service.start({
          guildId: ctx.guildId,
          channelId: ctx.channelId,
          prize: prize.slice(0, 200),
          description: '',
          winnerCount: winners,
          requiredRoomId: null,
          hostId: ctx.author.id,
          endsAt: Date.now() + duration,
        });
        await bot.rest.deleteMessage(ctx.channelId, ctx.message.id).catch(() => undefined);
        log.info(`Gewinnspiel „${prize}“ für ${formatDuration(duration)} gestartet.`);
      },
    },
    {
      name: 'gend',
      description: 'Ends a giveaway immediately.',
      usage: '<message link> (or as a reply)',
      category: 'Giveaways',
      permission: 'mod',
      module: 'giveaways',
      async run(ctx) {
        const id = parseMessageId(ctx.args[0]) ?? ctx.message.message_reference?.message_id;
        const g = id ? bot.repos.giveaways.byMessage(id) : undefined;
        if (!g || g.guildId !== ctx.guildId || g.ended)
          return void (await ctx.reply('No running giveaway found. Reply to the giveaway or give the link to the message.'));
        await service.end(g);
      },
    },
    {
      name: 'greroll',
      description: 'Draws new winners for an ended giveaway.',
      usage: '<message link> [count]',
      category: 'Giveaways',
      permission: 'mod',
      module: 'giveaways',
      async run(ctx) {
        const id = parseMessageId(ctx.args[0]) ?? ctx.message.message_reference?.message_id;
        const g = id ? bot.repos.giveaways.byMessage(id) : undefined;
        if (!g || g.guildId !== ctx.guildId || !g.ended)
          return void (await ctx.reply('No ended giveaway found. Reply to the giveaway or give the link to the message.'));
        const winners = await service.reroll(g, Math.max(1, Math.min(20, Number(ctx.args[parseMessageId(ctx.args[0]) ? 1 : 0]) || 1)));
        if (!winners.length) await ctx.reply('There are no more entries to draw from.');
      },
    },
  ];

  return {
    name: 'giveaways',
    commands,
    async onTick(now) {
      for (const g of bot.repos.giveaways.due(now)) {
        await service.end(g);
      }
    },
  };
}
