// The assistant's light markdown: text (line breaks kept, **bold**, *italic*, `code`) and GFM pipe tables.
// Pure (no React), so the streaming behaviour can be checked in Node.

export type Align = 'left' | 'center' | 'right' | null;
export type Block =
  | { type: 'text'; text: string }
  | { type: 'table'; head: string[]; align: Align[]; rows: string[][] };
export type Inline = { type: 'text' | 'b' | 'i' | 'code'; text: string };

const DELIM_CELL = /^\s*:?-+:?\s*$/;

/** "| a | b \| c |" → ["a", "b | c"]: outer pipes optional, \| is a literal pipe. */
export function splitRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells: string[] = [];
  let cur = '';
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\' && s[i + 1] === '|') { cur += '|'; i++; continue; }
    if (s[i] === '|') { cells.push(cur.trim()); cur = ''; continue; }
    cur += s[i];
  }
  cells.push(cur.trim());
  return cells;
}

const hasPipe = (line: string) => /(^|[^\\])\|/.test(line);
/** The |---|:--:| row under a table header. */
function delimiter(line: string): Align[] | null {
  if (!hasPipe(line) && !/^\s*:?-+:?\s*$/.test(line)) return null;
  const cells = splitRow(line);
  if (!cells.length || !cells.every((c) => DELIM_CELL.test(c))) return null;
  return cells.map((c) => {
    const l = c.startsWith(':'), r = c.endsWith(':');
    return l && r ? 'center' : r ? 'right' : l ? 'left' : null;
  });
}

/** Text → blocks. While `streaming`, table lines still arriving are held back (an unfinished row, or a header whose
 *  |---| row hasn't come yet), so raw pipes never flash before the table appears. */
export function parseBlocks(text: string, streaming = false): Block[] {
  let lines = text.split('\n');
  if (streaming) {
    // the last line is unfinished: hold it if it is (or may become) a table row or the |---| row
    const last = lines[lines.length - 1], prev = lines[lines.length - 2];
    if (hasPipe(last) || (prev !== undefined && hasPipe(prev) && /^[\s:|-]*$/.test(last))) lines = lines.slice(0, -1);
    // a finished line with pipes that isn't under a |---| row yet may be a header still waiting for it
    const i = lines.length - 1;
    if (i >= 0 && hasPipe(lines[i]) && !underDelimiter(lines, i)) lines = lines.slice(0, -1);
  }
  const blocks: Block[] = [];
  let buf: string[] = [];
  const flush = () => {
    const t = buf.join('\n').replace(/^\n+|\n+$/g, '');
    if (t) blocks.push({ type: 'text', text: t });
    buf = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const align = i + 1 < lines.length && hasPipe(lines[i]) ? delimiter(lines[i + 1]) : null;
    const head = align ? splitRow(lines[i]) : null;
    if (!align || !head || head.length !== align.length) { buf.push(lines[i]); continue; }
    flush();
    const n = head.length;
    const rows: string[][] = [];
    let j = i + 2;
    for (; j < lines.length && lines[j].trim() !== '' && hasPipe(lines[j]); j++) {
      const cells = splitRow(lines[j]).slice(0, n);
      while (cells.length < n) cells.push('');
      rows.push(cells);
    }
    blocks.push({ type: 'table', head, align, rows });
    i = j - 1;
  }
  flush();
  return blocks;
}

/** Is line i a table's |---| row or one of its body rows? (walks up the run of pipe lines) */
function underDelimiter(lines: string[], i: number): boolean {
  for (let k = i; k >= 1 && (hasPipe(lines[k]) || delimiter(lines[k])); k--) if (delimiter(lines[k]) && hasPipe(lines[k - 1])) return true;
  return false;
}

const INLINE = /\*\*[^*\n]+?\*\*|`[^`\n]+`|\*[^*\s](?:[^*\n]*[^*\s])?\*/g;
const WORD = /[\p{L}\p{N}]/u;
/** **bold**, *italic*, `code`; anything else is plain text. *italic* needs a non-word character (or nothing) on both
 *  outer sides, so arithmetic like "3*10 and 4*8" keeps its asterisks. */
export function parseInline(s: string): Inline[] {
  const out: Inline[] = [];
  let at = 0;
  const plain = (t: string) => { if (!t) return; const p = out[out.length - 1]; if (p?.type === 'text') p.text += t; else out.push({ type: 'text', text: t }); };
  for (const m of s.matchAll(INLINE)) {
    const tok = m[0], i = m.index;
    let node: Inline | null = null;
    if (tok.startsWith('**')) node = { type: 'b', text: tok.slice(2, -2) };
    else if (tok.startsWith('`')) node = { type: 'code', text: tok.slice(1, -1) };
    else if (!WORD.test(s[i - 1] ?? '') && !WORD.test(s[i + tok.length] ?? '')) node = { type: 'i', text: tok.slice(1, -1) };
    if (!node) continue; // left in place: becomes part of the surrounding plain text
    plain(s.slice(at, i)); out.push(node); at = i + tok.length;
  }
  plain(s.slice(at));
  return out;
}
