// Writing synced records (shared by /sync/push and the MCP server's per-user store, src/mcp/store.ts).
import type { Env } from './index';
import { HttpError } from './http';

export const MAX_RECORD_BYTES = 64 * 1024;
export type Change = { tbl: string; id: string; data: unknown; updatedAt: number };

/** Upsert records last-write-wins by the client's updatedAt (older changes are skipped, retries are idempotent).
 *  One D1 batch = one transaction. Returns how many were written. */
export async function pushRecords(env: Env, userId: string, changes: Change[]): Promise<number> {
  const stmts: D1PreparedStatement[] = [];
  for (const c of changes) {
    const data = JSON.stringify(c.data);
    if (data.length > MAX_RECORD_BYTES) throw new HttpError(413, `Record ${c.tbl}/${c.id} too large`);
    stmts.push(env.DB.prepare(
      `INSERT INTO records (user_id, tbl, id, data, updated_at, server_seq)
       VALUES (?1, ?2, ?3, ?4, ?5, (SELECT value + 1 FROM counters WHERE name = 'seq'))
       ON CONFLICT (user_id, tbl, id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at, server_seq = excluded.server_seq
       WHERE excluded.updated_at > records.updated_at`,
    ).bind(userId, c.tbl, c.id, data, c.updatedAt));
    stmts.push(env.DB.prepare(`UPDATE counters SET value = value + 1 WHERE name = 'seq'`));
  }
  const results = stmts.length ? await env.DB.batch(stmts) : [];
  return results.filter((_, i) => i % 2 === 0).reduce((a, r) => a + (r.meta.changes ?? 0), 0); // upserts only
}
