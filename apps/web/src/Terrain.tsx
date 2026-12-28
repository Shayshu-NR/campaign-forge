import { useEffect, useState } from 'react';
import { ACTIONS, MAX_ACTIONS, TRIGGERS, type ActionKind, type Area, type AreaAction, type Tile, type Trigger } from '@campaign-forge/core';
import { api, uploadImage } from './api';
import { useAction } from './App';
import type { PanelProps } from './Campaign';

type Snap = PanelProps['snap'];
const byName = <T extends { name: string }>(list: T[]) => [...list].sort((a, b) => a.name.localeCompare(b.name));

// ---- areas ---------------------------------------------------------------------------------

const NEW_ACTION: AreaAction = { on: 'enter', do: 'message', value: '', once: false, done: false };

/** What an action needs filled in: a name picked from the campaign, or free text. */
function ActionValue({ action, snap, onChange }: { action: AreaAction; snap: Snap; onChange: (value: string) => void }) {
  const kind = action.do;
  const hint = ACTIONS[kind].value;
  if (!hint) return <span className="grow" />;
  const names = kind === 'music' ? snap.tracks.filter((t) => t.kind === 'music').map((t) => t.name)
    : kind === 'sound' ? snap.tracks.filter((t) => t.kind === 'effect').map((t) => t.name)
    : kind === 'animation' ? snap.animations.map((a) => a.name)
    : kind === 'tile' ? snap.tiles.map((t) => t.name) : null;
  if (!names) return <input className="grow" value={action.value} maxLength={500} onChange={(e) => onChange(e.target.value)} placeholder={hint} aria-label={hint} />;
  const options = [...new Set([...names, ...(action.value ? [action.value] : [])])].sort((a, b) => a.localeCompare(b));
  return (
    <select className="grow" value={action.value} onChange={(e) => onChange(e.target.value)} aria-label={hint}>
      <option value="">{kind === 'tile' ? 'No tile (clear them)' : 'Choose…'}</option>
      {options.map((n) => <option key={n}>{n}</option>)}
    </select>
  );
}

/** Everything about one area except where it is, which is painted on the map. */
export function AreaEditor({ area, snap, base, mapId, onGone }: { area: Area; snap: Snap; base: string; mapId: string; onGone: () => void }) {
  const [draft, setDraft] = useState(area);
  const { error, busy, run } = useAction();
  const [saved, setSaved] = useState(false);
  // The cells are changed on the map, and once-only actions are marked done by the server: take those as they come.
  useEffect(() => setDraft((d) => ({ ...d, cells: area.cells, actions: d.actions.map((a, i) => ({ ...a, done: area.actions[i]?.done ?? false })) })), [area.cells, JSON.stringify(area.actions.map((a) => a.done))]);
  const url = `${base}/maps/${mapId}/areas/${area.id}`;
  const set = (patch: Partial<Area>) => setDraft({ ...draft, ...patch });
  const setAction = (i: number, patch: Partial<AreaAction>) => set({ actions: draft.actions.map((a, j) => (j === i ? { ...a, ...patch } : a)) });
  const { cells: _cells, id: _id, ...fields } = draft;
  const { cells: _c, id: _i, ...was } = area;
  const dirty = JSON.stringify(fields) !== JSON.stringify(was);

  return (
    <form className="area-editor stack grow" onSubmit={(e) => { e.preventDefault(); run(() => api('PATCH', url, fields)).then((ok) => { setSaved(ok); if (ok) setTimeout(() => setSaved(false), 2000); }); }}>
      <div className="row">
        <label className="grow">Area name<input value={draft.name} maxLength={60} required onChange={(e) => set({ name: e.target.value })} /></label>
        <label>Colour<input type="color" value={draft.color} onChange={(e) => set({ color: e.target.value })} /></label>
        <label>Set off by
          <select value={draft.trips} onChange={(e) => set({ trips: e.target.value as Area['trips'] })}>
            <option value="party">Players' tokens</option>
            <option value="anyone">Any token</option>
          </select>
        </label>
      </div>
      <div className="row">
        <label className="check"><input type="checkbox" checked={draft.shown} onChange={(e) => set({ shown: e.target.checked })} />Players see it on the map</label>
        <label className="check"><input type="checkbox" checked={draft.clickable} onChange={(e) => set({ clickable: e.target.checked })} />Can be clicked</label>
        {draft.clickable && (
          <label className="inline">within
            <input type="number" min="0" max="200" step="1" value={draft.reach} onChange={(e) => set({ reach: Math.max(0, Math.round(Number(e.target.value))) })} aria-label="Reach in cells" />
            cells (0 is anywhere)
          </label>
        )}
        <span className="muted">{area.cells.length} {area.cells.length === 1 ? 'cell' : 'cells'}</span>
      </div>
      {draft.clickable && !draft.shown && <p className="muted">Players cannot click an area they cannot see. Only you can set this one off.</p>}
      <ol className="steps">
        {draft.actions.map((a, i) => (
          <li key={i} className="row action">
            <select value={a.on} onChange={(e) => setAction(i, { on: e.target.value as Trigger })} aria-label={`Action ${i + 1}: when`}>
              {(Object.keys(TRIGGERS) as Trigger[]).map((t) => <option key={t} value={t}>When {TRIGGERS[t].toLowerCase()}</option>)}
            </select>
            <select value={a.do} onChange={(e) => setAction(i, { do: e.target.value as ActionKind, value: '' })} aria-label={`Action ${i + 1}: what happens`}>
              {(Object.keys(ACTIONS) as ActionKind[]).map((k) => <option key={k} value={k}>{ACTIONS[k].label}</option>)}
            </select>
            <ActionValue action={a} snap={snap} onChange={(value) => setAction(i, { value })} />
            <label className="check"><input type="checkbox" checked={a.once} onChange={(e) => setAction(i, { once: e.target.checked })} />Once{a.done ? ' (done)' : ''}</label>
            <button type="button" onClick={() => set({ actions: draft.actions.filter((_, j) => j !== i) })} aria-label={`Remove action ${i + 1}`}>Remove</button>
          </li>
        ))}
      </ol>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="row">
        <button className="primary" disabled={busy || !dirty}>Save area</button>
        <button type="button" disabled={draft.actions.length >= MAX_ACTIONS} onClick={() => set({ actions: [...draft.actions, NEW_ACTION] })}>Add an action</button>
        <button type="button" disabled={busy || dirty} title={dirty ? 'Save the area first' : 'Runs its click actions, as if someone had clicked it'} onClick={() => run(() => api('POST', `${url}/click`))}>Click it now</button>
        {area.actions.some((a) => a.done) && <button type="button" disabled={busy} onClick={() => run(() => api('POST', `${url}/reset`))}>Reset once-only actions</button>}
        {saved && <span className="ok" role="status">Saved</span>}
        {dirty && !saved && <span className="muted">Not saved yet</span>}
        <span className="spacer" />
        <button type="button" className="danger" disabled={busy} onClick={() => confirm(`Delete the area "${area.name}"?`) && run(() => api('DELETE', url)).then((ok) => ok && onGone())}>Delete area</button>
      </div>
      <p className="muted">
        Scripts hear about this area too: <code>{`area('${area.name.replace(/'/g, "\\'")}', { enter(e) { … }, leave(e) { … }, click(e) { … } })`}</code>
      </p>
    </form>
  );
}

// ---- tiles ---------------------------------------------------------------------------------

function TileEditor({ tile, base }: { tile: Tile; base: string }) {
  const [name, setName] = useState(tile.name);
  const [color, setColor] = useState(tile.color);
  const [blocksSight, setBlocksSight] = useState(tile.blocksSight);
  const [blocksMove, setBlocksMove] = useState(tile.blocksMove);
  const { error, busy, run } = useAction();
  const url = `${base}/tiles/${tile.id}`;
  const dirty = name !== tile.name || color !== tile.color || blocksSight !== tile.blocksSight || blocksMove !== tile.blocksMove;
  return (
    <li className="tile-row">
      <form className="row" onSubmit={(e) => { e.preventDefault(); run(() => api('PATCH', url, { name, color, blocksSight, blocksMove })); }}>
        <span className="tile-swatch" style={{ background: tile.imageUrl ? `center / cover url(${tile.imageUrl})` : color }} aria-hidden="true" />
        <label className="grow">Name<input value={name} maxLength={60} required onChange={(e) => setName(e.target.value)} /></label>
        <label>Colour<input type="color" value={color} onChange={(e) => setColor(e.target.value)} /></label>
        <label className="check"><input type="checkbox" checked={blocksSight} onChange={(e) => setBlocksSight(e.target.checked)} />Blocks sight</label>
        <label className="check"><input type="checkbox" checked={blocksMove} onChange={(e) => setBlocksMove(e.target.checked)} />Blocks movement</label>
        <label className="file-button">{tile.imageUrl ? 'Change picture' : 'Add picture'}
          <input type="file" accept="image/*" disabled={busy} aria-label={`Picture for ${tile.name}`}
            onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ''; if (file) run(async () => api('PATCH', url, { assetId: (await uploadImage(base, file)).split('/').pop() })); }} />
        </label>
        {tile.imageUrl && <button type="button" disabled={busy} onClick={() => run(() => api('PATCH', url, { assetId: null }))}>Remove picture</button>}
        <button className="primary" disabled={busy || !dirty}>Save</button>
        <button type="button" className="danger" disabled={busy} onClick={() => confirm(`Delete the tile "${tile.name}"? It is cleared from every map.`) && run(() => api('DELETE', url))}>Delete</button>
      </form>
      {error && <p className="error" role="alert">{error}</p>}
    </li>
  );
}

/** The campaign's tile set. Game masters only. */
export function TileSettings({ snap, base }: PanelProps) {
  const { error, busy, run } = useAction();
  const add = () => run(() => {
    const taken = new Set(snap.tiles.map((t) => t.name.toLowerCase()));
    let name = 'New tile';
    for (let n = 2; taken.has(name.toLowerCase()); n++) name = `New tile ${n}`;
    return api('POST', `${base}/tiles`, { name });
  });
  return (
    <section>
      <h2>Map tiles</h2>
      <p className="muted">
        Tiles are what you build maps from: walls, doors, water, anything. Each has a colour or a picture, and can block sight, movement,
        or both. Paint them with the Tiles tool on the map. An area or a script can swap them during play, which is how a door opens.
      </p>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="row">
        <button type="button" disabled={busy} onClick={add}>Add a tile</button>
        <button type="button" disabled={busy} onClick={() => run(() => api('POST', `${base}/tiles/starter`))}>Add the starter set</button>
      </div>
      <ul className="tracks">{byName(snap.tiles).map((t) => <TileEditor key={`${t.id}:${t.name}:${t.color}:${t.blocksSight}:${t.blocksMove}`} tile={t} base={base} />)}</ul>
    </section>
  );
}
