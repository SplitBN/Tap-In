// Muscle groups for the muscle-bias radar ("hexagon") and the volume.muscleBias command.
// Self-contained (no runtime imports) so scripts/check-muscle-bias.mjs can run it under Node.
//
// Grouping: the app's 16-muscle vocabulary (src/data/exercises.json + importMap MUSCLES) folds into 8 axes, ordered
// so related groups sit next to each other on the radar: push on the right, pull on the left, lower body at the bottom.
//   Chest      ← chest
//   Delts      ← shoulders (front / side / rear delts all map to "shoulders")
//   Triceps    ← triceps
//   Legs       ← quadriceps, calves, adductors, abductors
//   Core       ← abdominals
//   Glutes/Hams← glutes, hamstrings, lower back (posterior chain / hip extension)
//   Biceps     ← biceps, forearms (elbow flexors + grip)
//   Back       ← lats, middle back, traps
//
// Counting: per working set, a group gets 1 DIRECT set if any of the exercise's primary muscles is in the group, else
// ½ (counted as 1 INDIRECT set) if any secondary muscle is in it — never both, never more than 1 per set. So a group
// value is not the sum of its muscles: a row with lats primary + middle back secondary is 1 Back set, not 1.5.
// This is the same direct = 1 / indirect = ½ convention as setsByMuscle in workoutStats.ts (fractional counting; the ½
// weight is a convention, not an established standard). Warm-ups excluded, drop steps fold into their parent set, a
// left + right pair is one set (dedupe key itemKey:exerciseId:setNo, like setsByMuscle).

export const MUSCLE_GROUPS = [
  { id: 'chest', label: 'Chest', muscles: ['chest'] },
  { id: 'delts', label: 'Delts', muscles: ['shoulders'] },
  { id: 'triceps', label: 'Triceps', muscles: ['triceps'] },
  { id: 'legs', label: 'Legs', muscles: ['quadriceps', 'calves', 'adductors', 'abductors'] },
  { id: 'core', label: 'Core', muscles: ['abdominals'] },
  { id: 'posterior', label: 'Glutes/Hams', muscles: ['glutes', 'hamstrings', 'lower back'] },
  { id: 'biceps', label: 'Biceps', muscles: ['biceps', 'forearms'] },
  { id: 'back', label: 'Back', muscles: ['lats', 'middle back', 'traps'] },
] as const;

export type MuscleGroupId = (typeof MUSCLE_GROUPS)[number]['id'];

const BY_MUSCLE: Record<string, MuscleGroupId> = Object.fromEntries(MUSCLE_GROUPS.flatMap((g) => g.muscles.map((m) => [m, g.id])));

/** Group of one muscle name (app vocabulary, case-insensitive); undefined for an unknown muscle. */
export const groupOfMuscle = (m: string): MuscleGroupId | undefined => BY_MUSCLE[m.trim().toLowerCase()];

export interface GroupSets {
  id: MuscleGroupId; label: string;
  direct: number; // sets where a primary muscle is in the group
  indirect: number; // sets where only a secondary muscle is in the group
  sets: number; // direct + ½ indirect
  muscles: { muscle: string; direct: number; indirect: number }[]; // per member muscle (same set rules, per muscle)
}

interface SetLike { kind: string; itemKey: string; exerciseId: string; setNo: number }
interface ExLike { muscles: string[]; secondary?: string[] }

/** Sets per muscle group (see the header for the rules). Always returns all 8 groups in radar order. */
export function groupSets(sets: SetLike[], exercises: Record<string, ExLike | undefined>): GroupSets[] {
  const acc = new Map(MUSCLE_GROUPS.map((g) => [g.id, { direct: 0, indirect: 0, muscles: new Map<string, { direct: number; indirect: number }>() }]));
  const seen = new Set<string>();
  for (const s of sets) {
    if (s.kind !== 'working') continue;
    const key = `${s.itemKey}:${s.exerciseId}:${s.setNo}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const ex = exercises[s.exerciseId];
    if (!ex) continue;
    const prim = new Set(ex.muscles.map((m) => m.toLowerCase()));
    const sec = new Set((ex.secondary ?? []).map((m) => m.toLowerCase()).filter((m) => !prim.has(m)));
    const pg = new Set([...prim].map(groupOfMuscle).filter(Boolean) as MuscleGroupId[]);
    const sg = new Set([...sec].map(groupOfMuscle).filter((g): g is MuscleGroupId => !!g && !pg.has(g)));
    pg.forEach((g) => acc.get(g)!.direct++);
    sg.forEach((g) => acc.get(g)!.indirect++);
    const bump = (m: string, k: 'direct' | 'indirect') => {
      const g = groupOfMuscle(m); if (!g) return;
      const mm = acc.get(g)!.muscles; const r = mm.get(m) ?? { direct: 0, indirect: 0 }; r[k]++; mm.set(m, r);
    };
    prim.forEach((m) => bump(m, 'direct'));
    sec.forEach((m) => bump(m, 'indirect'));
  }
  return MUSCLE_GROUPS.map((g) => {
    const a = acc.get(g.id)!;
    return { id: g.id, label: g.label, direct: a.direct, indirect: a.indirect, sets: a.direct + a.indirect / 2,
      muscles: [...a.muscles].map(([muscle, v]) => ({ muscle, ...v })).sort((x, y) => (y.direct + y.indirect / 2) - (x.direct + x.indirect / 2)) };
  });
}

/** Scale group counts (e.g. a 28-day total → per week). Keeps one decimal. */
export function scaleGroups(groups: GroupSets[], factor: number): GroupSets[] {
  const r = (v: number) => Math.round(v * factor * 10) / 10;
  return groups.map((g) => ({ ...g, direct: r(g.direct), indirect: r(g.indirect), sets: r(g.sets), muscles: g.muscles.map((m) => ({ ...m, direct: r(m.direct), indirect: r(m.indirect) })) }));
}

/** Radar geometry: the point for axis i of n at value v on a scale whose outer ring is `max`, centred at (cx, cy),
 *  radius R. Axis 0 points straight up, the rest go clockwise. */
export function radarPoint(i: number, n: number, v: number, max: number, R: number, cx = 0, cy = 0) {
  const a = -Math.PI / 2 + (i * 2 * Math.PI) / n;
  const r = max > 0 ? (Math.max(0, Math.min(v, max)) / max) * R : 0;
  return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) };
}

/** Outer ring of the radar: a round number ≥ the largest value (and ≥ `floor`), plus 2–5 gridline values. */
export function radarScale(maxValue: number, floor = 4) {
  const m = Math.max(floor, maxValue);
  const step = m <= 8 ? 2 : m <= 16 ? 4 : m <= 30 ? 5 : 10;
  const top = Math.ceil(m / step) * step;
  const rings: number[] = [];
  for (let v = step; v <= top; v += step) rings.push(v);
  return { max: top, rings: rings.length > 5 ? rings.filter((_, i) => (rings.length - 1 - i) % 2 === 0) : rings };
}
