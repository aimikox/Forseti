import type { Ticket } from '@forseti/shared';
import type { Bot } from '../core/bot.js';
import { COLORS, emojiMatches, imageUrl, mention, parseUserId, renderTemplate, renderText } from '../core/format.js';
import type { BotModule, Command, CommandContext } from '../core/types.js';
import { createLogger } from '../logger.js';
import { MatrixApiError } from '../matrix/rest.js';
import type { ApiMessage } from '../matrix/types.js';
import { userVars } from './welcome.js';

const log = createLogger('tickets');

// This many team members are invited directly; Synapse strictly limits invites per room.
const MAX_SUPPORT_INVITES = 30;
const FIRST_INVITES = 8;

const PANEL_KEY = (guildId: string) => `ticket_panel:${guildId}`;

export class TicketService {
  // Users whose ticket room is being created right now (double-click protection)
  private readonly opening = new Set<string>();
  private readonly closing = new Set<string>();

  constructor(private readonly bot: Bot) {}

  supportMembers(guildId: string): string[] {
    const cfg = this.bot.settings(guildId).tickets;
    const ids = [...cfg.supportUserIds, ...(cfg.inviteMods ? this.bot.moderators(guildId) : [])];
    return [...new Set(ids)].filter((u) => u !== this.bot.user?.id).slice(0, MAX_SUPPORT_INVITES);
  }

  isSupport(guildId: string, userId: string): boolean {
    return this.bot.isMod(guildId, userId) || this.bot.settings(guildId).tickets.supportUserIds.includes(userId);
  }

  panelMessage(guildId: string): { channelId: string; messageId: string } | null {
    return this.bot.repos.kv.get(PANEL_KEY(guildId));
  }

  private savePanel(guildId: string, channelId: string, messageId: string): void {
    this.bot.repos.kv.set(PANEL_KEY(guildId), { channelId, messageId });
  }

  async publishPanel(guildId: string): Promise<ApiMessage> {
    const cfg = this.bot.settings(guildId).tickets;
    if (!cfg.panelChannelId) throw new Error('No panel room configured.');
    const vars = { server: this.bot.cache.guilds.get(guildId)?.name ?? '' };
    const content = renderText(cfg.panelText, vars).trim() || `React with ${cfg.panelEmoji.trim()} to open a ticket.`;
    const old = this.panelMessage(guildId);
    if (old) await this.bot.rest.deleteMessage(old.channelId, old.messageId).catch(() => undefined);
    const msg = await this.bot.rest.sendMessage(cfg.panelChannelId, {
      content,
      image: imageUrl(cfg.panelImageUrl, vars),
      msgtype: 'm.text',
    });
    await this.bot.rest.addReaction(cfg.panelChannelId, msg.id, cfg.panelEmoji.trim());
    this.savePanel(guildId, cfg.panelChannelId, msg.id);
    return msg;
  }

  async open(guildId: string, userId: string, sourceChannelId?: string): Promise<{ channelId?: string; error?: string }> {
    const key = `${guildId}|${userId}`;
    if (this.opening.has(key)) return { error: 'Your ticket is being created.' };
    this.opening.add(key);
    try {
      return await this.create(guildId, userId, sourceChannelId);
    } finally {
      this.opening.delete(key);
    }
  }

  private async create(guildId: string, userId: string, sourceChannelId?: string): Promise<{ channelId?: string; error?: string }> {
    const cfg = this.bot.settings(guildId).tickets;
    if (!cfg.enabled) return { error: 'The ticket system is disabled.' };
    if (this.bot.repos.tickets.openCountForUser(guildId, userId) >= cfg.maxOpenPerUser) {
      return { error: 'You already have an open ticket.' };
    }
    const number = this.bot.repos.tickets.nextNumber(guildId);
    const user = this.bot.cache.users.get(userId);
    const name = renderTemplate(cfg.namePattern, {
      number: String(number).padStart(4, '0'),
      'user.name': user?.username ?? userId,
      user: user?.username ?? userId,
    })
      .toLowerCase()
      .replace(/[^\p{L}\p{N}_-]+/gu, '-')
      .slice(0, 90);

    const support = this.supportMembers(guildId).filter((u) => u !== userId);
    const guild = this.bot.cache.guilds.get(guildId);
    const parent = cfg.categoryId && guild?.channels.has(cfg.categoryId) ? cfg.categoryId : guild?.isSpace ? guildId : undefined;
    let channelId: string;
    try {
      channelId = await this.bot.rest.createRoom({
        name,
        topic: `Ticket #${number} by ${user?.displayName ?? userId} (${userId})`,
        invite: [userId, ...support.slice(0, FIRST_INVITES)],
        moderators: support,
        parent,
      });
    } catch (err) {
      log.warn('Ticket-Raum konnte nicht erstellt werden:', err);
      return {
        error:
          err instanceof MatrixApiError && err.status === 403
            ? "The homeserver doesn't allow me to create rooms."
            : 'The ticket room could not be created.',
      };
    }

    this.bot.repos.tickets.create(guildId, number, channelId, userId);
    this.bot.refreshGuilds();
    void (async () => {
      for (const u of support.slice(FIRST_INVITES)) {
        await this.bot.rest
          .invite(channelId, u)
          .catch((err) => log.warn(`Einladung von ${u} ins Ticket fehlgeschlagen:`, (err as Error).message));
      }
    })();
    const vars = {
      ...userVars(this.bot, guildId, { id: userId, username: user?.username ?? userId, avatar: user?.avatar }),
      prefix: this.bot.settings(guildId).general.prefix,
      number,
    };
    const text = renderText(cfg.openMessage, vars).trim();
    const greeting = text.includes(mention.user(userId)) ? text : `${mention.user(userId)} ${text}`;
    const intro = await this.bot.send(channelId, { content: `### Ticket #${number}\n${greeting}`, allowed_mentions: { users: [userId] } });
    if (intro) await this.bot.rest.addReaction(channelId, intro.id, cfg.closeEmoji.trim()).catch(() => undefined);

    await this.bot.log(guildId, {
      title: `Ticket #${number} opened`,
      description: `${mention.user(userId)} → ${mention.channel(channelId)}${sourceChannelId ? ` (from ${mention.channel(sourceChannelId)})` : ''}`,
      color: COLORS.info,
    });
    return { channelId };
  }

  async close(channelId: string, closedBy: string): Promise<boolean> {
    const ticket = this.bot.repos.tickets.byChannel(channelId);
    if (ticket?.status !== 'open' || this.closing.has(channelId)) return false;
    this.closing.add(channelId);
    try {
      await this.finish(ticket, closedBy);
    } finally {
      this.closing.delete(channelId);
    }
    return true;
  }

  private async finish(ticket: Ticket, closedBy: string): Promise<void> {
    const { channelId } = ticket;
    const cfg = this.bot.settings(ticket.guildId).tickets;
    await this.bot.send(channelId, { boxes: [{ description: '🔒 Closing ticket …', color: COLORS.warning }] });

    const transcript = await this.transcript(channelId).catch(() => null);
    this.bot.repos.tickets.close(channelId, closedBy);
    const targetChannel = cfg.transcriptChannelId ?? this.bot.settings(ticket.guildId).general.logChannelId;
    if (targetChannel) {
      const summary = {
        title: `Ticket #${ticket.number} closed`,
        description: `Opened by ${mention.user(ticket.userId)}, closed by ${mention.user(closedBy)}.`,
        color: COLORS.info,
        timestamp: new Date().toISOString(),
      };
      try {
        if (transcript) {
          await this.bot.rest.sendMessage(targetChannel, { boxes: [summary], allowed_mentions: { parse: [] } }, [
            { name: `ticket-${ticket.number}.txt`, data: Buffer.from(transcript, 'utf8'), contentType: 'text/plain' },
          ]);
        } else {
          await this.bot.send(targetChannel, { boxes: [summary], allowed_mentions: { parse: [] } });
        }
      } catch (err) {
        log.warn('Transkript konnte nicht gesendet werden:', (err as Error).message);
      }
    }
    await new Promise((r) => setTimeout(r, 3000));
    this.bot.hiddenRooms.add(channelId);
    const parents = [...this.bot.rooms.rooms.values()].filter((r) => r.isSpace && r.children.has(channelId)).map((r) => r.id);
    await this.bot.rest.closeRoom(channelId, parents, `Ticket #${ticket.number} closed`).catch((err) => {
      log.warn('Ticket-Raum konnte nicht geschlossen werden:', (err as Error).message);
    });
  }

  private async transcript(channelId: string): Promise<string> {
    const all: ApiMessage[] = [];
    let before: string | undefined;
    for (let i = 0; i < 10; i++) {
      const page = await this.bot.rest.getMessages(channelId, { limit: 100, before });
      if (!page.length) break;
      all.push(...page);
      before = page[page.length - 1]!.id;
      if (page.length < 100) break;
    }
    return all
      .reverse()
      .map((m) => {
        const files = (m.attachments ?? []).map((a) => ` [File: ${a.filename} ${a.url}]`).join('');
        return `[${new Date(m.timestamp).toLocaleString('en-GB', { timeZone: process.env.TZ || undefined })}] ${this.bot.displayName(m.author.id)} (${m.author.id}): ${m.content}${files}`;
      })
      .join('\n');
  }
}

export function createTicketsModule(bot: Bot, service: TicketService): BotModule {
  const fail = (t: string) => ({ boxes: [{ description: `❌ ${t}`, color: COLORS.danger }] });

  const inTicket = async (ctx: CommandContext) => {
    const ticket = bot.repos.tickets.byChannel(ctx.channelId);
    if (!ticket) await ctx.reply(fail('This is not a ticket room.'));
    return ticket;
  };

  const commands: Command[] = [
    {
      name: 'ticket',
      aliases: ['new'],
      description: 'Opens a new support ticket.',
      category: 'Tickets',
      permission: 'everyone',
      module: 'tickets',
      async run(ctx) {
        const res = await service.open(ctx.guildId, ctx.author.id, ctx.channelId);
        await ctx.reply(
          res.error
            ? fail(res.error)
            : { boxes: [{ description: `🎫 Your ticket: ${mention.channel(res.channelId!)}`, color: COLORS.success }] },
        );
      },
    },
    {
      name: 'close',
      description: 'Closes the current ticket.',
      category: 'Tickets',
      permission: 'everyone',
      module: 'tickets',
      async run(ctx) {
        const ticket = await inTicket(ctx);
        if (!ticket) return;
        if (ticket.userId !== ctx.author.id && !service.isSupport(ctx.guildId, ctx.author.id)) {
          await ctx.reply(fail('Only the creator or the team can close the ticket.'));
          return;
        }
        await service.close(ctx.channelId, ctx.author.id);
      },
    },
    {
      name: 'tadd',
      description: 'Adds a member to the ticket.',
      usage: '@user',
      category: 'Tickets',
      permission: 'everyone',
      module: 'tickets',
      async run(ctx) {
        const ticket = await inTicket(ctx);
        if (!ticket) return;
        if (!service.isSupport(ctx.guildId, ctx.author.id)) return void (await ctx.reply(fail('Only the team can add members.')));
        const userId = parseUserId(ctx.args[0]);
        if (!userId) return void (await ctx.reply(fail('Please name a member.')));
        const current = await bot.rest.membership(ctx.channelId, userId);
        if (current?.membership === 'join' || current?.membership === 'invite')
          return void (await ctx.reply(fail('This member is already here.')));
        await bot.rest.invite(ctx.channelId, userId);
        await ctx.reply({ boxes: [{ description: `✅ ${mention.user(userId)} was invited.`, color: COLORS.success }] });
      },
    },
    {
      name: 'tremove',
      description: 'Removes a member from the ticket.',
      usage: '@user',
      category: 'Tickets',
      permission: 'everyone',
      module: 'tickets',
      async run(ctx) {
        const ticket = await inTicket(ctx);
        if (!ticket) return;
        if (!service.isSupport(ctx.guildId, ctx.author.id)) return void (await ctx.reply(fail('Only the team can remove members.')));
        const userId = parseUserId(ctx.args[0]);
        if (!userId || userId === ticket.userId) return void (await ctx.reply(fail('Invalid member.')));
        await bot.rest.kick(ctx.channelId, userId, 'Removed from the ticket');
        await ctx.reply({ boxes: [{ description: `✅ ${mention.user(userId)} was removed.`, color: COLORS.success }] });
      },
    },
    {
      name: 'ticketpanel',
      description: 'Sends the ticket panel to the configured room.',
      category: 'Tickets',
      permission: 'mod',
      module: 'tickets',
      async run(ctx) {
        try {
          await service.publishPanel(ctx.guildId);
          await ctx.reply({ boxes: [{ description: '✅ The ticket panel was sent.', color: COLORS.success }] });
        } catch (err) {
          await ctx.reply(fail((err as Error).message));
        }
      },
    },
  ];

  return {
    name: 'tickets',
    commands,

    async onReactionAdd(e) {
      const cfg = bot.settings(e.guild_id).tickets;
      if (!cfg.enabled) return;

      const panel = service.panelMessage(e.guild_id);
      if (panel && panel.messageId === e.message_id) {
        await bot.rest.removeUserReaction(e.channel_id, e.message_id, e.emoji.name ?? '', e.user_id).catch(() => undefined);
        if (!emojiMatches(cfg.panelEmoji, e.emoji)) return;
        const res = await service.open(e.guild_id, e.user_id);
        if (res.error) {
          const msg = await bot.send(e.channel_id, { content: `${mention.user(e.user_id)} ${res.error}` });
          if (msg) bot.deleteLater(e.channel_id, msg.id, 8000);
        }
        return;
      }

      if (emojiMatches(cfg.closeEmoji, e.emoji)) {
        const ticket = bot.repos.tickets.byChannel(e.channel_id);
        if (!ticket) return;
        if (ticket.userId === e.user_id || service.isSupport(e.guild_id, e.user_id)) await service.close(e.channel_id, e.user_id);
      }
    },
  };
}
