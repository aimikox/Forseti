import { z } from 'zod';
import { userId } from './settings.js';

// Policy lists according to MSC2313, compatible with Draupnir and Mjölnir

export const POLICY_KINDS = ['user', 'room', 'server'] as const;
export type PolicyKind = (typeof POLICY_KINDS)[number];

export const POLICY_RECOMMENDATIONS = ['ban', 'takedown', 'allow'] as const;
export type PolicyRecommendation = (typeof POLICY_RECOMMENDATIONS)[number];

// Room ID, alias or matrix.to link
export const ROOM_REF_RE = /^(?:![^\s<>"]+|#[^\s:<>"]+:[^\s<>"]+|https:\/\/matrix\.to\/#\/[^\s<>"]+)$/;
const roomRef = z.string().trim().max(500).regex(ROOM_REF_RE, 'Enter a room ID (!…), an alias (#name:server.tld) or a matrix.to link');

export const policyGlobalSchema = z.object({
  // These accounts may use policy and takedown commands (in addition to BOT_OWNER_IDS)
  adminUserIds: z.array(userId).max(20),
  // Apply room takedown rules from subscribed lists on the own homeserver
  applyRoomTakedowns: z.boolean(),
  // Publish own room takedowns only as SHA-256, so the list contains no signposts to illegal content.
  // Servers and users are always in plain text, otherwise Draupnir and Mjölnir couldn't adopt them.
  hashTakedowns: z.boolean(),
});
export type PolicyGlobalConfig = z.infer<typeof policyGlobalSchema>;

export const defaultPolicyGlobal = (): PolicyGlobalConfig => ({ adminUserIds: [], applyRoomTakedowns: false, hashTakedowns: true });

export const policyCreateSchema = z.object({
  name: z.string().trim().min(1, 'Please enter a name.').max(255),
  // Local part of the alias (#…:server), empty = no alias
  alias: z
    .string()
    .trim()
    .max(100)
    .regex(/^[a-z0-9._=\-/]*$/i, 'Only letters, numbers and . _ = - /'),
  shortcode: z
    .string()
    .trim()
    .max(50)
    .regex(/^[a-z0-9_-]*$/i, 'Only letters, numbers, _ and -'),
});
export type PolicyCreate = z.infer<typeof policyCreateSchema>;

export const policyRuleInputSchema = z.object({
  kind: z.enum(POLICY_KINDS),
  // Matrix ID, room ID/alias or server name; * and ? allowed as wildcards
  entity: z.string().trim().min(1, 'Please enter an entity.').max(500),
  recommendation: z.enum(['ban', 'takedown', 'allow']),
  reason: z.string().trim().max(500),
});
export type PolicyRuleInput = z.infer<typeof policyRuleInputSchema>;

export const policyRuleRemoveSchema = z.object({ type: z.string().min(1).max(100), stateKey: z.string().max(500) });
export const policyWatchSchema = z.object({ room: roomRef });
export const takedownInputSchema = z.object({
  target: z.string().trim().min(1, 'Please enter a room.').max(500),
  reason: z.string().trim().max(500),
});

// Whitelist: local (not published), checked before all ban, ACL and takedown rules
export const whitelistInputSchema = z.object({
  entity: z.string().trim().min(1, 'Please enter an entity.').max(500),
  note: z.string().trim().max(500),
});
export const whitelistRemoveSchema = z.object({ entity: z.string().trim().min(1, 'Please enter an entity.').max(500) });

export interface WhitelistEntry {
  kind: PolicyKind;
  // Room ID (aliases are resolved when added), Matrix ID or server name; * and ? for users and servers
  entity: string;
  name: string | null;
  note: string;
  by: string;
  at: number;
}

// What was retroactively released when the entry was added
export interface WhitelistRelease {
  takedowns: number;
  rooms: number;
  bans: number;
}

export interface PolicyRuleInfo {
  listId: string;
  type: string;
  stateKey: string;
  kind: PolicyKind;
  recommendation: PolicyRecommendation | 'unknown';
  // null = only published as a hash
  entity: string | null;
  hash: string | null;
  reason: string;
  sender: string;
  ts: number;
}

export interface PolicyListInfo {
  roomId: string;
  name: string;
  alias: string | null;
  shortcode: string | null;
  own: boolean;
  joined: boolean;
  // The bot may write to the list
  canWrite: boolean;
  rules: { user: number; room: number; server: number };
  error: string | null;
}

export interface TakedownEntry {
  id: string;
  kind: PolicyKind;
  target: string;
  name: string | null;
  reason: string;
  // 'manual' = via command/dashboard, otherwise the room ID of the list
  source: string;
  by: string;
  at: number;
  // Synapse delete job
  deleteId: string | null;
  state: 'done' | 'pending' | 'failed' | 'policy';
  error: string | null;
  // Server takedown: rooms of this server that the bot blocked on the own homeserver
  rooms?: string[];
  // Server/user: Forseti also published an m.ban rule (Mjölnir knows no takedowns), which is removed too when lifting
  banRule?: boolean;
  // Only in the status response: count instead of the whole list
  roomCount?: number;
}

export interface PolicyStatus {
  config: PolicyGlobalConfig;
  own: PolicyListInfo | null;
  watched: PolicyListInfo[];
  takedowns: TakedownEntry[];
  whitelist: WhitelistEntry[];
  synapseAdmin: boolean;
  homeserver: string;
  activeGuilds: number;
  lastSync: { at: number; banned: number; aclRooms: number; errors: string[] } | null;
}

export interface PolicyGuildStatus {
  // Servers that would currently be locked out via ACL
  deny: string[];
  rooms: { id: string; name: string; denied: number; inSync: boolean; canEdit: boolean }[];
  // Members hit by a rule (not banned yet)
  matches: { userId: string; reason: string; list: string }[];
}

export interface RedactResult {
  deleted: number;
  rooms: number;
  failed: number;
}
