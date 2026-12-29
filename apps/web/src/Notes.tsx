import { useEffect, useState, type ReactNode } from 'react';
import { api, uploadImage } from './api';
import { encounterDifficulty, monsterXp, backlinks, parseNotes, resolveLink, tableDie, type Encounter, type Entity, type Inline } from '@campaign-forge/core';
import { useAction } from './App';

interface LinkContext { entities: Entity[]; campaignId: string; onMissing?: (name: string) => void; canRun?: boolean; sheetId?: string; canRoll?: boolean }

/** A button over a table whose first column is headed by a die: rolls it and writes the row it lands on to the log. */
function TableRoll({ die, index, ...ctx }: { die: string; index: number } & LinkContext) {
  const [said, setSaid] = useState('');
  const { run, busy, error } = useAction();
  const roll = () => run(async () => {
    const got = await api<{ total: number; text: string }>('POST', `/campaigns/${ctx.campaignId}/entities/${ctx.sheetId}/tables/${index}/roll`);
    setSaid(`${got.total}${got.text ? `: ${got.text}` : ''}`);
  });
  return (
    <p className="table-roll">
      <button type="button" onClick={roll} disabled={busy}>Roll {die.replace(/^1d/, 'd')}</button>
      {said && <span role="status">{said}</span>}
      {error && <span className="error" role="alert">{error}</span>}
    </p>
  );
}

/** The monsters of a fight, as listed in a page, with a button that brings them onto the map. */
function EncounterCard({ found, ...ctx }: { found: Encounter } & LinkContext) {
  const [said, setSaid] = useState('');
  const { run, busy, error } = useAction();
  const start = () => run(async () => {
    const done = await api<{ created: unknown[]; missing: string[] }>('POST', `/campaigns/${ctx.campaignId}/encounter`, found);
    setSaid(`${done.created.length} on the map and in the initiative order.${done.missing.length ? ` No sheet called ${done.missing.join(', ')}.` : ''} Open Table to run the fight.`);
  });
  // How hard it looks, when the sheets say what the monsters are worth and what level the characters are.
  const worth = found.monsters.map((m) => ({ count: m.count, xp: monsterXp(resolveLink(ctx.entities, m.name)?.data) }));
  const levels = ctx.entities.filter((e) => e.kind === 'character' && e.ownerId && typeof e.data.level === 'number' && e.data.level > 0).map((e) => e.data.level as number);
  const rated = ctx.canRun && worth.length > 0 && worth.every((w) => w.xp !== null) ? encounterDifficulty(worth as { xp: number; count: number }[], levels) : null;
  return (
    <div className="encounter">
      <ul>
        {found.monsters.map((m, i) => {
          const sheet = resolveLink(ctx.entities, m.name);
          return <li key={i}><span className="count">{m.count} ×</span> {sheet ? <a className="wiki" href={`#/c/${ctx.campaignId}/sheets/${sheet.id}`}>{m.name}</a> : <span className="wiki missing" title="There is no sheet with this name">{m.name}</span>}</li>;
        })}
      </ul>
      {rated && (
        <p className="muted" title={`2014 guidelines: easy ${rated.thresholds2014.easy}, medium ${rated.thresholds2014.medium}, hard ${rated.thresholds2014.hard}, deadly ${rated.thresholds2014.deadly}, against ${rated.adjusted} after adjusting for numbers. 2024 guidelines: low ${rated.budget2024.low}, moderate ${rated.budget2024.moderate}, high ${rated.budget2024.high}, against ${rated.xp}.`}>
          {rated.xp.toLocaleString()} experience against {levels.length === 1 ? 'one character' : `${levels.length} characters`} of level {[...new Set(levels)].sort((a, b) => a - b).join(', ')}:{' '}
          <strong>{rated.rating2014}</strong> by the 2014 guidelines, <strong>{rated.rating2024}</strong> by the 2024 ones.
        </p>
      )}
      {ctx.canRun && <button type="button" onClick={start} disabled={busy || !found.monsters.length}>Bring them onto the map</button>}
      {error && <p className="error" role="alert">{error}</p>}
      {said && <p className="muted" role="status">{said}</p>}
    </div>
  );
}

function inline(parts: Inline[], ctx: LinkContext): ReactNode[] {
  return parts.map((p, i) => {
    switch (p.type) {
      case 'bold': return <strong key={i}>{p.text}</strong>;
      case 'strong-italic': return <strong key={i}><em>{p.text}</em></strong>;
      case 'italic': return <em key={i}>{p.text}</em>;
      case 'code': return <code key={i}>{p.text}</code>;
      case 'image': return <a key={i} className="note-picture" href={p.src} target="_blank" rel="noreferrer noopener" title="Open the picture at full size"><img src={p.src} alt={p.alt} loading="lazy" /></a>;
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
  // Counts the tables that can be rolled on, in order, as the server does.
  let rollable = 0;
  return (
    <div className="notes">
      {parseNotes(body).map((b, i) => {
        const die = b.type === 'table' && ctx.sheetId && ctx.canRoll ? tableDie(b.head) : null;
        // Notes sit inside a page that already has its own headings, so theirs start two levels down.
        if (b.type === 'heading') return b.level === 1 ? <h3 key={i}>{inline(b.inline, ctx)}</h3> : b.level <= 3 ? <h4 key={i}>{inline(b.inline, ctx)}</h4> : <h5 key={i}>{inline(b.inline, ctx)}</h5>;
        if (b.type === 'table') return (
          <div key={i} className="table-scroll">
            {die && <TableRoll die={die} index={rollable++} {...ctx} />}
            <table>
              <thead><tr>{b.head.map((c, j) => <th key={j} scope="col">{inline(c, ctx)}</th>)}</tr></thead>
              <tbody>{b.rows.map((row, j) => <tr key={j}>{row.map((c, k) => <td key={k}>{inline(c, ctx)}</td>)}</tr>)}</tbody>
            </table>
          </div>
        );
        if (b.type === 'list') {
          const items = b.items.map((item, j) => <li key={j}>{inline(item, ctx)}</li>);
          return b.ordered ? <ol key={i}>{items}</ol> : <ul key={i}>{items}</ul>;
        }
        if (b.type === 'quote') return <blockquote key={i}>{inline(b.inline, ctx)}</blockquote>;
        if (b.type === 'rule') return <hr key={i} />;
        if (b.type === 'code') return <pre key={i}><code>{b.text}</code></pre>;
        if (b.type === 'encounter') return <EncounterCard key={i} found={{ monsters: b.monsters, at: b.at }} {...ctx} />;
        return <p key={i}>{inline(b.inline, ctx)}</p>;
      })}
    </div>
  );
}

/** True for text worth laying out as a document: several lines, or long enough to be prose. */
export const isProse = (v: unknown): v is string => typeof v === 'string' && (v.includes('\n') || v.length > 120);

/**
 * A long text field: read as formatted text, and switched to a plain box to change it. The text
 * itself is Markdown either way.
 */
export function LongText({ label, value, onChange, readOnly, ...ctx }: { label: string; value: string; onChange: (v: string) => void; readOnly: boolean } & LinkContext) {
  const [editing, setEditing] = useState(false);
  if (editing && !readOnly) return (
    <div className="long-text">
      <label>{label}
        <textarea rows={Math.min(18, Math.max(4, Math.ceil(value.length / 80)))} value={value} autoFocus onChange={(e) => onChange(e.target.value)} />
      </label>
      <div className="row"><button type="button" onClick={() => setEditing(false)}>Show formatted</button><span className="muted">Markdown: # headings, **bold**, lists, and tables with | bars.</span></div>
    </div>
  );
  return (
    <div className="long-text">
      <div className="row long-text-head"><span className="field-label">{label}</span>{!readOnly && <button type="button" onClick={() => setEditing(true)}>{value ? `Edit ${label.toLowerCase()}` : `Write ${label.toLowerCase()}`}</button>}</div>
      {value ? <NotesView body={value} {...ctx} /> : <p className="muted">Nothing written.</p>}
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
        <div className="row">
          <label className="file-button">Add a picture<input type="file" accept="image/png,image/jpeg,image/gif,image/webp"
            onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) run(async () => { const url = await uploadImage(`/campaigns/${ctx.campaignId}`, f); setDraft((d) => `${(d ?? '').replace(/\s*$/, '')}\n\n![${f.name.replace(/\.[^.]+$/, '').replace(/[\[\]]/g, '')}](${url})\n`); }); }} /></label>
          <span className="muted">Pictures are uploaded to this campaign, up to 8 MB each.</span>
        </div>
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
