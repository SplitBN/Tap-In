// Pinned exercise notes ("bench at notch 4, 30°", "skip if squats wrecked you"), kept as a dated history so the
// history screens can show the note that applied when a past workout was done — progressive overload is only
// comparable when the setup is. Two scopes:
//   - Exercise.pinnedNote: the same everywhere (every plan, free workouts)
//   - Plan.exerciseNotes[exerciseId]: only in that plan
// Same pattern as supplement dose history (store raw, never overwrite). Pure module: no db / React.

export interface NoteVersion {
  /** when this text started to apply (ms) */
  at: number;
  /** null = the note was cleared */
  text: string | null;
}

/** Edits within this window replace the last version instead of adding one (fixing a typo is not a new setup). */
export const COALESCE_MS = 2 * 60_000;

/** The note now (null = none). */
export const currentNote = (v: NoteVersion[] | undefined): string | null => (v?.length ? v[v.length - 1].text : null);

/** The note that applied at `ts` (null = none yet, or cleared). */
export function noteAt(v: NoteVersion[] | undefined, ts: number): string | null {
  let out: string | null = null;
  for (const x of v ?? []) { if (x.at <= ts) out = x.text; else break; }
  return out;
}

/** The history after setting the note to `text` (trimmed; '' or null clears). Unchanged text returns the same array.
 *  A change made right after the previous one replaces it, unless a workout finished in between (`keepAfter`: the end
 *  time of the latest finished workout), so a past workout's note is never rewritten. */
export function withNote(v: NoteVersion[] | undefined, text: string | null | undefined, now = Date.now(), keepAfter = 0): NoteVersion[] {
  const list = [...(v ?? [])].sort((a, b) => a.at - b.at);
  const next = text?.trim() ? text.trim() : null;
  if (next === currentNote(list)) return v ?? [];
  if (!list.length && next == null) return list;
  const last = list[list.length - 1];
  if (last && now - last.at < COALESCE_MS && last.at > keepAfter) {
    list[list.length - 1] = { at: last.at, text: next };
    // coalescing back to what was there before the last edit: drop the edit altogether
    if (list.length > 1 && list[list.length - 2].text === next) list.pop();
    if (list.length === 1 && next == null) return [];
    return list;
  }
  list.push({ at: Math.max(now, (last?.at ?? 0) + 1), text: next });
  return list;
}

/** When a workout's pinned notes are read: notes edited during the workout count for it, later edits don't. */
export const noteTimeOf = (s: { endedAt?: number | null }) => s.endedAt ?? Number.MAX_SAFE_INTEGER;
