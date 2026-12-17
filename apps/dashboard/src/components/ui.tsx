import { Inbox, type LucideIcon, Minus, TrendingDown, TrendingUp, X } from 'lucide-react';
import { type ReactNode, useEffect, useId, useState } from 'react';
import { locale, t } from '../i18n';
import { Icon } from './Icon';

export function PageHeader({
  title,
  description,
  actions,
  icon,
}: {
  title: string;
  description?: string;
  actions?: ReactNode;
  icon?: LucideIcon;
}) {
  return (
    <header className="page-header">
      <div className="page-title">
        {icon && (
          <span className="page-icon">
            <Icon name={icon} size={22} />
          </span>
        )}
        <div>
          <h1>{title}</h1>
          {description && <p className="muted">{description}</p>}
        </div>
      </div>
      {actions && <div className="page-actions">{actions}</div>}
    </header>
  );
}

export function Card({
  title,
  description,
  children,
  actions,
  className = '',
}: {
  title?: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <section className={`card ${className}`}>
      {(title || actions) && (
        <div className="card-head">
          <div>
            {title && <h2>{title}</h2>}
            {description && <p className="muted small">{description}</p>}
          </div>
          {actions && <div className="card-actions">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

export function Field({ label, hint, children, wide }: { label: ReactNode; hint?: ReactNode; children: ReactNode; wide?: boolean }) {
  return (
    <div className={`field ${wide ? 'field-wide' : ''}`}>
      <span className="field-label">{label}</span>
      {children}
      {hint && <span className="field-hint">{hint}</span>}
    </div>
  );
}

export function Grid({ children, cols = 2 }: { children: ReactNode; cols?: 1 | 2 | 3 }) {
  return <div className={`grid grid-${cols}`}>{children}</div>;
}

export function Toggle({
  checked,
  onChange,
  label,
  description,
  disabled,
}: {
  checked: boolean;
  onChange(v: boolean): void;
  label?: ReactNode;
  description?: ReactNode;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className={`toggle-row ${disabled ? 'disabled' : ''}`}>
      <div className="toggle-text">
        {label && <label htmlFor={id}>{label}</label>}
        {description && <span className="muted small">{description}</span>}
      </div>
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        className={`switch ${checked ? 'on' : ''}`}
        onClick={() => onChange(!checked)}
      >
        <span className="knob" />
      </button>
    </div>
  );
}

export function TextInput(props: {
  value: string;
  onChange(v: string): void;
  placeholder?: string;
  maxLength?: number;
  type?: string;
  autoFocus?: boolean;
}) {
  return (
    <input
      className="input"
      type={props.type ?? 'text'}
      value={props.value}
      placeholder={props.placeholder}
      maxLength={props.maxLength}
      autoFocus={props.autoFocus}
      onChange={(e) => props.onChange(e.target.value)}
    />
  );
}

export function TextArea(props: { value: string; onChange(v: string): void; placeholder?: string; maxLength?: number; rows?: number }) {
  return (
    <div className="textarea-wrap">
      <textarea
        className="input textarea"
        value={props.value}
        placeholder={props.placeholder}
        maxLength={props.maxLength}
        rows={props.rows ?? 4}
        onChange={(e) => props.onChange(e.target.value)}
      />
      {props.maxLength && (
        <span className={`counter ${props.value.length > props.maxLength * 0.9 ? 'warn' : ''}`}>
          {props.value.length}/{props.maxLength}
        </span>
      )}
    </div>
  );
}

// Zahlenfeld, das während der Eingabe auch leere Werte erlaubt und erst beim Verlassen korrigiert.
export function NumberInput({
  value,
  onChange,
  min,
  max,
  step,
  suffix,
}: {
  value: number;
  onChange(v: number): void;
  min?: number;
  max?: number;
  step?: number;
  suffix?: string;
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const commit = (raw: string) => {
    let n = Number(raw);
    if (!Number.isFinite(n) || raw.trim() === '') n = value;
    if (min !== undefined) n = Math.max(min, n);
    if (max !== undefined) n = Math.min(max, n);
    n = Math.round(n);
    setText(String(n));
    if (n !== value) onChange(n);
  };
  return (
    <div className="number-input">
      <input
        className="input"
        type="number"
        inputMode="numeric"
        value={text}
        min={min}
        max={max}
        step={step ?? 1}
        onChange={(e) => {
          setText(e.target.value);
          const n = Number(e.target.value);
          if (e.target.value.trim() !== '' && Number.isFinite(n) && (min === undefined || n >= min) && (max === undefined || n <= max))
            onChange(Math.round(n));
        }}
        onBlur={(e) => commit(e.target.value)}
      />
      {suffix && <span className="suffix">{suffix}</span>}
    </div>
  );
}

export function Select<T extends string>({
  value,
  onChange,
  options,
}: {
  value: T;
  onChange: (v: NoInfer<T>) => void;
  options: readonly { value: NoInfer<T>; label: string }[];
}) {
  return (
    <select className="input select" value={value} onChange={(e) => onChange(e.target.value as T)}>
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

export function Button({
  children,
  onClick,
  variant = 'primary',
  disabled,
  loading,
  type = 'button',
  small,
  title,
}: {
  children: ReactNode;
  onClick?(): void;
  variant?: 'primary' | 'secondary' | 'danger' | 'ghost' | 'success';
  disabled?: boolean;
  loading?: boolean;
  type?: 'button' | 'submit';
  small?: boolean;
  title?: string;
}) {
  return (
    <button
      type={type}
      title={title}
      className={`btn btn-${variant} ${small ? 'btn-sm' : ''}`}
      disabled={disabled || loading}
      onClick={onClick}
    >
      {loading && <span className="spinner" />}
      {children}
    </button>
  );
}

export function Badge({
  children,
  tone = 'default',
}: {
  children: ReactNode;
  tone?: 'default' | 'success' | 'warning' | 'danger' | 'accent';
}) {
  return <span className={`badge badge-${tone}`}>{children}</span>;
}

export function Empty({ icon = Inbox, title, children }: { icon?: LucideIcon; title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <div className="empty-icon">
        <Icon name={icon} size={28} />
      </div>
      <strong>{title}</strong>
      {children && <div className="muted small">{children}</div>}
    </div>
  );
}

export function Loading({ label = t('Lade …') }: { label?: string }) {
  return (
    <div className="loading">
      <span className="spinner big" />
      {label}
    </div>
  );
}

export function SaveBar({ dirty, saving, onSave, onReset }: { dirty: boolean; saving: boolean; onSave(): void; onReset(): void }) {
  return (
    <div className={`savebar ${dirty ? 'visible' : ''}`} aria-hidden={!dirty}>
      <span>{t('Du hast ungespeicherte Änderungen.')}</span>
      <div className="savebar-actions">
        <Button variant="ghost" onClick={onReset} disabled={saving}>
          {t('Zurücksetzen')}
        </Button>
        <Button variant="success" onClick={onSave} loading={saving}>
          {t('Änderungen speichern')}
        </Button>
      </div>
    </div>
  );
}

export function Modal({
  title,
  children,
  onClose,
  footer,
  wide,
}: {
  title: string;
  children: ReactNode;
  onClose(): void;
  footer?: ReactNode;
  wide?: boolean;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Schließen per Tastatur läuft über Escape (siehe oben)
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? 'modal-wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head">
          <h2>{title}</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label={t('Schließen')}>
            <X size={18} />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

export function Tabs<T extends string>({
  value,
  onChange,
  tabs,
}: {
  value: T;
  onChange: (v: NoInfer<T>) => void;
  tabs: readonly { value: NoInfer<T>; label: string }[];
}) {
  return (
    <div className="tabs" role="tablist">
      {tabs.map((t) => (
        <button
          type="button"
          key={t.value}
          role="tab"
          aria-selected={value === t.value}
          className={`tab ${value === t.value ? 'active' : ''}`}
          onClick={() => onChange(t.value)}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

export function TagInput({
  values,
  onChange,
  placeholder,
  max = 500,
}: {
  values: string[];
  onChange(v: string[]): void;
  placeholder?: string;
  max?: number;
}) {
  const [text, setText] = useState('');
  const add = (raw: string) => {
    const items = raw
      .split(/[,\n]/)
      .map((s) => s.trim())
      .filter(Boolean)
      .filter((s) => !values.includes(s));
    if (items.length) onChange([...values, ...items].slice(0, max));
    setText('');
  };
  return (
    <div className="tag-input">
      {values.map((v) => (
        <span key={v} className="chip">
          {v}
          <button type="button" onClick={() => onChange(values.filter((x) => x !== v))} aria-label={t('{value} entfernen', { value: v })}>
            ✕
          </button>
        </span>
      ))}
      <input
        value={text}
        placeholder={values.length ? '' : placeholder}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ',') {
            e.preventDefault();
            add(text);
          } else if (e.key === 'Backspace' && !text && values.length) {
            onChange(values.slice(0, -1));
          }
        }}
        onBlur={() => text && add(text)}
        onPaste={(e) => {
          const pasted = e.clipboardData.getData('text');
          if (/[,\n]/.test(pasted)) {
            e.preventDefault();
            add(pasted);
          }
        }}
      />
    </div>
  );
}

export function Confirm({
  text,
  onConfirm,
  onCancel,
  danger = true,
  confirmLabel = t('Bestätigen'),
}: {
  text: ReactNode;
  onConfirm(): void;
  onCancel(): void;
  danger?: boolean;
  confirmLabel?: string;
}) {
  return (
    <Modal
      title={t('Bist du sicher?')}
      onClose={onCancel}
      footer={
        <>
          <Button variant="ghost" onClick={onCancel}>
            {t('Abbrechen')}
          </Button>
          <Button variant={danger ? 'danger' : 'primary'} onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <p>{text}</p>
    </Modal>
  );
}

export function StatCard({
  label,
  value,
  icon,
  tone = 'accent',
  delta,
  deltaLabel = t('ggü. Vorwoche'),
  upIsGood = true,
}: {
  label: string;
  value: ReactNode;
  icon: LucideIcon;
  tone?: string;
  delta?: number | null;
  deltaLabel?: string;
  upIsGood?: boolean;
}) {
  const hasDelta = delta !== undefined && delta !== null && Number.isFinite(delta);
  const dir = !hasDelta || Math.abs(delta) < 0.5 ? 'flat' : delta > 0 ? 'up' : 'down';
  const good = dir === 'flat' ? 'neutral' : (dir === 'up') === upIsGood ? 'good' : 'bad';
  const TrendIcon = dir === 'up' ? TrendingUp : dir === 'down' ? TrendingDown : Minus;
  return (
    <div className={`stat stat-${tone}`}>
      <div className="stat-top">
        <span className="stat-label">{label}</span>
        <span className="stat-icon">
          <Icon name={icon} size={20} />
        </span>
      </div>
      <div className="stat-value">{value}</div>
      {hasDelta && (
        <div className={`stat-delta delta-${good}`}>
          <TrendIcon size={14} aria-hidden="true" />
          <strong>
            {delta > 0 ? '+' : ''}
            {Math.round(delta)}%
          </strong>
          <span className="muted">{deltaLabel}</span>
        </div>
      )}
    </div>
  );
}

export function formatNumber(n: number): string {
  const short = (v: number) => v.toLocaleString(locale, { maximumFractionDigits: 1 });
  if (n >= 1_000_000) return t('{n} Mio.', { n: short(n / 1_000_000) });
  if (n >= 10_000) return `${short(n / 1_000)}K`;
  return n.toLocaleString(locale);
}

export function formatDate(ms: number): string {
  return new Date(ms).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' });
}

export function relative(ms: number): string {
  const diff = ms - Date.now();
  const abs = Math.abs(diff);
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  if (abs < 60_000) return rtf.format(Math.round(diff / 1000), 'second');
  if (abs < 3_600_000) return rtf.format(Math.round(diff / 60_000), 'minute');
  if (abs < 86_400_000) return rtf.format(Math.round(diff / 3_600_000), 'hour');
  return rtf.format(Math.round(diff / 86_400_000), 'day');
}
