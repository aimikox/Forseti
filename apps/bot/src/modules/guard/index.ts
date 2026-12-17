import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import {
  defaultGuardGlobal,
  type GuardGlobalConfig,
  type GuardSettings,
  type GuardStatus,
  guardGlobalSchema,
  normalizeTag,
} from '@forseti/shared';
import type { Bot } from '../../core/bot.js';
import { truncate } from '../../core/format.js';
import type { BotModule } from '../../core/types.js';
import { createLogger } from '../../logger.js';
import { parseMxc } from '../../matrix/cdn.js';
import { MatrixApiError, serverOf } from '../../matrix/rest.js';
import type { ApiAttachment, MatrixId, MessageCreateEvent } from '../../matrix/types.js';
import { Tagger } from './tagger.js';

const log = createLogger('guard');

const KV_CONFIG = 'guard.config';
const KV_LEGACY = 'guard.legacyBlocklist';
const RETRY_MS = 5 * 60_000;
const ALERT_CHECK_MS = 5 * 60_000;
const IMAGE_EXT = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.avif', '.jfif'];
const HASH_RE = /\b[a-f0-9]{64}\b/gi;
const LINK_RE = /https?:\/\/[^\s<>()"'|]+/gi;
const MAX_LINKS = 5;
const MAX_ALERT_CHARS = 8000;

const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
const pct = (v: number) => `${Math.round(v * 100)}%`;
const code = (s: string) => `\`${s.replace(/`/g, "'")}\``;

interface ImageSource extends Pick<ApiAttachment, 'url' | 'file'> {
  desc: string;
  link?: boolean;
}

interface Hit {
  source: ImageSource;
  sha256: string;
  scores: Record<string, number>;
  rating: Record<string, number>;
  viaBlocklist: boolean;
}

interface Target {
  guildId: MatrixId;
  settings: GuardSettings;
  fallbackRoom: MatrixId | null;
  dm: boolean;
}

export function collectImages(msg: MessageCreateEvent): ImageSource[] {
  const out: ImageSource[] = [];
  for (const a of msg.attachments ?? []) {
    const name = (a.filename ?? '').toLowerCase();
    if ((a.content_type ?? '').toLowerCase().startsWith('image/') || IMAGE_EXT.some((e) => name.endsWith(e))) {
      out.push({ url: a.url, file: a.file, desc: `Attachment ${code(a.filename || '?')}` });
    }
  }
  return out;
}

// Entfernt alte Einträge aus einer Zeitstempel-Map, damit sie nicht unbegrenzt wächst.
function prune(map: Map<string, number>, max: number, maxAgeMs: number): void {
  if (map.size <= max) return;
  const cutoff = Date.now() - maxAgeMs;
  for (const [k, t] of map) if (t < cutoff) map.delete(k);
}

// Bild-Scanner: prüft Bilder mit dem WD-Tagger und reagiert auf Treffer mit
// 1. Löschen der Nachricht (und auf Wunsch Sperren der Datei im Medienspeicher),
// 2. einem Alarm im fest eingestellten Raum, der die Server-Admins anpingt, und
// 3. Eintrag des SHA-256 in die Hash-Blockliste.
// Bilder werden nur im Arbeitsspeicher verarbeitet und nie weitergeleitet.
export class GuardService {
  private tagger: Tagger | null = null;
  private errorSeenAt = 0;
  private readonly hashes: Set<string>;
  private readonly handled = new Map<string, number>();
  private readonly deleted = new Map<string, number>();
  private readonly processing = new Map<string, number>();
  private readonly stats = { scanned: 0, hits: 0, alerts: 0, since: Date.now() };
  private notReadyWarnedAt = 0;
  private alertRoomId: MatrixId | null = null;
  private alertError: string | null = null;
  private alertCheckedAt = 0;
  private alertCheck: Promise<void> | null = null;

  constructor(private readonly bot: Bot) {
    this.hashes = new Set(bot.repos.guardHashes.all());
    void this.importLegacyFile();
  }

  // Konfiguration

  get config(): GuardGlobalConfig {
    const stored = this.bot.repos.kv.get<Partial<GuardGlobalConfig>>(KV_CONFIG) ?? {};
    const parsed = guardGlobalSchema.safeParse({ ...defaultGuardGlobal(), ...stored });
    return parsed.success ? parsed.data : defaultGuardGlobal();
  }

  async saveConfig(cfg: GuardGlobalConfig): Promise<void> {
    this.bot.repos.kv.set(KV_CONFIG, cfg);
    this.sync();
    // Eine gerade laufende Prüfung kennt den neuen Wert noch nicht
    await this.alertCheck;
    await this.checkAlertRoom();
  }

  // Alarm-Raum

  private alertSetting(): { value: string; source: 'dashboard' | 'env' } | null {
    const { alertRoom } = this.config;
    if (alertRoom) return { value: alertRoom, source: 'dashboard' };
    const env = this.bot.config.guard.alertRoomEnv;
    return env ? { value: env, source: 'env' } : null;
  }

  // Wer gepingt wird: Dashboard, sonst GUARD_ADMIN_IDS, sonst BOT_OWNER_IDS.
  adminIds(): MatrixId[] {
    const { adminUserIds } = this.config;
    if (adminUserIds.length) return adminUserIds;
    return this.bot.config.guard.adminIdsEnv.length ? this.bot.config.guard.adminIdsEnv : this.bot.config.ownerIds;
  }

  checkAlertRoom(): Promise<void> {
    this.alertCheck ??= this.doCheckAlertRoom().finally(() => (this.alertCheck = null));
    return this.alertCheck;
  }

  private async doCheckAlertRoom(): Promise<void> {
    this.alertCheckedAt = Date.now();
    const setting = this.alertSetting();
    const previous = this.alertRoomId;
    let room: MatrixId | null = null;
    let error: string | null = null;
    if (setting && this.bot.user) {
      try {
        room = await this.findAlertRoom(setting.value);
        const missing: string[] = [];
        for (const admin of this.adminIds()) {
          const m = await this.bot.rest.membership(room, admin).catch(() => null);
          if (m?.membership !== 'join') missing.push(admin);
        }
        if (missing.length) error = `Not in the alert room and therefore unreachable: ${missing.join(', ')}`;
      } catch (err) {
        error = `The bot can't get into the room ${setting.value}. Please invite it there. (${(err as Error).message.slice(0, 200)})`;
      }
      if (error && error !== this.alertError) log.error(error);
    }
    this.alertRoomId = room;
    this.alertError = error;
    if (previous !== room) {
      if (previous) this.bot.hiddenRooms.delete(previous);
      if (room) this.bot.hiddenRooms.add(room);
      this.bot.refreshGuilds();
    }
  }

  private async findAlertRoom(idOrAlias: string): Promise<MatrixId> {
    const known = this.bot.rooms.resolve(idOrAlias);
    if (known) return known.id;
    const found: { room_id: string; servers?: string[] } = idOrAlias.startsWith('#')
      ? await this.bot.rest.resolveAlias(idOrAlias)
      : { room_id: idOrAlias };
    if (!this.bot.rooms.rooms.has(found.room_id)) {
      const via = found.servers?.length ? found.servers : idOrAlias.includes(':') ? [serverOf(idOrAlias)] : [];
      await this.bot.rest.joinRoom(found.room_id, via);
      log.info(`Alarm-Raum ${idOrAlias} beigetreten.`);
    }
    return found.room_id;
  }

  private async sendAlert(lines: string[], fallbackRoom: MatrixId | null): Promise<'ok' | 'fallback' | 'failed'> {
    const admins = this.adminIds();
    const send = async (room: MatrixId) => {
      const text = [admins.map((id) => `<@${id}>`).join(' '), ...lines].filter(Boolean).join('\n');
      await this.bot.rest.sendMessage(room, {
        content: text.length > MAX_ALERT_CHARS ? `${text.slice(0, MAX_ALERT_CHARS)}\n…` : text,
        allowed_mentions: { parse: [], users: admins },
      });
    };
    if (!this.alertRoomId && this.alertSetting()) await this.checkAlertRoom();
    if (this.alertRoomId) {
      try {
        await send(this.alertRoomId);
        return 'ok';
      } catch (err) {
        log.error('Alarm konnte nicht in den Alarm-Raum gesendet werden:', (err as Error).message);
      }
    }
    if (fallbackRoom) {
      try {
        await send(fallbackRoom);
        log.warn(
          this.alertSetting()
            ? 'Alarm ging ersatzweise in den Mod-/Log-Raum.'
            : 'Kein Alarm-Raum eingestellt, der Alarm ging in den Mod-/Log-Raum.',
        );
        return 'fallback';
      } catch (err) {
        log.error('Auch der Mod-/Log-Raum ist nicht erreichbar:', (err as Error).message);
      }
    }
    return 'failed';
  }

  async testAlert(): Promise<void> {
    if (!this.alertSetting()) throw new Error('No alert room is configured.');
    if (!this.adminIds().length) throw new Error('No server admin is configured to be pinged.');
    await this.checkAlertRoom();
    if (!this.alertRoomId) throw new Error(this.alertError ?? 'The alert room is not reachable.');
    const res = await this.sendAlert(['🧪 **Test alert**: This is how the image scanner reports a hit. Nothing has happened.'], null);
    if (res !== 'ok') throw new Error('The message could not be sent. Is the bot allowed to write there?');
  }

  // Modell

  private activeGuildIds(): string[] {
    return [...this.bot.cache.guilds.keys()].filter((id) => this.bot.settings(id).guard.enabled);
  }

  sync(): void {
    const cfg = this.config;
    if (!this.activeGuildIds().length) {
      if (this.tagger) {
        log.info('Bild-Scanner ist in keinem Space aktiv, Modell wird entladen.');
        this.tagger.stop();
        this.tagger = null;
      }
      return;
    }
    if (this.tagger && (this.tagger.repo !== cfg.modelRepo || this.tagger.workerCount !== cfg.workers)) {
      log.info('Modell-Einstellungen geändert, Tagger wird neu gestartet.');
      this.tagger.stop();
      this.tagger = null;
    }
    if (this.tagger?.progress.state === 'error') {
      if (!this.errorSeenAt) this.errorSeenAt = Date.now();
      else if (Date.now() - this.errorSeenAt > RETRY_MS) this.restartTagger(false);
      return;
    }
    if (!this.tagger) this.restartTagger(false);
  }

  tick(): void {
    this.sync();
    if (Date.now() - this.alertCheckedAt > ALERT_CHECK_MS) void this.checkAlertRoom();
  }

  restartTagger(redownload: boolean): void {
    this.tagger?.stop();
    this.errorSeenAt = 0;
    const cfg = this.config;
    const tagger = new Tagger(cfg.modelRepo, cfg.workers, this.bot.config.guard.modelDir);
    this.tagger = tagger;
    void tagger.start(redownload);
  }

  // Hash-Blockliste

  addHashes(hashes: string[], source: string, guildId: string | null = null): number {
    const clean = [...new Set(hashes.map((h) => h.toLowerCase()))].filter((h) => /^[a-f0-9]{64}$/.test(h));
    const added = this.bot.repos.guardHashes.add(clean, source, guildId);
    for (const h of clean) this.hashes.add(h);
    return added;
  }

  importHashes(text: string): { found: number; added: number } {
    const found = [...new Set((text.match(HASH_RE) ?? []).map((h) => h.toLowerCase()))];
    return { found: found.length, added: this.addHashes(found, 'import') };
  }

  removeHash(hash: string): boolean {
    this.hashes.delete(hash);
    return this.bot.repos.guardHashes.delete(hash);
  }

  clearHashes(): number {
    this.hashes.clear();
    return this.bot.repos.guardHashes.clear();
  }

  private async importLegacyFile(): Promise<void> {
    const file = join(this.bot.config.dataDir, 'hash_blocklist.json');
    try {
      const info = await stat(file);
      const stamp = `${info.size}:${info.mtimeMs}`;
      if (this.bot.repos.kv.get<string>(KV_LEGACY) === stamp) return;
      const list = JSON.parse(await readFile(file, 'utf8')) as unknown;
      const hashes = Array.isArray(list) ? list.filter((h): h is string => typeof h === 'string') : [];
      const added = this.addHashes(hashes, 'file');
      this.bot.repos.kv.set(KV_LEGACY, stamp);
      log.info(`hash_blocklist.json übernommen: ${added} neue von ${hashes.length} Hashes.`);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT')
        log.warn('hash_blocklist.json konnte nicht gelesen werden:', (err as Error).message);
    }
  }

  // Status

  status(): GuardStatus {
    const cfg = this.config;
    const setting = this.alertSetting();
    const p = this.tagger?.progress;
    return {
      config: cfg,
      alert: {
        state: !setting ? 'unset' : this.alertRoomId ? 'ok' : 'missing',
        source: setting?.source ?? null,
        room: setting?.value ?? null,
        roomName: this.alertRoomId ? this.bot.rooms.name(this.alertRoomId) : null,
        admins: this.adminIds(),
        error: this.alertError,
      },
      model: {
        state: p?.state ?? 'off',
        repo: this.tagger?.repo ?? cfg.modelRepo,
        downloaded: p?.downloaded ?? 0,
        total: p?.total ?? null,
        error: p?.error ?? null,
        tagCount: this.tagger?.tagCount ?? null,
      },
      stats: { ...this.stats },
      blocklistCount: this.hashes.size,
      activeGuilds: this.activeGuildIds().length,
    };
  }

  // Welche Flag-Tags das geladene Modell nicht kennt (Tippfehler-Warnung im Dashboard).
  unknownTags(tags: string[]): string[] {
    const t = this.tagger;
    if (!t?.ready) return [];
    return tags.map(normalizeTag).filter((tag) => !t.knowsTag(tag));
  }

  // Nachrichten

  onRawMessage(msg: MessageCreateEvent): void {
    this.handle(msg).catch((err) => log.error(`Fehler bei Nachricht ${msg.id}:`, err));
  }

  private target(msg: MessageCreateEvent): Target | null {
    const guildId = msg.guild_id;
    const settingsGuild = guildId ?? this.config.dmGuildId;
    if (!settingsGuild || !this.bot.cache.guilds.has(settingsGuild)) return null;
    const all = this.bot.settings(settingsGuild);
    if (!all.guard.enabled) return null;
    return { guildId: settingsGuild, settings: all.guard, fallbackRoom: all.guard.modChannelId ?? all.general.logChannelId, dm: !guildId };
  }

  private async handle(msg: MessageCreateEvent): Promise<void> {
    const mid = msg.id;
    const cid = msg.channel_id;
    if (msg.author.id === this.bot.user?.id || cid === this.alertRoomId) return;
    const target = this.target(msg);
    if (!target) return;
    const s = target.settings;
    if (s.ignoredChannelIds.includes(cid) || cid === s.modChannelId || this.deleted.has(mid)) return;

    const now = Date.now();
    const images = [...collectImages(msg), ...(s.scanLinks ? await this.linkImages(msg) : [])].filter(({ url }) => {
      const key = `${mid}:${url}`;
      if (this.handled.has(key)) return false;
      this.handled.set(key, now);
      return true;
    });
    prune(this.handled, 20_000, 3_600_000);
    if (!images.length) return;
    log.info(`Nachricht ${mid} von ${msg.author.id} in ${this.bot.rooms.name(cid)}: ${images.length} Bild(er) werden gescannt`);

    const cfg = this.config;
    const results = await Promise.all(images.map((i) => this.scanImage(i, s, cfg)));
    const hits = results.filter((h): h is Hit => h !== null);
    if (hits.length) await this.onHits(msg, target, hits);
  }

  // Vorschaubilder von Links, geladen über den Homeserver. In verschlüsselten Räumen passiert das nicht,
  // sonst erführe der Server, welche Links dort geteilt werden.
  private async linkImages(msg: MessageCreateEvent): Promise<ImageSource[]> {
    if (this.bot.rooms.rooms.get(msg.channel_id)?.encryption) return [];
    const links = [...new Set((msg.content.match(LINK_RE) ?? []).map((l) => l.replace(/[.,;:!?*_~]+$/, '')))].filter(
      (l) => !/^https?:\/\/matrix\.to\//i.test(l),
    );
    const out: ImageSource[] = [];
    for (const link of links.slice(0, MAX_LINKS)) {
      const mxc = await this.bot.rest.previewImage(link);
      if (mxc) out.push({ url: mxc, desc: `Preview image of ${code(link.slice(0, 200))}`, link: true });
    }
    return out;
  }

  private async scanImage(source: ImageSource, s: GuardSettings, cfg: GuardGlobalConfig): Promise<Hit | null> {
    let data: Buffer | null;
    try {
      data = await this.bot.rest.downloadAttachment(source, cfg.maxImageMb * 1024 * 1024);
    } catch (err) {
      log.warn(`Download fehlgeschlagen (${source.desc}): ${(err as Error).message}`);
      return null;
    }
    if (!data) {
      log.warn(`Bild ist größer als ${cfg.maxImageMb} MB, übersprungen: ${source.desc}`);
      return null;
    }
    const digest = sha256(data);
    this.stats.scanned++;
    if (this.hashes.has(digest)) return { source, sha256: digest, scores: {}, rating: {}, viaBlocklist: true };

    const tagger = this.tagger;
    if (!tagger?.ready) {
      if (Date.now() - this.notReadyWarnedAt > 60_000) {
        this.notReadyWarnedAt = Date.now();
        log.warn('Modell ist noch nicht bereit, Bilder werden bis dahin nur gegen die Hash-Blockliste geprüft.');
      }
      return null;
    }
    let probs: Float32Array;
    try {
      probs = await tagger.analyze(data, cfg.maxFrames);
    } catch (err) {
      log.warn(`Analyse fehlgeschlagen (${source.desc}): ${(err as Error).message}`);
      return null;
    }
    const scores = tagger.scoresFor(probs, s.flagTags.map(normalizeTag));
    const rating = tagger.rating(probs);
    const flagged = Object.fromEntries(Object.entries(scores).filter(([, v]) => v >= s.threshold));
    const top = Object.entries(rating).sort((a, b) => b[1] - a[1])[0] ?? ['?', 0];
    const isHit = Object.keys(flagged).length > 0;
    log.info(
      `Gescannt: ${source.desc} -> ${
        Object.entries(scores)
          .map(([t, v]) => `${t} ${pct(v)}`)
          .join(', ') || 'keine Flag-Tags im Modell'
      } | ` + `Rating ${top[0]} ${pct(top[1])} | ${isHit ? 'TREFFER' : 'ok'}`,
    );
    return isHit ? { source, sha256: digest, scores: flagged, rating, viaBlocklist: false } : null;
  }

  private async removeMessage(msg: MessageCreateEvent): Promise<string> {
    try {
      for (const id of new Set([msg.id, msg.edit_id ?? msg.id]))
        await this.bot.rest.deleteMessage(msg.channel_id, id, 'Image scanner: hit');
      this.deleted.set(msg.id, Date.now());
      prune(this.deleted, 5_000, 86_400_000);
      return 'yes';
    } catch (err) {
      log.error('Löschen fehlgeschlagen:', (err as Error).message);
      return '⚠️ no, deleting failed (check the power level of the bot)';
    }
  }

  private async quarantine(hits: Hit[]): Promise<string> {
    let done = 0;
    let deleted = 0;
    let hint = '';
    const own = this.bot.user ? serverOf(this.bot.user.id) : '';
    for (const h of hits) {
      const mxc = h.source.file?.url ?? h.source.url;
      try {
        await this.bot.rest.quarantineMedia(mxc);
        done++;
      } catch (err) {
        log.error('Datei konnte nicht gesperrt werden:', (err as Error).message);
        const status = err instanceof MatrixApiError ? err.status : 0;
        // Synapse scheitert bei der Quarantäne manchmal intern; eigene Dateien lassen sich dann noch endgültig löschen
        if (status >= 500 && parseMxc(mxc)?.server === own) {
          try {
            await this.bot.rest.deleteMedia(mxc);
            log.info(`Quarantäne fehlgeschlagen, Datei stattdessen gelöscht: ${mxc}`);
            done++;
            deleted++;
            continue;
          } catch (err2) {
            log.error('Datei konnte auch nicht gelöscht werden:', (err2 as Error).message);
          }
        }
        if (status === 401 || status === 403) hint = 'the bot has to be a Synapse admin for that';
        else if (status >= 500) hint = 'internal error in Synapse, see the Synapse log for the cause';
        else hint = truncate((err as Error).message, 200);
      }
    }
    if (done < hits.length) return `⚠️ no, ${hits.length - done} of ${hits.length} still accessible (${hint})`;
    return deleted ? `yes (${deleted} of ${hits.length} deleted instead, Synapse could not quarantine)` : 'yes';
  }

  private async onHits(msg: MessageCreateEvent, target: Target, hits: Hit[]): Promise<void> {
    const key = msg.edit_id ?? msg.id;
    if (this.processing.has(key)) return;
    this.processing.set(key, Date.now());
    prune(this.processing, 5_000, 86_400_000);
    const s = target.settings;
    const cid = msg.channel_id;
    const uid = msg.author.id;
    this.stats.hits++;

    this.addHashes(
      hits.map((h) => h.sha256),
      'hit',
      target.dm ? null : target.guildId,
    );
    const deleted = s.deleteOnHit ? await this.removeMessage(msg) : 'no (deleting is turned off)';
    const files = hits.filter((h) => !h.source.link);
    const quarantined = s.quarantine && files.length ? await this.quarantine(files) : null;

    // Das Bild selbst wird nie weitergeleitet, nur die Angaben dazu
    const guild = this.bot.cache.guilds.get(target.guildId);
    const where = target.dm
      ? 'direct message to the bot'
      : `${this.bot.rooms.name(cid)}${guild && guild.id !== cid ? ` · ${guild.name}` : ''}`;
    const lines = [
      '🚨 **Automatic image report**, please review',
      `**User:** <@${uid}> (${code(uid)})`,
      `**Room:** ${where} (${code(cid)})`,
      `**Message:** [Jump to message](${this.bot.messageLink(target.guildId, cid, msg.id)}) (${code(msg.id)})`,
      `**Time:** <t:${Math.floor(Date.parse(msg.timestamp) / 1000)}:f>`,
      `**Deleted:** ${deleted}`,
      ...(quarantined ? [`**File quarantined:** ${quarantined}`] : []),
    ];
    for (const h of hits) {
      const top = Object.entries(h.rating).sort((a, b) => b[1] - a[1])[0] ?? ['?', 0];
      const tags = Object.entries(h.scores)
        .sort((a, b) => b[1] - a[1])
        .map(([t, v]) => `${code(t)} ${pct(v)}`)
        .join(', ');
      lines.push(
        `• ${h.source.desc}: ${h.viaBlocklist ? 'match in the hash blocklist' : `${tags} · Rating ${code(top[0])} ${pct(top[1])}`}`,
        `File ${code(h.source.file?.url ?? h.source.url)}${h.source.file ? ' (encrypted)' : ''}`,
        `SHA-256 ${code(h.sha256)}`,
      );
    }

    const result = await this.sendAlert(lines, target.fallbackRoom);
    if (result !== 'failed') this.stats.alerts++;
    else log.error('Der Alarm konnte nirgends zugestellt werden! Bitte GUARD_ALERT_ROOM bzw. den Alarm-Raum im Dashboard prüfen.');

    if (s.modChannelId && s.modChannelId !== this.alertRoomId && result === 'ok') {
      const pings = [s.pingRoom ? '@room' : '', ...s.pingUserIds.map((id) => `<@${id}>`)].filter(Boolean).join(' ');
      const text = [pings, ...lines].filter(Boolean).join('\n').slice(0, MAX_ALERT_CHARS);
      await this.bot.send(s.modChannelId, { content: text, allowed_mentions: { parse: s.pingRoom ? ['room'] : [], users: s.pingUserIds } });
    }
    log.warn(
      `TREFFER user=${uid} room=${cid} event=${msg.id} alarm=${result} hits=${JSON.stringify(hits.map((h) => [h.source.desc, h.scores, h.sha256, h.viaBlocklist]))}`,
    );
  }

  stop(): void {
    this.tagger?.stop();
    this.tagger = null;
  }
}

export function createGuardModule(guard: GuardService): BotModule {
  return {
    name: 'guard',
    onRawMessage: (msg) => guard.onRawMessage(msg),
    async onReady() {
      guard.sync();
      await guard.checkAlertRoom();
    },
    async onTick() {
      guard.tick();
    },
  };
}
