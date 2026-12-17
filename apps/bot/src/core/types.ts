import type { GuildSettings, SettingsSection } from '@forseti/shared';
import type {
  ApiMessage,
  ApiUser,
  CreateMessageBody,
  MatrixEvent,
  MemberAddEvent,
  MemberRemoveEvent,
  MessageCreateEvent,
  MessageDeleteEvent,
  ReactionEvent,
} from '../matrix/types.js';
import type { Bot } from './bot.js';

// admin = BOT_OWNER_IDS and the bot admins from the dashboard (policy lists, takedowns)
export type PermissionLevel = 'everyone' | 'mod' | 'admin';

export interface CommandContext {
  bot: Bot;
  message: MessageCreateEvent;
  guildId: string;
  channelId: string;
  author: ApiUser;
  args: string[];
  rest: string;
  settings: GuildSettings;
  prefix: string;
  commandName: string;
  isMod: boolean;
  reply(content: string | CreateMessageBody): Promise<ApiMessage | undefined>;
}

export interface Command {
  name: string;
  aliases?: string[];
  description: string;
  usage?: string;
  category: string;
  permission: PermissionLevel;
  module?: SettingsSection;
  run(ctx: CommandContext): Promise<void>;
}

export interface MessageEventContext {
  message: MessageCreateEvent;
  guildId: string;
  settings: GuildSettings;
  isMod: boolean;
  outside?: boolean;
}

export interface BotModule {
  readonly name: string;
  commands?: Command[];
  // Return true to stop further processing (commands, XP)
  onMessage?(ctx: MessageEventContext): Promise<boolean | undefined>;
  onRawMessage?(message: MessageCreateEvent, update: boolean): void;
  onActivity?(guildId: string, userId: string, at: number): void;
  afterMessage?(ctx: MessageEventContext): Promise<void>;
  onMessageDelete?(e: MessageDeleteEvent): Promise<void>;
  onMemberAdd?(e: MemberAddEvent): Promise<void>;
  onMemberRemove?(e: MemberRemoveEvent): Promise<void>;
  onReactionAdd?(e: ReactionEvent & { guild_id: string }): Promise<void>;
  onReactionRemove?(e: ReactionEvent & { guild_id: string }): Promise<void>;
  onTick?(now: number): Promise<void>;
  onReady?(): Promise<void>;
  // State event in any room of the bot (except memberships)
  onRoomState?(roomId: string, ev: MatrixEvent): void;
  onRoomLeave?(roomId: string): void;
  // Someone joined a room of a space (or was invited / knocks). true = was sanctioned, don't welcome.
  onMembership?(guildId: string, roomId: string, userId: string, membership: string): Promise<boolean>;
}

export type { ApiMessage };
