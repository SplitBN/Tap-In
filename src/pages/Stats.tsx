import { useLiveQuery } from 'dexie-react-hooks';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { BarChart, type Bar } from '../components/Charts';
import { Icon } from '../components/Icon';
import { useSettings } from '../db/settings';
import { titleCase, plural } from '../lib/format';
import { keyToDate } from '../lib/nutrition';
import { fromKg } from '../lib/science';
import { run } from '../api/registry';
import { progressWeekly, type WeeklyProgress } from '../api/progress';
import { CardHead, DeltaPill, InfoButton, StatTile, TileRow, pctChange } from '../components/StatKit';
import { MuscleBiasCard } from '../components/MuscleRadar';

const RANGES = [{ weeks: 12, label: '12W' }, { weeks: 26, label: '6M' }, { weeks: 52, label: '1Y' }];
const wk = (key: string) => keyToDate(key).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
const fmtMin = (m: number) => (m >= 60 ? `${Math.floor(m / 60)}h ${String(Math.round(m % 60)).padStart(2, '0')}m` : `${Math.round(m)} min`);

/** Training over time: weekly volume, workouts, time and PRs, plus hard sets per muscle this week. */
export function StatsPage() {
  const nav = useNavigate();
  const { unit } = useSettings();
  const [weeks, setWeeks] = useState(12);
  const data = useLiveQuery(() => run(progressWeekly, { weeks }), [weeks]);
  if (!data) return null;
  const W = data.weeks;
  const bars = (v: (w: WeeklyProgress['weeks'][number]) => number, cap?: (w: WeeklyProgress['weeks'][number]) => string): Bar[] =>
    W.map((w) => ({ key: w.weekStart, label: wk(w.weekStart), v: v(w), partial: w.inProgress, caption: `Week of ${wk(w.weekStart)}${cap ? ` · ${cap(w)}` : ''}` }));
  const t = data.totals;
  const vol = (kg: number) => Math.round(fromKg(kg, unit));
  const none = t.workouts === 0;

  return (
    <div className="page wide" data-role="gym">
      <header className="page-head">
        <button className="icon-btn" aria-label="Back" onClick={() => nav(-1)}><Icon name="chevronLeft" /></button>
        <h1 className="small">Stats</h1>
        <button className="icon-btn" aria-label="History" onClick={() => nav('/history')}><Icon name="history" size={20} /></button>
      </header>

      <ThisWeek data={data} unit={unit} />
      <MuscleBiasCard title="Muscle bias" ranges={[{ days: 7, label: '7D' }, { days: 28, label: '28D' }]} />

      <div className="row" style={{ margin: '22px 4px 10px' }}>
        <h2 className="section-title grow" style={{ margin: 0 }}>Trends</h2>
        <div className="seg range-seg" role="group" aria-label="Time range">
          {RANGES.map((r) => <button key={r.weeks} aria-pressed={weeks === r.weeks} onClick={() => setWeeks(r.weeks)}>{r.label}</button>)}
        </div>
      </div>
      <TileRow cols={2} label={`Totals, last ${RANGES.find((r) => r.weeks === weeks)?.label}`}>
        <StatTile icon="dumbbell" label="Workouts" value={t.workouts} sub={t.avgMinutes != null ? `avg ${fmtMin(t.avgMinutes)}` : undefined} />
        <StatTile icon="timer" label="Time" value={fmtMin(t.minutes)} />
        <StatTile icon="layers" label="Volume" value={compact(vol(t.volumeKg))} unit={unit} sub={`${t.workingSets} sets`} />
        <StatTile icon="medal" tone="gold" label="PRs" value={t.prs} />
      </TileRow>
      <div style={{ height: 12 }} />

      {none ? (
        <div className="empty"><Icon name="chart" size={40} /><h3>No workouts in this range</h3><p>Finish a workout and your weeks show up here.</p></div>
      ) : (
        <>
          <div className="chart-grid">
            <ChartCard title="Weekly volume" note="Load × reps of working sets and drops, warm-ups excluded">
              <BarChart label="Weekly volume" bars={bars((w) => vol(w.volumeKg), (w) => `${w.workingSets} sets`)} fmt={(v) => `${v.toLocaleString()} ${unit}`} />
            </ChartCard>
            <ChartCard title="Workouts per week">
              <BarChart integer label="Workouts per week" bars={bars((w) => w.workouts, (w) => (w.avgMinutes != null ? `avg ${fmtMin(w.avgMinutes)}` : 'rest week'))} fmt={(v) => `${plural(v, 'workout', 'workouts')}`} />
            </ChartCard>
            <ChartCard title="Time per week" note="Total workout time (start to finish)">
              <BarChart label="Workout time per week" bars={bars((w) => w.minutes, (w) => `${plural(w.workouts, 'workout', 'workouts')}`)} fmt={fmtMin} />
            </ChartCard>
            <ChartCard title="PRs per week" note="Each e1RM, weight or rep PR counts 1">
              <BarChart integer label="PRs per week" bars={bars((w) => w.prs)} fmt={(v) => `${plural(v, 'PR', 'PRs')}`} />
            </ChartCard>
          </div>
          <Muscles data={data} />
          <details className="card stats-table">
            <summary>Table</summary>
            <div className="table-scroll">
              <table className="num">
                <thead><tr><th scope="col">Week of</th><th scope="col">Workouts</th><th scope="col">Time</th><th scope="col">Sets</th><th scope="col">Volume ({unit})</th><th scope="col">PRs</th></tr></thead>
                <tbody>
                  {[...W].reverse().map((w) => (
                    <tr key={w.weekStart}><th scope="row">{wk(w.weekStart)}{w.inProgress ? ' (now)' : ''}</th><td>{w.workouts}</td><td>{w.minutes ? fmtMin(w.minutes) : '–'}</td><td>{w.workingSets}</td><td>{vol(w.volumeKg).toLocaleString()}</td><td>{w.prs}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </>
      )}
      <nav className="text-links" aria-label="More charts">
        <Link className="text-link" to="/exercises">Per-exercise charts</Link>
        <Link className="text-link" to="/weight">Weight</Link>
      </nav>
    </div>
  );
}

const compact = (v: number) => (v >= 100000 ? `${(v / 1000).toFixed(0)}k` : v >= 1000 ? `${(v / 1000).toFixed(1)}k` : v.toLocaleString());

/** Hero row: this week so far vs last week up to the same point (progress.weekly thisWeek / lastWeekSoFar). */
function ThisWeek({ data, unit }: { data: WeeklyProgress; unit: 'kg' | 'lb' }) {
  const a = data.thisWeek, b = data.lastWeekSoFar;
  const vol = (kg: number) => Math.round(fromKg(kg, unit));
  return (
    <section aria-label="This week so far" style={{ marginBottom: 12 }}>
      <div className="row" style={{ margin: '0 4px 8px' }}>
        <h2 className="section-title grow" style={{ margin: 0 }}>This week <span className="faint" style={{ fontWeight: 500 }}>vs last week so far</span></h2>
        <InfoButton title="This week">
          <p>So far this week (from Monday) against last week <b>up to the same day and time</b>, so a Wednesday is never compared with a full week.</p>
          <p>Last full week: <b className="num">{data.lastWeek.workouts}</b> workouts · <b className="num">{data.lastWeek.workingSets}</b> sets · <b className="num">{vol(data.lastWeek.volumeKg).toLocaleString()} {unit}</b>.</p>
          <p>Sets = working sets (a left + right pair counts once, warm-ups excluded). Volume = load × reps of working and drop sets.</p>
        </InfoButton>
      </div>
      <TileRow>
        <StatTile hero icon="dumbbell" label="Workouts" value={a.workouts} delta={<DeltaPill abs={a.workouts - b.workouts} goodWhen="none" small />}
          srLabel={`${a.workouts} workouts this week, ${b.workouts} by this time last week`} />
        <StatTile hero icon="layers" label="Sets" value={a.workingSets} delta={<DeltaPill pct={pctChange(a.workingSets, b.workingSets)} goodWhen="none" small />}
          srLabel={`${a.workingSets} sets this week, ${b.workingSets} by this time last week`} />
        <StatTile hero icon="chart" label="Volume" value={compact(vol(a.volumeKg))} unit={unit} delta={<DeltaPill pct={pctChange(a.volumeKg, b.volumeKg)} goodWhen="none" small />}
          srLabel={`${vol(a.volumeKg).toLocaleString()} ${unit} this week, ${vol(b.volumeKg).toLocaleString()} by this time last week`} />
      </TileRow>
    </section>
  );
}

function ChartCard({ title, note, children }: { title: string; note?: string; children: React.ReactNode }) {
  return (
    <section className="card chart-card" aria-label={title}>
      <CardHead title={title}>{note && <InfoButton title={title}><p>{note}</p></InfoButton>}</CardHead>
      {children}
    </section>
  );
}

/** This week's hard sets per muscle (bar) against the average of earlier full weeks (tick), with the 10-set context line. */
function Muscles({ data }: { data: WeeklyProgress }) {
  const ref = data.reference.setsPerWeek;
  const rows = data.muscles.filter((m) => m.thisWeek.direct > 0 || m.thisWeek.indirect > 0 || (m.average.direct ?? 0) > 0);
  const max = Math.max(ref + 2, ...rows.map((m) => Math.max(m.thisWeek.fractional, m.average.direct ?? 0)));
  const pct = (v: number) => `${(v / max) * 100}%`;
  const avgN = data.weeksAveraged;
  return (
    <section className="card muscle-card" aria-label="Hard sets per muscle this week">
      <CardHead title="Sets per muscle" note={`This week${avgN ? ` vs ${avgN}-wk avg` : ''}`}>
        <InfoButton title="Sets per muscle">
          <p><b>Bar and first number:</b> working sets this week where the muscle is a main muscle of the exercise. <b>+N and the lighter bar:</b> sets where it assists, drawn at ½ (a convention).</p>
          <p><b>Tick:</b> average of the last {plural(avgN, 'full week', 'full weeks')} (main-muscle sets). <b>Line:</b> {ref} sets.</p>
          <p>Warm-ups excluded; a left + right pair is one set.</p>
          <p>Schoenfeld, Ogborn &amp; Krieger 2017 found more weekly sets per muscle gave more growth; {ref}+ sets was the highest group they studied. The line is context, not a target or a limit.</p>
        </InfoButton>
      </CardHead>
      <div className="m-legend" aria-hidden>
        <span><i className="sw-now" />This week</span>
        <span><i className="sw-now ind" />+ Indirect (½)</span>
        {avgN > 0 && <span><i className="sw-avg" />Average</span>}
        <span><i className="sw-ref" />{ref} sets</span>
      </div>
      {rows.length ? (
        <div className="m-rows" role="list">
          {rows.map((m) => (
            <div key={m.muscle} className="m-row" role="listitem"
              aria-label={`${titleCase(m.muscle)}: ${m.thisWeek.direct} sets this week${m.thisWeek.indirect ? ` plus ${m.thisWeek.indirect} indirect` : ''}${m.average.direct != null ? `, average ${m.average.direct}` : ''}`}>
              <span className="m-name">{titleCase(m.muscle)}</span>
              <span className="m-track">
                <span className="m-ref" style={{ left: pct(ref) }} />
                {m.thisWeek.direct > 0 && <span className="m-bar" style={{ width: pct(m.thisWeek.direct) }} />}
                {m.thisWeek.indirect > 0 && <span className="m-bar ind" style={{ left: pct(m.thisWeek.direct), width: pct(m.thisWeek.indirect / 2) }} />}
                {m.average.direct != null && m.average.direct > 0 && <span className="m-avg" style={{ left: pct(m.average.direct) }} />}
              </span>
              <span className="m-num num"><b>{m.thisWeek.direct}</b>{m.thisWeek.indirect > 0 && <span className="faint">+{m.thisWeek.indirect}</span>}{m.average.direct != null && <span className="faint"> / {m.average.direct}</span>}</span>
            </div>
          ))}
        </div>
      ) : <p className="muted" style={{ margin: '8px 0 0' }}>No sets logged yet.</p>}
    </section>
  );
}
