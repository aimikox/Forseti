import type { InfractionType } from '@forseti/shared';
import type { Bot } from '../core/bot.js';
import { formatDuration, parseDuration } from '../core/duration.js';
import { COLORS, mention, parseUserId, plural, truncate } from '../core/format.js';
import { NothingToDo, type SanctionResult } from '../core/sanctions.js';
import type { BotModule, Command, CommandContext } from '../core/types.js';
import { createLogger } from '../logger.js';
import { MatrixApiError } from '../matrix/rest.js';

const log = createLogger('moderation');

export type PunishAction = 'warn' | 'mute' | 'kick' | 'ban';

const ACTION_LABEL: Record<InfractionType, string> = {
  warn: 'Warning',
  automod: 'Auto-Mod',
  mute: 'Mute',
  unmute: 'Mute removed',
  kick: 'Kick',
  ban: 'Ban',
  unban: 'Ban lifted',
};

const ACTION_COLOR: Record<InfractionType, number> = {
  warn: COLORS.warning,
  automod: COLORS.warning,
  mute: 0xe67e22,
  unmute: COLORS.success,
  kick: 0xe67e22,
  ban: COLORS.danger,
  unban: COLORS.success,
};

const MAX_DURATION = 3650 * 86_400_000;

export class ModerationService {
  constructor(private readonly bot: Bot) {}

  async punish(opts: {
    guildId: string;
    userId: string;
    moderatorId: string;
    action: PunishAction;
    reason: string;
    durationMs?: number;
    automod?: boolean;
  }): Promise<{ ok: boolean; error?: string }> {
    const { guildId, userId, moderatorId, action, reason } = opts;
    const durationMs = opts.durationMs ? Math.min(opts.durationMs, MAX_DURATION) : undefined;
    const settings = this.bot.settings(guildId);
    const guildName = this.bot.cache.guilds.get(guildId)?.name ?? 'this space';
    const fullReason = reason || 'No reason given';

    let result: SanctionResult | null = null;
    try {
      switch (action) {
        case 'warn':
          break;
        case 'mute':
          result = await this.bot.sanctions.mute(guildId, userId, Date.now() + (durationMs ?? 600_000));
          break;
        case 'kick':
          result = await this.bot.sanctions.kick(guildId, userId, fullReason);
          break;
        case 'ban':
          result = await this.bot.sanctions.ban(guildId, userId, {
            reason: fullReason,
            until: durationMs ? Date.now() + durationMs : null,
            redactSince: Date.now() - 3_600_000,
          });
          break;
      }
    } catch (err) {
      const error =
        err instanceof MatrixApiError && err.status === 403
          ? "I don't have the permissions (or the member's power level is at least as high as mine)."
          : (err as Error).message;
      log.warn(`${action} für ${userId} fehlgeschlagen:`, error);
      return { ok: false, error };
    }

    // Erst handeln, dann Bescheid geben: eine Direktnachricht braucht in Matrix keinen gemeinsamen Raum
    // und das Anlegen des Raums würde die Strafe nur verzögern
    if (settings.general.dmOnPunish) {
      const verb = {
        warn: 'were warned',
        mute: `were muted for ${formatDuration(durationMs ?? 0)}`,
        kick: 'were kicked',
        ban: durationMs ? `were banned for ${formatDuration(durationMs)}` : 'were banned',
      }[action];
      void this.bot.sendDm(userId, {
        boxes: [{ description: `You ${verb} in **${guildName}**.\n**Reason:** ${fullReason}`, color: ACTION_COLOR[action] }],
      });
    }

    const type: InfractionType = opts.automod && action === 'warn' ? 'automod' : action;
    const infraction = this.bot.repos.infractions.add(guildId, userId, moderatorId, type, fullReason);
    await this.logAction(guildId, type, userId, moderatorId, fullReason, durationMs, infraction.id, result);

    if (action === 'warn') await this.checkEscalation(guildId, userId);
    return { ok: true };
  }

  async checkEscalation(guildId: string, userId: string): Promise<void> {
    const settings = this.bot.settings(guildId);
    if (!settings.automod.enabled || !settings.automod.escalation.length) return;
    const count = this.bot.repos.infractions.activeWarnings(guildId, userId);
    const step = [...settings.automod.escalation].sort((a, b) => b.warnings - a.warnings).find((s) => s.warnings === count);
    if (!step) return;
    await this.punish({
      guildId,
      userId,
      moderatorId: this.bot.user?.id ?? '0',
      action: step.action,
      reason: `Automatic: reached ${count} warnings`,
      durationMs: step.muteMinutes * 60_000,
    });
  }

  async unmute(guildId: string, userId: string, moderatorId: string, reason: string): Promise<void> {
    const result = await this.bot.sanctions.unmute(guildId, userId);
    this.bot.repos.infractions.add(guildId, userId, moderatorId, 'unmute', reason);
    await this.logAction(guildId, 'unmute', userId, moderatorId, reason, undefined, undefined, result);
  }

  async unban(guildId: string, userId: string, moderatorId: string, reason: string): Promise<void> {
    const result = await this.bot.sanctions.unban(guildId, userId, reason);
    this.bot.repos.infractions.add(guildId, userId, moderatorId, 'unban', reason);
    await this.logAction(guildId, 'unban', userId, moderatorId, reason, undefined, undefined, result);
  }

  async logRedact(
    guildId: string,
    userId: string,
    moderatorId: string,
    r: { deleted: number; rooms: number; failed: number },
  ): Promise<void> {
    await this.bot.log(guildId, {
      title: '🧹 Messages deleted',
      color: COLORS.warning,
      fields: [
        { name: 'Member', value: `${mention.user(userId)} (${userId})`, inline: true },
        { name: 'Moderator', value: moderatorId === this.bot.user?.id ? 'Dashboard' : mention.user(moderatorId), inline: true },
        {
          name: 'Deleted',
          value: `${plural(r.deleted, 'message')} in ${plural(r.rooms, 'room')}${r.failed ? ` (${r.failed} failed)` : ''}`,
        },
      ],
    });
  }

  async logAction(
    guildId: string,
    type: InfractionType,
    userId: string,
    moderatorId: string,
    reason: string,
    durationMs?: number,
    caseId?: number,
    result?: SanctionResult | null,
  ): Promise<void> {
    const fields = [
      { name: 'Member', value: `${mention.user(userId)} (${userId})`, inline: true },
      { name: 'Moderator', value: moderatorId === this.bot.user?.id ? 'Auto-Mod' : mention.user(moderatorId), inline: true },
      { name: 'Reason', value: truncate(reason, 1024) },
    ];
    if (durationMs) fields.splice(2, 0, { name: 'Duration', value: formatDuration(durationMs), inline: true });
    if (result?.failed.length) fields.push({ name: '⚠️ Failed in', value: truncate(result.failed.join(', '), 1024) });
    await this.bot.log(guildId, {
      title: `${ACTION_LABEL[type]}${caseId ? ` · Case #${caseId}` : ''}`,
      color: ACTION_COLOR[type],
      fields,
    });
  }
}

// Befehle

function parseTargetAndReason(ctx: CommandContext): { userId: string | null; reason: string } {
  const userId = parseUserId(ctx.args[0]) ?? ctx.message.mentions?.[0]?.id ?? null;
  const reason = ctx.rest.replace(/^\S+\s*/, '').trim();
  return { userId, reason };
}

const ok = (text: string) => ({ boxes: [{ description: `✅ ${text}`, color: COLORS.success }] });
const fail = (text: string) => ({ boxes: [{ description: `❌ ${text}`, color: COLORS.danger }] });

const MAX_PURGE = 500;

export function createModerationModule(bot: Bot, service: ModerationService): BotModule {
  // Matrix kennt kein Sammel-Löschen, jede Nachricht wird einzeln entfernt.
  async function deleteMessages(channelId: string, ids: string[]): Promise<number> {
    let deleted = 0;
    for (const id of ids) {
      try {
        await bot.rest.deleteMessage(channelId, id);
        deleted++;
      } catch (err) {
        if (err instanceof MatrixApiError && err.status === 403) break; // keine Rechte, weitere Versuche sinnlos
      }
    }
    return deleted;
  }

  async function lift(ctx: CommandContext, fn: () => Promise<void>, done: string): Promise<void> {
    try {
      await fn();
    } catch (err) {
      if (!(err instanceof NothingToDo)) throw err;
      await ctx.reply(fail(err.message));
      return;
    }
    await ctx.reply(ok(done));
  }

  async function guardTarget(ctx: CommandContext, userId: string | null): Promise<boolean> {
    if (!userId) {
      await ctx.reply(fail(`Please name a member. Example: \`${ctx.prefix}${ctx.commandName} @user reason\``));
      return false;
    }
    if (userId === ctx.author.id) {
      await ctx.reply(fail("You can't do that to yourself."));
      return false;
    }
    if (userId === bot.user?.id) {
      await ctx.reply(fail('Nice try. 😄'));
      return false;
    }
    if (bot.rank(ctx.guildId, userId) >= bot.rank(ctx.guildId, ctx.author.id)) {
      await ctx.reply(fail("This member's power level is at least as high as yours."));
      return false;
    }
    return true;
  }

  const simple =
    (action: PunishAction, label: string): Command['run'] =>
    async (ctx) => {
      const { userId, reason } = parseTargetAndReason(ctx);
      if (!(await guardTarget(ctx, userId))) return;
      const res = await service.punish({ guildId: ctx.guildId, userId: userId!, moderatorId: ctx.author.id, action, reason });
      await ctx.reply(
        res.ok ? ok(`${mention.user(userId!)} ${label}.${reason ? ` Reason: ${reason}` : ''}`) : fail(res.error ?? 'Failed.'),
      );
    };

  const commands: Command[] = [
    {
      name: 'warn',
      description: 'Warns a member.',
      usage: '@user [reason]',
      category: 'Moderation',
      permission: 'mod',
      run: simple('warn', 'was warned'),
    },
    {
      name: 'kick',
      description: 'Kicks a member from all rooms of the space.',
      usage: '@user [reason]',
      category: 'Moderation',
      permission: 'mod',
      run: simple('kick', 'was kicked'),
    },
    {
      name: 'mute',
      aliases: ['timeout'],
      description: 'Mutes a member in all rooms.',
      usage: '@user <duration, e.g. 10m/2h/1d> [reason]',
      category: 'Moderation',
      permission: 'mod',
      async run(ctx) {
        const userId = parseUserId(ctx.args[0]) ?? ctx.message.mentions?.[0]?.id ?? null;
        if (!(await guardTarget(ctx, userId))) return;
        const duration = parseDuration(ctx.args[1]);
        if (!duration) {
          await ctx.reply(fail(`Please give a duration, e.g. \`${ctx.prefix}mute @user 30m Spam\`.`));
          return;
        }
        const reason = ctx.args.slice(2).join(' ');
        const res = await service.punish({
          guildId: ctx.guildId,
          userId: userId!,
          moderatorId: ctx.author.id,
          action: 'mute',
          reason,
          durationMs: duration,
        });
        await ctx.reply(res.ok ? ok(`${mention.user(userId!)} is muted for ${formatDuration(duration)}.`) : fail(res.error ?? 'Failed.'));
      },
    },
    {
      name: 'unmute',
      aliases: ['untimeout'],
      description: 'Removes a mute.',
      usage: '@user [reason]',
      category: 'Moderation',
      permission: 'mod',
      async run(ctx) {
        const { userId, reason } = parseTargetAndReason(ctx);
        if (!userId) return void (await ctx.reply(fail('Please name a member.')));
        await lift(
          ctx,
          () => service.unmute(ctx.guildId, userId, ctx.author.id, reason || 'Lifted'),
          `${mention.user(userId)} is no longer muted.`,
        );
      },
    },
    {
      name: 'ban',
      description: 'Bans a member (optionally for a limited time).',
      usage: '@user [duration] [reason]',
      category: 'Moderation',
      permission: 'mod',
      async run(ctx) {
        const userId = parseUserId(ctx.args[0]) ?? ctx.message.mentions?.[0]?.id ?? null;
        if (!(await guardTarget(ctx, userId))) return;
        const duration = parseDuration(ctx.args[1]);
        const reason = ctx.args.slice(duration ? 2 : 1).join(' ');
        const res = await service.punish({
          guildId: ctx.guildId,
          userId: userId!,
          moderatorId: ctx.author.id,
          action: 'ban',
          reason,
          durationMs: duration ?? undefined,
        });
        await ctx.reply(
          res.ok
            ? ok(`${mention.user(userId!)} was banned${duration ? ` for ${formatDuration(duration)}` : ''}.`)
            : fail(res.error ?? 'Failed.'),
        );
      },
    },
    {
      name: 'unban',
      description: 'Lifts a ban.',
      usage: '<@name:server> [reason]',
      category: 'Moderation',
      permission: 'mod',
      async run(ctx) {
        const { userId, reason } = parseTargetAndReason(ctx);
        if (!userId) return void (await ctx.reply(fail('Please give the Matrix ID (@name:server).')));
        await lift(ctx, () => service.unban(ctx.guildId, userId, ctx.author.id, reason || 'Unbanned'), `The ban for ${userId} was lifted.`);
      },
    },
    {
      name: 'warnings',
      aliases: ['infractions', 'verwarnungen'],
      description: "Shows a member's moderation entries.",
      usage: '@user',
      category: 'Moderation',
      permission: 'mod',
      async run(ctx) {
        const userId = parseUserId(ctx.args[0]) ?? ctx.message.mentions?.[0]?.id ?? null;
        if (!userId) return void (await ctx.reply(fail('Please name a member.')));
        const list = bot.repos.infractions.forUser(ctx.guildId, userId);
        const active = bot.repos.infractions.activeWarnings(ctx.guildId, userId);
        const lines = list
          .slice(0, 15)
          .map(
            (i) =>
              `${i.active ? '' : '~~'}\`#${i.id}\` **${ACTION_LABEL[i.type]}** <t:${Math.floor(i.createdAt / 1000)}:d> ${truncate(i.reason, 80)}${i.active ? '' : '~~'}`,
          );
        await ctx.reply({
          boxes: [
            {
              title: `Entries for ${bot.displayName(userId)}`,
              description: lines.length ? lines.join('\n') : 'No entries. 🎉',
              footer: { text: `${plural(active, 'active warning')} · ${plural(list.length, 'entry', 'entries')} in total` },
              color: COLORS.info,
            },
          ],
        });
      },
    },
    {
      name: 'delwarn',
      aliases: ['unwarn'],
      description: 'Removes a warning (case number).',
      usage: '<case no.>',
      category: 'Moderation',
      permission: 'mod',
      async run(ctx) {
        const id = Number(ctx.args[0]?.replace('#', ''));
        if (!Number.isInteger(id) || !bot.repos.infractions.deactivate(ctx.guildId, id)) {
          return void (await ctx.reply(fail('Case not found.')));
        }
        await ctx.reply(ok(`Case #${id} was deactivated.`));
      },
    },
    {
      name: 'clearwarns',
      description: "Clears all of a member's warnings.",
      usage: '@user',
      category: 'Moderation',
      permission: 'mod',
      async run(ctx) {
        const userId = parseUserId(ctx.args[0]) ?? ctx.message.mentions?.[0]?.id ?? null;
        if (!userId) return void (await ctx.reply(fail('Please name a member.')));
        const n = bot.repos.infractions.clearWarnings(ctx.guildId, userId);
        await ctx.reply(ok(`Cleared ${plural(n, 'warning')} of ${mention.user(userId)}.`));
      },
    },
    {
      name: 'del',
      aliases: ['purge', 'clear'],
      description: `Deletes the latest messages in the room (max. ${MAX_PURGE}), optionally only from one user.`,
      usage: '<count> [@user]',
      category: 'Moderation',
      permission: 'mod',
      async run(ctx) {
        const requested = Number(ctx.args[0]);
        if (!Number.isInteger(requested) || requested < 1) {
          return void (await ctx.reply(fail(`Example: \`${ctx.prefix}del 20\` or \`${ctx.prefix}del 50 @user\``)));
        }
        const amount = Math.min(MAX_PURGE, requested);
        const filterUser = parseUserId(ctx.args[1]);

        await bot.rest.deleteMessage(ctx.channelId, ctx.message.id).catch(() => undefined);

        const targets = (
          await bot.rest.getMessages(ctx.channelId, { limit: amount, before: ctx.message.id, sender: filterUser ?? undefined })
        ).map((m) => m.id);
        if (!targets.length) {
          const msg = await bot.send(ctx.channelId, fail('No matching messages found.'));
          if (msg) bot.deleteLater(ctx.channelId, msg.id, 5000);
          return;
        }

        const deleted = await deleteMessages(ctx.channelId, targets);
        const skipped = targets.length - deleted;
        const msg = await bot.send(
          ctx.channelId,
          ok(`🧹 Deleted ${plural(deleted, 'message')}.${skipped ? ` ${skipped} could not be deleted.` : ''}`),
        );
        if (msg) bot.deleteLater(ctx.channelId, msg.id, 5000);
        await bot.log(ctx.guildId, {
          title: 'Messages deleted',
          description: `${mention.user(ctx.author.id)} deleted ${plural(deleted, 'message')} in ${mention.channel(ctx.channelId)}${filterUser ? ` (only from ${mention.user(filterUser)})` : ''}.`,
          color: COLORS.info,
        });
      },
    },
  ];

  return { name: 'moderation', commands };
}
