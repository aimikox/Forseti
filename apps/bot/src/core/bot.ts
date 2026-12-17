import type { CustomCommand, GuildSettings } from '@forseti/shared';
import type { AppConfig } from '../config.js';
import type { Repos } from '../db/repos.js';
import { createLogger } from '../logger.js';
import { Cache } from '../matrix/cache.js';
import { Cdn } from '../matrix/cdn.js';
import { CryptoEngine, type CryptoStatus } from '../matrix/crypto.js';
import { MatrixApiError, MatrixHttp } from '../matrix/http.js';
import { matrixTo, type NameResolver } from '../matrix/markup.js';
import { localpart, RestClient, serverOf } from '../matrix/rest.js';
import { RoomStore } from '../matrix/rooms.js';
import { discoverHomeserver, login } from '../matrix/session.js';
import { type InviteInfo, type MemberChange, type SyncHandlers, SyncLoop } from '../matrix/sync.js';
import type {
  ApiMessage,
  ApiUser,
  CreateMessageBody,
  FileUpload,
  MatrixEvent,
  MatrixId,
  MessageBox,
  MessageCreateEvent,
} from '../matrix/types.js';
import { COLORS, splitArgs } from './format.js';
import { RoomAdmin } from './roomadmin.js';
import { Sanctions } from './sanctions.js';
import type { BotModule, Command, CommandContext, MessageEventContext } from './types.js';

const log = createLogger('bot');

const TICK_MS = 10_000;
const KV_SINCE = 'matrix.since';
const KV_PRIMARY = 'rooms.primary';
const KV_LEFT = 'rooms.left';

const OWNER_RANK = Infinity;

export class Bot implements SyncHandlers {
  readonly cache = new Cache();
  readonly rooms = new RoomStore();
  readonly http = new MatrixHttp('');
  readonly rest: RestClient;
  readonly cdn = new Cdn();
  readonly roomAdmin: RoomAdmin;
  readonly sanctions: Sanctions;
  readonly modules: BotModule[] = [];
  readonly commands = new Map<string, Command>();
  readonly hiddenRooms = new Set<MatrixId>();
  user: ApiUser | null = null;
  readonly startedAt = Date.now();

  private sync: SyncLoop | null = null;
  private cryptoError: string | null = null;
  private stopped = false;
  private tickTimer: NodeJS.Timeout | null = null;
  private ticking = false;
  private readonly userSaveThrottle = new Map<string, number>();
  // Zeitpunkte der letzten Befehle pro Nutzer (Spam-Schutz, Mods ausgenommen).
  private readonly commandHits = new Map<string, number[]>();
  private readonly joinAttempts = new Set<string>();
  private readonly handledInvites = new Set<MatrixId>();

  constructor(
    readonly config: AppConfig,
    readonly repos: Repos,
  ) {
    this.roomAdmin = new RoomAdmin(this);
    this.sanctions = new Sanctions(this);
    this.rest = new RestClient(this.http, this.rooms, this.cache, () => this.names);
  }

  private commandAllowed(guildId: string, userId: string, isMod: boolean): boolean {
    if (isMod) return true;
    const key = `${guildId}:${userId}`;
    const now = Date.now();
    const hits = (this.commandHits.get(key) ?? []).filter((t) => t > now - 10_000);
    if (hits.length >= 5) {
      this.commandHits.set(key, hits);
      return false;
    }
    hits.push(now);
    this.commandHits.set(key, hits);
    if (this.commandHits.size > 5000) {
      for (const [k, list] of this.commandHits) if (!list.some((t) => t > now - 10_000)) this.commandHits.delete(k);
    }
    return true;
  }

  use(module: BotModule): this {
    this.modules.push(module);
    for (const cmd of module.commands ?? []) {
      for (const name of [cmd.name, ...(cmd.aliases ?? [])]) {
        if (this.commands.has(name)) log.warn(`Befehl "${name}" ist doppelt registriert.`);
        this.commands.set(name, cmd);
      }
    }
    return this;
  }

  // Start & Verbindung

  get connected(): boolean {
    return this.sync?.connected ?? false;
  }

  cryptoStatus(): CryptoStatus {
    return this.rest.crypto?.status() ?? { enabled: false, deviceId: null, fingerprint: null, crossSigned: false, error: this.cryptoError };
  }

  async start(): Promise<void> {
    for (let attempt = 0; !this.stopped; attempt++) {
      try {
        await this.signIn();
        break;
      } catch (err) {
        const denied = err instanceof MatrixApiError && (err.status === 403 || err.status === 401);
        const delay = denied ? 5 * 60_000 : Math.min(60_000, 5000 * 2 ** Math.min(attempt, 4));
        log.error(
          denied
            ? `Anmeldung abgelehnt (${(err as MatrixApiError).code}): Bitte MATRIX_USER/MATRIX_PASSWORD bzw. MATRIX_ACCESS_TOKEN prüfen.`
            : `Homeserver nicht erreichbar (${(err as Error).message}).`,
          `Neuer Versuch in ${delay / 1000} s.`,
        );
        await new Promise((r) => setTimeout(r, delay));
      }
    }
    if (this.stopped) return;
    this.tickTimer = setInterval(() => void this.tick(), TICK_MS);
    const sinceKey = () => `${KV_SINCE}:${this.user?.id}:${this.rest.crypto?.deviceId ?? ''}`;
    this.sync = new SyncLoop(this.http, this.rest, this.rooms, this, {
      get: () => this.repos.kv.get<string>(sinceKey()),
      set: (token) => this.repos.kv.set(sinceKey(), token),
    });
    await this.sync.run();
  }

  private async signIn(force = false): Promise<void> {
    if (!this.http.baseUrl) {
      try {
        this.http.setBaseUrl(await discoverHomeserver(this.http, this.config.matrix.homeserverUrl));
      } catch (err) {
        this.http.setBaseUrl('');
        throw err;
      }
      log.info(`Homeserver: ${this.http.baseUrl}`);
    }
    const session = await login(this.http, this.config.matrix, this.repos.kv, force);
    if (this.user && this.user.id !== session.userId) throw new Error('Das Konto hat gewechselt. Bitte den Bot neu starten.');
    this.user = { id: session.userId, username: localpart(session.userId), bot: true };
    this.rest.self = this.user;
    const profile = await this.rest.getUser(session.userId).catch(() => null);
    Object.assign(this.user, { global_name: profile?.global_name ?? null, avatar: profile?.avatar ?? null });
    this.cache.rememberUser(this.user);
    log.info(`Angemeldet als ${session.userId}${session.deviceId ? ` (Gerät ${session.deviceId})` : ''}`);

    if (!this.config.matrix.e2ee) this.cryptoError = 'Turned off in the .env (MATRIX_E2EE=false).';
    else if (!session.deviceId) {
      this.cryptoError = 'The access token does not belong to a device. Encryption needs a sign-in with password.';
      log.warn(this.cryptoError);
    } else if (this.rest.crypto?.deviceId !== session.deviceId) {
      this.rest.crypto?.close();
      this.rest.crypto = null;
      try {
        this.rest.crypto = await CryptoEngine.create(this.http, session.userId, session.deviceId, this.config.dataDir);
      } catch (err) {
        this.cryptoError = (err as Error).message;
        log.error('Verschlüsselung nicht verfügbar, verschlüsselte Räume kann der Bot nicht lesen:', this.cryptoError);
      }
      await this.rest.crypto?.ensureCrossSigning(this.config.matrix.password);
    }
    if (this.config.matrix.synapseAdmin) {
      if (await this.rest.liftOwnRateLimit()) log.info('Synapse-Admin: Rate-Limit für das Bot-Konto ist aufgehoben.');
      else log.warn('SYNAPSE_ADMIN ist gesetzt, aber das Bot-Konto ist kein Server-Admin (oder die Admin-API ist nicht erreichbar).');
    }
  }

  async onTokenInvalid(): Promise<boolean> {
    if (this.config.matrix.accessToken) {
      log.error('Das MATRIX_ACCESS_TOKEN gilt nicht mehr. Bitte ein neues eintragen.');
      return false;
    }
    await this.signIn(true);
    return true;
  }

  stop(): void {
    this.stopped = true;
    if (this.tickTimer) clearInterval(this.tickTimer);
    this.sync?.stop();
    this.rest.crypto?.close();
    this.rest.crypto = null;
  }

  inviteUrl(): string | null {
    return this.user ? matrixTo(this.user.id) : null;
  }

  messageLink(_guildId: string, channelId: string, messageId: string): string {
    return matrixTo(channelId, messageId, this.user ? [serverOf(this.user.id)] : []);
  }

  settings(guildId: string): GuildSettings {
    return this.repos.settings.get(guildId);
  }

  private readonly names: NameResolver = { user: (id) => this.displayName(id), room: (id) => this.rooms.name(id) };

  // Berechtigungen

  isOwner(userId: string): boolean {
    return this.config.ownerIds.includes(userId);
  }

  // Zusätzliche Bot-Admins aus dem Dashboard (Policy-Listen und Takedowns)
  readonly admins = new Set<string>();

  isAdmin(userId: string): boolean {
    return this.isOwner(userId) || this.admins.has(userId);
  }

  private earnedPower(roomId: string, userId: string): number {
    const power = this.rooms.powerOf(roomId, userId);
    return power > this.rooms.defaultPower(roomId) ? power : 0;
  }

  hasLevel(roomId: string, userId: string, level: number): boolean {
    return this.earnedPower(roomId, userId) >= level;
  }

  isMod(guildId: string, userId: string): boolean {
    const { modLevel, modUserIds } = this.settings(guildId).general;
    return this.rank(guildId, userId) >= modLevel || modUserIds.includes(userId);
  }

  rank(guildId: string, userId: string): number {
    if (this.isOwner(userId) || this.cache.guilds.get(guildId)?.ownerId === userId) return OWNER_RANK;
    const { modLevel, modUserIds } = this.settings(guildId).general;
    return Math.max(this.earnedPower(guildId, userId), modUserIds.includes(userId) ? modLevel : 0);
  }

  moderators(guildId: string): string[] {
    const { modLevel, modUserIds } = this.settings(guildId).general;
    const ids = new Set([...this.rooms.usersWithPower(guildId, modLevel), ...modUserIds, ...this.config.ownerIds]);
    return [...ids]
      .filter((id) => id !== this.user?.id && this.isMod(guildId, id))
      .sort((a, b) => this.rooms.powerOf(guildId, b) - this.rooms.powerOf(guildId, a) || a.localeCompare(b));
  }

  permissionWarnings(guildId: string): string[] {
    if (!this.user) return [];
    const me = this.user.id;
    const weak = this.cache.roomsOf(guildId).filter((room) => {
      const power = this.rooms.powerOf(room, me);
      return power < Math.max(...(['kick', 'ban', 'redact', 'm.room.power_levels'] as const).map((w) => this.rooms.required(room, w)));
    });
    if (!weak.length) return [];
    const names = weak.slice(0, 8).map((r) => this.rooms.name(r));
    return [`The bot lacks admin rights (power level 100) in: ${names.join(', ')}${weak.length > 8 ? ' …' : ''}`];
  }

  async send(channelId: string, content: string | CreateMessageBody, files?: FileUpload[]): Promise<ApiMessage | undefined> {
    const body: CreateMessageBody = typeof content === 'string' ? { content } : content;
    body.allowed_mentions ??= { parse: ['users'] };
    try {
      return await this.rest.sendMessage(channelId, body, files);
    } catch (err) {
      log.warn(`Nachricht in ${this.rooms.name(channelId)} konnte nicht gesendet werden:`, (err as Error).message);
      return undefined;
    }
  }

  async sendDm(userId: string, content: string | CreateMessageBody): Promise<boolean> {
    try {
      const room = await this.rest.createDm(userId);
      await this.rest.sendMessage(room, typeof content === 'string' ? { content } : content);
      return true;
    } catch (err) {
      log.debug(`DM an ${userId} fehlgeschlagen:`, (err as Error).message);
      return false;
    }
  }

  async log(guildId: string, box: MessageBox): Promise<void> {
    const channelId = this.settings(guildId).general.logChannelId;
    if (!channelId) return;
    await this.send(channelId, { boxes: [{ timestamp: new Date().toISOString(), ...box }], allowed_mentions: { parse: [] } });
  }

  deleteLater(channelId: string, messageId: string, ms: number): void {
    setTimeout(() => {
      this.rest.deleteMessage(channelId, messageId).catch(() => undefined);
    }, ms).unref();
  }

  rememberUser(u: ApiUser | undefined): void {
    const cached = this.cache.rememberUser(u);
    if (!cached || cached.id === this.user?.id) return;
    const last = this.userSaveThrottle.get(cached.id) ?? 0;
    if (Date.now() - last > 600_000) {
      this.userSaveThrottle.set(cached.id, Date.now());
      this.repos.users.remember(cached.id, cached.displayName, cached.avatar);
    }
  }

  displayName(userId: string): string {
    return this.cache.users.get(userId)?.displayName ?? this.repos.users.get(userId)?.username ?? (localpart(userId) || userId);
  }

  async avatarImage(mxc: string | null | undefined, size = 256): Promise<Buffer | null> {
    if (!mxc) return null;
    return this.rest
      .downloadMedia(mxc, 5 * 1024 * 1024, size)
      .then((r) => r?.data ?? null)
      .catch(() => null);
  }

  // Ereignisse vom Homeserver

  onReady(): void {
    log.info(`Bereit: ${this.cache.guilds.size} Space(s), ${this.rooms.rooms.size} Räume.`);
    for (const m of this.modules) {
      m.onReady?.().catch((err) => log.error(`onReady in ${m.name}:`, err));
    }
  }

  onRoomsChanged(): void {
    this.refreshGuilds();
    if (this.config.matrix.autoJoinSpaceRooms) void this.joinSpaceRooms();
  }

  refreshGuilds(): void {
    const before = new Set(this.cache.guilds.keys());
    const guilds = this.rooms.buildGuilds({
      hidden: new Set([...this.rest.directRoomIds(), ...this.hiddenRooms]),
      extra: this.repos.tickets.openRooms(),
    });
    const chosen = this.repos.kv.get<Record<MatrixId, MatrixId>>(KV_PRIMARY) ?? {};
    this.cache.setGuilds(guilds, (room, candidates) => {
      if (chosen[room] && candidates.includes(chosen[room])) return chosen[room];
      const parent = this.rooms.rooms.get(room)?.canonicalParent;
      return parent && candidates.find((g) => g === parent || this.cache.guilds.get(g)?.channels.has(parent));
    });
    for (const g of guilds) {
      if (before.delete(g.id)) continue;
      this.repos.stats.snapshot(g.id, g.memberCount);
      log.info(`${g.isSpace ? 'Space' : 'Raum'} verfügbar: ${g.name} (${g.id}), ${g.memberCount} Mitglieder, ${g.channels.size} Räume`);
    }
    for (const id of before) log.info(`Nicht mehr verfügbar: ${id}`);
  }

  setPrimary(roomId: MatrixId, guildId: MatrixId): void {
    this.repos.kv.set(KV_PRIMARY, { ...this.repos.kv.get<Record<MatrixId, MatrixId>>(KV_PRIMARY), [roomId]: guildId });
    this.refreshGuilds();
  }

  // Merkt sich Räume, die der Bot absichtlich verlassen hat (`left` = false: wieder vergessen).
  markLeft(roomId: MatrixId, left: boolean): void {
    const list = this.repos.kv.get<MatrixId[]>(KV_LEFT) ?? [];
    if (list.includes(roomId) !== left) this.repos.kv.set(KV_LEFT, left ? [...list, roomId] : list.filter((r) => r !== roomId));
  }

  private async joinSpaceRooms(): Promise<void> {
    const left = new Set(this.repos.kv.get<MatrixId[]>(KV_LEFT) ?? []);
    for (const space of [...this.rooms.rooms.values()].filter((r) => r.isSpace)) {
      for (const [id, child] of space.children) {
        if (left.has(id)) continue;
        const key = `${id}|${child.ts}`;
        if (this.rooms.rooms.has(id) || this.joinAttempts.has(key)) continue;
        this.joinAttempts.add(key);
        try {
          await this.rest.joinRoom(id, child.via);
          log.info(`Raum ${id} aus dem Space „${this.rooms.name(space.id)}“ beigetreten.`);
        } catch (err) {
          log.info(`Raum ${id} im Space „${this.rooms.name(space.id)}“ braucht eine Einladung für den Bot (${(err as Error).message}).`);
        }
      }
    }
  }

  private invitedByAllowed(inviter: MatrixId): boolean {
    if (this.isOwner(inviter)) return true;
    const policy = this.config.matrix.invitePolicy;
    return policy === 'all' || (policy === 'homeserver' && !!this.user && serverOf(inviter) === serverOf(this.user.id));
  }

  async handleInviteMyself<T>(roomId: MatrixId, fn: () => Promise<T>): Promise<T> {
    this.handledInvites.add(roomId);
    try {
      return await fn();
    } finally {
      setTimeout(() => this.handledInvites.delete(roomId), 10_000).unref();
    }
  }

  onInvite(invite: InviteInfo): void {
    if (this.handledInvites.has(invite.roomId)) return;
    this.handledInvites.add(invite.roomId);
    void (async () => {
      const label = `${invite.isSpace ? 'Space' : invite.isDirect ? 'Direktnachricht' : 'Raum'} ${invite.name ?? invite.roomId}`;
      if (!this.invitedByAllowed(invite.inviter)) {
        log.warn(`Einladung von ${invite.inviter} in ${label} abgelehnt (MATRIX_INVITES=${this.config.matrix.invitePolicy}).`);
        await this.rest.leaveRoom(invite.roomId);
        return;
      }
      // Vor dem Beitritt vermerken, damit der Raum nie kurz in der Space-Auswahl auftaucht
      if (invite.isDirect) await this.rest.markDirect(invite.inviter, invite.roomId);
      await this.rest.joinRoom(invite.roomId, [serverOf(invite.inviter)]);
      this.markLeft(invite.roomId, false);
      log.info(`Einladung von ${invite.inviter} angenommen: ${label}`);
    })()
      .catch((err) => log.warn(`Einladung in ${invite.roomId} fehlgeschlagen:`, (err as Error).message))
      .finally(() => this.handledInvites.delete(invite.roomId));
  }

  onProfile(userId: MatrixId, displayname: string | null, avatar: string | null): void {
    this.rememberUser({ id: userId, username: localpart(userId), global_name: displayname ?? localpart(userId), avatar });
    if (userId === this.user?.id) Object.assign(this.user, { global_name: displayname, avatar });
  }

  onMember(c: MemberChange): void {
    void this.handleMember(c).catch((err) => log.error('Fehler bei Mitglieder-Ereignis:', err));
  }

  private async handleMember(c: MemberChange): Promise<void> {
    if (c.userId === this.user?.id) return;
    const guilds = this.cache.guildsOf(c.roomId);
    if (!guilds.length) return;
    const joined = c.membership === 'join' && c.previous !== 'join';
    const left = c.previous === 'join' && (c.membership === 'leave' || c.membership === 'ban');
    if (c.previous === 'ban' && c.membership !== 'ban' && c.sender !== this.user?.id)
      for (const g of guilds) this.sanctions.forgetBan(g, c.userId);
    if (joined) for (const g of guilds) if (await this.sanctions.enforceOnJoin(g, c.roomId, c.userId)) return;
    if (['join', 'invite', 'knock'].includes(c.membership) && c.previous !== c.membership && c.previous !== 'join') {
      for (const g of guilds) {
        for (const m of this.modules) {
          if (await m.onMembership?.(g, c.roomId, c.userId, c.membership).catch((err) => log.error(`onMembership in ${m.name}:`, err)))
            return;
        }
      }
    }
    const guildId = c.roomId;
    if (!this.cache.guilds.has(guildId)) return;

    const count = this.cache.guilds.get(guildId)?.memberCount ?? 0;
    const user: ApiUser = {
      id: c.userId,
      username: localpart(c.userId),
      global_name: c.displayname ?? localpart(c.userId),
      avatar: c.avatar,
    };
    if (joined) {
      this.repos.stats.join(guildId, count);
      this.rememberUser(user);
      await this.forEachModule('onMemberAdd', (m) => m.onMemberAdd?.({ guild_id: guildId, user }));
    } else if (left) {
      this.repos.stats.leave(guildId, count);
      await this.forEachModule('onMemberRemove', (m) => m.onMemberRemove?.({ guild_id: guildId, user }));
    }
  }

  onMessage(msg: ApiMessage, opts: { update: boolean; stale: boolean }): void {
    for (const m of this.modules) {
      try {
        m.onRawMessage?.(msg, opts.update);
      } catch (err) {
        log.error(`onRawMessage in ${m.name}:`, err);
      }
    }
    if (opts.update || opts.stale) return;
    this.handleMessage(msg).catch((err) => log.error('Fehler bei Nachricht:', err));
  }

  onActivity(roomId: MatrixId, userId: MatrixId, at: number): void {
    if (userId === this.user?.id) return;
    for (const guildId of this.cache.guildsOf(roomId)) {
      for (const m of this.modules) {
        try {
          // Die Zeit stammt vom Server des Absenders, nie in die Zukunft reichen lassen
          m.onActivity?.(guildId, userId, Math.min(at, Date.now()));
        } catch (err) {
          log.error(`onActivity in ${m.name}:`, err);
        }
      }
    }
  }

  onState(roomId: MatrixId, ev: MatrixEvent): void {
    for (const m of this.modules) {
      try {
        m.onRoomState?.(roomId, ev);
      } catch (err) {
        log.error(`onRoomState in ${m.name}:`, err);
      }
    }
  }

  onLeave(roomId: MatrixId): void {
    for (const m of this.modules) {
      try {
        m.onRoomLeave?.(roomId);
      } catch (err) {
        log.error(`onRoomLeave in ${m.name}:`, err);
      }
    }
  }

  onRedaction(roomId: MatrixId, eventId: MatrixId): void {
    const e = { id: eventId, channel_id: roomId, guild_id: this.cache.channelGuild.get(roomId) };
    void this.forEachModule('onMessageDelete', (m) => m.onMessageDelete?.(e));
  }

  onReaction(added: boolean, r: { roomId: MatrixId; eventId: MatrixId; userId: MatrixId; key: string }): void {
    const guildId = this.cache.channelGuild.get(r.roomId);
    if (!guildId || r.userId === this.user?.id) return;
    const e = { guild_id: guildId, channel_id: r.roomId, message_id: r.eventId, user_id: r.userId, emoji: { name: r.key } };
    void (added
      ? this.forEachModule('onReactionAdd', (m) => m.onReactionAdd?.(e))
      : this.forEachModule('onReactionRemove', (m) => m.onReactionRemove?.(e)));
  }

  private async forEachModule(hook: string, fn: (m: BotModule) => Promise<unknown> | undefined): Promise<void> {
    for (const m of this.modules) {
      try {
        await fn(m);
      } catch (err) {
        log.error(`${hook} in ${m.name}:`, err);
      }
    }
  }

  private async handleMessage(message: MessageCreateEvent): Promise<void> {
    if (message.author.bot || message.author.id === this.user?.id) return;
    const guildId = message.guild_id;
    if (!guildId) return this.handleOutside(message);
    this.repos.stats.message(guildId);

    const ctx: MessageEventContext = { message, guildId, settings: this.settings(guildId), isMod: this.isMod(guildId, message.author.id) };

    // 1. Filter (Auto-Moderation), kann die Verarbeitung abbrechen
    for (const m of this.modules) {
      if (!m.onMessage) continue;
      try {
        if (await m.onMessage(ctx)) return;
      } catch (err) {
        log.error(`onMessage in ${m.name}:`, err);
      }
    }

    // 2. Befehle
    await this.handleCommand(ctx);

    // 3. Nachgelagerte Verarbeitung (XP usw.)
    await this.forEachModule('afterMessage', (m) => m.afterMessage?.(ctx));
  }

  private async handleOutside(message: MessageCreateEvent): Promise<void> {
    const candidates = [...this.cache.guilds.keys()].filter(
      (g) => this.commandBody(message.content, this.settings(g).general.prefix) !== null,
    );
    for (const guildId of candidates) {
      const member = await this.rest.membership(guildId, message.author.id).catch(() => null);
      if (member?.membership !== 'join' && !this.isOwner(message.author.id)) continue;
      return this.handleCommand({
        message,
        guildId,
        settings: this.settings(guildId),
        isMod: this.isMod(guildId, message.author.id),
        outside: true,
      });
    }
    if (candidates.length)
      log.info(
        `Befehl von ${message.author.id} in „${this.rooms.name(message.channel_id)}“ ignoriert: Der Absender ist in keinem Space des Bots.`,
      );
  }

  // Text nach Präfix oder Bot-Erwähnung; null = kein Befehl.
  private commandBody(content: string, prefix: string): string | null {
    if (content.startsWith(prefix)) return content.slice(prefix.length);
    if (!this.user) return null;
    for (const start of [`<@${this.user.id}>`, this.user.id, this.user.global_name, `@${this.user.global_name}`]) {
      if (!start || start === '@null' || !content.toLowerCase().startsWith(start.toLowerCase())) continue;
      const rest = content.slice(start.length);
      if (start.startsWith('<@') || /^\s*[:,]/.test(rest)) return rest.replace(/^\s*[:,]?\s*/, '');
    }
    return null;
  }

  private async handleCommand(ectx: MessageEventContext): Promise<void> {
    const { message, settings, guildId } = ectx;
    const body = this.commandBody(message.content, settings.general.prefix);
    if (body === null) return;
    const match = /^(\S+)\s*([\s\S]*)$/.exec(body.trim());
    if (!match) return;
    const name = match[1]!.toLowerCase();
    const rest = match[2] ?? '';

    const reply: CommandContext['reply'] = (c) => {
      const payload: CreateMessageBody = typeof c === 'string' ? { content: c } : { ...c };
      payload.message_reference ??= { message_id: message.id, channel_id: message.channel_id, guild_id: guildId };
      payload.message_reference.thread_id ??= message.message_reference?.thread_id;
      payload.allowed_mentions ??= { parse: ['users'], replied_user: false };
      return this.send(message.channel_id, payload);
    };

    const custom = this.findCustomCommand(ectx, name);
    const cmd = this.commands.get(name);
    if (!custom && !cmd) {
      this.explainUnknown(ectx, name);
      return;
    }
    if (!custom && cmd!.module && !(settings[cmd!.module] as { enabled?: boolean }).enabled) {
      log.info(`Befehl „${name}“ in „${this.rooms.name(message.channel_id)}“ ignoriert: Das Modul ist dort abgeschaltet.`);
      return;
    }
    if (!this.commandAllowed(guildId, message.author.id, ectx.isMod)) return;
    if (!custom && cmd!.permission === 'admin' && !this.isAdmin(message.author.id)) {
      await reply('⛔ Only bot admins can use this command.');
      return;
    }
    if (!custom && cmd!.permission === 'mod') {
      if (!ectx.isMod) {
        await reply(`⛔ You need moderator rights for that (power level ${settings.general.modLevel} in the space).`);
        return;
      }
      if (ectx.outside) {
        await reply('This only works in a room that belongs to a space.');
        return;
      }
    }

    try {
      const ctx = this.makeContext(ectx, name, rest, reply);
      await (custom ? this.runCustomCommand(custom, ctx) : cmd!.run(ctx));
    } catch (err) {
      log.error(`Befehl ${name} fehlgeschlagen:`, err);
      const msg =
        err instanceof MatrixApiError && err.status === 403
          ? "I don't have the required permissions for that (power level)."
          : err instanceof MatrixApiError
            ? `The Matrix server reported an error (${err.code}).`
            : 'Something went wrong.';
      await reply({ boxes: [{ description: `❌ ${msg}`, color: COLORS.danger }] });
    }
  }

  runCustomCommand: (cmd: CustomCommand, ctx: CommandContext) => Promise<void> = async () => undefined;

  private findCustomCommand(ectx: MessageEventContext, name: string): CustomCommand | undefined {
    const active = (g: string) => this.settings(g).customCommands.enabled;
    const own = this.cache.guildsOf(ectx.message.channel_id);
    return this.repos.customCommands.resolve(
      (own.length ? own : [ectx.guildId]).filter(active),
      [...this.cache.guilds.keys()].filter(active),
      name,
    );
  }

  // Schreibt ins Log, warum ein Befehl keine Antwort bekommt, sonst sieht das aus wie ein hängender Bot.
  private explainUnknown(ectx: MessageEventContext, name: string): void {
    if (!/^[\p{L}\p{N}_-]{1,32}$/u.test(name)) return;
    const where = `Befehl „${name}“ in „${this.rooms.name(ectx.message.channel_id)}“`;
    for (const [id, g] of this.cache.guilds) {
      const cmd = this.repos.customCommands.find(id, name);
      if (!cmd) continue;
      const why = !this.settings(id).customCommands.enabled
        ? 'die eigenen Befehle sind dort abgeschaltet'
        : !cmd.enabled
          ? 'er ist abgeschaltet'
          : 'er gilt nur in den Räumen dieses Space („Überall verfügbar“ ist aus)';
      log.info(`${where} ignoriert: Es gibt ihn in „${g.name}“, aber ${why}.`);
      return;
    }
    log.info(`${where} gibt es nicht.`);
  }

  private makeContext(ectx: MessageEventContext, name: string, rest: string, reply: CommandContext['reply']): CommandContext {
    return {
      bot: this,
      message: ectx.message,
      guildId: ectx.guildId,
      channelId: ectx.message.channel_id,
      author: ectx.message.author,
      args: splitArgs(rest),
      rest,
      settings: ectx.settings,
      prefix: ectx.settings.general.prefix,
      commandName: name,
      isMod: ectx.isMod,
      reply,
    };
  }

  private async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    const now = Date.now();
    try {
      if (this.connected) {
        await this.sanctions.tick(now).catch((err) => log.error('Strafen-Ablauf:', err));
        await this.forEachModule('onTick', (m) => m.onTick?.(now));
      }
      this.repos.sessions.purgeExpired();
    } finally {
      this.ticking = false;
    }
  }
}
