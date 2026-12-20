// Pinned exercise notes (lib/pinnedNotes): "everywhere" (exercises.pinNote) and "this plan" (plans.pinNote).
// Shown above the slot's own note in the live workout and in the plan editor; edited in one sheet.
import { useLiveQuery } from 'dexie-react-hooks';
import { useState } from 'react';
import { run } from '../api/registry';
import { exercisesPinNote, pinnedNotes, plansPinNote, type PinnedNotes } from '../api/gym';
import { Icon } from './Icon';
import { Sheet } from './Sheet';

/** Current pinned notes of one exercise (+ plan); `at` = read them as they were at that time (a finished workout). */
export function usePinned(exerciseId: string | undefined, planId: string | undefined, at?: number | null): PinnedNotes | undefined {
  return useLiveQuery(async () => (exerciseId ? (await pinnedNotes([exerciseId], planId, at ?? null))[exerciseId] : undefined), [exerciseId, planId, at]);
}

/** One line per pinned note that is set (tap = edit). Nothing when none is set. */
export function PinnedLines({ pinned, planned, onEdit }: { pinned?: PinnedNotes; planned: boolean; onEdit: () => void }) {
  if (!pinned) return null;
  return (
    <>
      {pinned.everywhere && (
        <button className="note-line pinned pressable" onClick={onEdit} aria-label={`Pinned note, every workout: ${pinned.everywhere}. Edit`}>
          <Icon name="pin" size={18} /><span className="grow">{pinned.everywhere}</span>
        </button>
      )}
      {planned && pinned.plan && (
        <button className="note-line pinned pressable" onClick={onEdit} aria-label={`Pinned note, this plan: ${pinned.plan}. Edit`}>
          <Icon name="pin" size={18} /><span className="grow">{pinned.plan}<small className="pin-scope">this plan</small></span>
        </button>
      )}
    </>
  );
}

/** Edit both pinned notes. Saved when the sheet closes. */
export function PinnedSheet({ open, onClose, exerciseId, planId, pinned }: {
  open: boolean; onClose: () => void; exerciseId: string; planId?: string; pinned?: PinnedNotes;
}) {
  const [all, setAll] = useState('');
  const [plan, setPlan] = useState('');
  const [was, setWas] = useState(false);
  if (open !== was) { setWas(open); if (open) { setAll(pinned?.everywhere ?? ''); setPlan(pinned?.plan ?? ''); } }
  const close = async () => {
    onClose();
    if (all.trim() !== (pinned?.everywhere ?? '')) await run(exercisesPinNote, { exerciseId, text: all.trim() || null });
    if (planId && plan.trim() !== (pinned?.plan ?? '')) await run(plansPinNote, { planId, exerciseId, text: plan.trim() || null });
  };
  return (
    <Sheet open={open} onClose={close} title="Pinned notes">
      <div className="stack" style={{ gap: 14 }}>
        <label className="field"><span>Every workout</span>
          <textarea className="input" rows={2} autoFocus value={all} placeholder="Bench notch 4, 30° incline, seat 3…" style={{ padding: 12, resize: 'vertical' }}
            onChange={(e) => setAll(e.target.value)} />
        </label>
        {planId && (
          <label className="field"><span>Only in this plan</span>
            <textarea className="input" rows={2} value={plan} placeholder="Skip if tired from squats…" style={{ padding: 12, resize: 'vertical' }}
              onChange={(e) => setPlan(e.target.value)} />
          </label>
        )}
        <p className="faint t-13" style={{ margin: 0 }}>History keeps the note each workout was done with, so you can compare loads with the same setup.</p>
        <button className="btn primary lg block" onClick={close}>Done</button>
      </div>
    </Sheet>
  );
}
