import { useEffect, useState } from 'react';
import type { Data, Entity, Json, Template, TemplateField } from '@campaign-forge/core';
import { api } from './api';
import { useAction } from './App';
import type { PanelProps } from './Campaign';
import { TemplateEditor } from './Templates';
import { Backlinks, Notes } from './Notes';

type Row = [key: string, value: string];
const toRows = (d: Data | undefined): Row[] => Object.entries(d ?? {}).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]);
/** "12" becomes a number and "true" a boolean, so dice expressions can use the field; anything else stays text. */
const parse = (s: string): Json => {
  try {
    const v = JSON.parse(s);
    return v === null ? s : v;
  } catch {
    return s;
  }
};
/** Builds a merge patch: every current field, plus null for each field that was removed. */
const toPatch = (rows: Row[], before: Data | undefined): Record<string, Json> => {
  const patch: Record<string, Json> = {};
  for (const k of Object.keys(before ?? {})) patch[k] = null;
  for (const [k, v] of rows) if (k.trim()) patch[k.trim()] = parse(v);
  return patch;
};

function Fields({ rows, onChange, readOnly }: { rows: Row[]; onChange: (r: Row[]) => void; readOnly: boolean }) {
  const set = (i: number, at: 0 | 1, v: string) => onChange(rows.map((r, j) => (j === i ? (at === 0 ? [v, r[1]] : [r[0], v]) : r)));
  return (
    <div className="fields">
      {rows.map((r, i) => (
        <div className="field" key={i}>
          <input value={r[0]} onChange={(e) => set(i, 0, e.target.value)} placeholder="field" aria-label="Field name" readOnly={readOnly} />
          <input value={r[1]} onChange={(e) => set(i, 1, e.target.value)} placeholder="value" aria-label={`Value of ${r[0] || 'field'}`} readOnly={readOnly} />
          {!readOnly && <button type="button" aria-label={`Remove ${r[0] || 'field'}`} onClick={() => onChange(rows.filter((_, j) => j !== i))}>×</button>}
        </div>
      ))}
      {!readOnly && <div><button type="button" onClick={() => onChange([...rows, ['', '']])}>Add field</button></div>}
    </div>
  );
}

type Values = Record<string, Json | undefined>;
const group = <T extends { group?: string }>(fields: T[]) => {
  const groups: [string, T[]][] = [];
  for (const f of fields) {
    const name = f.group ?? '';
    const last = groups[groups.length - 1];
    if (last && last[0] === name) last[1].push(f);
    else groups.push([name, [f]]);
  }
  return groups;
};

/** The template's fields as proper inputs. Formula fields show the server's value; dice fields are roll buttons. */
function TypedFields({ template, values, derived, onChange, onRoll, readOnly }: {
  template: Template; values: Values; derived: Data; onChange: (v: Values) => void; onRoll?: (f: TemplateField) => void; readOnly: boolean;
}) {
  const set = (key: string, v: Json | undefined) => onChange({ ...values, [key]: v });
  const input = (f: TemplateField) => {
    const v = values[f.key];
    if (f.type === 'formula') return <output title={`= ${f.formula}`}>{derived[f.key] === undefined ? '—' : String(derived[f.key])}</output>;
    if (f.type === 'dice') return <button type="button" disabled={!onRoll} title={f.formula} onClick={() => onRoll?.(f)}>Roll {f.formula}</button>;
    if (f.type === 'boolean') return <input type="checkbox" checked={v === true} disabled={readOnly} onChange={(e) => set(f.key, e.target.checked)} />;
    if (f.type === 'number') return <input type="number" step="any" value={typeof v === 'number' ? v : ''} readOnly={readOnly} onChange={(e) => set(f.key, e.target.value === '' ? undefined : Number(e.target.value))} />;
    if (f.type === 'select') return (
      <select value={typeof v === 'string' ? v : ''} disabled={readOnly} onChange={(e) => set(f.key, e.target.value || undefined)}>
        <option value="">Not set</option>
        {[...new Set([...(f.options ?? []), ...(typeof v === 'string' && v ? [v] : [])])].map((o) => <option key={o}>{o}</option>)}
      </select>
    );
    const textValue = v === undefined ? '' : typeof v === 'string' ? v : JSON.stringify(v);
    if (f.type === 'longtext') return <textarea rows={Math.min(14, Math.max(3, Math.ceil(textValue.length / 80)))} value={textValue} readOnly={readOnly} onChange={(e) => set(f.key, e.target.value || undefined)} />;
    return <input value={textValue} readOnly={readOnly} onChange={(e) => set(f.key, e.target.value || undefined)} />;
  };
  return (
    <>
      {group(template.fields).map(([name, fields], i) => (
        <fieldset className="typed" key={i}>
          {name && <legend>{name}</legend>}
          {fields.map((f) => (
            f.type === 'dice'
              ? <div key={f.key} className="typed-field type-dice"><span>{f.label}</span>{input(f)}</div>
              : <label key={f.key} className={`typed-field type-${f.type}`}><span>{f.label}</span>{input(f)}</label>
          ))}
        </fieldset>
      ))}
    </>
  );
}

export function Sheet({ entity, snap, base, onGone, onMissing }: { entity: Entity; snap: PanelProps['snap']; base: string; onGone: () => void; onMissing?: (name: string) => void }) {
  const isGm = snap.role === 'gm';
  const canEdit = isGm || entity.ownerId === snap.me.id;
  const [name, setName] = useState(entity.name);
  const [kind, setKind] = useState(entity.kind);
  const template = snap.templates.find((t) => t.kind === entity.kind);
  const typedKeys = new Set(template?.fields.map((f) => f.key));
  const extras = (d: Data): Data => Object.fromEntries(Object.entries(d).filter(([k]) => !typedKeys.has(k)));
  const typed = (d: Data): Values => Object.fromEntries(Object.entries(d).filter(([k]) => typedKeys.has(k)));
  const [values, setValues] = useState<Values>(typed(entity.data));
  const [data, setData] = useState(toRows(extras(entity.data)));
  const [gmData, setGmData] = useState(toRows(entity.gmData));
  const [expr, setExpr] = useState('');
  const save = useAction();
  const rollAction = useAction();
  const [saved, setSaved] = useState(false);
  // Someone else (or a script) changed this sheet: show their version.
  useEffect(() => {
    setName(entity.name);
    setKind(entity.kind);
    setValues(typed(entity.data));
    setData(toRows(extras(entity.data)));
    setGmData(toRows(entity.gmData));
  }, [entity.updatedAt, template?.updatedAt]);

  const url = `${base}/entities/${entity.id}`;
  const submit = () => save.run(() => api('PATCH', url, {
    name, kind,
    data: {
      ...toPatch(data, extras(entity.data)),
      // Typed fields: a cleared field is removed; formulas are the server's to fill in.
      ...Object.fromEntries((template?.fields ?? []).filter((f) => f.type !== 'formula' && f.type !== 'dice').map((f) => [f.key, values[f.key] ?? null])),
    },
    ...(isGm ? { gmData: toPatch(gmData, entity.gmData) } : {}),
  })).then((ok) => { setSaved(ok); if (ok) setTimeout(() => setSaved(false), 2000); });

  return (
    <div className="sheet stack">
    <form className="stack" onSubmit={(e) => { e.preventDefault(); submit(); }}>
      <div className="row">
        <label className="grow">Name<input value={name} onChange={(e) => setName(e.target.value)} readOnly={!canEdit} /></label>
        <label>Kind<input value={kind} onChange={(e) => setKind(e.target.value)} readOnly={!canEdit} list="kinds" /></label>
      </div>
      {isGm && (
        <div className="row">
          <label>Who can see it
            <select value={entity.visibility} onChange={(e) => save.run(() => api('PATCH', url, { visibility: e.target.value }))}>
              <option value="gm">Only game masters</option>
              <option value="party">Everyone in the campaign</option>
            </select>
          </label>
          <label>Owner
            <select value={entity.ownerId ?? ''} onChange={(e) => save.run(() => api('PATCH', url, { ownerId: e.target.value || null }))}>
              <option value="">Nobody</option>
              {snap.members.map((m) => <option key={m.userId} value={m.userId}>{m.username}</option>)}
            </select>
          </label>
        </div>
      )}
      {template && (
        <TypedFields template={template} values={values} derived={entity.data} onChange={setValues} readOnly={!canEdit}
          onRoll={snap.role === 'spectator' ? undefined : (f) => rollAction.run(() => api('POST', `${base}/roll`, { expr: f.formula, entityId: entity.id, label: `${entity.name}: ${f.label}` }))} />
      )}
      <h3>{template ? 'Other fields' : 'Fields'}</h3>
      <p className="muted">{template ? `Anything the "${template.name}" template does not cover.` : 'Any fields your game needs.'} Number fields can be used in rolls as @name.</p>
      <Fields rows={data} onChange={setData} readOnly={!canEdit} />
      {isGm && (
        <>
          <h3>Game master secrets</h3>
          <p className="muted">Never sent to players, even when the sheet itself is shared.</p>
          <Fields rows={gmData} onChange={setGmData} readOnly={false} />
        </>
      )}
      {save.error && <p className="error" role="alert">{save.error}</p>}
      {canEdit && (
        <div className="row">
          <button className="primary" disabled={save.busy}>Save sheet</button>
          {saved && <span className="ok" role="status">Saved</span>}
          <span className="spacer" />
          <button type="button" className="danger" onClick={() => confirm(`Delete "${entity.name}"?`) && save.run(() => api('DELETE', url)).then((ok) => ok && onGone())}>Delete sheet</button>
        </div>
      )}
      {snap.role !== 'spectator' && (
        <div className="row roll-from-sheet">
          <input className="grow" value={expr} onChange={(e) => setExpr(e.target.value)} placeholder="Roll with this sheet, e.g. 1d20+@str" aria-label="Dice expression" />
          <button type="button" onClick={() => rollAction.run(() => api('POST', `${base}/roll`, { expr, entityId: entity.id, label: entity.name }))}>Roll</button>
          {rollAction.error && <span className="error">{rollAction.error}</span>}
        </div>
      )}
    </form>
      <section className="stack">
        <h3>Notes</h3>
        <Notes body={entity.body} canEdit={canEdit} onSave={(body) => api('PATCH', url, { body })} entities={snap.entities} campaignId={snap.campaign.id} onMissing={onMissing}
          empty={canEdit ? 'Nothing written yet. Notes can link to other sheets with [[their name]].' : 'No notes.'} />
        <Backlinks entity={entity} entities={snap.entities} campaignId={snap.campaign.id} />
      </section>
    </div>
  );
}

export function Sheets({ snap, base, sub }: PanelProps) {
  const selected = sub ?? null;
  const setSelected = (id: string | null) => (location.hash = `#/c/${snap.campaign.id}/sheets${id ? `/${id}` : ''}`);
  const [editingTemplates, setEditingTemplates] = useState(false);
  const [name, setName] = useState('');
  const [kind, setKind] = useState('character');
  const { error, run } = useAction();
  const entity = snap.entities.find((e) => e.id === selected);
  const kinds = [...new Set(['character', 'npc', 'monster', 'item', 'location', 'quest', 'note', ...snap.entities.map((e) => e.kind)])];
  const groups = kinds.map((k) => [k, snap.entities.filter((e) => e.kind === k)] as const).filter(([, list]) => list.length);

  return (
    <div className="split">
      <datalist id="kinds">{kinds.map((k) => <option key={k} value={k} />)}</datalist>
      <aside className="split-list">
        {snap.role !== 'spectator' && (
          <form className="stack" onSubmit={(e) => { e.preventDefault(); run(async () => { setSelected((await api('POST', `${base}/entities`, { name, kind })).id); setName(''); }); }}>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="New sheet name" aria-label="New sheet name" />
            <div className="row">
              <input className="grow" value={kind} onChange={(e) => setKind(e.target.value)} list="kinds" aria-label="Kind" />
              <button>Add sheet</button>
            </div>
            {error && <p className="error" role="alert">{error}</p>}
          </form>
        )}
        {snap.role === 'gm' && (
          <button aria-pressed={editingTemplates} onClick={() => setEditingTemplates(!editingTemplates)}>
            {editingTemplates ? 'Back to sheets' : `Sheet templates (${snap.templates.length})`}
          </button>
        )}
        {groups.length === 0 && <p className="muted">No sheets yet. Characters, monsters, items, places and quests all live here.</p>}
        {groups.map(([k, list]) => (
          <div key={k}>
            <h3 className="group">{k}</h3>
            <ul className="pick">
              {list.map((e) => (
                <li key={e.id}>
                  <button aria-current={e.id === selected && !editingTemplates} onClick={() => { setSelected(e.id); setEditingTemplates(false); }}>
                    {e.name}{e.visibility === 'gm' && <span className="tag">GM only</span>}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </aside>
      <main className="split-main">
        {editingTemplates ? <TemplateEditor snap={snap} base={base} kinds={kinds} /> : entity ? <Sheet key={entity.id} entity={entity} snap={snap} base={base} onGone={() => setSelected(null)}
          onMissing={snap.role === 'spectator' ? undefined : (linked) => run(async () => setSelected((await api('POST', `${base}/entities`, { name: linked, kind: 'note' })).id))} /> : <p className="muted">Pick a sheet to open it, or add one from the compendium.</p>}
      </main>
    </div>
  );
}
