// Log food from a photo: one tap opens iOS's Take Photo / Photo Library sheet (no `capture`, so the library stays
// available), then the photo goes to a quick agent chat that logs it. The <label> wrapping a file input is what makes
// the picker open from the tap itself (iOS only opens it from a user gesture).
import type { ReactNode } from 'react';
import type { Meal } from '../db/types';
import { downscaleImage } from '../lib/agent/image';
import { openQuickChat } from '../lib/agent/quick';
import { MEALS } from '../lib/meals';
import { toast } from './Toast';

/** Send a food photo to the agent as a quick chat for this meal + day (continues one from the last 15 min). */
export async function logFoodPhoto(file: File, meal: Meal, date: string) {
  let img;
  try { img = await downscaleImage(file); } catch { toast('Couldn’t read that photo'); return; }
  const label = MEALS.find((m) => m.id === meal)!.label.toLowerCase();
  await openQuickChat([img, { type: 'text', text: `Log this to ${label} on ${date}.` }], { route: `/food?d=${date}`, date }, `food:${meal}:${date}`);
}

/** A label that opens the photo picker. `onPicked` runs once a photo is chosen (e.g. close the sheet it sits in);
 *  the input stays mounted until then, so cancelling the picker leaves everything as it was. */
export function PhotoLogButton({ meal, date, className, label, onPicked, children }: {
  meal: Meal | (() => Meal); date: string; className: string; label: string; onPicked?: () => void; children: ReactNode;
}) {
  return (
    <label className={className} aria-label={label}>
      {children}
      <input type="file" accept="image/*" className="sr-only" onChange={(e) => {
        const f = e.target.files?.[0]; e.target.value = '';
        if (!f) return;
        onPicked?.();
        void logFoodPhoto(f, typeof meal === 'function' ? meal() : meal, date);
      }} />
    </label>
  );
}
