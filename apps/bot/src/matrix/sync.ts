import { createLogger } from '../logger.js';
import type { CryptoEngine } from './crypto.js';
import { MatrixApiError, type MatrixHttp } from './http.js';
import { ACTIVITY_TYPES, type RestClient } from './rest.js';
import type { RoomStore } from './rooms.js';
import type { ApiMessage, Json, MatrixEvent, MatrixId, SyncResponse } from './types.js';

const log = createLogger('sync');

const FILTER = JSON.stringify({
  presence: { not_types: ['*'] },
  account_data: { types: ['m.direct'] },
  room: {
    state: { lazy_load_members: true },
    timeline: { limit: 100, lazy_load_members: true },
    ephemeral: { not_types: ['*'] },
    account_data: { not_types: ['*'] },
  },
});
// Nach einem Neustart werden ältere Nachrichten nur noch vom Bild-Scanner geprüft, nicht mehr als Befehl ausgeführt.
const STALE_MS = 2 * 60_000;
const UTD_KEEP_MS = 10 * 60_000;
// So lange darf ein Schlüssel brauchen, bevor es im Log steht
const UTD_WARN_MS = 20_000;

export interface MemberChange {
  roomId: MatrixId;
  userId: MatrixId;
  sender: MatrixId;
  membership: string;
  previous: string;
  displayname: string | null;
  avatar: string | null;
}

export interface InviteInfo {
  roomId: MatrixId;
  inviter: MatrixId;
  isDirect: boolean;
  isSpace: boolean;
  name: string | null;
}

export interface SyncHandlers {
  onReady(): void;
  onRoomsChanged(): void;
  onProfile(userId: MatrixId, displayname: string | null, avatar: string | null): void;
  onMember(change: MemberChange): void;
  onMessage(msg: ApiMessage, opts: { update: boolean; stale: boolean }): void;
  onRedaction(roomId: MatrixId, eventId: MatrixId): void;
  onReaction(added: boolean, r: { roomId: MatrixId; eventId: MatrixId; userId: MatrixId; key: string }): void;
  onInvite(invite: InviteInfo): void;
  onActivity(roomId: MatrixId, userId: MatrixId, at: number): void;
  // Jedes Zustands-Event außer Mitgliedschaften (z. B. Policy-Regeln)
  onState(roomId: MatrixId, ev: MatrixEvent): void;
  // Der Bot ist nicht mehr im Raum (verlassen, gekickt, gebannt)
  onLeave(roomId: MatrixId): void;
  // Das Access-Token gilt nicht mehr. true = neu angemeldet, weitermachen.
  onTokenInvalid(): Promise<boolean>;
}

interface StoredReaction {
  roomId: MatrixId;
  eventId: MatrixId;
  userId: MatrixId;
  key: string;
}

export class SyncLoop {
  connected = false;
  private stopped = false;
  private abort = new AbortController();
  private ready = false;
  private since: string | null = null;
  private readonly reactions = new Map<MatrixId, StoredReaction>();
  private readonly undecryptable = new Map<MatrixId, { roomId: MatrixId; ev: MatrixEvent; at: number; stale: boolean; warned: boolean }>();

  constructor(
    private readonly http: MatrixHttp,
    private readonly rest: RestClient,
    private readonly rooms: RoomStore,
    private readonly handlers: SyncHandlers,
    private readonly store: { get(): string | null; set(token: string): void },
  ) {}

  get crypto(): CryptoEngine | null {
    return this.rest.crypto;
  }

  stop(): void {
    this.stopped = true;
    this.connected = false;
    this.abort.abort();
  }

  async run(): Promise<void> {
    this.since = this.store.get();
    const firstEver = !this.since;
    let failures = 0;
    while (!this.stopped) {
      try {
        const res = await this.http.get<SyncResponse>('/_matrix/client/v3/sync', {
          query: {
            filter: FILTER,
            since: this.since ?? undefined,
            timeout: this.ready ? 30_000 : 0,
            // Nach einem Neustart fehlt der Raumzustand im Speicher → einmal komplett anfordern
            full_state: this.ready ? undefined : true,
            set_presence: 'online',
          },
          timeoutMs: this.ready ? 60_000 : 300_000,
          retry: false,
          signal: this.abort.signal,
        });
        await this.process(res, { initial: !this.ready, ignoreTimeline: !this.ready && firstEver });
        this.since = res.next_batch;
        this.store.set(res.next_batch);
        if (!this.connected) log.info('Mit dem Homeserver verbunden.');
        this.connected = true;
        failures = 0;
      } catch (err) {
        if (this.stopped) return;
        this.connected = false;
        if (err instanceof MatrixApiError && err.code === 'M_UNKNOWN_TOKEN') {
          log.warn('Die Anmeldung ist abgelaufen oder wurde beendet.');
          if (await this.handlers.onTokenInvalid().catch(() => false)) continue;
        } else if (err instanceof MatrixApiError && err.status === 400 && this.since) {
          log.warn('Der Server kennt die gespeicherte Sync-Position nicht, starte neu abgeglichen.', err.message);
          this.since = null;
          this.ready = false;
        }
        const delay = Math.min(60_000, 2000 * 2 ** Math.min(failures++, 5));
        log.warn(`Sync fehlgeschlagen (${(err as Error).message}), neuer Versuch in ${delay / 1000} s.`);
        await new Promise((r) => setTimeout(r, delay));
      }
    }
  }

  private async process(res: SyncResponse, opts: { initial: boolean; ignoreTimeline: boolean }): Promise<void> {
    if (this.crypto) await this.crypto.processSync(res);
    for (const ev of res.account_data?.events ?? []) {
      if (ev.type === 'm.direct') {
        this.rest.setDirectRooms(ev.content);
        this.rooms.dirty = true;
      }
    }

    const join = Object.entries(res.rooms?.join ?? {});
    // Räume, denen der Bot gerade erst beigetreten ist
    const fresh = new Set<MatrixId>();
    // Erst der Zustand aller Räume, dann die Nachrichten, sonst fehlen Rechte und Space-Zuordnung.
    for (const [roomId, data] of join) {
      const isNew = !this.rooms.rooms.has(roomId);
      if (isNew && !opts.initial) fresh.add(roomId);
      const room = this.rooms.ensure(roomId);
      for (const ev of data.state?.events ?? []) this.applyState(roomId, ev);
      for (const ev of data.timeline?.events ?? []) if (ev.state_key !== undefined) this.applyState(roomId, ev);
      const count = data.summary?.['m.joined_member_count'];
      if (count !== undefined && count !== room.joinedCount) {
        room.joinedCount = count;
        this.rooms.dirty = true;
      }
      if (isNew || data.timeline?.limited) this.rest.forgetMembers(roomId);
    }
    for (const roomId of Object.keys(res.rooms?.leave ?? {})) {
      this.rooms.remove(roomId);
      this.rest.forgetMembers(roomId);
      this.handlers.onLeave(roomId);
    }
    if (opts.initial) {
      for (const room of this.rooms.uncounted()) room.joinedCount = await this.rest.memberCount(room.id).catch(() => 0);
    }
    if (this.rooms.dirty || opts.initial) this.handlers.onRoomsChanged();
    if (opts.initial) {
      this.ready = true;
      this.handlers.onReady();
    }

    for (const [roomId, data] of join) {
      let events = data.timeline?.events ?? [];
      for (const ev of events) {
        if (ev.state_key === undefined && ACTIVITY_TYPES.includes(ev.type))
          this.handlers.onActivity(roomId, ev.sender, ev.origin_server_ts);
      }
      if (fresh.has(roomId)) {
        const me = this.rest.self?.id;
        events = events.slice(
          events.findLastIndex((e) => e.type === 'm.room.member' && e.state_key === me && e.content.membership === 'join') + 1,
        );
      }
      for (const ev of events) {
        const stale = opts.initial && Date.now() - ev.origin_server_ts > STALE_MS;
        if (opts.ignoreTimeline) this.rememberReaction(roomId, ev);
        else await this.timelineEvent(roomId, ev, stale);
      }
    }
    for (const [roomId, data] of Object.entries(res.rooms?.invite ?? {})) this.invite(roomId, data.invite_state?.events ?? []);
    if (this.undecryptable.size) await this.retryUndecryptable(!!res.to_device?.events?.length || opts.initial);
  }

  private applyState(roomId: MatrixId, ev: MatrixEvent): void {
    if (ev.type === 'm.room.member' && ev.state_key) {
      const c = ev.content;
      this.rest.noteMembership(roomId, ev.state_key, String(c.membership));
      if (c.is_direct === true) this.rooms.ensure(roomId).direct = true;
      if (c.membership === 'join') {
        this.handlers.onProfile(
          ev.state_key,
          typeof c.displayname === 'string' ? c.displayname : null,
          typeof c.avatar_url === 'string' ? c.avatar_url : null,
        );
      }
      return;
    }
    this.rooms.applyState(roomId, ev);
    if (ev.state_key !== undefined) this.handlers.onState(roomId, ev);
  }

  private async timelineEvent(roomId: MatrixId, ev: MatrixEvent, stale: boolean): Promise<void> {
    if (ev.type === 'm.room.member' && ev.state_key !== undefined) {
      const prev = (ev.unsigned?.prev_content ?? {}) as Json;
      this.handlers.onMember({
        roomId,
        userId: ev.state_key,
        sender: ev.sender,
        membership: String(ev.content.membership),
        previous: String(prev.membership ?? 'leave'),
        displayname: (ev.content.displayname ?? prev.displayname ?? null) as string | null,
        avatar: (ev.content.avatar_url ?? prev.avatar_url ?? null) as string | null,
      });
      return;
    }
    if (ev.type === 'm.room.redaction') {
      const target = ev.redacts ?? (typeof ev.content.redacts === 'string' ? ev.content.redacts : undefined);
      if (!target) return;
      const reaction = this.reactions.get(target);
      if (reaction) {
        this.reactions.delete(target);
        this.handlers.onReaction(false, reaction);
      } else this.handlers.onRedaction(roomId, target);
      return;
    }
    if (ev.state_key !== undefined) return;
    let clear = ev;
    if (ev.type === 'm.room.encrypted' && ev.content?.algorithm) {
      try {
        clear = await this.rest.decryptIfNeeded(roomId, ev);
      } catch (err) {
        log.debug(`Event ${ev.event_id} nicht entschlüsselbar:`, (err as Error).message);
        this.undecryptable.set(ev.event_id, { roomId, ev, at: Date.now(), stale, warned: stale });
        if (this.undecryptable.size > 500) this.undecryptable.delete(this.undecryptable.keys().next().value!);
        return;
      }
    }
    this.deliver(roomId, clear, stale);
  }

  private deliver(roomId: MatrixId, ev: MatrixEvent, stale: boolean): void {
    if (ev.type === 'm.reaction') {
      const r = this.rememberReaction(roomId, ev);
      if (r && !stale) this.handlers.onReaction(true, r);
      return;
    }
    const msg = this.rest.toMessage(roomId, ev);
    if (msg) this.handlers.onMessage(msg, { update: !!msg.edit_id, stale });
  }

  private rememberReaction(roomId: MatrixId, ev: MatrixEvent): StoredReaction | null {
    if (ev.type !== 'm.reaction') return null;
    const rel = (ev.content['m.relates_to'] ?? {}) as Json;
    if (typeof rel.event_id !== 'string' || typeof rel.key !== 'string') return null;
    const r = { roomId, eventId: rel.event_id, userId: ev.sender, key: rel.key };
    this.reactions.set(ev.event_id, r);
    if (this.reactions.size > 20_000) this.reactions.delete(this.reactions.keys().next().value!);
    return r;
  }

  // Schlüssel kommen manchmal erst nach der Nachricht an.
  private async retryUndecryptable(newKeys: boolean): Promise<void> {
    for (const [id, item] of this.undecryptable) {
      const age = Date.now() - item.at;
      if (!item.warned && age > UTD_WARN_MS) {
        item.warned = true;
        log.warn(
          `Eine Nachricht von ${item.ev.sender} in „${this.rooms.name(item.roomId)}“ lässt sich nicht entschlüsseln, der Schlüssel fehlt. Befehle darin sieht der Bot nicht. Meist hilft es, die Nachricht neu zu schreiben.`,
        );
      }
      if (age > UTD_KEEP_MS) {
        this.undecryptable.delete(id);
        continue;
      }
      if (!newKeys) continue;
      const clear = await this.rest.decryptIfNeeded(item.roomId, item.ev).catch(() => null);
      if (!clear) continue;
      this.undecryptable.delete(id);
      this.deliver(item.roomId, clear, item.stale || Date.now() - item.at > STALE_MS);
    }
  }

  private invite(roomId: MatrixId, events: MatrixEvent[]): void {
    const me = this.rest.self?.id;
    const own = events.find((e) => e.type === 'm.room.member' && e.state_key === me && e.content.membership === 'invite');
    if (!own) return;
    const create = events.find((e) => e.type === 'm.room.create');
    const name = events.find((e) => e.type === 'm.room.name')?.content.name;
    this.handlers.onInvite({
      roomId,
      inviter: own.sender,
      isDirect: own.content.is_direct === true,
      isSpace: create?.content.type === 'm.space',
      name: typeof name === 'string' ? name : null,
    });
  }
}
