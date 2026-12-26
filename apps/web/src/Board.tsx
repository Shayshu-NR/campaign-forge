import { useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { cellKey, type Token } from '@campaign-forge/core';
import { api } from './api';
import { useAction } from './App';
import type { PanelProps } from './Campaign';

type Tool = 'move' | 'reveal' | 'hide' | 'wall' | 'unwall';
const TOOLS: { id: Tool; label: string; hint: string }[] = [
  { id: 'move', label: 'Move', hint: 'Drag tokens' },
  { id: 'reveal', label: 'Reveal', hint: 'Drag to clear fog' },
  { id: 'hide', label: 'Fog', hint: 'Drag to cover cells in fog' },
  { id: 'wall', label: 'Wall', hint: 'Drag to draw walls' },
  { id: 'unwall', label: 'Erase wall', hint: 'Drag to remove walls' },
];
const COLORS = ['#e4572e', '#f3a712', '#5aa9a3', '#7d8cc4', '#c06c84', '#8fb339'];

const cellsPath = (keys: Iterable<string>) => {
  let d = '';
  for (const k of keys) {
    const [x, y] = k.split(',');
    d += `M${x} ${y}h1v1h-1z`;
  }
  return d;
};

export function Board({ snap, base }: PanelProps) {
  const isGm = snap.role === 'gm';
  const [viewId, setViewId] = useState<string | null>(null);
  const map = snap.maps.find((m) => m.id === (isGm ? viewId ?? snap.campaign.activeMapId : snap.campaign.activeMapId)) ?? (isGm ? snap.maps[0] : undefined);
  const [tool, setTool] = useState<Tool>('move');
  const [zoom, setZoom] = useState(40);
  const [selected, setSelected] = useState<string | null>(null);
  const [drag, setDrag] = useState<{ id: string; x: number; y: number; moved: boolean } | null>(null);
  const [paint, setPaint] = useState<Set<string> | null>(null);
  const svg = useRef<SVGSVGElement>(null);
  const { error, run } = useAction();

  const tokens = useMemo(() => snap.tokens.filter((t) => t.mapId === map?.id), [snap.tokens, map?.id]);
  // Once the server confirms a move the token state changes, and the local drag position is dropped.
  useEffect(() => {
    setDrag((d) => (d && !d.moved ? d : null));
  }, [snap.tokens]);

  if (!map) return <section className="board-empty">{isGm ? <NewMap base={base} first /> : <p>The game master has not put a map on the table yet.</p>}</section>;

  const owns = (t: Token) => isGm || (!!t.entityId && snap.entities.find((e) => e.id === t.entityId)?.ownerId === snap.me.id);
  const cellAt = (e: PointerEvent) => {
    const r = svg.current!.getBoundingClientRect();
    return {
      x: Math.min(map.cols - 1, Math.max(0, Math.floor(((e.clientX - r.left) / r.width) * map.cols))),
      y: Math.min(map.rows - 1, Math.max(0, Math.floor(((e.clientY - r.top) / r.height) * map.rows))),
    };
  };

  const onDown = (e: PointerEvent) => {
    if (tool === 'move' || !isGm) return setSelected(null);
    svg.current!.setPointerCapture(e.pointerId);
    const c = cellAt(e);
    setPaint(new Set([cellKey(c.x, c.y)]));
  };
  const onMove = (e: PointerEvent) => {
    const c = cellAt(e);
    if (paint) {
      const k = cellKey(c.x, c.y);
      if (!paint.has(k)) setPaint(new Set(paint).add(k));
    } else if (drag && (drag.x !== c.x || drag.y !== c.y)) setDrag({ ...drag, ...c, moved: true });
  };
  const onUp = () => {
    if (paint) {
      const cells = [...paint];
      setPaint(null);
      run(() => api('POST', `${base}/maps/${map.id}/cells`, {
        layer: tool === 'reveal' || tool === 'hide' ? 'revealed' : 'walls', cells, on: tool === 'reveal' || tool === 'wall',
      }));
    } else if (drag) {
      if (!drag.moved) setDrag(null);
      else run(() => api('PATCH', `${base}/tokens/${drag.id}`, { x: drag.x, y: drag.y })).then((ok) => !ok && setDrag(null));
    }
  };

  const revealed = new Set(map.revealed);
  const fog: string[] = [];
  if (map.fogEnabled) for (let y = 0; y < map.rows; y++) for (let x = 0; x < map.cols; x++) if (!revealed.has(cellKey(x, y))) fog.push(cellKey(x, y));
  const sel = tokens.find((t) => t.id === selected);

  return (
    <section className="board-area">
      <div className="board-bar">
        {isGm ? (
          <select value={map.id} onChange={(e) => setViewId(e.target.value)} aria-label="Map">
            {snap.maps.map((m) => <option key={m.id} value={m.id}>{m.name}{m.id === snap.campaign.activeMapId ? ' (on the table)' : ''}</option>)}
          </select>
        ) : <strong>{map.name}</strong>}
        {isGm && map.id !== snap.campaign.activeMapId && (
          <button className="primary" onClick={() => run(() => api('PATCH', base, { activeMapId: map.id }))}>Show this map to players</button>
        )}
        {isGm && (
          <div className="tools" role="toolbar" aria-label="Map tools">
            {TOOLS.map((t) => <button key={t.id} title={t.hint} aria-pressed={tool === t.id} onClick={() => setTool(t.id)}>{t.label}</button>)}
          </div>
        )}
        {isGm && (
          <label className="check"><input type="checkbox" checked={map.fogEnabled}
            onChange={(e) => run(() => api('PATCH', `${base}/maps/${map.id}`, { fogEnabled: e.target.checked }))} />Fog of war</label>
        )}
        <span className="spacer" />
        <button onClick={() => setZoom(Math.max(16, zoom - 8))} aria-label="Zoom out">−</button>
        <button onClick={() => setZoom(Math.min(96, zoom + 8))} aria-label="Zoom in">+</button>
      </div>
      {error && <p className="error board-error" role="alert">{error}</p>}
      <div className="board-scroll">
        <svg ref={svg} className={`board tool-${tool}`} viewBox={`0 0 ${map.cols} ${map.rows}`} width={map.cols * zoom} height={map.rows * zoom}
          onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerLeave={() => paint && onUp()}>
          <defs>
            <pattern id="grid" width="1" height="1" patternUnits="userSpaceOnUse">
              <path d="M1 0H0V1" className="grid-line" />
            </pattern>
            <pattern id="hatch" width="0.25" height="0.25" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
              <rect width="0.25" height="0.25" className="hatch-bg" /><path d="M0 0V0.25" className="hatch-line" />
            </pattern>
          </defs>
          <rect width={map.cols} height={map.rows} className="board-bg" />
          {map.backgroundUrl && <image href={map.backgroundUrl} width={map.cols} height={map.rows} preserveAspectRatio="none" />}
          <rect width={map.cols} height={map.rows} fill="url(#grid)" />
          <path d={cellsPath(map.walls)} className="walls" />
          {tokens.map((t) => {
            const pos = drag?.id === t.id ? drag : t;
            const r = t.size / 2;
            return (
              <g key={t.id} transform={`translate(${pos.x + r} ${pos.y + r})`}
                className={`token ${t.hidden ? 'hidden' : ''} ${selected === t.id ? 'selected' : ''} ${owns(t) && tool === 'move' ? 'mine' : ''}`}
                onPointerDown={(e) => {
                  if (tool !== 'move') return;
                  e.stopPropagation();
                  setSelected(t.id);
                  if (owns(t)) {
                    svg.current!.setPointerCapture(e.pointerId);
                    setDrag({ id: t.id, x: t.x, y: t.y, moved: false });
                  }
                }}>
                <circle r={r * 0.82} fill={t.color} />
                <text className="token-initial" dy="0.35em" fontSize={r * 0.8}>{t.label.slice(0, 2)}</text>
                <text className="token-name" y={r + 0.32} fontSize="0.3">{t.label}</text>
              </g>
            );
          })}
          {/* Players get solid fog; the GM sees through it to keep working underneath. */}
          <path d={cellsPath(fog)} className={isGm ? 'fog gm' : 'fog'} />
          {paint && <path d={cellsPath(paint)} className="paint" />}
        </svg>
      </div>
      {isGm && (
        <div className="board-foot">
          {sel ? <TokenEditor key={sel.id} token={sel} base={base} entities={snap.entities} onDone={() => setSelected(null)} />
            : <NewToken base={base} mapId={map.id} entities={snap.entities} count={tokens.length} cols={map.cols} />}
          <details className="map-admin">
            <summary>Maps</summary>
            <NewMap base={base} parentId={map.id} />
            <button className="danger" onClick={() => confirm(`Delete the map "${map.name}" and its tokens?`) && run(() => api('DELETE', `${base}/maps/${map.id}`)).then(() => setViewId(null))}>
              Delete this map
            </button>
          </details>
        </div>
      )}
    </section>
  );
}

function NewToken({ base, mapId, entities, count, cols }: { base: string; mapId: string; entities: PanelProps['snap']['entities']; count: number; cols: number }) {
  const [label, setLabel] = useState('');
  const [entityId, setEntityId] = useState('');
  const { error, run } = useAction();
  return (
    <form className="row" onSubmit={(e) => {
      e.preventDefault();
      const name = label || entities.find((x) => x.id === entityId)?.name || '';
      // Clear straight away so typing the next name is not wiped when the request returns.
      setLabel('');
      run(() => api('POST', `${base}/tokens`, { mapId, label: name, entityId: entityId || null, x: count % cols, y: 0, color: COLORS[count % COLORS.length] }))
        .then((ok) => !ok && setLabel(label));
    }}>
      <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Token name" aria-label="Token name" />
      <select value={entityId} onChange={(e) => setEntityId(e.target.value)} aria-label="Linked sheet">
        <option value="">No sheet</option>
        {entities.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
      </select>
      <button>Add token</button>
      {error && <span className="error">{error}</span>}
    </form>
  );
}

function TokenEditor({ token, base, entities, onDone }: { token: Token; base: string; entities: PanelProps['snap']['entities']; onDone: () => void }) {
  const { error, run } = useAction();
  const patch = (p: Partial<Token>) => run(() => api('PATCH', `${base}/tokens/${token.id}`, p));
  return (
    <div className="row">
      <input defaultValue={token.label} aria-label="Token name" onBlur={(e) => e.target.value !== token.label && patch({ label: e.target.value })} />
      <select value={token.entityId ?? ''} onChange={(e) => patch({ entityId: e.target.value || null })} aria-label="Linked sheet">
        <option value="">No sheet</option>
        {entities.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
      </select>
      <select value={token.size} onChange={(e) => patch({ size: Number(e.target.value) })} aria-label="Size in cells">
        {[1, 2, 3, 4].map((n) => <option key={n} value={n}>{n}×{n}</option>)}
      </select>
      <input type="color" value={token.color} onChange={(e) => patch({ color: e.target.value })} aria-label="Colour" />
      <label className="check"><input type="checkbox" checked={token.hidden} onChange={(e) => patch({ hidden: e.target.checked })} />Hidden from players</label>
      <button className="danger" onClick={() => run(() => api('DELETE', `${base}/tokens/${token.id}`)).then(onDone)}>Delete token</button>
      {error && <span className="error">{error}</span>}
    </div>
  );
}

function NewMap({ base, parentId, first }: { base: string; parentId?: string; first?: boolean }) {
  const [name, setName] = useState('');
  const [cols, setCols] = useState(24);
  const [rows, setRows] = useState(16);
  const [backgroundUrl, setBackgroundUrl] = useState('');
  const [nested, setNested] = useState(false);
  const { error, run } = useAction();
  return (
    <form className="stack new-map" onSubmit={(e) => {
      e.preventDefault();
      run(() => api('POST', `${base}/maps`, { name, cols, rows, backgroundUrl: backgroundUrl || null, parentId: nested ? parentId : null })).then((ok) => ok && setName(''));
    }}>
      {first && <><h2>Put a map on the table</h2><p className="muted">A map is a grid. Add a background image if you have one, or draw walls on the blank grid.</p></>}
      <label>Map name<input value={name} onChange={(e) => setName(e.target.value)} placeholder="Goblin cave" /></label>
      <div className="row">
        <label>Columns<input type="number" min={1} max={200} value={cols} onChange={(e) => setCols(Number(e.target.value))} /></label>
        <label>Rows<input type="number" min={1} max={200} value={rows} onChange={(e) => setRows(Number(e.target.value))} /></label>
      </div>
      <label>Background image address (optional)<input value={backgroundUrl} onChange={(e) => setBackgroundUrl(e.target.value)} placeholder="https://…" /></label>
      {parentId && <label className="check"><input type="checkbox" checked={nested} onChange={(e) => setNested(e.target.checked)} />Nest inside the current map</label>}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="row"><button className={first ? 'primary' : ''}>Create map</button></div>
    </form>
  );
}
