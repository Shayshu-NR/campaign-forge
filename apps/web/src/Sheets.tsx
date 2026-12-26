import { useEffect, useState } from 'react';
import type { Data, Entity, Json } from '@campaign-forge/core';
import { api } from './api';
import { useAction } from './App';
import type { PanelProps } from './Campaign';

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

function Sheet({ entity, snap, base, onGone }: { entity: Entity; snap: PanelProps['snap']; base: string; onGone: () => void }) {
  const isGm = snap.role === 'gm';
  const canEdit = isGm || entity.ownerId === snap.me.id;
  const [name, setName] = useState(entity.name);
  const [kind, setKind] = useState(entity.kind);
  const [data, setData] = useState(toRows(entity.data));
  const [gmData, setGmData] = useState(toRows(entity.gmData));
  const [expr, setExpr] = useState('');
  const save = useAction();
  const rollAction = useAction();
  const [saved, setSaved] = useState(false);
  // Someone else (or a script) changed this sheet: show their version.
  useEffect(() => {
    setName(entity.name);
    setKind(entity.kind);
    setData(toRows(entity.data));
    setGmData(toRows(entity.gmData));
  }, [entity.updatedAt]);

  const url = `${base}/entities/${entity.id}`;
  const submit = () => save.run(() => api('PATCH', url, {
    name, kind, data: toPatch(data, entity.data), ...(isGm ? { gmData: toPatch(gmData, entity.gmData) } : {}),
  })).then((ok) => { setSaved(ok); if (ok) setTimeout(() => setSaved(false), 2000); });

  return (
    <form className="sheet stack" onSubmit={(e) => { e.preventDefault(); submit(); }}>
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
      <h3>Fields</h3>
      <p className="muted">Any fields your game needs. Number fields can be used in rolls as @name.</p>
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
  );
}

export function Sheets({ snap, base }: PanelProps) {
  const [selected, setSelected] = useState<string | null>(null);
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
        {groups.length === 0 && <p className="muted">No sheets yet. Characters, monsters, items, places and quests all live here.</p>}
        {groups.map(([k, list]) => (
          <div key={k}>
            <h3 className="group">{k}</h3>
            <ul className="pick">
              {list.map((e) => (
                <li key={e.id}>
                  <button aria-current={e.id === selected} onClick={() => setSelected(e.id)}>
                    {e.name}{e.visibility === 'gm' && <span className="tag">GM only</span>}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </aside>
      <main className="split-main">
        {entity ? <Sheet key={entity.id} entity={entity} snap={snap} base={base} onGone={() => setSelected(null)} /> : <p className="muted">Pick a sheet to open it.</p>}
      </main>
    </div>
  );
}
