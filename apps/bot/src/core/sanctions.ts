import type { Sanction } from '../db/repos.js';
import { createLogger } from '../logger.js';
import type { MatrixId } from '../matrix/types.js';
import type { Bot } from './bot.js';

const log = createLogger('sanctions');

const PARALLEL = 4;
const MAX_REDACT_PER_ROOM = 50;

export class NothingToDo extends Error {}

export interface SanctionResult {
  rooms: number;
  failed: string[];
}

// Kick, Bann und Stummschaltung für einen ganzen Space. Matrix kennt das nur pro Raum und ohne Ablaufzeit,
// deshalb geht der Bot alle Räume durch, merkt sich den Stand und hebt befristete Strafen selbst wieder auf.
export class Sanctions {
  // Änderungen pro Nutzer nacheinander, sonst merkt sich die zweite Strafe das Level der ersten als „vorher“
  private readonly queue = new Map<MatrixId, Promise<unknown>>();

  constructor(private readonly bot: Bot) {}

  serial<T>(userId: MatrixId, fn: () => Promise<T>): Promise<T> {
    const next = (this.queue.get(userId) ?? Promise.resolve()).then(fn, fn);
    const settled = next
      .catch(() => undefined)
      .then(() => {
        if (this.queue.get(userId) === settled) this.queue.delete(userId);
      });
    this.queue.set(userId, settled);
    return next;
  }

  private elsewhere(guildId: MatrixId, room: MatrixId, userId: MatrixId, kind: Sanction['kind']): Sanction | undefined {
    for (const g of this.bot.cache.guildsOf(room)) {
      const s = g === guildId ? undefined : this.bot.repos.sanctions.get(g, userId, kind);
      if (s) return s;
    }
    return undefined;
  }

  // Führt `fn` in allen Räumen aus. Wirft nur, wenn es nirgends geklappt hat. `fn` gibt false zurück, wenn nichts zu tun war.
  async each(rooms: MatrixId[], fn: (room: MatrixId) => Promise<boolean>): Promise<SanctionResult> {
    const result: SanctionResult = { rooms: 0, failed: [] };
    let firstError: unknown;
    const queue = [...rooms];
    await Promise.all(
      Array.from({ length: PARALLEL }, async () => {
        for (let room = queue.shift(); room; room = queue.shift()) {
          try {
            if (await fn(room)) result.rooms++;
          } catch (err) {
            firstError ??= err;
            result.failed.push(this.bot.rooms.name(room));
            log.warn(`Aktion in ${this.bot.rooms.name(room)} fehlgeschlagen:`, (err as Error).message);
          }
        }
      }),
    );
    if (!result.rooms && firstError) throw firstError;
    return result;
  }

  private talkRooms(guildId: MatrixId): MatrixId[] {
    return this.bot.cache.roomsOf(guildId).filter((id) => !this.bot.rooms.rooms.get(id)?.isSpace);
  }

  async kick(guildId: MatrixId, userId: MatrixId, reason: string): Promise<SanctionResult> {
    const res = await this.each(this.bot.cache.roomsOf(guildId), async (room) => {
      const m = await this.bot.rest.membership(room, userId);
      if (!m || !['join', 'invite', 'knock'].includes(m.membership)) return false;
      await this.bot.rest.kick(room, userId, reason);
      return true;
    });
    if (!res.rooms) throw new NothingToDo('This member is not in any room.');
    return res;
  }

  async ban(
    guildId: MatrixId,
    userId: MatrixId,
    opts: { reason: string; until: number | null; redactSince?: number },
  ): Promise<SanctionResult> {
    const res = await this.each(this.bot.cache.roomsOf(guildId), async (room) => {
      await this.bot.rest.ban(room, userId, opts.reason);
      return true;
    });
    // Merken: für den Ablauf und damit der Bann auch in später hinzugefügten Räumen gilt
    this.bot.repos.sanctions.save({ guildId, userId, kind: 'ban', until: opts.until, previous: {} });
    if (opts.redactSince) void this.redactRecent(guildId, userId, opts.redactSince);
    return res;
  }

  async unban(guildId: MatrixId, userId: MatrixId, reason: string): Promise<SanctionResult> {
    this.bot.repos.sanctions.delete(guildId, userId, 'ban');
    const res = await this.each(this.bot.cache.roomsOf(guildId), async (room) => {
      if (this.elsewhere(guildId, room, userId, 'ban')) return false;
      if ((await this.bot.rest.membership(room, userId))?.membership !== 'ban') return false;
      await this.bot.rest.unban(room, userId, reason);
      return true;
    });
    if (!res.rooms) throw new NothingToDo('This member is not banned.');
    return res;
  }

  private mutedLevel(room: MatrixId): number {
    const p = this.bot.rooms.rooms.get(room)?.power;
    return Math.min(p?.events_default ?? 0, p?.events?.['m.room.message'] ?? 0, 0) - 1;
  }

  mute(guildId: MatrixId, userId: MatrixId, until: number): Promise<SanctionResult> {
    return this.serial(userId, () => this.doMute(guildId, userId, until));
  }

  private async doMute(guildId: MatrixId, userId: MatrixId, until: number): Promise<SanctionResult> {
    const existing = this.bot.repos.sanctions.get(guildId, userId, 'mute');
    const previous: Sanction['previous'] = { ...existing?.previous };
    return this.each(this.talkRooms(guildId), async (room) => {
      const before = await this.bot.rest.setUserPower(room, userId, this.mutedLevel(room));
      const other = this.elsewhere(guildId, room, userId, 'mute')?.previous;
      if (!(room in previous)) previous[room] = other && room in other ? other[room]! : before;
      // Nach jedem Raum sichern: nach einem Absturz muss der Bot die Strafe noch aufheben können
      this.bot.repos.sanctions.save({ guildId, userId, kind: 'mute', until, previous });
      return true;
    });
  }

  unmute(guildId: MatrixId, userId: MatrixId): Promise<SanctionResult> {
    return this.serial(userId, () => this.doUnmute(guildId, userId));
  }

  private async doUnmute(guildId: MatrixId, userId: MatrixId): Promise<SanctionResult> {
    const s = this.bot.repos.sanctions.get(guildId, userId, 'mute');
    if (!s) throw new NothingToDo('This member is not muted.');
    const left = { ...s.previous };
    try {
      return await this.each(
        Object.keys(s.previous).filter((room) => {
          if (this.bot.rooms.rooms.has(room)) return true;
          delete left[room]; // Raum gibt es für den Bot nicht mehr
          return false;
        }),
        async (room) => {
          const other = this.elsewhere(guildId, room, userId, 'mute')?.previous;
          if (!other || !(room in other)) await this.bot.rest.setUserPower(room, userId, s.previous[room] ?? null);
          delete left[room];
          return true;
        },
      );
    } finally {
      if (Object.keys(left).length) this.bot.repos.sanctions.save({ ...s, until: Date.now() + 5 * 60_000, previous: left });
      else this.bot.repos.sanctions.delete(guildId, userId, 'mute');
    }
  }

  private async redactRecent(guildId: MatrixId, userId: MatrixId, since: number): Promise<void> {
    for (const room of this.talkRooms(guildId)) {
      try {
        const list = await this.bot.rest.getMessages(room, { limit: MAX_REDACT_PER_ROOM, sender: userId, since });
        for (const m of list) await this.bot.rest.deleteMessage(room, m.id, 'Ban');
      } catch (err) {
        log.debug(`Nachrichten in ${room} konnten nicht gelöscht werden:`, (err as Error).message);
      }
    }
  }

  // Jemand betritt einen Raum: bestehende Strafen auch dort durchsetzen. true = wurde entfernt.
  async enforceOnJoin(guildId: MatrixId, room: MatrixId, userId: MatrixId): Promise<boolean> {
    if (this.bot.repos.sanctions.get(guildId, userId, 'ban')) {
      await this.bot.rest
        .ban(room, userId, 'Ban applies to all rooms')
        .catch((err) => log.warn('Bann konnte nicht übertragen werden:', (err as Error).message));
      return true;
    }
    if (!this.bot.repos.sanctions.get(guildId, userId, 'mute') || this.bot.rooms.rooms.get(room)?.isSpace) return false;
    await this.serial(userId, async () => {
      const mute = this.bot.repos.sanctions.get(guildId, userId, 'mute');
      if (!mute || room in mute.previous) return;
      const before = await this.bot.rest.setUserPower(room, userId, this.mutedLevel(room));
      const other = this.elsewhere(guildId, room, userId, 'mute')?.previous;
      const original = other && room in other ? other[room]! : before;
      this.bot.repos.sanctions.save({ ...mute, previous: { ...mute.previous, [room]: original } });
    }).catch((err) => log.warn('Stummschaltung konnte nicht übertragen werden:', (err as Error).message));
    return false;
  }

  forgetBan(guildId: MatrixId, userId: MatrixId): void {
    this.bot.repos.sanctions.delete(guildId, userId, 'ban');
  }

  async tick(now: number): Promise<void> {
    for (const s of this.bot.repos.sanctions.due(now)) {
      if (!this.bot.cache.guilds.has(s.guildId)) continue;
      try {
        if (s.kind === 'mute') await this.unmute(s.guildId, s.userId);
        else await this.unban(s.guildId, s.userId, 'Ban expired');
        log.info(`${s.kind === 'mute' ? 'Stummschaltung' : 'Bann'} von ${s.userId} ist abgelaufen.`);
      } catch (err) {
        if (err instanceof NothingToDo) continue;
        if (s.kind === 'ban') this.bot.repos.sanctions.save({ ...s, until: now + 5 * 60_000 });
        log.warn(`Aufheben (${s.kind}) für ${s.userId} fehlgeschlagen:`, (err as Error).message);
      }
    }
  }
}
