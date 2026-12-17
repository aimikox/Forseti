import { z } from 'zod';
import { eventId, type GuildSettings, imageLink, MAX_MESSAGE, powerLevel, roomId, userId } from './settings.js';

// Räume

export const JOIN_RULES = ['public', 'invite', 'knock', 'restricted', 'knock_restricted', 'private'] as const;
export const HISTORY_VISIBILITIES = ['world_readable', 'shared', 'invited', 'joined'] as const;

export const POWER_ACTIONS = [
  'users_default',
  'events_default',
  'state_default',
  'invite',
  'redact',
  'kick',
  'ban',
  'notifications.room',
] as const;
export type PowerAction = (typeof POWER_ACTIONS)[number];

export interface RoomInfo {
  id: string;
  name: string;
  alias: string | null;
  topic: string | null;
  avatarUrl: string | null;
  isSpace: boolean;
  isDirect: boolean;
  encrypted: boolean;
  members: number;
  version: string;
  joinRule: string;
  historyVisibility: string;
  spaceIds: string[];
  // Space (oder der Raum selbst), dessen Einstellungen hier gelten; null = keiner
  settingsFrom: string | null;
  settingsOptions: string[];
  joined: boolean;
  // Power-Level des Bots; unbegrenzte Rechte (Ersteller ab Raumversion 12) = 999
  botPower: number;
  missing: PowerAction[];
  canEdit: boolean;
}

export interface RoomMember {
  userId: string;
  username: string;
  avatarUrl: string | null;
  membership: 'join' | 'invite' | 'knock' | 'ban';
  power: number;
  // Eigener Eintrag in den Power-Levels (false = Standard-Level)
  explicit: boolean;
  creator: boolean;
}

export interface RoomDetail extends RoomInfo {
  memberList: RoomMember[];
  truncated: boolean;
  power: Record<PowerAction, number>;
  // Bot ist Synapse-Admin und darf sich Rechte holen
  synapseAdmin: boolean;
}

export const roomUpdateSchema = z.object({
  name: z.string().trim().min(1, 'Please enter a name.').max(255).optional(),
  topic: z.string().trim().max(4000).optional(),
  joinRule: z.enum(['public', 'invite', 'knock', 'restricted']).optional(),
  historyVisibility: z.enum(HISTORY_VISIBILITIES).optional(),
  // Verschlüsselung lässt sich nur einschalten, nie wieder ausschalten
  encrypted: z.literal(true).optional(),
});
export type RoomUpdate = z.infer<typeof roomUpdateSchema>;

// Profil des Bot-Kontos (Anzeigename gilt in allen Räumen)
export const botProfileSchema = z.object({
  displayName: z.string().trim().min(1, 'Please enter a name.').max(100),
});

export const roomPowerSchema = z.partialRecord(z.enum(POWER_ACTIONS), powerLevel);
export const userPowerSchema = z.object({ power: powerLevel.nullable() });

export const roomCreateSchema = z.object({
  name: z.string().trim().min(1, 'Please enter a name.').max(255),
  topic: z.string().trim().max(4000),
  isSpace: z.boolean(),
  access: z.enum(['public', 'space', 'invite']),
  encrypted: z.boolean(),
  parentId: roomId.nullable(),
  adminUserIds: z.array(userId).max(20),
});
export type RoomCreate = z.infer<typeof roomCreateSchema>;

// Raum auf dem Homeserver, in dem der Bot nicht ist (nur für Synapse-Admins abrufbar).
export interface ServerRoom {
  id: string;
  name: string;
  alias: string | null;
  members: number;
  encrypted: boolean;
  isSpace: boolean;
  joinRule: string | null;
}

// Inaktivität

export interface InactiveMember {
  userId: string;
  username: string;
  avatarUrl: string | null;
  since: number;
  // null = keine Aktivität bekannt
  lastActive: number | null;
  checked: boolean;
  warnedAt: number | null;
  kickAt: number;
}

export interface InactivityLastRun {
  at: number;
  // false = nur geprüft, niemand verwarnt oder gekickt
  act: boolean;
  checked: number;
  warned: number;
  kicked: number;
  error?: string;
}

export interface InactivityStatus {
  members: number;
  exempt: number;
  inactive: number;
  items: InactiveMember[];
  missingRooms: number;
  running: { checked: number; total: number } | null;
  lastRun: InactivityLastRun | null;
}

// Custom Commands

export const customCommandInputSchema = z.object({
  name: z
    .string()
    .min(1)
    .max(32)
    .regex(/^[\p{L}\p{N}_-]+$/u, 'Only letters, numbers, _ and -'),
  aliases: z
    .array(
      z
        .string()
        .min(1)
        .max(32)
        .regex(/^[\p{L}\p{N}_-]+$/u),
    )
    .max(10),
  enabled: z.boolean(),
  description: z.string().max(200),
  everywhere: z.boolean(),
  responseType: z.enum(['text', 'none']),
  content: z.string().max(MAX_MESSAGE),
  imageUrl: imageLink,
  replyToUser: z.boolean(),
  sendAsDm: z.boolean(),
  deleteTrigger: z.boolean(),
  deleteResponseAfterSeconds: z.number().int().min(0).max(3600),
  cooldownSeconds: z.number().int().min(0).max(86400),
  minPower: powerLevel,
  allowedChannelIds: z.array(roomId).max(25),
  inviteRoomIds: z.array(roomId).max(10),
  reactions: z.array(z.string().min(1).max(64)).max(10),
  modOnly: z.boolean(),
});
export type CustomCommandInput = z.infer<typeof customCommandInputSchema>;

export interface CustomCommand extends CustomCommandInput {
  id: number;
  guildId: string;
  uses: number;
  createdAt: number;
  updatedAt: number;
}

export const defaultCustomCommand = (): CustomCommandInput => ({
  name: '',
  aliases: [],
  enabled: true,
  description: '',
  everywhere: true,
  responseType: 'text',
  content: '',
  imageUrl: '',
  replyToUser: false,
  sendAsDm: false,
  deleteTrigger: false,
  deleteResponseAfterSeconds: 0,
  cooldownSeconds: 0,
  minPower: 0,
  allowedChannelIds: [],
  inviteRoomIds: [],
  reactions: [],
  modOnly: false,
});

// Nachrichten aus dem Dashboard, Vorlagen

export const roomMessageSchema = z.object({
  text: z.string().max(MAX_MESSAGE),
  imageUrl: imageLink,
  mentions: z.boolean(),
  notice: z.boolean(),
});
export type RoomMessage = z.infer<typeof roomMessageSchema>;

export const messageHasContent = (m: RoomMessage): boolean => !!(m.text.trim() || m.imageUrl.trim());

export const messagePresetInputSchema = z.object({
  name: z.string().trim().min(1, 'Please enter a name.').max(100),
  message: roomMessageSchema,
});
export type MessagePresetInput = z.infer<typeof messagePresetInputSchema>;

export interface MessagePreset extends MessagePresetInput {
  id: number;
  guildId: string;
  createdAt: number;
  updatedAt: number;
}

export const messageSendSchema = z.object({
  channelId: roomId,
  message: roomMessageSchema,
  // Gesetzt = diese (vom Bot gesendete) Nachricht bearbeiten statt neu senden
  messageId: eventId.nullable().default(null),
});
export type MessageSendInput = z.infer<typeof messageSendSchema>;

export interface SentMessage {
  id: number;
  guildId: string;
  channelId: string;
  messageId: string;
  message: RoomMessage;
  createdAt: number;
  updatedAt: number;
}

export interface FetchedMessage {
  channelId: string;
  messageId: string;
  message: RoomMessage;
  editable: boolean;
}

export const emptyRoomMessage = (): RoomMessage => ({ text: '', imageUrl: '', mentions: false, notice: false });

// Umfragen & Gewinnspiele

export const pollInputSchema = z.object({
  channelId: roomId,
  question: z.string().min(1).max(256),
  options: z.array(z.string().min(1).max(100)).min(2).max(10),
  durationMinutes: z
    .number()
    .int()
    .min(0)
    .max(60 * 24 * 30),
});
export type PollInput = z.infer<typeof pollInputSchema>;

export interface Poll {
  id: number;
  guildId: string;
  channelId: string;
  messageId: string | null;
  question: string;
  options: string[];
  createdBy: string;
  endsAt: number | null;
  ended: boolean;
  results: number[] | null;
  createdAt: number;
}

export const giveawayInputSchema = z.object({
  channelId: roomId,
  prize: z.string().min(1).max(200),
  description: z.string().max(1000),
  winnerCount: z.number().int().min(1).max(20),
  durationMinutes: z
    .number()
    .int()
    .min(1)
    .max(60 * 24 * 60),
  requiredRoomId: roomId.nullable(),
});
export type GiveawayInput = z.infer<typeof giveawayInputSchema>;

export interface Giveaway {
  id: number;
  guildId: string;
  channelId: string;
  messageId: string | null;
  prize: string;
  description: string;
  winnerCount: number;
  requiredRoomId: string | null;
  hostId: string;
  endsAt: number;
  ended: boolean;
  winners: string[];
  createdAt: number;
}

// Sonstiges

export interface Ticket {
  id: number;
  guildId: string;
  number: number;
  channelId: string;
  userId: string;
  status: 'open' | 'closed';
  createdAt: number;
  closedAt: number | null;
  closedBy: string | null;
}

export type InfractionType = 'warn' | 'mute' | 'unmute' | 'kick' | 'ban' | 'unban' | 'automod';

export interface Infraction {
  id: number;
  guildId: string;
  userId: string;
  moderatorId: string;
  type: InfractionType;
  reason: string;
  createdAt: number;
  active: boolean;
}

export interface Reminder {
  id: number;
  guildId: string;
  channelId: string;
  userId: string;
  text: string;
  dueAt: number;
  createdAt: number;
}

export interface LevelEntry {
  rank: number;
  userId: string;
  username: string;
  avatarUrl: string | null;
  xp: number;
  level: number;
  messages: number;
  levelXp: number;
  levelXpNeeded: number;
}

export interface LeaderboardSummary {
  ranked: number;
  totalXp: number;
  avgLevel: number;
  maxLevel: number;
  messages: number;
}

export interface LeaderboardPage {
  items: LevelEntry[];
  total: number;
  page: number;
  limit: number;
  summary: LeaderboardSummary;
}

export type LevelReward = GuildSettings['leveling']['rewards'][number];

export interface LeaderboardDetail extends Omit<LevelEntry, 'rank'> {
  rank: number | null;
  lastXpAt: number | null;
  messagesToNextLevel: number;
  earnedRewards: LevelReward[];
  nextReward: LevelReward | null;
  warnings: number;
}

export interface DailyStat {
  day: string;
  messages: number;
  joins: number;
  leaves: number;
  memberCount: number | null;
}

export interface SecurityStatus {
  twoFactor: boolean;
  backupCodesLeft: number;
  activeSessions: number;
  cookieSecure: boolean;
  trustProxy: boolean;
  dashboardHost: string;
  passwordChangedAt: number | null;
}

export interface AccountInfo {
  username: string;
  backupCodesLeft: number;
  activeSessions: number;
  createdAt: number;
}

export interface TotpEnrollment {
  secret: string;
  otpauthUrl: string;
  qrSvg: string;
}

// Bild-Scanner (global, für alle Spaces)

export const GUARD_DEFAULT_MODEL = 'SmilingWolf/wd-swinv2-tagger-v3';

export const guardGlobalSchema = z.object({
  alertRoom: z
    .string()
    .trim()
    .max(255)
    .refine((v) => v === '' || /^(?:![^\s<>"]+|#[^\s:<>"]+:[^\s<>"]+)$/.test(v), 'Enter a room ID (!…) or alias (#name:server.tld)'),
  adminUserIds: z.array(userId).max(20),
  modelRepo: z
    .string()
    .trim()
    .max(120)
    .regex(/^[\w.-]+\/[\w.-]+$/, 'Format: owner/model'),
  maxImageMb: z.number().int().min(1).max(100),
  maxFrames: z.number().int().min(1).max(32),
  workers: z.number().int().min(1).max(8),
  // Direktnachrichten an den Bot scannen; es gelten die Scanner-Einstellungen dieses Space (null = aus)
  dmGuildId: roomId.nullable(),
});
export type GuardGlobalConfig = z.infer<typeof guardGlobalSchema>;

export const defaultGuardGlobal = (): GuardGlobalConfig => ({
  alertRoom: '',
  adminUserIds: [],
  modelRepo: GUARD_DEFAULT_MODEL,
  maxImageMb: 30,
  maxFrames: 6,
  workers: 1,
  dmGuildId: null,
});

export type GuardModelState = 'off' | 'downloading' | 'loading' | 'ready' | 'error';
export type GuardAlertState = 'ok' | 'unset' | 'missing';

export interface GuardStatus {
  config: GuardGlobalConfig;
  alert: {
    state: GuardAlertState;
    source: 'dashboard' | 'env' | null;
    room: string | null;
    roomName: string | null;
    admins: string[];
    error: string | null;
  };
  model: {
    state: GuardModelState;
    repo: string;
    // Download-Fortschritt in Bytes
    downloaded: number;
    total: number | null;
    error: string | null;
    tagCount: number | null;
  };
  stats: { scanned: number; hits: number; alerts: number; since: number };
  blocklistCount: number;
  activeGuilds: number;
}

export interface GuardHash {
  hash: string;
  createdAt: number;
  source: string;
  guildId: string | null;
}

export interface GuardHashPage {
  items: GuardHash[];
  total: number;
}

export const guardHashImportSchema = z.object({ text: z.string().min(1).max(1_000_000) });

// Dashboard-API

export interface GuildSummary {
  id: string;
  // false = einzelner Raum ohne Space
  isSpace: boolean;
  warnings: string[];
  name: string;
  iconUrl: string | null;
  memberCount: number;
}

export interface ChannelInfo {
  id: string;
  name: string;
  type: number;
  // Space, zu dem der Raum gehört; null = in keinem Space
  spaceId: string | null;
  spaceName: string | null;
  parentId: string | null;
  position: number;
}

export interface ModeratorInfo {
  userId: string;
  username: string;
  // null = über die Liste im Dashboard oder als Bot-Besitzer
  power: number | null;
}

export interface GuildMeta {
  guild: GuildSummary;
  channels: ChannelInfo[];
  moderators: ModeratorInfo[];
  synapseAdmin: boolean;
  botUserId: string;
}

export interface BotStatus {
  connected: boolean;
  // displayName = Anzeigename aus dem Matrix-Profil (null = keiner gesetzt)
  user: { id: string; username: string; displayName: string | null; avatarUrl: string | null } | null;
  guildCount: number;
  uptimeSeconds: number;
  instance: string;
  version: string;
  // matrix.to-Link auf das Bot-Konto (null, solange der Bot nicht angemeldet ist)
  inviteUrl: string | null;
  encryption: { enabled: boolean; deviceId: string | null; fingerprint: string | null; crossSigned: boolean; error: string | null };
}

export interface GuildOverview {
  memberCount: number;
  trackedMembers: number;
  totalMessages: number;
  openTickets: number;
  activeGiveaways: number;
  activePolls: number;
  pendingReminders: number;
  infractions7d: number;
  customCommands: number;
  topMembers: LevelEntry[];
}

// Übersicht über den ganzen Homeserver (alle Spaces des Bots)
export interface HomeSpaceStats {
  id: string;
  name: string;
  iconUrl: string | null;
  isSpace: boolean;
  memberCount: number;
  rooms: number;
  messages7d: number;
  joins7d: number;
  infractions7d: number;
  openTickets: number;
  warnings: number;
}

export interface HomeOverview {
  spaces: HomeSpaceStats[];
  // Räume des Bots ohne Direktnachrichten
  rooms: number;
  directRooms: number;
  recentInfractions: (Infraction & { username: string; moderatorName: string; spaceName: string })[];
}

export interface ApiError {
  error: string;
  details?: unknown;
}
