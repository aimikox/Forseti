import {
  POWER_ACTIONS,
  type PowerAction,
  type RoomCreate,
  type RoomDetail,
  type RoomInfo,
  type RoomMember,
  type RoomUpdate,
  type ServerRoom,
} from '@forseti/shared';
import { createLogger } from '../logger.js';
import { MatrixApiError, serverOf } from '../matrix/rest.js';
import { type PowerLevels, type RoomState, UNLIMITED_POWER } from '../matrix/rooms.js';
import type { MatrixId } from '../matrix/types.js';
import type { Bot } from './bot.js';
import type { SanctionResult } from './sanctions.js';

const log = createLogger('rooms');

const MAX_MEMBERS = 500;

const num = (v: unknown): number | undefined =>
  (typeof v === 'number' || typeof v === 'string') && Number.isFinite(Number(v)) ? Number(v) : undefined;
const finite = (n: number): number => Math.min(n, UNLIMITED_POWER);

const POWER_DEFAULTS: Record<PowerAction, number> = {
  users_default: 0,
  events_default: 0,
  state_default: 50,
  invite: 0,
  redact: 50,
  kick: 50,
  ban: 50,
  'notifications.room': 50,
};

const readPower = (p: PowerLevels | null, action: PowerAction): number =>
  num(action === 'notifications.room' ? p?.notifications?.room : p?.[action]) ?? POWER_DEFAULTS[action];

export class RoomError extends Error {}

export class RoomAdmin {
  constructor(private readonly bot: Bot) {}

  private get me(): MatrixId {
    if (!this.bot.user) throw new RoomError('The bot is not connected.');
    return this.bot.user.id;
  }

  require(roomId: MatrixId): RoomState {
    const room = this.bot.rooms.rooms.get(roomId);
    if (!room) throw new RoomError('The bot is not in this room.');
    return room;
  }

  // Einladungen & Power-Level (Befehle, Module)

  async invite(rooms: MatrixId[], userId: MatrixId, reason: string): Promise<void> {
    for (const room of rooms) {
      try {
        const m = await this.bot.rest.membership(room, userId);
        if (!m || m.membership === 'leave' || m.membership === 'knock') await this.bot.rest.invite(room, userId, reason);
      } catch (err) {
        log.warn(`Einladung von ${userId} in „${this.bot.rooms.name(room)}“ fehlgeschlagen:`, (err as Error).message);
      }
    }
  }

  // Setzt das Power-Level in mehreren Räumen; Räume, in denen der Nutzer schon `limit` oder mehr hat, bleiben unangetastet.
  setPowerIn(rooms: MatrixId[], userId: MatrixId, level: number, limit: number): Promise<SanctionResult> {
    return this.bot.sanctions.serial(userId, () =>
      this.bot.sanctions.each(rooms, async (room) => {
        if (this.bot.rooms.powerOf(room, userId) >= limit) throw new RoomError("This member's power level is at least as high as yours.");
        await this.bot.rest.setUserPower(room, userId, level);
        return true;
      }),
    );
  }

  // Hebt das Power-Level in allen Räumen eines Space an, senkt es aber nie (auch keine Stummschaltung aufheben).
  async raisePower(guildId: MatrixId, userId: MatrixId, level: number): Promise<void> {
    const rooms = this.bot.cache.roomsOf(guildId).filter((r) => {
      const now = this.bot.rooms.powerOf(r, userId);
      return now >= 0 && now < level;
    });
    if (!rooms.length) return;
    await this.bot.sanctions
      .serial(userId, () =>
        this.bot.sanctions.each(rooms, async (room) => {
          await this.bot.rest.setUserPower(room, userId, level);
          return true;
        }),
      )
      .catch((err) => log.warn(`Power-Level ${level} für ${userId} konnte nicht gesetzt werden:`, (err as Error).message));
  }

  // Übersicht

  info(roomId: MatrixId): RoomInfo {
    const r = this.require(roomId);
    const botPower = this.bot.rooms.powerOf(roomId, this.me);
    const missing = (['invite', 'redact', 'kick', 'ban', 'state_default'] as const).filter(
      (a) => !(r.isSpace && a === 'redact') && botPower < readPower(r.power, a),
    );
    return {
      id: r.id,
      name: this.bot.rooms.name(r.id),
      alias: r.alias,
      topic: r.topic,
      avatarUrl: this.bot.cdn.web(r.avatar),
      isSpace: r.isSpace,
      isDirect: r.direct || this.bot.rest.directRoomIds().has(r.id),
      encrypted: !!r.encryption,
      members: r.joinedCount,
      version: r.version,
      joinRule: r.joinRule,
      historyVisibility: r.historyVisibility,
      spaceIds: this.bot.rooms.parentsOf(r.id).map((s) => s.id),
      settingsFrom: this.bot.cache.channelGuild.get(r.id) ?? null,
      settingsOptions: this.bot.cache.guildsOf(r.id),
      joined: true,
      botPower: finite(botPower),
      missing,
      canEdit: botPower >= Math.max(this.bot.rooms.required(roomId, 'm.room.power_levels'), this.bot.rooms.required(roomId, 'm.room.name')),
    };
  }

  // Alle Räume des Bots, dazu Räume der angegebenen Spaces, in denen er (noch) nicht ist
  async list(guildIds: MatrixId[]): Promise<RoomInfo[]> {
    const rooms = [...this.bot.rooms.rooms.keys()].map((id) => this.info(id));
    const known = new Map(rooms.map((r) => [r.id, r]));
    const done = new Set<MatrixId>();
    for (const guildId of guildIds) {
      const spaces = [guildId, ...this.bot.cache.roomsOf(guildId)]
        .map((id) => this.bot.rooms.rooms.get(id))
        .filter((r): r is RoomState => !!r?.isSpace);
      const unknown = new Map<MatrixId, MatrixId[]>();
      for (const s of spaces) {
        for (const id of s.children.keys())
          if (!known.has(id) && !done.has(id) && id !== s.id) unknown.set(id, [...new Set([...(unknown.get(id) ?? []), s.id])]);
      }
      if (!unknown.size) continue;
      const names = new Map((await this.bot.rest.hierarchy(guildId).catch(() => [])).map((h) => [h.room_id, h]));
      for (const [id, spaceIds] of unknown) {
        done.add(id);
        const h = names.get(id);
        rooms.push({
          id,
          name: h?.name ?? h?.canonical_alias ?? id,
          alias: h?.canonical_alias ?? null,
          topic: h?.topic ?? null,
          avatarUrl: this.bot.cdn.web(h?.avatar_url),
          isSpace: h?.room_type === 'm.space',
          isDirect: false,
          encrypted: false,
          members: h?.num_joined_members ?? 0,
          version: '',
          joinRule: h?.join_rule ?? '',
          historyVisibility: '',
          spaceIds,
          settingsFrom: null,
          settingsOptions: [],
          joined: false,
          botPower: 0,
          missing: [],
          canEdit: false,
        });
      }
    }
    return rooms;
  }

  async detail(roomId: MatrixId): Promise<RoomDetail> {
    const r = this.require(roomId);
    const order: RoomMember['membership'][] = ['join', 'knock', 'invite', 'ban'];
    const all = (await this.bot.rest.allMembers(roomId))
      .filter((m): m is typeof m & { membership: RoomMember['membership'] } => (order as string[]).includes(m.membership))
      .map((m): RoomMember => {
        const known = this.bot.cache.users.get(m.userId);
        return {
          userId: m.userId,
          username: m.name ?? this.bot.displayName(m.userId),
          avatarUrl: this.bot.cdn.web(m.avatar ?? known?.avatar),
          membership: m.membership,
          power: finite(this.bot.rooms.powerOf(roomId, m.userId)),
          explicit: r.power?.users?.[m.userId] !== undefined,
          creator: r.privilegedCreators.includes(m.userId),
        };
      })
      .sort(
        (a, b) => order.indexOf(a.membership) - order.indexOf(b.membership) || b.power - a.power || a.username.localeCompare(b.username),
      );
    return {
      ...this.info(roomId),
      members: all.filter((m) => m.membership === 'join').length,
      memberList: all.slice(0, MAX_MEMBERS),
      truncated: all.length > MAX_MEMBERS,
      power: Object.fromEntries(POWER_ACTIONS.map((a) => [a, readPower(r.power, a)])) as Record<PowerAction, number>,
      synapseAdmin: this.bot.config.matrix.synapseAdmin,
    };
  }

  // Ändern

  async update(roomId: MatrixId, input: RoomUpdate): Promise<void> {
    const r = this.require(roomId);
    const set = (type: string, content: unknown) => this.bot.rest.setState(roomId, type, '', content);
    const version = Number(r.version);
    if (input.joinRule && input.joinRule !== r.joinRule) {
      if (input.joinRule === 'restricted') {
        if (version < 8) throw new RoomError(`Room version ${r.version} doesn't support “Space members” yet (8 or newer is required).`);
        const parents = this.bot.rooms.parentsOf(roomId);
        if (!parents.length) throw new RoomError("The room doesn't belong to a space.");
        await set('m.room.join_rules', {
          join_rule: 'restricted',
          allow: parents.map((p) => ({ type: 'm.room_membership', room_id: p.id })),
        });
      } else {
        if (input.joinRule === 'knock' && version < 7)
          throw new RoomError(`Room version ${r.version} doesn't support asking to join yet (7 or newer is required).`);
        await set('m.room.join_rules', { join_rule: input.joinRule });
      }
      r.joinRule = input.joinRule;
    }
    if (input.name !== undefined && input.name !== r.name) {
      await set('m.room.name', { name: input.name });
      r.name = input.name;
      this.bot.refreshGuilds();
    }
    if (input.topic !== undefined && input.topic !== (r.topic ?? '')) {
      await set('m.room.topic', { topic: input.topic });
      r.topic = input.topic || null;
    }
    if (input.historyVisibility && input.historyVisibility !== r.historyVisibility) {
      await set('m.room.history_visibility', { history_visibility: input.historyVisibility });
      r.historyVisibility = input.historyVisibility;
    }
    if (input.encrypted && !r.encryption) {
      if (r.isSpace) throw new RoomError("Spaces can't be encrypted.");
      if (!this.bot.rest.crypto) throw new RoomError("The bot couldn't read the room afterwards, because its encryption is turned off.");
      await set('m.room.encryption', { algorithm: 'm.megolm.v1.aes-sha2' });
      r.encryption = { algorithm: 'm.megolm.v1.aes-sha2' };
    }
  }

  async setLevels(roomId: MatrixId, input: Partial<Record<PowerAction, number>>): Promise<void> {
    this.require(roomId);
    await this.bot.rest.changePower(roomId, (current) => {
      const next: PowerLevels = { ...current };
      for (const a of POWER_ACTIONS) {
        const level = input[a];
        if (level === undefined || level === readPower(current, a)) continue;
        if (a === 'notifications.room') next.notifications = { ...next.notifications, room: level };
        else next[a] = level;
      }
      return next;
    });
  }

  async setUserPower(roomId: MatrixId, userId: MatrixId, level: number | null): Promise<void> {
    const r = this.require(roomId);
    if (r.privilegedCreators.includes(userId)) throw new RoomError("Creators have unlimited rights in this room, that can't be changed.");
    if (userId === this.me) throw new RoomError("The bot doesn't change its own rights, as it might lock itself out.");
    const target = this.bot.rooms.powerOf(roomId, userId);
    if (target >= this.bot.rooms.powerOf(roomId, this.me))
      throw new RoomError('This member has at least as many rights as the bot. Only someone above them can change that.');
    await this.bot.sanctions.serial(userId, () => this.bot.rest.setUserPower(roomId, userId, level));
  }

  async member(roomId: MatrixId, userId: MatrixId, action: 'invite' | 'kick' | 'ban' | 'unban', reason: string): Promise<void> {
    this.require(roomId);
    if (userId === this.me) throw new RoomError("That doesn't work with the bot itself.");
    if (action === 'unban') {
      // Sonst würde ein noch gespeicherter Bann für den ganzen Space beim nächsten Beitritt wieder greifen
      for (const g of this.bot.cache.guildsOf(roomId)) this.bot.sanctions.forgetBan(g, userId);
    }
    await this.bot.rest[action](roomId, userId, reason || undefined);
  }

  // Räume

  async create(input: RoomCreate): Promise<MatrixId> {
    if (input.parentId && !this.require(input.parentId).isSpace) throw new RoomError('This is not a space.');
    if (input.access === 'space' && !input.parentId) throw new RoomError('The room has to be in a space for that.');
    if (input.encrypted && !input.isSpace && !this.bot.rest.crypto) throw new RoomError('Encryption is turned off in the bot.');
    return this.bot.rest.createRoom({
      name: input.name,
      topic: input.topic,
      invite: input.adminUserIds,
      admins: input.adminUserIds,
      parent: input.parentId ?? undefined,
      access: input.access,
      encrypted: input.encrypted,
      space: input.isSpace,
    });
  }

  async join(idOrAlias: string): Promise<MatrixId> {
    const known = this.bot.rooms.resolve(idOrAlias);
    if (known) return known.id;
    let target = idOrAlias;
    let via = idOrAlias.includes(':') ? [serverOf(idOrAlias)] : [];
    if (idOrAlias.startsWith('#')) {
      const found = await this.bot.rest.resolveAlias(idOrAlias).catch((err) => {
        throw err instanceof MatrixApiError && err.status === 404 ? new RoomError("This room address doesn't exist.") : err;
      });
      target = found.room_id;
      via = found.servers ?? via;
    }
    for (const r of this.bot.rooms.rooms.values()) via = [...new Set([...via, ...(r.children.get(target)?.via ?? [])])];
    try {
      await this.bot.rest.joinRoom(target, via);
    } catch (err) {
      if (err instanceof MatrixApiError && (err.status === 403 || err.status === 404))
        throw new RoomError("The bot can't join this room without an invite. Invite it in the room.");
      throw err;
    }
    this.bot.markLeft(target, false);
    return target;
  }

  async leave(roomId: MatrixId): Promise<void> {
    this.require(roomId);
    if (this.bot.repos.tickets.byChannel(roomId)) throw new RoomError('This is an open ticket. Close it on the tickets page.');
    this.bot.markLeft(roomId, true);
    await this.bot.rest.leaveRoom(roomId);
    this.bot.rooms.remove(roomId);
    this.bot.refreshGuilds();
  }

  async addToSpace(spaceId: MatrixId, roomId: MatrixId): Promise<void> {
    if (!this.require(spaceId).isSpace) throw new RoomError('This is not a space.');
    this.require(roomId);
    if (spaceId === roomId || this.contains(roomId, spaceId)) throw new RoomError("A space can't be inside itself.");
    await this.bot.rest.addToSpace(spaceId, roomId);
    await this.bot.rest.setState(roomId, 'm.space.parent', spaceId, { via: [serverOf(this.me)] }).catch(() => undefined);
  }

  async removeFromSpace(spaceId: MatrixId, roomId: MatrixId): Promise<void> {
    if (!this.require(spaceId).isSpace) throw new RoomError('This is not a space.');
    await this.bot.rest.removeFromSpace(spaceId, roomId);
    if (this.bot.rooms.rooms.has(roomId)) await this.bot.rest.setState(roomId, 'm.space.parent', spaceId, {}).catch(() => undefined);
  }

  private contains(spaceId: MatrixId, roomId: MatrixId, seen = new Set<MatrixId>()): boolean {
    const space = this.bot.rooms.rooms.get(spaceId);
    if (!space?.isSpace || seen.has(spaceId)) return false;
    seen.add(spaceId);
    return space.children.has(roomId) || [...space.children.keys()].some((c) => this.contains(c, roomId, seen));
  }

  // Synapse-Admin

  private requireSynapseAdmin(): void {
    if (!this.bot.config.matrix.synapseAdmin)
      throw new RoomError('The bot has to be a Synapse admin for that (SYNAPSE_ADMIN=true in the .env).');
  }

  // Holt sich über die Synapse-Admin-API das höchste vergebbare Power-Level und betritt den Raum bei Bedarf.
  async takeAdmin(roomId: MatrixId): Promise<void> {
    this.requireSynapseAdmin();
    await this.bot.handleInviteMyself(roomId, async () => {
      try {
        await this.bot.rest.makeRoomAdmin(roomId);
      } catch (err) {
        if (err instanceof MatrixApiError && err.status >= 400 && err.status < 500 && err.code !== 'M_LIMIT_EXCEEDED') {
          throw new RoomError(
            `Synapse couldn't give the bot any rights: ${err.detail.replace(/\.?$/, '.')} This only works if someone from this homeserver is an admin there.`,
          );
        }
        throw err;
      }
      if (!this.bot.rooms.rooms.has(roomId)) await this.bot.rest.joinRoom(roomId);
    });
    this.bot.markLeft(roomId, false);
  }

  async serverRooms(search: string): Promise<{ rooms: ServerRoom[]; total: number }> {
    this.requireSynapseAdmin();
    const { rooms, total } = await this.bot.rest.serverRooms(search, 200);
    return {
      total,
      rooms: rooms
        .filter((r) => !this.bot.rooms.rooms.has(r.room_id))
        .map((r) => ({
          id: r.room_id,
          name: r.name ?? r.canonical_alias ?? r.room_id,
          alias: r.canonical_alias,
          members: r.joined_members,
          encrypted: !!r.encryption,
          isSpace: r.room_type === 'm.space',
          joinRule: r.join_rules,
        })),
    };
  }
}
