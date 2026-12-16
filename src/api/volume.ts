// Training-volume shape: sets per muscle group for a plan, a workout, one session or the last N days.
// Backs the muscle-bias radar (components/MuscleRadar.tsx); grouping and counting rules live in lib/muscleGroups.ts.
import { z } from 'zod';
import { defineCommand, zId } from './registry';
import { alive, db } from '../db/db';
import type { Exercise } from '../db/types';
import { groupSets, MUSCLE_GROUPS, scaleGroups } from '../lib/muscleGroups';

/** Evidence-library entries behind the weekly 10–20 sets context band (src/data/evidence.json). */
export const BIAS_REFERENCE = {
  low: 10, high: 20, evidenceIds: ['volume-hypertrophy', 'acsm-2026'],
  note: 'Roughly 10–20 hard sets per muscle per week (volume-hypertrophy, practical); ≥10 sets/week enhanced hypertrophy (acsm-2026). ' +
    'Per MUSCLE, so a group with several muscles (Back, Legs, Glutes/Hams, Biceps) can sit inside the band while one member is below it: check its muscles. Context, not a target or a limit.',
};

const exMapOf = async (ids: string[]) =>
  Object.fromEntries((await db.exercises.bulkGet([...new Set(ids)])).filter(Boolean).map((e) => [e!.id, e!])) as Record<string, Exercise | undefined>;

const planned = (items: { key: string; exerciseId: string; sets: number; replacedBy?: string }[], prefix: string) =>
  items.filter((i) => !i.replacedBy).flatMap((i) => Array.from({ length: i.sets }, (_, n) => ({ kind: 'working', itemKey: prefix + i.key, exerciseId: i.exerciseId, setNo: n + 1 })));

export const volumeMuscleBias = defineCommand({
  name: 'volume.muscleBias', kind: 'query',
  description: 'Muscle-bias "hexagon": sets per muscle GROUP for exactly one of planId (planned sets of every workout of the plan once = one rotation), workoutId (planned sets of one workout), ' +
    'sessionId (done working sets of one session) or days (done working sets of finished sessions in the last N days; days ≥ 7 is reported per week = total × 7/days). ' +
    `Groups in radar order: ${MUSCLE_GROUPS.map((g) => `${g.label} (${g.muscles.join(', ')})`).join('; ')}. ` +
    'Per working set a group counts 1 direct set if a primary muscle of the exercise is in it, else 1 indirect set if a secondary muscle is; sets = direct + ½ indirect (½ is a convention). ' +
    'Each group lists its member muscles with their own direct/indirect counts. basis says what one number means (rotation | workout | session | week | days). ' +
    'reference (only when basis = week): the 10–20 weekly sets per muscle context band with its evidence ids (evidence.get for citations).',
  input: z.object({
    planId: zId.optional(), workoutId: zId.optional(), sessionId: zId.optional(),
    days: z.number().int().min(1).max(365).optional().describe('Look-back window in days (history)'),
  }).refine((v) => [v.planId, v.workoutId, v.sessionId, v.days].filter((x) => x != null).length === 1, 'Give exactly one of planId, workoutId, sessionId, days'),
  run: async ({ planId, workoutId, sessionId, days }) => {
    let sets: ReturnType<typeof planned> = [];
    let basis: 'rotation' | 'workout' | 'session' | 'week' | 'days';
    let sessions: number | null = null;
    let factor = 1;
    if (planId) {
      const plan = await db.plans.get(planId);
      if (!alive(plan)) throw new Error(`No plan ${planId}`);
      const ws = (await db.workouts.bulkGet(plan.workoutIds)).filter(alive);
      sets = ws.flatMap((w) => planned(w.items, `${w.id}:`));
      basis = 'rotation';
    } else if (workoutId) {
      const w = await db.workouts.get(workoutId);
      if (!alive(w)) throw new Error(`No workout ${workoutId}`);
      sets = planned(w.items, '');
      basis = 'workout';
    } else if (sessionId) {
      const s = await db.sessions.get(sessionId);
      if (!alive(s)) throw new Error(`No session ${sessionId}`);
      sets = (await db.sets.where('sessionId').equals(sessionId).toArray()).filter((x) => alive(x) && !!x.doneAt);
      basis = 'session';
    } else {
      const lo = Date.now() - days! * 864e5;
      const ss = (await db.sessions.where('startedAt').aboveOrEqual(lo).toArray()).filter((s) => alive(s) && !!s.endedAt);
      sessions = ss.length;
      const ids = ss.map((s) => s.id);
      sets = ids.length ? (await db.sets.where('sessionId').anyOf(ids).toArray()).filter((x) => alive(x) && !!x.doneAt).map((x) => ({ ...x, itemKey: `${x.sessionId}:${x.itemKey}` })) : [];
      basis = days! >= 7 ? 'week' : 'days';
      if (days! >= 7) factor = 7 / days!;
    }
    const exMap = await exMapOf(sets.map((s) => s.exerciseId));
    const raw = groupSets(sets, exMap);
    const groups = factor === 1 ? raw : scaleGroups(raw, factor);
    return {
      basis, days: days ?? null, sessions,
      totalSets: new Set(sets.filter((s) => s.kind === 'working').map((s) => `${s.itemKey}:${s.exerciseId}:${s.setNo}`)).size,
      groups,
      reference: basis === 'week' ? BIAS_REFERENCE : null,
    };
  },
});
export type MuscleBias = Awaited<ReturnType<typeof volumeMuscleBias.run>>;
