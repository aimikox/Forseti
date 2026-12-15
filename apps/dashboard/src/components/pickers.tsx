import { USER_ID_RE, type ChannelInfo } from '@forseti/shared';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useGuild } from '../context';
import { t } from '../i18n';
import { useToast } from './Toast';
import { NumberInput, TagInput } from './ui';

const SPACE_TYPE = 4;

export const PRESET_COLORS = [
  0xffffff, 0x7f8c9a, 0xff6b6b, 0xffa94d, 0xffd43b, 0x51cf66, 0x38d9a9, 0x4dabf7, 0x5c7cfa, 0x9775fa, 0xf06595, 0x6c5ce7,
];

export const hexColor = (n: number) => `#${n.toString(16).padStart(6, '0')}`;

export interface RoomGroup {
  key: string;
  name: string;
  rooms: ChannelInfo[];
}

// Alle Räume des Bots: erst der gewählte Space (nach Unter-Spaces), dann die anderen Spaces, dann Räume ohne Space.
export function useRoomGroups(): RoomGroup[] {
  const { meta } = useGuild();
  return useMemo(() => {
    const all = meta?.channels ?? [];
    const subSpaces = new Map(all.filter((c) => c.type === SPACE_TYPE).map((c) => [c.id, c]));
    const own = (c: ChannelInfo) => c.spaceId !== null && c.spaceId === meta?.guild.id;
    const groups = new Map<string, RoomGroup>();
    const add = (key: string, name: string, room: ChannelInfo) => {
      const g = groups.get(key) ?? { key, name, rooms: [] };
      g.rooms.push(room);
      groups.set(key, g);
    };
    const rooms = all.filter((c) => c.type !== SPACE_TYPE);
    for (const c of rooms.filter((r) => own(r) && !subSpaces.has(r.parentId ?? ''))) add('', meta?.guild.name ?? '', c);
    for (const c of rooms.filter((r) => own(r) && subSpaces.has(r.parentId ?? ''))) {
      const sub = subSpaces.get(c.parentId!)!;
      add(sub.id, `${meta?.guild.name ?? ''} › ${sub.name}`, c);
    }
    for (const c of rooms.filter((r) => !own(r) && r.spaceId)) add(`space:${c.spaceId}`, c.spaceName ?? c.spaceId!, c);
    for (const c of rooms.filter((r) => !own(r) && !r.spaceId)) add('none', t('Ohne Space'), c);
    return [...groups.values()];
  }, [meta]);
}

export const roomLabel = (name: string) => `#${name.replace(/^#/, '')}`;

export function useRoomName(): (id: string | null | undefined) => string {
  const { meta } = useGuild();
  return (id) => {
    const room = meta?.channels.find((c) => c.id === id);
    return room ? roomLabel(room.name) : t('Unbekannter Raum ({id})', { id: id ?? '?' });
  };
}

export function ChannelSelect({
  value,
  onChange,
  kind = 'text',
  placeholder = t('Raum wählen …'),
  allowNone = true,
}: {
  value: string | null;
  onChange(v: string | null): void;
  kind?: 'text' | 'category';
  placeholder?: string;
  allowNone?: boolean;
}) {
  const { meta } = useGuild();
  const groups = useRoomGroups();
  const subSpaces = kind === 'category' ? (meta?.channels ?? []).filter((c) => c.type === SPACE_TYPE && c.spaceId === meta?.guild.id) : [];
  const known = !value || (kind === 'category' ? subSpaces : groups.flatMap((g) => g.rooms)).some((c) => c.id === value);
  return (
    <select className="input select" value={value ?? ''} onChange={(e) => onChange(e.target.value || null)}>
      <option value="" disabled={!allowNone}>
        {allowNone ? (kind === 'category' ? t('— kein Unter-Space —') : t('— kein Raum —')) : placeholder}
      </option>
      {!known && <option value={value!}>{t('Unbekannter Raum ({id})', { id: value })}</option>}
      {kind === 'category'
        ? subSpaces.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))
        : groups.map((g) => (
            <optgroup key={g.key} label={g.name}>
              {g.rooms.map((c) => (
                <option key={c.id} value={c.id}>
                  {roomLabel(c.name)}
                </option>
              ))}
            </optgroup>
          ))}
    </select>
  );
}

function MultiPicker<T extends { id: string; name: string }>({
  items,
  values,
  onChange,
  placeholder,
  render,
  renderOption = render,
  max = 50,
}: {
  items: T[];
  values: string[];
  onChange(v: string[]): void;
  placeholder: string;
  render(item: T): ReactNode;
  renderOption?(item: T): ReactNode;
  max?: number;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  const selected = values.map((id) => items.find((i) => i.id === id) ?? ({ id, name: t('Unbekannt ({id})', { id }) } as T));
  const filtered = items.filter((i) => !values.includes(i.id) && i.name.toLowerCase().includes(query.toLowerCase()));

  return (
    <div className="multi" ref={ref}>
      <div className="multi-box" onClick={() => setOpen(true)}>
        {selected.map((item) => (
          <span key={item.id} className="chip">
            {render(item)}
            <button
              type="button"
              aria-label={t('Entfernen')}
              onClick={(e) => {
                e.stopPropagation();
                onChange(values.filter((v) => v !== item.id));
              }}
            >
              ✕
            </button>
          </span>
        ))}
        {values.length < max && (
          <input
            className="multi-input"
            value={query}
            placeholder={values.length ? '' : placeholder}
            onFocus={() => setOpen(true)}
            onChange={(e) => {
              setQuery(e.target.value);
              setOpen(true);
            }}
          />
        )}
      </div>
      {open && values.length < max && (
        <div className="dropdown">
          {filtered.length === 0 && <div className="dropdown-empty">{t('Keine Treffer')}</div>}
          {filtered.slice(0, 200).map((item) => (
            <button
              type="button"
              key={item.id}
              className="dropdown-item"
              onClick={() => {
                onChange([...values, item.id]);
                setQuery('');
              }}
            >
              {renderOption(item)}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function ChannelMultiSelect({ values, onChange, placeholder = t('Räume wählen …'), max }: { values: string[]; onChange(v: string[]): void; placeholder?: string; max?: number }) {
  const groups = useRoomGroups();
  const rooms = useMemo(() => groups.flatMap((g) => g.rooms.map((r) => ({ id: r.id, name: r.name, group: g.name }))), [groups]);
  return (
    <MultiPicker
      items={rooms}
      values={values}
      onChange={onChange}
      placeholder={placeholder}
      max={max}
      render={(c) => <>{roomLabel(c.name)}</>}
      renderOption={(c) => (
        <>
          {roomLabel(c.name)} <span className="muted small">{c.group}</span>
        </>
      )}
    />
  );
}

function toUserId(raw: string): string {
  const link = /matrix\.to\/#\/([^/?\s]+)/.exec(raw);
  if (!link) return raw.trim();
  try {
    return decodeURIComponent(link[1]!);
  } catch {
    return raw.trim();
  }
}

// Liste von Matrix-IDs. Ungültiges wird abgelehnt, bevor der Server es beim Speichern tut.
export function UserListInput({ values, onChange, max = 50, pattern = USER_ID_RE }: { values: string[]; onChange(v: string[]): void; max?: number; pattern?: RegExp }) {
  const toast = useToast();
  return (
    <TagInput
      values={values}
      max={max}
      placeholder="@name:server.tld"
      onChange={(next) => {
        const ids = [...new Set(next.map(toUserId))];
        const valid = ids.filter((v) => pattern.test(v));
        if (valid.length < ids.length) toast.error(t('Bitte eine gültige Matrix-ID eingeben (@name:server.tld).'));
        onChange(valid);
      }}
    />
  );
}

export function powerLabel(level: number): string {
  if (level >= 999) return t('Ersteller');
  if (level >= 100) return level === 100 ? t('Administrator') : t('Administrator ({level})', { level });
  if (level >= 50) return level === 50 ? t('Moderator') : t('Moderator ({level})', { level });
  if (level < 0) return t('Stummgeschaltet');
  return level === 0 ? t('Standard') : t('Level {level}', { level });
}

const CUSTOM = 'custom';

export function PowerSelect({ value, onChange, disabled, label, zeroLabel }: { value: number; onChange(v: number): void; disabled?: boolean; label?: string; /** Anzeige für 0, z. B. „Alle“ */ zeroLabel?: string }) {
  const presets = [0, 50, 100];
  const [custom, setCustom] = useState(false);
  const free = custom || !presets.includes(value);
  return (
    <div className="power-select">
      <select
        className="input select"
        aria-label={label}
        disabled={disabled}
        value={free ? CUSTOM : String(value)}
        onChange={(e) => {
          if (e.target.value === CUSTOM) return setCustom(true);
          setCustom(false);
          onChange(Number(e.target.value));
        }}
      >
        {presets.map((p) => (
          <option key={p} value={p}>
            {p === 0 && zeroLabel ? zeroLabel : `${powerLabel(p)} (${p})`}
          </option>
        ))}
        <option value={CUSTOM}>{t('Eigener Wert')}</option>
      </select>
      {free && !disabled && <NumberInput value={value} min={0} max={100} onChange={onChange} />}
      {free && disabled && <span className="muted small">{value}</span>}
    </div>
  );
}

const COMMON_EMOJIS = ['⭐', '🎉', '🎫', '🔒', '✅', '❌', '👍', '👎', '❤️', '🔥', '😂', '🎮', '🎵', '📢', '📌', '🟥', '🟧', '🟨', '🟩', '🟦', '🟪', '⬛', '⬜', '🔴', '🟢', '🔵', '🟣', '1️⃣', '2️⃣', '3️⃣', '🇩🇪', '🇬🇧', '♂️', '♀️', '⚧️', '🐱', '🐶', '🌙', '☀️', '💎'];

export function EmojiInput({ value, onChange }: { value: string; onChange(v: string): void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  return (
    <div className="emoji-input" ref={ref}>
      <button type="button" className="emoji-btn" onClick={() => setOpen(!open)} title={t('Emoji wählen')}>
        {value || '🙂'}
      </button>
      <input className="input" value={value} onChange={(e) => onChange(e.target.value.trim())} placeholder={t('Emoji')} />
      {open && (
        <div className="emoji-panel">
          <div className="emoji-panel-title">{t('Häufig benutzt')}</div>
          <div className="emoji-grid">
            {COMMON_EMOJIS.map((e) => (
              <button
                type="button"
                key={e}
                onClick={() => {
                  onChange(e);
                  setOpen(false);
                }}
              >
                {e}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export function ColorPicker({ value, onChange }: { value: number; onChange(v: number): void }) {
  return (
    <div className="color-picker">
      <div className="color-presets">
        {PRESET_COLORS.map((c) => (
          <button
            type="button"
            key={c}
            className={`swatch ${c === value ? 'active' : ''}`}
            style={{ background: hexColor(c) }}
            onClick={() => onChange(c)}
            aria-label={hexColor(c)}
          />
        ))}
      </div>
      <label className="color-custom" title={t('Eigene Farbe')}>
        <input type="color" value={hexColor(value)} onChange={(e) => onChange(parseInt(e.target.value.slice(1), 16))} />
        <span>{hexColor(value).toUpperCase()}</span>
      </label>
    </div>
  );
}
