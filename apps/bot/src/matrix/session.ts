import type { AppConfig } from '../config.js';
import type { KvRepo } from '../db/repos.js';
import { createLogger } from '../logger.js';
import { MatrixApiError, type MatrixHttp } from './http.js';

const log = createLogger('session');
const KV_SESSION = 'matrix.session';

export interface Session {
  homeserver: string;
  userId: string;
  deviceId: string | null;
  accessToken: string;
}

// Findet die Client-API: Antwortet die angegebene Adresse direkt, wird sie benutzt
// (z. B. http://synapse:8008 im Docker-Netz), sonst hilft /.well-known/matrix/client.
export async function discoverHomeserver(http: MatrixHttp, configured: string): Promise<string> {
  const base = (/^https?:\/\//i.test(configured) ? configured : `https://${configured}`).replace(/\/+$/, '');
  const works = async (url: string): Promise<boolean> => {
    http.setBaseUrl(url);
    const res = await http.get<{ versions?: string[] }>('/_matrix/client/versions', { auth: false, retry: false, timeoutMs: 15_000 });
    return Array.isArray(res?.versions);
  };
  let firstError: Error;
  try {
    if (await works(base)) return base;
    firstError = new Error('unexpected response');
  } catch (err) {
    firstError = err as Error;
  }
  try {
    http.setBaseUrl(base);
    const wk = await http.get<{ 'm.homeserver'?: { base_url?: string } }>('/.well-known/matrix/client', {
      auth: false,
      retry: false,
      timeoutMs: 15_000,
    });
    const url = wk?.['m.homeserver']?.base_url?.replace(/\/+$/, '');
    if (url && (await works(url))) return url;
  } catch {
    /* Fehler der direkten Adresse ist aussagekräftiger */
  }
  throw new Error(`No Matrix server at ${base} (${firstError.message})`);
}

interface Whoami {
  user_id: string;
  device_id?: string;
}

// Meldet den Bot an. Die Sitzung wird gespeichert, damit er sein Gerät (und damit die Schlüssel) behält.
export async function login(http: MatrixHttp, cfg: AppConfig['matrix'], kv: KvRepo, force = false): Promise<Session> {
  const whoami = async (token: string): Promise<Whoami> => {
    http.token = token;
    return http.get<Whoami>('/_matrix/client/v3/account/whoami');
  };

  if (cfg.accessToken) {
    const me = await whoami(cfg.accessToken);
    return { homeserver: http.baseUrl, userId: me.user_id, deviceId: me.device_id ?? null, accessToken: cfg.accessToken };
  }

  const stored = kv.get<Session & { login: string }>(KV_SESSION);
  const mine = stored?.login === cfg.user ? stored : null;
  if (mine && !force) {
    try {
      const me = await whoami(mine.accessToken);
      return { homeserver: http.baseUrl, userId: me.user_id, deviceId: me.device_id ?? mine.deviceId, accessToken: mine.accessToken };
    } catch (err) {
      if (!(err instanceof MatrixApiError) || err.status !== 401) throw err;
      log.info('Gespeicherte Sitzung ist abgelaufen, melde neu an …');
    }
  }

  http.token = null;
  const res = await http.post<{ user_id: string; device_id: string; access_token: string }>(
    '/_matrix/client/v3/login',
    {
      type: 'm.login.password',
      identifier: { type: 'm.id.user', user: cfg.user },
      password: cfg.password,
      // Gleiches Gerät weiterverwenden, sonst gingen die Schlüssel verschlüsselter Räume verloren
      ...(mine?.deviceId ? { device_id: mine.deviceId } : {}),
      initial_device_display_name: 'Forseti',
    },
    { auth: false, retry: true },
  );
  http.token = res.access_token;
  const session: Session = { homeserver: http.baseUrl, userId: res.user_id, deviceId: res.device_id, accessToken: res.access_token };
  kv.set(KV_SESSION, { ...session, login: cfg.user });
  return session;
}
