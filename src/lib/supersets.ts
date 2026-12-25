// Superset grouping of workout items (pure: used by the commands and the editor).
import type { WorkoutItem } from '../db/types';

/** Toggle a superset between item i and the next item. */
export function toggleSupersetWithNext(items: WorkoutItem[], i: number): WorkoutItem[] {
  const a = items[i], b = items[i + 1];
  if (!a || !b) return items;
  const next = items.map((x) => ({ ...x }));
  if (a.supersetId && a.supersetId === b.supersetId) {
    // split the group at this boundary: everything after i gets a new id (or none if alone)
    const old = a.supersetId;
    const tailId = crypto.randomUUID();
    for (let j = i + 1; j < next.length && next[j].supersetId === old; j++) next[j].supersetId = tailId;
    return normalizeSupersets(next);
  }
  const id = a.supersetId ?? b.supersetId ?? crypto.randomUUID();
  const bOld = b.supersetId;
  next[i].supersetId = id;
  for (let j = i + 1; j < next.length && (j === i + 1 || (bOld && next[j].supersetId === bOld)); j++) next[j].supersetId = id;
  return normalizeSupersets(next);
}

/** Groups must be contiguous and have ≥ 2 members. */
export function normalizeSupersets(items: WorkoutItem[]): WorkoutItem[] {
  const out = items.map((x) => ({ ...x }));
  for (let i = 0; i < out.length; i++) {
    const id = out[i].supersetId;
    if (!id) continue;
    const prevSame = i > 0 && out[i - 1].supersetId === id;
    const nextSame = i < out.length - 1 && out[i + 1].supersetId === id;
    if (!prevSame && !nextSame) out[i].supersetId = undefined;
  }
  // split non-contiguous duplicates
  const seen = new Set<string>();
  for (let i = 0; i < out.length; i++) {
    const id = out[i].supersetId;
    if (!id) continue;
    if (i > 0 && out[i - 1].supersetId === id) continue;
    if (seen.has(id)) {
      const nid = crypto.randomUUID();
      for (let j = i; j < out.length && out[j].supersetId === id; j++) out[j].supersetId = nid;
    } else seen.add(id);
  }
  return out;
}
