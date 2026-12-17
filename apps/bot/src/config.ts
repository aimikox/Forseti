import { resolve } from 'node:path';

declare const __APP_VERSION__: string | undefined;

function env(name: string, fallback?: string): string {
  const value = process.env[name]?.trim();
  if (value) return value;
  if (fallback !== undefined) return fallback;
  throw new Error(`Umgebungsvariable ${name} fehlt. Siehe .env.example.`);
}

function envList(name: string): string[] {
  return (process.env[name] ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function envBool(name: string, fallback: boolean): boolean {
  const v = process.env[name]?.trim().toLowerCase();
  if (!v) return fallback;
  return ['1', 'true', 'yes', 'ja', 'on'].includes(v);
}

export interface AppConfig {
  version: string;
  matrix: {
    homeserverUrl: string;
    user: string | null;
    password: string | null;
    accessToken: string | null;
    e2ee: boolean;
    invitePolicy: 'owners' | 'homeserver' | 'all';
    autoJoinSpaceRooms: boolean;
    synapseAdmin: boolean;
  };
  ownerIds: string[];
  dataDir: string;
  web: {
    port: number;
    host: string;
    sessionSecret: string | null;
    sessionDays: number;
    cookieSecure: boolean;
    trustProxy: false | number | string[];
    staticDir: string;
  };
  logLevel: string;
  guard: {
    modelDir: string;
    alertRoomEnv: string | null;
    adminIdsEnv: string[];
  };
}

// TRUST_PROXY: `false` (Standard), `true` = genau ein Reverse-Proxy davor, eine Zahl = so viele Proxys,
// oder eine kommagetrennte Liste vertrauenswürdiger Proxy-Adressen/-Netze.
// Wichtig: niemals allen X-Forwarded-For-Einträgen vertrauen, sonst kann jeder Client seine IP fälschen
// und so die Login-Sperre umgehen.
function envTrustProxy(): false | number | string[] {
  const v = process.env.TRUST_PROXY?.trim().toLowerCase();
  if (!v || ['0', 'false', 'no', 'nein', 'off'].includes(v)) return false;
  if (['1', 'true', 'yes', 'ja', 'on'].includes(v)) return 1;
  if (/^\d+$/.test(v)) return Math.min(Number(v), 10);
  return envList('TRUST_PROXY');
}

function envInt(name: string, fallback: number, min: number, max: number): number {
  const n = Number(process.env[name]?.trim() || fallback);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${name} muss eine ganze Zahl zwischen ${min} und ${max} sein.`);
  return n;
}

const USER_ID = /^@[^\s:]+:\S+$/;

// Liste von Matrix-IDs; Tippfehler sollen beim Start auffallen und nicht erst, wenn niemand gepingt wird.
function envUserIds(name: string): string[] {
  const ids = envList(name);
  for (const id of ids) if (!USER_ID.test(id)) throw new Error(`${name}: „${id}“ ist keine Matrix-ID (Format @name:server.tld).`);
  return ids;
}

function matrixConfig(): AppConfig['matrix'] {
  const accessToken = process.env.MATRIX_ACCESS_TOKEN?.trim() || null;
  const user = process.env.MATRIX_USER?.trim() || null;
  const password = process.env.MATRIX_PASSWORD?.trim() || null;
  if (!accessToken && !(user && password))
    throw new Error('Bitte MATRIX_USER und MATRIX_PASSWORD (oder MATRIX_ACCESS_TOKEN) setzen. Siehe .env.example.');
  const policy = env('MATRIX_INVITES', 'homeserver').toLowerCase();
  if (policy !== 'owners' && policy !== 'homeserver' && policy !== 'all')
    throw new Error('MATRIX_INVITES muss owners, homeserver oder all sein.');
  return {
    homeserverUrl: env('MATRIX_HOMESERVER_URL').replace(/\/+$/, ''),
    user,
    password,
    accessToken,
    e2ee: envBool('MATRIX_E2EE', true),
    invitePolicy: policy,
    autoJoinSpaceRooms: envBool('MATRIX_AUTOJOIN_SPACE_ROOMS', true),
    synapseAdmin: envBool('SYNAPSE_ADMIN', false),
  };
}

export function loadConfig(): AppConfig {
  const sessionSecret = process.env.SESSION_SECRET?.trim() || null;
  if (sessionSecret && sessionSecret.length < 32)
    throw new Error('SESSION_SECRET muss mindestens 32 Zeichen lang sein (oder leer lassen).');

  const dataDir = resolve(env('DATA_DIR', './data'));

  return {
    version: typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : 'dev',
    matrix: matrixConfig(),
    ownerIds: envUserIds('BOT_OWNER_IDS'),
    dataDir,
    web: {
      port: envInt('DASHBOARD_PORT', 3000, 1, 65535),
      host: env('DASHBOARD_HOST', '0.0.0.0'),
      sessionSecret,
      sessionDays: envInt('SESSION_DAYS', 7, 1, 90),
      cookieSecure: envBool('COOKIE_SECURE', false),
      trustProxy: envTrustProxy(),
      staticDir: resolve(env('DASHBOARD_STATIC_DIR', './apps/dashboard/dist')),
    },
    logLevel: env('LOG_LEVEL', 'info'),
    guard: {
      modelDir: resolve(env('GUARD_MODEL_DIR', resolve(dataDir, 'models'))),
      alertRoomEnv: process.env.GUARD_ALERT_ROOM?.trim() || null,
      adminIdsEnv: envUserIds('GUARD_ADMIN_IDS'),
    },
  };
}
