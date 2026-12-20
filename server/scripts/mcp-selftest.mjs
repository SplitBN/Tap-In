// End-to-end check of the MCP server against `wrangler dev` (local D1):
//   npm run db:init:local && printf 'BOOTSTRAP_INVITE="DEV-INVITE-123"\n' > .dev.vars && npx wrangler dev --port 8787
//   node scripts/mcp-selftest.mjs [http://localhost:8787] [invite]
// Signs up a throwaway user, connects an "AI app" through OAuth (DCR + PKCE + pairing code), then reads and writes
// through MCP and checks the phone would get the changes through /sync/pull.
import { createHash, randomBytes } from 'node:crypto';

const BASE = process.argv[2] ?? 'http://localhost:8787';
const INVITE = process.argv[3] ?? 'DEV-INVITE-123';
let fails = 0;
const check = (name, ok, extra) => { if (!ok) { fails++; console.error('FAIL', name, extra ?? ''); } else console.log('ok  ', name); };
const b64url = (b) => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const j = async (path, init = {}) => { const r = await fetch(BASE + path, init); const t = await r.text(); let b; try { b = JSON.parse(t); } catch { b = t; } return { status: r.status, body: b, headers: r.headers }; };

// 1. a user (fresh database: bootstrap invite, else an invite made by a previous run's user is not available → fail loudly)
const reg = await j('/auth/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ invite: INVITE, name: 'MCP test' }) });
check('register', reg.status === 200, reg.body);
const device = reg.body.token;
const dev = (path, init = {}) => j(path, { ...init, headers: { ...(init.headers ?? {}), Authorization: `Bearer ${device}`, 'Content-Type': 'application/json' } });

// some data from the "phone"
const now = Date.now();
await dev('/sync/push', { method: 'POST', body: JSON.stringify({ changes: [
  { tbl: 'settings', id: 'settings', data: { id: 'settings', unit: 'kg', effortMode: 'rir', foodRegion: 'il', features: {}, createdAt: now, updatedAt: now }, updatedAt: now },
  { tbl: 'bodyweight', id: 'bw1', data: { id: 'bw1', kg: 80.4, at: now - 86400_000, createdAt: now, updatedAt: now, deletedAt: null }, updatedAt: now },
] }) });

// 2. unauthenticated MCP → 401 pointing at the resource metadata
const anon = await j('/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}' });
check('401 without token', anon.status === 401 && /resource_metadata=/.test(anon.headers.get('www-authenticate') ?? ''), anon.headers.get('www-authenticate'));
const prm = await j('/.well-known/oauth-protected-resource');
const asm = await j('/.well-known/oauth-authorization-server');
check('metadata', prm.body.authorization_servers?.[0] === BASE && asm.body.token_endpoint === `${BASE}/oauth/token`, [prm.body, asm.body]);

// 3. dynamic client registration
const redirect = 'https://claude.ai/api/mcp/auth_callback';
const dcr = await j('/oauth/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ client_name: 'Claude', redirect_uris: [redirect], token_endpoint_auth_method: 'none' }) });
check('register client', dcr.status === 201 && dcr.body.client_id, dcr.body);
const clientId = dcr.body.client_id;
const bad = await j('/oauth/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ redirect_uris: ['javascript:alert(1)'] }) });
check('rejects javascript: redirect', bad.status === 400);

// 4. authorize: consent page, then approve with a pairing code made in the app
const verifier = b64url(randomBytes(32));
const challenge = b64url(createHash('sha256').update(verifier).digest());
const params = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: 'S256', state: 'xyz', scope: 'tapin' });
const pageRes = await j(`/oauth/authorize?${params}`);
check('consent page', pageRes.status === 200 && /Pairing code/.test(pageRes.body) && /Claude/.test(pageRes.body));
const wrongRedirect = await j(`/oauth/authorize?${new URLSearchParams({ ...Object.fromEntries(params), redirect_uri: 'https://evil.example/cb' })}`);
check('unregistered redirect is not followed', wrongRedirect.status === 400);
const badCode = await fetch(`${BASE}/oauth/authorize`, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ ...Object.fromEntries(params), pair_code: 'WRONGCODE1', decision: 'allow', tz: 'Asia/Jerusalem' }) });
check('wrong pairing code', badCode.status === 400);
const pair = await dev('/auth/pair', { method: 'POST' });
const approve = await fetch(`${BASE}/oauth/authorize`, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ ...Object.fromEntries(params), pair_code: pair.body.code, decision: 'allow', tz: 'Asia/Jerusalem' }) });
const loc = new URL(approve.headers.get('location') ?? 'about:blank');
check('approve → redirect with code + state', approve.status === 302 && loc.origin + loc.pathname === redirect && loc.searchParams.get('code') && loc.searchParams.get('state') === 'xyz', approve.headers.get('location'));

// 5. token exchange (PKCE)
const form = (o) => ({ method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(o) });
const badPkce = await j('/oauth/token', form({ grant_type: 'authorization_code', code: loc.searchParams.get('code'), redirect_uri: redirect, client_id: clientId, code_verifier: b64url(randomBytes(32)) }));
check('wrong PKCE verifier rejected (and the code is used up)', badPkce.status === 400);
// get a fresh code (the failed exchange consumed it)
const pair2 = await dev('/auth/pair', { method: 'POST' });
const approve2 = await fetch(`${BASE}/oauth/authorize`, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ ...Object.fromEntries(params), pair_code: pair2.body.code, decision: 'allow', tz: 'Asia/Jerusalem' }) });
const code2 = new URL(approve2.headers.get('location')).searchParams.get('code');
const tok = await j('/oauth/token', form({ grant_type: 'authorization_code', code: code2, redirect_uri: redirect, client_id: clientId, code_verifier: verifier }));
check('token', tok.status === 200 && tok.body.access_token && tok.body.refresh_token, tok.body);
const reuse = await j('/oauth/token', form({ grant_type: 'authorization_code', code: code2, redirect_uri: redirect, client_id: clientId, code_verifier: verifier }));
check('code is one-time', reuse.status === 400);

// 6. MCP
let access = tok.body.access_token;
let id = 0;
const rpc = async (method, params = {}) => {
  const r = await j('/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${access}` }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) });
  return r.body;
};
const callTool = async (name, args = {}) => { const r = await rpc('tools/call', { name, arguments: args }); const t = r.result?.content?.[0]?.text; let p; try { p = JSON.parse(t); } catch { p = t; } return { raw: r, out: p, isError: !!r.result?.isError }; };

const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'selftest', version: '1' } });
check('initialize', init.result?.serverInfo?.name === 'tap-in' && /tap_in_guide/.test(init.result?.instructions ?? ''), init);
const note = await j('/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${access}` }, body: '{"jsonrpc":"2.0","method":"notifications/initialized"}' });
check('notification → 202', note.status === 202);
const list = await rpc('tools/list');
check('tools/list', list.result?.tools?.map((t) => t.name).join() === 'tap_in_guide,describe_commands,run_query,run_actions', list.result?.tools?.map((t) => t.name));

let t0 = Date.now();
const g = await callTool('tap_in_guide');
console.log(`     guide: ${String(g.out).length} chars, first call (cold copy) ${Date.now() - t0} ms`);
check('guide has commands + local time zone', typeof g.out === 'string' && /entries\.log/.test(g.out) && /Asia\/Jerusalem/.test(g.out) && !/data\.export/.test(g.out), String(g.out).slice(0, 300));

t0 = Date.now();
const q = await callTool('run_query', { queries: [{ name: 'bodyweight.list', input: {} }, { name: 'settings.get', input: {} }] });
console.log(`     run_query (warm) ${Date.now() - t0} ms`);
check('reads data pushed by the phone', JSON.stringify(q.out).includes('80.4'), JSON.stringify(q.out).slice(0, 400));
const qa = await callTool('run_query', { queries: [{ name: 'bodyweight.log', input: { kg: 79 } }] });
check('run_query refuses actions', /run_actions/.test(JSON.stringify(qa.out)), qa.out);

const blocked = await callTool('run_actions', { actions: [{ name: 'data.export', input: {} }] });
check('blocked commands stay blocked', blocked.isError && /not available/.test(JSON.stringify(blocked.out)), blocked.out);

const search = await callTool('run_query', { queries: [{ name: 'foods.search', input: { query: 'banana' } }] });
const food = search.out?.[0]?.result?.[0] ?? search.out?.[0]?.result?.items?.[0];
check('food search', !!food?.key, JSON.stringify(search.out).slice(0, 300));

const act = await callTool('run_actions', { actions: [
  { name: 'bodyweight.log', input: { kg: 79.6 } },
  { name: 'entries.log', input: { foodKey: food?.key, grams: 120 } },
  { name: 'journal.add', input: { title: 'Started a cut', ongoing: true } },
] });
check('run_actions applies', !act.isError && act.out?.results?.every((r) => r.ok), JSON.stringify(act.out).slice(0, 600));
const entry = act.out?.results?.[1]?.result;
const jlm = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
check('food logged on the user\'s local date', JSON.stringify(entry ?? {}).includes(jlm), [jlm, JSON.stringify(entry).slice(0, 300)]);

const refs = await callTool('run_actions', { actions: [
  { name: 'plans.create', input: { name: 'MCP plan' } },
  { name: 'workouts.create', input: { planId: '$0.id', name: 'Day A' } },
] });
check('$refs between actions', !refs.isError && refs.out?.results?.[1]?.ok, JSON.stringify(refs.out).slice(0, 400));

// the phone would get the changes
const pull = await dev('/sync/pull?since=0&limit=500');
const tbls = pull.body.changes.map((c) => c.tbl);
check('changes reach /sync/pull', ['entries', 'journal', 'plans', 'workouts'].every((t) => tbls.includes(t)) && pull.body.changes.filter((c) => c.tbl === 'bodyweight').length === 2, tbls);

// a change from the phone shows up in the next MCP call (no stale copy)
await dev('/sync/push', { method: 'POST', body: JSON.stringify({ changes: [{ tbl: 'bodyweight', id: 'bw2', data: { id: 'bw2', kg: 77.7, at: Date.now(), createdAt: Date.now(), updatedAt: Date.now(), deletedAt: null }, updatedAt: Date.now() }] }) });
const q2 = await callTool('run_query', { queries: [{ name: 'bodyweight.list', input: {} }] });
check('sees new phone data', JSON.stringify(q2.out).includes('77.7'));

// 7. refresh rotates; revoke from the app disconnects
const ref = await j('/oauth/token', form({ grant_type: 'refresh_token', refresh_token: tok.body.refresh_token, client_id: clientId }));
check('refresh', ref.status === 200 && ref.body.access_token);
const refAgain = await j('/oauth/token', form({ grant_type: 'refresh_token', refresh_token: tok.body.refresh_token, client_id: clientId }));
check('old refresh token no longer works', refAgain.status === 400);
access = ref.body.access_token;
const conns = await dev('/mcp/connections');
check('connections list', conns.body.connections?.length === 2 && conns.body.connections[0].name === 'Claude', conns.body);
for (const c of conns.body.connections) await dev('/mcp/connections/revoke', { method: 'POST', body: JSON.stringify({ id: c.id }) });
const after = await j('/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${access}` }, body: '{"jsonrpc":"2.0","id":9,"method":"tools/list"}' });
check('revoked token → 401', after.status === 401);

console.log(fails ? `\n${fails} FAILED` : '\nmcp-selftest: all ok');
process.exit(fails ? 1 : 0);
