import { accessSync, constants, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { createLogger } from '../logger.js';
import { migrateToEnglish } from './english.js';
import { migrateToNative } from './native.js';

const log = createLogger('db');

// Migrationen werden der Reihe nach ausgeführt; die erreichte Version steht in PRAGMA user_version.
// Neue Migrationen nur unten anhängen, bestehende nie ändern.
const MIGRATIONS: (string | ((db: DatabaseSync) => void))[] = [
  /* 1 – Grundschema */ `
  CREATE TABLE guild_settings (
    guild_id   TEXT PRIMARY KEY,
    data       TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE levels (
    guild_id   TEXT NOT NULL,
    user_id    TEXT NOT NULL,
    xp         INTEGER NOT NULL DEFAULT 0,
    level      INTEGER NOT NULL DEFAULT 0,
    messages   INTEGER NOT NULL DEFAULT 0,
    last_xp_at INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (guild_id, user_id)
  );
  CREATE INDEX levels_by_xp ON levels (guild_id, xp DESC);

  CREATE TABLE users (
    user_id    TEXT PRIMARY KEY,
    username   TEXT NOT NULL,
    avatar     TEXT,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE infractions (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id     TEXT NOT NULL,
    user_id      TEXT NOT NULL,
    moderator_id TEXT NOT NULL,
    type         TEXT NOT NULL,
    reason       TEXT NOT NULL DEFAULT '',
    created_at   INTEGER NOT NULL,
    active       INTEGER NOT NULL DEFAULT 1
  );
  CREATE INDEX infractions_by_user ON infractions (guild_id, user_id);

  CREATE TABLE tickets (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id   TEXT NOT NULL,
    number     INTEGER NOT NULL,
    channel_id TEXT NOT NULL UNIQUE,
    user_id    TEXT NOT NULL,
    status     TEXT NOT NULL DEFAULT 'open',
    created_at INTEGER NOT NULL,
    closed_at  INTEGER,
    closed_by  TEXT
  );
  CREATE INDEX tickets_by_guild ON tickets (guild_id, status);

  CREATE TABLE starboard (
    guild_id        TEXT NOT NULL,
    message_id      TEXT NOT NULL,
    channel_id      TEXT NOT NULL,
    author_id       TEXT NOT NULL,
    star_message_id TEXT,
    stars           INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (guild_id, message_id)
  );

  CREATE TABLE polls (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id   TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    message_id TEXT,
    question   TEXT NOT NULL,
    options    TEXT NOT NULL,
    created_by TEXT NOT NULL,
    ends_at    INTEGER,
    ended      INTEGER NOT NULL DEFAULT 0,
    results    TEXT,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE giveaways (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id         TEXT NOT NULL,
    channel_id       TEXT NOT NULL,
    message_id       TEXT,
    prize            TEXT NOT NULL,
    description      TEXT NOT NULL DEFAULT '',
    winner_count     INTEGER NOT NULL,
    required_role_id TEXT,
    host_id          TEXT NOT NULL,
    ends_at          INTEGER NOT NULL,
    ended            INTEGER NOT NULL DEFAULT 0,
    winners          TEXT NOT NULL DEFAULT '[]',
    created_at       INTEGER NOT NULL
  );

  CREATE TABLE reminders (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id   TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    user_id    TEXT NOT NULL,
    text       TEXT NOT NULL,
    due_at     INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX reminders_due ON reminders (due_at);

  CREATE TABLE custom_commands (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id   TEXT NOT NULL,
    name       TEXT NOT NULL,
    data       TEXT NOT NULL,
    uses       INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE (guild_id, name)
  );

  CREATE TABLE kv (
    key        TEXT PRIMARY KEY,
    value      TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE sessions (
    id         TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    ip         TEXT
  );
  `,
  /* 2 – Admin-Konto mit 2FA, Statistik */ `
  CREATE TABLE admin_account (
    id             INTEGER PRIMARY KEY CHECK (id = 1),
    username       TEXT NOT NULL,
    password_hash  TEXT NOT NULL,
    totp_secret    TEXT NOT NULL,
    totp_last_step INTEGER NOT NULL DEFAULT 0,
    created_at     INTEGER NOT NULL,
    updated_at     INTEGER NOT NULL
  );

  CREATE TABLE admin_backup_codes (
    code_hash TEXT PRIMARY KEY,
    used_at   INTEGER
  );

  CREATE TABLE daily_stats (
    guild_id     TEXT NOT NULL,
    day          TEXT NOT NULL,
    messages     INTEGER NOT NULL DEFAULT 0,
    joins        INTEGER NOT NULL DEFAULT 0,
    leaves       INTEGER NOT NULL DEFAULT 0,
    member_count INTEGER,
    PRIMARY KEY (guild_id, day)
  );

  -- Alte Sitzungen (Login aus der .env) ungültig machen
  DELETE FROM sessions;
  `,
  /* 3 – Embed-Sender: Vorlagen und gesendete Nachrichten */ `
  CREATE TABLE embed_presets (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id   TEXT NOT NULL,
    name       TEXT NOT NULL,
    data       TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE (guild_id, name)
  );

  CREATE TABLE embed_messages (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id   TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    message_id TEXT NOT NULL UNIQUE,
    data       TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX embed_messages_guild ON embed_messages (guild_id, updated_at);
  `,
  /* 4 – Bild-Scanner: Hash-Blockliste (SHA-256 erkannter Dateien) */ `
  CREATE TABLE guard_hashes (
    hash       TEXT PRIMARY KEY,
    source     TEXT NOT NULL,
    guild_id   TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX guard_hashes_created ON guard_hashes (created_at);
  `,
  /* 5 – Matrix: vom Bot verwaltete Rollen, Stummschaltungen und Banns */ `
  CREATE TABLE roles (
    id         TEXT PRIMARY KEY,
    guild_id   TEXT NOT NULL,
    name       TEXT NOT NULL,
    data       TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE (guild_id, name)
  );

  CREATE TABLE role_members (
    role_id TEXT NOT NULL REFERENCES roles (id) ON DELETE CASCADE,
    user_id TEXT NOT NULL,
    PRIMARY KEY (role_id, user_id)
  );
  CREATE INDEX role_members_user ON role_members (user_id);

  -- until NULL = unbefristet; data = frühere Power-Levels je Raum (nur bei mute)
  CREATE TABLE sanctions (
    guild_id TEXT NOT NULL,
    user_id  TEXT NOT NULL,
    kind     TEXT NOT NULL,
    until    INTEGER,
    data     TEXT NOT NULL DEFAULT '{}',
    PRIMARY KEY (guild_id, user_id, kind)
  );
  CREATE INDEX sanctions_until ON sanctions (until);
  `,
  /* 6 – Inaktivitäts-Tracker: nur der Zeitpunkt der letzten Aktivität, keine Inhalte */ `
  CREATE TABLE member_activity (
    guild_id    TEXT NOT NULL,
    user_id     TEXT NOT NULL,
    last_active INTEGER,
    warned_at   INTEGER,
    checked_at  INTEGER,
    PRIMARY KEY (guild_id, user_id)
  ) WITHOUT ROWID;
  `,
  /* 7 – Rollen und Embeds durch Power-Level, Einladungen und formatierten Text ersetzen */ migrateToNative,
  /* 8 – Mitgelieferte Texte auf Englisch */ migrateToEnglish,
];

export class Database {
  readonly db: DatabaseSync;

  constructor(dataDir: string) {
    mkdirSync(dataDir, { recursive: true });
    const file = join(dataDir, 'bot.sqlite');
    try {
      accessSync(dataDir, constants.R_OK | constants.W_OK | constants.X_OK);
      if (existsSync(file)) accessSync(file, constants.R_OK | constants.W_OK);
    } catch {
      const uid = process.getuid?.();
      throw new Error(
        `Kein Schreibzugriff auf den Datenordner ${dataDir}` +
          (uid !== undefined ? ` (Bot läuft als UID ${uid})` : '') +
          '. Besitzer/Rechte des Ordners prüfen, z. B. auf dem Host: sudo chown -R 1000:1000 <Datenordner>',
      );
    }
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    this.migrate();
    log.info(`Datenbank geöffnet: ${file}`);
  }

  private migrate(): void {
    const row = this.db.prepare('PRAGMA user_version').get() as { user_version: number };
    let version = row.user_version;
    while (version < MIGRATIONS.length) {
      const step = MIGRATIONS[version]!;
      log.info(`Führe Migration ${version + 1} aus …`);
      this.transaction(() => {
        if (typeof step === 'string') this.db.exec(step);
        else step(this.db);
        this.db.exec(`PRAGMA user_version = ${version + 1}`);
      });
      version++;
    }
  }

  transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  get<T>(sql: string, ...params: SQLInputValue[]): T | undefined {
    return this.db.prepare(sql).get(...params) as T | undefined;
  }

  all<T>(sql: string, ...params: SQLInputValue[]): T[] {
    return this.db.prepare(sql).all(...params) as T[];
  }

  run(sql: string, ...params: SQLInputValue[]): { changes: number; lastId: number } {
    const r = this.db.prepare(sql).run(...params);
    return { changes: Number(r.changes), lastId: Number(r.lastInsertRowid) };
  }

  close(): void {
    this.db.close();
  }
}
