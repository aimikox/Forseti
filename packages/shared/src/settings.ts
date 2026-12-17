import { z } from 'zod';

// Basistypen

// Raum oder Space: `!abc:server.tld` (ab Raumversion 12 ohne Servername)
export const ROOM_ID_RE = /^![^\s<>"]{1,254}$/;
export const USER_ID_RE = /^@[^\s:<>"]{0,250}:[^\s<>"]{1,250}$/;
export const EVENT_ID_RE = /^\$[^\s<>"]{1,254}$/;

export const roomId = z.string().regex(ROOM_ID_RE, 'Invalid room ID');
export const userId = z.string().trim().max(255).regex(USER_ID_RE, 'Invalid Matrix ID (format @name:server.tld)');
export const eventId = z.string().regex(EVENT_ID_RE, 'Invalid message ID');
export const powerLevel = z.number().int().min(0).max(100);
export const imageLink = z
  .string()
  .trim()
  .max(2048)
  .refine(
    (s) => s === '' || /^(?:https?|mxc):\/\/\S+$/i.test(s) || /^\{[\w.]+\}$/.test(s),
    'Only links starting with http://, https:// or mxc://',
  );
const optionalRoom = roomId.nullable();
const roomList = z.array(roomId).max(50);
const userList = z.array(userId).max(50);
// Räume, in die der Bot jemanden einlädt. Synapse begrenzt Einladungen, deshalb wenige.
const inviteList = z.array(roomId).max(10);
const color = z.number().int().min(0).max(0xffffff);
const shortText = (max: number) => z.string().max(max);

export const MAX_MESSAGE = 8000;

export const modActions = ['delete', 'warn', 'mute', 'kick', 'ban'] as const;
export type ModAction = (typeof modActions)[number];

const filterBase = {
  enabled: z.boolean(),
  action: z.enum(modActions),
  muteMinutes: z.number().int().min(1).max(40320),
};

// Module

export const generalSchema = z.object({
  prefix: z.string().min(1).max(5).regex(/^\S+$/, 'The prefix must not contain spaces'),
  modLevel: z.number().int().min(1).max(100),
  modUserIds: userList,
  logChannelId: optionalRoom,
  dmOnPunish: z.boolean(),
  // Stündlich auf GitHub nach einer neuen Version schauen und sie im Log-Raum melden
  updateNotify: z.boolean(),
});

export const automodSchema = z.object({
  enabled: z.boolean(),
  exemptLevel: powerLevel,
  exemptUserIds: userList,
  exemptChannelIds: roomList,
  notifyInChannel: z.boolean(),
  spam: z.object({
    ...filterBase,
    maxMessages: z.number().int().min(2).max(50),
    intervalSeconds: z.number().int().min(1).max(120),
  }),
  duplicates: z.object({
    ...filterBase,
    maxDuplicates: z.number().int().min(2).max(20),
    intervalSeconds: z.number().int().min(5).max(600),
  }),
  mentions: z.object({
    ...filterBase,
    maxMentions: z.number().int().min(1).max(100),
  }),
  caps: z.object({
    ...filterBase,
    minLength: z.number().int().min(5).max(500),
    maxPercent: z.number().int().min(10).max(100),
  }),
  badWords: z.object({
    ...filterBase,
    words: z.array(shortText(100)).max(500),
    wholeWordsOnly: z.boolean(),
  }),
  links: z.object({
    ...filterBase,
    allowedDomains: z.array(shortText(253)).max(200),
    blockInvitesOnly: z.boolean(),
  }),
  escalation: z
    .array(
      z.object({
        warnings: z.number().int().min(1).max(100),
        action: z.enum(['mute', 'kick', 'ban']),
        muteMinutes: z.number().int().min(1).max(40320),
      }),
    )
    .max(10),
});

export const uploadName = z.string().regex(/^[a-f0-9]{32}\.(jpg|png)$/, 'Invalid file name');

export const welcomeCardSchema = z.object({
  enabled: z.boolean(),
  background: z.enum(['gradient', 'color', 'image']),
  backgroundColor: color,
  gradientTo: color,
  backgroundImage: uploadName.nullable(),
  overlayOpacity: z.number().int().min(0).max(90),
  accentColor: color,
  textColor: color,
  title: shortText(120),
  subtitle: shortText(120),
});
export type WelcomeCardConfig = z.infer<typeof welcomeCardSchema>;

export const welcomeSchema = z.object({
  enabled: z.boolean(),
  channelId: optionalRoom,
  message: shortText(MAX_MESSAGE),
  imageUrl: imageLink,
  card: welcomeCardSchema,
  dmEnabled: z.boolean(),
  dmMessage: shortText(2000),
  inviteRoomIds: inviteList,
  goodbyeEnabled: z.boolean(),
  goodbyeChannelId: optionalRoom,
  goodbyeMessage: shortText(2000),
});

export const levelingSchema = z.object({
  enabled: z.boolean(),
  xpMin: z.number().int().min(1).max(1000),
  xpMax: z.number().int().min(1).max(1000),
  cooldownSeconds: z.number().int().min(0).max(3600),
  announce: z.enum(['current', 'channel', 'dm', 'off']),
  announceChannelId: optionalRoom,
  levelUpMessage: shortText(2000),
  rewards: z
    .array(
      z.object({
        level: z.number().int().min(1).max(1000),
        inviteRoomId: optionalRoom,
        // Power-Level in allen Räumen des Space; unter 50, damit niemand durch Schreiben Moderator wird
        power: z.number().int().min(1).max(49).nullable(),
      }),
    )
    .max(50),
  noXpUserIds: userList,
  noXpChannelIds: roomList,
  cardAccentColor: color,
});

export const ticketsSchema = z.object({
  enabled: z.boolean(),
  categoryId: optionalRoom,
  supportUserIds: userList,
  inviteMods: z.boolean(),
  panelChannelId: optionalRoom,
  panelText: shortText(MAX_MESSAGE),
  panelImageUrl: imageLink,
  panelEmoji: shortText(64).min(1),
  openMessage: shortText(2000),
  closeEmoji: shortText(64).min(1),
  maxOpenPerUser: z.number().int().min(1).max(10),
  transcriptChannelId: optionalRoom,
  namePattern: shortText(90).min(1),
});

export const starboardSchema = z.object({
  enabled: z.boolean(),
  channelId: optionalRoom,
  emoji: shortText(64).min(1),
  threshold: z.number().int().min(1).max(100),
  allowSelfStar: z.boolean(),
  ignoredChannelIds: roomList,
});

export const pollsSchema = z.object({
  enabled: z.boolean(),
  everyoneCanCreate: z.boolean(),
});

export const giveawaysSchema = z.object({
  enabled: z.boolean(),
  emoji: shortText(64).min(1),
});

export const remindersSchema = z.object({
  enabled: z.boolean(),
  maxPerUser: z.number().int().min(1).max(100),
});

export const customCommandsSchema = z.object({ enabled: z.boolean() });

export const normalizeTag = (s: string): string => s.trim().toLowerCase().replace(/\s+/g, '_');

export const guardSchema = z.object({
  enabled: z.boolean(),
  modChannelId: optionalRoom,
  pingUserIds: z.array(userId).max(20),
  pingRoom: z.boolean(),
  flagTags: z
    .array(
      z
        .string()
        .max(100)
        .transform(normalizeTag)
        .pipe(
          z
            .string()
            .min(1, 'Enter at least one tag')
            .regex(/^[^\s,]+$/, 'Enter tags without spaces or commas'),
        ),
    )
    .min(1, 'Enter at least one tag')
    .max(50),
  threshold: z.number().min(0.01).max(0.99),
  deleteOnHit: z.boolean(),
  // Datei über die Synapse-Admin-API sperren (Bot muss Server-Admin sein)
  quarantine: z.boolean(),
  scanLinks: z.boolean(),
  ignoredChannelIds: roomList,
});
export type GuardSettings = z.infer<typeof guardSchema>;

export const USER_PATTERN_RE = /^@[^\s<>"]{1,254}$/;

export const inactivitySchema = z
  .object({
    enabled: z.boolean(),
    days: z.number().int().min(2).max(1095),
    warn: z.boolean(),
    warnDays: z.number().int().min(1).max(90),
    warnMessage: shortText(2000).min(1, 'Please enter a warning text'),
    exemptUserIds: z.array(z.string().trim().regex(USER_PATTERN_RE, 'Invalid Matrix ID (format @name:server.tld)')).max(200),
  })
  .refine((v) => !v.warn || v.warnDays < v.days, { path: ['warnDays'], message: 'The advance warning must be shorter than the limit' });

// Policy-Listen (MSC2313, kompatibel mit Draupnir/Mjölnir) für diesen Space anwenden
export const policySchema = z.object({
  enabled: z.boolean(),
  // Mitglieder mit Bann- oder Takedown-Regel in allen Räumen des Space bannen
  banUsers: z.boolean(),
  // Server-Regeln als m.room.server_acl in alle Räume des Space schreiben
  serverAcl: z.boolean(),
  // Beim Bann die Nachrichten der letzten Stunde löschen
  redactOnBan: z.boolean(),
});

export const guildSettingsSchema = z.object({
  general: generalSchema,
  automod: automodSchema,
  welcome: welcomeSchema,
  leveling: levelingSchema,
  tickets: ticketsSchema,
  starboard: starboardSchema,
  polls: pollsSchema,
  giveaways: giveawaysSchema,
  reminders: remindersSchema,
  customCommands: customCommandsSchema,
  guard: guardSchema,
  inactivity: inactivitySchema,
  policy: policySchema,
});

export type GuildSettings = z.infer<typeof guildSettingsSchema>;
export type SettingsSection = keyof GuildSettings;
export const settingsSections = Object.keys(guildSettingsSchema.shape) as SettingsSection[];

// Diese Bereiche gelten für alle Spaces gleich; alle anderen pro Space
export const GLOBAL_SECTIONS = ['general', 'guard', 'policy'] as const satisfies readonly SettingsSection[];
export type GlobalSection = (typeof GLOBAL_SECTIONS)[number];
export const isGlobalSection = (s: string): s is GlobalSection => (GLOBAL_SECTIONS as readonly string[]).includes(s);

// Standardwerte

export const ACCENT = 0x6c5ce7;

export const defaultSettings = (): GuildSettings => ({
  general: { prefix: '!', modLevel: 50, modUserIds: [], logChannelId: null, dmOnPunish: true, updateNotify: true },
  automod: {
    enabled: false,
    exemptLevel: 0,
    exemptUserIds: [],
    exemptChannelIds: [],
    notifyInChannel: true,
    spam: { enabled: true, action: 'mute', muteMinutes: 10, maxMessages: 6, intervalSeconds: 5 },
    duplicates: { enabled: true, action: 'warn', muteMinutes: 10, maxDuplicates: 3, intervalSeconds: 30 },
    mentions: { enabled: true, action: 'mute', muteMinutes: 30, maxMentions: 6 },
    caps: { enabled: false, action: 'delete', muteMinutes: 5, minLength: 12, maxPercent: 75 },
    badWords: { enabled: false, action: 'warn', muteMinutes: 10, words: [], wholeWordsOnly: true },
    links: { enabled: false, action: 'delete', muteMinutes: 5, allowedDomains: [], blockInvitesOnly: false },
    escalation: [
      { warnings: 3, action: 'mute', muteMinutes: 60 },
      { warnings: 5, action: 'kick', muteMinutes: 60 },
    ],
  },
  welcome: {
    enabled: false,
    channelId: null,
    message:
      'Welcome to **{server}**, {user}! You are member no. {memberCount}. 🎉\n\nGreat to have you here. Please read the rules and have fun!',
    imageUrl: '',
    card: {
      enabled: true,
      background: 'gradient',
      backgroundColor: 0x2b1d5c,
      gradientTo: 0x0f0c1d,
      backgroundImage: null,
      overlayOpacity: 35,
      accentColor: 0xffffff,
      textColor: 0xffffff,
      title: '{user.name} joined',
      subtitle: 'Member #{memberCount}',
    },
    dmEnabled: false,
    dmMessage: 'Hey {user.name}, welcome to {server}!',
    inviteRoomIds: [],
    goodbyeEnabled: false,
    goodbyeChannelId: null,
    goodbyeMessage: '**{user.name}** left {server}. 👋',
  },
  leveling: {
    enabled: false,
    xpMin: 15,
    xpMax: 25,
    cooldownSeconds: 60,
    announce: 'current',
    announceChannelId: null,
    levelUpMessage: 'GG {user}, you reached **level {level}**! 🚀',
    rewards: [],
    noXpUserIds: [],
    noXpChannelIds: [],
    cardAccentColor: ACCENT,
  },
  tickets: {
    enabled: false,
    categoryId: null,
    supportUserIds: [],
    inviteMods: true,
    panelChannelId: null,
    panelText: '### Support\nReact with 🎫 to open a ticket. The team will get back to you as soon as possible.',
    panelImageUrl: '',
    panelEmoji: '🎫',
    openMessage:
      'Hello {user}! Describe your issue, the team will be with you shortly.\nReact with 🔒 or write `{prefix}close` to close the ticket.',
    closeEmoji: '🔒',
    maxOpenPerUser: 1,
    transcriptChannelId: null,
    namePattern: 'ticket-{number}',
  },
  starboard: {
    enabled: false,
    channelId: null,
    emoji: '⭐',
    threshold: 3,
    allowSelfStar: false,
    ignoredChannelIds: [],
  },
  polls: { enabled: true, everyoneCanCreate: false },
  giveaways: { enabled: true, emoji: '🎉' },
  reminders: { enabled: true, maxPerUser: 10 },
  customCommands: { enabled: true },
  guard: {
    enabled: false,
    modChannelId: null,
    pingUserIds: [],
    pingRoom: false,
    flagTags: ['loli', 'shota'],
    threshold: 0.35,
    deleteOnHit: true,
    quarantine: false,
    scanLinks: true,
    ignoredChannelIds: [],
  },
  inactivity: {
    enabled: false,
    days: 90,
    warn: true,
    warnDays: 7,
    warnMessage:
      'Hello {user.name}, you have not been active in **{server}** for {idle} days.\n\nIf you want to stay, send a message in one of the rooms or react to one by **{deadline}**. Otherwise I will remove you automatically.',
    exemptUserIds: [],
  },
  policy: { enabled: false, banUsers: true, serverAcl: true, redactOnBan: true },
});

// Legt gespeicherte (evtl. ältere) Daten über die Standardwerte, damit neue Felder nie fehlen.
export function mergeWithDefaults(stored: unknown): GuildSettings {
  return deepMerge(defaultSettings(), stored) as GuildSettings;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function deepMerge(base: unknown, patch: unknown): unknown {
  if (!isPlainObject(base) || !isPlainObject(patch)) {
    if (patch === undefined) return base;
    // Typen müssen zusammenpassen, sonst bleibt der Standardwert
    if (Array.isArray(base) !== Array.isArray(patch)) return base;
    if (base !== null && patch !== null && typeof base !== typeof patch) return base;
    return patch;
  }
  const out: Record<string, unknown> = { ...base };
  for (const key of Object.keys(base)) {
    out[key] = deepMerge(base[key], patch[key]);
  }
  return out;
}
