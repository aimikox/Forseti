import type { PolicyKind, PolicyRecommendation } from '@forseti/shared';
import type { Bot } from '../../core/bot.js';
import { COLORS, mention, parseMessageId, parseUserId, plural, truncate } from '../../core/format.js';
import type { BotModule, Command, CommandContext } from '../../core/types.js';
import { MatrixApiError } from '../../matrix/http.js';
import { parseMatrixTo } from '../../matrix/markup.js';
import type { ModerationService } from '../moderation.js';
import { PolicyError, parseRoomRef } from './common.js';
import { redactUser } from './redact.js';
import { kindOfEntity } from './rules.js';
import type { PolicyService } from './service.js';

export { PolicyError } from './common.js';
export { redactUser } from './redact.js';
export { PolicyService } from './service.js';

const ok = (text: string) => ({ boxes: [{ description: `✅ ${text}`, color: COLORS.success }] });
const fail = (text: string) => ({ boxes: [{ description: `❌ ${text}`, color: COLORS.danger }] });

const CONFIRM_MS = 2 * 60_000;
const KIND_LABEL: Record<PolicyKind, string> = { user: 'user', room: 'room', server: 'server' };
const KIND_TITLE: Record<PolicyKind, string> = { user: 'User', room: 'Room', server: 'Server' };

function errorText(err: unknown): string {
  if (err instanceof PolicyError) return err.message;
  if (err instanceof MatrixApiError && err.status === 403) return "I don't have the required permissions for that.";
  if (err instanceof MatrixApiError) return `The Matrix server reported an error (${err.code}: ${err.detail}).`;
  return (err as Error).message;
}

export function createPolicyModule(bot: Bot, policy: PolicyService, moderation: ModerationService): BotModule {
  const pending = new Map<string, { target: string; reason: string; until: number }>();

  const guard = async (ctx: CommandContext, fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (err) {
      await ctx.reply(fail(errorText(err)));
    }
  };

  async function listOverview(ctx: CommandContext): Promise<void> {
    const s = policy.status();
    const line = (l: NonNullable<typeof s.own>) =>
      `**${l.shortcode ?? l.name}** (${l.alias ?? l.roomId}) · ${plural(l.rules.user, 'user')}, ${plural(l.rules.room, 'room')}, ${plural(l.rules.server, 'server')}${l.joined ? '' : ' · ⚠️ not joined'}`;
    const p = ctx.prefix;
    await ctx.reply({
      boxes: [
        {
          title: '📜 Policy lists',
          fields: [
            { name: 'Own list', value: s.own ? line(s.own) : `None yet. Create one with \`${p}policy create <name> [#alias]\`.` },
            { name: 'Subscribed', value: s.watched.length ? s.watched.map(line).join('\n') : 'None' },
            {
              name: 'This space',
              value: ctx.settings.policy.enabled
                ? `Active · bans ${ctx.settings.policy.banUsers ? 'on' : 'off'} · server ACL ${ctx.settings.policy.serverAcl ? 'on' : 'off'}`
                : 'Not active (turn it on in the dashboard)',
            },
          ],
          footer: { text: `${p}policy ban|unban|watch|unwatch|sync` },
          color: COLORS.accent,
        },
      ],
      allowed_mentions: { parse: [] },
    });
  }

  const commands: Command[] = [
    {
      name: 'policy',
      aliases: ['policies', 'banlist'],
      description: 'Manages the policy lists (compatible with Draupnir and Mjölnir): own rules, subscribed lists, sync.',
      usage:
        '[list | ban <entity> [reason] | allow <entity> | unban <entity> | watch <room> | unwatch <room> | create <name> [#alias] [shortcode] | sync]',
      category: 'Policy lists',
      permission: 'admin',
      async run(ctx) {
        const sub = (ctx.args[0] ?? 'list').toLowerCase();
        const arg = ctx.args[1];
        const reason = ctx.args.slice(2).join(' ');
        await guard(ctx, async () => {
          switch (sub) {
            case 'list':
              return listOverview(ctx);
            case 'ban':
            case 'allow': {
              if (!arg)
                return void (await ctx.reply(fail(`Usage: \`${ctx.prefix}policy ${sub} <@user:server | !room | server.tld> [reason]\``)));
              const entity = parseUserId(arg) ?? arg;
              const kind = kindOfEntity(entity);
              const rec: PolicyRecommendation = sub === 'ban' ? 'ban' : 'allow';
              const res = await policy.addRule({ kind, entity, recommendation: rec, reason });
              await ctx.reply(
                ok(`${rec === 'ban' ? 'Ban' : 'Exception'} for ${KIND_LABEL[kind]} \`${res.entity}\` added to the own policy list.`),
              );
              return;
            }
            case 'unban':
            case 'remove': {
              if (!arg) return void (await ctx.reply(fail(`Usage: \`${ctx.prefix}policy unban <entity>\``)));
              const entity = parseUserId(arg) ?? arg;
              const n = await policy.removeEntity(kindOfEntity(entity), entity);
              await ctx.reply(
                n ? ok(`Removed ${plural(n, 'rule')} for \`${entity}\`.`) : fail(`The own list has no rule for \`${entity}\`.`),
              );
              return;
            }
            case 'watch':
            case 'subscribe': {
              const id = await policy.watch(ctx.args.slice(1).join(' '));
              await ctx.reply(ok(`Subscribed to the policy list ${id}. Its rules apply in every space with policy lists turned on.`));
              return;
            }
            case 'unwatch':
            case 'unsubscribe': {
              const ref = parseRoomRef(arg);
              const id = ref?.idOrAlias.startsWith('#') ? (await bot.rest.resolveAlias(ref.idOrAlias)).room_id : ref?.idOrAlias;
              if (!id) return void (await ctx.reply(fail(`Usage: \`${ctx.prefix}policy unwatch <room>\``)));
              await policy.unwatch(id);
              await ctx.reply(ok('Unsubscribed. Bans already made stay in place.'));
              return;
            }
            case 'create': {
              const alias = ctx.args.find((a, i) => i > 0 && a.startsWith('#'));
              const words = ctx.args.slice(1).filter((a) => a !== alias);
              const name = words.join(' ') || 'Forseti policy list';
              const id = await policy.createOwn({ name, alias: alias ? alias.slice(1).split(':')[0]! : '', shortcode: '' });
              await ctx.reply(
                ok(`Own policy list created: ${id}. Other bots can follow it with this room ID${alias ? ` or ${alias}` : ''}.`),
              );
              return;
            }
            case 'sync': {
              const r = await policy.syncNow();
              await ctx.reply(
                ok(
                  `Synced: ${plural(r.banned, 'member')} banned, server ACL updated in ${plural(r.aclRooms, 'room')}.${r.errors.length ? `\n⚠️ ${truncate(r.errors.join('\n'), 800)}` : ''}`,
                ),
              );
              return;
            }
            default:
              await ctx.reply(fail(`Unknown subcommand. See \`${ctx.prefix}help policy\`.`));
          }
        });
      },
    },
    {
      name: 'takedown',
      description:
        'Blocks a room on your homeserver for everyone (removes all local members, purges it and prevents rejoining) and publishes a takedown rule in the own policy list. For a server, all of its rooms are blocked on your homeserver as well. Users are banned via the policy list.',
      usage: '<!room | #alias | link | @user | server.tld> [reason] · then confirm',
      category: 'Policy lists',
      permission: 'admin',
      async run(ctx) {
        const first = ctx.args[0];
        if (!first) return void (await ctx.reply(fail(`Usage: \`${ctx.prefix}takedown <room|user|server> [reason]\``)));
        if (first.toLowerCase() === 'confirm') {
          const p = pending.get(ctx.author.id);
          pending.delete(ctx.author.id);
          if (!p || p.until < Date.now()) return void (await ctx.reply(fail('There is nothing to confirm (or the 2 minutes are over).')));
          await guard(ctx, async () => {
            const e = await policy.takedowns.create(p.target, p.reason, ctx.author.id);
            const state = {
              done: 'done',
              pending:
                e.kind === 'server'
                  ? 'running (rooms of this server are being blocked in the background)'
                  : 'running (Synapse purges the room in the background)',
              failed: 'failed',
              policy: 'only published as a policy',
            }[e.state];
            await ctx.reply({
              boxes: [
                {
                  description: `${e.state === 'failed' ? '❌' : '🔨'} Takedown of \`${e.target}\`: ${state}.${e.error ? `\n⚠️ ${e.error}` : ''}`,
                  color: e.state === 'failed' ? COLORS.danger : COLORS.success,
                },
              ],
              allowed_mentions: { parse: [] },
            });
          });
          return;
        }
        if (first.toLowerCase() === 'cancel') {
          pending.delete(ctx.author.id);
          return void (await ctx.reply(ok('Cancelled.')));
        }
        await guard(ctx, async () => {
          const target = parseUserId(first) ?? first;
          const info = await policy.takedowns.describe(target);
          const reason = ctx.args.slice(1).join(' ');
          pending.set(ctx.author.id, { target, reason, until: Date.now() + CONFIRM_MS });
          const what =
            info.kind === 'room'
              ? `the room **${info.name ?? info.id}** (\`${info.id}\`)${info.local !== null ? ` with ${plural(info.local, 'local member')}` : ''}. Everyone on your homeserver is removed, the room is purged and can no longer be joined.`
              : info.kind === 'user'
                ? `the user \`${info.id}\`. They are banned in every space with policy lists turned on. The rule is published readable, as a takedown and as a ban, so Draupnir and Mjölnir following your list apply it too.`
                : `the server \`${info.id}\`. It is locked out of every room via server ACL in spaces with policy lists turned on. The rule is published readable, as a takedown and as a ban, so Draupnir and Mjölnir following your list apply it too. ${
                    bot.config.matrix.synapseAdmin
                      ? 'On your homeserver, all rooms from its public room directory and all rooms created there are blocked, so nobody from your server can join them. Local members of those rooms are removed and the rooms are purged. New rooms are checked every 30 seconds.'
                      : 'Rooms of this server are not blocked on your homeserver, because the bot is not a Synapse admin (SYNAPSE_ADMIN=true).'
                  }`;
          await ctx.reply({
            boxes: [
              {
                title: '⚠️ Confirm takedown',
                description: `This takes down ${what}${info.ownRoom ? '\n\n**This room belongs to one of your spaces.**' : ''}\n\nConfirm with \`${ctx.prefix}takedown confirm\` within 2 minutes or cancel with \`${ctx.prefix}takedown cancel\`.`,
                color: COLORS.warning,
              },
            ],
            allowed_mentions: { parse: [] },
          });
        });
      },
    },
    {
      name: 'untakedown',
      description:
        'Lifts a takedown: unblocks the room (or all rooms of the server) on your homeserver and removes the rule from the own policy list. Purged messages do not come back.',
      usage: '<!room | @user | server.tld>',
      category: 'Policy lists',
      permission: 'admin',
      async run(ctx) {
        const arg = ctx.args[0];
        if (!arg) return void (await ctx.reply(fail(`Usage: \`${ctx.prefix}untakedown <room|user|server>\``)));
        await guard(ctx, async () => {
          let target = parseUserId(arg) ?? parseRoomRef(arg)?.idOrAlias ?? arg;
          if (target.startsWith('#')) target = (await bot.rest.resolveAlias(target)).room_id;
          const e = await policy.takedowns.lift(target);
          await ctx.reply(ok(`Takedown of \`${e.target}\` lifted.`));
        });
      },
    },
    {
      name: 'whitelist',
      aliases: ['allowlist'],
      description:
        'Manages the whitelist: rooms, users and servers on it are never blocked, banned or locked out, no matter what a policy list or takedown says. It stays local and is not published. Adding an entry lifts what Forseti already blocked because of it.',
      usage: '[list | add <!room | #alias | @user | server.tld> [note] | remove <entry>]',
      category: 'Policy lists',
      permission: 'admin',
      async run(ctx) {
        const sub = (ctx.args[0] ?? 'list').toLowerCase();
        const arg = ctx.args[1];
        await guard(ctx, async () => {
          switch (sub) {
            case 'list': {
              const list = policy.whitelist();
              const line = (w: (typeof list)[number]) =>
                `${KIND_TITLE[w.kind]} \`${w.entity}\`${w.name ? ` (${w.name})` : ''}${w.note ? ` · ${w.note}` : ''}`;
              await ctx.reply({
                boxes: [
                  {
                    title: '🛡️ Whitelist',
                    description: list.length ? truncate(list.map(line).join('\n'), 3500) : 'Empty.',
                    footer: { text: `${ctx.prefix}whitelist add|remove` },
                    color: COLORS.accent,
                  },
                ],
                allowed_mentions: { parse: [] },
              });
              return;
            }
            case 'add': {
              if (!arg)
                return void (await ctx.reply(fail(`Usage: \`${ctx.prefix}whitelist add <!room | #alias | @user | server.tld> [note]\``)));
              const { entry, released } = await policy.addWhitelist(parseUserId(arg) ?? arg, ctx.args.slice(2).join(' '), ctx.author.id);
              const parts = [
                released.takedowns ? `${plural(released.takedowns, 'takedown')} lifted` : '',
                released.rooms ? `${plural(released.rooms, 'room')} unblocked` : '',
                released.bans ? `${plural(released.bans, 'ban')} lifted` : '',
              ].filter(Boolean);
              await ctx.reply(
                ok(`${KIND_TITLE[entry.kind]} \`${entry.entity}\` is now on the whitelist.${parts.length ? ` ${parts.join(', ')}.` : ''}`),
              );
              return;
            }
            case 'remove':
            case 'del': {
              if (!arg) return void (await ctx.reply(fail(`Usage: \`${ctx.prefix}whitelist remove <entry>\``)));
              const entry = await policy.removeWhitelist(parseUserId(arg) ?? arg);
              await ctx.reply(ok(`${KIND_TITLE[entry.kind]} \`${entry.entity}\` removed from the whitelist. The rules apply to it again.`));
              return;
            }
            default:
              await ctx.reply(fail(`Unknown subcommand. See \`${ctx.prefix}help whitelist\`.`));
          }
        });
      },
    },
    {
      name: 'redact',
      aliases: ['purgeuser'],
      description: "Deletes a member's messages in all rooms of this space (or in one room), or a single message via its link.",
      usage: '<@user> [max per room] [#room] · or <message link>',
      category: 'Moderation',
      permission: 'mod',
      async run(ctx) {
        const link = ctx.args[0] ? parseMatrixTo(ctx.args[0].replace(/^<|>$/g, '')) : null;
        const eventId = link?.eventId ?? parseMessageId(ctx.args[0]);
        if (eventId && link) {
          const roomId = link.id.startsWith('#') ? (await bot.rest.resolveAlias(link.id)).room_id : link.id;
          if (!bot.cache.roomsOf(ctx.guildId).includes(roomId))
            return void (await ctx.reply(fail('This message is not in a room of this space.')));
          await guard(ctx, async () => {
            await bot.rest.deleteMessage(roomId, eventId, `Redacted by ${ctx.author.id}`);
            await ctx.reply(ok('Message deleted.'));
          });
          return;
        }
        const userId = parseUserId(ctx.args[0]) ?? ctx.message.mentions?.[0]?.id;
        if (!userId) return void (await ctx.reply(fail(`Usage: \`${ctx.prefix}redact <@user> [max per room] [#room]\``)));
        if (userId === bot.user?.id) return void (await ctx.reply(fail("I won't delete my own messages that way.")));
        const limit = ctx.args
          .slice(1)
          .map(Number)
          .find((n) => Number.isInteger(n) && n > 0);
        const roomArg = ctx.args.slice(1).find((a) => parseRoomRef(a));
        let roomId: string | undefined;
        if (roomArg) {
          const ref = parseRoomRef(roomArg)!;
          roomId = ref.idOrAlias.startsWith('#') ? bot.rooms.resolve(ref.idOrAlias)?.id : ref.idOrAlias;
          if (!roomId || !bot.cache.roomsOf(ctx.guildId).includes(roomId))
            return void (await ctx.reply(fail('This room does not belong to this space.')));
        }
        if (bot.rank(ctx.guildId, userId) >= bot.rank(ctx.guildId, ctx.author.id) && !bot.isOwner(ctx.author.id)) {
          return void (await ctx.reply(fail('You cannot do that to a member with the same or a higher rank.')));
        }
        const where = roomId ? bot.rooms.name(roomId) : 'all rooms of this space';
        await ctx.reply({
          boxes: [{ description: `🧹 Deleting messages of ${mention.user(userId)} in ${where} …`, color: COLORS.accent }],
          allowed_mentions: { parse: [] },
        });
        await guard(ctx, async () => {
          const r = await redactUser(bot, ctx.guildId, userId, { limitPerRoom: limit, roomId, reason: `Redacted by ${ctx.author.id}` });
          await ctx.reply(
            ok(
              `Deleted ${plural(r.deleted, 'message')} of ${mention.user(userId)} in ${plural(r.rooms, 'room')}.${r.failed ? ` ⚠️ ${plural(r.failed, 'room')} could not be cleaned (missing permission or history).` : ''}`,
            ),
          );
          await moderation.logRedact(ctx.guildId, userId, ctx.author.id, r);
        });
      },
    },
  ];

  return {
    name: 'policy',
    commands,
    onRoomState: (roomId, ev) => policy.onRoomState(roomId, ev),
    onRoomLeave: (roomId) => policy.onRoomLeave(roomId),
    onMembership: (guildId, roomId, userId) => policy.onMembership(guildId, roomId, userId),
    onReady: async () => policy.onReady(),
    onTick: async () => policy.takedowns.onTick(),
  };
}
