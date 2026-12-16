import { useLiveQuery } from 'dexie-react-hooks';
import { changed, db } from './db';
import type { FoodRegion, Settings } from './types';

/** No region chosen yet: Israel for a Hebrew device or an Israeli time zone, else International. Not stored, so each
 *  device keeps its own default until the user picks one (Settings → Food). */
export function defaultFoodRegion(): FoodRegion {
  try {
    const langs = [...(navigator.languages ?? []), navigator.language].filter(Boolean);
    if (langs.some((l) => /^(he|iw)\b/i.test(l))) return 'il';
    if (/^Asia\/(Jerusalem|Tel_Aviv)$/.test(Intl.DateTimeFormat().resolvedOptions().timeZone ?? '')) return 'il';
  } catch { /* no navigator (tests) */ }
  return 'intl';
}
/** Stored settings + defaults, with the effective food region filled in. */
const effective = (s: Partial<Settings> | undefined): Settings & { foodRegion: FoodRegion } =>
  ({ ...DEFAULT_SETTINGS, ...s, foodRegion: s?.foodRegion ?? defaultFoodRegion(), features: { ...DEFAULT_SETTINGS.features, ...s?.features } });

export const DEFAULT_SETTINGS: Settings = {
  id: 'settings',
  unit: 'kg',
  effortMode: 'rir',
  restCompoundSec: 180, // user's choice; see docs/SPEC.md "Science sources"
  restIsolationSec: 90,
  weighInEveryDays: 7,
  features: {
    gym: true,
    food: true,
    supplements: true,
    survey: true,
    restTimer: true,
    effort: true,
    warmups: true,
    progression: true,
    planWeek: true,
    adaptiveMaintenance: true,
    agent: true,
    journal: true,
    score: true,
  },
};

export function useSettings() {
  return effective(useLiveQuery(() => db.settings.get('settings'), []));
}

export async function getSettings() {
  return effective(await db.settings.get('settings'));
}

export async function updateSettings(patch: Partial<Settings>) {
  // stored record + patch only: the device-default food region is not written back until the user picks one
  const stored = await db.settings.get('settings');
  const cur: Settings = { ...DEFAULT_SETTINGS, ...stored, features: { ...DEFAULT_SETTINGS.features, ...stored?.features } };
  // settings sync too: stamp updatedAt and queue it like any other record
  const now = Date.now();
  await db.transaction('rw', db.settings, db.outbox, async () => {
    await db.settings.put({ ...cur, ...patch, features: { ...cur.features, ...patch.features }, updatedAt: now } as Settings);
    await db.outbox.add({ table: 'settings', recordId: 'settings', at: now });
  });
  changed();
}
