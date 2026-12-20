import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { ExName, ExerciseThumb } from '../components/ExercisePicker';
import { exerciseLabel } from '../lib/equipment';
import { Icon } from '../components/Icon';
import { Sheet } from '../components/Sheet';
import { TimeChart, type TPoint } from '../components/TimeChart';
import { useChartEvents } from '../components/chartEvents';
import { ImportHint } from '../components/ImportHint';
import { db } from '../db/db';
import { useSettings } from '../db/settings';
import type { LoadType, Unit } from '../db/types';
import { effortText, fmtWeight, plural, relDay, setText } from '../lib/format';
import { dateKey, keyToDate, shiftDate } from '../lib/nutrition';
import { fromKg, RELIABLE_MAX_RTF, rirToRpe } from '../lib/science';
import { run } from '../api/registry';
import { progressExercise, progressExerciseSeries, progressSessions, type ExerciseSeries } from '../api/progress';
import { exercisesFamily } from '../api/gym';
import { groupOf } from '../lib/variants';
import { ExerciseInfo } from './Session';
import { RepeatRows, SaveAsWorkoutSheet, useRepeatWorkout } from '../components/RepeatWorkout';
import { ExThumb } from '../components/ExThumb';
import { DateChip, InfoButton, MiniStat, PrBadge, StatTile, TileRow } from '../components/StatKit';
import { weekStartMs } from '../lib/series';

/** Volume in the display unit, rounded, with thousands separators ("8,450 kg"). */
export const fmtVolume = (kg: number, unit: Unit) => `${Math.round(fromKg(kg, unit)).toLocaleString()} ${unit}`;

export function HistoryPage() {
  const settings = useSettings();
  const nav = useNavigate();
  const rows = useLiveQuery(() => run(progressSessions, { limit: 200 }), []);
  const exIds = [...new Set((rows ?? []).flatMap((s) => s.exerciseIds.slice(0, 5)))].join('|');
  const exMap = useLiveQuery(async () => Object.fromEntries((await db.exercises.bulkGet(exIds ? exIds.split('|') : [])).filter(Boolean).map((e) => [e!.id, e!])), [exIds]) ?? {};
  const [menuFor, setMenuFor] = useState<{ id: string; name: string } | null>(null);
  const [saveAs, setSaveAs] = useState<{ id: string; name: string } | null>(null);
  const repeat = useRepeatWorkout();
  return (
    <div className="page" data-role="gym">
      <header className="page-head">
        <button className="icon-btn" aria-label="Back" onClick={() => nav('/plans')}><Icon name="chevronLeft" /></button>
        <h1 className="small">History</h1>
        <button className="icon-btn" aria-label="Stats" onClick={() => nav('/stats')}><Icon name="chart" size={20} /></button>
      </header>
      {!rows ? null : rows.length ? (
        <div className="hs-list">
          {weekGroups(rows).map(([ws, list]) => (
            <section key={ws} className="hs-list" aria-label={weekLabel(ws)}>
              <h2 className="hs-week"><span>{weekLabel(ws)}</span><span className="num">{plural(list.length, 'workout', 'workouts')} · {plural(list.reduce((a, s) => a + s.workingSets, 0), 'set', 'sets')}</span></h2>
              {list.map((s) => {
                const d = keyToDate(s.date);
                const when = relDay(d.getTime());
                return (
                  <div key={s.id} className="hs-card">
                    <Link to={`/session/${s.id}`} className="hs-link pressable"
                      aria-label={`${s.name}, ${when}: ${s.minutes} minutes, ${plural(s.workingSets, 'set', 'sets')}${s.volumeKg > 0 ? `, ${fmtVolume(s.volumeKg, settings.unit)}` : ''}${s.prs ? `, ${plural(s.prs, 'personal record', 'personal records')}` : ''}`}>
                      <DateChip date={d} today={s.date === dateKey()} />
                      <span className="hs-main" aria-hidden>
                        <span className="hs-title"><span className="hs-name grow">{s.name}</span><PrBadge n={s.prs} /></span>
                        <span className="hs-stats">
                          <MiniStat icon="timer">{s.minutes}<span className="faint"> min</span></MiniStat>
                          <MiniStat icon="layers">{s.workingSets}<span className="faint"> sets</span></MiniStat>
                          {s.volumeKg > 0 && <MiniStat icon="chart">{Math.round(fromKg(s.volumeKg, settings.unit)).toLocaleString()}<span className="faint"> {settings.unit}</span></MiniStat>}
                        </span>
                        {s.exerciseIds.length > 0 && (
                          <span className="thumb-pill">
                            {s.exerciseIds.slice(0, 5).map((id, i) => <ExThumb key={i} ex={exMap[id]} size="sm" />)}
                            {s.exerciseIds.length > 5 && <span className="thumb-more num">+{s.exerciseIds.length - 5}</span>}
                          </span>
                        )}
                      </span>
                    </Link>
                    <button className="icon-btn sm hs-more" aria-label={`${s.name}, ${when}: options`} aria-haspopup="dialog" onClick={() => setMenuFor({ id: s.id, name: s.name })}>
                      <Icon name="more" size={20} stroke={3} />
                    </button>
                  </div>
                );
              })}
            </section>
          ))}
        </div>
      ) : <div className="empty"><Icon name="history" size={40} /><h3>No workouts yet</h3><p>Finished workouts land here.</p><Link to="/" className="btn primary"><Icon name="play" size={18} /> Start a workout</Link><ImportHint from="Alpha Progression" /></div>}
      <Sheet open={!!menuFor} onClose={() => setMenuFor(null)} title={menuFor?.name} role="gym">
        {menuFor && (
          <div className="am"><div className="group">
            <button className="am-row pressable" onClick={() => { const id = menuFor.id; setMenuFor(null); nav(`/session/${id}`); }}><Icon name="chart" /><span className="grow">Open</span></button>
            <RepeatRows onRepeat={() => repeat(menuFor.id, () => setMenuFor(null))} onSaveAs={() => { setSaveAs(menuFor); setMenuFor(null); }} />
          </div></div>
        )}
      </Sheet>
      <SaveAsWorkoutSheet open={!!saveAs} sessionId={saveAs?.id ?? ''} sessionName={saveAs?.name ?? ''} onClose={() => setSaveAs(null)} />
    </div>
  );
}

/** Sessions (newest first) grouped by Monday-start week. */
function weekGroups<T extends { date: string }>(rows: T[]) {
  const out: [number, T[]][] = [];
  for (const r of rows) {
    const ws = weekStartMs(keyToDate(r.date).getTime());
    if (out.at(-1)?.[0] === ws) out.at(-1)![1].push(r); else out.push([ws, [r]]);
  }
  return out;
}
function weekLabel(ws: number) {
  const cur = weekStartMs(Date.now());
  if (ws === cur) return 'This week';
  if (ws === weekStartMs(cur - 1)) return 'Last week';
  return `Week of ${new Date(ws).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`;
}

type Range = '3M' | '1Y' | 'All';

/** "100 kg", "BW+10 kg", "BW−20 kg" — the logged load the way the set list shows it. */
function loadText(loadType: LoadType, loadKg: number, unit: Unit) {
  if (loadType === 'weighted') return fmtWeight(loadKg, unit);
  if (loadType === 'bodyweight') return loadKg ? `BW+${fmtWeight(loadKg, unit)}` : 'BW';
  return `BW−${fmtWeight(loadKg, unit)}`;
}
const shortDate = (key: string) => keyToDate(key).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: key.slice(0, 4) === String(new Date().getFullYear()) ? undefined : 'numeric' });

/** Per-exercise progress: all-time records, charts over a chosen range, then every session with its sets. */
export function ExerciseHistoryPage() {
  const { id } = useParams();
  const nav = useNavigate();
  const settings = useSettings();
  const u = settings.unit;
  const ex = useLiveQuery(() => db.exercises.get(id!), [id]);
  const [info, setInfo] = useState(false);
  const [range, setRange] = useState<Range>('All');
  const from = useMemo(() => (range === 'All' ? undefined : shiftDate(dateKey(), range === '3M' ? -91 : -365)), [range]);
  // variants of the same lift: switch between them, or roll them all up into one history
  const fam = useLiveQuery(async () => (ex && groupOf(ex) ? run(exercisesFamily, { exerciseId: ex.id }) : null), [ex?.id, ex?.family]);
  const variants = fam && fam.members.length > 1 ? fam.members : null;
  const [combined, setCombined] = useState(false);
  const data = useLiveQuery(() => run(progressExercise, { exerciseId: id!, from, family: combined && !!variants }), [id, from, combined, !!variants]);
  // keep the selected variant chip in view (horizontal scroll of the chip row only, never the page)
  const chipsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const row = chipsRef.current; const chip = row?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (row && chip && (chip.offsetLeft < row.scrollLeft || chip.offsetLeft + chip.offsetWidth > row.scrollLeft + row.clientWidth)) row.scrollLeft = chip.offsetLeft - 16;
  }, [id, combined, !!variants]);
  const variantName = (exId: string) => { const m = fam?.members.find((x) => x.id === exId); return m ? m.text || 'Standard' : ''; };

  if (!data) return null;
  const lt = data.exercise.loadType;
  // effort in the user's chosen notation; RIR shown as RPE only where the RIR-based scale maps one-to-one (science.ts)
  const effort = (rir: number | null) => { const e = rir == null ? null : effortText({ rir, rpe: rirToRpe(rir) }, settings.effortMode); return e == null ? '' : settings.effortMode === 'rir' ? ` @${e} RIR` : ` @${e}`; };
  const rows = data.sessions;

  const everAdded = data.sessions.some((r) => (r.heaviest?.loadKg ?? 0) > 0) || (data.records.heaviest?.loadKg ?? 0) > 0;

  const rec = data.records;
  const newestFirst = [...rows].reverse();
  return (
    <div className="page wide" data-role="gym">
      <header className="page-head">
        <button className="icon-btn" aria-label="Back" onClick={() => nav(-1)}><Icon name="chevronLeft" /></button>
        <h1 className="small ellipsis">{ex ? <ExName ex={ex} /> : data.exercise.label}</h1>
        {ex && <button className="icon-btn" aria-label="How to do it" onClick={() => setInfo(true)}><Icon name="info" size={20} /></button>}
      </header>

      {variants && (
        <div className="chips" role="group" aria-label="Variants" style={{ marginBottom: 12 }} ref={chipsRef}>
          <button className="chip" aria-pressed={combined} onClick={() => setCombined(true)}><Icon name="layers" size={16} stroke={2.2} />All</button>
          {variants.map((m) => (
            <button key={m.id} className="chip" aria-pressed={!combined && m.id === id}
              onClick={() => { setCombined(false); if (m.id !== id) nav(`/exercise/${m.id}`, { replace: true }); }}>{m.text || 'Standard'}</button>
          ))}
        </div>
      )}
      <div className="row" style={{ gap: 12, marginBottom: 12 }}>
        <ExerciseThumb ex={ex} size={56} />
        <div className="grow" style={{ minWidth: 0 }}>
          <TileRow label="Overview">
            <StatTile icon="history" label="Sessions" value={data.totalSessions} />
            <StatTile icon="calendar" label="Since" value={data.firstDate ? shortDate(data.firstDate) : '–'} />
          </TileRow>
        </div>
      </div>

      {data.totalSessions > 0 && (
        <>
          <h2 className="section-title">Records</h2>
          <div className="rk-grid">
            {rec.bestE1rm && <RecTile icon="medal" tone="gold" label="Est. 1RM" value={`${rec.bestE1rm.lowerBound ? '≥' : rec.bestE1rm.reliable ? '' : '≈'}${fmtWeight(rec.bestE1rm.kg, u, false)}`} unit={u}
              sub={`${loadText(lt, rec.bestE1rm.loadKg, u)} × ${rec.bestE1rm.reps} · ${shortDate(rec.bestE1rm.date)}`} to={`/session/${rec.bestE1rm.sessionId}`} />}
            {rec.heaviest && (lt !== 'bodyweight' || everAdded) && <RecTile icon="dumbbell" label={lt === 'assisted' ? 'Least assist' : lt === 'bodyweight' ? 'Most added' : 'Heaviest'}
              value={lt === 'weighted' ? fmtWeight(rec.heaviest.loadKg, u, false) : loadText(lt, rec.heaviest.loadKg, u)} unit={lt === 'weighted' ? u : undefined} sub={`× ${rec.heaviest.reps} · ${shortDate(rec.heaviest.date)}`} to={`/session/${rec.heaviest.sessionId}`} />}
            {rec.mostReps && <RecTile icon="bolt" label="Most reps" value={`${rec.mostReps.reps}`} sub={`${loadText(lt, rec.mostReps.loadKg, u)} · ${shortDate(rec.mostReps.date)}`} to={`/session/${rec.mostReps.sessionId}`} />}
            {rec.bestVolume && <RecTile icon="layers" label="Best volume" value={Math.round(fromKg(rec.bestVolume.kg, u)).toLocaleString()} unit={u} sub={shortDate(rec.bestVolume.date)} to={`/session/${rec.bestVolume.sessionId}`} />}
          </div>
          {rec.repRecords.length > 1 && (<>
            <h3 className="rec-sub" aria-hidden>Rep records</h3>
            <div className="rk-reps" role="list" aria-label="Rep records: most reps at each load">
              {rec.repRecords.slice(0, 8).map((r) => (
                <Link key={r.loadKg} role="listitem" to={`/session/${r.sessionId}`} className="rk-rep pressable" aria-label={`${loadText(lt, r.loadKg, u)} for ${r.reps} reps, ${shortDate(r.date)}`}>
                  <span className="num" aria-hidden>{loadText(lt, r.loadKg, u)}</span><b className="num" aria-hidden>× {r.reps}</b><span className="num" aria-hidden>{shortDate(r.date)}</span>
                </Link>
              ))}
            </div>
          </>)}

          <div className="row" style={{ margin: '22px 4px 8px' }}>
            <h2 className="section-title grow" style={{ margin: 0 }}>Progress</h2>
            <InfoButton title="How progress is estimated">
              <p><b>e1RM</b> = estimated one-rep max (Wathen equation on reps to failure = reps + RIR; LeSuer et al. 1997).</p>
              <p><b>e10RM</b> = the weight for 10 reps to failure from the same equation (≈ 74% of e1RM).</p>
              <p><b>Hollow dots and ≥:</b> no effort logged, so reps alone (a lower bound). <b>Dim dots and ≈:</b> more than {RELIABLE_MAX_RTF} reps to failure, where estimates are less accurate (Reynolds et al. 2006).</p>
              <p>No line is drawn across breaks longer than 6 weeks.</p>
            </InfoButton>
          </div>
          <ExerciseMetrics exerciseId={id!} family={combined && !!variants} loadType={lt} unit={u} effort={effort} />
        </>
      )}

      <div className="row" style={{ margin: '22px 0 10px' }}>
        <h2 className="section-title grow" style={{ margin: '0 6px' }}>Sessions</h2>
        <div className="seg range-seg" role="group" aria-label="Sessions: time range">
          {(['3M', '1Y', 'All'] as Range[]).map((r) => <button key={r} aria-pressed={range === r} onClick={() => setRange(r)}>{r}</button>)}
        </div>
      </div>
      <div className="stack" style={{ gap: 8 }}>
        {newestFirst.map((r, i) => {
          // the pinned setup (bench angle, seat…) that workout was done with: shown where it changed
          const pinText = (x?: typeof r) => [x?.pinned.everywhere, x?.pinned.plan].filter(Boolean).join(' · ');
          const pin = pinText(r);
          const pinShown = pin && pin !== pinText(newestFirst[i + 1]) ? pin : '';
          const best = r.sets.reduce<(typeof r.sets)[number] | null>((m, l) => (l.e1rm && (!m?.e1rm || l.e1rm.kg > m.e1rm.kg) ? l : m), null);
          const d = keyToDate(r.date);
          return (
            <Link key={r.sessionId} to={`/session/${r.sessionId}`} className="card xs-card pressable"
              aria-label={`${d.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}: ${plural(r.workingSets, 'set', 'sets')}${r.bestSet ? `, best ${loadText(lt, r.bestSet.loadKg, u)} × ${r.bestSet.reps}` : ''}${r.prCount ? `, ${plural(r.prCount, 'personal record', 'personal records')}` : ''}${pinShown ? `, pinned note: ${pinShown}` : ''}`}>
              <span className="xs-top" aria-hidden>
                <DateChip date={d} />
                <span className="grow">
                  <span className="row" style={{ gap: 6 }}><MiniStat icon="layers">{r.workingSets}<span className="faint"> sets</span></MiniStat>{r.volumeKg > 0 && <MiniStat icon="chart">{Math.round(fromKg(r.volumeKg, u)).toLocaleString()}<span className="faint"> {u}</span></MiniStat>}</span>
                  {combined && <span className="xs-best" style={{ display: 'block' }}>{r.exerciseIds.map(variantName).filter(Boolean).join(' + ')}</span>}
                  {r.prCount > 0 && <span style={{ display: 'block', marginTop: 4 }}><PrBadge n={r.prCount} /></span>}
                </span>
                {r.bestSet?.e1rmKg && <span className="xs-e1rm num"><b>{r.bestSet.e1rmLowerBound ? '≥' : r.bestSet.e1rmReliable ? '' : '≈'}{fmtWeight(r.bestSet.e1rmKg, u, false)}</b><span>e1RM {u}</span></span>}
              </span>
              {pinShown && <span className="xs-pin"><Icon name="pin" size={13} /><span>{pinShown}</span></span>}
              <span className="xs-sets" aria-hidden>
                {r.sets.map((l) => (
                  <span key={l.id} className={'xs-set num' + (l.kind === 'warmup' ? ' warm' : l.kind === 'drop' ? ' drop' : '') + (l === best ? ' best' : '')}
                    title={l.e1rm ? `e1RM ${l.e1rm.lowerBound ? '≥' : l.e1rm.reliable ? '' : '≈'}${fmtWeight(l.e1rm.kg, u)}` : undefined}>
                    {l.kind === 'warmup' && <small>W</small>}{l.kind === 'drop' && <small>↳</small>}{l.side !== 'both' && <small>{l.side === 'left' ? 'L' : 'R'}</small>}
                    {setText(l, u, settings.effortMode).replace(/ × /, '\u2009×\u2009')}
                  </span>
                ))}
              </span>
            </Link>
          );
        })}
        {!rows.length && <p className="empty">{data.totalSessions ? 'No sessions in this range.' : 'No sets logged for this exercise yet.'}</p>}
      </div>
      {ex && <Sheet open={info} onClose={() => setInfo(false)} title={exerciseLabel(ex)}><ExerciseInfo ex={ex} /></Sheet>}
    </div>
  );
}

function RecTile({ icon, tone, label, value, unit, sub, to }: { icon: string; tone?: 'gold'; label: string; value: string; unit?: string; sub: string; to: string }) {
  return (
    <Link to={to} className="rk-tile pressable" aria-label={`${label}: ${value}${unit ? ` ${unit}` : ''}, ${sub}`}>
      <span className="sk-tile-top" aria-hidden><span className={'sk-ic ' + (tone ?? 'role')}><Icon name={icon} size={16} stroke={2.2} /></span><span className="sk-label">{label}</span></span>
      <span className="sk-value num" aria-hidden>{value}{unit && <small>{unit}</small>}</span>
      <span className="sk-sub num" aria-hidden>{sub}</span>
    </Link>
  );
}

type MetricKey = 'e1rm' | 'e10rm' | 'top' | 'max' | 'vol' | 'reps' | 'sets' | 'wkvol' | 'wksets';
type SRow = ExerciseSeries['sessions'][number];
type WRow = ExerciseSeries['weeks'][number];
interface MetricDef { chip: string; title: string; note?: string; points: TPoint[]; fmt: (v: number) => string; kind?: 'line' | 'bar'; integer?: boolean; zero?: boolean; good?: 'up' | 'down' }

/** Metric switcher + one big maximizable chart, from progress.exerciseSeries (all time; the chart's own range chips zoom). */
function ExerciseMetrics({ exerciseId, family, loadType: lt, unit: u, effort }: { exerciseId: string; family: boolean; loadType: LoadType; unit: Unit; effort: (rir: number | null) => string }) {
  const data = useLiveQuery(() => run(progressExerciseSeries, { exerciseId, family }), [exerciseId, family]);
  const [metric, setMetric] = useState<MetricKey>('e1rm');
  const events = useChartEvents();
  const chart = useMemo(() => {
    if (!data) return null;
    const W = (kg: number) => Math.round(fromKg(kg, u) * 10) / 10;
    const fmtW = (v: number) => `${v.toLocaleString(undefined, { maximumFractionDigits: 1 })} ${u}`;
    const fmtVol = (v: number) => `${Math.round(v).toLocaleString()} ${u}`;
    const S = data.sessions;
    const sp = (f: (r: SRow) => number | null, cap: (r: SRow) => string | undefined, flags: (r: SRow) => Partial<TPoint> = () => ({})): TPoint[] =>
      S.flatMap((r) => { const v = f(r); return v == null ? [] : [{ t: r.t, v, key: r.sessionId, caption: cap(r), ...flags(r) }]; });
    const wp = (f: (w: WRow) => number, cap: (w: WRow) => string): TPoint[] => data.weeks.map((w) => ({ t: w.t, v: f(w), key: w.weekStart, caption: cap(w), partial: w.inProgress }));
    const best = (r: SRow) => (r.bestSet ? `${loadText(lt, r.bestSet.loadKg, u)} × ${r.bestSet.reps}${effort(r.bestSet.rir)}` : undefined);
    const eFlags = (r: SRow) => ({ lowerBound: r.e1rmLowerBound, unreliable: r.e1rmUnreliable, pr: r.pr.e1rm });
    const bwNote = lt === 'weighted' ? 'Best set each session' : 'Best set each session, incl. bodyweight';
    const top: MetricDef = lt === 'assisted'
      ? { chip: 'Assist', title: 'Assistance', note: 'Least assistance each session · lower is stronger', points: sp((r) => (r.topLoadKg == null ? null : W(r.topLoadKg)), (r) => `× ${r.topReps}`, (r) => ({ pr: r.pr.top })), fmt: fmtW, good: 'down' }
      : { chip: lt === 'bodyweight' ? 'Added' : 'Top', title: lt === 'bodyweight' ? 'Heaviest added weight' : 'Heaviest weight', note: 'Heaviest working set each session',
        points: sp((r) => (r.topLoadKg == null || (lt === 'bodyweight' && !r.topLoadKg) ? null : W(r.topLoadKg)), (r) => `× ${r.topReps}`, (r) => ({ pr: r.pr.top })), fmt: fmtW, good: 'up' };
    const all: Record<MetricKey, MetricDef> = {
      e1rm: { chip: 'e1RM', title: 'Estimated 1RM', note: bwNote, points: sp((r) => (r.e1rmKg == null ? null : W(r.e1rmKg)), best, eFlags), fmt: fmtW, good: 'up' },
      e10rm: { chip: 'e10RM', title: 'Estimated 10RM', note: 'Weight for 10 reps to failure, from the best set', points: sp((r) => (r.e10rmKg == null ? null : W(r.e10rmKg)), best, eFlags), fmt: fmtW, good: 'up' },
      top,
      max: { chip: 'Max reps', title: 'Most reps in a set', points: sp((r) => r.mostReps || null, (r) => (r.topLoadKg != null ? loadText(lt, r.topLoadKg, u) : undefined), (r) => ({ pr: r.pr.mostReps })), fmt: (v) => plural(v, 'rep', 'reps'), integer: true, good: 'up' },
      vol: { chip: 'Vol', title: 'Session volume', note: 'Weight × reps, warm-ups excluded', points: sp((r) => (r.volumeKg > 0 ? Math.round(fromKg(r.volumeKg, u)) : null), (r) => plural(r.hardSets, 'set', 'sets'), (r) => ({ pr: r.pr.volume })), fmt: fmtVol, zero: true },
      reps: { chip: 'Reps', title: 'Total reps', note: 'Working and drop sets each session', points: sp((r) => r.totalReps || null, (r) => plural(r.hardSets, 'set', 'sets'), (r) => ({ pr: r.pr.totalReps })), fmt: (v) => plural(v, 'rep', 'reps'), integer: true, zero: true },
      sets: { chip: 'Sets', title: 'Hard sets per session', note: 'Working sets, a left + right pair counts once', points: sp((r) => r.hardSets || null, (r) => plural(r.totalReps, 'rep', 'reps')), fmt: (v) => plural(v, 'set', 'sets'), integer: true, zero: true },
      wkvol: { chip: 'Wk vol', title: 'Weekly volume', note: 'Weight × reps per week (Mon–Sun)', points: wp((w) => Math.round(fromKg(w.volumeKg, u)), (w) => (w.sessions ? `${plural(w.sessions, 'session', 'sessions')} · ${plural(w.hardSets, 'set', 'sets')}` : 'no sessions')), fmt: fmtVol, kind: 'bar' },
      wksets: { chip: 'Wk sets', title: 'Hard sets per week', note: 'Working sets per week (Mon–Sun)', points: wp((w) => w.hardSets, (w) => (w.sessions ? plural(w.sessions, 'session', 'sessions') : 'no sessions')), fmt: (v) => plural(v, 'set', 'sets'), kind: 'bar', integer: true },
    };
    const keys: MetricKey[] = ['e1rm', 'e10rm', ...(lt === 'weighted' || lt === 'assisted' || data.everAdded ? ['top' as const] : []), ...(lt !== 'weighted' ? ['max' as const] : []), 'vol', 'wkvol', 'sets', 'wksets', 'reps'];
    return { all, keys };
  }, [data, lt, u, effort]);
  if (!chart) return null;
  const key = chart.keys.includes(metric) ? metric : chart.keys[0];
  const c = chart.all[key];
  return (
    <TimeChart title={c.title} note={c.note} points={c.points} fmt={c.fmt} kind={c.kind ?? 'line'} integer={c.integer} zeroBased={c.zero} height={200} good={c.good} events={events}
      rowHref={c.kind === 'bar' ? undefined : (p) => (p.key ? `/session/${p.key}` : undefined)}
      header={(
        <div className="chips tc-metrics" role="group" aria-label="Metric">
          {chart.keys.map((k) => <button key={k} className="chip" aria-pressed={k === key} onClick={(e) => { setMetric(k); const row = e.currentTarget.parentElement!, b = e.currentTarget; if (b.offsetLeft < row.scrollLeft || b.offsetLeft + b.offsetWidth > row.scrollLeft + row.clientWidth) row.scrollTo({ left: b.offsetLeft - 16, behavior: 'smooth' }); }}>{chart.all[k].chip}</button>)}
        </div>
      )} />
  );
}
