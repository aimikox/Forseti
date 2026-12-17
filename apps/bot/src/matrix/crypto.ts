import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createLogger } from '../logger.js';
import { MatrixApiError, type MatrixHttp, path } from './http.js';
import type { EncryptedFile, Json, MatrixEvent, MatrixId, SyncResponse } from './types.js';

const log = createLogger('crypto');

type Sdk = typeof import('@matrix-org/matrix-sdk-crypto-nodejs');
type Machine = InstanceType<Sdk['OlmMachine']>;
interface OutgoingRequest {
  id: string;
  type: number;
  body: string;
  eventType?: string;
  txnId?: string;
}

const RequestType = { KeysUpload: 0, KeysQuery: 1, KeysClaim: 2, ToDevice: 3, SignatureUpload: 4 } as const;
const VISIBILITY: Record<string, number> = { invited: 0, joined: 1, shared: 2, world_readable: 3 };

export interface CryptoStatus {
  enabled: boolean;
  deviceId: string | null;
  fingerprint: string | null;
  // true = das Bot-Gerät ist per Cross-Signing bestätigt
  crossSigned: boolean;
  error: string | null;
}

export class CryptoEngine {
  private sdk!: Sdk;
  private machine!: Machine;
  private chain: Promise<unknown> = Promise.resolve();
  private crossSigned = false;
  private error: string | null = null;

  private constructor(
    private readonly http: MatrixHttp,
    private readonly userId: MatrixId,
    readonly deviceId: string,
  ) {}

  static async create(http: MatrixHttp, userId: MatrixId, deviceId: string, dataDir: string): Promise<CryptoEngine> {
    const engine = new CryptoEngine(http, userId, deviceId);
    const mod = (await import('@matrix-org/matrix-sdk-crypto-nodejs')) as Sdk & { default?: Sdk };
    engine.sdk = mod.default ?? mod;
    const dir = join(dataDir, 'crypto', createHash('sha256').update(`${userId}|${deviceId}`).digest('hex').slice(0, 24));
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    engine.machine = await engine.sdk.OlmMachine.initialize(new engine.sdk.UserId(userId), new engine.sdk.DeviceId(deviceId), dir);
    return engine;
  }

  status(): CryptoStatus {
    return {
      enabled: true,
      deviceId: this.deviceId,
      fingerprint: this.machine.identityKeys.ed25519.toBase64(),
      crossSigned: this.crossSigned,
      error: this.error,
    };
  }

  close(): void {
    try {
      this.machine.close();
    } catch {
      /* schon geschlossen */
    }
  }

  private locked<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.chain.then(fn, fn);
    this.chain = next.catch(() => undefined);
    return next;
  }

  // Sync

  // Muss laufen, bevor die Räume derselben Sync-Antwort verarbeitet werden.
  async processSync(sync: SyncResponse): Promise<void> {
    await this.locked(async () => {
      const { UserId, DeviceLists } = this.sdk;
      const ids = (list: string[] | undefined) => (list ?? []).filter(validUserId).map((u) => new UserId(u));
      await this.machine.receiveSyncChanges(
        JSON.stringify(sync.to_device?.events ?? []),
        new DeviceLists(ids(sync.device_lists?.changed), ids(sync.device_lists?.left)),
        sync.device_one_time_keys_count ?? {},
        sync.device_unused_fallback_key_types ?? [],
      );
      await this.flush();
    });
  }

  private async flush(): Promise<void> {
    for (const req of (await this.machine.outgoingRequests()) as unknown as OutgoingRequest[]) {
      try {
        await this.sendRequest(req);
      } catch (err) {
        log.warn(`Krypto-Anfrage (Typ ${req.type}) fehlgeschlagen:`, (err as Error).message);
      }
    }
  }

  private async sendRequest(req: OutgoingRequest): Promise<void> {
    const body = JSON.parse(req.body) as Json;
    let res: unknown;
    switch (req.type) {
      case RequestType.KeysUpload:
        res = await this.http.post('/_matrix/client/v3/keys/upload', body, { retry: true });
        break;
      case RequestType.KeysQuery:
        res = await this.http.post('/_matrix/client/v3/keys/query', body, { retry: true, timeoutMs: 60_000 });
        break;
      case RequestType.KeysClaim:
        res = await this.http.post('/_matrix/client/v3/keys/claim', body, { retry: true, timeoutMs: 60_000 });
        break;
      case RequestType.ToDevice:
        res = await this.http.put(
          path`/_matrix/client/v3/sendToDevice/${req.eventType!}/${req.txnId ?? req.id}`,
          body.messages ? body : { messages: body },
        );
        break;
      case RequestType.SignatureUpload:
        res = await this.http.post('/_matrix/client/v3/keys/signatures/upload', body.signed_keys ?? body, { retry: true });
        break;
      default:
        log.debug(`Unbekannte Krypto-Anfrage Typ ${req.type} übersprungen`);
        return;
    }
    await this.machine.markRequestAsSent(req.id, req.type, JSON.stringify(res ?? {}));
  }

  // Räume

  encrypt(roomId: MatrixId, type: string, content: Json, members: MatrixId[], encryption: Json, historyVisibility: string): Promise<Json> {
    return this.locked(async () => {
      const { UserId, RoomId, EncryptionSettings } = this.sdk;
      const users = members.filter(validUserId).map((u) => new UserId(u));
      await this.machine.updateTrackedUsers(users);
      await this.flush();
      const claim = (await this.machine.getMissingSessions(users)) as unknown as OutgoingRequest | null;
      if (claim) await this.sendRequest(claim);
      const settings = new EncryptionSettings();
      settings.historyVisibility = (VISIBILITY[historyVisibility] ?? VISIBILITY.shared!) as never;
      // Die Bibliothek rechnet in Mikrosekunden, Matrix in Millisekunden
      if (typeof encryption.rotation_period_ms === 'number')
        settings.rotationPeriod = BigInt(Math.round(encryption.rotation_period_ms)) * 1000n;
      if (typeof encryption.rotation_period_msgs === 'number')
        settings.rotationPeriodMessages = BigInt(Math.round(encryption.rotation_period_msgs));
      const room = new RoomId(roomId);
      for (const req of (await this.machine.shareRoomKey(room, users, settings)) as unknown as OutgoingRequest[])
        await this.sendRequest(req);
      return JSON.parse(await this.machine.encryptRoomEvent(room, type, JSON.stringify(content))) as Json;
    });
  }

  async decrypt(event: MatrixEvent, roomId: MatrixId): Promise<MatrixEvent> {
    const res = await this.machine.decryptRoomEvent(JSON.stringify({ ...event, room_id: roomId }), new this.sdk.RoomId(roomId));
    const clear = JSON.parse(res.event) as Partial<MatrixEvent>;
    return { ...event, type: clear.type ?? event.type, content: clear.content ?? {} };
  }

  // Dateien

  encryptFile(data: Uint8Array): { data: Buffer; info: Omit<EncryptedFile, 'url'> } {
    const enc = this.sdk.Attachment.encrypt(new Uint8Array(data));
    return { data: Buffer.from(enc.encryptedData), info: JSON.parse(enc.mediaEncryptionInfo!) as Omit<EncryptedFile, 'url'> };
  }

  decryptFile(data: Uint8Array, file: EncryptedFile): Buffer {
    const { url: _url, ...info } = file;
    return Buffer.from(this.sdk.Attachment.decrypt(new this.sdk.EncryptedAttachment(new Uint8Array(data), JSON.stringify(info))));
  }

  // Cross-Signing

  // Bestätigt das Bot-Gerät mit der eigenen Cross-Signing-Identität. Nötig, weil aktuelle Clients
  // unbestätigten Geräten keine Schlüssel mehr schicken. Braucht beim ersten Mal das Bot-Passwort.
  async ensureCrossSigning(password: string | null): Promise<void> {
    try {
      await this.locked(async () => {
        await this.flush();
        const req = await this.machine.bootstrapCrossSigning(false);
        const keys = JSON.parse(req.uploadSigningKeysReq) as Json & { master_key?: { keys?: Record<string, string> } };
        const own = Object.values(keys.master_key?.keys ?? {})[0];
        const query = await this.http.post<{ master_keys?: Record<string, { keys?: Record<string, string> }> }>(
          '/_matrix/client/v3/keys/query',
          { device_keys: { [this.userId]: [] } },
          { retry: true },
        );
        const onServer = Object.values(query.master_keys?.[this.userId]?.keys ?? {})[0];
        if (onServer !== own) {
          if (onServer) log.warn('Auf dem Server liegt eine andere Cross-Signing-Identität des Bot-Kontos, sie wird ersetzt.');
          await this.uploadSigningKeys(keys, password);
        }
        if (req.uploadKeysReq) await this.sendRequest(req.uploadKeysReq as unknown as OutgoingRequest);
        await this.sendRequest(req.uploadSignaturesReq as unknown as OutgoingRequest);
      });
      this.crossSigned = true;
      this.error = null;
    } catch (err) {
      this.crossSigned = false;
      this.error =
        err instanceof MatrixApiError && (err.status === 401 || err.status === 403)
          ? 'Der Server verlangt das Bot-Passwort, um das Bot-Gerät zu bestätigen (MATRIX_PASSWORD setzen).'
          : (err as Error).message;
      log.warn(`Cross-Signing nicht eingerichtet: ${this.error} Manche Clients schicken dem Bot dann keine Schlüssel.`);
    }
  }

  private async uploadSigningKeys(keys: Json, password: string | null): Promise<void> {
    const url = '/_matrix/client/v3/keys/device_signing/upload';
    try {
      await this.http.post(url, keys);
    } catch (err) {
      const session =
        err instanceof MatrixApiError && err.status === 401 ? (err.body as { session?: string } | undefined)?.session : undefined;
      if (!session || !password) throw err;
      await this.http.post(url, {
        ...keys,
        auth: { type: 'm.login.password', identifier: { type: 'm.id.user', user: this.userId }, password, session },
      });
    }
  }
}

const validUserId = (u: string): boolean => /^@[^\s:]*:\S+$/.test(u);
