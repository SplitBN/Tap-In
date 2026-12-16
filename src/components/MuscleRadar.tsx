// Muscle-bias radar ("hexagon"): sets per muscle group as a filled shape over 8 axes, from the volume.muscleBias command.
// Outer shape = direct + ½ indirect, inner darker shape = direct sets only; dashed green ring = the 10–20 weekly sets
// context band (only when the numbers are per week). Tap / focus an axis → readout with direct / indirect and the muscles.
// The per-muscle bar list (MuscleVolume) is the table view behind "Per muscle".
import { useLiveQuery } from 'dexie-react-hooks';
import { Fragment, useState, type KeyboardEvent } from 'react';
import { run } from '../api/registry';
import { volumeMuscleBias, type MuscleBias } from '../api/volume';
import { evidenceGet } from '../api/evidence';
import { MUSCLE_GROUPS, radarPoint, radarScale, type GroupSets } from '../lib/muscleGroups';
import { titleCase } from '../lib/format';
import { Icon } from './Icon';
import { CardHead, InfoButton } from './StatKit';
import { MuscleVolume, MuscleVolumeLegend } from './MuscleVolume';
import './StatKit.css';

type Query = { planId: string } | { workoutId: string } | { sessionId: string } | { days: number };
const n1 = (v: number) => (Number.isInteger(v) ? String(v) : v.toFixed(1));

const W = 360, H = 300, CX = W / 2, CY = 148, R = 106;

export function MuscleRadar({ data, label }: { data: MuscleBias; label: string }) {
  const [sel, setSel] = useState<number | null>(null);
  const g = data.groups;
  const N = g.length;
  const ref = data.reference;
  const { max, rings } = radarScale(Math.max(...g.map((x) => x.sets)), ref ? ref.high + 2 : 4);
  const poly = (vals: number[]) => vals.map((v, i) => { const p = radarPoint(i, N, v, max, R, CX, CY); return `${p.x.toFixed(1)},${p.y.toFixed(1)}`; }).join(' ');
  const ringPath = (v: number) => `M${poly(g.map(() => v)).split(' ').join(' L')} Z`;
  const pick = (i: number) => setSel(sel === i ? null : i);
  const key = (e: KeyboardEvent, i: number) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(i); }
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { e.preventDefault(); setSel((i + 1) % N); focusAxis((i + 1) % N, e); }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') { e.preventDefault(); setSel((i + N - 1) % N); focusAxis((i + N - 1) % N, e); }
  };
  const cur = sel != null ? g[sel] : null;
  const summary = `${label}. ` + g.map((x) => `${x.label} ${n1(x.sets)}`).join(', ') + (ref ? `. Context band ${ref.low} to ${ref.high} sets per week.` : '');
  return (
    <>
      <div className="mb-wrap">
        <svg className="mb-svg" viewBox={`0 0 ${W} ${H}`} role="group" aria-label={summary}>
          {/* gridlines: polygons at a few set counts, spokes */}
          {rings.map((v, i) => <polygon key={v} className={'mb-ring' + (i === rings.length - 1 ? ' outer' : '')} points={poly(g.map(() => v))} />)}
          {g.map((_, i) => { const p = radarPoint(i, N, max, max, R, CX, CY); return <line key={i} className="mb-spoke" x1={CX} y1={CY} x2={p.x} y2={p.y} />; })}
          {ref && <>
            <path className="mb-band" d={`${ringPath(ref.high)} ${ringPath(ref.low)}`} />
            <polygon className="mb-band-edge" points={poly(g.map(() => ref.low))} />
            <polygon className="mb-band-edge" points={poly(g.map(() => ref.high))} />
          </>}
          {rings.map((v) => { const p = radarPoint(0.5, N, v, max, R, CX, CY); return <text key={v} className="mb-ring-label" x={p.x + 3} y={p.y + 3}>{v}</text>; })}
          <polygon className="mb-shape" points={poly(g.map((x) => x.sets))} />
          <polygon className="mb-shape-direct" points={poly(g.map((x) => x.direct))} />
          {g.map((x, i) => { const p = radarPoint(i, N, x.sets, max, R, CX, CY); return x.sets > 0 && <circle key={x.id} className={'mb-dot' + (sel === i ? ' on' : '')} cx={p.x} cy={p.y} r={sel === i ? 5.5 : 4} />; })}
          {/* axis labels with values; each is a button */}
          {g.map((x, i) => {
            const lp = radarPoint(i, N, max, max, R + 20, CX, CY);
            const dx = lp.x - CX;
            const anchor = Math.abs(dx) < 4 ? 'middle' : dx > 0 ? 'start' : 'end';
            const top = lp.y < CY - R * 0.6, bottom = lp.y > CY + R * 0.6;
            const ly = top ? lp.y - 12 : bottom ? lp.y + 4 : lp.y - 6;
            return (
              <g key={x.id} className={'mb-axis' + (sel === i ? ' on' : '') + (x.sets === 0 ? ' zero' : '')} role="button" tabIndex={0}
                aria-pressed={sel === i} aria-label={`${x.label}: ${n1(x.sets)} sets, ${n1(x.direct)} direct, ${n1(x.indirect)} indirect`}
                data-axis={i} onClick={() => pick(i)} onKeyDown={(e) => key(e, i)}>
                <rect className="mb-hit" x={anchor === 'middle' ? lp.x - 42 : anchor === 'start' ? lp.x - 8 : lp.x - 84} y={ly - 14} width={92} height={36} rx={8} />
                {/* the vertex itself is a tap target too (22px radius) */}
                {(() => { const vp = radarPoint(i, N, x.sets, max, R, CX, CY); return <circle className="mb-hit" cx={vp.x} cy={vp.y} r={14} />; })()}
                <text className="mb-label" x={lp.x} y={ly} textAnchor={anchor}>{x.label}</text>
                <text className="mb-val" x={lp.x} y={ly + 16} textAnchor={anchor}>{n1(x.sets)}</text>
              </g>
            );
          })}
        </svg>
      </div>
      <div className="mb-readout" aria-live="polite">
        {cur ? <Readout g={cur} perWeek={!!ref} /> : (
          <span className="mb-readout-main">
            <span className="mb-readout-sub">Tap a muscle group for its sets</span>
          </span>
        )}
      </div>
    </>
  );
}

function focusAxis(i: number, e: KeyboardEvent) {
  (e.currentTarget.parentElement?.querySelector(`[data-axis="${i}"]`) as SVGGElement | null)?.focus();
}

function Readout({ g, perWeek }: { g: GroupSets; perWeek: boolean }) {
  return (
    <span className="mb-readout-main">
      <span className="row" style={{ gap: 8, alignItems: 'baseline' }}>
        <span className="mb-readout-name grow">{g.label}</span>
        <span className="mb-readout-val num">{n1(g.sets)}<small>{perWeek ? 'sets/wk' : 'sets'}</small></span>
      </span>
      <span className="mb-readout-sub num">{n1(g.direct)} direct · {n1(g.indirect)} indirect (½)</span>
      {g.muscles.length > 0 && (
        <span className="mb-chips">
          {g.muscles.map((m) => (
            <span key={m.muscle} className="mb-chip num"><i className={m.direct ? '' : 'ind'} />{titleCase(m.muscle)} {m.direct ? n1(m.direct) : ''}{m.indirect ? `${m.direct ? ' + ' : '+'}${n1(m.indirect)}` : ''}</span>
          ))}
        </span>
      )}
    </span>
  );
}

const BASIS: Record<MuscleBias['basis'], string> = {
  rotation: 'Planned working sets of every workout in the plan, once. If you run the whole plan once a week, that is your week.',
  workout: 'Planned working sets of this workout.',
  session: 'Working sets done in this workout.',
  week: 'Working sets done in finished workouts, per week (the window total × 7 ÷ days).',
  days: 'Working sets done in finished workouts in this window.',
};

/** Card: title, optional 7D / 28D switch, the radar, legend, per-muscle table view and an (i) sheet with the rules + evidence. */
export function MuscleBiasCard({ query, title = 'Muscle bias', note, ranges }: { query?: Query; title?: string; note?: string; ranges?: { days: number; label: string }[] }) {
  const [days, setDays] = useState(ranges?.[0]?.days ?? 7);
  const q: Query = ranges ? { days } : query!;
  const data = useLiveQuery(() => run(volumeMuscleBias, q), [JSON.stringify(q)]);
  const [table, setTable] = useState(false);
  const empty = !!data && data.groups.every((x) => x.sets === 0);
  const rows = data ? data.groups.flatMap((x) => x.muscles.map((m) => ({ muscle: m.muscle, direct: m.direct, indirect: m.indirect, fractional: m.direct + m.indirect / 2 })))
    .sort((a, b) => b.fractional - a.fractional) : [];
  return (
    <section className="card mb-card" aria-label={title}>
      <CardHead title={title} note={note}>
        {ranges && (
          <div className="sk-seg" role="group" aria-label="Window">
            {ranges.map((r) => <button key={r.days} aria-pressed={days === r.days} onClick={() => setDays(r.days)}>{r.label}</button>)}
          </div>
        )}
        <InfoButton title="Muscle bias"><BiasInfo data={data} /></InfoButton>
      </CardHead>
      {!data ? <div className="mb-empty" /> : empty ? (
        <div className="mb-empty"><Icon name="target" size={32} /><span>No working sets {data.basis === 'week' || data.basis === 'days' ? 'in this window' : 'yet'}</span></div>
      ) : (
        <>
          <MuscleRadar data={data} label={title} />
          <div className="mb-legend" aria-hidden>
            <span><i />{data.basis === 'week' ? 'Sets / week' : 'Sets'} (direct + ½ indirect)</span>
            {data.reference && <span><i className="band" />{data.reference.low}–{data.reference.high} / muscle</span>}
          </div>
          <button className="mb-more pressable" aria-expanded={table} onClick={() => setTable(!table)}>
            <span className="grow" style={{ textAlign: 'start' }}>Per muscle</span><Icon name={table ? 'chevronUp' : 'chevronDown'} size={18} />
          </button>
          {table && <div style={{ marginTop: 4 }}><MuscleVolumeLegend /><MuscleVolume rows={rows} label={`${title}: sets per muscle`} /></div>}
        </>
      )}
    </section>
  );
}

function BiasInfo({ data }: { data?: MuscleBias }) {
  const ev = useLiveQuery(async () => (data?.reference ? Promise.all(data.reference.evidenceIds.map((id) => run(evidenceGet, { id }))) : []), [!!data?.reference]);
  return (
    <>
      {data && <p><b>One number = </b>{BASIS[data.basis]}</p>}
      <p><b>Counting.</b> Each working set adds 1 to a group when the exercise's main muscle is in it (direct), or ½ when it only assists (indirect, e.g. bench press → triceps). A set counts once per group, so Back is not lats + middle back added up. ½ for assisting muscles is a common convention, not an established standard.</p>
      <dl>
        {MUSCLE_GROUPS.map((g) => <Fragment key={g.id}><dt>{g.label}</dt><dd>{g.muscles.map(titleCase).join(', ')}</dd></Fragment>)}
      </dl>
      {data?.reference ? (
        <>
          <p><b>Green band: {data.reference.low}–{data.reference.high} sets per muscle per week.</b> More weekly sets gave more growth on average, with diminishing returns; about 10–20 hard sets per muscle is a common practical range. It is per muscle, so for groups with several muscles check “Per muscle”. Context, not a target or a limit.</p>
          {ev?.map((e) => (
            <p key={e.id} className="sk-cite">{e.question} ({e.certainty} certainty, {e.evidenceType}). {e.citations.map((c) => `${c.authors.split(',')[0]} ${c.year}, ${c.journal}`).join('; ')}.</p>
          ))}
        </>
      ) : <p className="sk-cite">The weekly 10–20 sets band only shows on weekly numbers (Stats).</p>}
    </>
  );
}
