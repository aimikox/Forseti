import { createHash } from 'node:crypto';
import type { PolicyKind, PolicyRecommendation, PolicyRuleInfo } from '@forseti/shared';
import type { Json, MatrixEvent } from '../../matrix/types.js';

// Rules according to MSC2313. Older lists (Mjölnir) still use the old event types, so read all variants.
export const RULE_TYPES: Record<PolicyKind, readonly string[]> = {
  user: ['m.policy.rule.user', 'm.room.rule.user', 'org.matrix.mjolnir.rule.user'],
  room: ['m.policy.rule.room', 'm.room.rule.room', 'org.matrix.mjolnir.rule.room'],
  server: ['m.policy.rule.server', 'm.room.rule.server', 'org.matrix.mjolnir.rule.server'],
};

// This is how Forseti writes them (like Draupnir)
export const RECOMMENDATION_VALUE: Record<PolicyRecommendation, string> = {
  ban: 'm.ban',
  takedown: 'org.matrix.msc4204.takedown',
  allow: 'org.matrix.mjolnir.allow',
};

const RECOMMENDATIONS: Record<string, PolicyRecommendation> = {
  'm.ban': 'ban',
  'org.matrix.mjolnir.ban': 'ban',
  'org.matrix.msc4204.takedown': 'takedown',
  'm.takedown': 'takedown',
  'org.matrix.mjolnir.allow': 'allow',
};

export const SHORTCODE_TYPE = 'org.matrix.mjolnir.shortcode';

export function kindOfType(type: string): PolicyKind | null {
  for (const kind of ['user', 'room', 'server'] as const) if (RULE_TYPES[kind].includes(type)) return kind;
  return null;
}

export const sha256 = (s: string): string => createHash('sha256').update(s, 'utf8').digest('base64');

// Only compute the hash when a hashed rule needs it, and then only once
export function lazyHash(value: string): () => string {
  let hash: string | undefined;
  return () => {
    hash ??= sha256(value);
    return hash;
  };
}

// State key like Draupnir: Base64(SHA-256(entity + recommendation)), so both bots overwrite the same rule instead of duplicating it
export const ruleStateKey = (entity: string, recommendation: string): string => sha256(entity + recommendation);

export interface PolicyRule extends PolicyRuleInfo {
  matcher: RegExp | null;
}

// Matrix glob: * = any number of characters, ? = exactly one
export function globToRegex(glob: string): RegExp {
  const escaped = glob
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`, 'i');
}

export const isGlob = (s: string): boolean => /[*?]/.test(s);

export function parseRule(listId: string, ev: MatrixEvent): PolicyRule | null {
  const kind = kindOfType(ev.type);
  if (!kind || ev.state_key === undefined) return null;
  const c = (ev.content ?? {}) as Json;
  if (!Object.keys(c).length) return null; // removed
  const rec = typeof c.recommendation === 'string' ? (RECOMMENDATIONS[c.recommendation] ?? 'unknown') : 'unknown';
  const entity = typeof c.entity === 'string' && c.entity ? c.entity : null;
  const hashes = (c['org.matrix.msc4205.hashes'] ?? c.hashes) as { sha256?: unknown } | undefined;
  const hash = typeof hashes?.sha256 === 'string' ? hashes.sha256 : null;
  if (!entity && !hash) return null;
  return {
    listId,
    type: ev.type,
    stateKey: ev.state_key,
    kind,
    recommendation: rec,
    entity,
    hash,
    reason: typeof c.reason === 'string' ? c.reason.slice(0, 500) : '',
    sender: ev.sender,
    ts: ev.origin_server_ts,
    matcher: entity ? globToRegex(entity) : null,
  };
}

export function ruleMatches(rule: PolicyRule, value: string, hashOf: () => string): boolean {
  if (rule.matcher) return rule.matcher.test(value);
  return rule.hash !== null && rule.hash === hashOf();
}

export const toInfo = ({ matcher: _m, ...info }: PolicyRule): PolicyRuleInfo => info;

// Matrix glob against a server name (ACL rules compare without the port, like Synapse)
export function globMatchesServer(glob: string, server: string): boolean {
  return globToRegex(glob).test(server.replace(/:\d+$/, ''));
}

// Server ACL like Draupnir: allow all, deny banned servers, deny IP addresses.
// The own homeserver is never locked out, otherwise the bot locks itself out.
export function buildAcl(homeserver: string, deny: string[]): { allow: string[]; deny: string[]; allow_ip_literals: boolean } {
  return {
    allow: ['*'],
    deny: [...new Set(deny)].filter((g) => !globMatchesServer(g, homeserver)).sort(),
    allow_ip_literals: false,
  };
}

export function aclEquals(current: Json | null, next: { allow: string[]; deny: string[]; allow_ip_literals: boolean }): boolean {
  if (!current) return false;
  const same = (a: unknown, b: string[]) => Array.isArray(a) && a.length === b.length && b.every((x) => a.includes(x));
  return same(current.allow, next.allow) && same(current.deny, next.deny) && (current.allow_ip_literals ?? true) === next.allow_ip_literals;
}

// What did someone enter? @user, !room / #alias, otherwise a server name
export function kindOfEntity(entity: string): PolicyKind {
  if (entity.startsWith('@')) return 'user';
  if (entity.startsWith('!') || entity.startsWith('#')) return 'room';
  return 'server';
}
