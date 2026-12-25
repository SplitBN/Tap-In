// Checks the local-time shim the MCP server uses (src/mcp/prelude.ts): run with `npm run test:tz`.
import { setCurrent } from '../src/mcp/prelude';

let fails = 0;
const eq = (name: string, got: unknown, want: unknown) => { if (JSON.stringify(got) !== JSON.stringify(want)) { fails++; console.error('FAIL', name, got, '≠', want); } };
const t = Date.UTC(2026, 11, 20, 23, 30); // Sun 2026-12-20 23:30 UTC
const local = (d: Date) => [d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes(), d.getDay()];

setCurrent(null, 'UTC');
eq('UTC unchanged', local(new Date(t)), [2026, 12, 20, 23, 30, 0]);
setCurrent(null, 'Asia/Jerusalem'); // UTC+2 in December
eq('Jerusalem fields', local(new Date(t)), [2026, 12, 21, 1, 30, 1]);
eq('Jerusalem offset', new Date(t).getTimezoneOffset(), -120);
eq('local constructor', new Date(2026, 11, 21, 1, 30).getTime(), t);
eq('local ISO parse', Date.parse('2026-12-21T01:30'), t);
eq('Z parse unchanged', Date.parse('2026-12-20T23:30:00Z'), t);
eq('date-only parse is UTC (spec)', Date.parse('2026-12-21'), Date.UTC(2026, 11, 21));
const d = new Date(t); d.setHours(0, 0, 0, 0);
eq('setHours to local midnight', d.getTime(), Date.UTC(2026, 11, 20, 22, 0));
const e = new Date(t); e.setDate(e.getDate() + 1);
eq('setDate +1', local(e), [2026, 12, 22, 1, 30, 2]);
eq('instanceof with a plain Date', (new (Object.getPrototypeOf(Date.prototype).constructor)(0) as unknown) instanceof Date, true);
eq('weekday text', new Date(t).toLocaleDateString('en-US', { weekday: 'short' }), 'Mon');
eq('Intl default zone', Intl.DateTimeFormat().resolvedOptions().timeZone, 'Asia/Jerusalem');
setCurrent(null, 'America/New_York'); // DST spring-forward 2026-03-08 02:00 → 03:00
eq('DST gap moves forward', new Date(2026, 2, 8, 2, 30).getHours(), 3);
eq('summer offset', new Date(Date.UTC(2026, 6, 1, 12)).getTimezoneOffset(), 240);
setCurrent(null, 'UTC');
console.log(fails ? `${fails} FAILED` : 'tz-selftest: all ok');
process.exit(fails ? 1 : 0);
