// The MCP tools: the same command layer as the in-app agent (../../src/lib/agent/commands.ts), minus the approval cards.
// The rule of the app holds: everything the user can see or do in the app, an outside agent can too.
// Changes apply at once (run_actions); the in-app agent's never-allowed commands (backup export/import, wipes,
// agent permissions) stay blocked.
import { listCommands, run, type Command } from '../../../src/api/registry';
import { memoryList, pinnedMemories } from '../../../src/api/memory';
import { getSettings } from '../../../src/db/settings';
import { applyActions, appliedSummary, cap, CORE, failNote, findCommand, isBlocked, MAX_RESULT, runOne, schemaOf, stableStringify, validateRequest } from '../../../src/lib/agent/commands';

export type ToolResult = { text: string; isError?: boolean };

const firstSentence = (s: string) => (s.match(/^[\s\S]*?[.!?](?=\s|$)/)?.[0] ?? s).replace(/\s+/g, ' ').trim();
const visible = (c: Command) => !isBlocked(c.name);
const obj = (properties: Record<string, unknown>, required: string[]) => ({ type: 'object', properties, required, additionalProperties: false });
const nameInput = obj({ name: { type: 'string', description: 'Command name, e.g. "entries.log"' }, input: { type: 'object', additionalProperties: true } }, ['name', 'input']);

export const SERVER_INSTRUCTIONS = `Tap In is the user's personal gym, food, supplement and body tracker (an iPhone app). These tools read and change their real data: anything they can see or do in the app, you can too.
Call tap_in_guide once at the start of a conversation that touches it: it has the rules, the most-used commands with their input schemas, the full command list, the user's settings, saved notes about them, and their local time.
Then use run_query to read (batch independent lookups) and run_actions to change data. Changes apply immediately and sync to the user's phone; there is no approval step, so only change what the user asked for, and ask first when a change is ambiguous or deletes something.`;

const RULES = `# Tap In: how to work with it
- Look things up before guessing. Batch every independent lookup into ONE run_query call (up to 8).
- The core commands below are fully described; for anything from the other list, call describe_commands first.
- run_actions applies changes AT ONCE (no approval in the app) and syncs them to the phone. Change only what the user asked for; when a request is ambiguous, or deletes or overwrites something, confirm with the user first.
- Put every action of one task in ONE run_actions call, in order: a later action can use an earlier one's result via "$<index>.<path>" (e.g. workouts.create, then items.add with workoutId "$0.id"). It stops at the first failure: actions before it stay applied, later ones are skipped. Report what actually happened from the results.
- Dates are the user's local YYYY-MM-DD; "now" below is their local time. The app stores weights in kg: convert to and from the user's unit.
- Tap In has its own notebook about the user (memory.* commands): read the relevant ones; save lasting facts they tell you there too (memory.save) if they want Tap In's own assistant to know them.

# Science first (the app's stance: research + the user's own data as an n-of-1 experiment)
- Evidence ranks: meta-analyses and position stands > RCTs > observational > mechanism, anecdote, gym lore. Never present bro-science as fact.
- Training, nutrition, supplement or body-weight advice: run evidence.search first (the app's curated research notes). Cite briefly: "(Schoenfeld 2017, meta-analysis)". Say how sure the science is and how big the effect is.
- Then read the user's data as an experiment: enough points and weeks? bigger than normal noise (water after carb-heavy days, creatine start, scale timing)? confounders (sleep, journal events, missed sessions)? Say which wins for this user and why.

# Journal vs memory
- The journal holds dated life events the logs can't show ("Started cut", "Exam season", "Sick"): journal.add (ongoing: true until journal.end).
- Memory holds lasting facts and preferences.

# Logging food
1. Work out the items and portions yourself (from a photo: every item, cooking method, portion from visual cues).
2. Search all items in ONE run_query (foods.search per item, a couple of phrasings: English + Hebrew, generic + branded). It ranks the user's own and frequent foods first: prefer them when they match. Pick by the candidate's name: cooking method, added fat, brand. No "with a little oil" entry → the plain entry plus a separate oil line.
3. Ask only what truly changes the numbers. Then one run_actions: entries.logMany (or entries.log) with grams, or qty + a portion label exactly as listed.
4. Afterwards say where the day stands in one line: kcal and protein eaten vs goal (goals.get + entries.list in one run_query).`;

/** Local "Sun 2026-12-20 03:10" (Date is in the user's zone while a tool runs, see prelude.ts). */
function localNow() {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.toLocaleDateString('en-US', { weekday: 'short' })} ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

async function guide(tz: string): Promise<string> {
  const s = await getSettings();
  const core = CORE.map((n) => findCommand(n)).filter((c): c is Command => !!c && visible(c));
  const others = listCommands().filter((c) => visible(c) && !CORE.includes(c.name));
  const on = Object.entries(s.features).filter(([, v]) => v !== false).map(([k]) => k).sort().join(', ');
  const off = Object.entries(s.features).filter(([, v]) => v === false).map(([k]) => k).sort().join(', ') || 'none';
  const pinned = await pinnedMemories();
  const memories = (await run(memoryList, {})).filter((m) => !m.pinned);
  return `${RULES}

# Now
${localNow()} (${tz}). Weight unit: ${s.unit}. Effort logging: ${s.effortMode.toUpperCase()}. Features on: ${on}. Off: ${off}.

# Pinned notes about the user (Tap In's memory)
${pinned.length ? pinned.map((m) => `- ${m.name}: ${m.content.replace(/\s+/g, ' ')}`).join('\n') : '(none)'}

# Other saved notes (id · name · description — memory.get for the content)
${memories.length ? memories.map((m) => `${m.id} · ${m.name} · ${m.description}`).join('\n') : '(none)'}

# Core commands (full description + input schema)
${core.map((c) => `## ${c.name} [${c.kind}]\n${c.description}\ninput: ${stableStringify(schemaOf(c))}`).join('\n\n')}

# All other commands (name [kind] summary — describe_commands for details)
${others.map((c) => `${c.name} [${c.kind}] ${firstSentence(c.description)}`).join('\n')}`;
}

export const TOOLS = [
  { name: 'tap_in_guide', title: 'Tap In: guide',
    description: 'Start here (once per conversation): how to use Tap In, the most-used commands with input schemas, the full command list, the user\'s settings, Tap In\'s saved notes about the user, and their local date and time.',
    inputSchema: obj({}, []), annotations: { readOnlyHint: true, openWorldHint: false } },
  { name: 'describe_commands', title: 'Tap In: describe commands',
    description: 'Full description and JSON input schema of up to 10 Tap In commands (names from tap_in_guide).',
    inputSchema: obj({ names: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 10 } }, ['names']), annotations: { readOnlyHint: true, openWorldHint: false } },
  { name: 'run_query', title: 'Tap In: read data',
    description: 'Run 1–8 read-only [query] commands in parallel (e.g. foods.search, entries.list, sessions.list, progress.exercise). Results come back in order as [{name, result} | {name, error}]; long results are cut (narrow the input then).',
    inputSchema: obj({ queries: { type: 'array', minItems: 1, maxItems: 8, items: nameInput } }, ['queries']), annotations: { readOnlyHint: true, openWorldHint: false } },
  { name: 'run_actions', title: 'Tap In: change data',
    description: 'Run 1–20 [action] commands in order; they apply IMMEDIATELY to the user\'s data and sync to their phone. A later action can use an earlier result via "$<index>.<path>" (0-based), e.g. workouts.create then items.add with workoutId "$0.id". Everything is validated first (nothing runs if any input is invalid); then it stops at the first failure (earlier actions stay applied). Result: {results, applied, failedAt?}.',
    inputSchema: obj({ actions: { type: 'array', minItems: 1, maxItems: 20, items: nameInput } }, ['actions']), annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false } },
];

export async function callTool(name: string, a: Record<string, unknown>, tz: string): Promise<ToolResult> {
  const err = (message: string): ToolResult => ({ text: cap({ error: message }), isError: true });
  try {
    switch (name) {
      case 'tap_in_guide':
        return { text: await guide(tz) };
      case 'describe_commands': {
        const names = (Array.isArray(a.names) ? a.names : []).slice(0, 10).map(String);
        if (!names.length) return err('Give names: ["entries.log", …]');
        return { text: cap(names.map((n) => {
          const c = findCommand(n);
          if (!c || !visible(c)) return { name: n, error: 'unknown command (see tap_in_guide for the list)' };
          return { name: c.name, kind: c.kind, description: c.description, input: schemaOf(c) };
        })) };
      }
      case 'run_query': {
        const queries = Array.isArray(a.queries) ? a.queries.slice(0, 8) : [];
        if (!queries.length) return err('Give queries: [{ name, input }] (1–8)');
        const share = Math.floor((MAX_RESULT * 2 - 200) / queries.length) - 40;
        const out = await Promise.all(queries.map((q) => runOne(q, share)));
        const text = cap(out, MAX_RESULT * 2).replace(/propose it with request_changes/g, 'use run_actions');
        return { text, isError: out.every((r) => !!(r as { error?: unknown }).error) || undefined };
      }
      case 'run_actions': {
        const v = await validateRequest({ summary: 'MCP', actions: a.actions });
        if ('error' in v) return err(v.error.replace('Nothing was shown to the user.', 'Nothing was changed.'));
        const { results, applied, outcomes, failedAt } = await applyActions(v.actions);
        return {
          text: cap({ results, applied: appliedSummary(applied), ...(failedAt !== undefined ? { failedAt, note: failNote(v.actions, failedAt, outcomes).replace('propose only the missing part', 'run only the missing part') } : {}) }, MAX_RESULT * 2),
          isError: failedAt !== undefined || undefined,
        };
      }
      default:
        return err(`Unknown tool "${name}"`);
    }
  } catch (e) {
    return err((e as Error).message || 'Tool failed');
  }
}
