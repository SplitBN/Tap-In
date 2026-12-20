// MCP server for outside AI agents (Claude, Claude Duet, a custom "Jarvis", coaching agents…), with OAuth 2.1.
//
//   POST /mcp                                   Streamable HTTP (JSON responses), Bearer access token
//   GET  /.well-known/oauth-protected-resource  RFC 9728 (also …/mcp)
//   GET  /.well-known/oauth-authorization-server RFC 8414
//   POST /oauth/register                        RFC 7591 dynamic client registration
//   GET|POST /oauth/authorize                   consent page: the user approves with a pairing code from the app
//   POST /oauth/token                           authorization_code (PKCE S256 required) | refresh_token (rotates)
//   POST /oauth/revoke                          RFC 7009
//   GET  /mcp/connections · POST /mcp/connections/revoke {id}   (app, device auth) list / disconnect
// Tools and what they can do: mcp/tools.ts. They run in the user's UserData Durable Object (mcp/store.ts).
import type { Env } from '../index';
import { normKey, randomKey, sha256 } from '../index';
import { HttpError, json } from '../http';
import { cleanTz } from './prelude';
import { SERVER_INSTRUCTIONS, TOOLS } from './tools';

const ACCESS_TTL = 3600_000;
const REFRESH_TTL = 60 * 86400_000;
const CODE_TTL = 5 * 60_000;
const PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const OPEN: Record<string, string> = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Authorization, Content-Type, Mcp-Session-Id, Mcp-Protocol-Version', 'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS', 'Access-Control-Expose-Headers': 'WWW-Authenticate, Mcp-Session-Id' };

/** Routes anyone may call (no device token). null = not an MCP/OAuth route. */
export async function handleMcpPublic(req: Request, env: Env, url: URL, p: string): Promise<Response | null> {
  const isOurs = p === '/mcp' || p.startsWith('/.well-known/oauth-') || p.startsWith('/oauth/');
  if (!isOurs) return null;
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: OPEN });
  const res = await route(req, env, url, p);
  for (const [k, v] of Object.entries(OPEN)) if (!res.headers.has(k)) res.headers.set(k, v);
  return res;
}

async function route(req: Request, env: Env, url: URL, p: string): Promise<Response> {
  const origin = url.origin;
  if (req.method === 'GET' && (p === '/.well-known/oauth-protected-resource' || p === '/.well-known/oauth-protected-resource/mcp')) {
    return json({ resource: `${origin}/mcp`, authorization_servers: [origin], bearer_methods_supported: ['header'], scopes_supported: ['tapin'], resource_name: 'Tap In' });
  }
  if (req.method === 'GET' && p.startsWith('/.well-known/oauth-authorization-server')) {
    return json({
      issuer: origin, authorization_endpoint: `${origin}/oauth/authorize`, token_endpoint: `${origin}/oauth/token`,
      registration_endpoint: `${origin}/oauth/register`, revocation_endpoint: `${origin}/oauth/revoke`,
      response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'], code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'], scopes_supported: ['tapin'],
    });
  }
  if (req.method === 'POST' && p === '/oauth/register') return register(req, env);
  if (p === '/oauth/authorize') return authorize(req, env, url);
  if (req.method === 'POST' && p === '/oauth/token') return token(req, env);
  if (req.method === 'POST' && p === '/oauth/revoke') {
    const f = await form(req);
    const t = f.get('token');
    if (t) {
      const row = await env.DB.prepare('SELECT grant_id FROM oauth_tokens WHERE token_hash = ?').bind(await sha256(t)).first<{ grant_id: string }>();
      if (row && f.get('token_type_hint') !== 'access_token') await deleteGrant(env, row.grant_id); // a refresh token = the whole connection
      else await env.DB.prepare('DELETE FROM oauth_tokens WHERE token_hash = ?').bind(await sha256(t)).run();
    }
    return new Response(null, { status: 200 });
  }
  if (p === '/mcp') return mcp(req, env, origin);
  return json({ error: 'not_found' }, 404);
}

// ---------------- OAuth ----------------
async function form(req: Request): Promise<URLSearchParams> {
  const type = req.headers.get('Content-Type') ?? '';
  if (type.includes('application/json')) {
    const b = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    return new URLSearchParams(Object.entries(b).map(([k, v]) => [k, String(v)]));
  }
  return new URLSearchParams(await req.text());
}
const oauthError = (error: string, description: string, status = 400) => json({ error, error_description: description }, status);

async function register(req: Request, env: Env) {
  const b = (await req.json().catch(() => null)) as { redirect_uris?: unknown; client_name?: unknown; token_endpoint_auth_method?: unknown } | null;
  const uris = Array.isArray(b?.redirect_uris) ? b!.redirect_uris.filter((u): u is string => typeof u === 'string') : [];
  if (!uris.length || uris.length > 10) return oauthError('invalid_redirect_uri', 'redirect_uris: 1–10 URLs');
  for (const u of uris) {
    let ok = false;
    try { const x = new URL(u); ok = x.protocol === 'https:' || (x.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(x.hostname)) || /^[a-z][a-z0-9+.-]*:$/.test(x.protocol) && !['http:', 'https:', 'javascript:', 'data:', 'file:'].includes(x.protocol); } catch { /* bad */ }
    if (!ok || u.length > 500) return oauthError('invalid_redirect_uri', `Not allowed: ${u.slice(0, 100)}`);
  }
  const name = (typeof b?.client_name === 'string' && b.client_name.trim() ? b.client_name.trim() : 'AI assistant').slice(0, 60);
  const method = b?.token_endpoint_auth_method === 'client_secret_post' || b?.token_endpoint_auth_method === 'client_secret_basic' ? b.token_endpoint_auth_method : 'none';
  const clientId = `tapin-${randomKey(16)}`;
  const secret = method === 'none' ? null : randomKey(32);
  await env.DB.prepare('INSERT INTO oauth_clients (client_id, secret_hash, name, redirect_uris, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(clientId, secret ? await sha256(secret) : null, name, JSON.stringify(uris), Date.now()).run();
  return json({ client_id: clientId, ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}), client_id_issued_at: Math.floor(Date.now() / 1000),
    client_name: name, redirect_uris: uris, token_endpoint_auth_method: method, grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] }, 201);
}

type Client = { client_id: string; secret_hash: string | null; name: string; redirect_uris: string };
const getClient = (env: Env, id: string | null) => (id ? env.DB.prepare('SELECT client_id, secret_hash, name, redirect_uris FROM oauth_clients WHERE client_id = ?').bind(id).first<Client>() : Promise.resolve(null));

async function authorize(req: Request, env: Env, url: URL) {
  const q = req.method === 'POST' ? await form(req) : url.searchParams;
  const client = await getClient(env, q.get('client_id'));
  const redirect = q.get('redirect_uri') ?? '';
  // never redirect to an unregistered URI: show the error instead
  if (!client) return page('Unknown app', '<p>This app is not registered with Tap In. Try connecting again from the app.</p>', 400);
  if (!(JSON.parse(client.redirect_uris) as string[]).includes(redirect)) return page('Wrong address', '<p>The app sent a return address it did not register.</p>', 400);
  const back = (params: Record<string, string>) => {
    const u = new URL(redirect);
    for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
    if (q.get('state')) u.searchParams.set('state', q.get('state')!);
    return new Response(null, { status: 302, headers: { Location: u.toString(), 'Cache-Control': 'no-store' } });
  };
  if (q.get('response_type') !== 'code') return back({ error: 'unsupported_response_type' });
  const challenge = q.get('code_challenge') ?? '';
  if (q.get('code_challenge_method') !== 'S256' || !/^[A-Za-z0-9_-]{43,128}$/.test(challenge)) return back({ error: 'invalid_request', error_description: 'PKCE S256 is required' });

  if (req.method === 'POST') {
    if (q.get('decision') !== 'allow') return back({ error: 'access_denied' });
    const code = normKey(q.get('pair_code') ?? '').toUpperCase();
    const h = await sha256(code);
    const row = code ? await env.DB.prepare('SELECT user_id, expires_at FROM pair_codes WHERE code_hash = ?').bind(h).first<{ user_id: string; expires_at: number }>() : null;
    if (!row || row.expires_at < Date.now()) return consent(client, q, 'That code is wrong or has expired. Make a new one in the app and try again.');
    await env.DB.prepare('DELETE FROM pair_codes WHERE code_hash = ? OR expires_at < ?').bind(h, Date.now()).run(); // one-time
    const grantId = crypto.randomUUID();
    const authCode = randomKey(32);
    await env.DB.batch([
      env.DB.prepare('INSERT INTO oauth_grants (id, user_id, client_id, client_name, tz, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .bind(grantId, row.user_id, client.client_id, client.name, cleanTz(q.get('tz')), Date.now()),
      env.DB.prepare('INSERT INTO oauth_codes (code_hash, grant_id, client_id, redirect_uri, challenge, expires_at) VALUES (?, ?, ?, ?, ?, ?)')
        .bind(await sha256(authCode), grantId, client.client_id, redirect, challenge, Date.now() + CODE_TTL),
    ]);
    return back({ code: authCode });
  }
  return consent(client, q);
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
function page(title: string, body: string, status = 200) {
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} · Tap In</title>
<style>:root{color-scheme:dark}body{margin:0;font:16px/1.45 -apple-system,system-ui,sans-serif;background:#000;color:#f2f2f7;display:flex;justify-content:center}
main{max-width:420px;width:100%;padding:40px 22px}h1{font-size:26px;margin:0 0 6px}p{color:#aeaeb2}.app{color:#f2f2f7;font-weight:600}
ol{color:#aeaeb2;padding-left:20px}li{margin:4px 0}b{color:#f2f2f7}label{display:block;margin:22px 0 8px;font-weight:600}
input{box-sizing:border-box;width:100%;font:600 22px ui-monospace,monospace;letter-spacing:2px;text-transform:uppercase;padding:14px;border-radius:14px;border:1px solid #3a3a3c;background:#1c1c1e;color:#fff}
.row{display:flex;gap:10px;margin-top:18px}button{flex:1;font:600 17px system-ui;padding:15px;border-radius:14px;border:0}
.allow{background:#0a84ff;color:#fff}.deny{background:#2c2c2e;color:#f2f2f7}.err{color:#ff453a}.small{font-size:13px}</style></head><body><main>${body}</main></body></html>`,
  { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'X-Frame-Options': 'DENY', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; form-action *; frame-ancestors 'none'", 'Referrer-Policy': 'no-referrer' } });
}
function consent(client: Client, q: URLSearchParams, error?: string) {
  const hidden = ['client_id', 'redirect_uri', 'response_type', 'code_challenge', 'code_challenge_method', 'state', 'scope', 'resource']
    .map((k) => (q.get(k) != null ? `<input type="hidden" name="${k}" value="${esc(q.get(k)!)}">` : '')).join('');
  const host = (() => { try { return new URL(q.get('redirect_uri')!).host; } catch { return ''; } })();
  return page('Connect', `<h1>Connect to Tap In</h1>
<p><span class="app">${esc(client.name)}</span>${host ? ` (${esc(host)})` : ''} wants to read and change your Tap In data: workouts, food, supplements, weight, journal. Changes apply right away, without asking you in the app.</p>
<ol><li>Open Tap In → <b>Settings</b></li><li>Tap <b>Connect an AI app</b> → <b>Get a code</b></li><li>Type the code here</li></ol>
<form method="post">${hidden}<input type="hidden" name="tz" id="tz">
<label for="code">Pairing code</label><input id="code" name="pair_code" autocomplete="one-time-code" autocapitalize="characters" spellcheck="false" required ${error ? 'aria-describedby="e"' : ''}>
${error ? `<p class="err" id="e" role="alert">${esc(error)}</p>` : ''}
<div class="row"><button class="deny" name="decision" value="deny" formnovalidate>Cancel</button><button class="allow" name="decision" value="allow">Allow</button></div></form>
<p class="small">You can disconnect it any time in Tap In → Settings → Connect an AI app.</p>
<script>try{document.getElementById('tz').value=Intl.DateTimeFormat().resolvedOptions().timeZone}catch(e){}</script>`, error ? 400 : 200);
}

async function token(req: Request, env: Env) {
  const f = await form(req);
  // client auth: basic header, or client_id (+ client_secret) in the body
  let clientId = f.get('client_id'), secret = f.get('client_secret');
  const basic = req.headers.get('Authorization')?.match(/^Basic (.+)$/)?.[1];
  if (basic) { try { const [id, s] = atob(basic).split(':'); clientId = decodeURIComponent(id); secret = decodeURIComponent(s ?? ''); } catch { /* bad header */ } }
  const client = await getClient(env, clientId);
  if (!client) return oauthError('invalid_client', 'Unknown client', 401);
  if (client.secret_hash && (!secret || (await sha256(secret)) !== client.secret_hash)) return oauthError('invalid_client', 'Bad client secret', 401);

  const grantType = f.get('grant_type');
  let grantId: string;
  if (grantType === 'authorization_code') {
    const h = await sha256(f.get('code') ?? '');
    const row = await env.DB.prepare('SELECT grant_id, client_id, redirect_uri, challenge, expires_at FROM oauth_codes WHERE code_hash = ?').bind(h).first<{ grant_id: string; client_id: string; redirect_uri: string; challenge: string; expires_at: number }>();
    await env.DB.prepare('DELETE FROM oauth_codes WHERE code_hash = ? OR expires_at < ?').bind(h, Date.now()).run(); // one-time
    if (!row || row.expires_at < Date.now() || row.client_id !== client.client_id) return oauthError('invalid_grant', 'Code is invalid or expired');
    if (f.get('redirect_uri') && f.get('redirect_uri') !== row.redirect_uri) return oauthError('invalid_grant', 'redirect_uri does not match');
    const verifier = f.get('code_verifier') ?? '';
    const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
    const s256 = btoa(String.fromCharCode(...d)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    if (!verifier || s256 !== row.challenge) return oauthError('invalid_grant', 'PKCE verification failed');
    grantId = row.grant_id;
  } else if (grantType === 'refresh_token') {
    const h = await sha256(f.get('refresh_token') ?? '');
    const row = await env.DB.prepare(`SELECT t.grant_id, t.expires_at, g.client_id FROM oauth_tokens t JOIN oauth_grants g ON g.id = t.grant_id WHERE t.token_hash = ? AND t.kind = 'refresh'`).bind(h).first<{ grant_id: string; expires_at: number; client_id: string }>();
    if (!row || row.expires_at < Date.now() || row.client_id !== client.client_id) return oauthError('invalid_grant', 'Refresh token is invalid or expired');
    await env.DB.prepare('DELETE FROM oauth_tokens WHERE token_hash = ?').bind(h).run(); // rotates
    grantId = row.grant_id;
  } else return oauthError('unsupported_grant_type', 'authorization_code or refresh_token');

  const access = randomKey(32), refresh = randomKey(32);
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO oauth_tokens (token_hash, grant_id, kind, expires_at) VALUES (?, ?, 'access', ?)`).bind(await sha256(access), grantId, Date.now() + ACCESS_TTL),
    env.DB.prepare(`INSERT INTO oauth_tokens (token_hash, grant_id, kind, expires_at) VALUES (?, ?, 'refresh', ?)`).bind(await sha256(refresh), grantId, Date.now() + REFRESH_TTL),
    env.DB.prepare('DELETE FROM oauth_tokens WHERE grant_id = ? AND expires_at < ?').bind(grantId, Date.now()),
  ]);
  return json({ access_token: access, token_type: 'Bearer', expires_in: ACCESS_TTL / 1000, refresh_token: refresh, scope: 'tapin' }, 200, { 'Cache-Control': 'no-store' });
}

async function deleteGrant(env: Env, id: string) {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM oauth_tokens WHERE grant_id = ?').bind(id),
    env.DB.prepare('DELETE FROM oauth_codes WHERE grant_id = ?').bind(id),
    env.DB.prepare('DELETE FROM oauth_grants WHERE id = ?').bind(id),
  ]);
}

// ---------------- MCP (Streamable HTTP, JSON responses, stateless) ----------------
type Rpc = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };

async function mcp(req: Request, env: Env, origin: string): Promise<Response> {
  const unauthorized = (msg: string) => json({ jsonrpc: '2.0', error: { code: -32001, message: msg }, id: null }, 401,
    { 'WWW-Authenticate': `Bearer realm="tapin", error="invalid_token", resource_metadata="${origin}/.well-known/oauth-protected-resource"` });
  const tok = req.headers.get('Authorization')?.match(/^Bearer (.+)$/)?.[1];
  if (!tok) return unauthorized('Sign in required');
  const grant = await env.DB.prepare(`SELECT g.id, g.user_id, g.tz, g.last_used FROM oauth_tokens t JOIN oauth_grants g ON g.id = t.grant_id WHERE t.token_hash = ? AND t.kind = 'access' AND t.expires_at > ?`)
    .bind(await sha256(tok), Date.now()).first<{ id: string; user_id: string; tz: string; last_used: number | null }>();
  if (!grant) return unauthorized('Token is invalid or expired');
  if (req.method === 'GET') return new Response(null, { status: 405, headers: { Allow: 'POST' } }); // no server-initiated stream
  if (req.method === 'DELETE') return new Response(null, { status: 204 });
  if (req.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'POST' } });
  if (!grant.last_used || Date.now() - grant.last_used > 3600_000) await env.DB.prepare('UPDATE oauth_grants SET last_used = ? WHERE id = ?').bind(Date.now(), grant.id).run();

  let body: Rpc | Rpc[];
  try { body = (await req.json()) as Rpc | Rpc[]; } catch { return json({ jsonrpc: '2.0', error: { code: -32700, message: 'Parse error' }, id: null }, 400); }
  const batch = Array.isArray(body);
  const out: unknown[] = [];
  for (const m of (batch ? body : [body]) as Rpc[]) {
    const r = await handle(m, env, grant);
    if (r) out.push(r);
  }
  if (!out.length) return new Response(null, { status: 202 }); // notifications / responses only
  return json(batch ? out : out[0]);
}

async function handle(m: Rpc, env: Env, grant: { user_id: string; tz: string }): Promise<unknown> {
  if (!m || typeof m !== 'object' || !m.method) return null; // a response from the client, or junk: nothing to answer
  const isNote = m.id === undefined || m.id === null;
  const ok = (result: unknown) => ({ jsonrpc: '2.0', id: m.id, result });
  const fail = (code: number, message: string) => ({ jsonrpc: '2.0', id: m.id ?? null, error: { code, message } });
  if (isNote) return null; // notifications/initialized, cancelled…
  switch (m.method) {
    case 'initialize': {
      const asked = String(m.params?.protocolVersion ?? '');
      return ok({ protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0], capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'tap-in', title: 'Tap In', version: '1.0.0' }, instructions: SERVER_INSTRUCTIONS });
    }
    case 'ping': return ok({});
    case 'tools/list': return ok({ tools: TOOLS });
    case 'resources/list': return ok({ resources: [] });
    case 'prompts/list': return ok({ prompts: [] });
    case 'tools/call': {
      const name = String(m.params?.name ?? '');
      if (!TOOLS.some((t) => t.name === name)) return fail(-32602, `Unknown tool ${name}`);
      const args = (m.params?.arguments ?? {}) as Record<string, unknown>;
      try {
        const stub = env.USER_DATA.get(env.USER_DATA.idFromName(grant.user_id));
        const r = await stub.tool(grant.user_id, grant.tz, name, args);
        return ok({ content: [{ type: 'text', text: r.text }], ...(r.isError ? { isError: true } : {}) });
      } catch (e) {
        console.error(e);
        return ok({ content: [{ type: 'text', text: JSON.stringify({ error: `Tap In server error: ${(e as Error).message}` }) }], isError: true });
      }
    }
    default: return fail(-32601, `Method not found: ${m.method}`);
  }
}

// ---------------- app side (device-authenticated) ----------------
export async function handleMcpAccount(req: Request, env: Env, userId: string, p: string): Promise<Response | null> {
  if (req.method === 'GET' && p === '/mcp/connections') {
    const { results } = await env.DB.prepare('SELECT id, client_name, created_at, last_used FROM oauth_grants WHERE user_id = ? ORDER BY created_at DESC').bind(userId).all<{ id: string; client_name: string; created_at: number; last_used: number | null }>();
    return json({ connections: results.map((r) => ({ id: r.id, name: r.client_name, connectedAt: r.created_at, lastUsed: r.last_used })) });
  }
  if (req.method === 'POST' && p === '/mcp/connections/revoke') {
    const { id } = (await req.json().catch(() => ({}))) as { id?: string };
    const row = await env.DB.prepare('SELECT id FROM oauth_grants WHERE id = ? AND user_id = ?').bind(id ?? '', userId).first<{ id: string }>();
    if (!row) throw new HttpError(404, 'No such connection');
    await deleteGrant(env, row.id);
    return json({ ok: true });
  }
  return null;
}
