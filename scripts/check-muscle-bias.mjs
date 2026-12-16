// Muscle-bias radar checks (runs before every build; Node strips the TS types): every muscle the app knows maps to exactly
// one radar group, and the per-group set counting (direct = 1, indirect = ½, once per set per group) on synthetic sets.
import { readFileSync } from 'node:fs';
import { MUSCLE_GROUPS, groupOfMuscle, groupSets, scaleGroups, radarPoint, radarScale } from '../src/lib/muscleGroups.ts';
import { MUSCLES } from '../src/lib/importMap.ts';

const fails = [];
const check = (name, ok, detail = '') => { if (!ok) fails.push(`${name}${detail ? `: ${detail}` : ''}`); };
const eq = (name, got, want) => check(name, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
const near = (name, got, want, tol = 1e-9) => check(name, Math.abs(got - want) <= tol, `got ${got}, want ${want}`);

// ---- mapping: complete and unambiguous ----
const lib = JSON.parse(readFileSync(new URL('../src/data/exercises.json', import.meta.url), 'utf8'));
const vocab = new Set([...lib.flatMap((e) => [...(e.muscles ?? []), ...(e.secondary ?? [])]), ...Object.values(MUSCLES)]);
for (const m of vocab) check(`muscle "${m}" has a group`, !!groupOfMuscle(m));
const all = MUSCLE_GROUPS.flatMap((g) => g.muscles);
eq('no muscle in two groups', all.length, new Set(all).size);
check('8 axes', MUSCLE_GROUPS.length === 8);
for (const g of MUSCLE_GROUPS) check(`group ${g.id} has a muscle the app uses`, g.muscles.some((m) => vocab.has(m)));

// ---- counting ----
const ex = {
  row: { muscles: ['middle back'], secondary: ['lats', 'biceps', 'traps'] }, // Back direct once (lats/traps secondary in same group), Biceps indirect
  pull: { muscles: ['lats', 'middle back'], secondary: ['biceps', 'forearms'] }, // two primaries in Back → 1; biceps+forearms → 1 indirect Biceps
  bench: { muscles: ['chest'], secondary: ['shoulders', 'triceps'] },
  rdl: { muscles: ['hamstrings'], secondary: ['glutes', 'lower back'] }, // Glutes/Hams: 1 direct, no indirect
  squat: { muscles: ['quadriceps'], secondary: ['glutes', 'hamstrings', 'calves'] }, // Legs direct (calves secondary same group: no extra), posterior indirect
};
const W = (itemKey, exerciseId, setNo, kind = 'working') => ({ kind, itemKey, exerciseId, setNo });
const G = (sets) => Object.fromEntries(groupSets(sets, ex).map((g) => [g.id, [g.direct, g.indirect, g.sets]]));

let g = G([W('a', 'row', 1)]);
eq('row → Back 1 direct', g.back, [1, 0, 1]);
eq('row → Biceps 1 indirect = ½', g.biceps, [0, 1, 0.5]);
g = G([W('a', 'pull', 1), W('a', 'pull', 2)]);
eq('two primaries in one group count once per set', g.back, [2, 0, 2]);
eq('two secondaries in one group count once per set', g.biceps, [0, 2, 1]);
g = G([W('a', 'squat', 1)]);
eq('primary + secondary in the same group = 1 direct', g.legs, [1, 0, 1]);
eq('squat → posterior indirect', g.posterior, [0, 1, 0.5]);
g = G([W('a', 'rdl', 1)]);
eq('rdl: glutes/lower back secondary do not add to a primary group', g.posterior, [1, 0, 1]);
// warm-ups, drops and L+R pairs behave like setsByMuscle
g = G([W('a', 'bench', 1, 'warmup'), W('a', 'bench', 1), W('a', 'bench', 1), W('a', 'bench', 1, 'drop'), W('a', 'bench', 2)]);
eq('warm-up out, L+R pair once, drop folds in', g.chest, [2, 0, 2]);
eq('bench → delts ½ per set', g.delts, [0, 2, 1]);
// same slot key in two sessions must be prefixed by the caller; different item keys count separately
g = G([W('s1:a', 'bench', 1), W('s2:a', 'bench', 1)]);
eq('prefixed keys of two sessions both count', g.chest, [2, 0, 2]);
// unknown exercise is skipped, every group always present, in radar order
eq('all groups, radar order', groupSets([W('a', 'nope', 1)], ex).map((x) => x.id), MUSCLE_GROUPS.map((x) => x.id));
// member muscles keep their own counts
const back = groupSets([W('a', 'row', 1)], ex).find((x) => x.id === 'back');
eq('member muscles', back.muscles, [{ muscle: 'middle back', direct: 1, indirect: 0 }, { muscle: 'lats', direct: 0, indirect: 1 }, { muscle: 'traps', direct: 0, indirect: 1 }]);
// scaling a 28-day total to per week
const sc = scaleGroups(groupSets([W('a', 'bench', 1), W('b', 'bench', 1), W('c', 'bench', 1), W('d', 'bench', 1)], ex), 7 / 28).find((x) => x.id === 'chest');
eq('28 days → per week', [sc.direct, sc.sets], [1, 1]);

// ---- geometry ----
const top = radarPoint(0, 8, 10, 10, 100);
near('axis 0 points up x', top.x, 0, 1e-9); near('axis 0 points up y', top.y, -100, 1e-9);
const right = radarPoint(2, 8, 5, 10, 100);
near('axis 2 of 8 points right', right.x, 50, 1e-9);
near('values clamp to the outer ring', radarPoint(0, 8, 99, 10, 100).y, -100);
eq('scale small', radarScale(3), { max: 4, rings: [2, 4] });
eq('scale 13', radarScale(13), { max: 16, rings: [4, 8, 12, 16] });
eq('scale 22', radarScale(22), { max: 25, rings: [5, 10, 15, 20, 25] });
eq('scale 45', radarScale(45), { max: 50, rings: [10, 20, 30, 40, 50] });
eq('scale 70', radarScale(70), { max: 70, rings: [10, 30, 50, 70] });

if (fails.length) { console.error(`check-muscle-bias: ${fails.length} failing\n - ` + fails.join('\n - ')); process.exit(1); }
console.log('check-muscle-bias: ok');
