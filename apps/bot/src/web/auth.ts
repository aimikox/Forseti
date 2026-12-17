import { createHash, createHmac, randomBytes, randomInt, scrypt, timingSafeEqual } from 'node:crypto';
import QRCode from 'qrcode';
import type { AppConfig } from '../config.js';
import type { Repos } from '../db/repos.js';
import { createLogger } from '../logger.js';
import { HttpError } from './errors.js';
import { generateBackupCodes, generateTotpSecret, hashBackupCode, otpauthUrl, verifyTotp } from './totp.js';

const log = createLogger('auth');

export const SESSION_COOKIE = 'fb_session';
export const PENDING_COOKIE = 'fb_pending';

const MAX_FAILURES = 5;
const LOCK_MS = 15 * 60_000;
const PENDING_TTL = 5 * 60_000;
const PENDING_MAX_ATTEMPTS = 5;
const SETUP_TTL = 15 * 60_000;
// Falsche 2FA-Codes über alle IPs hinweg: schützt den Code-Raum, falls jemand das Passwort kennt.
const GLOBAL_2FA_FAILURES = 20;
const ISSUER = 'Forseti';

// Schlüssel für die Fehlversuch-Sperre: IPv4 einzeln, IPv6 pro /64-Netz
// (ein einzelner Anschluss bekommt meist ein ganzes /64 und könnte sonst beliebig viele Adressen nutzen).
export function lockKey(ip: string): string {
  const v4 = /^(?:::ffff:)?(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip);
  if (v4) return v4[1]!;
  if (!ip.includes(':')) return ip;
  const [head = '', tail = ''] = ip.toLowerCase().split('%')[0]!.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = ip.includes('::') ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right] : left;
  return `${groups
    .slice(0, 4)
    .map((g) => g.replace(/^0+(?=.)/, ''))
    .join(':')}::/64`;
}

// scrypt: N=2^15, r=8, p=1 (~32 MiB), Parameter stehen im Hash, damit sie später erhöht werden können
const SCRYPT = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export const USERNAME_RE = /^[a-zA-Z0-9._-]{3,32}$/;
export const PASSWORD_MIN = 12;
export const PASSWORD_MAX = 256;

interface Pending {
  kind: 'login' | 'setup';
  expires: number;
  attempts: number;
  username?: string;
  passwordHash?: string;
  secret?: string;
}

export interface TotpEnrollment {
  secret: string;
  otpauthUrl: string;
  qrSvg: string;
}

export class AuthService {
  private readonly failures = new Map<string, { count: number; until: number }>();
  private secondFactorFailures: number[] = [];
  private readonly pending = new Map<string, Pending>();
  private readonly totpChange = new Map<string, { secret: string; expires: number }>();
  private readonly sessionSecret: string;
  private setupCode: string | null = null;

  constructor(
    private readonly cfg: AppConfig['web'],
    private readonly repos: Repos,
  ) {
    this.sessionSecret = cfg.sessionSecret ?? this.loadOrCreateSecret();
    setInterval(() => this.cleanup(), 60_000).unref();
  }

  private loadOrCreateSecret(): string {
    let secret = this.repos.kv.get<string>('session_secret');
    if (!secret || secret.length < 32) {
      secret = randomBytes(32).toString('hex');
      this.repos.kv.set('session_secret', secret);
    }
    return secret;
  }

  private hashId(id: string): string {
    return createHmac('sha256', this.sessionSecret).update(id).digest('hex');
  }

  private cleanup(): void {
    const t = Date.now();
    for (const [k, p] of this.pending) if (p.expires < t) this.pending.delete(k);
    for (const [k, p] of this.totpChange) if (p.expires < t) this.totpChange.delete(k);
    for (const [k, f] of this.failures) if (f.until < t) this.failures.delete(k);
    this.repos.sessions.purgeExpired();
  }

  // Sperre bei Fehlversuchen

  lockedFor(ip: string): number {
    const f = this.failures.get(lockKey(ip));
    if (f && f.count >= MAX_FAILURES && f.until > Date.now()) return f.until - Date.now();
    return 0;
  }

  private assertNotLocked(ip: string): void {
    const ms = this.lockedFor(ip);
    if (ms) throw new HttpError(429, `Too many failed attempts. Please wait ${Math.ceil(ms / 60_000)} minute(s).`);
  }

  private clearFailures(ip: string): void {
    this.failures.delete(lockKey(ip));
  }

  private assertSecondFactorOpen(): void {
    const since = Date.now() - LOCK_MS;
    this.secondFactorFailures = this.secondFactorFailures.filter((t) => t > since);
    if (this.secondFactorFailures.length >= GLOBAL_2FA_FAILURES) {
      throw new HttpError(429, 'Too many wrong codes. Two-factor sign-in is locked for 15 minutes.');
    }
  }

  private async fail(ip: string, message: string, status = 401): Promise<never> {
    const key = lockKey(ip);
    const f = this.failures.get(key);
    const fresh = !f || f.until < Date.now();
    this.failures.set(key, { count: fresh ? 1 : f.count + 1, until: Date.now() + LOCK_MS });
    log.warn(`Fehlgeschlagene Anmeldung von ${ip}: ${message}`);
    await new Promise((r) => setTimeout(r, 400 + randomInt(300)));
    throw new HttpError(status, message);
  }

  // Ersteinrichtung

  needsSetup(): boolean {
    return !this.repos.admin.exists();
  }

  announceSetupCode(): void {
    if (!this.needsSetup()) return;
    if (!this.setupCode) {
      const a = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
      let c = '';
      for (let i = 0; i < 12; i++) c += a[randomInt(a.length)];
      this.setupCode = `${c.slice(0, 4)}-${c.slice(4, 8)}-${c.slice(8)}`;
    }
    log.warn('──────────────────────────────────────────────────────────');
    log.warn('  Noch kein Admin-Konto. Öffne das Dashboard und richte es ein.');
    log.warn(`  Einrichtungscode: ${this.setupCode}`);
    log.warn('──────────────────────────────────────────────────────────');
  }

  async startSetup(ip: string, setupCode: string, username: string, password: string): Promise<{ token: string } & TotpEnrollment> {
    this.assertNotLocked(ip);
    if (!this.needsSetup()) throw new HttpError(409, 'The admin account has already been set up.');
    if (!this.setupCode) this.announceSetupCode();
    if (!safeEqual(setupCode.trim().toUpperCase(), this.setupCode!)) {
      await this.fail(ip, 'Wrong setup code. You can find it in the container log (docker compose logs bot).');
    }
    validateCredentials(username, password);
    const secret = generateTotpSecret();
    const token = randomBytes(32).toString('base64url');
    this.pending.set(this.hashId(token), {
      kind: 'setup',
      expires: Date.now() + SETUP_TTL,
      attempts: 0,
      username: username.trim(),
      passwordHash: await hashPassword(password),
      secret,
    });
    return { token, ...(await enrollment(secret, username.trim())) };
  }

  async finishSetup(ip: string, token: string | undefined, code: string): Promise<string[]> {
    this.assertNotLocked(ip);
    const p = this.takePending(token, 'setup');
    if (!p) throw new HttpError(400, 'The setup has expired. Please start again.');
    const step = verifyTotp(p.secret!, code);
    if (step === null) {
      p.attempts++;
      await this.fail(ip, "The code from the authenticator app is wrong. Also check your device's clock.", 400);
    }
    if (!this.needsSetup()) throw new HttpError(409, 'The admin account has already been set up.');
    const backupCodes = generateBackupCodes();
    this.repos.admin.create(p.username!, p.passwordHash!, p.secret!, step!, backupCodes.map(hashBackupCode));
    this.pending.delete(this.hashId(token!));
    this.clearFailures(ip);
    this.setupCode = null;
    log.info(`Admin-Konto „${p.username}“ eingerichtet (von ${ip}).`);
    return backupCodes;
  }

  // Anmeldung

  async login(ip: string, username: string, password: string): Promise<string> {
    this.assertNotLocked(ip);
    const admin = this.repos.admin.get();
    if (!admin) throw new HttpError(409, 'There is no admin account yet. Please set one up first.');
    const userOk = safeEqual(username.trim().toLowerCase(), admin.username.toLowerCase());
    // Passwort immer prüfen, damit die Antwortzeit nicht verrät, ob der Name stimmt
    const passOk = await verifyPassword(password, admin.password_hash);
    if (!userOk || !passOk) await this.fail(ip, 'Wrong username or password.');
    const token = randomBytes(32).toString('base64url');
    this.pending.set(this.hashId(token), { kind: 'login', expires: Date.now() + PENDING_TTL, attempts: 0 });
    return token;
  }

  async secondFactor(ip: string, token: string | undefined, code: string): Promise<{ usedBackupCode: boolean }> {
    this.assertNotLocked(ip);
    this.assertSecondFactorOpen();
    const p = this.takePending(token, 'login');
    if (!p) throw new HttpError(401, 'The sign-in has expired. Please enter your password again.');
    const result = this.checkSecondFactor(code);
    if (!result) {
      p.attempts++;
      this.secondFactorFailures.push(Date.now());
      if (this.secondFactorFailures.length === GLOBAL_2FA_FAILURES) {
        log.warn('Viele falsche 2FA-Codes, möglicherweise kennt jemand dein Passwort. Bitte ändere es.');
      }
      await this.fail(ip, 'Invalid code.');
    }
    this.pending.delete(this.hashId(token!));
    this.clearFailures(ip);
    return { usedBackupCode: result === 'backup' };
  }

  private checkSecondFactor(code: string): 'totp' | 'backup' | null {
    const admin = this.repos.admin.get();
    if (!admin) return null;
    const trimmed = code.trim();
    if (/^\d{3}\s?\d{3}$/.test(trimmed)) {
      const step = verifyTotp(admin.totp_secret, trimmed, admin.totp_last_step);
      return step !== null && this.repos.admin.consumeTotpStep(step) ? 'totp' : null;
    }
    if (trimmed.length >= 10 && trimmed.length <= 20) {
      return this.repos.admin.consumeBackupCode(hashBackupCode(trimmed)) ? 'backup' : null;
    }
    return null;
  }

  private takePending(token: string | undefined, kind: Pending['kind']): Pending | null {
    if (!token || token.length > 100) return null;
    const key = this.hashId(token);
    const p = this.pending.get(key);
    if (!p || p.kind !== kind || p.expires < Date.now() || p.attempts >= PENDING_MAX_ATTEMPTS) {
      this.pending.delete(key);
      return null;
    }
    return p;
  }

  // Sitzungen

  createSession(ip: string): { id: string; maxAgeSeconds: number } {
    const id = randomBytes(32).toString('base64url');
    const ttl = this.cfg.sessionDays * 86_400_000;
    this.repos.sessions.create(this.hashId(id), ttl, ip);
    return { id, maxAgeSeconds: Math.floor(ttl / 1000) };
  }

  validSession(id: string | undefined): boolean {
    if (!id || id.length > 100) return false;
    return this.repos.sessions.valid(this.hashId(id));
  }

  destroySession(id: string | undefined): void {
    if (id) this.repos.sessions.delete(this.hashId(id));
  }

  account(): { username: string; backupCodesLeft: number; activeSessions: number; createdAt: number } | null {
    const a = this.repos.admin.get();
    if (!a) return null;
    return {
      username: a.username,
      backupCodesLeft: this.repos.admin.backupCodesLeft(),
      activeSessions: this.repos.sessions.count(),
      createdAt: a.created_at,
    };
  }

  // Konto ändern (nur angemeldet)

  async changePassword(ip: string, current: string, next: string, code: string): Promise<void> {
    this.assertNotLocked(ip);
    const admin = this.repos.admin.get()!;
    if (!(await verifyPassword(current, admin.password_hash))) await this.fail(ip, 'Current password is wrong.', 400);
    if (!this.checkSecondFactor(code)) await this.fail(ip, 'Invalid 2FA code.', 400);
    validateCredentials(admin.username, next);
    this.repos.admin.setPassword(await hashPassword(next));
    this.repos.sessions.deleteAll();
    log.info(`Admin-Passwort geändert (von ${ip}).`);
  }

  async regenerateBackupCodes(ip: string, code: string): Promise<string[]> {
    this.assertNotLocked(ip);
    if (!this.checkSecondFactor(code)) await this.fail(ip, 'Invalid 2FA code.', 400);
    const codes = generateBackupCodes();
    this.repos.db.transaction(() => this.repos.admin.replaceBackupCodes(codes.map(hashBackupCode)));
    log.info(`Backup-Codes neu erzeugt (von ${ip}).`);
    return codes;
  }

  // Neue Authenticator-App: erst mit Passwort + altem Code bestätigen, dann mit neuem Code abschließen.
  async startTotpChange(ip: string, sessionId: string, password: string, code: string): Promise<TotpEnrollment> {
    this.assertNotLocked(ip);
    const admin = this.repos.admin.get()!;
    if (!(await verifyPassword(password, admin.password_hash))) await this.fail(ip, 'Wrong password.', 400);
    if (!this.checkSecondFactor(code)) await this.fail(ip, 'Invalid 2FA code.', 400);
    const secret = generateTotpSecret();
    this.totpChange.set(this.hashId(sessionId), { secret, expires: Date.now() + SETUP_TTL });
    return enrollment(secret, admin.username);
  }

  async finishTotpChange(ip: string, sessionId: string, code: string): Promise<void> {
    this.assertNotLocked(ip);
    const key = this.hashId(sessionId);
    const p = this.totpChange.get(key);
    if (!p || p.expires < Date.now()) throw new HttpError(400, 'Expired. Please start again.');
    const step = verifyTotp(p.secret, code);
    if (step === null) await this.fail(ip, 'The code from the new app is wrong.', 400);
    this.repos.admin.setTotp(p.secret, step!);
    this.totpChange.delete(key);
    log.info(`2FA-Gerät geändert (von ${ip}).`);
  }
}

// Hilfsfunktionen

function validateCredentials(username: string, password: string): void {
  if (!USERNAME_RE.test(username.trim())) {
    throw new HttpError(400, 'Username: 3–32 characters, only letters, numbers, dot, underscore and hyphen.');
  }
  if (password.length < PASSWORD_MIN) throw new HttpError(400, `The password must be at least ${PASSWORD_MIN} characters long.`);
  if (password.length > PASSWORD_MAX) throw new HttpError(400, 'The password is too long.');
  if (password.toLowerCase().includes(username.trim().toLowerCase())) {
    throw new HttpError(400, 'The password must not contain the username.');
  }
  if (new Set(password).size < 5) throw new HttpError(400, 'The password is too simple.');
}

async function enrollment(secret: string, account: string): Promise<TotpEnrollment> {
  const url = otpauthUrl(secret, account, ISSUER);
  const qrSvg = await QRCode.toString(url, {
    type: 'svg',
    margin: 1,
    errorCorrectionLevel: 'M',
    color: { dark: '#000000', light: '#ffffff' },
  });
  return { secret, otpauthUrl: url, qrSvg };
}

function scryptAsync(
  password: string,
  salt: Buffer,
  len: number,
  opts: { N: number; r: number; p: number; maxmem: number },
): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    scrypt(password.normalize('NFKC'), salt, len, opts, (err, key) => (err ? reject(err) : resolve(key))),
  );
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scryptAsync(password, salt, 64, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  if (password.length > PASSWORD_MAX) return false;
  const parts = stored.split('$');
  if (parts[0] !== 'scrypt' || parts.length !== 6) return false;
  const [, n, r, p, saltB64, hashB64] = parts as [string, string, string, string, string, string];
  const expected = Buffer.from(hashB64, 'base64');
  const actual = await scryptAsync(password, Buffer.from(saltB64, 'base64'), expected.length, {
    N: Number(n),
    r: Number(r),
    p: Number(p),
    maxmem: SCRYPT.maxmem,
  });
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function safeEqual(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a).digest();
  const hb = createHash('sha256').update(b).digest();
  return timingSafeEqual(ha, hb);
}
