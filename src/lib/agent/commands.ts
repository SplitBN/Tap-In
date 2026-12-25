// The command side of the agent tools: lookup, the prompt's command list, validating and applying actions,
// running queries. No browser APIs: the MCP server (server/src/mcp) runs these too.
import { z } from 'zod';
import { listCommands, type Command } from '../../api/registry';
import type { AgentCategory } from '../../db/types';
import { appliedAction, isFoodAction, normalizeFoodAction } from './food';
import { refErrors, resolveRefs } from './refs';
import type { RequestAction } from './types';

export const MAX_RESULT = 12_000;

/** Commands the agent may never run or propose. data.export = the whole database in one blob; data.import replaces
 *  records wholesale; agentPrefs.update could switch a category to auto-apply. */
const BLOCKED = new Set(['data.export', 'data.import', 'agentPrefs.update', 'import.preview', 'import.run']); // import.preview/run take raw file bytes the agent never has
const BLOCKED_RE = /^data\.(import|reset|wipe|clear)|\.(reset|wipe|wipeAll|clearAll)$/;
export const isBlocked = (name: string) => BLOCKED.has(name) || BLOCKED_RE.test(name);
/** Hidden from the command index: blocked, or covered by a dedicated tool (memory_*). */
export const hiddenFromIndex = (name: string) => isBlocked(name) || name.startsWith('memory.');

/** Exact lookup (dots, or the tool-style underscores of the same name). Never a fuzzy match. */
export function findCommand(name: string): Command | undefined {
  return listCommands().find((c) => c.name === name || c.name.replace(/\./g, '_') === name);
}
export const agentCommands = () => listCommands().filter((c) => !hiddenFromIndex(c.name));

// ---- permissions: category from the command's prefix; anything unmapped always asks (import.undo: never auto-applied) ----
const CATEGORY: Record<string, AgentCategory> = {
  foods: 'food', entries: 'food', recipes: 'food', goals: 'food', maintenance: 'food', days: 'body',
  plans: 'gym', workouts: 'gym', sessions: 'gym', sets: 'gym', exercises: 'gym', items: 'gym',
  supplements: 'supplements', stacks: 'supplements', supplogs: 'supplements',
  bodyweight: 'body', notes: 'body', journal: 'journal', settings: 'settings', features: 'settings',
};
export const categoryOf = (name: string): AgentCategory | null => CATEGORY[name.split('.')[0]] ?? null;
export type Permissions = Partial<Record<AgentCategory, 'ask' | 'auto'>>;
/** Auto-apply only when every action's category is set to auto. */
export const autoApplies = (actions: RequestAction[], perms: Permissions) =>
  actions.length > 0 && actions.every((a) => { const c = categoryOf(a.name); return !!c && perms[c] === 'auto'; });

// ---- the command list in the prompt: a fixed core set with full schemas, the rest as a one-line index ----
/** Most-used commands, fixed order (prompt cache). Budget ≈ 6k tokens, measured as chars/4. */
export const CORE = [
  'foods.search', 'foods.get', 'entries.list', 'entries.log', 'entries.logMany', 'entries.update', 'entries.delete', 'goals.get',
  'stats.dailyNutrition', 'sessions.list', 'sessions.get', 'plans.list', 'exercises.search', 'exercises.history', 'progress.exercise',
  'bodyweight.list', 'bodyweight.log', 'supplements.day', 'supplements.log', 'calendar.range',
  'entries.quickAdd', 'entries.copy', 'entries.move', 'entries.deleteMany', 'foods.create', 'goals.set', 'days.status', 'days.setComplete',
  'sessions.active', 'sessions.summary', 'exercises.nextTarget', 'supplements.list', 'supplements.periods', 'supplements.history', 'notes.add', 'journal.list', 'journal.add', 'evidence.search',
];
export const schemaOf = (c: Command) => (({ $schema: _s, ...rest }) => rest)(z.toJSONSchema(c.input, { io: 'input', unrepresentable: 'any' }) as Record<string, unknown>);
const firstSentence = (s: string) => (s.match(/^[\s\S]*?[.!?](?=\s|$)/)?.[0] ?? s).replace(/\s+/g, ' ').trim();
export const coreCommands = () => CORE.map((n) => findCommand(n)).filter((c): c is Command => !!c && !hiddenFromIndex(c.name));
/** Full description + input schema of the core commands. */
export const coreBlock = () => coreCommands().map((c) => `## ${c.name} [${c.kind}]\n${c.description}\ninput: ${stableStringify(schemaOf(c))}`).join('\n\n');
/** name + kind + first sentence of everything else. */
export const commandIndex = () => agentCommands().filter((c) => !CORE.includes(c.name)).map((c) => `${c.name} [${c.kind}] ${firstSentence(c.description)}`).join('\n');

/** Deterministic JSON: object keys sorted, so the same result is always the same bytes (prompt caching). */
export function stableStringify(value: unknown): string {
  return JSON.stringify(value ?? null, (_k, v) => (v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, (v as Record<string, unknown>)[k]])) : v)) ?? 'null';
}

/** JSON string capped at `max` chars; says so when cut. */
export function cap(value: unknown, max = MAX_RESULT): string {
  const s = stableStringify(value);
  if (s.length <= max) return s;
  const note = `Result cut at ${max} characters of ${s.length}. Ask for less (dates, limit, fewer fields).`;
  // the partial is re-escaped inside a JSON string (quotes double up), so shrink until the whole result fits
  let n = max - note.length - 80, out = '';
  for (let i = 0; i < 8; i++) {
    out = JSON.stringify({ note, partial: s.slice(0, Math.max(0, n)), truncated: true });
    if (out.length <= max) return out;
    n = Math.floor((n * max) / out.length) - 40;
  }
  return JSON.stringify({ note, partial: '', truncated: true });
}

/** Validate a request_changes payload (and prepare food items). Returns the actions to show, or an error for the model. */
export async function validateRequest(args: Record<string, unknown>): Promise<{ summary: string; actions: RequestAction[] } | { error: string }> {
  const summary = typeof args.summary === 'string' && args.summary.trim() ? args.summary.trim().slice(0, 200) : 'Proposed changes';
  const list = Array.isArray(args.actions) ? args.actions : null;
  if (!list?.length) return { error: 'actions must be a non-empty array of { name, input }' };
  if (list.length > 20) return { error: 'At most 20 actions per request' };
  const errors: string[] = [];
  const actions: RequestAction[] = [];
  for (const [i, a] of list.entries()) {
    const name = (a as { name?: unknown })?.name;
    const input = ((a as { input?: unknown })?.input ?? {}) as Record<string, unknown>;
    const c = typeof name === 'string' ? findCommand(name) : undefined;
    if (!c) { errors.push(`#${i + 1}: unknown command "${String(name)}"`); continue; }
    if (isBlocked(c.name)) { errors.push(`#${i + 1}: ${c.name} is not available to the assistant`); continue; }
    if (c.kind !== 'action') { errors.push(`#${i + 1}: ${c.name} is a query; use run_query`); continue; }
    const bad = refErrors(input, i, list.length);
    if (bad.length) { errors.push(`#${i + 1} ${c.name}: ${bad.join('; ')}`); continue; }
    let act: RequestAction = { name: c.name, input };
    if (isFoodAction(c.name)) {
      try { act = await normalizeFoodAction(c.name, input); } catch (e) { errors.push(`#${i + 1} ${c.name}: ${(e as Error).message}`); continue; }
    }
    const p = c.input.safeParse(act.input);
    if (!p.success) { errors.push(`#${i + 1} ${c.name}: ${z.prettifyError(p.error)}`); continue; }
    actions.push(act);
  }
  if (errors.length) return { error: `Nothing was shown to the user. Fix and retry:\n${errors.join('\n')}` };
  return { summary, actions };
}

export type ApplyResult = { name: string; ok: boolean; result?: unknown; error?: string };
/** Per action of the request as shown (same order): what happened to it. */
export type ActionOutcome = { status: 'done' | 'failed' | 'skipped' | 'unchecked'; error?: string };
const strip = (v: unknown) => (v === undefined ? { ok: true } : JSON.parse(JSON.stringify(v, (k, x) => (k === 'deletedAt' ? undefined : x))));

/** Run the approved actions (unchecked food items removed) in order, substituting "$<index>.<path>" refs with the
 *  results of earlier actions; stops at the first failure. applied = the inputs as run (refs resolved). */
export async function applyActions(actions0: RequestAction[]): Promise<{ results: ApplyResult[]; failed: boolean; applied: RequestAction[]; outcomes: ActionOutcome[]; failedAt?: number }> {
  const results: ApplyResult[] = [];
  const applied: RequestAction[] = [];
  const outcomes: ActionOutcome[] = [];
  const outputs = new Map<number, { name: string; result?: unknown; ok: boolean }>(); // by index in the request as shown
  let failedAt: number | undefined;
  for (const [i, a0] of actions0.entries()) {
    const a = appliedAction(a0);
    if (!a) { outcomes.push({ status: 'unchecked' }); continue; }
    if (failedAt !== undefined) { results.push({ name: a.name, ok: false, error: 'skipped (an earlier action failed)' }); applied.push(a); outcomes.push({ status: 'skipped' }); continue; }
    const c = findCommand(a.name);
    let input = a.input;
    try {
      if (!c || c.kind !== 'action' || isBlocked(c.name)) throw new Error('not allowed');
      input = await resolveRefs(a.input, outputs);
      const p = c.input.safeParse(input);
      if (!p.success) throw new Error(z.prettifyError(p.error));
      const result = strip(await c.run(p.data));
      outputs.set(i, { name: c.name, result, ok: true });
      results.push({ name: c.name, ok: true, result });
      outcomes.push({ status: 'done' });
    } catch (e) {
      failedAt = i;
      outputs.set(i, { name: a.name, ok: false });
      results.push({ name: a.name, ok: false, error: `action $${i}: ${(e as Error).message}` });
      outcomes.push({ status: 'failed', error: (e as Error).message });
    }
    applied.push({ ...a, input });
  }
  return { results, failed: failedAt !== undefined, applied, outcomes, ...(failedAt !== undefined ? { failedAt } : {}) };
}
/** The note for the model when an action failed mid-way. */
export const failNote = (actions: RequestAction[], at: number, outcomes: ActionOutcome[]) =>
  `Action $${at} (${actions[at]?.name}) failed: ${outcomes[at]?.error ?? 'error'}. Actions before it were applied (they stay); actions after it were skipped. Tell the user exactly that, then propose only the missing part (using the real ids from results).`;
export const appliedSummary = (applied: RequestAction[]) => applied.map((a) => ({ name: a.name, input: a.input }));

export async function runOne(q: unknown, max: number): Promise<unknown> {
  const name = (q as { name?: unknown })?.name;
  const c = typeof name === 'string' ? findCommand(name) : undefined;
  if (!c) return { name, error: `Unknown command "${String(name)}". Check the command list.` };
  if (isBlocked(c.name)) return { name: c.name, error: `${c.name} is not available to the assistant` };
  if (c.kind !== 'query') return { name: c.name, error: `${c.name} changes data; propose it with request_changes` };
  const p = c.input.safeParse((q as { input?: unknown }).input ?? {});
  if (!p.success) return { name: c.name, error: `Invalid input: ${z.prettifyError(p.error)}` };
  try {
    const out = strip(await c.run(p.data));
    const s = stableStringify(out);
    return s.length <= max ? { name: c.name, result: out } : { name: c.name, result: JSON.parse(cap(out, max)) };
  } catch (e) { return { name: c.name, error: (e as Error).message }; }
}
