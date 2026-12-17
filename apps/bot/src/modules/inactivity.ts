import type { GuildSettings, InactiveMember, InactivityLastRun, InactivityStatus } from '@forseti/shared';
import type { Bot } from '../core/bot.js';
import { formatDuration, fullTimestamp } from '../core/duration.js';
import { COLORS, mention, renderTemplate, truncate } from '../core/format.js';
import type { BotModule } from '../core/types.js';
import type { ActivityRow } from '../db/repos.js';
import { createLogger } from '../logger.js';
import { localpart } from '../matrix/rest.js';
import type { MatrixId } from '../matrix/types.js';
import type { ModerationService } from './moderation.js';
import { userVars } from './welcome.js';

const log = createLogger('inactivity');

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const RUN_EVERY = HOUR;
const MAX_ACTIONS = 30;
const DM_ATTEMPTS = 3;
const SNAPSHOT_TTL = 60_000;
const MAX_LIST = 500;
const PARALLEL = 4;

type Config = GuildSettings['inactivity'];

interface Member {
  userId: MatrixId;
  name: string;
  avatar: string | null;
  since: number;
}

interface Snapshot {
  at: number;
  members: Member[];
}

interface Job {
  act: boolean;
  checked: number;
  total: number;
}

type Step = 'active' | 'warn' | 'waiting' | 'kick';

interface Verdict {
  step: Step;
  since: number;
  warnedAt: number | null;
  kickAt: number;
}

export function judge(
  cfg: Config,
  memberSince: number,
  row: Pick<ActivityRow, 'last_active' | 'warned_at'> | undefined,
  now: number,
): Verdict {
  const since = Math.max(memberSince, row?.last_active ?? 0);
  const limit = cfg.days * DAY;
  if (!cfg.warn) return { step: now >= since + limit ? 'kick' : 'active', since, warnedAt: null, kickAt: since + limit };
  const lead = Math.min(cfg.warnDays, cfg.days - 1) * DAY;
  const warnedAt = row?.warned_at && row.warned_at > since ? row.warned_at : null;
  const kickAt = Math.max(since + limit, (warnedAt ?? now) + lead);
  if (now < since + limit - lead) return { step: 'active', since, warnedAt, kickAt };
  if (!warnedAt) return { step: 'warn', since, warnedAt, kickAt };
  return { step: now >= kickAt ? 'kick' : 'waiting', since, warnedAt, kickAt };
}

export function userPattern(pattern: string): RegExp {
  return new RegExp(
    `^${pattern
      .split(/\*+/)
      .map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('.*')}$`,
    'i',
  );
}

const daysText = (ms: number): string => {
  const n = Math.floor(ms / DAY);
  return n === 1 ? '1 day' : `${n} days`;
};

// Inaktivitäts-Tracker: Wer zu lange weder schreibt noch Medien schickt noch reagiert, wird verwarnt und dann gekickt.
//
// Der laufende Betrieb merkt sich nur den Zeitpunkt der letzten Aktivität. Weil der Bot zwischendurch aus gewesen
// sein kann oder erst später dazukam, wird vor jeder Warnung und jedem Kick zusätzlich der Raumverlauf befragt.
export class InactivityService {
  private readonly jobs = new Map<string, Job>();
  private readonly snapshots = new Map<string, Snapshot>();
  private readonly loading = new Map<string, Promise<Snapshot>>();
  private readonly backoff = new Map<string, number>();
  private readonly dmFailures = new Map<string, number>();
  private stopped = false;

  constructor(
    private readonly bot: Bot,
    private readonly moderation: ModerationService,
  ) {}

  stop(): void {
    this.stopped = true;
  }

  private kvKey(guildId: string, what: 'last' | 'auto'): string {
    return `inactivity.${what}:${guildId}`;
  }

  // Mitglieder

  refresh(guildId: string): void {
    this.snapshots.delete(guildId);
  }

  private snapshot(guildId: string, maxAge = 0): Promise<Snapshot> {
    const cached = this.snapshots.get(guildId);
    const age = cached ? Date.now() - cached.at : -1;
    if (cached && age >= 0 && age < maxAge) return Promise.resolve(cached);
    let pending = this.loading.get(guildId);
    if (!pending) {
      pending = this.loadMembers(guildId).finally(() => this.loading.delete(guildId));
      this.loading.set(guildId, pending);
    }
    return pending;
  }

  // Alle, die im Space oder in einem seiner Räume sind. Schlägt ein Raum fehl, gibt es kein Ergebnis, lieber später als falsch.
  private async loadMembers(guildId: string): Promise<Snapshot> {
    const me = this.bot.user?.id;
    const found = new Map<MatrixId, Member>();
    const queue = this.bot.cache.roomsOf(guildId);
    await Promise.all(
      Array.from({ length: PARALLEL }, async () => {
        for (let room = queue.shift(); room; room = queue.shift()) {
          const list = await this.bot.rest.joinedMembers(room);
          const state = this.bot.rooms.rooms.get(room);
          const ownJoin = list.find((m) => m.userId === me)?.ts ?? 0;
          // Verlauf erst ab dem eigenen Beitritt lesbar: Was davor war, darf nicht als „inaktiv“ zählen
          const blind =
            !!state &&
            !state.isSpace &&
            ['joined', 'invited'].includes(state.historyVisibility) &&
            (state.createdAt ?? 0) < ownJoin - 60_000;
          for (const m of list) {
            if (m.userId === me) continue;
            const since = Math.max(m.ts, blind ? ownJoin : 0);
            const known = found.get(m.userId);
            if (known) {
              known.since = Math.max(known.since, since);
              known.avatar ??= m.avatar;
            } else found.set(m.userId, { userId: m.userId, name: m.name ?? localpart(m.userId), avatar: m.avatar, since });
          }
        }
      }),
    );
    const snapshot = { at: Date.now(), members: [...found.values()] };
    this.snapshots.set(guildId, snapshot);
    return snapshot;
  }

  // Prüft für viele Mitglieder nacheinander, wer nie entfernt wird.
  private exemptCheck(guildId: string): (userId: MatrixId) => boolean {
    const cfg = this.bot.settings(guildId).inactivity;
    const patterns = cfg.exemptUserIds.map(userPattern);
    const staff = new Set(this.bot.cache.roomsOf(guildId).flatMap((room) => this.bot.rooms.usersWithPower(room, 50)));
    return (userId) => staff.has(userId) || patterns.some((p) => p.test(userId)) || this.bot.isMod(guildId, userId);
  }

  private missingRooms(guildId: string): MatrixId[] {
    const missing = new Set<MatrixId>();
    for (const id of this.bot.cache.roomsOf(guildId)) {
      const room = this.bot.rooms.rooms.get(id);
      if (room?.isSpace) for (const child of room.children.keys()) if (!this.bot.rooms.rooms.has(child)) missing.add(child);
    }
    return [...missing];
  }

  // Prüfung

  private async verify(guildId: string, userId: MatrixId, cutoff: number): Promise<void> {
    let last = 0;
    for (const room of this.bot.cache.roomsOf(guildId)) {
      if (this.bot.rooms.rooms.get(room)?.isSpace) continue;
      last = Math.max(last, (await this.bot.rest.lastActivity(room, userId)) ?? 0);
      if (last > cutoff) break;
    }
    this.bot.repos.activity.verified(guildId, userId, last ? Math.min(last, Date.now()) : null);
  }

  // Startet einen Lauf im Hintergrund. false = es läuft schon einer.
  start(guildId: string, act: boolean): boolean {
    if (this.jobs.has(guildId) || this.stopped) return false;
    const job: Job = { act, checked: 0, total: 0 };
    this.jobs.set(guildId, job);
    void this.run(guildId, job)
      .catch((err): InactivityLastRun => {
        log.warn(`Prüfung in ${this.bot.rooms.name(guildId)} abgebrochen:`, (err as Error).message);
        return { at: Date.now(), act, checked: job.checked, warned: 0, kicked: 0, error: (err as Error).message };
      })
      .then((result) => {
        if (!this.stopped) this.bot.repos.kv.set(this.kvKey(guildId, 'last'), result);
      })
      .finally(() => this.jobs.delete(guildId));
    return true;
  }

  private async run(guildId: string, job: Job): Promise<InactivityLastRun> {
    const { members } = await this.snapshot(guildId);
    const repo = this.bot.repos.activity;
    if (job.act) repo.prune(guildId, new Set(members.map((m) => m.userId)));
    const rows = repo.forGuild(guildId);
    const exempt = this.exemptCheck(guildId);
    const now = Date.now();
    const cfg = this.bot.settings(guildId).inactivity;
    const due = members
      .filter((m) => !exempt(m.userId))
      .map((m) => ({ m, verdict: judge(cfg, m.since, rows.get(m.userId), now) }))
      .filter(({ verdict }) => (job.act ? verdict.step === 'warn' || verdict.step === 'kick' : verdict.step !== 'active'))
      .sort((a, b) => a.verdict.since - b.verdict.since);
    job.total = due.length;

    const warned: MatrixId[] = [];
    const unreachable: MatrixId[] = [];
    let kicked = 0;
    let failures = 0;
    let firstError: string | undefined;
    for (const { m } of due) {
      if (this.stopped || !this.bot.cache.guilds.has(guildId)) break;
      if (warned.length + unreachable.length + kicked >= MAX_ACTIONS) break;
      const key = `${guildId}|${m.userId}`;
      if (job.act && (this.backoff.get(key) ?? 0) > Date.now()) {
        job.checked++;
        continue;
      }
      const current = this.bot.settings(guildId).inactivity;
      if (job.act && !current.enabled) break;
      const cutoff = Date.now() - (current.days - (current.warn ? Math.min(current.warnDays, current.days - 1) : 0)) * DAY;
      try {
        await this.verify(guildId, m.userId, cutoff);
      } catch (err) {
        failures++;
        firstError ??= (err as Error).message;
        log.warn(`Verlauf von ${m.userId} nicht vollständig lesbar, wird übersprungen:`, (err as Error).message);
        if (failures >= 5) break;
        continue;
      }
      job.checked++;
      if (!job.act || this.exemptCheck(guildId)(m.userId)) continue;

      const verdict = judge(current, m.since, repo.get(guildId, m.userId), Date.now());
      if (verdict.step === 'warn') {
        const reached = await this.warn(guildId, m, current, verdict);
        if (reached === 'retry') this.backoff.set(key, Date.now() + RUN_EVERY / 2);
        else (reached === 'sent' ? warned : unreachable).push(m.userId);
      } else if (verdict.step === 'kick') {
        const idle = daysText(Date.now() - verdict.since);
        const res = await this.moderation.punish({
          guildId,
          userId: m.userId,
          moderatorId: this.bot.user?.id ?? '0',
          action: 'kick',
          reason: `Inactive for ${idle} (allowed: ${current.days})`,
        });
        this.backoff.set(key, Date.now() + DAY);
        if (res.ok) kicked++;
        else firstError ??= res.error;
      }
    }
    for (const [key, until] of this.backoff) if (until <= Date.now()) this.backoff.delete(key);
    if (kicked) this.refresh(guildId);
    if (warned.length || unreachable.length) await this.logWarnings(guildId, warned, unreachable);
    if (warned.length || unreachable.length || kicked) {
      log.info(`${this.bot.rooms.name(guildId)}: ${warned.length + unreachable.length} Inaktive vorgewarnt, ${kicked}.`);
    }
    return {
      at: Date.now(),
      act: job.act,
      checked: job.checked,
      warned: warned.length + unreachable.length,
      kicked,
      ...(firstError ? { error: firstError } : {}),
    };
  }

  private async warn(guildId: string, m: Member, cfg: Config, verdict: Verdict): Promise<'sent' | 'unreachable' | 'retry'> {
    const now = Date.now();
    const text = renderTemplate(cfg.warnMessage, {
      ...userVars(this.bot, guildId, { id: m.userId, username: localpart(m.userId), global_name: m.name, avatar: m.avatar }),
      days: cfg.days,
      idle: Math.floor((now - verdict.since) / DAY),
      left: formatDuration(verdict.kickAt - now),
      deadline: fullTimestamp(verdict.kickAt),
    }).trim();
    const key = `${guildId}|${m.userId}`;
    const ok = !!text && (await this.bot.sendDm(m.userId, { boxes: [{ description: truncate(text, 4096), color: COLORS.warning }] }));
    if (!ok && text) {
      // Kann an einem Limit des Homeservers liegen, erst nach mehreren Versuchen gilt das Konto als nicht erreichbar
      const tries = (this.dmFailures.get(key) ?? 0) + 1;
      if (tries < DM_ATTEMPTS) {
        this.dmFailures.set(key, tries);
        return 'retry';
      }
    }
    this.dmFailures.delete(key);
    this.bot.repos.activity.setWarned(guildId, m.userId, now);
    return ok ? 'sent' : 'unreachable';
  }

  private async logWarnings(guildId: string, warned: MatrixId[], unreachable: MatrixId[]): Promise<void> {
    const list = (ids: MatrixId[]) => truncate(ids.map((id) => `${mention.user(id)} (${id})`).join('\n'), 1024);
    const cfg = this.bot.settings(guildId).inactivity;
    await this.bot.log(guildId, {
      title: 'Inactive members warned',
      description: `Without a message or reaction they will be kicked in ${cfg.warnDays === 1 ? '1 day' : `${cfg.warnDays} days`}.`,
      color: COLORS.warning,
      fields: [
        ...(warned.length ? [{ name: 'Via DM', value: list(warned) }] : []),
        ...(unreachable.length ? [{ name: '⚠️ Not reachable via DM', value: list(unreachable) }] : []),
      ],
    });
  }

  // Betrieb & Dashboard

  tick(now: number): void {
    for (const guildId of this.bot.cache.guilds.keys()) {
      if (!this.bot.settings(guildId).inactivity.enabled) continue;
      const last = this.bot.repos.kv.get<number>(this.kvKey(guildId, 'auto')) ?? 0;
      if (now - last < RUN_EVERY && last <= now) continue;
      if (this.start(guildId, true)) this.bot.repos.kv.set(this.kvKey(guildId, 'auto'), now);
    }
  }

  async status(guildId: string): Promise<InactivityStatus> {
    const { members } = await this.snapshot(guildId, SNAPSHOT_TTL);
    const cfg = this.bot.settings(guildId).inactivity;
    const exempt = this.exemptCheck(guildId);
    const rows = this.bot.repos.activity.forGuild(guildId);
    const now = Date.now();
    const items: InactiveMember[] = [];
    let exempted = 0;
    for (const m of members) {
      if (exempt(m.userId)) {
        exempted++;
        continue;
      }
      const row = rows.get(m.userId);
      const v = judge(cfg, m.since, row, now);
      if (v.step === 'active') continue;
      items.push({
        userId: m.userId,
        username: m.name,
        avatarUrl: this.bot.cdn.web(m.avatar),
        since: v.since,
        lastActive: row?.last_active && row.last_active >= v.since ? row.last_active : null,
        checked: !!row?.checked_at,
        warnedAt: v.warnedAt,
        kickAt: v.kickAt,
      });
    }
    items.sort((a, b) => a.since - b.since);
    const job = this.jobs.get(guildId);
    return {
      members: members.length,
      exempt: exempted,
      inactive: items.length,
      items: items.slice(0, MAX_LIST),
      missingRooms: this.missingRooms(guildId).length,
      running: job ? { checked: job.checked, total: job.total } : null,
      lastRun: this.bot.repos.kv.get<InactivityLastRun>(this.kvKey(guildId, 'last')),
    };
  }
}

export function createInactivityModule(bot: Bot, service: InactivityService): BotModule {
  return {
    name: 'inactivity',
    onActivity(guildId, userId, at) {
      bot.repos.activity.touch(guildId, userId, at);
    },
    async onMemberAdd(e) {
      service.refresh(e.guild_id);
    },
    async onMemberRemove(e) {
      service.refresh(e.guild_id);
      bot.repos.activity.delete(e.guild_id, e.user.id);
    },
    async onTick(now) {
      service.tick(now);
    },
  };
}
