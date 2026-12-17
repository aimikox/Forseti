import { EVENT_ID_RE, ROOM_ID_RE, USER_ID_RE } from '@forseti/shared';
import { parseMatrixTo } from '../matrix/markup.js';
import type { ApiReaction } from '../matrix/types.js';

export const COLORS = {
  accent: 0x6c5ce7,
  success: 0x2ecc71,
  warning: 0xf1c40f,
  danger: 0xe74c3c,
  info: 0x3498db,
  gold: 0xf5b301,
} as const;

export const mention = {
  user: (id: string) => `<@${id}>`,
  channel: (id: string) => `<#${id}>`,
};

export function parseUserId(input: string | undefined): string | null {
  if (!input) return null;
  const id = /^<@!?(@.+)>$/.exec(input)?.[1] ?? parseMatrixTo(input)?.id ?? input;
  return USER_ID_RE.test(id) ? id : null;
}

export function parseChannelId(input: string | undefined): string | null {
  if (!input) return null;
  const id = /^<#(.+)>$/.exec(input)?.[1] ?? parseMatrixTo(input)?.id ?? input;
  return ROOM_ID_RE.test(id) ? id : null;
}

export function parseMessageId(input: string | undefined): string | null {
  if (!input) return null;
  const id = parseMatrixTo(input.replace(/^<|>$/g, ''))?.eventId ?? input;
  return EVENT_ID_RE.test(id) ? id : null;
}

export function emojiMatches(configured: string, emoji: { name: string | null }): boolean {
  return stripVariation(configured.trim()) === stripVariation(emoji.name ?? '');
}

const VARIATION_SELECTOR = String.fromCharCode(0xfe0f);

function stripVariation(s: string): string {
  return s.split(VARIATION_SELECTOR).join('');
}

export function countReaction(reactions: ApiReaction[] | undefined, configured: string): number {
  return reactions?.find((r) => emojiMatches(configured, r.emoji))?.count ?? 0;
}

export type TemplateVars = Record<string, string | number | undefined>;

export function renderTemplate(template: string, vars: TemplateVars): string {
  return template.replace(/\{([\w.]+)(?::([^{}]*))?\}/g, (whole, key: string, arg?: string) => {
    if (key === 'random' && arg !== undefined) {
      const options = arg.split('|');
      return options[Math.floor(Math.random() * options.length)] ?? '';
    }
    if (key === 'range' && arg !== undefined) {
      const [min, max] = arg.split('-').map(Number);
      if (Number.isFinite(min) && Number.isFinite(max)) {
        return String(Math.floor(Math.random() * (max! - min! + 1)) + min!);
      }
    }
    const value = vars[key];
    return value === undefined ? whole : String(value);
  });
}

// Überspringt Code, Links und fertige Erwähnungen; trifft sonst ganze Matrix-IDs.
const PLAIN_USER = /`[^`]*`|https?:\/\/\S+|<@[^\s>]*>|(?<![\w.@/:=+-])(@(?!room:)[\w.=/+-]+:[\w-]+(?:\.[\w-]+)*(?::\d{1,5})?)/g;

// Wie `renderTemplate`, für Nachrichtentexte aus dem Dashboard: Eine ausgeschriebene Matrix-ID
// (@name:server.tld) wird zur echten Erwähnung. Nur im eingestellten Text, nicht in eingesetzten Werten,
// sonst könnte jeder über {args} Leute anpingen.
export function renderText(template: string, vars: TemplateVars): string {
  return renderTemplate(
    template.replace(PLAIN_USER, (whole, id?: string) => (id ? mention.user(id) : whole)),
    vars,
  );
}

/** 1 vote, 2 votes */
export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

export function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

const IMAGE_URL = /^(?:https?|mxc):\/\/\S+$/i;

export function imageUrl(template: string, vars: TemplateVars): string | undefined {
  const url = renderTemplate(template, vars).trim();
  return IMAGE_URL.test(url) ? url : undefined;
}

export const NUMBER_EMOJIS = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣', '7️⃣', '8️⃣', '9️⃣', '🔟'];

export function progressBar(value: number, max: number, width = 12): string {
  const ratio = max > 0 ? Math.min(1, Math.max(0, value / max)) : 0;
  const filled = Math.round(ratio * width);
  return '█'.repeat(filled) + '░'.repeat(width - filled);
}

export function splitArgs(input: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|“([^”]*)”|„([^“”]*)[“”]|(\S+)/g;
  for (const m of input.matchAll(re)) out.push(m[1] ?? m[2] ?? m[3] ?? m[4] ?? '');
  return out;
}
