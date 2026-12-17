import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { MatrixEvent } from '../src/matrix/types.js';
import {
  aclEquals,
  buildAcl,
  globMatchesServer,
  globToRegex,
  kindOfEntity,
  lazyHash,
  parseRule,
  ruleMatches,
  ruleStateKey,
  sha256,
} from '../src/modules/policy/rules.js';

const LIST = '!list:example.org';

function ruleEvent(type: string, stateKey: string, content: Record<string, unknown>): MatrixEvent {
  return { type, state_key: stateKey, content, sender: '@mod:example.org', origin_server_ts: 1, event_id: '$e' } as MatrixEvent;
}

describe('globs', () => {
  it('* matches any number of characters, ? exactly one', () => {
    assert.ok(globToRegex('@*:spam.example').test('@bot123:spam.example'));
    assert.ok(globToRegex('a?c').test('abc'));
    assert.ok(!globToRegex('a?c').test('abbc'));
  });

  it('escapes regex characters', () => {
    assert.ok(!globToRegex('evil.org').test('evilxorg'));
  });

  it('compares servers without port', () => {
    assert.ok(globMatchesServer('example.org', 'example.org:8448'));
    assert.ok(globMatchesServer('*.example.org', 'matrix.example.org'));
    assert.ok(!globMatchesServer('*.example.org', 'example.org'));
  });
});

describe('server ACL', () => {
  it('never denies the own homeserver, even through a wildcard', () => {
    const acl = buildAcl('mochiart.moe', ['evil.org', '*.moe', 'evil.org']);
    assert.deepEqual(acl, { allow: ['*'], deny: ['evil.org'], allow_ip_literals: false });
  });

  it('compares ACLs independent of order', () => {
    const next = buildAcl('home.org', ['a.org', 'b.org']);
    assert.ok(aclEquals({ allow: ['*'], deny: ['b.org', 'a.org'], allow_ip_literals: false }, next));
    assert.ok(!aclEquals({ allow: ['*'], deny: ['a.org'], allow_ip_literals: false }, next));
    // Synapse behandelt ein fehlendes allow_ip_literals als true
    assert.ok(!aclEquals({ allow: ['*'], deny: ['a.org', 'b.org'] }, next));
  });
});

describe('parseRule', () => {
  it('reads current and legacy rule types', () => {
    for (const type of ['m.policy.rule.user', 'm.room.rule.user', 'org.matrix.mjolnir.rule.user']) {
      const rule = parseRule(LIST, ruleEvent(type, 'k', { entity: '@spam:evil.org', recommendation: 'm.ban', reason: 'spam' }));
      assert.equal(rule?.kind, 'user');
      assert.equal(rule?.recommendation, 'ban');
    }
  });

  it('maps takedown and allow recommendations', () => {
    const takedown = parseRule(
      LIST,
      ruleEvent('m.policy.rule.server', 'k', { entity: 'evil.org', recommendation: 'org.matrix.msc4204.takedown' }),
    );
    const allow = parseRule(LIST, ruleEvent('m.policy.rule.server', 'k', { entity: 'ok.org', recommendation: 'org.matrix.mjolnir.allow' }));
    assert.equal(takedown?.recommendation, 'takedown');
    assert.equal(allow?.recommendation, 'allow');
  });

  it('treats an empty event as removed', () => {
    assert.equal(parseRule(LIST, ruleEvent('m.policy.rule.user', 'k', {})), null);
  });

  it('matches hashed rules by SHA-256', () => {
    const room = '!secret:example.org';
    const rule = parseRule(
      LIST,
      ruleEvent('m.policy.rule.room', 'k', {
        recommendation: 'org.matrix.msc4204.takedown',
        'org.matrix.msc4205.hashes': { sha256: sha256(room) },
      }),
    );
    assert.ok(rule);
    assert.equal(rule.entity, null);
    assert.ok(ruleMatches(rule, room, () => sha256(room)));
    assert.ok(!ruleMatches(rule, '!other:example.org', () => sha256('!other:example.org')));
  });
});

describe('helpers', () => {
  it('state keys are stable, like Draupnir', () => {
    assert.equal(ruleStateKey('evil.org', 'm.ban'), ruleStateKey('evil.org', 'm.ban'));
    assert.notEqual(ruleStateKey('evil.org', 'm.ban'), ruleStateKey('evil.org', 'org.matrix.msc4204.takedown'));
  });

  it('guesses the kind of an entity', () => {
    assert.equal(kindOfEntity('@a:b.org'), 'user');
    assert.equal(kindOfEntity('!room:b.org'), 'room');
    assert.equal(kindOfEntity('#alias:b.org'), 'room');
    assert.equal(kindOfEntity('b.org'), 'server');
  });

  it('computes a lazy hash only once', () => {
    const hashOf = lazyHash('value');
    assert.equal(hashOf(), sha256('value'));
    assert.equal(hashOf(), hashOf());
  });
});
