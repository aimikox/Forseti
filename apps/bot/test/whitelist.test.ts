import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { WhitelistEntry } from '@forseti/shared';
import type { KvRepo } from '../src/db/repos.js';
import { entryCovers, MAX_WHITELIST, WhitelistStore } from '../src/modules/policy/whitelist.js';

function memoryKv(): KvRepo {
  const data = new Map<string, unknown>();
  return {
    get: <T>(key: string) => (data.has(key) ? (structuredClone(data.get(key)) as T) : null),
    set: (key: string, value: unknown) => void data.set(key, structuredClone(value)),
    delete: (key: string) => void data.delete(key),
  } as unknown as KvRepo;
}

const entry = (kind: WhitelistEntry['kind'], entity: string): WhitelistEntry => ({
  kind,
  entity,
  name: null,
  note: '',
  by: '@admin:home.org',
  at: 0,
});

describe('WhitelistStore', () => {
  it('matches rooms exactly', () => {
    const store = new WhitelistStore(memoryKv());
    store.save([entry('room', '!keep:evil.org')]);
    assert.ok(store.covers('room', '!keep:evil.org'));
    assert.ok(!store.covers('room', '!other:evil.org'));
    assert.ok(!store.covers('user', '!keep:evil.org'));
  });

  it('allows wildcards for users and servers', () => {
    const store = new WhitelistStore(memoryKv());
    store.save([entry('user', '@*:friends.org'), entry('server', '*.friends.org')]);
    assert.ok(store.covers('user', '@anna:friends.org'));
    assert.ok(!store.covers('user', '@anna:enemies.org'));
    assert.ok(store.covers('server', 'matrix.friends.org'));
    assert.ok(store.covers('server', 'matrix.friends.org:8448'), 'Port wird ignoriert');
  });

  it('sees changes right after saving', () => {
    const store = new WhitelistStore(memoryKv());
    assert.ok(!store.covers('server', 'ok.org'));
    store.save([entry('server', 'ok.org')]);
    assert.ok(store.covers('server', 'ok.org'));
    store.save([]);
    assert.ok(!store.covers('server', 'ok.org'));
  });

  it('drops ACL entries that would hit a whitelisted server', () => {
    const store = new WhitelistStore(memoryKv());
    store.save([entry('server', 'ok.bad.org')]);
    assert.ok(store.freesAclEntry('ok.bad.org'));
    assert.ok(store.freesAclEntry('*.bad.org'), 'ein ACL kennt keine Ausnahmen');
    assert.ok(!store.freesAclEntry('evil.org'));
  });

  it('keeps at most MAX_WHITELIST entries', () => {
    const store = new WhitelistStore(memoryKv());
    store.save(Array.from({ length: MAX_WHITELIST + 5 }, (_, i) => entry('server', `s${i}.org`)));
    assert.equal(store.list().length, MAX_WHITELIST);
  });
});

describe('entryCovers', () => {
  it('works on a single entry', () => {
    assert.ok(entryCovers(entry('server', 'evil.org'), 'server', 'evil.org'));
    assert.ok(!entryCovers(entry('server', 'evil.org'), 'room', 'evil.org'));
  });
});
