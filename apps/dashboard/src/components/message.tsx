import { MAX_MESSAGE } from '@forseti/shared';
import { AtSign, Bold, Code, Heading, Italic, Link2, List, ListOrdered, type LucideIcon, Minus, Quote, Strikethrough } from 'lucide-react';
import { Fragment, type ReactNode, useRef } from 'react';
import { useGuild } from '../context';
import { fmtTime, t } from '../i18n';
import { roomLabel, useRoomGroups } from './pickers';
import { Field, TextInput } from './ui';

export function usePreviewVars(): Record<string, string> {
  const { meta } = useGuild();
  return {
    user: `@${t('Neuling')}`,
    'user.name': t('Neuling'),
    'user.id': '@neuling:server.tld',
    server: meta?.guild.name ?? t('Mein Space'),
    'server.icon': meta?.guild.iconUrl ?? '',
    memberCount: String(meta?.guild.memberCount ?? 42),
    level: '5',
    channel: `#${t('allgemein')}`,
    args: t('Argumente'),
    target: `@${t('Jemand')}`,
    'target.name': t('Jemand'),
    prefix: '!',
    number: '0007',
    uses: '12',
  };
}

export function applyVars(text: string, vars: Record<string, string>): string {
  return text.replace(/\{([\w.]+)(?::([^{}]*))?\}/g, (whole, key: string, arg?: string) => {
    if (key === 'random' && arg) return arg.split('|')[0] ?? '';
    if (key === 'range' && arg) return arg.split('-')[0] ?? '';
    return vars[key] ?? whole;
  });
}

// Markdown (the way the bot translates it into Matrix HTML)

type Resolve = (kind: '@' | '#', id: string) => string;

export function Markdown({ text }: { text: string }) {
  const { meta } = useGuild();
  const resolve: Resolve = (kind, id) => {
    if (kind === '#') return roomLabel(meta?.channels.find((c) => c.id === id)?.name ?? t('Raum'));
    return `@${/^@([^:]+):/.exec(id)?.[1] ?? t('Nutzer')}`;
  };
  return <>{renderBlocks(text, resolve)}</>;
}

const withBreaks = (lines: string[], resolve: Resolve): ReactNode =>
  lines.map((line, i) => (
    <Fragment key={i}>
      {i > 0 && <br />}
      {renderInline(line, resolve)}
    </Fragment>
  ));

const BULLET = /^\s*[-*]\s+(?=\S)/;
const NUMBERED = /^\s*(\d{1,9})[.)]\s+(?=\S)/;

function renderBlocks(text: string, resolve: Resolve): ReactNode[] {
  const out: ReactNode[] = [];
  const lines = text.split('\n');
  let para: string[] = [];
  const flush = () => {
    if (para.length) out.push(<div key={out.length}>{withBreaks(para, resolve)}</div>);
    para = [];
  };
  const take = (i: number, re: RegExp) => {
    let end = i;
    while (end < lines.length && re.test(lines[end]!)) end++;
    return { items: lines.slice(i, end).map((l) => l.replace(re, '')), last: end - 1 };
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const fenceEnd = /^```[\w+-]*\s*$/.test(line) ? lines.findIndex((l, j) => j > i && /^```\s*$/.test(l)) : -1;
    const heading = /^(#{1,3})\s+(\S.*)$/.exec(line);
    if (fenceEnd > 0) {
      flush();
      out.push(<pre key={out.length}>{lines.slice(i + 1, fenceEnd).join('\n')}</pre>);
      i = fenceEnd;
    } else if (heading) {
      flush();
      out.push(
        <div key={out.length} className={`md-h md-h${heading[1]!.length}`}>
          {renderInline(heading[2]!, resolve)}
        </div>,
      );
    } else if (/^>\s?/.test(line)) {
      flush();
      const { items, last } = take(i, /^>\s?/);
      out.push(
        <div key={out.length} className="md-quote">
          {withBreaks(items, resolve)}
        </div>,
      );
      i = last;
    } else if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      flush();
      out.push(<hr key={out.length} />);
    } else if (BULLET.test(line) || NUMBERED.test(line)) {
      flush();
      const numbered = !BULLET.test(line);
      const start = numbered ? Number(NUMBERED.exec(line)![1]) : 1;
      const { items, last } = take(i, numbered ? NUMBERED : BULLET);
      const children = items.map((item, j) => <li key={j}>{renderInline(item, resolve)}</li>);
      out.push(
        numbered ? (
          <ol key={out.length} start={start}>
            {children}
          </ol>
        ) : (
          <ul key={out.length}>{children}</ul>
        ),
      );
      i = last;
    } else para.push(line);
  }
  flush();
  return out;
}

const INLINE =
  /(`[^`]+`|\[[^\]\n]+\]\(https?:\/\/[^)\s]+\)|https?:\/\/[^\s<>]+[^\s<>.,;:!?'")\]*_~]|<@@[^\s<>]+>|<#![^\s<>]+>|<t:\d+(?::\w)?>|\*\*(?=\S).+?(?<=\S)\*\*|__(?=\S).+?(?<=\S)__|~~(?=\S).+?(?<=\S)~~|\|\|(?=\S).+?(?<=\S)\|\||(?<![\w*])\*(?=[^\s*])[^*]+?(?<=\S)\*(?![\w*])|(?<![\w_])_(?=[^\s_])[^_]+?(?<=\S)_(?![\w_])|(?<![\w@.])@[\p{L}\p{N}._=/+-]+:[\w-]+(?:\.[\w-]+)*|(?<![\w@.])@[\p{L}\p{N}_-]+|(?<![\w#&])#[\p{L}\p{N}_-]+)/gu;

function renderInline(text: string, resolve: Resolve): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let k = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const tok = m[0];
    const key = k++;
    const inner = (n: number) => renderInline(tok.slice(n, -n), resolve);
    const link = /^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/.exec(tok);
    if (tok.startsWith('`')) out.push(<code key={key}>{tok.slice(1, -1)}</code>);
    else if (link || /^https?:/.test(tok))
      out.push(
        <a key={key} className="md-link" href={link ? link[2] : tok} target="_blank" rel="noopener noreferrer">
          {link ? link[1] : tok}
        </a>,
      );
    else if (tok.startsWith('<t:'))
      out.push(
        <span key={key} className="md-time">
          {t('in 1 Stunde')}
        </span>,
      );
    else if (tok.startsWith('<'))
      out.push(
        <span key={key} className="md-mention">
          {resolve(tok[1] as '@' | '#', tok.slice(2, -1))}
        </span>,
      );
    else if (tok.startsWith('**')) out.push(<strong key={key}>{inner(2)}</strong>);
    else if (tok.startsWith('__')) out.push(<u key={key}>{inner(2)}</u>);
    else if (tok.startsWith('~~')) out.push(<s key={key}>{inner(2)}</s>);
    else if (tok.startsWith('||'))
      out.push(
        <span key={key} className="md-spoiler">
          {inner(2)}
        </span>,
      );
    else if (tok.startsWith('*') || tok.startsWith('_')) out.push(<em key={key}>{inner(1)}</em>);
    else
      out.push(
        <span key={key} className="md-mention">
          {tok.replace(/^(@[^:]+):.+$/, '$1')}
        </span>,
      );
    last = m.index + tok.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

// Preview

function imageSrc(link: string): string | null {
  const url = link.trim();
  const mxc = /^mxc:\/\/([^/\s]+)\/([^/\s?#]+)$/i.exec(url);
  if (mxc) return `/api/media/${encodeURIComponent(mxc[1]!)}/${encodeURIComponent(mxc[2]!)}`;
  return /^(?:https?:\/\/|\/api\/media\/)\S+$/i.test(url) ? url : null;
}

export function MessagePreview({
  content,
  imageUrl,
  vars,
  reactions,
  notice,
}: {
  content?: string;
  imageUrl?: string;
  vars?: Record<string, string>;
  reactions?: { emoji: string; count: number }[];
  notice?: boolean;
}) {
  const { meta } = useGuild();
  const fill = (s: string | undefined) => (s ? (vars ? applyVars(s, vars) : s) : '');
  const text = fill(content).trim();
  const image = imageSrc(fill(imageUrl));
  return (
    <div className="msg-preview">
      <div className="msg-avatar">{(meta?.guild.name ?? 'B')[0]}</div>
      <div className="msg-body">
        <div className="msg-head">
          <strong>{t('Forseti')}</strong>
          <span className="muted small">{fmtTime(Date.now())}</span>
        </div>
        {text && (
          <div className={`msg-content ${notice ? 'is-notice' : ''}`}>
            <Markdown text={text} />
          </div>
        )}
        {image && <img className="msg-image" src={image} alt="" />}
        {!!reactions?.length && (
          <div className="msg-reactions">
            {reactions.map((r, i) => (
              <span key={i} className="reaction">
                {r.emoji} {r.count}
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// Editor

interface Tool {
  icon: LucideIcon;
  label: string;
  wrap?: [string, string];
  line?: (i: number) => string;
  insert?: string;
}

const TOOLS: Tool[] = [
  { icon: Bold, label: t('Fett'), wrap: ['**', '**'] },
  { icon: Italic, label: t('Kursiv'), wrap: ['*', '*'] },
  { icon: Strikethrough, label: t('Durchgestrichen'), wrap: ['~~', '~~'] },
  { icon: Code, label: t('Code'), wrap: ['`', '`'] },
  { icon: Link2, label: t('Link'), wrap: ['[', '](https://)'] },
  { icon: Heading, label: t('Überschrift'), line: () => '### ' },
  { icon: List, label: t('Liste'), line: () => '- ' },
  { icon: ListOrdered, label: t('Nummerierte Liste'), line: (i) => `${i + 1}. ` },
  { icon: Quote, label: t('Zitat'), line: () => '> ' },
  { icon: Minus, label: t('Trennlinie'), insert: '\n---\n' },
  { icon: AtSign, label: t('Alle im Raum (@room)'), insert: '@room ' },
];

export function MessageEditor({
  text,
  onText,
  imageUrl,
  onImageUrl,
  label = t('Nachricht'),
  maxLength = MAX_MESSAGE,
  rows = 5,
  placeholder,
}: {
  text: string;
  onText(v: string): void;
  imageUrl?: string;
  onImageUrl?(v: string): void;
  label?: string;
  maxLength?: number;
  rows?: number;
  placeholder?: string;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const groups = useRoomGroups();

  const change = (next: string, from: number, to: number) => {
    if (next.length > maxLength) return;
    onText(next);
    requestAnimationFrame(() => {
      ref.current?.focus();
      ref.current?.setSelectionRange(from, to);
    });
  };

  const apply = (tool: Pick<Tool, 'wrap' | 'line' | 'insert'>) => {
    const start = ref.current?.selectionStart ?? text.length;
    const end = ref.current?.selectionEnd ?? text.length;
    if (tool.wrap) {
      const [a, b] = tool.wrap;
      change(text.slice(0, start) + a + text.slice(start, end) + b + text.slice(end), start + a.length, end + a.length);
    } else if (tool.line) {
      const from = text.lastIndexOf('\n', start - 1) + 1;
      const block = text
        .slice(from, end)
        .split('\n')
        .map((l, i) => tool.line!(i) + l)
        .join('\n');
      change(text.slice(0, from) + block + text.slice(end), from + block.length, from + block.length);
    } else if (tool.insert) {
      const at = start + tool.insert.length;
      change(text.slice(0, start) + tool.insert + text.slice(end), at, at);
    }
  };

  return (
    <>
      <div className="field">
        <span className="field-label">{label}</span>
        <div className="msg-editor">
          <div className="msg-tools" role="toolbar" aria-label={t('Formatierung')}>
            {TOOLS.map((tool) => (
              <button
                key={tool.label}
                type="button"
                className="icon-btn"
                title={tool.label}
                aria-label={tool.label}
                onClick={() => apply(tool)}
              >
                <tool.icon size={16} />
              </button>
            ))}
            <select
              className="input select mention-insert"
              value=""
              aria-label={t('Raum verlinken …')}
              onChange={(e) => e.target.value && apply({ insert: `<#${e.target.value}>` })}
            >
              <option value="">{t('Raum verlinken …')}</option>
              {groups.map((g) => (
                <optgroup key={g.key} label={g.name}>
                  {g.rooms.map((r) => (
                    <option key={r.id} value={r.id}>
                      {roomLabel(r.name)}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </div>
          <div className="textarea-wrap">
            <textarea
              ref={ref}
              className="input textarea"
              value={text}
              rows={rows}
              maxLength={maxLength}
              placeholder={placeholder}
              aria-label={label}
              onChange={(e) => onText(e.target.value)}
            />
            <span className={`counter ${text.length > maxLength * 0.9 ? 'warn' : ''}`}>
              {text.length}/{maxLength}
            </span>
          </div>
        </div>
      </div>
      {onImageUrl && (
        <Field label={t('Bild-Link (optional)')} hint={t('https://… oder mxc://…, wird als eigenes Bild unter dem Text gesendet.')}>
          <TextInput value={imageUrl ?? ''} onChange={onImageUrl} maxLength={2048} placeholder="https://…" />
        </Field>
      )}
    </>
  );
}

export function PlaceholderHelp({
  extra = [],
  items,
}: {
  extra?: [string, string][] /** Replaces the default list */;
  items?: [string, string][];
}) {
  const base: [string, string][] = items ?? [
    ['{user}', t('Erwähnung des Mitglieds')],
    ['{user.name}', t('Anzeigename')],
    ['{user.id}', t('Nutzer-ID')],
    ['{server}', t('Name des Space')],
    ['{memberCount}', t('Mitgliederzahl')],
    ['{random:a|b|c}', t('Zufällige Auswahl')],
  ];
  return (
    <details className="placeholders">
      <summary>{t('Verfügbare Platzhalter')}</summary>
      <div className="placeholder-list">
        {[...base, ...extra].map(([k, d]) => (
          <div key={k}>
            <code>{k}</code> <span className="muted">{d}</span>
          </div>
        ))}
      </div>
    </details>
  );
}
