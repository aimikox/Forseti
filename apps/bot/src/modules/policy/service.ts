import {
  defaultPolicyGlobal,
  policyGlobalSchema,
  type PolicyCreate,
  type PolicyGlobalConfig,
  type PolicyGuildStatus,
  type PolicyKind,
  type PolicyListInfo,
  type PolicyRecommendation,
  type PolicyRuleInfo,
  type PolicyRuleInput,
  type PolicyStatus,
  type RedactResult,
  type TakedownEntry,
  type WhitelistEntry,
  type WhitelistRelease,
} from '@forseti/shared';
import { randomUUID } from 'node:crypto';
import type { Bot } from '../../core/bot.js';
import { NothingToDo } from '../../core/sanctions.js';
import { createLogger } from '../../logger.js';
import { MatrixApiError } from '../../matrix/http.js';
import { parseMatrixTo } from '../../matrix/markup.js';
import { serverOf } from '../../matrix/rest.js';
import { isPolicyRoomType } from '../../matrix/rooms.js';
import type { MatrixEvent, MatrixId } from '../../matrix/types.js';
import type { ModerationService } from '../moderation.js';
import {
  aclEquals,
  buildAcl,
  globMatchesServer,
  globToRegex,
  isGlob,
  kindOfEntity,
  kindOfType,
  parseRule,
  RECOMMENDATION_VALUE,
  RULE_TYPES,
  ruleMatches,
  ruleStateKey,
  sha256,
  SHORTCODE_TYPE,
  toInfo,
  type PolicyRule,
} from './rules.js';

const log = createLogger('policy');

const KV_CONFIG = 'policy.config';
const KV_OWN = 'policy.own';
const KV_WATCHED = 'policy.watched';
const KV_TAKEDOWNS = 'policy.takedowns';
const KV_APPLIED = 'policy.applied';
const KV_ACL = 'policy.aclRooms';
const KV_LAST = 'policy.lastSync';
const KV_WHITELIST = 'policy.whitelist';
const MAX_WHITELIST = 500;

const SYNC_DELAY_MS = 3000;
const ROOM_HASH_TTL_MS = 30 * 60_000;
const MAX_TAKEDOWNS = 500;
const MAX_REDACT_PER_ROOM = 5000;
// Server-Takedowns: wie oft die Räume des Homeservers und das Raumverzeichnis des Servers geprüft werden
const SERVER_SCAN_MS = 30_000;
const DIRECTORY_SCAN_MS = 6 * 60 * 60_000;
const MAX_DIRECTORY_ROOMS = 2000;
const MAX_SERVER_ROOMS = 5000;

interface Watched {
  roomId: MatrixId;
  via: string[];
  addedAt: number;
}

type LastSync = NonNullable<PolicyStatus['lastSync']>;

interface Index {
  allow: PolicyRule[];
  exact: Map<string, PolicyRule[]>;
  hashed: Map<string, PolicyRule[]>;
  globs: PolicyRule[];
}

export class PolicyError extends Error {}

export interface RoomRef {
  idOrAlias: string;
  via: string[];
}

// Raum-ID, Alias, <#…> oder matrix.to-Link
export function parseRoomRef(input: string | undefined): RoomRef | null {
  if (!input) return null;
  const raw = input.trim().replace(/^<#(.+)>$/, '$1');
  const link = parseMatrixTo(raw);
  if (link) {
    if (!/^[!#]/.test(link.id)) return null;
    const via = [...raw.matchAll(/[?&]via=([^&]+)/g)].map((m) => decodeURIComponent(m[1]!));
    return { idOrAlias: link.id, via };
  }
  if (/^![^\s<>"]+$/.test(raw) || /^#[^\s:<>"]+:[^\s<>"]+$/.test(raw)) return { idOrAlias: raw, via: [] };
  return null;
}

// Policy-Listen (eigene und abonnierte), Umsetzung in den Spaces, Takedowns und Massenlöschung.
export class PolicyService {
  private readonly lists = new Map<MatrixId, Map<string, PolicyRule>>();
  private readonly shortcodes = new Map<MatrixId, string>();
  private index: Record<PolicyKind, Index> | null = null;
  private timer: NodeJS.Timeout | null = null;
  private syncing: Promise<void> | null = null;
  private again = false;
  private ready = false;
  private roomHashes: { at: number; map: Map<string, MatrixId> } | null = null;
  private readonly warnedOwnRooms = new Set<string>();
  private lastServerScan = 0;
  private serverScanning: Promise<void> | null = null;
  private readonly directoryScans = new Map<string, number>();
  // Räume, die schon gesperrt waren, bevor ein Server-Takedown sie traf (werden beim Aufheben nicht entsperrt)
  private readonly blockedBefore = new Set<MatrixId>();
  // Whitelist samt vorbereiteten Mustern (wird bei jedem Bann-Abgleich pro Mitglied gefragt)
  private wl: { entry: WhitelistEntry; re: RegExp | null }[] | null = null;

  constructor(
    private readonly bot: Bot,
    private readonly moderation: ModerationService,
  ) {
    this.applyAdmins();
    for (const id of this.listIds()) this.bot.hiddenRooms.add(id);
  }

  // Einstellungen

  get config(): PolicyGlobalConfig {
    const stored = this.bot.repos.kv.get<Partial<PolicyGlobalConfig>>(KV_CONFIG) ?? {};
    const parsed = policyGlobalSchema.safeParse({ ...defaultPolicyGlobal(), ...stored });
    return parsed.success ? parsed.data : defaultPolicyGlobal();
  }

  saveConfig(cfg: PolicyGlobalConfig): void {
    this.bot.repos.kv.set(KV_CONFIG, cfg);
    this.applyAdmins();
    this.schedule();
  }

  private applyAdmins(): void {
    this.bot.admins.clear();
    for (const id of this.config.adminUserIds) this.bot.admins.add(id);
  }

  ownId(): MatrixId | null {
    return this.bot.repos.kv.get<MatrixId>(KV_OWN);
  }

  private watched(): Watched[] {
    return this.bot.repos.kv.get<Watched[]>(KV_WATCHED) ?? [];
  }

  listIds(): MatrixId[] {
    const own = this.ownId();
    return [...(own ? [own] : []), ...this.watched().map((w) => w.roomId)];
  }

  private get homeserver(): string {
    return this.bot.user ? serverOf(this.bot.user.id) : '';
  }

  activeGuilds(): MatrixId[] {
    return [...this.bot.cache.guilds.keys()].filter((g) => this.bot.settings(g).policy.enabled);
  }

  // Zustand aus dem Sync

  onRoomState(roomId: MatrixId, ev: MatrixEvent): void {
    if (ev.type === SHORTCODE_TYPE && ev.state_key === '') {
      const code = ev.content?.shortcode;
      if (typeof code === 'string' && code) this.shortcodes.set(roomId, code);
      else this.shortcodes.delete(roomId);
      return;
    }
    if (ev.type === 'm.room.create' && isPolicyRoomType(this.bot.rooms.rooms.get(roomId)?.roomType ?? null)) this.bot.hiddenRooms.add(roomId);
    if (!kindOfType(ev.type) || ev.state_key === undefined) return;
    let list = this.lists.get(roomId);
    if (!list) this.lists.set(roomId, (list = new Map()));
    const key = `${ev.type}|${ev.state_key}`;
    const rule = parseRule(roomId, ev);
    if (rule) list.set(key, rule);
    else list.delete(key);
    if (this.listIds().includes(roomId)) {
      this.index = null;
      this.schedule();
    }
  }

  onRoomLeave(roomId: MatrixId): void {
    if (this.lists.delete(roomId)) this.index = null;
  }

  onReady(): void {
    this.ready = true;
    this.schedule(1000);
  }

  // Regeln aller Listen, in denen der Bot gerade ist
  private activeRules(): PolicyRule[] {
    return this.listIds()
      .filter((id) => this.bot.rooms.rooms.has(id))
      .flatMap((id) => [...(this.lists.get(id)?.values() ?? [])]);
  }

  private getIndex(): Record<PolicyKind, Index> {
    if (this.index) return this.index;
    const make = (): Index => ({ allow: [], exact: new Map(), hashed: new Map(), globs: [] });
    const idx = { user: make(), room: make(), server: make() };
    for (const r of this.activeRules()) {
      const i = idx[r.kind];
      if (r.recommendation === 'allow') i.allow.push(r);
      else if (r.recommendation === 'ban' || r.recommendation === 'takedown') {
        if (r.entity && !isGlob(r.entity)) i.exact.set(r.entity.toLowerCase(), [...(i.exact.get(r.entity.toLowerCase()) ?? []), r]);
        else if (r.entity) i.globs.push(r);
        else if (r.hash) i.hashed.set(r.hash, [...(i.hashed.get(r.hash) ?? []), r]);
      }
    }
    return (this.index = idx);
  }

  // Bann- oder Takedown-Regel, die auf diesen Wert passt; Whitelist und Ausnahmen (allow) gehen vor.
  match(kind: PolicyKind, value: string): PolicyRule | null {
    if (this.whitelisted(kind, value)) return null;
    const idx = this.getIndex()[kind];
    let hash: string | undefined;
    const hashOf = () => (hash ??= sha256(value));
    if (idx.allow.some((r) => ruleMatches(r, value, hashOf))) return null;
    const hits = [...(idx.exact.get(value.toLowerCase()) ?? []), ...(idx.hashed.get(hashOf()) ?? []), ...idx.globs.filter((r) => r.matcher!.test(value))];
    return hits.find((r) => r.recommendation === 'takedown') ?? hits[0] ?? null;
  }

  // Warum etwas nicht gesperrt werden darf: lokale Whitelist oder Ausnahme-Regel (allow) in einer Liste
  private allowedBy(kind: PolicyKind, value: string): 'whitelist' | 'rule' | null {
    if (this.whitelisted(kind, value)) return 'whitelist';
    let hash: string | undefined;
    const hashOf = () => (hash ??= sha256(value));
    return this.getIndex()[kind].allow.some((r) => ruleMatches(r, value, hashOf)) ? 'rule' : null;
  }

  private denyList(): string[] {
    const idx = this.getIndex().server;
    const allowed = new Set(idx.allow.map((r) => r.entity).filter((e): e is string => !!e));
    // Ein ACL kennt keine Ausnahmen: ein Platzhalter, der einen freigegebenen Server träfe, fällt deshalb ganz weg
    const servers = this.whitelistEntries().filter((w) => w.entry.kind === 'server');
    const freed = (deny: string) => servers.some((w) => w.re!.test(deny) || (!isGlob(w.entry.entity) && globMatchesServer(deny, w.entry.entity)));
    const deny = [...[...idx.exact.values()].flat(), ...idx.globs].map((r) => r.entity!).filter((e) => !allowed.has(e) && !freed(e));
    return buildAcl(this.homeserver, deny).deny;
  }

  listName(roomId: MatrixId): string {
    return this.shortcodes.get(roomId) ?? this.bot.rooms.name(roomId);
  }

  // Umsetzen

  schedule(delay = SYNC_DELAY_MS): void {
    if (!this.ready) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.syncNow().catch((err) => log.error('Abgleich fehlgeschlagen:', err));
    }, delay);
    this.timer.unref();
  }

  async syncNow(): Promise<LastSync> {
    if (this.syncing) {
      this.again = true;
      await this.syncing;
      return this.lastSync() ?? { at: Date.now(), banned: 0, aclRooms: 0, errors: [] };
    }
    const result: LastSync = { at: Date.now(), banned: 0, aclRooms: 0, errors: [] };
    this.syncing = (async () => {
      await this.publishOwnTakedowns().catch((err) => result.errors.push(`Publish: ${(err as Error).message}`));
      do {
        this.again = false;
        for (const guildId of this.bot.cache.guilds.keys()) {
          const s = this.bot.settings(guildId).policy;
          try {
            if (s.enabled && s.banUsers) result.banned += await this.syncMembers(guildId);
            result.aclRooms += await this.syncAcl(guildId, s.enabled && s.serverAcl, result.errors);
          } catch (err) {
            result.errors.push(`${this.bot.rooms.name(guildId)}: ${(err as Error).message}`);
          }
        }
        if (this.config.applyRoomTakedowns && this.bot.config.matrix.synapseAdmin) {
          await this.applyListTakedowns().catch((err) => result.errors.push(`Takedown: ${(err as Error).message}`));
        }
      } while (this.again);
    })();
    try {
      await this.syncing;
    } finally {
      this.syncing = null;
    }
    result.errors = result.errors.slice(0, 20);
    this.bot.repos.kv.set(KV_LAST, result);
    if (result.banned || result.aclRooms) log.info(`Policy-Abgleich: ${result.banned} gebannt, ACL in ${result.aclRooms} Räumen aktualisiert.`);
    for (const e of result.errors) log.warn('Policy-Abgleich:', e);
    return result;
  }

  private lastSync(): LastSync | null {
    return this.bot.repos.kv.get<LastSync>(KV_LAST);
  }

  private protectedFrom(userId: MatrixId): boolean {
    return userId === this.bot.user?.id || this.bot.isAdmin(userId);
  }

  private async members(guildId: MatrixId): Promise<Set<MatrixId>> {
    const users = new Set<MatrixId>();
    for (const room of this.bot.cache.roomsOf(guildId)) {
      const list = await this.bot.rest.allMembers(room).catch(() => []);
      for (const m of list) if (['join', 'invite', 'knock'].includes(m.membership)) users.add(m.userId);
    }
    return users;
  }

  private async syncMembers(guildId: MatrixId): Promise<number> {
    if (!this.getIndex().user.exact.size && !this.getIndex().user.hashed.size && !this.getIndex().user.globs.length) return 0;
    let banned = 0;
    for (const userId of await this.members(guildId)) {
      if (this.protectedFrom(userId) || this.bot.repos.sanctions.get(guildId, userId, 'ban')) continue;
      const rule = this.match('user', userId);
      if (rule && (await this.applyBan(guildId, userId, rule))) banned++;
    }
    return banned;
  }

  async onMembership(guildId: MatrixId, _roomId: MatrixId, userId: MatrixId): Promise<boolean> {
    const s = this.bot.settings(guildId).policy;
    if (!s.enabled || !s.banUsers || this.protectedFrom(userId)) return false;
    if (this.bot.repos.sanctions.get(guildId, userId, 'ban')) return false;
    const rule = this.match('user', userId);
    return rule ? this.applyBan(guildId, userId, rule) : false;
  }

  private async applyBan(guildId: MatrixId, userId: MatrixId, rule: PolicyRule): Promise<boolean> {
    const s = this.bot.settings(guildId).policy;
    const reason = `Policy list ${this.listName(rule.listId)}: ${rule.reason || (rule.recommendation === 'takedown' ? 'takedown' : 'no reason given')}`;
    try {
      const result = await this.bot.sanctions.ban(guildId, userId, {
        reason,
        until: null,
        redactSince: s.redactOnBan ? Date.now() - 3_600_000 : undefined,
      });
      const botId = this.bot.user?.id ?? '0';
      const infraction = this.bot.repos.infractions.add(guildId, userId, botId, 'ban', reason);
      await this.moderation.logAction(guildId, 'ban', userId, botId, reason, undefined, infraction.id, result);
      const applied = this.bot.repos.kv.get<Record<string, { listId: string; at: number }>>(KV_APPLIED) ?? {};
      applied[`${guildId}|${userId}`] = { listId: rule.listId, at: Date.now() };
      this.bot.repos.kv.set(KV_APPLIED, applied);
      log.info(`${userId} in „${this.bot.rooms.name(guildId)}“ gebannt (${reason}).`);
      return true;
    } catch (err) {
      if (!(err instanceof NothingToDo)) log.warn(`Bann von ${userId} in ${this.bot.rooms.name(guildId)} fehlgeschlagen:`, (err as Error).message);
      return false;
    }
  }

  // Hebt Bänne auf, die der Bot wegen einer (inzwischen entfernten) Regel verhängt hat.
  private async liftAppliedBans(userId: MatrixId): Promise<number> {
    const applied = this.bot.repos.kv.get<Record<string, { listId: string; at: number }>>(KV_APPLIED) ?? {};
    let lifted = 0;
    for (const key of Object.keys(applied)) {
      const [guildId, user] = key.split('|') as [string, string];
      if (user !== userId) continue;
      delete applied[key];
      if (!this.bot.cache.guilds.has(guildId)) continue;
      try {
        await this.moderation.unban(guildId, userId, this.bot.user?.id ?? '0', 'Policy rule removed');
        lifted++;
      } catch (err) {
        if (!(err instanceof NothingToDo)) log.warn(`Entbannen von ${userId} fehlgeschlagen:`, (err as Error).message);
      }
    }
    this.bot.repos.kv.set(KV_APPLIED, applied);
    return lifted;
  }

  private canSendState(roomId: MatrixId, type: string): boolean {
    const me = this.bot.user?.id;
    return !!me && this.bot.rooms.powerOf(roomId, me) >= this.bot.rooms.required(roomId, type as `m.${string}`);
  }

  private async syncAcl(guildId: MatrixId, active: boolean, errors: string[]): Promise<number> {
    const managed = new Set(this.bot.repos.kv.get<MatrixId[]>(KV_ACL) ?? []);
    const acl = buildAcl(this.homeserver, active ? this.denyList() : []);
    let changed = 0;
    for (const roomId of this.bot.cache.roomsOf(guildId)) {
      const room = this.bot.rooms.rooms.get(roomId);
      if (!room) continue;
      // Nur anfassen, was der Bot selbst gesetzt hat oder wo es etwas zu sperren gibt
      if (!acl.deny.length && !managed.has(roomId)) continue;
      if (aclEquals(room.serverAcl, acl)) {
        if (!acl.deny.length) managed.delete(roomId);
        continue;
      }
      if (!this.canSendState(roomId, 'm.room.server_acl')) {
        errors.push(`${room.name ?? roomId}: missing permission for m.room.server_acl`);
        continue;
      }
      try {
        await this.bot.rest.setState(roomId, 'm.room.server_acl', '', acl);
        room.serverAcl = acl;
        changed++;
        if (acl.deny.length) managed.add(roomId);
        else managed.delete(roomId);
      } catch (err) {
        errors.push(`${room.name ?? roomId}: ${(err as Error).message}`);
      }
    }
    this.bot.repos.kv.set(KV_ACL, [...managed]);
    return changed;
  }

  // Takedown-Regeln für Räume aus allen Listen auf dem eigenen Homeserver umsetzen.
  private async applyListTakedowns(): Promise<void> {
    const done = new Set(this.takedowns().map((t) => t.target));
    // Server mit Takedown-Regel: nur genaue Servernamen (keine Platzhalter), nie der eigene Homeserver, Ausnahmen gehen vor
    for (const r of this.activeRules()) {
      if (r.kind !== 'server' || r.recommendation !== 'takedown' || !r.entity || isGlob(r.entity) || done.has(r.entity)) continue;
      if (globMatchesServer(r.entity, this.homeserver) || this.match('server', r.entity) === null) continue;
      done.add(r.entity);
      await this.takedown(r.entity, r.reason, this.bot.user?.id ?? '', r.listId).catch((err) => log.warn(`Takedown von ${r.entity} fehlgeschlagen:`, (err as Error).message));
    }
    const rules = this.activeRules().filter((r) => r.kind === 'room' && r.recommendation === 'takedown');
    if (!rules.length) return;
    const targets = new Map<MatrixId, PolicyRule>();
    for (const r of rules) if (r.entity?.startsWith('!') && !isGlob(r.entity)) targets.set(r.entity, r);
    const hashed = rules.filter((r) => !r.entity && r.hash);
    if (hashed.length) {
      const map = await this.serverRoomHashes();
      for (const r of hashed) {
        const room = map.get(r.hash!);
        if (room) targets.set(room, r);
      }
    }
    for (const [roomId, rule] of targets) {
      if (done.has(roomId) || this.allowedBy('room', roomId)) continue;
      if (this.bot.cache.channelGuild.has(roomId) || this.bot.cache.guilds.has(roomId) || this.listIds().includes(roomId)) {
        if (!this.warnedOwnRooms.has(roomId)) {
          this.warnedOwnRooms.add(roomId);
          log.warn(`Takedown-Regel aus „${this.listName(rule.listId)}“ trifft ${roomId}, einen Raum des Bots. Nicht automatisch umgesetzt, bitte selbst prüfen.`);
        }
        continue;
      }
      await this.takedown(roomId, rule.reason, this.bot.user?.id ?? '', rule.listId).catch((err) =>
        log.warn(`Takedown von ${roomId} fehlgeschlagen:`, (err as Error).message),
      );
    }
  }

  private async serverRoomHashes(): Promise<Map<string, MatrixId>> {
    if (this.roomHashes && Date.now() - this.roomHashes.at < ROOM_HASH_TTL_MS) return this.roomHashes.map;
    const map = new Map<string, MatrixId>();
    for (const id of await this.bot.rest.allServerRoomIds()) map.set(sha256(id), id);
    this.roomHashes = { at: Date.now(), map };
    return map;
  }

  // Eigene Liste

  ownList(): MatrixId {
    const own = this.ownId();
    if (!own) throw new PolicyError('There is no own policy list yet. Create one first.');
    if (!this.bot.rooms.rooms.has(own)) throw new PolicyError('The bot is no longer in its own policy list.');
    return own;
  }

  async createOwn(input: PolicyCreate): Promise<MatrixId> {
    const existing = this.ownId();
    if (existing && this.bot.rooms.rooms.has(existing)) throw new PolicyError('An own policy list already exists.');
    const moderators = [...new Set([...this.bot.config.ownerIds, ...this.config.adminUserIds])];
    let roomId: MatrixId;
    try {
      roomId = await this.bot.rest.createPolicyRoom({
        name: input.name,
        alias: input.alias || undefined,
        shortcode: input.shortcode || undefined,
        topic: 'Policy list (MSC2313) maintained by Forseti. Other moderation bots such as Draupnir or Mjölnir can subscribe to it.',
        moderators,
      });
    } catch (err) {
      if (err instanceof MatrixApiError && err.code === 'M_ROOM_IN_USE') throw new PolicyError('This alias is already taken.');
      throw err;
    }
    this.bot.hiddenRooms.add(roomId);
    this.bot.repos.kv.set(KV_OWN, roomId);
    // Rechte und Raumversion kommen erst mit dem nächsten Sync; bis dahin wäre canWrite falsch
    for (let i = 0; i < 20 && !this.bot.rooms.rooms.get(roomId)?.power; i++) await new Promise((r) => setTimeout(r, 500));
    if (input.shortcode) this.shortcodes.set(roomId, input.shortcode);
    this.bot.refreshGuilds();
    log.info(`Eigene Policy-Liste angelegt: ${roomId}`);
    return roomId;
  }

  // Eigene Liste vergessen (der Raum bleibt bestehen, andere Bots können ihm weiter folgen)
  forgetOwn(): void {
    const own = this.ownId();
    if (!own) return;
    this.bot.repos.kv.delete(KV_OWN);
    this.bot.hiddenRooms.delete(own);
    this.index = null;
    this.bot.refreshGuilds();
  }

  // Wandelt Aliase in Raum-IDs, prüft das Format
  private async normalizeEntity(kind: PolicyKind, entity: string, whitelist = false): Promise<string> {
    const e = entity.trim();
    if (kind === 'user' && !/^@[^\s]+:[^\s]+$/.test(e) && !/^@[^\s]*[*?][^\s]*$/.test(e)) throw new PolicyError('Users look like @name:server.tld (wildcards * and ? are allowed).');
    if (kind === 'room') {
      const ref = parseRoomRef(e);
      if (!ref) throw new PolicyError('Rooms look like !id:server.tld, #alias:server.tld or a matrix.to link.');
      if (ref.idOrAlias.startsWith('#')) {
        const res = await this.bot.rest.resolveAlias(ref.idOrAlias).catch(() => null);
        if (!res) throw new PolicyError(`The alias ${ref.idOrAlias} could not be resolved.`);
        return res.room_id;
      }
      return ref.idOrAlias;
    }
    if (kind === 'server' && !/^[a-z0-9*?.:[\]-]+$/i.test(e)) throw new PolicyError('Servers look like example.org (wildcards * and ? are allowed).');
    if (kind === 'server' && !whitelist && globMatchesServer(e, this.homeserver)) throw new PolicyError('This rule would lock out your own homeserver.');
    return e;
  }

  // Nur Raum-Takedowns werden (falls eingestellt) als Hash veröffentlicht. Server und Nutzer immer im Klartext:
  // Mjölnir liest keine Hashes, und Draupnir löst einen Hash nur auf, wenn es den Server/Nutzer schon selbst kennt.
  private publishHashed(kind: PolicyKind, recommendation: PolicyRecommendation, entity: string): boolean {
    return kind === 'room' && recommendation === 'takedown' && this.config.hashTakedowns && !isGlob(entity);
  }

  async addRule(input: PolicyRuleInput): Promise<{ entity: string; stateKey: string }> {
    const own = this.ownList();
    const entity = await this.normalizeEntity(input.kind, input.entity);
    if (input.kind === 'user' && input.recommendation !== 'allow' && !isGlob(entity) && this.protectedFrom(entity)) {
      throw new PolicyError('Bot admins and the bot itself cannot be banned by a policy.');
    }
    const value = RECOMMENDATION_VALUE[input.recommendation];
    const stateKey = ruleStateKey(entity, value);
    const content = this.publishHashed(input.kind, input.recommendation, entity)
      ? { recommendation: value, 'org.matrix.msc4205.hashes': { sha256: sha256(entity) } }
      : { entity, recommendation: value, reason: input.reason || '<no reason supplied>' };
    const type = RULE_TYPES[input.kind][0]!;
    await this.bot.rest.setState(own, type, stateKey, content);
    // Nicht auf den Sync warten, damit Liste und Abgleich sofort stimmen
    this.onRoomState(own, { type, state_key: stateKey, content, sender: this.bot.user?.id ?? '', origin_server_ts: Date.now(), event_id: '' } as MatrixEvent);
    return { entity, stateKey };
  }

  async removeRule(type: string, stateKey: string): Promise<number> {
    const own = this.ownList();
    const kind = kindOfType(type);
    if (!kind) throw new PolicyError('Unknown rule type.');
    const list = this.lists.get(own);
    let removed = 0;
    for (const t of RULE_TYPES[kind]) {
      const rule = list?.get(`${t}|${stateKey}`);
      if (!rule) continue;
      await this.bot.rest.setState(own, t, stateKey, {});
      this.onRoomState(own, { type: t, state_key: stateKey, content: {}, sender: this.bot.user?.id ?? '', origin_server_ts: Date.now(), event_id: '' } as MatrixEvent);
      // Bänne nur aufheben, wenn keine andere Regel (z. B. Takedown und Bann für denselben Nutzer) mehr passt
      if (rule.kind === 'user' && rule.entity && !isGlob(rule.entity) && !this.match('user', rule.entity)) await this.liftAppliedBans(rule.entity);
      removed++;
    }
    return removed;
  }

  // Entfernt alle Regeln der eigenen Liste für diese Entität (auch gehashte)
  async removeEntity(kind: PolicyKind, entity: string, recommendation?: PolicyRecommendation): Promise<number> {
    const own = this.ownList();
    const value = await this.normalizeEntity(kind, entity);
    const hash = sha256(value);
    const rules = [...(this.lists.get(own)?.values() ?? [])].filter(
      (r) => r.kind === kind && (r.entity === value || (!r.entity && r.hash === hash)) && (!recommendation || r.recommendation === recommendation),
    );
    let removed = 0;
    for (const r of rules) removed += await this.removeRule(r.type, r.stateKey);
    if (kind === 'user' && !removed) await this.liftAppliedBans(value);
    return removed;
  }

  rules(listId: MatrixId): PolicyRuleInfo[] {
    return [...(this.lists.get(listId)?.values() ?? [])].map(toInfo).sort((a, b) => b.ts - a.ts);
  }

  // Regeln der eigenen Liste für diese Entität (im Klartext oder als Hash)
  private ownRulesFor(kind: PolicyKind, entity: string): PolicyRule[] {
    const own = this.ownId();
    if (!own) return [];
    const hash = sha256(entity);
    return [...(this.lists.get(own)?.values() ?? [])].filter((r) => r.kind === kind && (r.entity === entity || (!r.entity && r.hash === hash)));
  }

  private hasOwnRule(kind: PolicyKind, entity: string, recommendation: PolicyRecommendation): boolean {
    return this.ownRulesFor(kind, entity).some((r) => r.recommendation === recommendation);
  }

  // Bringt die eigenen Takedowns in die Form, die andere Bots übernehmen können: Server und Nutzer im Klartext
  // (Draupnir) plus Bann-Regel (Mjölnir), Räume als Hash oder Klartext je nach Einstellung. Stellt damit auch
  // Regeln älterer Versionen um und folgt dem Hash-Schalter, wenn er geändert wird.
  private async publishOwnTakedowns(): Promise<void> {
    const own = this.ownId();
    if (!own || !this.bot.rooms.rooms.has(own) || !this.lists.has(own) || !this.canSendState(own, RULE_TYPES.server[0]!)) return;
    const added = new Set<string>();
    for (const t of this.takedowns()) {
      if (t.source !== 'manual' || isGlob(t.target)) continue;
      const mine = this.ownRulesFor(t.kind, t.target);
      const takedown = mine.find((r) => r.recommendation === 'takedown');
      // Wurde die Regel von Hand aus der Liste entfernt, bleibt das so
      if (!takedown) continue;
      try {
        if (this.publishHashed(t.kind, 'takedown', t.target) !== !takedown.entity) {
          const res = await this.addRule({ kind: t.kind, entity: t.target, recommendation: 'takedown', reason: t.reason });
          // Alte Regel unter anderem Schlüssel (z. B. von einem anderen Bot angelegt) nicht doppelt stehen lassen
          if (takedown.stateKey !== res.stateKey) await this.removeRule(takedown.type, takedown.stateKey);
          log.info(`Takedown-Regel für ${t.target} jetzt ${takedown.entity ? 'als Hash' : 'im Klartext'} veröffentlicht.`);
        }
        if (t.kind !== 'room' && !t.banRule && !mine.some((r) => r.recommendation === 'ban')) {
          await this.addRule({ kind: t.kind, entity: t.target, recommendation: 'ban', reason: t.reason });
          added.add(t.id);
          log.info(`Bann-Regel für ${t.target} ergänzt, damit auch Mjölnir den Takedown übernimmt.`);
        }
      } catch (err) {
        log.warn(`Takedown-Regel für ${t.target} nicht umgestellt:`, (err as Error).message);
      }
    }
    if (!added.size) return;
    // Frisch lesen, damit gleichzeitige Änderungen nicht verloren gehen
    this.saveTakedowns(this.takedowns().map((t) => (added.has(t.id) ? { ...t, banRule: true } : t)));
  }

  // Abonnierte Listen

  async watch(input: string): Promise<MatrixId> {
    const ref = parseRoomRef(input);
    if (!ref) throw new PolicyError('Enter a room ID (!…), an alias (#name:server.tld) or a matrix.to link.');
    let roomId = ref.idOrAlias;
    let via = ref.via;
    if (roomId.startsWith('#')) {
      const res = await this.bot.rest.resolveAlias(roomId).catch(() => null);
      if (!res) throw new PolicyError(`The alias ${roomId} could not be resolved.`);
      roomId = res.room_id;
      via = [...new Set([...via, ...(res.servers ?? [])])].slice(0, 5);
    }
    if (roomId === this.ownId()) throw new PolicyError('This is your own policy list, it always applies.');
    if (this.watched().some((w) => w.roomId === roomId)) throw new PolicyError('This list is already subscribed.');
    if (!via.length && roomId.includes(':')) via = [serverOf(roomId)];
    this.bot.hiddenRooms.add(roomId);
    if (!this.bot.rooms.rooms.has(roomId)) {
      try {
        await this.bot.rest.joinRoom(roomId, via);
      } catch (err) {
        this.bot.hiddenRooms.delete(roomId);
        throw new PolicyError(`The bot could not join the list (${(err as Error).message}).`);
      }
      // Bis der Raum (samt Regeln) im Sync angekommen ist
      for (let i = 0; i < 60 && !this.bot.rooms.rooms.has(roomId); i++) await new Promise((r) => setTimeout(r, 250));
    }
    this.bot.markLeft(roomId, false);
    this.bot.repos.kv.set(KV_WATCHED, [...this.watched(), { roomId, via, addedAt: Date.now() }]);
    this.index = null;
    this.bot.refreshGuilds();
    this.schedule();
    log.info(`Policy-Liste abonniert: ${roomId}`);
    return roomId;
  }

  async unwatch(roomId: MatrixId): Promise<void> {
    const list = this.watched();
    if (!list.some((w) => w.roomId === roomId)) throw new PolicyError('This list is not subscribed.');
    this.bot.repos.kv.set(
      KV_WATCHED,
      list.filter((w) => w.roomId !== roomId),
    );
    this.index = null;
    // Raum nur verlassen, wenn er sonst keine Aufgabe hat
    if (!this.bot.cache.channelGuild.has(roomId)) {
      await this.bot.rest.leaveRoom(roomId).catch((err) => log.warn(`Verlassen von ${roomId}:`, (err as Error).message));
      this.bot.markLeft(roomId, true);
      this.lists.delete(roomId);
    }
    this.bot.hiddenRooms.delete(roomId);
    this.bot.refreshGuilds();
    log.info(`Policy-Liste abbestellt: ${roomId}`);
  }

  // Whitelist: lokal, wird nicht veröffentlicht und vor allen Bann-, ACL- und Takedown-Regeln geprüft

  whitelist(): WhitelistEntry[] {
    return this.whitelistEntries().map((w) => w.entry);
  }

  private whitelistEntries(): { entry: WhitelistEntry; re: RegExp | null }[] {
    return (this.wl ??= (this.bot.repos.kv.get<WhitelistEntry[]>(KV_WHITELIST) ?? []).map((entry) => ({
      entry,
      re: entry.kind === 'room' ? null : globToRegex(entry.entity),
    })));
  }

  private saveWhitelist(list: WhitelistEntry[]): void {
    this.bot.repos.kv.set(KV_WHITELIST, list.slice(0, MAX_WHITELIST));
    this.wl = null;
  }

  private static covers(w: { entry: WhitelistEntry; re: RegExp | null }, kind: PolicyKind, value: string): boolean {
    if (w.entry.kind !== kind) return false;
    if (kind === 'room') return w.entry.entity === value;
    return w.re!.test(kind === 'server' ? value.replace(/:\d+$/, '') : value);
  }

  whitelisted(kind: PolicyKind, value: string): boolean {
    return this.whitelistEntries().some((w) => PolicyService.covers(w, kind, value));
  }

  // Trägt Raum, Nutzer oder Server ein und gibt rückwirkend frei, was Forseti deswegen gesperrt hat
  async addWhitelist(input: string, note: string, by: MatrixId): Promise<{ entry: WhitelistEntry; released: WhitelistRelease }> {
    const raw = parseMatrixTo(input.trim())?.id ?? input.trim();
    const kind = kindOfEntity(raw);
    const entity = await this.normalizeEntity(kind, raw, true);
    const list = this.whitelist();
    if (list.some((w) => w.kind === kind && w.entity.toLowerCase() === entity.toLowerCase())) throw new PolicyError('This is already on the whitelist.');
    if (list.length >= MAX_WHITELIST) throw new PolicyError('The whitelist is full.');
    let name: string | null = null;
    if (kind === 'room') {
      if (this.bot.rooms.rooms.has(entity)) name = this.bot.rooms.name(entity);
      else if (this.bot.config.matrix.synapseAdmin) {
        const details = await this.bot.rest.adminRoomDetails(entity).catch(() => null);
        name = details?.name ?? details?.canonical_alias ?? null;
      }
      if (!name && raw.startsWith('#')) name = raw;
    }
    const entry: WhitelistEntry = { kind, entity, name, note, by, at: Date.now() };
    this.saveWhitelist([entry, ...list]);
    log.info(`Whitelist: ${kind} ${entity} eingetragen von ${by}.`);
    const released = await this.releaseWhitelisted(entry);
    this.schedule();
    return { entry, released };
  }

  async removeWhitelist(input: string): Promise<WhitelistEntry> {
    const raw = parseMatrixTo(input.trim())?.id ?? input.trim();
    const kind = kindOfEntity(raw);
    const list = this.whitelist();
    // Erst wörtlich suchen, damit sich ein Eintrag auch entfernen lässt, wenn sein Alias nicht mehr auflösbar ist
    const same = (w: WhitelistEntry, e: string) => w.kind === kind && w.entity.toLowerCase() === e.toLowerCase();
    let entry = list.find((w) => same(w, raw) || (kind === 'room' && w.name === raw));
    if (!entry) {
      const entity = await this.normalizeEntity(kind, raw, true);
      entry = list.find((w) => same(w, entity));
    }
    if (!entry) throw new PolicyError('This is not on the whitelist.');
    this.saveWhitelist(list.filter((w) => w !== entry));
    log.info(`Whitelist: ${entry.kind} ${entry.entity} entfernt.`);
    // Ab jetzt greifen die Regeln wieder (Bänne, ACL, Takedowns aus Listen). Server-Takedowns sofort neu prüfen,
    // auch die Raumverzeichnisse, sonst bliebe ein Raum von dort bis zur nächsten Prüfung (6 h) offen.
    this.schedule();
    if (entry.kind !== 'user') {
      this.directoryScans.clear();
      void this.enforceServerTakedowns(true).catch((err) => log.warn('Server-Takedown:', (err as Error).message));
    }
    return entry;
  }

  private async releaseWhitelisted(entry: WhitelistEntry): Promise<WhitelistRelease> {
    const released: WhitelistRelease = { takedowns: 0, rooms: 0, bans: 0 };
    const w = { entry, re: entry.kind === 'room' ? null : globToRegex(entry.entity) };
    // Ein laufender Server-Abgleich könnte den Raum sonst gleich wieder sperren
    while (this.serverScanning) await this.serverScanning;

    // 1. Bänne, die Forseti wegen einer Policy-Regel verhängt hat
    if (entry.kind === 'user') {
      const applied = this.bot.repos.kv.get<Record<string, { listId: string; at: number }>>(KV_APPLIED) ?? {};
      const users = new Set(Object.keys(applied).map((k) => k.split('|')[1]!));
      for (const user of users) if (PolicyService.covers(w, 'user', user)) released.bans += await this.liftAppliedBans(user);
    }

    // 2. Takedowns dieses Eintrags aufheben (entsperrt und entfernt die eigene Takedown-Regel)
    for (const t of this.takedowns()) {
      if (!PolicyService.covers(w, t.kind, t.target)) continue;
      try {
        await this.untakedown(t.id);
        released.takedowns++;
        if (t.kind === 'server') released.rooms += t.rooms?.length ?? 0;
      } catch (err) {
        log.warn(`Whitelist: Takedown von ${t.target} nicht aufgehoben:`, (err as Error).message);
      }
    }

    // 3. Raum, der über einen Server-Takedown gesperrt wurde, einzeln freigeben
    if (entry.kind === 'room') {
      const list = this.takedowns();
      const hits = list.filter((t) => t.kind === 'server' && t.rooms?.includes(entry.entity));
      if (hits.length) {
        if (this.bot.config.matrix.synapseAdmin) {
          try {
            await this.bot.rest.setRoomBlocked(entry.entity, false);
            released.rooms++;
          } catch (err) {
            log.warn(`Whitelist: ${entry.entity} nicht entsperrt:`, (err as Error).message);
          }
        }
        for (const t of hits) t.rooms = t.rooms!.filter((r) => r !== entry.entity);
        this.saveTakedowns(list);
      }
    }
    if (released.takedowns || released.rooms || released.bans) {
      log.info(`Whitelist ${entry.entity}: ${released.takedowns} Takedowns aufgehoben, ${released.rooms} Räume entsperrt, ${released.bans} Bänne aufgehoben.`);
    }
    return released;
  }

  // Takedown

  takedowns(): TakedownEntry[] {
    return this.bot.repos.kv.get<TakedownEntry[]>(KV_TAKEDOWNS) ?? [];
  }

  private saveTakedowns(list: TakedownEntry[]): void {
    this.bot.repos.kv.set(KV_TAKEDOWNS, list.slice(0, MAX_TAKEDOWNS));
  }

  // Was würde ein Takedown treffen? Für die Rückfrage vor dem Ausführen. Freigegebenes lässt sich nicht sperren.
  async describeTarget(target: string): Promise<{ kind: PolicyKind; id: string; name: string | null; local: number | null; ownRoom: boolean }> {
    const info = await this.describe(target);
    const allowed = this.allowedBy(info.kind, info.id);
    if (allowed === 'whitelist') throw new PolicyError('This is on the whitelist. Remove it from the whitelist first.');
    if (allowed === 'rule') throw new PolicyError('An exception rule (allow) in a policy list covers this. Remove the exception first.');
    return info;
  }

  private async describe(target: string): Promise<{ kind: PolicyKind; id: string; name: string | null; local: number | null; ownRoom: boolean }> {
    const ref = parseRoomRef(target);
    if (ref) {
      const id = await this.normalizeEntity('room', target);
      const details = this.bot.config.matrix.synapseAdmin ? await this.bot.rest.adminRoomDetails(id).catch(() => null) : null;
      const name = details?.name ?? details?.canonical_alias ?? (ref.idOrAlias.startsWith('#') ? ref.idOrAlias : null);
      return { kind: 'room', id, name, local: details?.joined_local_members ?? null, ownRoom: this.bot.cache.channelGuild.has(id) || this.bot.cache.guilds.has(id) };
    }
    if (target.startsWith('@')) return { kind: 'user', id: await this.normalizeEntity('user', target), name: null, local: null, ownRoom: false };
    return { kind: 'server', id: await this.normalizeEntity('server', target), name: null, local: null, ownRoom: false };
  }

  async takedown(target: string, reason: string, by: MatrixId, source = 'manual'): Promise<TakedownEntry> {
    const info = await this.describeTarget(target);
    if (info.kind === 'user' && this.protectedFrom(info.id)) throw new PolicyError('Bot admins and the bot itself cannot be taken down.');
    if (info.kind === 'room' && this.listIds().includes(info.id)) throw new PolicyError('This is one of the policy lists.');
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
    const previous = this.takedowns().find((t) => t.target === entry.target);
    if (previous?.rooms?.length) entry.rooms = previous.rooms;
    if (previous?.banRule) entry.banRule = true;

    // 1. In die eigene Liste schreiben (nur bei manuellen Takedowns, Regeln aus fremden Listen gibt es schon)
    if (source === 'manual') {
      const own = this.ownId();
      if (own && this.bot.rooms.rooms.has(own)) {
        try {
          await this.addRule({ kind: info.kind, entity: info.id, recommendation: 'takedown', reason });
          // Server und Nutzer zusätzlich als Bann, damit auch Mjölnir (kennt keine Takedowns) sie übernimmt
          if (info.kind !== 'room' && !entry.banRule && !this.hasOwnRule(info.kind, info.id, 'ban')) {
            await this.addRule({ kind: info.kind, entity: info.id, recommendation: 'ban', reason });
            entry.banRule = true;
          }
        } catch (err) {
          problems.push(`Policy: ${(err as Error).message}`);
        }
      } else problems.push('No own policy list, nothing was published.');
    }

    // 2. Raum auf dem eigenen Homeserver sperren und leeren
    if (info.kind === 'room') {
      if (!this.bot.config.matrix.synapseAdmin) problems.push('The bot is not a Synapse admin (SYNAPSE_ADMIN=true), the room was not blocked.');
      else {
        try {
          const known = (await this.bot.rest.adminRoomDetails(info.id).catch(() => null)) !== null;
          if (!known || (await this.bot.rest.roomBlocked(info.id).catch(() => false))) {
            // Kennt der Server den Raum nicht, reicht die Sperre; neue Beitritte sind damit unmöglich
            await this.bot.rest.setRoomBlocked(info.id, true);
            entry.state = 'done';
            if (known) problems.push('The room was already blocked.');
          } else {
            // Sofort sperren, das Leeren und Löschen läuft bei Synapse im Hintergrund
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
      // 3. Räume dieses Servers auf dem eigenen Homeserver sperren (läuft im Hintergrund weiter)
      if (!this.bot.config.matrix.synapseAdmin) {
        problems.push('The bot is not a Synapse admin (SYNAPSE_ADMIN=true), rooms of this server were not blocked on your homeserver.');
        entry.state = 'policy';
      } else entry.state = 'pending';
    } else entry.state = 'done';

    entry.error = problems.length ? problems.join(' ') : null;
    this.saveTakedowns([entry, ...this.takedowns().filter((t) => t.target !== entry.target)]);
    log.info(`Takedown ${info.kind} ${info.id} (${source}) von ${by}: ${entry.state}${entry.error ? ` – ${entry.error}` : ''}`);
    this.schedule();
    if (entry.state === 'pending' && entry.kind === 'server') {
      this.directoryScans.delete(entry.target);
      void this.enforceServerTakedowns(true).catch((err) => log.warn('Server-Takedown:', (err as Error).message));
    }
    return entry;
  }

  // Sperrt auf dem eigenen Homeserver alle Räume von Servern mit Takedown: die aus ihrem öffentlichen
  // Raumverzeichnis (vorbeugend) und alle, die der Homeserver kennt und die dort erstellt wurden oder
  // deren Alias bzw. Raum-ID dorthin zeigt. Lokale Mitglieder werden dabei entfernt.
  async enforceServerTakedowns(force = false): Promise<void> {
    if (!this.bot.config.matrix.synapseAdmin) return;
    if (this.serverScanning && !force) return;
    while (this.serverScanning) await this.serverScanning;
    const entries = this.takedowns().filter((t) => t.kind === 'server' && (t.state === 'done' || t.state === 'pending') && !this.whitelisted('server', t.target));
    if (!entries.length) return;
    if (!force && Date.now() - this.lastServerScan < SERVER_SCAN_MS) return;
    this.lastServerScan = Date.now();
    this.serverScanning = this.scanServerRooms(entries).finally(() => (this.serverScanning = null));
    await this.serverScanning;
  }

  private async scanServerRooms(entries: TakedownEntry[]): Promise<void> {
    const found = new Map<MatrixId, { entryId: string; local: number | null }>();
    // Vorbeugend: öffentliches Raumverzeichnis des Servers
    for (const e of entries) {
      if (isGlob(e.target) || Date.now() - (this.directoryScans.get(e.target) ?? 0) < DIRECTORY_SCAN_MS) continue;
      this.directoryScans.set(e.target, Date.now());
      try {
        for (const id of await this.bot.rest.remotePublicRooms(e.target, MAX_DIRECTORY_ROOMS)) if (!found.has(id)) found.set(id, { entryId: e.id, local: null });
      } catch (err) {
        log.info(`Raumverzeichnis von ${e.target} nicht abrufbar:`, (err as Error).message);
      }
    }
    // Räume, die der eigene Homeserver kennt
    for (const r of await this.bot.rest.allServerRooms()) {
      const servers = [r.creator, r.canonical_alias, r.room_id.includes(':') ? r.room_id : null].filter((x): x is string => !!x).map(serverOf);
      // Räume, die ein freigegebener Server erstellt hat oder die dorthin zeigen, bleiben offen
      if (servers.some((s) => this.whitelisted('server', s))) {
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
      if (already.has(roomId) || this.blockedBefore.has(roomId) || this.listIds().includes(roomId) || this.allowedBy('room', roomId)) continue;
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
        // Kennt der Server den Raum, wird er geleert und gelöscht; sonst reicht die Sperre
        if (local !== null) await this.bot.rest.shutdownRoom(roomId);
        else await this.bot.rest.setRoomBlocked(roomId, true);
        added.set(entryId, [...(added.get(entryId) ?? []), roomId]);
        if (local) log.info(`Server-Takedown: ${roomId} gesperrt, ${local} lokale Mitglieder entfernt.`);
      } catch (err) {
        log.warn(`Server-Takedown: ${roomId} nicht gesperrt:`, (err as Error).message);
      }
    }

    // Frisch lesen, damit gleichzeitige Änderungen (neuer Takedown, Aufheben) nicht verloren gehen
    const list = this.takedowns();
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
    if (changed) this.saveTakedowns(list);
  }

  async untakedown(id: string): Promise<TakedownEntry> {
    // Ein laufender Server-Abgleich könnte sonst nach dem Aufheben noch Räume sperren
    while (this.serverScanning) await this.serverScanning;
    const list = this.takedowns();
    const entry = list.find((t) => t.id === id || t.target === id);
    if (!entry) throw new PolicyError('This takedown does not exist.');
    if (entry.kind === 'server' && entry.rooms?.length && this.bot.config.matrix.synapseAdmin) {
      let failed = 0;
      for (const roomId of entry.rooms) await this.bot.rest.setRoomBlocked(roomId, false).catch(() => failed++);
      log.info(`Server-Takedown ${entry.target}: ${entry.rooms.length - failed} Räume entsperrt${failed ? `, ${failed} fehlgeschlagen` : ''}.`);
    }
    if (entry.kind === 'room' && this.bot.config.matrix.synapseAdmin) {
      // Ein laufender Shutdown würde den Raum sonst danach wieder sperren
      for (let i = 0; entry.state === 'pending' && entry.deleteId && i < 30; i++) {
        const res = await this.bot.rest.shutdownStatus(entry.deleteId).catch(() => null);
        if (!res || res.status === 'complete' || res.status === 'failed') break;
        await new Promise((r) => setTimeout(r, 1000));
      }
      await this.bot.rest.setRoomBlocked(entry.target, false);
    }
    if (this.ownId() && this.bot.rooms.rooms.has(this.ownId()!)) {
      await this.removeEntity(entry.kind, entry.target, 'takedown').catch((err) => log.warn('Takedown-Regel entfernen:', (err as Error).message));
      // Die zusätzliche Bann-Regel nur entfernen, wenn Forseti sie selbst für den Takedown angelegt hat
      if (entry.banRule) await this.removeEntity(entry.kind, entry.target, 'ban').catch((err) => log.warn('Bann-Regel entfernen:', (err as Error).message));
    }
    // Ältere, gehashte Nutzer-Regeln heben beim Entfernen nichts auf (ohne Klartext kein Abgleich)
    if (entry.kind === 'user' && !this.match('user', entry.target)) await this.liftAppliedBans(entry.target);
    this.saveTakedowns(this.takedowns().filter((t) => t.id !== entry.id));
    log.info(`Takedown von ${entry.target} aufgehoben.`);
    return entry;
  }

  async onTick(): Promise<void> {
    // Nicht abwarten: bei vielen Räumen dauert das, und andere Module sollen nicht warten
    void this.enforceServerTakedowns().catch((err) => log.warn('Server-Takedown:', (err as Error).message));
    const list = this.takedowns();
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
    if (changed) this.saveTakedowns(list);
  }

  // Alle Nachrichten eines Nutzers löschen

  async redactUser(guildId: MatrixId, userId: MatrixId, opts: { limitPerRoom?: number; roomId?: MatrixId; reason?: string } = {}): Promise<RedactResult> {
    const rooms = opts.roomId ? [opts.roomId] : this.bot.cache.roomsOf(guildId).filter((id) => !this.bot.rooms.rooms.get(id)?.isSpace);
    const limit = Math.min(opts.limitPerRoom || MAX_REDACT_PER_ROOM, MAX_REDACT_PER_ROOM);
    const result: RedactResult = { deleted: 0, rooms: 0, failed: 0 };
    for (const room of rooms) {
      let ids: MatrixId[];
      try {
        ids = await this.bot.rest.eventsBySender(room, userId, limit);
      } catch (err) {
        log.warn(`Verlauf von ${this.bot.rooms.name(room)} nicht lesbar:`, (err as Error).message);
        result.failed++;
        continue;
      }
      let deleted = 0;
      for (const id of ids) {
        try {
          await this.bot.rest.deleteMessage(room, id, opts.reason);
          deleted++;
        } catch (err) {
          if (err instanceof MatrixApiError && err.status === 403) {
            result.failed++;
            break;
          }
        }
      }
      if (deleted) result.rooms++;
      result.deleted += deleted;
    }
    return result;
  }

  // Status fürs Dashboard

  private listInfo(roomId: MatrixId, own: boolean): PolicyListInfo {
    const room = this.bot.rooms.rooms.get(roomId);
    const counts = { user: 0, room: 0, server: 0 };
    for (const r of this.lists.get(roomId)?.values() ?? []) counts[r.kind]++;
    return {
      roomId,
      name: room ? this.bot.rooms.name(roomId) : roomId,
      alias: room?.alias ?? null,
      shortcode: this.shortcodes.get(roomId) ?? null,
      own,
      joined: !!room,
      canWrite: !!room && this.canSendState(roomId, 'm.policy.rule.user'),
      rules: counts,
      error: room ? null : 'The bot is not in this room.',
    };
  }

  status(): PolicyStatus {
    const own = this.ownId();
    return {
      config: this.config,
      own: own ? this.listInfo(own, true) : null,
      watched: this.watched().map((w) => this.listInfo(w.roomId, false)),
      takedowns: this.takedowns().map(({ rooms, ...t }) => (t.kind === 'server' ? { ...t, roomCount: rooms?.length ?? 0 } : t)),
      whitelist: this.whitelist(),
      synapseAdmin: this.bot.config.matrix.synapseAdmin,
      homeserver: this.homeserver,
      activeGuilds: this.activeGuilds().length,
      lastSync: this.lastSync(),
    };
  }

  async guildStatus(guildId: MatrixId): Promise<PolicyGuildStatus> {
    const deny = this.denyList();
    const s = this.bot.settings(guildId).policy;
    // Ohne aktive Server-ACL ist nur der Zustand „nicht von uns verwaltet“ richtig
    const expected = s.enabled && s.serverAcl ? deny : [];
    const acl = buildAcl(this.homeserver, expected);
    const managed = new Set(this.bot.repos.kv.get<MatrixId[]>(KV_ACL) ?? []);
    // Räume, in denen der Bot (noch) nicht ist, kann er weder lesen noch ändern
    const joined = this.bot.cache.roomsOf(guildId).filter((id) => this.bot.rooms.rooms.has(id));
    const rooms = joined.map((id) => {
      const r = this.bot.rooms.rooms.get(id);
      const denied = Array.isArray(r?.serverAcl?.deny) ? r.serverAcl.deny.length : 0;
      return {
        id,
        name: this.bot.rooms.name(id),
        denied,
        inSync: aclEquals(r?.serverAcl ?? null, acl) || (!expected.length && !managed.has(id)),
        canEdit: this.canSendState(id, 'm.room.server_acl'),
      };
    });
    const matches: PolicyGuildStatus['matches'] = [];
    if (this.getIndex().user.exact.size || this.getIndex().user.hashed.size || this.getIndex().user.globs.length) {
      for (const userId of await this.members(guildId)) {
        if (this.protectedFrom(userId) || this.bot.repos.sanctions.get(guildId, userId, 'ban')) continue;
        const rule = this.match('user', userId);
        if (rule) matches.push({ userId, reason: rule.reason, list: this.listName(rule.listId) });
        if (matches.length >= 100) break;
      }
    }
    return { deny, rooms, matches };
  }
}
