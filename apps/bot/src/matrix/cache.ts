import type { ApiChannel, ApiUser, MatrixId } from './types.js';

export interface CachedGuild {
  id: MatrixId;
  name: string;
  icon: string | null;
  ownerId: MatrixId | null;
  memberCount: number;
  createdAt: number | null;
  // false = single room without a space
  isSpace: boolean;
  channels: Map<MatrixId, ApiChannel>;
}

export interface CachedUser {
  id: MatrixId;
  username: string;
  displayName: string;
  avatar: string | null;
  bot: boolean;
}

export class Cache {
  readonly guilds = new Map<MatrixId, CachedGuild>();
  readonly users = new Map<MatrixId, CachedUser>();
  readonly channelGuild = new Map<MatrixId, MatrixId>();
  private readonly memberships = new Map<MatrixId, MatrixId[]>();

  setGuilds(guilds: CachedGuild[], preferred: (roomId: MatrixId, candidates: MatrixId[]) => MatrixId | null | undefined): void {
    this.guilds.clear();
    this.channelGuild.clear();
    this.memberships.clear();
    for (const g of guilds) {
      this.guilds.set(g.id, g);
      for (const id of new Set([g.id, ...g.channels.keys()])) this.memberships.set(id, [...(this.memberships.get(id) ?? []), g.id]);
    }
    for (const [room, list] of this.memberships) {
      const first = this.guilds.has(room) ? room : list.length > 1 ? preferred(room, list) : null;
      if (first && list.includes(first)) this.memberships.set(room, [first, ...list.filter((g) => g !== first)]);
      this.channelGuild.set(room, this.memberships.get(room)![0]!);
    }
  }

  guildsOf(roomId: MatrixId): MatrixId[] {
    return this.memberships.get(roomId) ?? [];
  }

  roomsOf(guildId: MatrixId): MatrixId[] {
    const g = this.guilds.get(guildId);
    return g ? [...new Set([g.id, ...g.channels.keys()])] : [];
  }

  rememberUser(u: ApiUser | undefined): CachedUser | undefined {
    if (!u?.id) return undefined;
    const existing = this.users.get(u.id);
    const user: CachedUser = {
      id: u.id,
      username: u.username,
      displayName: u.global_name || existing?.displayName || u.username,
      avatar: u.avatar !== undefined ? (u.avatar ?? null) : (existing?.avatar ?? null),
      bot: u.bot ?? existing?.bot ?? false,
    };
    this.users.set(u.id, user);
    if (this.users.size > 50_000) {
      const first = this.users.keys().next().value;
      if (first) this.users.delete(first);
    }
    return user;
  }
}
