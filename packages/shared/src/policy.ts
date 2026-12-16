import { z } from 'zod';
import { userId } from './settings.js';

// Policy-Listen nach MSC2313, kompatibel mit Draupnir und Mjölnir

export const POLICY_KINDS = ['user', 'room', 'server'] as const;
export type PolicyKind = (typeof POLICY_KINDS)[number];

export const POLICY_RECOMMENDATIONS = ['ban', 'takedown', 'allow'] as const;
export type PolicyRecommendation = (typeof POLICY_RECOMMENDATIONS)[number];

// Raum-ID, Alias oder matrix.to-Link
export const ROOM_REF_RE = /^(?:![^\s<>"]+|#[^\s:<>"]+:[^\s<>"]+|https:\/\/matrix\.to\/#\/[^\s<>"]+)$/;
const roomRef = z.string().trim().max(500).regex(ROOM_REF_RE, 'Enter a room ID (!…), an alias (#name:server.tld) or a matrix.to link');

export const policyGlobalSchema = z.object({
  // Diese Konten dürfen Policy- und Takedown-Befehle benutzen (zusätzlich zu BOT_OWNER_IDS)
  adminUserIds: z.array(userId).max(20),
  // Takedown-Regeln für Räume aus abonnierten Listen auf dem eigenen Homeserver umsetzen
  applyRoomTakedowns: z.boolean(),
  // Eigene Raum-Takedowns nur als SHA-256 veröffentlichen, damit die Liste keine Wegweiser zu illegalen Inhalten enthält.
  // Server und Nutzer stehen immer im Klartext drin, sonst könnten Draupnir und Mjölnir sie nicht übernehmen.
  hashTakedowns: z.boolean(),
});
export type PolicyGlobalConfig = z.infer<typeof policyGlobalSchema>;

export const defaultPolicyGlobal = (): PolicyGlobalConfig => ({ adminUserIds: [], applyRoomTakedowns: false, hashTakedowns: true });

export const policyCreateSchema = z.object({
  name: z.string().trim().min(1, 'Please enter a name.').max(255),
  // Lokaler Teil des Alias (#…:server), leer = ohne Alias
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
  // Matrix-ID, Raum-ID/Alias oder Servername; * und ? als Platzhalter erlaubt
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

// Whitelist: lokal (nicht veröffentlicht), wird vor allen Bann-, ACL- und Takedown-Regeln geprüft
export const whitelistInputSchema = z.object({
  entity: z.string().trim().min(1, 'Please enter an entity.').max(500),
  note: z.string().trim().max(500),
});
export const whitelistRemoveSchema = z.object({ entity: z.string().trim().min(1, 'Please enter an entity.').max(500) });

export interface WhitelistEntry {
  kind: PolicyKind;
  // Raum-ID (Aliase werden beim Eintragen aufgelöst), Matrix-ID oder Servername; * und ? bei Nutzern und Servern
  entity: string;
  name: string | null;
  note: string;
  by: string;
  at: number;
}

// Was beim Eintragen rückwirkend freigegeben wurde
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
  // null = nur als Hash veröffentlicht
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
  // Der Bot darf in die Liste schreiben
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
  // 'manual' = per Befehl/Dashboard, sonst Raum-ID der Liste
  source: string;
  by: string;
  at: number;
  // Synapse-Löschauftrag
  deleteId: string | null;
  state: 'done' | 'pending' | 'failed' | 'policy';
  error: string | null;
  // Server-Takedown: Räume dieses Servers, die der Bot auf dem eigenen Homeserver gesperrt hat
  rooms?: string[];
  // Server/Nutzer: Forseti hat zusätzlich eine m.ban-Regel veröffentlicht (Mjölnir kennt keine Takedowns), die beim Aufheben mit entfernt wird
  banRule?: boolean;
  // Nur in der Status-Antwort: Anzahl statt der ganzen Liste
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
  // Server, die gerade per ACL ausgesperrt würden
  deny: string[];
  rooms: { id: string; name: string; denied: number; inSync: boolean; canEdit: boolean }[];
  // Mitglieder, die eine Regel trifft (noch nicht gebannt)
  matches: { userId: string; reason: string; list: string }[];
}

export interface RedactResult {
  deleted: number;
  rooms: number;
  failed: number;
}
