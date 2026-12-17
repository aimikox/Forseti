import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { defaultSettings } from '@forseti/shared';
import type { Bot } from '../src/core/bot.js';
import type { CreateMessageBody } from '../src/matrix/types.js';
import { isNewer, parseVersion, type Release, UpdateChecker } from '../src/modules/updates.js';

const HOUR = 60 * 60_000;
const LOG_ROOM = '!log:home.org';
const release = (version: string): Release => ({ version, name: `Forseti ${version}`, url: `https://example.org/v${version}` });

describe('version compare', () => {
  it('reads tags with and without v', () => {
    assert.deepEqual(parseVersion('v1.3.0'), [1, 3, 0]);
    assert.deepEqual(parseVersion('1.10.2'), [1, 10, 2]);
    assert.equal(parseVersion('dev'), null);
    assert.equal(parseVersion('1.4.0-beta.1'), null);
  });

  it('compares numerically, not as text', () => {
    assert.ok(isNewer('1.10.0', '1.9.9'));
    assert.ok(isNewer('2.0.0', '1.99.99'));
    assert.ok(!isNewer('1.3.0', '1.3.0'));
    assert.ok(!isNewer('1.2.9', '1.3.0'));
    assert.ok(!isNewer('1.4.0', 'dev'));
  });
});

describe('UpdateChecker', () => {
  let general: ReturnType<typeof defaultSettings>['general'];
  let kv: Map<string, unknown>;
  let sent: { room: string; body: CreateMessageBody }[];
  let latest: Release | null | Error;
  let calls: number;
  let version: string;
  let checker: UpdateChecker;

  beforeEach(() => {
    general = { ...defaultSettings().general, logChannelId: LOG_ROOM };
    kv = new Map();
    sent = [];
    latest = release('1.4.0');
    calls = 0;
    version = '1.3.0';
    const bot = {
      config: {
        get version() {
          return version;
        },
      },
      repos: {
        settings: { globals: () => ({ general }) },
        kv: { get: (k: string) => kv.get(k) ?? null, set: (k: string, v: unknown) => void kv.set(k, v) },
      },
      send: async (room: string, body: CreateMessageBody) => {
        sent.push({ room, body });
        return { id: '$sent' };
      },
    } as unknown as Bot;
    checker = new UpdateChecker(bot, async () => {
      calls++;
      if (latest instanceof Error) throw latest;
      return latest;
    });
  });

  it('announces a new version with @room in the log room, once', async () => {
    await checker.onTick(0);
    assert.equal(sent.length, 1);
    assert.equal(sent[0]?.room, LOG_ROOM);
    assert.match(String(sent[0]?.body.content), /^@room .*Forseti 1\.4\.0.*running 1\.3\.0/s);
    assert.deepEqual(sent[0]?.body.allowed_mentions, { parse: ['room'] });

    await checker.onTick(HOUR);
    assert.equal(calls, 2);
    assert.equal(sent.length, 1, 'same version is not announced twice');
  });

  it('checks once an hour, not on every tick', async () => {
    await checker.onTick(0);
    await checker.onTick(10_000);
    await checker.onTick(HOUR - 1);
    assert.equal(calls, 1);
    await checker.onTick(HOUR);
    assert.equal(calls, 2);
  });

  it('announces the next version again', async () => {
    await checker.onTick(0);
    latest = release('1.5.0');
    await checker.onTick(HOUR);
    assert.equal(sent.length, 2);
  });

  it('stays quiet when turned off or without a log room', async () => {
    general.updateNotify = false;
    await checker.onTick(0);
    general.updateNotify = true;
    general.logChannelId = null;
    await checker.onTick(HOUR);
    assert.equal(calls, 0);
    assert.equal(sent.length, 0);
  });

  it('checks right away when it gets turned on', async () => {
    general.updateNotify = false;
    await checker.onTick(0);
    general.updateNotify = true;
    await checker.onTick(10_000);
    assert.equal(sent.length, 1);
  });

  it('says nothing when up to date, on a dev build or when GitHub fails', async () => {
    latest = release('1.3.0');
    await checker.onTick(0);
    latest = new Error('HTTP 503');
    await checker.onTick(HOUR);
    latest = release('1.4.0');
    version = 'dev';
    await checker.onTick(2 * HOUR);
    assert.equal(sent.length, 0);
  });
});
