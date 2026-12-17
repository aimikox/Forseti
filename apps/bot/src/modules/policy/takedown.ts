import { randomUUID } from 'node:crypto';
import type { PolicyKind, TakedownEntry } from '@forseti/shared';
import type { Bot } from '../../core/bot.js';
import { createLogger } from '../../logger.js';
import { serverOf } from '../../matrix/rest.js';
import type { MatrixId } from '../../matrix/types.js';
import { PolicyError, parseRoomRef } from './common.js';
import { globMatchesServer, isGlob } from './rules.js';
import type { PolicyService } from './service.js';

const log = createLogger('policy');

const KV_TAKEDOWNS = 'policy.takedowns';
const MAX_TAKEDOWNS = 500;
// Server takedowns: how often the homeserver's rooms and the server's room directory are checked
const SERVER_SCAN_MS = 30_000;
const DIRECTORY_SCAN_MS = 6 * 60 * 60_000;
const MAX_DIRECTORY_ROOMS = 2000;
const MAX_SERVER_ROOMS = 5000;

// Takedowns on the own homeserver: block and empty rooms; for servers also all of their rooms
// that the homeserver knows or that are listed in the server's public room directory.
export class Takedowns {
  private lastServerScan = 0;
  private serverScanning: Promise<void> | null = null;
  private readonly directoryScans = new Map<string, number>();
  private readonly warnedOwnRooms = new Set<string>();
  // Rooms that were already blocked before a server takedown hit them (not unblocked when lifting it)
  private readonly blockedBefore = new Set<MatrixId>();

  constructor(
    private readonly bot: Bot,
    private readonly policy: PolicyService,
  ) {}

  list(): TakedownEntry[] {
    return this.bot.repos.kv.get<TakedownEntry[]>(KV_TAKEDOWNS) ?? [];
  }

  save(list: TakedownEntry[]): void {
    this.bot.repos.kv.set(KV_TAKEDOWNS, list.slice(0, MAX_TAKEDOWNS));
  }

  // What would a takedown hit? For the confirmation before running it. Released entries can't be blocked.
  async describe(target: string): Promise<{ kind: PolicyKind; id: string; name: string | null; local: number | null; ownRoom: boolean }> {
    const info = await this.inspect(target);
    const allowed = this.policy.allowedBy(info.kind, info.id);
    if (allowed === 'whitelist') throw new PolicyError('This is on the whitelist. Remove it from the whitelist first.');
    if (allowed === 'rule') throw new PolicyError('An exception rule (allow) in a policy list covers this. Remove the exception first.');
    return info;
  }

  private async inspect(
    target: string,
  ): Promise<{ kind: PolicyKind; id: string; name: string | null; local: number | null; ownRoom: boolean }> {
    const ref = parseRoomRef(target);
    if (ref) {
      const id = await this.policy.normalizeEntity('room', target);
      const details = this.bot.config.matrix.synapseAdmin ? await this.bot.rest.adminRoomDetails(id).catch(() => null) : null;
      const name = details?.name ?? details?.canonical_alias ?? (ref.idOrAlias.startsWith('#') ? ref.idOrAlias : null);
      return {
        kind: 'room',
        id,
        name,
        local: details?.joined_local_members ?? null,
        ownRoom: this.bot.cache.channelGuild.has(id) || this.bot.cache.guilds.has(id),
      };
    }
    if (target.startsWith('@'))
      return { kind: 'user', id: await this.policy.normalizeEntity('user', target), name: null, local: null, ownRoom: false };
    return { kind: 'server', id: await this.policy.normalizeEntity('server', target), name: null, local: null, ownRoom: false };
  }

  async create(target: string, reason: string, by: MatrixId, source = 'manual'): Promise<TakedownEntry> {
    const info = await this.describe(target);
    if (info.kind === 'user' && this.policy.protectedFrom(info.id))
      throw new PolicyError('Bot admins and the bot itself cannot be taken down.');
    if (info.kind === 'room' && this.policy.listIds().includes(info.id)) throw new PolicyError('This is one of the policy lists.');
    const entry: TakedownEntry = {
      id: randomUUID(),
      kind: info.kind,
      target: info.id,
      name: info.name,
      reason,
      source,
      by,
      at: Date.now(),
      deleteId: null,
      state: 'policy',
      error: null,
    };
    const problems: string[] = [];
    const previous = this.list().find((t) => t.target === entry.target);
    if (previous?.rooms?.length) entry.rooms = previous.rooms;
    if (previous?.banRule) entry.banRule = true;

    // 1. Write to the own list (only for manual takedowns; rules from other lists already exist)
    if (source === 'manual') {
      const own = this.policy.ownId();
      if (own && this.bot.rooms.rooms.has(own)) {
        try {
          await this.policy.addRule({ kind: info.kind, entity: info.id, recommendation: 'takedown', reason });
          // Servers and users also as a ban, so Mjölnir (which knows no takedowns) adopts them too
          if (info.kind !== 'room' && !entry.banRule && !this.policy.hasOwnRule(info.kind, info.id, 'ban')) {
            await this.policy.addRule({ kind: info.kind, entity: info.id, recommendation: 'ban', reason });
            entry.banRule = true;
          }
        } catch (err) {
          problems.push(`Policy: ${(err as Error).message}`);
        }
      } else problems.push('No own policy list, nothing was published.');
    }

    // 2. Block and empty the room on the own homeserver
    if (info.kind === 'room') {
      if (!this.bot.config.matrix.synapseAdmin)
        problems.push('The bot is not a Synapse admin (SYNAPSE_ADMIN=true), the room was not blocked.');
      else {
        try {
          const known = (await this.bot.rest.adminRoomDetails(info.id).catch(() => null)) !== null;
          if (!known || (await this.bot.rest.roomBlocked(info.id).catch(() => false))) {
            // If the server doesn't know the room, blocking is enough; new joins are impossible then
            await this.bot.rest.setRoomBlocked(info.id, true);
            entry.state = 'done';
            if (known) problems.push('The room was already blocked.');
          } else {
            // Block right away; emptying and deleting run in the background in Synapse
            await this.bot.rest.setRoomBlocked(info.id, true);
            entry.deleteId = await this.bot.rest.shutdownRoom(info.id);
            entry.state = entry.deleteId ? 'pending' : 'done';
          }
        } catch (err) {
          entry.state = 'failed';
          problems.push((err as Error).message);
        }
      }
    } else if (info.kind === 'server') {
      // 3. Block this server's rooms on the own homeserver (keeps running in the background)
      if (!this.bot.config.matrix.synapseAdmin) {
        problems.push('The bot is not a Synapse admin (SYNAPSE_ADMIN=true), rooms of this server were not blocked on your homeserver.');
        entry.state = 'policy';
      } else entry.state = 'pending';
    } else entry.state = 'done';

    entry.error = problems.length ? problems.join(' ') : null;
    this.save([entry, ...this.list().filter((t) => t.target !== entry.target)]);
    log.info(`Takedown ${info.kind} ${info.id} (${source}) von ${by}: ${entry.state}${entry.error ? ` – ${entry.error}` : ''}`);
    this.policy.schedule();
    if (entry.state === 'pending' && entry.kind === 'server') {
      this.directoryScans.delete(entry.target);
      void this.enforceServer(true).catch((err) => log.warn('Server-Takedown:', (err as Error).message));
    }
    return entry;
  }

  // Blocks all rooms of servers with a takedown on the own homeserver: those from their public
  // room directory (preventively) and all the homeserver knows that were created there or
  // whose alias or room ID points there. Local members are removed in the process.
  async enforceServer(force = false): Promise<void> {
    if (!this.bot.config.matrix.synapseAdmin) return;
    if (this.serverScanning && !force) return;
    while (this.serverScanning) await this.serverScanning;
    const entries = this.list().filter(
      (t) => t.kind === 'server' && (t.state === 'done' || t.state === 'pending') && !this.policy.whitelisted('server', t.target),
    );
    if (!entries.length) return;
    if (!force && Date.now() - this.lastServerScan < SERVER_SCAN_MS) return;
    this.lastServerScan = Date.now();
    this.serverScanning = this.scanServerRooms(entries).finally(() => (this.serverScanning = null));
    await this.serverScanning;
  }

  private async scanServerRooms(entries: TakedownEntry[]): Promise<void> {
    const found = new Map<MatrixId, { entryId: string; local: number | null }>();
    // Preventive: the server's public room directory
    for (const e of entries) {
      if (isGlob(e.target) || Date.now() - (this.directoryScans.get(e.target) ?? 0) < DIRECTORY_SCAN_MS) continue;
      this.directoryScans.set(e.target, Date.now());
      try {
        for (const id of await this.bot.rest.remotePublicRooms(e.target, MAX_DIRECTORY_ROOMS))
          if (!found.has(id)) found.set(id, { entryId: e.id, local: null });
      } catch (err) {
        log.info(`Raumverzeichnis von ${e.target} nicht abrufbar:`, (err as Error).message);
      }
    }
    // Rooms the own homeserver knows
    for (const r of await this.bot.rest.allServerRooms()) {
      const servers = [r.creator, r.canonical_alias, r.room_id.includes(':') ? r.room_id : null]
        .filter((x): x is string => !!x)
        .map(serverOf);
      // Rooms created by a released server or pointing there stay open
      if (servers.some((s) => this.policy.whitelisted('server', s))) {
        found.delete(r.room_id);
        continue;
      }
      const e = entries.find((t) => servers.some((s) => globMatchesServer(t.target, s)));
      if (e) found.set(r.room_id, { entryId: e.id, local: r.joined_local_members });
      else if (found.has(r.room_id)) found.set(r.room_id, { ...found.get(r.room_id)!, local: r.joined_local_members });
    }

    const added = new Map<string, MatrixId[]>();
    const already = new Set(entries.flatMap((t) => t.rooms ?? []));
    for (const [roomId, { entryId, local }] of found) {
      if (
        already.has(roomId) ||
        this.blockedBefore.has(roomId) ||
        this.policy.listIds().includes(roomId) ||
        this.policy.allowedBy('room', roomId)
      )
        continue;
      if (this.bot.cache.channelGuild.has(roomId) || this.bot.cache.guilds.has(roomId) || this.bot.rooms.rooms.has(roomId)) {
        if (!this.warnedOwnRooms.has(roomId)) {
          this.warnedOwnRooms.add(roomId);
          log.warn(`Server-Takedown trifft ${roomId}, einen Raum des Bots. Nicht automatisch gesperrt, bitte selbst prüfen.`);
        }
        continue;
      }
      try {
        if (await this.bot.rest.roomBlocked(roomId)) {
          this.blockedBefore.add(roomId);
          continue;
        }
        // If the server knows the room it is emptied and deleted; otherwise blocking is enough
        if (local !== null) await this.bot.rest.shutdownRoom(roomId);
        else await this.bot.rest.setRoomBlocked(roomId, true);
        added.set(entryId, [...(added.get(entryId) ?? []), roomId]);
        if (local) log.info(`Server-Takedown: ${roomId} gesperrt, ${local} lokale Mitglieder entfernt.`);
      } catch (err) {
        log.warn(`Server-Takedown: ${roomId} nicht gesperrt:`, (err as Error).message);
      }
    }

    // Read fresh so concurrent changes (new takedown, lifting) don't get lost
    const list = this.list();
    let changed = false;
    for (const t of list) {
      const more = added.get(t.id);
      if (more?.length) {
        t.rooms = [...(t.rooms ?? []), ...more].slice(-MAX_SERVER_ROOMS);
        changed = true;
        log.info(`Server-Takedown ${t.target}: ${more.length} Räume gesperrt, insgesamt ${t.rooms.length}.`);
      }
      if (t.state === 'pending' && t.kind === 'server' && entries.some((e) => e.id === t.id)) {
        t.state = 'done';
        changed = true;
      }
    }
    if (changed) this.save(list);
  }

  async lift(id: string): Promise<TakedownEntry> {
    // Otherwise a running server reconciliation could still block rooms after lifting
    while (this.serverScanning) await this.serverScanning;
    const list = this.list();
    const entry = list.find((t) => t.id === id || t.target === id);
    if (!entry) throw new PolicyError('This takedown does not exist.');
    if (entry.kind === 'server' && entry.rooms?.length && this.bot.config.matrix.synapseAdmin) {
      let failed = 0;
      for (const roomId of entry.rooms) await this.bot.rest.setRoomBlocked(roomId, false).catch(() => failed++);
      log.info(
        `Server-Takedown ${entry.target}: ${entry.rooms.length - failed} Räume entsperrt${failed ? `, ${failed} fehlgeschlagen` : ''}.`,
      );
    }
    if (entry.kind === 'room' && this.bot.config.matrix.synapseAdmin) {
      // Otherwise a running shutdown would block the room again afterwards
      for (let i = 0; entry.state === 'pending' && entry.deleteId && i < 30; i++) {
        const res = await this.bot.rest.shutdownStatus(entry.deleteId).catch(() => null);
        if (!res || res.status === 'complete' || res.status === 'failed') break;
        await new Promise((r) => setTimeout(r, 1000));
      }
      await this.bot.rest.setRoomBlocked(entry.target, false);
    }
    if (this.policy.ownId() && this.bot.rooms.rooms.has(this.policy.ownId()!)) {
      await this.policy
        .removeEntity(entry.kind, entry.target, 'takedown')
        .catch((err) => log.warn('Takedown-Regel entfernen:', (err as Error).message));
      // Only remove the extra ban rule if Forseti created it for the takedown itself
      if (entry.banRule)
        await this.policy
          .removeEntity(entry.kind, entry.target, 'ban')
          .catch((err) => log.warn('Bann-Regel entfernen:', (err as Error).message));
    }
    // Older, hashed user rules lift nothing when removed (no reconciliation without plain text)
    if (entry.kind === 'user' && !this.policy.match('user', entry.target)) await this.policy.liftAppliedBans(entry.target);
    this.save(this.list().filter((t) => t.id !== entry.id));
    log.info(`Takedown von ${entry.target} aufgehoben.`);
    return entry;
  }

  async onTick(): Promise<void> {
    // Don't wait: with many rooms this takes a while, and other modules shouldn't have to wait
    void this.enforceServer().catch((err) => log.warn('Server-Takedown:', (err as Error).message));
    const list = this.list();
    const pending = list.filter((t) => t.state === 'pending' && t.deleteId);
    if (!pending.length) return;
    let changed = false;
    for (const t of pending) {
      const res = await this.bot.rest.shutdownStatus(t.deleteId!).catch(() => null);
      if (!res) continue;
      if (res.status === 'complete') t.state = 'done';
      else if (res.status === 'failed') {
        t.state = 'failed';
        t.error = res.error ?? 'Synapse reported an error.';
      } else continue;
      changed = true;
    }
    if (changed) this.save(list);
  }

  // Waits until a running server reconciliation is done (otherwise it could block again right away)
  async idle(): Promise<void> {
    while (this.serverScanning) await this.serverScanning;
  }

  // Re-check all server takedowns right away, including the room directories
  rescan(): void {
    this.directoryScans.clear();
    void this.enforceServer(true).catch((err) => log.warn('Server-Takedown:', (err as Error).message));
  }

  // Releases a room that was blocked through a server takedown. true if it was unblocked.
  async releaseRoom(roomId: MatrixId): Promise<boolean> {
    const list = this.list();
    const hits = list.filter((t) => t.kind === 'server' && t.rooms?.includes(roomId));
    if (!hits.length) return false;
    let unblocked = false;
    if (this.bot.config.matrix.synapseAdmin) {
      try {
        await this.bot.rest.setRoomBlocked(roomId, false);
        unblocked = true;
      } catch (err) {
        log.warn(`Whitelist: ${roomId} nicht entsperrt:`, (err as Error).message);
      }
    }
    for (const t of hits) t.rooms = t.rooms!.filter((r) => r !== roomId);
    this.save(list);
    return unblocked;
  }
}
