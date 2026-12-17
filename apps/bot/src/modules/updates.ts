import type { Bot } from '../core/bot.js';
import type { BotModule } from '../core/types.js';
import { createLogger } from '../logger.js';

const log = createLogger('updates');

export const UPDATE_REPO = 'aimikox/Forseti';
const CHECK_MS = 60 * 60_000;
// Die zuletzt gemeldete Version, damit jede Version nur einmal gemeldet wird, auch über Neustarts
const KV_NOTIFIED = 'updates.notified';

export interface Release {
  version: string;
  name: string;
  url: string;
}

type Version = [number, number, number];

// "v1.3.0" oder "1.3.0"; alles andere (Vorabversionen, "dev") wird nicht verglichen
export function parseVersion(tag: string): Version | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(tag.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

export function isNewer(candidate: string, current: string): boolean {
  const a = parseVersion(candidate);
  const b = parseVersion(current);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i]! > b[i]!;
  }
  return false;
}

// Neuestes veröffentlichtes Release (ohne Entwürfe und Vorabversionen), null wenn es keins gibt
export async function fetchLatestRelease(userAgent: string): Promise<Release | null> {
  const res = await fetch(`https://api.github.com/repos/${UPDATE_REPO}/releases/latest`, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': userAgent, 'X-GitHub-Api-Version': '2022-11-28' },
    signal: AbortSignal.timeout(15_000),
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`GitHub answered with HTTP ${res.status}`);
  const body = (await res.json()) as { tag_name?: unknown; name?: unknown; html_url?: unknown };
  if (typeof body.tag_name !== 'string' || !parseVersion(body.tag_name)) return null;
  return {
    version: body.tag_name.replace(/^v/, ''),
    name: typeof body.name === 'string' && body.name ? body.name : `Forseti ${body.tag_name}`,
    url: typeof body.html_url === 'string' ? body.html_url : `https://github.com/${UPDATE_REPO}/releases`,
  };
}

export function updateMessage(release: Release, current: string): string {
  return `@room 🆕 **${release.name}** is available. This bot is running ${current}.\nWhat's new and how to update: ${release.url}`;
}

export class UpdateChecker {
  private nextCheck = 0;
  private wasEnabled = false;

  constructor(
    private readonly bot: Bot,
    private readonly latest: () => Promise<Release | null> = () => fetchLatestRelease(`forseti/${bot.config.version}`),
  ) {}

  async onTick(now: number): Promise<void> {
    const { updateNotify, logChannelId } = this.bot.repos.settings.globals().general;
    const enabled = updateNotify && logChannelId !== null;
    // Gerade eingeschaltet: gleich prüfen, nicht erst zur nächsten vollen Stunde
    const justEnabled = enabled && !this.wasEnabled;
    this.wasEnabled = enabled;
    if (!enabled || !logChannelId || (!justEnabled && now < this.nextCheck)) return;
    this.nextCheck = now + CHECK_MS;

    const current = this.bot.config.version;
    if (!parseVersion(current)) return;
    let release: Release | null;
    try {
      release = await this.latest();
    } catch (err) {
      log.debug('Update-Prüfung fehlgeschlagen:', (err as Error).message);
      return;
    }
    if (!release || !isNewer(release.version, current)) return;
    if (this.bot.repos.kv.get<string>(KV_NOTIFIED) === release.version) return;

    const sent = await this.bot.send(logChannelId, { content: updateMessage(release, current), allowed_mentions: { parse: ['room'] } });
    if (!sent) return;
    this.bot.repos.kv.set(KV_NOTIFIED, release.version);
    log.info(`Neue Version ${release.version} im Log-Raum gemeldet (läuft: ${current}).`);
  }
}

export function createUpdatesModule(bot: Bot): BotModule {
  const checker = new UpdateChecker(bot);
  return {
    name: 'updates',
    onTick: (now) => checker.onTick(now),
  };
}
