// Renders the assistant's light markdown (lib/agent/markdown.ts): text with **bold**, *italic*, `code`, and GFM tables.
import { Fragment } from 'react';
import { parseBlocks, parseInline, type Align } from '../lib/agent/markdown';

function InlineText({ text }: { text: string }) {
  return <>{parseInline(text).map((p, i) => (
    p.type === 'b' ? <b key={i}>{p.text}</b> : p.type === 'i' ? <em key={i}>{p.text}</em> : p.type === 'code' ? <code key={i} className="md-code">{p.text}</code> : <Fragment key={i}>{p.text}</Fragment>
  ))}</>;
}

const cellStyle = (a: Align) => (a ? { textAlign: a } : undefined);

/** `streaming`: the text is still arriving, so a table's unfinished rows are held back instead of shown as raw pipes. */
export function RichText({ text, streaming }: { text: string; streaming?: boolean }) {
  return <>{parseBlocks(text, streaming).map((b, i) => (b.type === 'text'
    ? <span key={i} className="md-text"><InlineText text={b.text} /></span>
    : (
      <div key={i} className="md-table-wrap" role="region" aria-label="Table" tabIndex={0}>
        <table className="md-table">
          <thead><tr>{b.head.map((h, j) => <th key={j} scope="col" style={cellStyle(b.align[j])}><InlineText text={h} /></th>)}</tr></thead>
          {b.rows.length > 0 && <tbody>{b.rows.map((r, k) => <tr key={k}>{r.map((c, j) => <td key={j} style={cellStyle(b.align[j])}><InlineText text={c} /></td>)}</tr>)}</tbody>}
        </table>
      </div>
    )))}</>;
}
