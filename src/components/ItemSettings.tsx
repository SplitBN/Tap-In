import type { ReactNode } from 'react';
import { Icon } from './Icon';

/** − value + control. `label` names what it changes ("Compound rest"); the buttons say "Decrease compound rest" /
 *  "Increase compound rest" unless `less` / `more` give better words ("Remove set" / "Add set"). The value is announced. */
export function Stepper({ value, onChange, min = 0, max = 99, step = 1, format, label, less, more }: {
  value: number; onChange: (v: number) => void; min?: number; max?: number; step?: number; format?: (v: number) => ReactNode;
  label: string; less?: string; more?: string;
}) {
  const lower = label.charAt(0).toLowerCase() + label.slice(1);
  return (
    <div className="row" style={{ gap: 4 }} role="group" aria-label={label}>
      <button className="icon-btn filled" aria-label={less ?? `Decrease ${lower}`} onClick={() => onChange(Math.max(min, value - step))} disabled={value <= min}><Icon name="minus" size={18} /></button>
      <span className="num t-17" style={{ minWidth: 56, textAlign: 'center', fontWeight: 650 }} aria-live="polite">{format ? format(value) : value}</span>
      <button className="icon-btn filled" aria-label={more ?? `Increase ${lower}`} onClick={() => onChange(Math.min(max, value + step))} disabled={value >= max}><Icon name="plus" size={18} /></button>
    </div>
  );
}

export { normalizeSupersets, toggleSupersetWithNext } from '../lib/supersets';
