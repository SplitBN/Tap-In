// One Durable Object per user (`UserData`, idFromName(userId)) runs the app's own commands for outside AI agents (MCP).
//
// It is "another device": an in-memory copy of the app database (fake-indexeddb + the app's Dexie schema), filled from
// the synced records in D1, kept current by pulling records newer than its cursor before every call, and written back
// through the outbox after every call, exactly like the phone's sync (last-write-wins by updatedAt). So a command run
// here behaves exactly as in the app, and the phone picks the changes up on its next sync.
// The copy lives in memory only: when the object is evicted (idle), the next call rebuilds it from D1.
import { DurableObject } from 'cloudflare:workers';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import '../../../src/api/index'; // registers every command
import { TapInDB } from '../../../src/db/db';
import { seedIfNeeded } from '../../../src/db/seed';
import type { Env } from '../index';
import { pushRecords, type Change } from '../sync';
import { setCurrent } from './prelude';
import { callTool, type ToolResult } from './tools';

/** Synced tables the server copy holds (chats stay on the phone). */
const TABLES = new Set(['settings', 'exercises', 'plans', 'workouts', 'sessions', 'sets', 'bodyweight', 'foods', 'entries', 'days', 'goals', 'supplements', 'stacks', 'supplogs', 'notes', 'memories', 'journal']);
const PAGE = 2000;

// Commands use one module-level `db` (src/db/db.ts): only one user's command may run at a time in this isolate.
let lock: Promise<unknown> = Promise.resolve();
function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const p = lock.then(fn);
  lock = p.catch(() => {});
  return p;
}

export class UserData extends DurableObject<Env> {
  private db: TapInDB | null = null;
  private cursor = 0;

  /** One MCP tool call (mcp/tools.ts) on this user's data, in their time zone. */
  async tool(userId: string, tz: string, name: string, args: Record<string, unknown>): Promise<ToolResult> {
    return this.run(userId, tz, () => callTool(name, args, tz));
  }

  /** Run `fn` against this user's data in their time zone; changes are written to D1 before it returns. */
  private async run<T>(userId: string, tz: string, fn: () => Promise<T>): Promise<T> {
    return exclusive(async () => {
      const fresh = !this.db;
      if (!this.db) this.db = new TapInDB({ indexedDB: new IDBFactory(), IDBKeyRange });
      setCurrent(this.db, tz);
      try {
        if (fresh) await seedIfNeeded();
        await this.pull(userId, fresh);
        if (fresh) await this.db.outbox.clear(); // seeding is local reference data, never a change to push
        try { return await fn(); }
        finally { await this.push(userId); }
      } catch (e) {
        if (fresh) { this.db = null; this.cursor = 0; } // half-built copy: start over next time
        throw e;
      } finally { setCurrent(null, 'UTC'); }
    });
  }

  private async pull(userId: string, fresh: boolean) {
    const db = this.db!;
    for (;;) {
      const { results } = await this.env.DB.prepare('SELECT tbl, id, data, updated_at, server_seq FROM records WHERE user_id = ? AND server_seq > ? ORDER BY server_seq LIMIT ?')
        .bind(userId, this.cursor, PAGE).all<{ tbl: string; id: string; data: string; updated_at: number; server_seq: number }>();
      if (!results.length) return;
      const byTable = new Map<string, Record<string, unknown>[]>();
      for (const r of results) {
        if (!TABLES.has(r.tbl)) continue;
        const rec = JSON.parse(r.data) as Record<string, unknown>;
        if (!fresh) {
          const local = (await db.table(r.tbl).get(r.id)) as { updatedAt?: number } | undefined;
          if (local && (local.updatedAt ?? 0) >= r.updated_at) continue; // LWW (also skips our own pushes)
        }
        (byTable.get(r.tbl) ?? byTable.set(r.tbl, []).get(r.tbl)!).push(rec);
      }
      for (const [t, recs] of byTable) await db.table(t).bulkPut(recs);
      this.cursor = results[results.length - 1].server_seq;
      if (results.length < PAGE) return;
    }
  }

  private async push(userId: string) {
    const db = this.db!;
    const batch = await db.outbox.orderBy('seq').toArray();
    if (!batch.length) return;
    const seen = new Set<string>();
    const changes: Change[] = [];
    for (const o of [...batch].reverse()) { // newest first: one change per record
      const k = `${o.table}/${o.recordId}`;
      if (seen.has(k) || !TABLES.has(o.table)) continue;
      seen.add(k);
      const rec = (await db.table(o.table).get(o.recordId)) as { updatedAt?: number } | undefined;
      if (rec) changes.push({ tbl: o.table, id: o.recordId, data: rec, updatedAt: rec.updatedAt ?? o.at });
    }
    for (let i = 0; i < changes.length; i += 200) await pushRecords(this.env, userId, changes.slice(i, i + 200));
    await db.outbox.where('seq').belowOrEqual(batch[batch.length - 1].seq!).delete();
  }
}
