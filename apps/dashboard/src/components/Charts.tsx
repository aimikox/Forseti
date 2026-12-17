import { type KeyboardEvent, type PointerEvent, type RefObject, useId, useLayoutEffect, useRef, useState } from 'react';
import { locale, t } from '../i18n';

/*
 * Kleine, abhängigkeitsfreie SVG-Diagramme.
 * Regeln (siehe dataviz-Spezifikation): 2px-Linie mit 10%-Fläche, Balken max. 24px mit 4px-Rundung oben,
 * Haarlinien-Raster, Werte nur am Ende beschriftet, Tooltip per Maus/Touch/Tastatur, Tabelle als Alternative.
 */

export interface Point {
  x: string;
  y: number | null;
}

const PAD = { top: 16, right: 16, bottom: 28, left: 44 };

function useWidth<T extends HTMLElement>(): [RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(600);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => entry && setWidth(Math.max(240, Math.floor(entry.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width];
}

function niceTicks(min: number, max: number, count = 4): number[] {
  if (min === max) {
    max = min + 1;
    min = Math.max(0, min - 1);
  }
  const raw = (max - min) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const start = Math.floor(min / step) * step;
  const ticks: number[] = [];
  for (let v = start; v <= max + step * 0.001; v += step) ticks.push(Math.round(v * 1000) / 1000);
  if (ticks[ticks.length - 1]! < max) ticks.push(ticks[ticks.length - 1]! + step);
  return ticks;
}

const fmtTick = (n: number) => (Math.abs(n) >= 10_000 ? `${Math.round(n / 1000)}K` : n.toLocaleString(locale));
const fmtDay = (iso: string, long = false) =>
  new Date(`${iso}T12:00:00Z`).toLocaleDateString(
    locale,
    long ? { weekday: 'short', day: 'numeric', month: 'long' } : { day: 'numeric', month: 'short' },
  );

function xLabels(n: number, width: number): number[] {
  const maxLabels = Math.max(2, Math.floor(width / 90));
  const step = Math.ceil(n / maxLabels);
  const out: number[] = [];
  for (let i = n - 1; i >= 0; i -= step) out.unshift(i);
  return out;
}

function Tooltip({
  left,
  top,
  title,
  value,
  unit,
  color,
  width,
}: {
  left: number;
  top: number;
  title: string;
  value: string;
  unit: string;
  color: string;
  width: number;
}) {
  const flip = left > width - 150;
  return (
    <div
      className="chart-tooltip"
      style={{ left, top, transform: `translate(${flip ? 'calc(-100% - 12px)' : '12px'}, -50%)` }}
      role="presentation"
    >
      <div className="tt-value">{value}</div>
      <div className="tt-row">
        <span className="tt-key" style={{ background: color }} />
        <span>{unit}</span>
      </div>
      <div className="tt-title">{title}</div>
    </div>
  );
}

// Linie (Verlauf über die Zeit)

export function LineChart({
  data,
  color,
  unit,
  height = 240,
  ariaLabel,
}: {
  data: Point[];
  color: string;
  unit: string;
  height?: number;
  ariaLabel: string;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [active, setActive] = useState<number | null>(null);
  const gradId = useId();

  const values = data.map((d) => d.y).filter((v): v is number => v !== null);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const ticks = niceTicks(Math.max(0, min - (max - min) * 0.15), max);
  const lo = ticks[0]!;
  const hi = ticks[ticks.length - 1]!;
  const iw = width - PAD.left - PAD.right;
  const ih = height - PAD.top - PAD.bottom;
  const x = (i: number) => PAD.left + (data.length <= 1 ? iw / 2 : (i / (data.length - 1)) * iw);
  const y = (v: number) => PAD.top + ih - ((v - lo) / (hi - lo || 1)) * ih;

  const pts = data.map((d, i) => (d.y === null ? null : ([x(i), y(d.y)] as const)));
  const defined = pts.filter((p): p is readonly [number, number] => p !== null);
  const line = defined.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join('');
  const area = defined.length ? `${line}L${defined[defined.length - 1]![0]},${PAD.top + ih}L${defined[0]![0]},${PAD.top + ih}Z` : '';
  const lastIdx = data.map((d) => d.y).lastIndexOf(values[values.length - 1] ?? null);

  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width) * width;
    const i = Math.round(((px - PAD.left) / iw) * (data.length - 1));
    const clamped = Math.max(0, Math.min(data.length - 1, i));
    setActive(data[clamped]?.y === null ? null : clamped);
  };
  const onKey = (e: KeyboardEvent<SVGSVGElement>) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const first = data.findIndex((d) => d.y !== null);
    const cur = active ?? data.length - 1;
    const next = Math.max(first, Math.min(data.length - 1, cur + (e.key === 'ArrowLeft' ? -1 : 1)));
    setActive(next);
  };

  const a = active !== null ? data[active] : null;

  return (
    <div className="chart" ref={ref}>
      <svg
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={ariaLabel}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: das Diagramm lässt sich mit den Pfeiltasten durchgehen
        tabIndex={0}
        onPointerMove={onMove}
        onPointerLeave={() => setActive(null)}
        onKeyDown={onKey}
        onBlur={() => setActive(null)}
      >
        <defs>
          <linearGradient id={gradId} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor={color} stopOpacity="0.16" />
            <stop offset="1" stopColor={color} stopOpacity="0.02" />
          </linearGradient>
        </defs>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={PAD.left} x2={width - PAD.right} y1={y(t)} y2={y(t)} className="grid-line" />
            <text x={PAD.left - 8} y={y(t)} className="axis-text" textAnchor="end" dominantBaseline="middle">
              {fmtTick(t)}
            </text>
          </g>
        ))}
        {xLabels(data.length, iw).map((i) => (
          <text
            key={i}
            x={x(i)}
            y={height - 8}
            className="axis-text"
            textAnchor={i === data.length - 1 ? 'end' : i === 0 ? 'start' : 'middle'}
          >
            {fmtDay(data[i]!.x)}
          </text>
        ))}
        {area && <path d={area} fill={`url(#${gradId})`} />}
        {line && <path d={line} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />}
        {lastIdx >= 0 && data[lastIdx]?.y != null && (
          <>
            <circle cx={x(lastIdx)} cy={y(data[lastIdx]!.y!)} r={6} className="dot-ring" />
            <circle cx={x(lastIdx)} cy={y(data[lastIdx]!.y!)} r={4} fill={color} />
            <text x={x(lastIdx) - 10} y={y(data[lastIdx]!.y!) - 12} className="end-label" textAnchor="end">
              {data[lastIdx]!.y!.toLocaleString(locale)}
            </text>
          </>
        )}
        {a && a.y !== null && (
          <>
            <line x1={x(active!)} x2={x(active!)} y1={PAD.top} y2={PAD.top + ih} className="crosshair" />
            <circle cx={x(active!)} cy={y(a.y)} r={6} className="dot-ring" />
            <circle cx={x(active!)} cy={y(a.y)} r={4} fill={color} />
          </>
        )}
      </svg>
      {a && a.y !== null && (
        <Tooltip
          left={x(active!)}
          top={y(a.y)}
          title={fmtDay(a.x, true)}
          value={a.y.toLocaleString(locale)}
          unit={unit}
          color={color}
          width={width}
        />
      )}
    </div>
  );
}

// Säulen (Menge pro Tag)

export function BarChart({
  data,
  color,
  unit,
  height = 240,
  ariaLabel,
}: {
  data: Point[];
  color: string;
  unit: string;
  height?: number;
  ariaLabel: string;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [active, setActive] = useState<number | null>(null);

  const values = data.map((d) => d.y ?? 0);
  const ticks = niceTicks(0, Math.max(1, ...values));
  const hi = ticks[ticks.length - 1]!;
  const iw = width - PAD.left - PAD.right;
  const ih = height - PAD.top - PAD.bottom;
  const band = iw / data.length;
  const barW = Math.max(2, Math.min(24, band - 2)); // 2px Abstand zwischen Säulen
  const cx = (i: number) => PAD.left + band * i + band / 2;
  const y = (v: number) => PAD.top + ih - (v / hi) * ih;
  const base = PAD.top + ih;
  const maxIdx = values.indexOf(Math.max(...values));

  const onKey = (e: KeyboardEvent<SVGSVGElement>) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const cur = active ?? data.length - 1;
    setActive(Math.max(0, Math.min(data.length - 1, cur + (e.key === 'ArrowLeft' ? -1 : 1))));
  };

  const barPath = (i: number) => {
    const v = values[i]!;
    if (v <= 0) return '';
    const h = base - y(v);
    const r = Math.min(4, barW / 2, h);
    const l = cx(i) - barW / 2;
    const rr = l + barW;
    const t = base - h;
    return `M${l},${base}V${t + r}Q${l},${t} ${l + r},${t}H${rr - r}Q${rr},${t} ${rr},${t + r}V${base}Z`;
  };

  return (
    <div className="chart" ref={ref}>
      <svg
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={ariaLabel}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: das Diagramm lässt sich mit den Pfeiltasten durchgehen
        tabIndex={0}
        onPointerLeave={() => setActive(null)}
        onKeyDown={onKey}
        onBlur={() => setActive(null)}
      >
        {ticks.map((t) => (
          <g key={t}>
            <line x1={PAD.left} x2={width - PAD.right} y1={y(t)} y2={y(t)} className={t === 0 ? 'base-line' : 'grid-line'} />
            <text x={PAD.left - 8} y={y(t)} className="axis-text" textAnchor="end" dominantBaseline="middle">
              {fmtTick(t)}
            </text>
          </g>
        ))}
        {xLabels(data.length, iw).map((i) => (
          <text key={i} x={cx(i)} y={height - 8} className="axis-text" textAnchor={i === data.length - 1 ? 'end' : 'middle'}>
            {fmtDay(data[i]!.x)}
          </text>
        ))}
        {data.map((_, i) => (
          <path
            key={i}
            d={barPath(i)}
            fill={color}
            className={`bar ${active === i ? 'active' : ''} ${active !== null && active !== i ? 'dim' : ''}`}
          />
        ))}
        {values[maxIdx]! > 0 && active === null && (
          <text x={cx(maxIdx)} y={y(values[maxIdx]!) - 6} className="end-label" textAnchor="middle">
            {values[maxIdx]!.toLocaleString(locale)}
          </text>
        )}
        {/* Trefferflächen: ganze Spaltenhöhe, breiter als die Säule */}
        {data.map((_, i) => (
          <rect
            key={i}
            x={PAD.left + band * i}
            y={PAD.top}
            width={band}
            height={ih}
            fill="transparent"
            onPointerEnter={() => setActive(i)}
          />
        ))}
      </svg>
      {active !== null && (
        <Tooltip
          left={cx(active)}
          top={Math.max(PAD.top + 20, y(values[active]!))}
          title={fmtDay(data[active]!.x, true)}
          value={values[active]!.toLocaleString(locale)}
          unit={unit}
          color={color}
          width={width}
        />
      )}
    </div>
  );
}

export function ChartTable({ data, unit }: { data: Point[]; unit: string }) {
  return (
    <div className="chart-table">
      <table className="table">
        <thead>
          <tr>
            <th>{t('Tag')}</th>
            <th className="num">{unit}</th>
          </tr>
        </thead>
        <tbody>
          {[...data].reverse().map((d) => (
            <tr key={d.x}>
              <td>{fmtDay(d.x, true)}</td>
              <td className="num">{d.y === null ? '–' : d.y.toLocaleString(locale)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
