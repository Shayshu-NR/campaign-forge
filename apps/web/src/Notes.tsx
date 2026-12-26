import { useEffect, useState, type ReactNode } from 'react';
import { backlinks, parseNotes, resolveLink, type Entity, type Inline } from '@campaign-forge/core';
import { useAction } from './App';

interface LinkContext { entities: Entity[]; campaignId: string; onMissing?: (name: string) => void }

function inline(parts: Inline[], ctx: LinkContext): ReactNode[] {
  return parts.map((p, i) => {
    switch (p.type) {
      case 'bold': return <strong key={i}>{p.text}</strong>;
      case 'italic': return <em key={i}>{p.text}</em>;
      case 'code': return <code key={i}>{p.text}</code>;
      case 'url': return <a key={i} href={p.href} target="_blank" rel="noreferrer noopener">{p.text}</a>;
      case 'wiki': {
        const target = resolveLink(ctx.entities, p.target);
        if (target) return <a key={i} className="wiki" href={`#/c/${ctx.campaignId}/sheets/${target.id}`}>{p.text}</a>;
        return ctx.onMissing
          ? <button key={i} type="button" className="wiki missing" title={`No sheet is called "${p.target}" yet. Select to make one.`} onClick={() => ctx.onMissing!(p.target)}>{p.text}</button>
          : <span key={i} className="wiki missing" title="There is no sheet with this name, or you cannot see it">{p.text}</span>;
      }
      default: return p.text;
    }
  });
}

/** Notes as formatted text. Built from plain data, never from HTML, so notes cannot carry markup or scripts. */
export function NotesView({ body, ...ctx }: { body: string } & LinkContext) {
  return (
    <div className="notes">
      {parseNotes(body).map((b, i) => {
        if (b.type === 'heading') return b.level === 1 ? <h3 key={i}>{inline(b.inline, ctx)}</h3> : <h4 key={i}>{inline(b.inline, ctx)}</h4>;
        if (b.type === 'list') {
          const items = b.items.map((item, j) => <li key={j}>{inline(item, ctx)}</li>);
          return b.ordered ? <ol key={i}>{items}</ol> : <ul key={i}>{items}</ul>;
        }
        if (b.type === 'quote') return <blockquote key={i}>{inline(b.inline, ctx)}</blockquote>;
        if (b.type === 'rule') return <hr key={i} />;
        return <p key={i}>{inline(b.inline, ctx)}</p>;
      })}
    </div>
  );
}

/** Notes that can be read, and edited by those allowed to. `onSave` stores the new text. */
export function Notes({ body, canEdit, onSave, empty, label = 'notes', ...ctx }: { body: string; canEdit: boolean; onSave: (body: string) => Promise<unknown>; empty: string; label?: string } & LinkContext) {
  const [draft, setDraft] = useState<string | null>(null);
  const { error, busy, run } = useAction();
  // If the text changes underneath while nobody is editing, there is nothing to reconcile.
  useEffect(() => setDraft(null), [ctx.campaignId]);
  if (draft !== null) {
    return (
      <div className="stack">
        <textarea className="notes-edit" rows={Math.min(24, Math.max(8, draft.split('\n').length + 2))} value={draft} onChange={(e) => setDraft(e.target.value)} aria-label={`Edit ${label}`} autoFocus />
        <p className="muted">Link to a sheet with [[its name]]. Also: # heading, **bold**, *italic*, `code`, - lists, &gt; quotes.</p>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="row">
          <button type="button" className="primary" disabled={busy} onClick={() => run(() => onSave(draft)).then((ok) => ok && setDraft(null))}>Save {label}</button>
          <button type="button" onClick={() => setDraft(null)}>Cancel</button>
        </div>
      </div>
    );
  }
  return (
    <div className="stack">
      {body.trim() ? <NotesView body={body} {...ctx} /> : <p className="muted">{empty}</p>}
      {canEdit && <div><button type="button" onClick={() => setDraft(body)}>{body.trim() ? `Edit ${label}` : `Write ${label}`}</button></div>}
    </div>
  );
}

/** The sheets whose notes link to this one. */
export function Backlinks({ entity, entities, campaignId }: { entity: Entity; entities: Entity[]; campaignId: string }) {
  const from = backlinks(entities, entity);
  if (!from.length) return null;
  return (
    <p className="backlinks">Mentioned in {from.map((e, i) => <span key={e.id}>{i > 0 && ', '}<a className="wiki" href={`#/c/${campaignId}/sheets/${e.id}`}>{e.name}</a></span>)}</p>
  );
}
