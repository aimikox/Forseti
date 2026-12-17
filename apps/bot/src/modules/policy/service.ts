import {
  defaultPolicyGlobal,
  type PolicyCreate,
  type PolicyGlobalConfig,
  type PolicyGuildStatus,
  type PolicyKind,
  type PolicyListInfo,
  type PolicyRecommendation,
  type PolicyRuleInfo,
  type PolicyRuleInput,
  type PolicyStatus,
  policyGlobalSchema,
  type WhitelistEntry,
  type WhitelistRelease,
} from '@forseti/shared';
import type { Bot } from '../../core/bot.js';
import { NothingToDo } from '../../core/sanctions.js';
import { createLogger } from '../../logger.js';
import { MatrixApiError } from '../../matrix/http.js';
import { parseMatrixTo } from '../../matrix/markup.js';
import { serverOf } from '../../matrix/rest.js';
import { isPolicyRoomType } from '../../matrix/rooms.js';
import type { MatrixEvent, MatrixId } from '../../matrix/types.js';
import type { ModerationService } from '../moderation.js';
import { PolicyError, parseRoomRef } from './common.js';
import {
  aclEquals,
  buildAcl,
  globMatchesServer,
  isGlob,
  kindOfEntity,
  kindOfType,
  lazyHash,
  type PolicyRule,
  parseRule,
  RECOMMENDATION_VALUE,
  RULE_TYPES,
  ruleMatches,
  ruleStateKey,
  SHORTCODE_TYPE,
  sha256,
  toInfo,
} from './rules.js';
import { Takedowns } from './takedown.js';
import { entryCovers, MAX_WHITELIST, WhitelistStore } from './whitelist.js';

const log = createLogger('policy');

const KV_CONFIG = 'policy.config';
const KV_OWN = 'policy.own';
const KV_WATCHED = 'policy.watched';
const KV_APPLIED = 'policy.applied';
const KV_ACL = 'policy.aclRooms';
const KV_LAST = 'policy.lastSync';

const SYNC_DELAY_MS = 3000;
const ROOM_HASH_TTL_MS = 30 * 60_000;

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

export { PolicyError, parseRoomRef, type RoomRef } from './common.js';

// Policy-Listen (eigene und abonnierte), ihre Umsetzung in den Spaces und die Whitelist.
// Takedowns liegen in takedown.ts.
export class PolicyService {
  readonly takedowns: Takedowns;
  private readonly whitelistStore: WhitelistStore;
  private readonly lists = new Map<MatrixId, Map<string, PolicyRule>>();
  private readonly shortcodes = new Map<MatrixId, string>();
  private index: Record<PolicyKind, Index> | null = null;
  private timer: NodeJS.Timeout | null = null;
  private syncing: Promise<void> | null = null;
  private again = false;
  private ready = false;
  private roomHashes: { at: number; map: Map<string, MatrixId> } | null = null;
  private readonly warnedOwnRooms = new Set<string>();

  constructor(
    private readonly bot: Bot,
    private readonly moderation: ModerationService,
  ) {
    this.takedowns = new Takedowns(bot, this);
    this.whitelistStore = new WhitelistStore(bot.repos.kv);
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
    if (ev.type === 'm.room.create' && isPolicyRoomType(this.bot.rooms.rooms.get(roomId)?.roomType ?? null))
      this.bot.hiddenRooms.add(roomId);
    if (!kindOfType(ev.type) || ev.state_key === undefined) return;
    let list = this.lists.get(roomId);
    if (!list) {
      list = new Map();
      this.lists.set(roomId, list);
    }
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
    this.index = idx;
    return idx;
  }

  // Bann- oder Takedown-Regel, die auf diesen Wert passt; Whitelist und Ausnahmen (allow) gehen vor.
  match(kind: PolicyKind, value: string): PolicyRule | null {
    if (this.whitelisted(kind, value)) return null;
    const idx = this.getIndex()[kind];
    const hashOf = lazyHash(value);
    if (idx.allow.some((r) => ruleMatches(r, value, hashOf))) return null;
    const hits = [
      ...(idx.exact.get(value.toLowerCase()) ?? []),
      ...(idx.hashed.get(hashOf()) ?? []),
      ...idx.globs.filter((r) => r.matcher!.test(value)),
    ];
    return hits.find((r) => r.recommendation === 'takedown') ?? hits[0] ?? null;
  }

  // Warum etwas nicht gesperrt werden darf: lokale Whitelist oder Ausnahme-Regel (allow) in einer Liste
  allowedBy(kind: PolicyKind, value: string): 'whitelist' | 'rule' | null {
    if (this.whitelisted(kind, value)) return 'whitelist';
    const hashOf = lazyHash(value);
    return this.getIndex()[kind].allow.some((r) => ruleMatches(r, value, hashOf)) ? 'rule' : null;
  }

  private denyList(): string[] {
    const idx = this.getIndex().server;
    const allowed = new Set(idx.allow.map((r) => r.entity).filter((e): e is string => !!e));
    const deny = [...[...idx.exact.values()].flat(), ...idx.globs]
      .map((r) => r.entity!)
      .filter((e) => !allowed.has(e) && !this.whitelistStore.freesAclEntry(e));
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
    if (result.banned || result.aclRooms)
      log.info(`Policy-Abgleich: ${result.banned} gebannt, ACL in ${result.aclRooms} Räumen aktualisiert.`);
    for (const e of result.errors) log.warn('Policy-Abgleich:', e);
    return result;
  }

  private lastSync(): LastSync | null {
    return this.bot.repos.kv.get<LastSync>(KV_LAST);
  }

  protectedFrom(userId: MatrixId): boolean {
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
      if (!(err instanceof NothingToDo))
        log.warn(`Bann von ${userId} in ${this.bot.rooms.name(guildId)} fehlgeschlagen:`, (err as Error).message);
      return false;
    }
  }

  // Hebt Bänne auf, die der Bot wegen einer (inzwischen entfernten) Regel verhängt hat.
  async liftAppliedBans(userId: MatrixId): Promise<number> {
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
    const done = new Set(this.takedowns.list().map((t) => t.target));
    // Server mit Takedown-Regel: nur genaue Servernamen (keine Platzhalter), nie der eigene Homeserver, Ausnahmen gehen vor
    for (const r of this.activeRules()) {
      if (r.kind !== 'server' || r.recommendation !== 'takedown' || !r.entity || isGlob(r.entity) || done.has(r.entity)) continue;
      if (globMatchesServer(r.entity, this.homeserver) || this.match('server', r.entity) === null) continue;
      done.add(r.entity);
      await this.takedowns
        .create(r.entity, r.reason, this.bot.user?.id ?? '', r.listId)
        .catch((err) => log.warn(`Takedown von ${r.entity} fehlgeschlagen:`, (err as Error).message));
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
          log.warn(
            `Takedown-Regel aus „${this.listName(rule.listId)}“ trifft ${roomId}, einen Raum des Bots. Nicht automatisch umgesetzt, bitte selbst prüfen.`,
          );
        }
        continue;
      }
      await this.takedowns
        .create(roomId, rule.reason, this.bot.user?.id ?? '', rule.listId)
        .catch((err) => log.warn(`Takedown von ${roomId} fehlgeschlagen:`, (err as Error).message));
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
  async normalizeEntity(kind: PolicyKind, entity: string, whitelist = false): Promise<string> {
    const e = entity.trim();
    if (kind === 'user' && !/^@[^\s]+:[^\s]+$/.test(e) && !/^@[^\s]*[*?][^\s]*$/.test(e))
      throw new PolicyError('Users look like @name:server.tld (wildcards * and ? are allowed).');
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
    if (kind === 'server' && !/^[a-z0-9*?.:[\]-]+$/i.test(e))
      throw new PolicyError('Servers look like example.org (wildcards * and ? are allowed).');
    if (kind === 'server' && !whitelist && globMatchesServer(e, this.homeserver))
      throw new PolicyError('This rule would lock out your own homeserver.');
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
    this.onRoomState(own, {
      type,
      state_key: stateKey,
      content,
      sender: this.bot.user?.id ?? '',
      origin_server_ts: Date.now(),
      event_id: '',
    } as MatrixEvent);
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
      this.onRoomState(own, {
        type: t,
        state_key: stateKey,
        content: {},
        sender: this.bot.user?.id ?? '',
        origin_server_ts: Date.now(),
        event_id: '',
      } as MatrixEvent);
      // Bänne nur aufheben, wenn keine andere Regel (z. B. Takedown und Bann für denselben Nutzer) mehr passt
      if (rule.kind === 'user' && rule.entity && !isGlob(rule.entity) && !this.match('user', rule.entity))
        await this.liftAppliedBans(rule.entity);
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
      (r) =>
        r.kind === kind &&
        (r.entity === value || (!r.entity && r.hash === hash)) &&
        (!recommendation || r.recommendation === recommendation),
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
    return [...(this.lists.get(own)?.values() ?? [])].filter(
      (r) => r.kind === kind && (r.entity === entity || (!r.entity && r.hash === hash)),
    );
  }

  hasOwnRule(kind: PolicyKind, entity: string, recommendation: PolicyRecommendation): boolean {
    return this.ownRulesFor(kind, entity).some((r) => r.recommendation === recommendation);
  }

  // Bringt die eigenen Takedowns in die Form, die andere Bots übernehmen können: Server und Nutzer im Klartext
  // (Draupnir) plus Bann-Regel (Mjölnir), Räume als Hash oder Klartext je nach Einstellung. Stellt damit auch
  // Regeln älterer Versionen um und folgt dem Hash-Schalter, wenn er geändert wird.
  private async publishOwnTakedowns(): Promise<void> {
    const own = this.ownId();
    if (!own || !this.bot.rooms.rooms.has(own) || !this.lists.has(own) || !this.canSendState(own, RULE_TYPES.server[0]!)) return;
    const added = new Set<string>();
    for (const t of this.takedowns.list()) {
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
    this.takedowns.save(this.takedowns.list().map((t) => (added.has(t.id) ? { ...t, banRule: true } : t)));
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
    return this.whitelistStore.list();
  }

  whitelisted(kind: PolicyKind, value: string): boolean {
    return this.whitelistStore.covers(kind, value);
  }

  // Trägt Raum, Nutzer oder Server ein und gibt rückwirkend frei, was Forseti deswegen gesperrt hat
  async addWhitelist(input: string, note: string, by: MatrixId): Promise<{ entry: WhitelistEntry; released: WhitelistRelease }> {
    const raw = parseMatrixTo(input.trim())?.id ?? input.trim();
    const kind = kindOfEntity(raw);
    const entity = await this.normalizeEntity(kind, raw, true);
    const list = this.whitelist();
    if (list.some((w) => w.kind === kind && w.entity.toLowerCase() === entity.toLowerCase())) {
      throw new PolicyError('This is already on the whitelist.');
    }
    if (list.length >= MAX_WHITELIST) throw new PolicyError('The whitelist is full.');

    const entry: WhitelistEntry = {
      kind,
      entity,
      name: kind === 'room' ? await this.roomName(entity, raw) : null,
      note,
      by,
      at: Date.now(),
    };
    this.whitelistStore.save([entry, ...list]);
    log.info(`Whitelist: ${kind} ${entity} eingetragen von ${by}.`);
    const released = await this.releaseWhitelisted(entry);
    this.schedule();
    return { entry, released };
  }

  async removeWhitelist(input: string): Promise<WhitelistEntry> {
    const raw = parseMatrixTo(input.trim())?.id ?? input.trim();
    const kind = kindOfEntity(raw);
    const list = this.whitelist();
    const same = (w: WhitelistEntry, e: string) => w.kind === kind && w.entity.toLowerCase() === e.toLowerCase();
    // Erst wörtlich suchen, damit sich ein Eintrag auch entfernen lässt, wenn sein Alias nicht mehr auflösbar ist
    let entry = list.find((w) => same(w, raw) || (kind === 'room' && w.name === raw));
    if (!entry) {
      const entity = await this.normalizeEntity(kind, raw, true);
      entry = list.find((w) => same(w, entity));
    }
    if (!entry) throw new PolicyError('This is not on the whitelist.');

    this.whitelistStore.save(list.filter((w) => w !== entry));
    log.info(`Whitelist: ${entry.kind} ${entry.entity} entfernt.`);
    // Ab jetzt greifen die Regeln wieder. Server-Takedowns sofort neu prüfen, sonst bliebe ein Raum
    // aus dem Raumverzeichnis bis zur nächsten Prüfung (6 h) offen.
    this.schedule();
    if (entry.kind !== 'user') this.takedowns.rescan();
    return entry;
  }

  private async roomName(roomId: MatrixId, input: string): Promise<string | null> {
    if (this.bot.rooms.rooms.has(roomId)) return this.bot.rooms.name(roomId);
    if (this.bot.config.matrix.synapseAdmin) {
      const details = await this.bot.rest.adminRoomDetails(roomId).catch(() => null);
      if (details?.name || details?.canonical_alias) return details.name ?? details.canonical_alias;
    }
    return input.startsWith('#') ? input : null;
  }

  private async releaseWhitelisted(entry: WhitelistEntry): Promise<WhitelistRelease> {
    const released: WhitelistRelease = { takedowns: 0, rooms: 0, bans: 0 };
    await this.takedowns.idle();

    // Bänne, die Forseti wegen einer Policy-Regel verhängt hat
    if (entry.kind === 'user') {
      const applied = this.bot.repos.kv.get<Record<string, { listId: string; at: number }>>(KV_APPLIED) ?? {};
      const users = new Set(Object.keys(applied).map((k) => k.split('|')[1]!));
      for (const user of users) {
        if (entryCovers(entry, 'user', user)) released.bans += await this.liftAppliedBans(user);
      }
    }

    // Takedowns, die der Eintrag abdeckt (entsperrt und entfernt die eigene Takedown-Regel)
    for (const t of this.takedowns.list()) {
      if (!entryCovers(entry, t.kind, t.target)) continue;
      try {
        await this.takedowns.lift(t.id);
        released.takedowns++;
        if (t.kind === 'server') released.rooms += t.rooms?.length ?? 0;
      } catch (err) {
        log.warn(`Whitelist: Takedown von ${t.target} nicht aufgehoben:`, (err as Error).message);
      }
    }

    // Ein Raum, der über einen Server-Takedown gesperrt wurde
    if (entry.kind === 'room' && (await this.takedowns.releaseRoom(entry.entity))) released.rooms++;

    if (released.takedowns || released.rooms || released.bans) {
      log.info(
        `Whitelist ${entry.entity}: ${released.takedowns} Takedowns aufgehoben, ${released.rooms} Räume entsperrt, ${released.bans} Bänne aufgehoben.`,
      );
    }
    return released;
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
      takedowns: this.takedowns.list().map(({ rooms, ...t }) => (t.kind === 'server' ? { ...t, roomCount: rooms?.length ?? 0 } : t)),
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
