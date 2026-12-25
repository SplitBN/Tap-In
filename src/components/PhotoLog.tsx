// Log food from a photo: one tap opens iOS's Take Photo / Photo Library sheet (no `capture`, so the library stays
// available), then the photo goes to a quick agent chat that logs it. The <label> wrapping a file input is what makes
// the picker open from the tap itself (iOS only opens it from a user gesture).
import { useState, type ReactNode } from 'react';
import type { Meal } from '../db/types';
import { downscaleImage } from '../lib/agent/image';
import { openQuickChat } from '../lib/agent/quick';
import { MEALS } from '../lib/meals';
import { Icon } from './Icon';
import { MealPill } from './FoodSheets';
import { Sheet } from './Sheet';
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

/** Log food from a description ("a cup of coffee with milk"): the same quick agent chat as a photo. */
export async function logFoodText(text: string, meal: Meal, date: string) {
  const label = MEALS.find((m) => m.id === meal)!.label.toLowerCase();
  await openQuickChat([{ type: 'text', text: `Log this to ${label} on ${date}: ${text.trim()}` }], { route: `/food?d=${date}`, date }, `food:${meal}:${date}`);
}

/** "Describe it": type (or dictate with the keyboard mic) what you ate; the assistant finds the foods and logs them. */
export function DescribeLogSheet({ open, onClose, meal: initialMeal, date }: { open: boolean; onClose: () => void; meal: Meal; date: string }) {
  const [text, setText] = useState('');
  const [meal, setMeal] = useState<Meal>(initialMeal);
  const [was, setWas] = useState(false);
  if (open !== was) { setWas(open); if (open) { setText(''); setMeal(initialMeal); } }
  const send = () => { if (!text.trim()) return; onClose(); void logFoodText(text, meal, date); };
  return (
    <Sheet open={open} onClose={onClose} title="Describe it">
      <div className="stack" style={{ gap: 12 }}>
        <label className="field"><span>What did you eat?</span>
          <textarea className="input" rows={3} dir="auto" autoFocus value={text} placeholder="A cup of coffee with a splash of milk, two eggs on toast…"
            style={{ padding: 12, resize: 'vertical' }} onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }} />
        </label>
        <div className="row"><span className="muted grow t-15">Meal</span><MealPill meal={meal} onChange={setMeal} /></div>
        <button className="btn primary lg block" disabled={!text.trim()} onClick={send}><Icon name="sparkle" size={20} /> Log it</button>
        <p className="faint t-13" style={{ margin: 0 }}>The assistant finds each food, works out the portions, and logs them. Tip: the keyboard’s mic lets you just say it.</p>
      </div>
    </Sheet>
  );
}
