//
//

export type MatrixId = string;

export interface ApiUser {
  id: MatrixId;
  username: string;
  global_name?: string | null;
  avatar?: string | null;
  bot?: boolean;
}

export interface ApiChannel {
  id: MatrixId;
  type: number;
  guild_id?: MatrixId;
  name?: string;
  parent_id?: MatrixId | null;
  position?: number;
  topic?: string | null;
}

export interface ApiEmoji {
  id?: string | null;
  name: string | null;
}

export interface ApiReaction {
  emoji: ApiEmoji;
  count: number;
  me?: boolean;
}

export interface EncryptedFile {
  url: string;
  key: Record<string, unknown>;
  iv: string;
  hashes: Record<string, string>;
  v?: string;
}

export interface ApiAttachment {
  id: string;
  filename: string;
  content_type?: string;
  size: number;
  url: string;
  file?: EncryptedFile;
  width?: number | null;
  height?: number | null;
}

export interface MessageBox {
  title?: string;
  description?: string;
  url?: string;
  timestamp?: string;
  color?: number;
  footer?: { text: string; icon_url?: string };
  image?: { url: string };
  thumbnail?: { url: string };
  author?: { name: string; url?: string; icon_url?: string };
  fields?: { name: string; value: string; inline?: boolean }[];
}

export interface MessageReference {
  message_id?: MatrixId;
  channel_id?: MatrixId;
  guild_id?: MatrixId;
  thread_id?: MatrixId;
}

export interface ApiMessage {
  id: MatrixId;
  channel_id: MatrixId;
  guild_id?: MatrixId;
  author: ApiUser;
  content: string;
  formatted_text?: string;
  timestamp: string;
  edited_timestamp?: string | null;
  edit_id?: MatrixId;
  mentions?: ApiUser[];
  mention_room?: boolean;
  attachments?: ApiAttachment[];
  boxes?: MessageBox[];
  reactions?: ApiReaction[];
  message_reference?: MessageReference;
  companion_ids?: MatrixId[];
}

export interface AllowedMentions {
  parse?: ('users' | 'room')[];
  users?: MatrixId[];
  replied_user?: boolean;
}

export interface CreateMessageBody {
  content?: string;
  boxes?: MessageBox[];
  image?: string;
  message_reference?: MessageReference;
  allowed_mentions?: AllowedMentions;
  // Nachrichtentyp erzwingen; sonst `m.notice`, außer es wird jemand erwähnt
  msgtype?: 'm.text' | 'm.notice';
}

export interface FileUpload {
  name: string;
  data: Buffer | Uint8Array;
  contentType?: string;
}

// Ereignisse für die Module

export type MessageCreateEvent = ApiMessage;

export interface MemberAddEvent {
  guild_id: MatrixId;
  user: ApiUser;
}

export interface MemberRemoveEvent {
  guild_id: MatrixId;
  user: { id: MatrixId; username?: string; avatar?: string | null };
}

export interface ReactionEvent {
  user_id: MatrixId;
  channel_id: MatrixId;
  message_id: MatrixId;
  guild_id?: MatrixId;
  emoji: ApiEmoji;
}

export interface MessageDeleteEvent {
  id: MatrixId;
  channel_id: MatrixId;
  guild_id?: MatrixId;
}

export const ChannelType = { Text: 0, Category: 4 } as const;

// Matrix-Rohdaten

export type Json = Record<string, unknown>;

export interface MatrixEvent {
  type: string;
  event_id: string;
  sender: string;
  room_id?: string;
  state_key?: string;
  origin_server_ts: number;
  content: Json;
  redacts?: string;
  unsigned?: Json & { prev_content?: Json; redacted_because?: unknown; 'm.relations'?: Json };
}

export interface SyncResponse {
  next_batch: string;
  account_data?: { events?: { type: string; content: Json }[] };
  to_device?: { events?: Json[] };
  device_lists?: { changed?: string[]; left?: string[] };
  device_one_time_keys_count?: Record<string, number>;
  device_unused_fallback_key_types?: string[];
  rooms?: {
    join?: Record<
      string,
      {
        summary?: { 'm.joined_member_count'?: number; 'm.invited_member_count'?: number };
        state?: { events?: MatrixEvent[] };
        timeline?: { events?: MatrixEvent[]; limited?: boolean; prev_batch?: string };
      }
    >;
    invite?: Record<string, { invite_state?: { events?: MatrixEvent[] } }>;
    leave?: Record<string, unknown>;
  };
}
