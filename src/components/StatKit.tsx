// Small shared kit for stats screens, so numbers read as numbers instead of "label: value" prose:
//   StatTile   — one hero value (tabular), tiny label, icon in the role colour, optional delta pill / sub line
//   TileRow    — 2–4 tiles in a row (compact variant for cards inside lists)
//   DeltaPill  — signed change vs a named period; colour = direction × whether up is good, neutral when flat
//   Ring       — progress ring (a single ratio against a goal)
//   PrBadge    — gold medal + count
//   DateChip   — day number over month, for list rows
//   MiniStat   — icon + value inline (inside list rows)
//   InfoButton — (i) that opens a sheet with the science / definitions, so paragraphs stay off the page
import { useState, type ReactNode } from 'react';
import { Icon } from './Icon';
import { Sheet } from './Sheet';
import './StatKit.css';

export type Tone = 'role' | 'gold' | 'warm' | 'good' | 'muted';

export function StatTile({ icon, label, value, unit, sub, delta, tone = 'role', srLabel, onClick, hero = false }: {
  icon?: string; label: string; value: ReactNode; unit?: string; sub?: ReactNode; delta?: ReactNode; tone?: Tone;
  /** full sentence for screen readers when the visual is terse */
  srLabel?: string; onClick?: () => void; hero?: boolean;
}) {
  const body = (
    <>
      <span className="sk-tile-top">
        {icon && <span className={'sk-ic ' + tone} aria-hidden><Icon name={icon} size={16} stroke={2.2} /></span>}
        <span className="sk-label" aria-hidden={srLabel ? true : undefined}>{label}</span>
      </span>
      <span className="sk-value num" aria-hidden={srLabel ? true : undefined}>{value}{unit && <small>{unit}</small>}</span>
      {(delta || sub) && <span className="sk-foot">{delta}{sub && <span className="sk-sub num">{sub}</span>}</span>}
      {srLabel && <span className="sr-only">{srLabel}</span>}
    </>
  );
  const cls = 'sk-tile' + (hero ? ' hero' : '');
  return onClick ? <button className={cls + ' pressable'} onClick={onClick}>{body}</button> : <div className={cls}>{body}</div>;
}

export function TileRow({ children, cols, compact = false, label }: { children: ReactNode; cols?: 2 | 3 | 4; compact?: boolean; label?: string }) {
  return <div className={'sk-row' + (compact ? ' compact' : '')} style={cols ? { gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gridAutoFlow: 'row' } : undefined} role={label ? 'group' : undefined} aria-label={label}>{children}</div>;
}

/** Signed change. `pct` (−100…∞) or `abs` with a formatter. goodWhen: which direction is good (default up). */
export function DeltaPill({ pct, abs, fmt, goodWhen = 'up', vs, small = false }: {
  pct?: number | null; abs?: number | null; fmt?: (v: number) => string; vs?: string; small?: boolean;
  /** which direction is good; 'up-only' = up is good, down stays neutral (volume: less is not a failure) */
  goodWhen?: 'up' | 'down' | 'up-only' | 'none';
}) {
  const v = pct ?? abs;
  if (v == null || !Number.isFinite(v)) return null;
  const flat = Math.abs(v) < (pct != null ? 0.5 : 1e-9);
  const dir = flat ? 'flat' : v > 0 ? 'up' : 'down';
  const tone = flat || goodWhen === 'none' ? 'neutral' : goodWhen === 'up-only' ? (dir === 'up' ? 'good' : 'neutral') : (dir === goodWhen ? 'good' : 'bad');
  const mag = pct != null ? `${Math.round(Math.abs(v))}%` : (fmt ?? String)(Math.abs(v));
  const sign = flat ? '±' : v > 0 ? '+' : '−';
  return (
    <span className={`sk-delta ${tone}${small ? ' sm' : ''}`}>
      <span aria-hidden>{dir === 'up' ? '▲' : dir === 'down' ? '▼' : '='}</span>
      <span className="num">{flat ? 'same' : `${sign}${mag}`}</span>
      {vs && <span className="sk-delta-vs">{vs}</span>}
    </span>
  );
}

/** % change a vs b (null when b is 0). */
export const pctChange = (a: number, b: number) => (b > 0 ? ((a - b) / b) * 100 : null);

export function Ring({ value, max, size = 44, label, children }: { value: number; max: number; size?: number; label: string; children?: ReactNode }) {
  const r = size / 2 - 4, c = 2 * Math.PI * r;
  const p = max > 0 ? Math.max(0, Math.min(1, value / max)) : 0;
  return (
    <span className="sk-ring" style={{ width: size, height: size }} role="img" aria-label={label}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden>
        <circle cx={size / 2} cy={size / 2} r={r} className="sk-ring-track" />
        <circle cx={size / 2} cy={size / 2} r={r} className="sk-ring-fill" strokeDasharray={`${c * p} ${c}`} transform={`rotate(-90 ${size / 2} ${size / 2})`} />
      </svg>
      {children && <span className="sk-ring-in num" aria-hidden>{children}</span>}
    </span>
  );
}

export function PrBadge({ n, label }: { n: number; label?: string }) {
  if (n <= 0) return null;
  return (
    <span className="sk-pr num" aria-label={label ?? `${n} personal record${n === 1 ? '' : 's'}`}>
      <Icon name="medal" size={14} stroke={2.2} /><span aria-hidden>{n > 1 ? n : 'PR'}</span>
    </span>
  );
}

export function DateChip({ date, today = false }: { date: Date; today?: boolean }) {
  return (
    <span className={'sk-date' + (today ? ' today' : '')} aria-hidden>
      <span className="sk-date-wd">{date.toLocaleDateString(undefined, { weekday: 'short' })}</span>
      <b className="num">{date.getDate()}</b>
      <span className="sk-date-mo">{date.toLocaleDateString(undefined, { month: 'short' })}</span>
    </span>
  );
}

export function MiniStat({ icon, children, tone = 'muted', label }: { icon: string; children: ReactNode; tone?: Tone; label?: string }) {
  return (
    <span className="sk-mini num" aria-label={label}>
      <span className={'sk-mini-ic ' + tone} aria-hidden><Icon name={icon} size={14} stroke={2.2} /></span>
      <span aria-hidden={label ? true : undefined}>{children}</span>
    </span>
  );
}

/** (i) button + sheet. Put definitions and research notes here instead of paragraphs under charts. */
export function InfoButton({ title, children, label }: { title: string; children: ReactNode; label?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className="sk-info pressable" aria-label={label ?? `About ${title}`} aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <Icon name="info" size={18} stroke={2} />
      </button>
      <Sheet open={open} onClose={() => setOpen(false)} title={title}>
        <div className="sk-sheet">{children}</div>
      </Sheet>
    </>
  );
}

/** Card header: title (+ optional muted note) on the left, trailing controls (segmented range, (i)) on the right. */
export function CardHead({ title, note, children, level = 3 }: { title: ReactNode; note?: ReactNode; children?: ReactNode; level?: 2 | 3 }) {
  const H = level === 2 ? 'h2' : 'h3';
  return (
    <div className="sk-head">
      <div className="sk-head-text"><H className="chart-title">{title}</H>{note && <div className="chart-note">{note}</div>}</div>
      {children && <div className="sk-head-tail">{children}</div>}
    </div>
  );
}
