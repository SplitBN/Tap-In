// Local-first sync with the Tap In backend (server/). The phone is the working copy; the server is the
// durable copy. Writes go to IndexedDB + outbox instantly (db.save); this module flushes the outbox in the
// background and pulls changes made elsewhere. Last-write-wins per record by client updatedAt.
import { useSyncExternalStore } from 'react';
import { db, onLocalChange } from '../db/db';
import { chatBackupOn, hydrateChat, queueAllChats, syncCopy } from './agent/chats';
import type { Chat } from './agent/types';

/** Production API. Set after `wrangler deploy` (also overridable in Settings → Account for dev). */
export const DEFAULT_API = 'https://tap-in.tap-in-server.workers.dev';
// chats: written by lib/agent/chats.ts (not db.save), pushed as syncCopy() in their own request, only while chat backup is on
const TABLES = ['settings', 'exercises', 'plans', 'workouts', 'sessions', 'sets', 'bodyweight', 'foods', 'entries', 'days', 'goals', 'supplements', 'stacks', 'supplogs', 'notes', 'memories', 'journal', 'chats'] as const;
/** Last-write-wins stamp of a record. Chats keep updatedAt for list order (not bumped by rename / keep), so they carry syncAt. */
const stampOf = (t: string, rec: { updatedAt?: number; syncAt?: number } | undefined) => (t === 'chats' ? rec?.syncAt ?? rec?.updatedAt : rec?.updatedAt) ?? 0;

interface Account { api: string; token: string; user: { id: string; name: string } }
export interface SyncState { account: Account | null; status: 'off' | 'idle' | 'syncing' | 'offline' | 'error'; pending: number; lastSync: number | null; error?: string }

let state: SyncState = { account: null, status: 'off', pending: 0, lastSync: null };
const subs = new Set<() => void>();
const set = (p: Partial<SyncState>) => { state = { ...state, ...p }; subs.forEach((f) => f()); };
export const useSync = () => useSyncExternalStore((f) => (subs.add(f), () => subs.delete(f)), () => state);

const meta = async <T>(key: string) => (await db.meta.get(key))?.value as T | undefined;
const setMeta = (key: string, value: unknown) => db.meta.put({ key, value });

async function api<T>(path: string, init: RequestInit & { token?: string; keepalive?: boolean } = {}, base = state.account?.api): Promise<T> {
  const res = await fetch(`${base}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init.token ?? state.account?.token ? { Authorization: `Bearer ${init.token ?? state.account!.token}` } : {}) },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error((body as { error?: string }).error ?? `HTTP ${res.status}`), { status: res.status });
  return body as T;
}

/** API base + bearer token for other Worker clients (the agent). Null when not signed in. */
export async function apiAuth(): Promise<{ api: string; token: string } | null> {
  const acc = state.account ?? (await meta<Account>('account'));
  return acc ? { api: acc.api, token: acc.token } : null;
}

// ---------------- account ----------------
async function link(acc: Account) {
  await setMeta('account', acc);
  await setMeta('syncCursor', 0);
  await setMeta('chatsQueued', true); // link() below queues every chat itself
  set({ account: acc, status: 'idle' }); // signed in from here on, even if queueing the first upload fails
  // first link: upload everything that exists locally (the outbox only holds changes since install)
  const backupChats = await chatBackupOn();
  for (const t of TABLES) {
    if (t === 'chats' && !backupChats) continue;
    const ids = (await db.table(t).toCollection().primaryKeys()) as string[];
    const rows = t === 'exercises' ? (await db.exercises.toArray()).filter((e) => e.custom || e.updatedAt > 0).map((e) => e.id) : ids;
    await db.outbox.bulkAdd(rows.map((id) => ({ table: t, recordId: id, at: Date.now() })));
  }
  void syncNow();
}

export async function signUp(apiBase: string, invite: string, name: string) {
  const r = await api<{ token: string; recoveryKey: string; user: Account['user'] }>('/auth/register', { method: 'POST', body: JSON.stringify({ invite: invite.trim(), name }) }, apiBase);
  // The account now exists and its invite is spent: never let a failed first upload swallow the recovery key.
  try { await link({ api: apiBase, token: r.token, user: r.user }); }
  catch (e) { console.warn('first upload failed; sync will retry', e); }
  return r.recoveryKey; // shown once — the user must save it
}
export async function signInWithRecovery(apiBase: string, recoveryKey: string) {
  const r = await api<{ token: string; user: Account['user'] }>('/auth/recover', { method: 'POST', body: JSON.stringify({ recoveryKey }) }, apiBase);
  await link({ api: apiBase, token: r.token, user: r.user });
}
export async function signInWithPairCode(apiBase: string, code: string) {
  const r = await api<{ token: string; user: Account['user'] }>('/auth/pair/claim', { method: 'POST', body: JSON.stringify({ code }) }, apiBase);
  await link({ api: apiBase, token: r.token, user: r.user });
}
export const createPairCode = () => api<{ code: string; expiresAt: number }>('/auth/pair', { method: 'POST' });
export const createInvite = () => api<{ code: string }>('/invites', { method: 'POST' });
/** Outside AI apps connected over MCP (server/src/mcp): list and disconnect. */
export type AiConnection = { id: string; name: string; connectedAt: number; lastUsed: number | null };
export const listAiConnections = () => api<{ connections: AiConnection[] }>('/mcp/connections').then((r) => r.connections);
export const revokeAiConnection = (id: string) => api<{ ok: true }>('/mcp/connections/revoke', { method: 'POST', body: JSON.stringify({ id }) });
export async function signOut() {
  try { await api('/auth/logout', { method: 'POST' }); } catch { /* offline: forget locally anyway */ }
  await db.meta.delete('account');
  set({ account: null, status: 'off' });
}

// ---------------- push reminders ----------------
const b64uToBytes = (s: string) => { const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4)); return Uint8Array.from(b, (c) => c.charCodeAt(0)); };

/** Ask permission (must run from a tap; iOS needs the app on the Home Screen) and register this device. */
/** Rest-over alert for this device (server Durable Object alarm). No-op unless signed in with notifications on. */
// The endpoint is looked up ahead of time: iOS gives a backgrounded page only a moment, so the hide handler must
// go straight to a keepalive fetch without awaiting the service worker.
let endpoint: string | null | undefined;
export async function warmPushEndpoint() {
  if (endpoint !== undefined || !('serviceWorker' in navigator)) return;
  endpoint = (await (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription())?.endpoint ?? null;
}
/** true = handled (sent, or nothing to do: not signed in / no push subscription); false = the request failed (retry later). */
async function restAlert(path: '/push/rest' | '/push/rest/cancel', extra: Record<string, unknown> = {}): Promise<boolean> {
  // right after startup the account may not be loaded into state yet: read it straight from the db
  const acc = state.account ?? (await meta<Account>('account'));
  if (!acc) return true;
  if (endpoint === undefined) await warmPushEndpoint();
  if (!endpoint) return true;
  try { await api(path, { method: 'POST', keepalive: true, token: acc.token, body: JSON.stringify({ endpoint, ...extra }) }, acc.api); return true; }
  catch { return false; } // offline: the in-app timer still works
}
export const scheduleRestAlert = (at: number, title: string, body: string) => restAlert('/push/rest', { at, title, body });
export const cancelRestAlert = () => restAlert('/push/rest/cancel');

export async function enablePush() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) throw new Error('Notifications need the app installed on the Home Screen (Share → Add to Home Screen), iOS 16.4+.');
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') throw new Error('Notifications are blocked. Allow them in iOS Settings → Notifications → Tap In.');
  const { publicKey } = await api<{ publicKey: string | null }>('/push/key');
  if (!publicKey) throw new Error('The server has no push key configured yet.');
  const reg = await navigator.serviceWorker.ready;
  const sub = (await reg.pushManager.getSubscription()) ?? await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64uToBytes(publicKey) });
  await api('/push/subscribe', { method: 'POST', body: JSON.stringify({ subscription: sub.toJSON(), tz: Intl.DateTimeFormat().resolvedOptions().timeZone }) });
  await setMeta('push', true); endpoint = sub.endpoint;
}
export async function disablePush() {
  const reg = await navigator.serviceWorker?.ready;
  const sub = await reg?.pushManager.getSubscription();
  if (sub) { try { await api('/push/unsubscribe', { method: 'POST', body: JSON.stringify({ endpoint: sub.endpoint }) }); } catch { /* offline */ } await sub.unsubscribe(); }
  await setMeta('push', false); endpoint = null;
}
export const pushEnabled = async () => !!(await meta<boolean>('push')) && Notification?.permission === 'granted';
export const testPush = () => api<{ sent: number }>('/push/test', { method: 'POST' });

// ---------------- sync ----------------
let running: Promise<void> | null = null;

export function syncNow(opts: { keepalive?: boolean } = {}) {
  if (!state.account) return Promise.resolve();
  running ??= (async () => {
    try {
      if (!navigator.onLine) { set({ status: 'offline' }); return; }
      set({ status: 'syncing', error: undefined });
      await push(opts.keepalive);
      await pull();
      set({ status: 'idle', lastSync: Date.now(), pending: await db.outbox.count() });
      await setMeta('lastSync', Date.now());
    } catch (e) {
      const err = e as Error & { status?: number };
      if (err.status === 401) { await db.meta.delete('account'); set({ account: null, status: 'off', error: 'Signed out — sign in again' }); }
      else set({ status: navigator.onLine ? 'error' : 'offline', error: err.message, pending: await db.outbox.count() });
    } finally { running = null; }
  })();
  return running;
}

async function push(keepalive?: boolean) {
  const backupChats = await chatBackupOn();
  for (;;) {
    const batch = await db.outbox.orderBy('seq').limit(400).toArray();
    if (!batch.length) return;
    const maxSeq = batch[batch.length - 1].seq!;
    type Change = { tbl: string; id: string; data: unknown; updatedAt: number };
    const seen = new Set<string>(); const changes: Change[] = []; const chats: Change[] = [];
    for (const o of [...batch].reverse()) { // newest first, one change per record
      const k = `${o.table}:${o.recordId}`; if (seen.has(k)) continue; seen.add(k);
      if (o.table === 'chats' && !backupChats) continue; // backup off: drop queued chat changes
      const rec = await db.table(o.table).get(o.recordId);
      if (!rec) continue;
      if (o.table === 'chats') chats.push({ tbl: 'chats', id: o.recordId, data: syncCopy(rec as Chat), updatedAt: stampOf('chats', rec) || o.at });
      else changes.push({ tbl: o.table, id: o.recordId, data: rec, updatedAt: rec.updatedAt ?? o.at });
    }
    // browsers cap keepalive bodies at 64 KiB: a big batch (an import) goes as a normal request (the next open finishes it if the page dies)
    if (changes.length) { const body = JSON.stringify({ changes }); await api('/sync/push', { method: 'POST', body, keepalive: keepalive && new Blob([body]).size < 60_000 }); }
    // Chats go in their own requests (small chunks: each can be up to ~60 KB), so a chat the server refuses (an older
    // Worker without the chats table, or a record over the size limit) never holds up the rest of the data.
    let retry: string[] = [];
    for (let i = 0; i < chats.length; i += 8) {
      const part = chats.slice(i, i + 8);
      // no keepalive: browsers cap keepalive bodies at 64 KiB and a chunk of chats can be bigger (the next open syncs them)
      try { await api('/sync/push', { method: 'POST', body: JSON.stringify({ changes: part }) }); }
      catch (e) {
        const st = (e as { status?: number }).status;
        if (st === 401 || !navigator.onLine || st === undefined) throw e; // signed out / offline / network: the normal path
        if (st !== 413) retry = retry.concat(part.map((c) => c.id)); // 400 / 5xx: try again next sync; 413 can never pass
        console.warn('chat backup failed', st, (e as Error).message);
      }
    }
    await db.transaction('rw', db.outbox, async () => {
      await db.outbox.where('seq').belowOrEqual(maxSeq).delete();
      if (retry.length) await db.outbox.bulkAdd(retry.map((recordId) => ({ table: 'chats', recordId, at: Date.now() })));
    });
    set({ pending: await db.outbox.count() });
    if (retry.length) return; // the re-queued chats would come straight back in the next batch: leave them for the next sync
  }
}

async function pull() {
  let cursor = (await meta<number>('syncCursor')) ?? 0;
  for (;;) {
    const r = await api<{ changes: { tbl: string; id: string; data: Record<string, unknown>; updatedAt: number }[]; cursor: number; more: boolean }>(`/sync/pull?since=${cursor}&limit=500`);
    if (r.changes.length) {
      await db.transaction('rw', TABLES.map((t) => db.table(t)), async () => {
        for (const c of r.changes) {
          if (!(TABLES as readonly string[]).includes(c.tbl)) continue;
          const local = await db.table(c.tbl).get(c.id);
          if (local && stampOf(c.tbl, local) >= c.updatedAt) continue; // LWW, no outbox (came from server)
          // a chat from the server is the stripped copy: keep this device's photos / full tool output where they line up
          await db.table(c.tbl).put(c.tbl === 'chats' ? hydrateChat({ ...(c.data as unknown as Chat), syncAt: c.updatedAt }, local as Chat | undefined) : c.data);
        }
      });
    }
    cursor = r.cursor; await setMeta('syncCursor', cursor);
    if (!r.more) return;
  }
}

/** Start background sync: on open, after local writes (debounced), every 30 s, when back online, and on close. */
export async function startSync() {
  const acc = await meta<Account>('account');
  set({ account: acc ?? null, status: acc ? 'idle' : 'off', pending: await db.outbox.count(), lastSync: (await meta<number>('lastSync')) ?? null });
  let t = 0;
  onLocalChange(() => { void db.outbox.count().then((pending) => set({ pending })); clearTimeout(t); t = window.setTimeout(() => void syncNow(), 1500); });
  window.addEventListener('online', () => void syncNow());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') void syncNow({ keepalive: true }); // flush right before the app is closed
    else void syncNow();
  });
  setInterval(() => { if (document.visibilityState === 'visible') void syncNow(); }, 30_000);
  // installs linked before chats synced: upload the existing chats once
  if (acc && !(await meta<boolean>('chatsQueued'))) { await queueAllChats(); await setMeta('chatsQueued', true); }
  void syncNow();
}
