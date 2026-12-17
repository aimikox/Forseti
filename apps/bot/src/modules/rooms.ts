import type { Bot } from '../core/bot.js';
import { COLORS, mention, parseChannelId, parseMessageId, parseUserId } from '../core/format.js';
import { RoomError } from '../core/roomadmin.js';
import type { BotModule, Command, CommandContext } from '../core/types.js';

const MAX_PINS = 100;

const JOIN_RULE: Record<string, string> = {
  public: 'Public',
  invite: 'Invite only',
  knock: 'On request',
  restricted: 'Space members',
  knock_restricted: 'Space members or on request',
  private: 'Private',
};

export function createRoomsModule(bot: Bot): BotModule {
  const ok = (t: string) => ({ boxes: [{ description: `✅ ${t}`, color: COLORS.success }] });
  const fail = (t: string) => ({ boxes: [{ description: `❌ ${t}`, color: COLORS.danger }] });

  const friendly =
    (run: (ctx: CommandContext) => Promise<void>): Command['run'] =>
    async (ctx) => {
      try {
        await run(ctx);
      } catch (err) {
        if (!(err instanceof RoomError)) throw err;
        await ctx.reply(fail(err.message));
      }
    };

  const powerText = (n: number): string => (n === Infinity ? 'unlimited (creator)' : String(n));

  async function changePins(ctx: CommandContext, done: string, change: (pins: string[], id: string) => string[] | null): Promise<void> {
    const id = parseMessageId(ctx.args[0]) ?? ctx.message.message_reference?.message_id;
    if (!id) return void (await ctx.reply(fail(`Reply to a message or give its link: \`${ctx.prefix}${ctx.commandName} <link>\``)));
    const current = (await bot.rest.getState<{ pinned?: unknown }>(ctx.channelId, 'm.room.pinned_events'))?.pinned;
    const pins = Array.isArray(current) ? current.filter((p): p is string => typeof p === 'string') : [];
    const next = change(pins, id);
    if (next) await bot.rest.setState(ctx.channelId, 'm.room.pinned_events', '', { pinned: next });
    await bot.rest.addReaction(ctx.channelId, ctx.message.id, done);
  }

  const commands: Command[] = [
    {
      name: 'power',
      aliases: ['rechte', 'powerlevel'],
      description: "Shows or sets a member's power level in the whole space (with “here” only in this room).",
      usage: '[@user] [level] [here]',
      category: 'Rooms & permissions',
      permission: 'mod',
      run: friendly(async (ctx) => {
        const userId = parseUserId(ctx.args[0]) ?? ctx.message.mentions?.[0]?.id ?? ctx.author.id;
        const level = ctx.args[1];
        if (level === undefined) {
          const space = bot.cache.guilds.get(ctx.guildId);
          const lines = [`In this room: **${powerText(bot.rooms.powerOf(ctx.channelId, userId))}**`];
          if (space?.isSpace) lines.unshift(`In the space: **${powerText(bot.rooms.powerOf(ctx.guildId, userId))}**`);
          await ctx.reply({
            boxes: [{ title: `Power level of ${bot.displayName(userId)}`, description: lines.join('\n'), color: COLORS.info }],
          });
          return;
        }
        const value = Number(level);
        if (!Number.isInteger(value) || value < 0 || value > 100) {
          await ctx.reply(fail(`Example: \`${ctx.prefix}power @user 50\` (0 = regular member, 50 = moderator, 100 = admin)`));
          return;
        }
        if (userId === bot.user?.id) return void (await ctx.reply(fail("I don't change my own power level.")));
        const own = bot.rank(ctx.guildId, ctx.author.id);
        if (userId === ctx.author.id && value >= own) return void (await ctx.reply(fail("You can't give yourself more rights.")));
        if (userId !== ctx.author.id && bot.rank(ctx.guildId, userId) >= own)
          return void (await ctx.reply(fail("This member's power level is at least as high as yours.")));
        if (value >= own) return void (await ctx.reply(fail(`You can only assign a level below your own (${powerText(own)}).`)));
        if (bot.repos.sanctions.get(ctx.guildId, userId, 'mute'))
          return void (await ctx.reply(fail(`This member is muted. Remove that first with \`${ctx.prefix}unmute\`.`)));

        const here = /^(?:hier|here|raum|room)$/i.test(ctx.args[2] ?? '');
        const rooms = here ? [ctx.channelId] : bot.cache.roomsOf(ctx.guildId);
        // Sich selbst darf man herunterstufen, sonst muss das Ziel unter einem stehen
        const res = await bot.roomAdmin.setPowerIn(rooms, userId, value, userId === ctx.author.id ? Infinity : own);
        const failed = res.failed.length ? `\n⚠️ Failed in: ${res.failed.slice(0, 10).join(', ')}` : '';
        await ctx.reply(
          ok(`${mention.user(userId)} now has power level **${value}** in ${res.rooms} ${res.rooms === 1 ? 'room' : 'rooms'}.${failed}`),
        );
        await bot.log(ctx.guildId, {
          title: 'Power level changed',
          description: `${mention.user(ctx.author.id)} set ${mention.user(userId)} to **${value}** (${here ? `in ${mention.channel(ctx.channelId)}` : 'in the whole space'}).`,
          color: COLORS.info,
        });
      }),
    },
    {
      name: 'mods',
      aliases: ['team'],
      description: 'Shows who is a moderator here.',
      category: 'Rooms & permissions',
      permission: 'everyone',
      async run(ctx) {
        const lines = bot.moderators(ctx.guildId).map((id) => {
          const power = bot.rooms.powerOf(ctx.guildId, id);
          return `${mention.user(id)}${power > 0 ? ` · power level ${powerText(power)}` : ''}`;
        });
        await ctx.reply({
          boxes: [
            {
              title: '🛡️ Moderators',
              description: lines.length ? lines.slice(0, 50).join('\n') : 'There are none yet.',
              color: COLORS.info,
            },
          ],
          allowed_mentions: { parse: [] },
        });
      },
    },
    {
      name: 'invite',
      aliases: ['einladen'],
      description: 'Invites someone to this room (or to another one).',
      usage: '@user [#room]',
      category: 'Rooms & permissions',
      permission: 'mod',
      run: friendly(async (ctx) => {
        const userId = parseUserId(ctx.args[0]);
        if (!userId) return void (await ctx.reply(fail(`Example: \`${ctx.prefix}invite @name:server.tld\``)));
        const target = ctx.args[1];
        const room = target ? bot.rooms.resolve(parseChannelId(target) ?? target) : bot.rooms.rooms.get(ctx.channelId);
        if (!room || !bot.cache.guildsOf(room.id).includes(ctx.guildId))
          return void (await ctx.reply(fail("This room doesn't exist here.")));
        const m = await bot.rest.membership(room.id, userId);
        if (m?.membership === 'join' || m?.membership === 'invite')
          return void (await ctx.reply(
            fail(m.membership === 'join' ? 'This user is already in the room.' : 'This user is already invited.'),
          ));
        if (m?.membership === 'ban') return void (await ctx.reply(fail('This user is banned from the room.')));
        await bot.rest.invite(room.id, userId);
        await ctx.reply(ok(`${mention.user(userId)} was invited to ${mention.channel(room.id)}.`));
      }),
    },
    {
      name: 'topic',
      aliases: ['thema'],
      description: 'Changes the topic of this room.',
      usage: '<text>',
      category: 'Rooms & permissions',
      permission: 'mod',
      run: friendly(async (ctx) => {
        if (!ctx.rest.trim()) return void (await ctx.reply(fail(`Example: \`${ctx.prefix}topic All about photos\``)));
        await bot.roomAdmin.update(ctx.channelId, { topic: ctx.rest.trim().slice(0, 4000) });
        await ctx.reply(ok('The topic was changed.'));
      }),
    },
    {
      name: 'name',
      aliases: ['rename', 'umbenennen'],
      description: 'Renames this room.',
      usage: '<name>',
      category: 'Rooms & permissions',
      permission: 'mod',
      run: friendly(async (ctx) => {
        const name = ctx.rest.trim().slice(0, 255);
        if (!name) return void (await ctx.reply(fail(`Example: \`${ctx.prefix}name Photos\``)));
        await bot.roomAdmin.update(ctx.channelId, { name });
        await ctx.reply(ok(`The room is now called **${name}**.`));
      }),
    },
    {
      name: 'pin',
      aliases: ['anheften'],
      description: 'Pins a message (as a reply to it or with a link).',
      usage: '[message link]',
      category: 'Rooms & permissions',
      permission: 'mod',
      run: (ctx) => changePins(ctx, '📌', (pins, id) => (pins.includes(id) ? null : [...pins, id].slice(-MAX_PINS))),
    },
    {
      name: 'unpin',
      aliases: ['lösen'],
      description: 'Unpins a message.',
      usage: '[message link]',
      category: 'Rooms & permissions',
      permission: 'mod',
      run: (ctx) => changePins(ctx, '✅', (pins, id) => (pins.includes(id) ? pins.filter((p) => p !== id) : null)),
    },
    {
      name: 'roominfo',
      aliases: ['raum', 'rauminfo'],
      description: 'Information about this room.',
      category: 'Rooms & permissions',
      permission: 'everyone',
      async run(ctx) {
        const r = bot.rooms.rooms.get(ctx.channelId);
        if (!r) return;
        await ctx.reply({
          boxes: [
            {
              title: bot.rooms.name(r.id),
              description: r.topic ?? undefined,
              fields: [
                { name: 'Room ID', value: `\`${r.id}\`` },
                ...(r.alias ? [{ name: 'Address', value: `\`${r.alias}\`` }] : []),
                { name: 'Members', value: String(r.joinedCount || (await bot.rest.memberCount(r.id))) },
                { name: 'Access', value: JOIN_RULE[r.joinRule] ?? r.joinRule },
                { name: 'Encrypted', value: r.encryption ? 'Yes' : 'No' },
                { name: 'Room version', value: r.version },
              ],
              color: COLORS.accent,
            },
          ],
        });
      },
    },
  ];

  return { name: 'rooms', commands };
}
