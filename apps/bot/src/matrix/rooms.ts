import type { CachedGuild } from './cache.js';
import { type ApiChannel, ChannelType, type Json, type MatrixEvent, type MatrixId } from './types.js';

export interface PowerLevels {
  ban?: number;
  kick?: number;
  invite?: number;
  redact?: number;
  events_default?: number;
  state_default?: number;
  users_default?: number;
  events?: Record<string, number>;
  users?: Record<string, number>;
  notifications?: { room?: number };
}

export interface RoomState {
  id: MatrixId;
  isSpace: boolean;
  // `type` aus m.room.create (z. B. m.space, m.policy)
  roomType: string | null;
  serverAcl: Json | null;
  // Direktnachricht (steht so in der Einladung), gilt schon, bevor `m.direct` gespeichert ist
  direct: boolean;
  name: string | null;
  alias: string | null;
  aliases: string[];
  topic: string | null;
  avatar: string | null;
  createdAt: number | null;
  creator: MatrixId | null;
  // Ab Raumversion 12 haben Ersteller unbegrenzte Rechte und stehen nicht mehr in den Power-Levels.
  privilegedCreators: MatrixId[];
  version: string;
  power: PowerLevels | null;
  encryption: Json | null;
  historyVisibility: string;
  joinRule: string;
  pinned: MatrixId[];
  canonicalParent: MatrixId | null;
  children: Map<MatrixId, { order: string; via: string[]; ts: number }>;
  joinedCount: number;
}

// Rechte von Erstellern ab Raumversion 12; als Zahl darstellbar (JSON kennt kein Infinity).
export const UNLIMITED_POWER = 999;

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);
const num = (v: unknown): number | undefined => {
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : undefined;
};

export class RoomStore {
  readonly rooms = new Map<MatrixId, RoomState>();
  // true, wenn sich etwas geändert hat, das die Liste der Spaces und Räume betrifft
  dirty = false;

  ensure(id: MatrixId): RoomState {
    let r = this.rooms.get(id);
    if (!r) {
      r = {
        id,
        isSpace: false,
        roomType: null,
        serverAcl: null,
        direct: false,
        name: null,
        alias: null,
        aliases: [],
        topic: null,
        avatar: null,
        createdAt: null,
        creator: null,
        privilegedCreators: [],
        version: '1',
        power: null,
        encryption: null,
        historyVisibility: 'shared',
        joinRule: 'invite',
        pinned: [],
        canonicalParent: null,
        children: new Map(),
        joinedCount: 0,
      };
      this.rooms.set(id, r);
      this.dirty = true;
    }
    return r;
  }

  // Räume, deren Mitgliederzahl noch fehlt (Synapse schickt sie nur bei Änderungen).
  uncounted(): RoomState[] {
    return [...this.rooms.values()].filter((r) => !r.joinedCount && !r.direct);
  }

  remove(id: MatrixId): void {
    if (this.rooms.delete(id)) this.dirty = true;
  }

  applyState(roomId: MatrixId, ev: MatrixEvent): void {
    const r = this.ensure(roomId);
    const c = ev.content ?? {};
    switch (ev.type) {
      case 'm.room.create': {
        r.isSpace = c.type === 'm.space';
        r.roomType = str(c.type);
        r.version = str(c.room_version) ?? '1';
        r.creator = ev.sender ?? str(c.creator);
        r.createdAt = ev.origin_server_ts ?? null;
        const extra = Array.isArray(c.additional_creators) ? c.additional_creators.filter((u): u is string => typeof u === 'string') : [];
        r.privilegedCreators = hasPrivilegedCreators(r.version) ? [ev.sender, ...extra] : [];
        break;
      }
      case 'm.room.name':
        r.name = str(c.name);
        break;
      case 'm.room.canonical_alias':
        r.alias = str(c.alias);
        r.aliases = [c.alias, ...(Array.isArray(c.alt_aliases) ? c.alt_aliases : [])].filter((a): a is string => typeof a === 'string');
        break;
      case 'm.room.topic':
        r.topic = str(c.topic);
        break;
      case 'm.room.avatar':
        r.avatar = str(c.url);
        break;
      case 'm.room.power_levels':
        r.power = c as PowerLevels;
        break;
      case 'm.room.encryption':
        if (c.algorithm) r.encryption = c;
        return;
      case 'm.room.history_visibility':
        r.historyVisibility = str(c.history_visibility) ?? 'shared';
        return;
      case 'm.room.server_acl':
        r.serverAcl = Object.keys(c).length ? c : null;
        return;
      case 'm.room.join_rules':
        r.joinRule = str(c.join_rule) ?? 'invite';
        return;
      case 'm.room.pinned_events':
        r.pinned = Array.isArray(c.pinned) ? c.pinned.filter((p): p is string => typeof p === 'string') : [];
        return;
      case 'm.space.parent': {
        const active = Array.isArray(c.via) && c.via.length > 0;
        if (active && c.canonical === true) r.canonicalParent = ev.state_key ?? null;
        else if (r.canonicalParent === ev.state_key) r.canonicalParent = null;
        break;
      }
      case 'm.space.child': {
        const child = ev.state_key;
        if (!child) return;
        const via = Array.isArray(c.via) ? c.via.filter((v): v is string => typeof v === 'string') : [];
        if (via.length) r.children.set(child, { order: str(c.order) ?? '', via, ts: ev.origin_server_ts ?? 0 });
        else r.children.delete(child);
        break;
      }
      default:
        return;
    }
    this.dirty = true;
  }

  name(roomId: MatrixId): string {
    const r = this.rooms.get(roomId);
    return r?.name ?? r?.alias ?? roomId;
  }

  resolve(idOrAlias: string): RoomState | undefined {
    const direct = this.rooms.get(idOrAlias);
    if (direct) return direct;
    if (!idOrAlias.startsWith('#')) return undefined;
    for (const r of this.rooms.values()) if (r.aliases.includes(idOrAlias)) return r;
    return undefined;
  }

  powerOf(roomId: MatrixId, userId: MatrixId): number {
    const r = this.rooms.get(roomId);
    if (!r) return 0;
    if (r.privilegedCreators.includes(userId)) return Infinity;
    if (!r.power) return r.creator === userId ? 100 : 0;
    return num(r.power.users?.[userId]) ?? num(r.power.users_default) ?? 0;
  }

  defaultPower(roomId: MatrixId): number {
    return num(this.rooms.get(roomId)?.power?.users_default) ?? 0;
  }

  required(roomId: MatrixId, what: 'kick' | 'ban' | 'invite' | 'redact' | `m.${string}`): number {
    const p = this.rooms.get(roomId)?.power ?? {};
    if (what === 'invite') return num(p.invite) ?? 0;
    if (what === 'kick' || what === 'ban' || what === 'redact') return num(p[what]) ?? 50;
    return num(p.events?.[what]) ?? num(p.state_default) ?? 50;
  }

  parentsOf(roomId: MatrixId): RoomState[] {
    return [...this.rooms.values()].filter((r) => r.isSpace && r.id !== roomId && r.children.has(roomId));
  }

  usersWithPower(roomId: MatrixId, level: number): MatrixId[] {
    const r = this.rooms.get(roomId);
    if (!r) return [];
    const listed = Object.entries(r.power?.users ?? {})
      .filter(([, l]) => (num(l) ?? 0) >= level)
      .map(([id]) => id);
    return [...new Set([...r.privilegedCreators, ...listed])];
  }

  buildGuilds(opts: { hidden: Set<MatrixId>; extra: Map<MatrixId, MatrixId> }): CachedGuild[] {
    const isChild = new Set<MatrixId>();
    for (const r of this.rooms.values()) if (r.isSpace) for (const id of r.children.keys()) if (id !== r.id) isChild.add(id);

    // Feste Reihenfolge, sonst könnte der zuständige Space eines Raums nach einem Neustart ein anderer sein
    const spaces = [...this.rooms.values()]
      .filter((r) => r.isSpace)
      .sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0) || (a.id < b.id ? -1 : 1));
    const roots = spaces.filter((s) => !isChild.has(s.id));
    const taken = new Set<MatrixId>();
    const guilds: CachedGuild[] = [];

    const addSpace = (root: RoomState): void => {
      const channels = new Map<MatrixId, ApiChannel>();
      let position = 0;
      const walk = (space: RoomState, parent: MatrixId | null): void => {
        const sorted = [...space.children].sort(([aId, a], [bId, b]) => {
          if (a.order !== b.order) return !a.order ? 1 : !b.order ? -1 : a.order < b.order ? -1 : 1;
          return a.ts - b.ts || (aId < bId ? -1 : 1);
        });
        const subSpaces: RoomState[] = [];
        for (const [id] of sorted) {
          const child = this.rooms.get(id);
          if (!child || id === root.id || channels.has(id)) continue;
          taken.add(id);
          channels.set(id, this.toChannel(child, root.id, parent, position++));
          if (child.isSpace) subSpaces.push(child);
        }
        for (const s of subSpaces) walk(s, s.id);
      };
      taken.add(root.id);
      walk(root, null);
      for (const [room, guild] of opts.extra) {
        const state = this.rooms.get(room);
        if (guild !== root.id || !state || channels.has(room)) continue;
        taken.add(room);
        channels.set(room, this.toChannel(state, root.id, null, position++));
      }
      guilds.push(this.toGuild(root, channels));
    };

    for (const root of roots) addSpace(root);
    for (const s of spaces) if (!taken.has(s.id)) addSpace(s);
    for (const r of this.rooms.values()) {
      if (r.isSpace || r.direct || isPolicyRoomType(r.roomType) || taken.has(r.id) || opts.hidden.has(r.id) || opts.extra.has(r.id))
        continue;
      guilds.push(this.toGuild(r, new Map([[r.id, this.toChannel(r, r.id, null, 0)]])));
    }
    this.dirty = false;
    return guilds;
  }

  private toChannel(r: RoomState, guildId: MatrixId, parent: MatrixId | null, position: number): ApiChannel {
    return {
      id: r.id,
      type: r.isSpace ? ChannelType.Category : ChannelType.Text,
      guild_id: guildId,
      name: this.name(r.id),
      parent_id: parent,
      position,
      topic: r.topic,
    };
  }

  private toGuild(r: RoomState, channels: Map<MatrixId, ApiChannel>): CachedGuild {
    const ownerId = r.privilegedCreators[0] ?? (r.creator && this.powerOf(r.id, r.creator) >= 100 ? r.creator : null);
    return {
      id: r.id,
      name: this.name(r.id),
      icon: r.avatar,
      ownerId,
      memberCount: r.joinedCount,
      createdAt: r.createdAt,
      isSpace: r.isSpace,
      channels,
    };
  }
}

export const POLICY_ROOM_TYPES: readonly string[] = ['m.policy', 'support.feline.policy.lists.msc.v1'];

export function isPolicyRoomType(type: string | null): boolean {
  return !!type && POLICY_ROOM_TYPES.includes(type);
}

export function hasPrivilegedCreators(version: string): boolean {
  const n = Number(version);
  return Number.isInteger(n) ? n >= 12 : /^org\.matrix\.hydra/.test(version);
}
