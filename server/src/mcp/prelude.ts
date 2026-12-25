// Must be the first import of the Worker entry (src/index.ts): prepares globals before the app's modules load.
//
// The MCP server runs the app's own commands (../../src/api) on the server, for one user at a time:
//   - globalThis.__tapinDb: the app's `db` (src/db/db.ts) asks this for the current user's database.
//   - Date / Intl: the commands work in the user's LOCAL time ("today", meals by time of day, 'YYYY-MM-DDTHH:MM').
//     Workers run in UTC, so while a command runs, local-time Date methods and Intl default to the user's time zone.
//     Outside a command (auth, sync, reminders) nothing changes: the zone is UTC, as before.
// Commands never overlap within this isolate (mcp/run.ts holds one lock), so a plain module variable is enough.
import type { TapInDB } from '../../../src/db/db';

let currentDb: TapInDB | null = null;
let currentTz = 'UTC';

export function setCurrent(db: TapInDB | null, tz: string) { currentDb = db; currentTz = tz; }
(globalThis as { __tapinDb?: () => TapInDB }).__tapinDb = () => {
  if (!currentDb) throw new Error('No user database is active');
  return currentDb;
};

// fake-indexeddb runs every IndexedDB request as a new task (setImmediate, else scheduler.postTask, else setTimeout).
// In Workers, setImmediate and setTimeout(0) cost ~1 ms per call (25k records = minutes), and a MessageChannel message
// arrives too early (Dexie sees its transaction commit under it). So tasks run here one at a time, each after a long
// run of microtask hops: everything the previous task queued (Dexie's promise chains are a few hops deep) settles
// first, which is what a task boundary guarantees. Nothing else in the Worker uses setImmediate.
const HOPS = 50;
const g = globalThis as { setImmediate?: (fn: () => void) => void };
{
  const queue: (() => void)[] = [];
  let pumping = false;
  const pump = () => {
    let n = 0;
    const hop = () => {
      if (++n < HOPS) { queueMicrotask(hop); return; }
      const fn = queue.shift();
      try { fn?.(); } finally { if (queue.length) pump(); else pumping = false; }
    };
    queueMicrotask(hop);
  };
  g.setImmediate = (fn) => { queue.push(fn); if (!pumping) { pumping = true; pump(); } };
}

// ---------------- time zone ----------------
const RealDate = Date;
const RealDTF = Intl.DateTimeFormat;
const fmts = new Map<string, Intl.DateTimeFormat>();
function parts(tz: string, t: number) {
  let f = fmts.get(tz);
  if (!f) { f = new RealDTF('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }); fmts.set(tz, f); }
  const o: Record<string, number> = {};
  for (const p of f.formatToParts(new RealDate(t))) if (p.type !== 'literal') o[p.type] = Number(p.value);
  return o;
}
/** Minutes to add to UTC to get local time in `tz` at instant t. */
export function offsetMin(tz: string, t: number): number {
  if (tz === 'UTC') return 0;
  const o = parts(tz, t);
  const asUtc = RealDate.UTC(o.year, o.month - 1, o.day, o.hour, o.minute, o.second);
  return Math.round((asUtc - Math.floor(t / 1000) * 1000) / 60000);
}
/** Local wall-clock fields in `tz` → epoch ms. Like a browser: an ambiguous time (DST ends) is the earlier instant,
 *  a time that doesn't exist (DST starts) moves forward. */
function localToUtc(tz: string, y: number, mo: number, d: number, h: number, mi: number, s: number, ms: number): number {
  const guess = RealDate.UTC(y, mo, d, h, mi, s, ms);
  const before = offsetMin(tz, guess - 86400_000), after = offsetMin(tz, guess + 86400_000);
  const t1 = guess - before * 60000;
  if (offsetMin(tz, t1) === before) return t1;
  const t2 = guess - after * 60000;
  if (offsetMin(tz, t2) === after) return t2;
  return t1;
}
const LOCAL_ISO = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/;

class TzDate extends RealDate {
  constructor(...a: unknown[]) {
    const tz = currentTz;
    if (a.length === 0) super();
    else if (a.length === 1) super(typeof a[0] === 'string' ? TzDate.parse(a[0]) : (a[0] as number));
    else {
      const n = a.map(Number);
      super(tz === 'UTC' ? RealDate.UTC(n[0], n[1], n[2] ?? 1, n[3] ?? 0, n[4] ?? 0, n[5] ?? 0, n[6] ?? 0)
        : localToUtc(tz, n[0], n[1], n[2] ?? 1, n[3] ?? 0, n[4] ?? 0, n[5] ?? 0, n[6] ?? 0));
    }
  }
  static override parse(s: string): number {
    const m = LOCAL_ISO.exec(s);
    if (!m) return RealDate.parse(s); // date-only (UTC by spec), Z / offset: unchanged
    return localToUtc(currentTz, +m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] ?? 0), +(m[7] ?? '0').padEnd(3, '0'));
  }
  static override [Symbol.hasInstance](x: unknown) { return x instanceof RealDate; }
  private sh() { return new RealDate(this.getTime() + offsetMin(currentTz, this.getTime()) * 60000); }
  private setLocal(f: (d: Date) => void) {
    const l = this.sh(); f(l);
    const t = localToUtc(currentTz, l.getUTCFullYear(), l.getUTCMonth(), l.getUTCDate(), l.getUTCHours(), l.getUTCMinutes(), l.getUTCSeconds(), l.getUTCMilliseconds());
    return this.setTime(t);
  }
  override getFullYear() { return this.sh().getUTCFullYear(); }
  override getMonth() { return this.sh().getUTCMonth(); }
  override getDate() { return this.sh().getUTCDate(); }
  override getDay() { return this.sh().getUTCDay(); }
  override getHours() { return this.sh().getUTCHours(); }
  override getMinutes() { return this.sh().getUTCMinutes(); }
  override getSeconds() { return this.sh().getUTCSeconds(); }
  override getMilliseconds() { return this.sh().getUTCMilliseconds(); }
  override getTimezoneOffset() { return -offsetMin(currentTz, this.getTime()); }
  override setFullYear(y: number, m?: number, d?: number) { return this.setLocal((l) => l.setUTCFullYear(y, m ?? l.getUTCMonth(), d ?? l.getUTCDate())); }
  override setMonth(m: number, d?: number) { return this.setLocal((l) => l.setUTCMonth(m, d ?? l.getUTCDate())); }
  override setDate(d: number) { return this.setLocal((l) => l.setUTCDate(d)); }
  override setHours(h: number, mi?: number, s?: number, ms?: number) { return this.setLocal((l) => l.setUTCHours(h, mi ?? l.getUTCMinutes(), s ?? l.getUTCSeconds(), ms ?? l.getUTCMilliseconds())); }
  override setMinutes(mi: number, s?: number, ms?: number) { return this.setLocal((l) => l.setUTCMinutes(mi, s ?? l.getUTCSeconds(), ms ?? l.getUTCMilliseconds())); }
  override setSeconds(s: number, ms?: number) { return this.setLocal((l) => l.setUTCSeconds(s, ms ?? l.getUTCMilliseconds())); }
  override setMilliseconds(ms: number) { return this.setLocal((l) => l.setUTCMilliseconds(ms)); }
  override toLocaleDateString(loc?: Intl.LocalesArgument, o?: Intl.DateTimeFormatOptions) { return super.toLocaleDateString(loc, { timeZone: currentTz, ...o }); }
  override toLocaleTimeString(loc?: Intl.LocalesArgument, o?: Intl.DateTimeFormatOptions) { return super.toLocaleTimeString(loc, { timeZone: currentTz, ...o }); }
  override toLocaleString(loc?: Intl.LocalesArgument, o?: Intl.DateTimeFormatOptions) { return super.toLocaleString(loc, { timeZone: currentTz, ...o }); }
}
(globalThis as { Date: DateConstructor }).Date = TzDate as unknown as DateConstructor;

// Intl.DateTimeFormat without a timeZone → the user's (the app reads it to pick a default food region, among others)
function TzDTF(this: unknown, loc?: Intl.LocalesArgument, o?: Intl.DateTimeFormatOptions) {
  return new RealDTF(loc as string, { timeZone: currentTz, ...o });
}
TzDTF.prototype = RealDTF.prototype;
TzDTF.supportedLocalesOf = RealDTF.supportedLocalesOf;
(Intl as { DateTimeFormat: unknown }).DateTimeFormat = TzDTF;

/** Valid IANA zone name, or UTC. */
export function cleanTz(tz: string | null | undefined): string {
  if (!tz) return 'UTC';
  try { new RealDTF('en-US', { timeZone: tz }); return tz; } catch { return 'UTC'; }
}
