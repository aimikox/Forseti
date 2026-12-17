import type { PolicyKind, WhitelistEntry } from '@forseti/shared';
import type { KvRepo } from '../../db/repos.js';
import { globMatchesServer, globToRegex, isGlob } from './rules.js';

const KV_WHITELIST = 'policy.whitelist';
export const MAX_WHITELIST = 500;

interface Matcher {
  entry: WhitelistEntry;
  re: RegExp | null;
}

const matcherOf = (entry: WhitelistEntry): Matcher => ({ entry, re: entry.kind === 'room' ? null : globToRegex(entry.entity) });

// Rooms only exactly, users and servers also with wildcards. Compare servers without the port, like Synapse does for ACLs.
function matches(m: Matcher, kind: PolicyKind, value: string): boolean {
  if (m.entry.kind !== kind) return false;
  if (kind === 'room') return m.entry.entity === value;
  return m.re!.test(kind === 'server' ? value.replace(/:\d+$/, '') : value);
}

export const entryCovers = (entry: WhitelistEntry, kind: PolicyKind, value: string): boolean => matches(matcherOf(entry), kind, value);

// Local whitelist, not published. The patterns stay cached
// because the ban reconciliation asks for every member.
export class WhitelistStore {
  private cache: Matcher[] | null = null;

  constructor(private readonly kv: KvRepo) {}

  list(): WhitelistEntry[] {
    return this.matchers().map((m) => m.entry);
  }

  save(list: WhitelistEntry[]): void {
    this.kv.set(KV_WHITELIST, list.slice(0, MAX_WHITELIST));
    this.cache = null;
  }

  covers(kind: PolicyKind, value: string): boolean {
    return this.matchers().some((m) => matches(m, kind, value));
  }

  // A server ACL has no exceptions: a rule that would hit a released server has to go entirely.
  freesAclEntry(deny: string): boolean {
    return this.matchers().some(
      (m) => m.entry.kind === 'server' && (m.re!.test(deny) || (!isGlob(m.entry.entity) && globMatchesServer(deny, m.entry.entity))),
    );
  }

  private matchers(): Matcher[] {
    if (!this.cache) this.cache = (this.kv.get<WhitelistEntry[]>(KV_WHITELIST) ?? []).map(matcherOf);
    return this.cache;
  }
}
