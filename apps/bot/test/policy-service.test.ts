import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import type { Bot } from '../src/core/bot.js';
import type { KvRepo } from '../src/db/repos.js';
import type { MatrixEvent } from '../src/matrix/types.js';
import type { ModerationService } from '../src/modules/moderation.js';
import { PolicyError } from '../src/modules/policy/common.js';
import { PolicyService } from '../src/modules/policy/service.js';

const LIST = '!own-list:home.org';

function memoryKv(): KvRepo {
  const data = new Map<string, unknown>();
  return {
    get: <T>(key: string) => (data.has(key) ? (structuredClone(data.get(key)) as T) : null),
    set: (key: string, value: unknown) => void data.set(key, structuredClone(value)),
    delete: (key: string) => void data.delete(key),
  } as unknown as KvRepo;
}

// Nur was PolicyService für Regeln, Whitelist und die Takedown-Prüfung braucht; kein Netzwerk
function fakeBot(): Bot {
  const kv = memoryKv();
  kv.set('policy.own', LIST);
  return {
    repos: { kv },
    admins: new Set<string>(),
    hiddenRooms: new Set<string>(),
    rooms: { rooms: new Map([[LIST, {}]]), name: (id: string) => id },
    user: { id: '@forseti:home.org' },
    config: { matrix: { synapseAdmin: false }, ownerIds: [] },
    isAdmin: () => false,
    cache: { guilds: new Map(), channelGuild: new Map() },
  } as unknown as Bot;
}

let n = 0;
function addRule(policy: PolicyService, kind: 'user' | 'room' | 'server', entity: string, recommendation: string): void {
  const ev = {
    type: `m.policy.rule.${kind}`,
    state_key: `rule-${++n}`,
    content: { entity, recommendation, reason: 'test' },
    sender: '@mod:home.org',
    origin_server_ts: n,
    event_id: `$${n}`,
  } as MatrixEvent;
  policy.onRoomState(LIST, ev);
}

describe('PolicyService: what wins', () => {
  let policy: PolicyService;
  beforeEach(() => {
    policy = new PolicyService(fakeBot(), {} as ModerationService);
  });

  it('applies ban rules, also with wildcards', () => {
    addRule(policy, 'user', '@*:spam.org', 'm.ban');
    assert.equal(policy.match('user', '@bot1:spam.org')?.recommendation, 'ban');
    assert.equal(policy.match('user', '@anna:home.org'), null);
  });

  it('prefers a takedown over a ban for the same target', () => {
    addRule(policy, 'server', 'evil.org', 'm.ban');
    addRule(policy, 'server', 'evil.org', 'org.matrix.msc4204.takedown');
    assert.equal(policy.match('server', 'evil.org')?.recommendation, 'takedown');
  });

  it('lets an exception (allow) beat a ban', () => {
    addRule(policy, 'user', '@*:spam.org', 'm.ban');
    addRule(policy, 'user', '@friend:spam.org', 'org.matrix.mjolnir.allow');
    assert.equal(policy.match('user', '@friend:spam.org'), null);
    assert.ok(policy.match('user', '@other:spam.org'));
  });

  it('lets the whitelist beat every rule', async () => {
    addRule(policy, 'server', 'evil.org', 'org.matrix.msc4204.takedown');
    await policy.addWhitelist('evil.org', '', '@admin:home.org');
    assert.equal(policy.match('server', 'evil.org'), null);
    assert.equal(policy.allowedBy('server', 'evil.org'), 'whitelist');
  });

  it('refuses a takedown of something on the whitelist', async () => {
    await policy.addWhitelist('@friend:evil.org', 'trusted', '@admin:home.org');
    await assert.rejects(
      policy.takedowns.describe('@friend:evil.org'),
      (err: Error) => err instanceof PolicyError && /whitelist/.test(err.message),
    );
  });

  it('refuses duplicates and finds entries case-insensitively when removing', async () => {
    await policy.addWhitelist('Friends.org', '', '@admin:home.org');
    await assert.rejects(policy.addWhitelist('friends.org', '', '@admin:home.org'), /already on the whitelist/);
    const removed = await policy.removeWhitelist('FRIENDS.ORG');
    assert.equal(removed.entity, 'Friends.org');
    assert.deepEqual(policy.whitelist(), []);
  });
});
