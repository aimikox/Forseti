import { randomUUID } from 'node:crypto';
import { probeImage } from '../core/canvas.js';
import { fetchPublic } from '../core/safefetch.js';
import { createLogger } from '../logger.js';
import type { Cache } from './cache.js';
import { parseMxc } from './cdn.js';
import type { CryptoEngine } from './crypto.js';
import { MatrixApiError, type MatrixHttp, path, readLimited } from './http.js';
import { buildTextContent, htmlToInternal, type NameResolver, parseMatrixTo, stripReplyFallback } from './markup.js';
import { hasPrivilegedCreators, type PowerLevels, type RoomState, type RoomStore } from './rooms.js';
import type {
  ApiAttachment,
  ApiMessage,
  ApiReaction,
  ApiUser,
  CreateMessageBody,
  EncryptedFile,
  FileUpload,
  Json,
  MatrixEvent,
  MatrixId,
  MessageReference,
} from './types.js';

export { MatrixApiError } from './http.js';

const log = createLogger('rest');

const MESSAGE_TYPES = ['m.room.message', 'm.room.encrypted', 'm.sticker'];
export const ACTIVITY_TYPES: readonly string[] = [
  ...MESSAGE_TYPES,
  'm.reaction',
  'm.poll.start',
  'm.poll.response',
  'org.matrix.msc3381.poll.start',
  'org.matrix.msc3381.poll.response',
];
const MAX_REMOTE_IMAGE = 10 * 1024 * 1024;
const IMAGE_CACHE_MS = 10 * 60_000;
const FILE_MSGTYPES = new Set(['m.image', 'm.file', 'm.video', 'm.audio']);

export const localpart = (userId: string): string => /^@([^:]*):/.exec(userId)?.[1] || userId;
export const serverOf = (id: string): string => id.slice(id.indexOf(':') + 1);

const bareEmoji = (s: string): string => s.replace(/️/g, '');

const lettersOf = (s: string): string => s.replace(/[^\p{L}\p{N}]/gu, '');

type RoomPreset = {
  name: string;
  topic?: string;
  invite: MatrixId[];
  moderators?: MatrixId[];
  admins?: MatrixId[];
  parent?: MatrixId;
  direct?: boolean;
  space?: boolean;
  access?: 'public' | 'space' | 'invite';
  encrypted?: boolean;
};

interface HierarchyRoom {
  room_id: string;
  name?: string;
  topic?: string;
  canonical_alias?: string;
  avatar_url?: string;
  num_joined_members?: number;
  join_rule?: string;
  room_type?: string;
}

interface ServerRoomRow {
  room_id: string;
  name: string | null;
  canonical_alias: string | null;
  joined_members: number;
  encryption: string | null;
  join_rules: string | null;
  room_type?: string | null;
}

export interface ServerRoom {
  room_id: MatrixId;
  creator: MatrixId | null;
  canonical_alias: string | null;
  joined_local_members: number;
}

export class RestClient {
  crypto: CryptoEngine | null = null;
  self: ApiUser | null = null;

  private readonly members = new Map<MatrixId, Set<MatrixId>>();
  private readonly companions = new Map<MatrixId, MatrixId[]>();
  private readonly pageTokens = new Map<MatrixId, string | null>();
  private readonly uploaded = new Map<string, string>();
  // Zuletzt geladene Bilder für Nachrichten, damit ein oft genutzter Befehl sie nicht jedes Mal neu holt
  private readonly images = new Map<string, { file: FileUpload; at: number }>();
  private readonly roomChains = new Map<MatrixId, Promise<unknown>>();
  private readonly powerChains = new Map<MatrixId, Promise<unknown>>();
  private directRooms: Record<MatrixId, MatrixId[]> = {};
  private defaultRoomVersion: string | null = null;

  constructor(
    readonly http: MatrixHttp,
    private readonly rooms: RoomStore,
    private readonly cache: Cache,
    private readonly namesFor: (roomId: MatrixId) => NameResolver,
  ) {}

  get baseUrl(): string {
    return this.http.baseUrl;
  }

  private get selfId(): MatrixId {
    if (!this.self) throw new Error('The bot is not signed in yet.');
    return this.self.id;
  }

  private chained<T>(map: Map<MatrixId, Promise<unknown>>, key: MatrixId, fn: () => Promise<T>): Promise<T> {
    const next = (map.get(key) ?? Promise.resolve()).then(fn, fn);
    const guard = next.catch(() => undefined);
    map.set(key, guard);
    void guard.then(() => {
      if (map.get(key) === guard) map.delete(key);
    });
    return next;
  }

  // Senden

  sendEvent(roomId: MatrixId, type: string, content: Json): Promise<MatrixId> {
    return this.chained(this.roomChains, roomId, async () => {
      const encryption = this.rooms.rooms.get(roomId)?.encryption;
      let outType = type;
      let outContent = content;
      if (encryption && type !== 'm.reaction') {
        if (!this.crypto) throw new Error('The room is encrypted, but encryption is turned off in the bot.');
        outContent = await this.crypto.encrypt(
          roomId,
          type,
          content,
          await this.roomMembers(roomId),
          encryption,
          this.rooms.ensure(roomId).historyVisibility,
        );
        outType = 'm.room.encrypted';
      }
      const res = await this.http.put<{ event_id: string }>(
        path`/_matrix/client/v3/rooms/${roomId}/send/${outType}/${randomUUID()}`,
        outContent,
      );
      return res.event_id;
    });
  }

  private relation(ref: MessageReference | undefined): Json {
    if (!ref?.message_id) return {};
    const reply = { 'm.in_reply_to': { event_id: ref.message_id } };
    return { 'm.relates_to': ref.thread_id ? { rel_type: 'm.thread', event_id: ref.thread_id, is_falling_back: false, ...reply } : reply };
  }

  async sendMessage(roomId: MatrixId, body: CreateMessageBody, files?: FileUpload[]): Promise<ApiMessage> {
    const ids: MatrixId[] = [];
    const isDirect = Object.values(this.directRooms).some((l) => l.includes(roomId));
    const text = buildTextContent(body, this.namesFor(roomId), await this.boxImages(body), isDirect);
    let relation = this.relation(body.message_reference);
    if (text) {
      ids.push(await this.sendEvent(roomId, 'm.room.message', { ...text, ...relation }));
      if (!body.message_reference?.thread_id) relation = {};
    }
    const uploads = [...(files ?? [])];
    if (body.image) {
      const image = await this.loadImage(body.image).catch((err) => {
        if (!text && !uploads.length) throw err;
        log.warn('Nachricht geht ohne Bild raus:', (err as Error).message);
        return null;
      });
      if (image) uploads.push(image);
    }
    for (const f of uploads) {
      try {
        ids.push(await this.sendEvent(roomId, 'm.room.message', { ...(await this.fileContent(roomId, f)), 'm.mentions': {}, ...relation }));
      } catch (err) {
        if (!ids.length) throw err;
        log.warn(`Datei ${f.name} konnte nicht gesendet werden:`, (err as Error).message);
      }
    }
    if (!ids.length) throw new Error('Empty message');
    if (ids.length > 1) {
      this.companions.set(ids[0]!, ids.slice(1));
      if (this.companions.size > 2000) this.companions.delete(this.companions.keys().next().value!);
    }
    return {
      id: ids[0]!,
      channel_id: roomId,
      guild_id: this.cache.channelGuild.get(roomId),
      author: this.self ?? { id: this.selfId, username: localpart(this.selfId) },
      content: body.content ?? '',
      boxes: body.boxes,
      timestamp: new Date().toISOString(),
      companion_ids: ids.slice(1),
    };
  }

  async editMessage(roomId: MatrixId, messageId: MatrixId, body: CreateMessageBody): Promise<void> {
    const text = buildTextContent({ ...body, allowed_mentions: { parse: [] } }, this.namesFor(roomId), await this.boxImages(body));
    const content: Json | null = text
      ? { ...text }
      : body.image
        ? { ...(await this.fileContent(roomId, await this.loadImage(body.image))), 'm.mentions': {} }
        : null;
    if (!content) return;
    await this.sendEvent(roomId, 'm.room.message', {
      ...content,
      body: `* ${content.body as string}`,
      ...(content.formatted_body ? { formatted_body: `* ${content.formatted_body as string}` } : {}),
      'm.new_content': content,
      'm.relates_to': { rel_type: 'm.replace', event_id: messageId },
    });
  }

  async loadImage(url: string): Promise<FileUpload> {
    const cached = this.images.get(url);
    if (cached && Date.now() - cached.at < IMAGE_CACHE_MS) return cached.file;
    const res = await (parseMxc(url) ? this.downloadMedia(url, MAX_REMOTE_IMAGE) : fetchPublic(url, MAX_REMOTE_IMAGE)).catch(() => null);
    const info = res && probeImage(res.data);
    if (!res || !info)
      throw new Error(`The image could not be loaded (unreachable, not an image or larger than 10 MB): ${url.slice(0, 200)}`);
    const file: FileUpload = {
      name: `image.${info.type === 'jpeg' ? 'jpg' : info.type}`,
      data: res.data,
      contentType: `image/${info.type}`,
    };
    this.images.set(url, { file, at: Date.now() });
    if (this.images.size > 20) this.images.delete(this.images.keys().next().value!);
    return file;
  }

  async deleteMessage(roomId: MatrixId, messageId: MatrixId, reason?: string): Promise<void> {
    for (const id of [messageId, ...(this.companions.get(messageId) ?? [])]) await this.redact(roomId, id, reason);
    this.companions.delete(messageId);
  }

  private async redact(roomId: MatrixId, eventId: MatrixId, reason?: string): Promise<void> {
    await this.http.put(
      path`/_matrix/client/v3/rooms/${roomId}/redact/${eventId}/${randomUUID()}`,
      reason ? { reason: reason.slice(0, 500) } : {},
    );
  }

  // Medien

  async uploadMedia(data: Uint8Array, contentType: string, filename?: string): Promise<string> {
    const res = await this.http.request<{ content_uri: string }>('POST', '/_matrix/media/v3/upload', {
      raw: { data, contentType },
      query: { filename },
      timeoutMs: 120_000,
    });
    return res.content_uri;
  }

  private async fileContent(roomId: MatrixId, f: FileUpload): Promise<Json> {
    const data = Buffer.from(f.data);
    const mimetype = f.contentType ?? 'application/octet-stream';
    const image = mimetype.startsWith('image/') ? probeImage(data) : null;
    const base: Json = {
      msgtype: image ? 'm.image' : 'm.file',
      body: f.name,
      filename: f.name,
      info: { mimetype, size: data.length, ...(image ? { w: image.width, h: image.height } : {}) },
    };
    if (this.rooms.rooms.get(roomId)?.encryption && this.crypto) {
      const enc = this.crypto.encryptFile(data);
      const url = await this.uploadMedia(enc.data, 'application/octet-stream');
      return { ...base, file: { ...enc.info, url } };
    }
    return { ...base, url: await this.uploadMedia(data, mimetype, f.name) };
  }

  private async boxImages(body: CreateMessageBody): Promise<Map<string, string>> {
    const urls = new Set<string>();
    for (const e of body.boxes ?? [])
      for (const u of [e.image?.url, e.thumbnail?.url, e.author?.icon_url, e.footer?.icon_url]) if (u) urls.add(u);
    const out = new Map<string, string>();
    await Promise.all(
      [...urls].map(async (url) => {
        if (parseMxc(url)) return void out.set(url, url);
        const known = this.uploaded.get(url);
        if (known) return void out.set(url, known);
        const res = await fetchPublic(url, MAX_REMOTE_IMAGE);
        const info = res && probeImage(res.data);
        if (!res || !info) return log.warn(`Bild konnte nicht geladen werden: ${url}`);
        try {
          const mxc = await this.uploadMedia(res.data, `image/${info.type}`);
          out.set(url, mxc);
          this.uploaded.set(url, mxc);
          if (this.uploaded.size > 500) this.uploaded.delete(this.uploaded.keys().next().value!);
        } catch (err) {
          log.warn('Bild-Upload fehlgeschlagen:', (err as Error).message);
        }
      }),
    );
    return out;
  }

  // Lädt eine Datei vom Homeserver (angemeldet; ältere Server als Rückfall). null = zu groß.
  async downloadMedia(mxc: string, maxBytes: number, thumbnail?: number): Promise<{ data: Buffer; contentType: string } | null> {
    const ref = parseMxc(mxc);
    if (!ref) throw new Error(`Invalid media address: ${mxc}`);
    const query = thumbnail ? { width: thumbnail, height: thumbnail, method: 'crop' } : undefined;
    const kind = thumbnail ? 'thumbnail' : 'download';
    let res: Response;
    try {
      res = await this.http.fetch(
        'GET',
        `/_matrix/client/v1/media/${kind}/${encodeURIComponent(ref.server)}/${encodeURIComponent(ref.mediaId)}`,
        { query, timeoutMs: 60_000 },
      );
    } catch (err) {
      if (!(err instanceof MatrixApiError) || err.code !== 'M_UNRECOGNIZED') throw err;
      res = await this.http.fetch('GET', `/_matrix/media/v3/${kind}/${encodeURIComponent(ref.server)}/${encodeURIComponent(ref.mediaId)}`, {
        query,
        timeoutMs: 60_000,
      });
    }
    const contentType = (res.headers.get('content-type') ?? 'application/octet-stream').split(';')[0]!.trim().toLowerCase();
    const data = await readLimited(res, maxBytes);
    return data && { data, contentType };
  }

  // Lädt einen Anhang und entschlüsselt ihn, falls nötig. null = zu groß.
  async downloadAttachment(a: Pick<ApiAttachment, 'url' | 'file'>, maxBytes: number): Promise<Buffer | null> {
    const res = await this.downloadMedia(a.file?.url ?? a.url, maxBytes);
    if (!res) return null;
    if (!a.file) return res.data;
    if (!this.crypto) throw new Error('The file is encrypted, but encryption is turned off in the bot.');
    return this.crypto.decryptFile(res.data, a.file);
  }

  // Vorschaubild eines Links über den Homeserver (braucht `url_preview_enabled` in Synapse).
  async previewImage(url: string): Promise<string | null> {
    for (const p of ['/_matrix/client/v1/media/preview_url', '/_matrix/media/v3/preview_url']) {
      try {
        const res = await this.http.get<Record<string, unknown>>(p, { query: { url }, timeoutMs: 20_000, retry: false });
        const image = res?.['og:image'];
        return typeof image === 'string' && parseMxc(image) ? image : null;
      } catch (err) {
        if (!(err instanceof MatrixApiError) || err.code !== 'M_UNRECOGNIZED') return null;
      }
    }
    return null;
  }

  // Nachrichten lesen

  async decryptIfNeeded(roomId: MatrixId, ev: MatrixEvent): Promise<MatrixEvent> {
    if (ev.type !== 'm.room.encrypted') return ev;
    if (!ev.content?.algorithm) return ev; // bereits gelöscht
    if (!this.crypto) throw new Error('Encryption is turned off');
    return this.crypto.decrypt(ev, roomId);
  }

  private knownRoom = (idOrAlias: string): MatrixId | undefined => this.rooms.resolve(idOrAlias)?.id;

  userOf(id: MatrixId): ApiUser {
    const c = this.cache.users.get(id);
    return { id, username: localpart(id), global_name: c?.displayName ?? null, avatar: c?.avatar ?? null };
  }

  // Übersetzt ein (entschlüsseltes) Event ins interne Format. null = keine Nachricht.
  toMessage(roomId: MatrixId, ev: MatrixEvent): ApiMessage | null {
    if (ev.type !== 'm.room.message' && ev.type !== 'm.sticker') return null;
    const rel = (ev.content['m.relates_to'] ?? {}) as Json & { 'm.in_reply_to'?: { event_id?: string } };
    const isEdit = rel.rel_type === 'm.replace' && typeof rel.event_id === 'string';
    const c = (isEdit ? (ev.content['m.new_content'] ?? ev.content) : ev.content) as Json;
    if (ev.type === 'm.room.message' && typeof c.msgtype !== 'string') return null; // gelöscht oder kaputt
    const msgtype = ev.type === 'm.sticker' ? 'm.sticker' : (c.msgtype as string);
    const rawBody = typeof c.body === 'string' ? c.body : '';
    const formatted = typeof c.formatted_body === 'string' ? c.formatted_body : '';

    const isFile = FILE_MSGTYPES.has(msgtype) || msgtype === 'm.sticker';
    const filename = typeof c.filename === 'string' && c.filename ? c.filename : rawBody;
    const hasCaption = isFile && typeof c.filename === 'string' && c.filename !== rawBody;
    let content = isFile ? (hasCaption ? rawBody : '') : rel['m.in_reply_to'] ? stripReplyFallback(rawBody) : rawBody;
    const shown = formatted && (!isFile || hasCaption) ? htmlToInternal(formatted, this.knownRoom) : '';
    if (/matrix\.to\/#/.test(formatted) && shown) content = shown;
    const differs = shown && lettersOf(shown) !== lettersOf(content);
    if (msgtype === 'm.emote') content = `*${content}*`;

    const attachments: ApiAttachment[] = [];
    const addMedia = (url: unknown, file: unknown, info: Json, name: string, index: number) => {
      const enc = file as EncryptedFile | undefined;
      const mxc = typeof enc?.url === 'string' ? enc.url : url;
      if (typeof mxc !== 'string' || !parseMxc(mxc)) return;
      attachments.push({
        id: `${ev.event_id}/${index}`,
        filename: name,
        content_type:
          typeof info.mimetype === 'string' ? info.mimetype : msgtype === 'm.sticker' || msgtype === 'm.image' ? 'image/*' : undefined,
        size: Number(info.size) || 0,
        url: mxc,
        ...(enc?.url ? { file: enc } : {}),
        width: Number(info.w) || null,
        height: Number(info.h) || null,
      });
    };
    if (isFile) addMedia(c.url, c.file, (c.info ?? {}) as Json, filename || 'file', 0);
    for (const [i, m] of [...formatted.matchAll(/<img\b[^>]*?\bsrc\s*=\s*["'](mxc:\/\/[^"']+)["']/gi)].slice(0, 20).entries())
      addMedia(m[1], undefined, { mimetype: 'image/*' }, 'inline image', i + 1);

    const listed = (c['m.mentions'] ?? ev.content['m.mentions']) as { user_ids?: unknown; room?: unknown } | undefined;
    const ids = new Set<string>(
      Array.isArray(listed?.user_ids) ? listed.user_ids.filter((u): u is string => typeof u === 'string' && u.startsWith('@')) : [],
    );
    for (const m of formatted
      .replace(/<mx-reply>[\s\S]*?<\/mx-reply>/gi, '')
      .matchAll(/href\s*=\s*["'](https:\/\/matrix\.to\/#\/[^"']+)["']/gi)) {
      const ref = parseMatrixTo(m[1]!.replace(/&amp;/g, '&'));
      if (ref?.id.startsWith('@')) ids.add(ref.id);
    }
    const mentions = [...ids].filter((id) => id !== this.self?.id).map((id) => this.userOf(id));
    const threadId = rel.rel_type === 'm.thread' && typeof rel.event_id === 'string' ? rel.event_id : undefined;
    const replyTo = rel['m.in_reply_to']?.event_id;

    return {
      id: isEdit ? (rel.event_id as string) : ev.event_id,
      ...(isEdit ? { edit_id: ev.event_id, edited_timestamp: new Date(ev.origin_server_ts).toISOString() } : {}),
      channel_id: roomId,
      guild_id: this.cache.channelGuild.get(roomId),
      author: { ...this.userOf(ev.sender), bot: msgtype === 'm.notice' || ev.sender === this.self?.id },
      content,
      ...(differs ? { formatted_text: shown } : {}),
      timestamp: new Date(ev.origin_server_ts).toISOString(),
      mentions,
      mention_room: listed ? listed.room === true : /(^|\s)@room\b/.test(content),
      attachments,
      boxes: [],
      ...(replyTo || threadId ? { message_reference: { message_id: replyTo, channel_id: roomId, thread_id: threadId } } : {}),
    };
  }

  async getMessage(roomId: MatrixId, eventId: MatrixId): Promise<ApiMessage> {
    const raw = await this.http.get<MatrixEvent>(path`/_matrix/client/v3/rooms/${roomId}/event/${eventId}`);
    const msg = this.toMessage(roomId, await this.decryptIfNeeded(roomId, raw));
    if (!msg) throw new MatrixApiError(404, 'M_NOT_FOUND', 'Message not found or deleted', 'GET', 'event');
    const edit = raw.unsigned?.['m.relations']?.['m.replace'] as MatrixEvent | undefined;
    if (edit?.content && edit.sender === raw.sender) {
      const latest = await this.decryptIfNeeded(roomId, edit)
        .then((e) => this.toMessage(roomId, e))
        .catch(() => null);
      if (latest)
        Object.assign(msg, { content: latest.content, attachments: latest.attachments, edited_timestamp: latest.edited_timestamp });
    }
    const byKey = new Map<string, { key: string; users: Set<string> }>();
    for (const r of await this.reactions(roomId, eventId)) {
      const entry = byKey.get(bareEmoji(r.key)) ?? { key: r.key, users: new Set<string>() };
      entry.users.add(r.sender);
      byKey.set(bareEmoji(r.key), entry);
    }
    msg.reactions = [...byKey.values()].map(
      ({ key, users }): ApiReaction => ({ emoji: { name: key }, count: users.size, me: users.has(this.selfId) }),
    );
    return msg;
  }

  // Nachrichten eines Raums, neueste zuerst. `before` = Event-ID (nicht enthalten).
  // Liefert weniger als `limit` nur, wenn der Anfang des Verlaufs erreicht ist.
  async getMessages(
    roomId: MatrixId,
    query: { limit?: number; before?: MatrixId; sender?: MatrixId; since?: number } = {},
  ): Promise<ApiMessage[]> {
    const limit = query.limit ?? 50;
    let from: string | null | undefined;
    if (query.before) {
      from = this.pageTokens.get(query.before);
      if (from === undefined) {
        from =
          (
            await this.http.get<{ start?: string }>(path`/_matrix/client/v3/rooms/${roomId}/context/${query.before}`, {
              query: { limit: 0 },
            })
          ).start ?? null;
      }
      this.pageTokens.delete(query.before);
      if (from === null) return [];
    }
    const filter = JSON.stringify({ types: MESSAGE_TYPES, lazy_load_members: true, ...(query.sender ? { senders: [query.sender] } : {}) });
    const out: ApiMessage[] = [];
    for (let page = 0; page < 30 && out.length < limit; page++) {
      const res: { chunk: MatrixEvent[]; end?: string } = await this.http.get(path`/_matrix/client/v3/rooms/${roomId}/messages`, {
        query: { dir: 'b', limit: Math.min(100, limit - out.length), from: from ?? undefined, filter },
      });
      for (const ev of res.chunk ?? []) {
        if (query.since && ev.origin_server_ts < query.since) return out;
        if (ev.unsigned?.redacted_because || !Object.keys(ev.content ?? {}).length) continue;
        const relType = (ev.content['m.relates_to'] as Json | undefined)?.rel_type;
        if (relType === 'm.replace') continue;
        const clear = await this.decryptIfNeeded(roomId, ev).catch(() => null);
        const msg = clear && this.toMessage(roomId, clear);
        // Nicht entschlüsselbare Nachrichten bleiben sichtbar, damit man sie löschen kann
        out.push(
          msg ?? {
            id: ev.event_id,
            channel_id: roomId,
            author: this.userOf(ev.sender),
            content: '[unable to decrypt]',
            timestamp: new Date(ev.origin_server_ts).toISOString(),
          },
        );
      }
      from = res.end ?? null;
      if (!from || !res.chunk?.length) {
        from = null;
        break;
      }
    }
    const last = out.at(-1);
    if (last) {
      this.pageTokens.set(last.id, from ?? null);
      if (this.pageTokens.size > 500) this.pageTokens.delete(this.pageTokens.keys().next().value!);
    }
    return out;
  }

  // IDs aller noch nicht gelöschten Events eines Nutzers (Nachrichten, Reaktionen, Umfragen …), neueste zuerst.
  // Zustands-Events (Mitgliedschaft, Raumname …) bleiben außen vor, sie lassen sich nicht sinnvoll löschen.
  async eventsBySender(roomId: MatrixId, userId: MatrixId, limit: number): Promise<MatrixId[]> {
    const filter = JSON.stringify({ senders: [userId], lazy_load_members: true });
    const out: MatrixId[] = [];
    let from: string | undefined;
    for (let page = 0; page < 200 && out.length < limit; page++) {
      const res: { chunk?: MatrixEvent[]; end?: string } = await this.http.get(path`/_matrix/client/v3/rooms/${roomId}/messages`, {
        query: { dir: 'b', limit: 100, from, filter },
        timeoutMs: 60_000,
      });
      for (const ev of res.chunk ?? []) {
        if (ev.sender !== userId || ev.state_key !== undefined || ev.type === 'm.room.redaction') continue;
        if (ev.unsigned?.redacted_because || !Object.keys(ev.content ?? {}).length) continue;
        out.push(ev.event_id);
        if (out.length >= limit) break;
      }
      if (!res.end || res.end === from || !res.chunk?.length) break;
      from = res.end;
    }
    return out;
  }

  // Zeitpunkt der letzten Aktivität eines Nutzers in einem Raum; null = im sichtbaren Verlauf keine.
  async lastActivity(roomId: MatrixId, userId: MatrixId): Promise<number | null> {
    const filter = JSON.stringify({ types: ACTIVITY_TYPES, senders: [userId], lazy_load_members: true });
    let from: string | undefined;
    // Der Server kann leere Seiten liefern, obwohl der Verlauf weitergeht (z. B. bei ausgeblendeten Ereignissen)
    for (let page = 0; page < 20; page++) {
      const res: { chunk?: MatrixEvent[]; end?: string } = await this.http.get(path`/_matrix/client/v3/rooms/${roomId}/messages`, {
        query: { dir: 'b', limit: 5, from, filter },
        timeoutMs: 60_000,
      });
      const hit = res.chunk?.find((ev) => ev.sender === userId && ACTIVITY_TYPES.includes(ev.type));
      if (hit) return hit.origin_server_ts;
      if (!res.end || res.end === from) return null;
      from = res.end;
    }
    throw new Error(`The history of ${roomId} is not fully readable`);
  }

  // Reaktionen

  async addReaction(roomId: MatrixId, eventId: MatrixId, emoji: string): Promise<void> {
    await this.sendEvent(roomId, 'm.reaction', { 'm.relates_to': { rel_type: 'm.annotation', event_id: eventId, key: emoji } });
  }

  private async reactions(roomId: MatrixId, eventId: MatrixId, max = 20_000): Promise<{ id: MatrixId; key: string; sender: MatrixId }[]> {
    const out: { id: MatrixId; key: string; sender: MatrixId }[] = [];
    let from: string | undefined;
    while (out.length < max) {
      const res: { chunk?: MatrixEvent[]; next_batch?: string } = await this.http.get(
        path`/_matrix/client/v1/rooms/${roomId}/relations/${eventId}/m.annotation/m.reaction`,
        { query: { limit: 100, from } },
      );
      for (const ev of res.chunk ?? []) {
        const key = (ev.content?.['m.relates_to'] as Json | undefined)?.key;
        if (typeof key === 'string') out.push({ id: ev.event_id, key, sender: ev.sender });
      }
      if (!res.next_batch || !res.chunk?.length) break;
      from = res.next_batch;
    }
    return out;
  }

  async getAllReactionUsers(roomId: MatrixId, eventId: MatrixId, emoji: string, max = 10_000): Promise<ApiUser[]> {
    const ids = new Set(
      (await this.reactions(roomId, eventId, max)).filter((r) => bareEmoji(r.key) === bareEmoji(emoji)).map((r) => r.sender),
    );
    return [...ids].map((id) => ({ ...this.userOf(id), bot: id === this.self?.id }));
  }

  async removeUserReaction(roomId: MatrixId, eventId: MatrixId, emoji: string, userId: MatrixId): Promise<void> {
    for (const r of await this.reactions(roomId, eventId))
      if (r.sender === userId && bareEmoji(r.key) === bareEmoji(emoji)) await this.redact(roomId, r.id);
  }

  // Nutzer & Mitglieder

  async getUser(userId: MatrixId): Promise<ApiUser> {
    const p = await this.http.get<{ displayname?: string; avatar_url?: string }>(path`/_matrix/client/v3/profile/${userId}`);
    return { id: userId, username: localpart(userId), global_name: p?.displayname ?? null, avatar: p?.avatar_url ?? null };
  }

  // Eigenes Profil. Synapse überträgt Name und Bild selbst in alle Räume.
  async setDisplayName(userId: MatrixId, displayname: string): Promise<void> {
    await this.http.put(path`/_matrix/client/v3/profile/${userId}/displayname`, { displayname });
  }

  async setAvatarUrl(userId: MatrixId, avatarUrl: string): Promise<void> {
    await this.http.put(path`/_matrix/client/v3/profile/${userId}/avatar_url`, { avatar_url: avatarUrl });
  }

  // `membership` eines Nutzers in einem Raum; null = war nie dort.
  async membership(roomId: MatrixId, userId: MatrixId): Promise<{ membership: string; displayname?: string; avatar_url?: string } | null> {
    try {
      return await this.http.get(path`/_matrix/client/v3/rooms/${roomId}/state/m.room.member/${userId}`);
    } catch (err) {
      if (err instanceof MatrixApiError && err.status === 404) return null;
      throw err;
    }
  }

  private async roomMembers(roomId: MatrixId): Promise<MatrixId[]> {
    let set = this.members.get(roomId);
    if (!set) {
      const res = await this.http.get<{ chunk: MatrixEvent[] }>(path`/_matrix/client/v3/rooms/${roomId}/members`, {
        query: { not_membership: 'leave' },
        timeoutMs: 60_000,
      });
      set = new Set(res.chunk.filter((e) => ['join', 'invite'].includes(String(e.content.membership))).map((e) => e.state_key!));
      this.members.set(roomId, set);
    }
    return [...set];
  }

  async memberCount(roomId: MatrixId): Promise<number> {
    const res = await this.http.get<{ joined?: Record<string, unknown> }>(path`/_matrix/client/v3/rooms/${roomId}/joined_members`, {
      timeoutMs: 60_000,
    });
    return Object.keys(res.joined ?? {}).length;
  }

  async joinedMembers(roomId: MatrixId): Promise<{ userId: MatrixId; name: string | null; avatar: string | null; ts: number }[]> {
    const res = await this.http.get<{ chunk: MatrixEvent[] }>(path`/_matrix/client/v3/rooms/${roomId}/members`, {
      query: { membership: 'join' },
      timeoutMs: 60_000,
    });
    return res.chunk.map((e) => ({
      userId: e.state_key!,
      name: typeof e.content.displayname === 'string' && e.content.displayname ? e.content.displayname : null,
      avatar: typeof e.content.avatar_url === 'string' ? e.content.avatar_url : null,
      ts: e.origin_server_ts,
    }));
  }

  noteMembership(roomId: MatrixId, userId: MatrixId, membership: string): void {
    const set = this.members.get(roomId);
    if (!set) return;
    if (membership === 'join' || membership === 'invite') set.add(userId);
    else set.delete(userId);
  }

  forgetMembers(roomId: MatrixId): void {
    this.members.delete(roomId);
  }

  async kick(roomId: MatrixId, userId: MatrixId, reason?: string): Promise<void> {
    await this.http.post(path`/_matrix/client/v3/rooms/${roomId}/kick`, { user_id: userId, reason }, { retry: true });
  }

  async ban(roomId: MatrixId, userId: MatrixId, reason?: string): Promise<void> {
    await this.http.post(path`/_matrix/client/v3/rooms/${roomId}/ban`, { user_id: userId, reason }, { retry: true });
  }

  async unban(roomId: MatrixId, userId: MatrixId, reason?: string): Promise<void> {
    await this.http.post(path`/_matrix/client/v3/rooms/${roomId}/unban`, { user_id: userId, reason }, { retry: true });
  }

  async invite(roomId: MatrixId, userId: MatrixId, reason?: string): Promise<void> {
    await this.http.post(path`/_matrix/client/v3/rooms/${roomId}/invite`, { user_id: userId, reason });
  }

  // Räume

  async getState<T = Json>(roomId: MatrixId, type: string, stateKey = ''): Promise<T | null> {
    try {
      return await this.http.get<T>(path`/_matrix/client/v3/rooms/${roomId}/state/${type}/${stateKey}`);
    } catch (err) {
      if (err instanceof MatrixApiError && err.status === 404) return null;
      throw err;
    }
  }

  async setState(roomId: MatrixId, type: string, stateKey: string, content: unknown): Promise<void> {
    await this.http.put(path`/_matrix/client/v3/rooms/${roomId}/state/${type}/${stateKey}`, content);
  }

  // Ändert das Power-Level eines Nutzers (null = Eintrag entfernen) und gibt den vorherigen Eintrag zurück.
  // Immer auf Basis des aktuellen Stands vom Server, damit keine fremden Änderungen verloren gehen.
  async setUserPower(roomId: MatrixId, userId: MatrixId, level: number | null): Promise<number | null> {
    let previous: number | null = null;
    await this.changePower(roomId, (current) => {
      const users = { ...(current.users ?? {}) };
      previous = users[userId] ?? null;
      if (level === Number(current.users_default ?? 0)) level = null;
      if (previous === level) return null;
      if (level === null) delete users[userId];
      else users[userId] = level;
      return { ...current, users };
    });
    return previous;
  }

  // Ändert `m.room.power_levels`; Änderungen am selben Raum laufen nacheinander. `null` = nichts zu tun.
  changePower(roomId: MatrixId, fn: (current: PowerLevels) => PowerLevels | null): Promise<void> {
    return this.chained(this.powerChains, roomId, async () => {
      const next = fn((await this.getState<PowerLevels>(roomId, 'm.room.power_levels')) ?? {});
      if (next) await this.setState(roomId, 'm.room.power_levels', '', next);
    });
  }

  async allMembers(roomId: MatrixId): Promise<{ userId: MatrixId; membership: string; name: string | null; avatar: string | null }[]> {
    const res = await this.http.get<{ chunk: MatrixEvent[] }>(path`/_matrix/client/v3/rooms/${roomId}/members`, {
      query: { not_membership: 'leave' },
      timeoutMs: 60_000,
    });
    return res.chunk.map((e) => ({
      userId: e.state_key!,
      membership: String(e.content.membership),
      name: typeof e.content.displayname === 'string' && e.content.displayname ? e.content.displayname : null,
      avatar: typeof e.content.avatar_url === 'string' ? e.content.avatar_url : null,
    }));
  }

  async hierarchy(spaceId: MatrixId): Promise<HierarchyRoom[]> {
    const out: HierarchyRoom[] = [];
    let from: string | undefined;
    for (let page = 0; page < 10; page++) {
      const res: { rooms?: HierarchyRoom[]; next_batch?: string } = await this.http.get(
        path`/_matrix/client/v1/rooms/${spaceId}/hierarchy`,
        {
          query: { limit: 100, from },
          timeoutMs: 60_000,
        },
      );
      out.push(...(res.rooms ?? []));
      if (!res.next_batch) break;
      from = res.next_batch;
    }
    return out;
  }

  async addToSpace(spaceId: MatrixId, roomId: MatrixId): Promise<void> {
    const via = [...new Set([serverOf(this.selfId), ...(roomId.includes(':') ? [serverOf(roomId)] : [])])];
    await this.setState(spaceId, 'm.space.child', roomId, { via, suggested: false });
  }

  async removeFromSpace(spaceId: MatrixId, roomId: MatrixId): Promise<void> {
    await this.setState(spaceId, 'm.space.child', roomId, {});
  }

  joinRoom(idOrAlias: string, via: string[] = []): Promise<{ room_id: string }> {
    const query = via.length
      ? `?${via
          .slice(0, 5)
          .map((v) => `via=${encodeURIComponent(v)}&server_name=${encodeURIComponent(v)}`)
          .join('&')}`
      : '';
    return this.http.post(path`/_matrix/client/v3/join/${idOrAlias}` + query, {}, { timeoutMs: 120_000 });
  }

  async leaveRoom(roomId: MatrixId, reason?: string): Promise<void> {
    await this.http.post(path`/_matrix/client/v3/rooms/${roomId}/leave`, { reason }, { retry: true });
    await this.http.post(path`/_matrix/client/v3/rooms/${roomId}/forget`, {}).catch(() => undefined);
  }

  resolveAlias(alias: string): Promise<{ room_id: string; servers?: string[] }> {
    return this.http.get(path`/_matrix/client/v3/directory/room/${alias}`);
  }

  private async roomVersion(): Promise<string> {
    if (!this.defaultRoomVersion) {
      const caps = await this.http
        .get<{ capabilities?: { 'm.room_versions'?: { default?: string } } }>('/_matrix/client/v3/capabilities')
        .catch(() => null);
      this.defaultRoomVersion = caps?.capabilities?.['m.room_versions']?.default ?? '10';
    }
    return this.defaultRoomVersion;
  }

  async createRoom(opts: RoomPreset): Promise<MatrixId> {
    const initial: Json[] = [];
    const encrypted = !!this.crypto && !opts.space && opts.encrypted !== false;
    if (encrypted) initial.push({ type: 'm.room.encryption', state_key: '', content: { algorithm: 'm.megolm.v1.aes-sha2' } });
    if (opts.parent)
      initial.push({ type: 'm.space.parent', state_key: opts.parent, content: { via: [serverOf(this.selfId)], canonical: true } });
    if (opts.access === 'space' && opts.parent) {
      initial.push({
        type: 'm.room.join_rules',
        state_key: '',
        content: { join_rule: 'restricted', allow: [{ type: 'm.room_membership', room_id: opts.parent }] },
      });
    }
    const version = await this.roomVersion();
    const body: Json = {
      ...(opts.space ? { creation_content: { type: 'm.space' } } : {}),
      preset: opts.direct ? 'trusted_private_chat' : opts.access === 'public' ? 'public_chat' : 'private_chat',
      visibility: 'private',
      room_version: version,
      invite: opts.invite.filter((u) => u !== this.selfId),
      is_direct: !!opts.direct,
      initial_state: initial,
    };
    if (!opts.direct) {
      body.name = opts.name;
      if (opts.topic) body.topic = opts.topic;
      const users: Record<string, number> = {};
      // Ab Raumversion 12 dürfen Ersteller nicht in den Power-Levels stehen
      if (!hasPrivilegedCreators(version)) users[this.selfId] = 100;
      for (const u of opts.moderators ?? []) if (u !== this.selfId) users[u] = 50;
      for (const u of opts.admins ?? []) if (u !== this.selfId) users[u] = 100;
      body.power_level_content_override = { users, ...(opts.space ? { events_default: 100 } : {}) };
    }
    const { room_id } = await this.http.post<{ room_id: string }>('/_matrix/client/v3/createRoom', body, { timeoutMs: 60_000 });
    const state: RoomState = this.rooms.ensure(room_id);
    state.isSpace = !!opts.space;
    if (encrypted) state.encryption ??= { algorithm: 'm.megolm.v1.aes-sha2' };
    if (!opts.direct) state.name = opts.name;
    if (opts.parent) {
      await this.addToSpace(opts.parent, room_id).catch((err) =>
        log.warn('Raum konnte nicht in den Space eingetragen werden:', (err as Error).message),
      );
    }
    return room_id;
  }

  // „Löscht“ einen Raum: aus dem Space nehmen, alle entfernen, selbst verlassen (Matrix kennt kein echtes Löschen).
  async closeRoom(roomId: MatrixId, parents: MatrixId[], reason?: string): Promise<void> {
    for (const p of parents) {
      if (this.rooms.rooms.get(p)?.children.has(roomId)) await this.setState(p, 'm.space.child', roomId, {}).catch(() => undefined);
    }
    this.members.delete(roomId);
    for (const u of await this.roomMembers(roomId).catch(() => [])) {
      if (u !== this.selfId) await this.kick(roomId, u, reason).catch((err) => log.debug(`Kick ${u}:`, (err as Error).message));
    }
    await this.leaveRoom(roomId);
  }

  // Direktnachrichten

  setDirectRooms(content: Json): void {
    this.directRooms = {};
    for (const [user, rooms] of Object.entries(content))
      if (Array.isArray(rooms)) this.directRooms[user] = rooms.filter((r): r is string => typeof r === 'string');
  }

  directRoomIds(): Set<MatrixId> {
    return new Set(Object.values(this.directRooms).flat());
  }

  async markDirect(userId: MatrixId, roomId: MatrixId): Promise<void> {
    const rooms = this.directRooms[userId] ?? [];
    if (rooms.includes(roomId)) return;
    this.directRooms[userId] = [roomId, ...rooms];
    await this.http
      .put(path`/_matrix/client/v3/user/${this.selfId}/account_data/m.direct`, this.directRooms)
      .catch((err) => log.debug('m.direct:', (err as Error).message));
  }

  private readonly pendingDm = new Map<MatrixId, Promise<MatrixId>>();

  createDm(userId: MatrixId): Promise<MatrixId> {
    let p = this.pendingDm.get(userId);
    if (!p) {
      p = this.findOrCreateDm(userId).finally(() => this.pendingDm.delete(userId));
      this.pendingDm.set(userId, p);
    }
    return p;
  }

  private async findOrCreateDm(userId: MatrixId): Promise<MatrixId> {
    for (const room of this.directRooms[userId] ?? []) {
      if (!this.rooms.rooms.has(room)) continue;
      const m = await this.membership(room, userId).catch(() => null);
      if (m?.membership === 'join' || m?.membership === 'invite') return room;
    }
    const room = await this.createRoom({ name: '', invite: [userId], direct: true });
    await this.markDirect(userId, room);
    return room;
  }

  // Synapse-Admin-API (nur wenn der Bot Synapse-Admin ist)

  // Hebt das Rate-Limit des Bot-Kontos auf. true = hat geklappt.
  async liftOwnRateLimit(): Promise<boolean> {
    try {
      await this.http.post(path`/_synapse/admin/v1/users/${this.selfId}/override_ratelimit`, { messages_per_second: 0, burst_count: 0 });
      return true;
    } catch {
      return false;
    }
  }

  async makeRoomAdmin(roomId: MatrixId): Promise<void> {
    await this.http.post(path`/_synapse/admin/v1/rooms/${roomId}/make_room_admin`, { user_id: this.selfId });
  }

  async serverRooms(search: string, limit = 100): Promise<{ rooms: ServerRoomRow[]; total: number }> {
    const res = await this.http.get<{ rooms?: ServerRoomRow[]; total_rooms?: number }>('/_synapse/admin/v1/rooms', {
      query: { limit, order_by: 'joined_members', ...(search ? { search_term: search } : {}) },
      timeoutMs: 60_000,
    });
    return { rooms: res.rooms ?? [], total: res.total_rooms ?? 0 };
  }

  // Alle Räume, die der Homeserver kennt (nur IDs), für den Abgleich mit gehashten Takedown-Regeln.
  async allServerRoomIds(max = 200_000): Promise<MatrixId[]> {
    return (await this.allServerRooms(max)).map((r) => r.room_id);
  }

  // Alle Räume, die der Homeserver kennt, mit Ersteller und Alias (Synapse-Admin-API)
  async allServerRooms(max = 200_000): Promise<ServerRoom[]> {
    const out: ServerRoom[] = [];
    let from: number | undefined = 0;
    while (from !== undefined && out.length < max) {
      const res: { rooms?: Partial<ServerRoom>[]; next_batch?: number | string } = await this.http.get('/_synapse/admin/v1/rooms', {
        query: { limit: 500, from },
        timeoutMs: 120_000,
      });
      for (const r of res.rooms ?? [])
        if (r.room_id)
          out.push({
            room_id: r.room_id,
            creator: r.creator ?? null,
            canonical_alias: r.canonical_alias ?? null,
            joined_local_members: r.joined_local_members ?? 0,
          });
      from = res.next_batch !== undefined && res.rooms?.length ? Number(res.next_batch) : undefined;
    }
    return out;
  }

  // Öffentliches Raumverzeichnis eines anderen Servers (über Föderation)
  async remotePublicRooms(server: string, max = 2000): Promise<MatrixId[]> {
    const out: MatrixId[] = [];
    let since: string | undefined;
    for (let page = 0; page < 50 && out.length < max; page++) {
      const res: { chunk?: { room_id: string }[]; next_batch?: string } = await this.http.request(
        'POST',
        '/_matrix/client/v3/publicRooms',
        {
          query: { server },
          body: { limit: 200, ...(since ? { since } : {}) },
          timeoutMs: 60_000,
        },
      );
      for (const r of res.chunk ?? []) out.push(r.room_id);
      if (!res.next_batch || !res.chunk?.length) break;
      since = res.next_batch;
    }
    return out.slice(0, max);
  }

  // Raumdetails vom Homeserver; null = kennt den Raum nicht.
  async adminRoomDetails(
    roomId: MatrixId,
  ): Promise<{ name: string | null; canonical_alias: string | null; joined_local_members: number; creator: string | null } | null> {
    try {
      return await this.http.get(path`/_synapse/admin/v1/rooms/${roomId}`);
    } catch (err) {
      if (err instanceof MatrixApiError && (err.status === 404 || err.status === 400)) return null;
      throw err;
    }
  }

  async roomBlocked(roomId: MatrixId): Promise<boolean> {
    const res = await this.http.get<{ block?: boolean }>(path`/_synapse/admin/v1/rooms/${roomId}/block`);
    return res.block === true;
  }

  async setRoomBlocked(roomId: MatrixId, block: boolean): Promise<void> {
    await this.http.put(path`/_synapse/admin/v1/rooms/${roomId}/block`, { block });
  }

  // Sperrt einen Raum auf dem Homeserver: alle lokalen Nutzer raus, Inhalte löschen, neuer Beitritt unmöglich.
  // Klappt auch für Räume, die der Server noch gar nicht kennt. Läuft im Hintergrund, liefert die Auftrags-ID.
  async shutdownRoom(roomId: MatrixId, message?: string): Promise<string | null> {
    const res = await this.http.request<{ delete_id?: string }>('DELETE', path`/_synapse/admin/v2/rooms/${roomId}`, {
      body: { block: true, purge: true, ...(message ? { message } : {}) },
      timeoutMs: 120_000,
    });
    return res?.delete_id ?? null;
  }

  async shutdownStatus(deleteId: string): Promise<{ status: string; error?: string }> {
    return this.http.get(path`/_synapse/admin/v2/rooms/delete_status/${deleteId}`);
  }

  // Policy-Liste anlegen wie Draupnir (Raumtyp m.policy, Kurzname, öffentlich lesbar, nur Mods schreiben).
  async createPolicyRoom(opts: {
    name: string;
    alias?: string;
    shortcode?: string;
    topic?: string;
    moderators: MatrixId[];
  }): Promise<MatrixId> {
    const version = await this.roomVersion();
    const users: Record<string, number> = {};
    if (!hasPrivilegedCreators(version)) users[this.selfId] = 100;
    for (const u of opts.moderators) if (u !== this.selfId) users[u] = 50;
    const body: Json = {
      creation_content: { type: 'm.policy' },
      preset: 'public_chat',
      visibility: 'private',
      room_version: version,
      name: opts.name,
      ...(opts.topic ? { topic: opts.topic } : {}),
      ...(opts.alias ? { room_alias_name: opts.alias } : {}),
      invite: opts.moderators.filter((u) => u !== this.selfId),
      initial_state: opts.shortcode
        ? [{ type: 'org.matrix.mjolnir.shortcode', state_key: '', content: { shortcode: opts.shortcode } }]
        : [],
      power_level_content_override: {
        ban: 50,
        events: { 'm.room.name': 100, 'm.room.power_levels': 100 },
        events_default: 50,
        invite: 0,
        kick: 50,
        notifications: { room: 20 },
        redact: 50,
        state_default: 50,
        users,
        users_default: 0,
      },
    };
    const { room_id } = await this.http.post<{ room_id: string }>('/_matrix/client/v3/createRoom', body, { timeoutMs: 60_000 });
    const state = this.rooms.ensure(room_id);
    state.roomType = 'm.policy';
    state.name = opts.name;
    return room_id;
  }

  async quarantineMedia(mxc: string): Promise<void> {
    const ref = parseMxc(mxc);
    if (!ref) throw new Error('Invalid media address');
    await this.http.post(path`/_synapse/admin/v1/media/quarantine/${ref.server}/${ref.mediaId}`, {});
  }

  // Löscht eine Datei endgültig. Synapse erlaubt das nur für Medien des eigenen Homeservers.
  async deleteMedia(mxc: string): Promise<void> {
    const ref = parseMxc(mxc);
    if (!ref) throw new Error('Invalid media address');
    await this.http.request('DELETE', path`/_synapse/admin/v1/media/${ref.server}/${ref.mediaId}`);
  }
}
