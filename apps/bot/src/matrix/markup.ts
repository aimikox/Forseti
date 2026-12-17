import type { AllowedMentions, CreateMessageBody, MatrixId, MessageBox } from './types.js';

export interface NameResolver {
  user(id: MatrixId): string;
  room(id: MatrixId): string;
}

const USER_TOKEN = /<@!?(@[^\s<>:]+:[^\s<>]+)>/g;
const ROOM_PING = /(^|[^\w@.])@room\b/;

export const escapeHtml = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

export const matrixTo = (id: string, eventId?: string, via: string[] = []): string =>
  `https://matrix.to/#/${encodeURIComponent(id)}${eventId ? `/${encodeURIComponent(eventId)}` : ''}${via.length ? `?${via.map((v) => `via=${encodeURIComponent(v)}`).join('&')}` : ''}`;

// Zeitstempel

const timeZone = (): string | undefined => process.env.TZ || undefined;

function relative(ms: number, now: number): string {
  const diff = ms - now;
  const abs = Math.abs(diff);
  const rtf = new Intl.RelativeTimeFormat('en-GB', { numeric: 'auto' });
  const units: [Intl.RelativeTimeFormatUnit, number][] = [
    ['year', 31_536_000_000],
    ['month', 2_592_000_000],
    ['week', 604_800_000],
    ['day', 86_400_000],
    ['hour', 3_600_000],
    ['minute', 60_000],
  ];
  for (const [unit, size] of units) if (abs >= size) return rtf.format(Math.round(diff / size), unit);
  return rtf.format(Math.round(diff / 1000), 'second');
}

// Matrix kennt keine mitlaufenden Zeitstempel, deshalb kommt bei relativen Angaben immer das Datum dazu.
export function formatTimestamp(ms: number, style = 'f', now = Date.now()): string {
  const fmt = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-GB', { timeZone: timeZone(), ...o }).format(ms);
  switch (style) {
    case 'd':
      return fmt({ dateStyle: 'medium' });
    case 'D':
      return fmt({ dateStyle: 'long' });
    case 't':
    case 'T':
      return fmt({ timeStyle: style === 't' ? 'short' : 'medium' });
    case 'R':
      return `${relative(ms, now)} (${fmt({ dateStyle: 'short', timeStyle: 'short' })})`;
    default:
      return fmt({ dateStyle: 'long', timeStyle: 'short' });
  }
}

const TIME_TOKEN = /<t:(\d{1,13})(?::([tTdDfFR]))?>/g;

// Markdown → Klartext / HTML

export function toPlain(text: string, names: NameResolver): string {
  return text
    .replace(TIME_TOKEN, (_, s: string, style?: string) => formatTimestamp(Number(s) * 1000, style))
    .replace(USER_TOKEN, (_, id: string) => names.user(id))
    .replace(/<#([^\s<>]+)>/g, (_, id: string) => `#${names.room(id).replace(/^#/, '')}`);
}

const SAFE_LINK = /^(?:https?:\/\/|mailto:|matrix:)[^\s"'<>]+$/i;

function inline(text: string, names: NameResolver): string {
  // Fertige HTML-Stücke parken, damit Markdown-Regeln sie nicht noch einmal anfassen.
  const slots: string[] = [];
  const park = (html: string): string => `\u0001${slots.push(html) - 1}\u0002`;

  // \u0001 und \u0002 markieren geparkte HTML-Stücke, deshalb dürfen sie im Eingabetext nicht vorkommen
  // biome-ignore lint/suspicious/noControlCharactersInRegex: Platzhalter-Zeichen, siehe park()
  let s = text.replace(/[\u0001\u0002]/g, '');
  s = s.replace(/(`+)([^`]|[^`][\s\S]*?[^`])\1/g, (_, _t: string, code: string) => park(`<code>${escapeHtml(code)}</code>`));
  s = s.replace(TIME_TOKEN, (_, sec: string, style?: string) => formatTimestamp(Number(sec) * 1000, style));
  s = s.replace(USER_TOKEN, (_, id: string) => park(`<a href="${matrixTo(id)}">${escapeHtml(names.user(id))}</a>`));
  s = s.replace(/<#([!#][^\s<>]+)>/g, (_, id: string) =>
    park(`<a href="${matrixTo(id)}">${escapeHtml(`#${names.room(id).replace(/^#/, '')}`)}</a>`),
  );
  s = s.replace(/\[([^\]\n]+)\]\(<?([^\s()<>]+(?:\([^\s()]*\)[^\s()<>]*)?)>?\)/g, (whole, label: string, url: string) =>
    SAFE_LINK.test(url) ? park(`<a href="${escapeHtml(url)}">${emphasis(escapeHtml(label))}</a>`) : whole,
  );
  s = s.replace(
    // biome-ignore lint/suspicious/noControlCharactersInRegex: geparkte Stücke nicht in Links ziehen
    /<(https?:\/\/[^\s<>]+)>|(https?:\/\/[^\s<>\u0001\u0002]*[^\s<>\u0001\u0002.,;:!?'")\]*_~|])/g,
    (_, a?: string, b?: string) => {
      const url = a ?? b!;
      return park(`<a href="${escapeHtml(url)}">${escapeHtml(url)}</a>`);
    },
  );
  s = emphasis(escapeHtml(s));
  for (let i = 0; i < 3 && s.includes('\u0001'); i++) {
    // biome-ignore lint/suspicious/noControlCharactersInRegex: Platzhalter-Zeichen, siehe park()
    s = s.replace(/\u0001(\d+)\u0002/g, (_, n: string) => slots[Number(n)] ?? '');
  }
  return s;
}

function emphasis(s: string): string {
  return s
    .replace(/\*\*\*(?=\S)([\s\S]+?)(?<=\S)\*\*\*/g, '<strong><em>$1</em></strong>')
    .replace(/\*\*(?=\S)([\s\S]+?)(?<=\S)\*\*/g, '<strong>$1</strong>')
    .replace(/__(?=\S)([\s\S]+?)(?<=\S)__/g, '<u>$1</u>')
    .replace(/(?<![\w*])\*(?=[^\s*])([^*\n]+?)(?<=\S)\*(?![\w*])/g, '<em>$1</em>')
    .replace(/(?<![\w_])_(?=[^\s_])([^_\n]+?)(?<=\S)_(?![\w_])/g, '<em>$1</em>')
    .replace(/~~(?=\S)([\s\S]+?)(?<=\S)~~/g, '<del>$1</del>')
    .replace(/\|\|(?=\S)([\s\S]+?)(?<=\S)\|\|/g, '<span data-mx-spoiler>$1</span>');
}

export function toHtml(text: string, names: NameResolver): string {
  const out: string[] = [];
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  let para: string[] = [];
  const flush = () => {
    if (para.length) out.push(inline(para.join('\n'), names).replace(/\n/g, '<br>'));
    para = [];
  };
  const block = (html: string) => {
    flush();
    out.push(html);
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const fence = /^```([\w+-]*)\s*$/.exec(line);
    if (fence) {
      const end = lines.findIndex((l, j) => j > i && /^```\s*$/.test(l));
      if (end > 0) {
        const code = lines.slice(i + 1, end).join('\n');
        block(`<pre><code${fence[1] ? ` class="language-${fence[1]}"` : ''}>${escapeHtml(code)}</code></pre>`);
        i = end;
        continue;
      }
    }
    const heading = /^(#{1,3})\s+(\S.*)$/.exec(line);
    if (heading) {
      block(`<h${heading[1]!.length + 2}>${inline(heading[2]!, names)}</h${heading[1]!.length + 2}>`);
      continue;
    }
    if (/^>\s?/.test(line)) {
      const quote: string[] = [];
      for (; i < lines.length && /^>\s?/.test(lines[i]!); i++) quote.push(lines[i]!.replace(/^>\s?/, ''));
      i--;
      block(`<blockquote>${inline(quote.join('\n'), names).replace(/\n/g, '<br>')}</blockquote>`);
      continue;
    }
    if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      block('<hr>');
      continue;
    }
    const bullet = /^\s*[-*]\s+(?=\S)/;
    const numbered = /^\s*(\d{1,9})[.)]\s+(?=\S)/;
    const marker = bullet.test(line) ? bullet : numbered.test(line) ? numbered : null;
    if (marker) {
      const start = Number(marker.exec(line)![1] ?? 1);
      const items: string[] = [];
      for (; i < lines.length && marker.test(lines[i]!); i++) items.push(`<li>${inline(lines[i]!.replace(marker, ''), names)}</li>`);
      i--;
      block(marker === bullet ? `<ul>${items.join('')}</ul>` : `<ol${start === 1 ? '' : ` start="${start}"`}>${items.join('')}</ol>`);
      continue;
    }
    para.push(line);
  }
  flush();
  return out.join('');
}

// Kästen

const hex = (n: number) => `#${(n & 0xffffff).toString(16).padStart(6, '0')}`;

function readable(color: number | undefined): boolean {
  if (color === undefined) return false;
  const lum = (0.299 * ((color >> 16) & 255) + 0.587 * ((color >> 8) & 255) + 0.114 * (color & 255)) / 255;
  return lum > 0.22 && lum < 0.85;
}

export function boxToHtml(e: MessageBox, names: NameResolver, images: Map<string, string>): string {
  const img = (url: string | undefined, attrs: string) => {
    const mxc = url && images.get(url);
    return mxc ? `<img src="${escapeHtml(mxc)}" alt="" ${attrs}>` : '';
  };
  const link = (label: string, url: string | undefined) =>
    url && SAFE_LINK.test(url) ? `<a href="${escapeHtml(url)}">${label}</a>` : label;
  const parts: string[] = [];
  if (e.author?.name)
    parts.push(`<p>${img(e.author.icon_url, 'height="20"')} <strong>${link(escapeHtml(e.author.name), e.author.url)}</strong></p>`);
  if (e.title) {
    const title = link(inline(e.title, names), e.url);
    parts.push(`<h4>${readable(e.color) ? `<font data-mx-color="${hex(e.color!)}" color="${hex(e.color!)}">${title}</font>` : title}</h4>`);
  }
  if (e.thumbnail) parts.push(img(e.thumbnail.url, 'height="80"'));
  if (e.description) parts.push(`<p>${toHtml(e.description, names)}</p>`);
  for (const f of e.fields ?? []) {
    const name = f.name.trim() && f.name !== '​' ? `<strong>${inline(f.name, names)}</strong><br>` : '';
    parts.push(`<p>${name}${toHtml(f.value, names)}</p>`);
  }
  if (e.image) parts.push(`<p>${img(e.image.url, 'height="300"')}</p>`);
  const foot = [e.footer?.text ? escapeHtml(e.footer.text) : '', e.timestamp ? formatTimestamp(Date.parse(e.timestamp), 'f') : '']
    .filter(Boolean)
    .join(' · ');
  if (foot) parts.push(`<p><sub>${img(e.footer?.icon_url, 'height="16"')}${foot}</sub></p>`);
  return `<blockquote>${parts.filter(Boolean).join('')}</blockquote>`;
}

export function boxToPlain(e: MessageBox, names: NameResolver): string {
  const lines: string[] = [];
  if (e.author?.name) lines.push(e.author.name);
  if (e.title) lines.push(toPlain(e.title, names) + (e.url ? ` (${e.url})` : ''));
  if (e.description) lines.push(toPlain(e.description, names));
  for (const f of e.fields ?? []) lines.push(`${toPlain(f.name, names).replace(/​/g, '')}: ${toPlain(f.value, names)}`.replace(/^: /, ''));
  if (e.footer?.text) lines.push(e.footer.text);
  return lines
    .map((l) =>
      l
        .split('\n')
        .map((x) => `> ${x}`)
        .join('\n'),
    )
    .join('\n');
}

// Nachrichten-Inhalt

export function resolveMentions(content: string, allowed: AllowedMentions | undefined): { user_ids: MatrixId[]; room: boolean } {
  const parse = allowed?.parse ?? [];
  const ids = new Set<MatrixId>();
  for (const [, id] of content.matchAll(USER_TOKEN)) if (parse.includes('users') || allowed?.users?.includes(id!)) ids.add(id!);
  return { user_ids: [...ids], room: parse.includes('room') && ROOM_PING.test(content) };
}

export interface TextContent {
  msgtype: 'm.text' | 'm.notice';
  body: string;
  format?: 'org.matrix.custom.html';
  formatted_body?: string;
  'm.mentions': { user_ids?: MatrixId[]; room?: boolean };
}

// Baut den Inhalt einer Textnachricht. Normale Bot-Antworten sind `m.notice` (so reagieren andere Bots nicht
// darauf). Soll jemand angepingt werden, muss es `m.text` sein: Clients unterdrücken Pings in Notices.
export function buildTextContent(
  body: CreateMessageBody,
  names: NameResolver,
  images: Map<string, string>,
  forceText = false,
): TextContent | null {
  const content = body.content?.trim() ?? '';
  const boxes = body.boxes ?? [];
  if (!content && !boxes.length) return null;
  const mentions = resolveMentions(content, body.allowed_mentions);
  const plain = [content ? toPlain(content, names) : '', ...boxes.map((e) => boxToPlain(e, names))].filter(Boolean).join('\n');
  const html = [content ? toHtml(content, names) : '', ...boxes.map((e) => boxToHtml(e, names, images))]
    .filter(Boolean)
    .join(content && boxes.length ? '<br>' : '');
  const pings = mentions.user_ids.length > 0 || mentions.room;
  return {
    msgtype: body.msgtype ?? (pings || forceText ? 'm.text' : 'm.notice'),
    body: plain || ' ',
    format: 'org.matrix.custom.html',
    formatted_body: html,
    'm.mentions': { ...(mentions.user_ids.length ? { user_ids: mentions.user_ids } : {}), ...(mentions.room ? { room: true } : {}) },
  };
}

// Eingehende Nachrichten

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function decodeEntities(s: string): string {
  return s.replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|(\w{2,6}));/gi, (whole, dec?: string, hx?: string, named?: string) => {
    if (named) return ENTITIES[named.toLowerCase()] ?? whole;
    const cp = dec ? Number(dec) : parseInt(hx!, 16);
    return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : whole;
  });
}

export function parseMatrixTo(url: string): { id: string; eventId?: string } | null {
  const m = /^https?:\/\/matrix\.to\/#\/([^/?#\s]+)(?:\/([^?#\s]+))?/i.exec(url);
  if (!m) return null;
  try {
    const id = decodeURIComponent(m[1]!);
    if (!/^[@#!]/.test(id)) return null;
    return { id, eventId: m[2] ? decodeURIComponent(m[2]) : undefined };
  } catch {
    return null;
  }
}

// Wandelt HTML eines Clients in die interne Textform. Wird nur benutzt, wenn darin Erwähnungen („Pills“)
// stecken, sonst ist der Klartext-`body` die bessere Quelle.
export function htmlToInternal(html: string, knownRoom: (idOrAlias: string) => MatrixId | undefined): string {
  const text = html
    .replace(/<mx-reply>[\s\S]*?<\/mx-reply>/gi, '')
    .replace(/<a\s[^>]*?href\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>([\s\S]*?)<\/a>/gi, (_, a?: string, b?: string, label = '') => {
      const href = decodeEntities(a ?? b ?? '');
      const ref = parseMatrixTo(href);
      if (ref?.id.startsWith('@')) return `&lt;@${ref.id}&gt;`;
      if (ref && !ref.eventId) {
        const room = knownRoom(ref.id);
        if (room) return `&lt;#${room}&gt;`;
      }
      const plain = label.replace(/<[^>]+>/g, '').trim();
      return plain && decodeEntities(plain) !== href ? `${plain} (${a ?? b})` : (a ?? b ?? '');
    })
    .replace(/<(strong|b)>([\s\S]*?)<\/\1>/gi, '**$2**')
    .replace(/<(em|i)>([\s\S]*?)<\/\1>/gi, '*$2*')
    .replace(/<(del|s)>([\s\S]*?)<\/\1>/gi, '~~$2~~')
    .replace(/<\/?code[^>]*>/gi, '`')
    .replace(/<li[^>]*>/gi, '\n- ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|h[1-6]|blockquote|pre|ul|ol)>/gi, '\n')
    .replace(/<[^>]+>/g, '');
  return decodeEntities(text).trim();
}

export function stripReplyFallback(body: string): string {
  if (!/^> (?:\* )?<@[^>]+>/.test(body)) return body;
  const lines = body.split('\n');
  let i = 0;
  while (i < lines.length && lines[i]!.startsWith('> ')) i++;
  if (lines[i] === '') i++;
  return lines.slice(i).join('\n');
}
