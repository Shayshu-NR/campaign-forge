import { useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { areaCentre, resolveLink, boardSize, cellAt, cellCenter, cellDistance, readUvtt, templateCells, type TemplateShape, cellKey, cellPath, type Drawing, type GridMap, type Token, type Track } from '@campaign-forge/core';
import { api, uploadImage } from './api';
import { AnimationLayer, setAim, useAim } from './Animations';
import { useAction } from './App';
import { AreaEditor } from './Terrain';
import { MotionEditor, TokenPiece } from './Tokens';
import { Modal } from './Modal';
import type { PanelProps } from './Campaign';

type Tool = 'move' | 'measure' | 'draw' | 'erase' | 'reveal' | 'hide' | 'wall' | 'unwall' | 'edge' | 'tile' | 'area';
const TOOLS: { id: Tool; label: string; hint: string; gm: boolean }[] = [
  { id: 'move', label: 'Move', hint: 'Drag tokens', gm: false },
  { id: 'measure', label: 'Measure', hint: 'Drag to measure a distance', gm: false },
  { id: 'draw', label: 'Draw', hint: 'Draw on the map', gm: false },
  { id: 'erase', label: 'Erase', hint: 'Click a drawing to remove it', gm: false },
  { id: 'reveal', label: 'Reveal', hint: 'Drag to clear fog', gm: true },
  { id: 'hide', label: 'Fog', hint: 'Drag to cover cells in fog', gm: true },
  { id: 'wall', label: 'Wall', hint: 'Drag to draw walls. Hold Shift to fill a rectangle.', gm: true },
  { id: 'unwall', label: 'Erase wall', hint: 'Drag to remove walls', gm: true },
  { id: 'edge', label: 'Thin wall', hint: 'Drag along the lines between cells to raise a thin wall. Start on one that is there to take walls down.', gm: true },
  { id: 'tile', label: 'Tiles', hint: 'Drag to paint a tile from your tile set. Hold Shift to fill a rectangle.', gm: true },
  { id: 'area', label: 'Areas', hint: 'Drag to mark out an area that reacts to tokens and clicks. Hold Shift to fill a rectangle.', gm: true },
];
const PAINT: Partial<Record<Tool, { layer: 'revealed' | 'walls'; on: boolean }>> = {
  reveal: { layer: 'revealed', on: true }, hide: { layer: 'revealed', on: false },
  wall: { layer: 'walls', on: true }, unwall: { layer: 'walls', on: false },
};
/** The edge of a cell nearest a point on the map, if the point is close to one: "x,y,n" or "x,y,w". */
function edgeNear(px: number, py: number, cols: number, rows: number): string | null {
  const dx = Math.abs(px - Math.round(px)), dy = Math.abs(py - Math.round(py));
  // Near a corner it is anyone's guess which line was meant, so nothing is picked there.
  if (Math.min(dx, dy) > 0.3 || Math.max(dx, dy) < 0.2) return null;
  const x = dx < dy ? Math.round(px) : Math.floor(px), y = dx < dy ? Math.floor(py) : Math.round(py);
  if (x < 0 || y < 0 || x > cols - (dx < dy ? 0 : 1) || y > rows - (dx < dy ? 1 : 0)) return null;
  return `${x},${y},${dx < dy ? 'w' : 'n'}`;
}
const edgesPath = (edges: Iterable<string>) => {
  let d = '';
  for (const e of edges) { const [x, y, side] = e.split(','); d += `M${x} ${y}${side === 'n' ? 'h1' : 'v1'}`; }
  return d;
};
const SHAPES: Drawing['kind'][] = ['freehand', 'line', 'rect', 'circle', 'text'];
const SHAPE_LABEL: Record<Drawing['kind'], string> = { freehand: 'Freehand', line: 'Line', rect: 'Box', circle: 'Circle', text: 'Text' };
const COLORS = ['#e4572e', '#f3a712', '#5aa9a3', '#7d8cc4', '#c06c84', '#8fb339'];

/** The outer edge of a set of square cells, so an area reads as one shape instead of a grid of boxes. */
function outline(cells: string[]): string {
  const set = new Set(cells);
  let d = '';
  for (const k of cells) {
    const [x, y] = k.split(',').map(Number) as [number, number];
    if (!set.has(cellKey(x, y - 1))) d += `M${x} ${y}h1`;
    if (!set.has(cellKey(x, y + 1))) d += `M${x} ${y + 1}h1`;
    if (!set.has(cellKey(x - 1, y))) d += `M${x} ${y}v1`;
    if (!set.has(cellKey(x + 1, y))) d += `M${x + 1} ${y}v1`;
  }
  return d;
}

function Shape({ d, onClick }: { d: Pick<Drawing, 'kind' | 'points' | 'color' | 'text'>; onClick?: () => void }) {
  const p = d.points;
  const common = { stroke: d.color, className: `drawing ${onClick ? 'erasable' : ''}`, onPointerDown: onClick && ((e: PointerEvent) => { e.stopPropagation(); onClick(); }) };
  if (d.kind === 'text') return <text x={p[0]} y={p[1]} fill={d.color} className={`drawing-text ${onClick ? 'erasable' : ''}`} fontSize="0.5" onPointerDown={common.onPointerDown}>{d.text}</text>;
  if (p.length < 4) return null;
  if (d.kind === 'line') return <line x1={p[0]} y1={p[1]} x2={p[2]} y2={p[3]} {...common} />;
  if (d.kind === 'rect') return <rect x={Math.min(p[0]!, p[2]!)} y={Math.min(p[1]!, p[3]!)} width={Math.abs(p[2]! - p[0]!)} height={Math.abs(p[3]! - p[1]!)} {...common} />;
  if (d.kind === 'circle') return <circle cx={p[0]} cy={p[1]} r={Math.hypot(p[2]! - p[0]!, p[3]! - p[1]!)} {...common} />;
  return <polyline points={p.join(' ')} {...common} />;
}

export function Board({ snap, base, lastEvent, readOnly, display }: PanelProps & { readOnly?: boolean; /** Nothing but the map, fitted to the screen: for a screen the whole table looks at. */ display?: boolean }) {
  const isGm = snap.role === 'gm';
  const canWrite = snap.role !== 'spectator' && !readOnly;
  const [viewId, setViewId] = useState<string | null>(null);
  const map = snap.maps.find((m) => m.id === (isGm ? viewId ?? snap.campaign.activeMapId : snap.campaign.activeMapId)) ?? (isGm ? snap.maps[0] : undefined);
  const [tool, setTool] = useState<Tool>('move');
  const [zoom, setZoom] = useState(40);
  const [selected, setSelected] = useState<string | null>(null);
  const [settings, setSettings] = useState<'map' | 'new' | null>(null);
  const [drag, setDrag] = useState<{ id: string; x: number; y: number; moved: boolean } | null>(null);
  const [paint, setPaint] = useState<Set<string> | null>(null);
  const paintFrom = useRef({ x: 0, y: 0 });
  // The tools for making a map stay folded away until asked for, and are remembered open.
  const [building, setBuildingState] = useState(() => localStorage.getItem('campaign-forge-build') === 'open');
  const setBuilding = (open: boolean) => { localStorage.setItem('campaign-forge-build', open ? 'open' : 'shut'); setBuildingState(open); };
  // Thin walls being drawn, and whether this drag raises them or takes them down.
  const [edging, setEdging] = useState<{ edges: Set<string>; on: boolean } | null>(null);
  const [effect, setEffect] = useState<'distance' | TemplateShape>('distance');
  const [ruler, setRuler] = useState<{ from: { x: number; y: number }; to: { x: number; y: number }; live: boolean } | null>(null);
  const [shape, setShape] = useState<Drawing['kind']>('freehand');
  const [color, setColor] = useState('#f3a712');
  const [sketch, setSketch] = useState<number[] | null>(null);
  // What the Tiles tool paints ('' erases), and which area the Areas tool is shaping.
  const [tileId, setTileId] = useState('');
  const [areaId, setAreaId] = useState('');
  const [areaMode, setAreaMode] = useState<'add' | 'remove'>('add');
  const svg = useRef<SVGSVGElement>(null);
  const { error, run } = useAction();
  // An ability waiting for its target: the next click on the map chooses it.
  const aim = useAim();
  const aiming = !!aim && !readOnly;
  const [aimAt, setAimAt] = useState<{ x: number; y: number } | null>(null);
  useEffect(() => {
    setAimAt(null);
    if (!aiming) return;
    // Abilities happen on the map everyone is looking at.
    setViewId(null);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setAim(null);
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [aiming, aim?.entityId, aim?.ability]);


  const tokens = useMemo(() => snap.tokens.filter((t) => t.mapId === map?.id), [snap.tokens, map?.id]);
  // Once the server confirms a move the token state changes, and the local drag position is dropped.
  useEffect(() => {
    setDrag((d) => (d && !d.moved ? d : null));
  }, [snap.tokens]);

  const type = map?.gridType ?? 'square';
  const size = useMemo(() => boardSize(type, map?.cols ?? 1, map?.rows ?? 1), [type, map?.cols, map?.rows]);
  // Seen from an angle, the square grid is drawn as diamonds: each cell twice as wide as it is tall.
  const iso = map?.view === 'iso' && type === 'square';
  const screen = iso ? { width: size.width + size.height, height: (size.width + size.height) / 2 } : size;
  const ground = iso ? `matrix(1 0.5 -1 0.5 ${size.height} 0)` : undefined;
  const project = (p: { px: number; py: number }) => iso ? { px: p.px - p.py + size.height, py: (p.px + p.py) / 2 } : p;
  const scroller = useRef<HTMLDivElement>(null);
  /** Zoom so the whole map is on screen. */
  const fit = () => {
    const box = scroller.current?.getBoundingClientRect();
    if (!box) return;
    setZoom(Math.max(8, Math.min(96, Math.floor(Math.min((box.width - 48) / screen.width, (box.height - 48) / screen.height)))));
  };
  // A big map opens fitted to the screen; a small one keeps the usual zoom.
  useEffect(() => {
    const box = scroller.current?.getBoundingClientRect();
    if (display || (box && (screen.width * 40 > box.width * 1.5 || screen.height * 40 > box.height * 1.5))) fit(); else setZoom(40);
  }, [map?.id, iso, display]);
  // A display has nobody at it to press Fit when the window changes.
  useEffect(() => {
    if (!display) return;
    addEventListener('resize', fit);
    return () => removeEventListener('resize', fit);
  });
  const cellsPath = (keys: Iterable<string>) => {
    let d = '';
    for (const k of keys) {
      const [x, y] = k.split(',');
      d += cellPath(type, Number(x), Number(y));
    }
    return d;
  };
  const hexGrid = useMemo(() => {
    if (!map || type !== 'hex') return '';
    let d = '';
    for (let y = 0; y < map.rows; y++) for (let x = 0; x < map.cols; x++) d += cellPath('hex', x, y);
    return d;
  }, [type, map?.cols, map?.rows]);
  // Unexplored cells are covered completely; explored cells out of sight are dimmed.
  const { unexplored, dim } = useMemo(() => {
    const unexplored: string[] = [];
    const dim: string[] = [];
    if (map && (map.fogEnabled || map.vision)) {
      const revealed = new Set(map.revealed);
      const visible = new Set(map.visible);
      for (let y = 0; y < map.rows; y++) for (let x = 0; x < map.cols; x++) {
        const k = cellKey(x, y);
        if (!revealed.has(k)) unexplored.push(k);
        else if (map.vision && !visible.has(k)) dim.push(k);
      }
    }
    return { unexplored: cellsPath(unexplored), dim: cellsPath(dim) };
  }, [map?.fogEnabled, map?.vision, map?.revealed, map?.visible, map?.cols, map?.rows, type]);

  if (!map) return <section className="board-empty">{readOnly ? <p>There was no map on the table at this point.</p> : isGm ? <MapForm base={base} first /> : <p>The game master has not put a map on the table yet.</p>}</section>;

  const owns = (t: Token) => isGm || (!!t.entityId && snap.entities.find((e) => e.id === t.entityId)?.ownerId === snap.me.id);
  const pointAt = (e: PointerEvent) => {
    const r = svg.current!.getBoundingClientRect();
    const sx = ((e.clientX - r.left) / r.width) * screen.width, sy = ((e.clientY - r.top) / r.height) * screen.height;
    // On an angled map the click is turned back into a place on the flat grid.
    return iso ? { px: sy + (sx - size.height) / 2, py: sy - (sx - size.height) / 2 } : { px: sx, py: sy };
  };
  const cellOf = (e: PointerEvent) => {
    const { px, py } = pointAt(e);
    const c = cellAt(type, px, py);
    return { x: Math.min(map.cols - 1, Math.max(0, c.x)), y: Math.min(map.rows - 1, Math.max(0, c.y)) };
  };
  const round = (n: number) => Math.round(n * 100) / 100;

  const onDown = (e: PointerEvent) => {
    setSelected(null);
    const c = cellOf(e);
    const { px, py } = pointAt(e);
    if ((PAINT[tool] || tool === 'tile' || tool === 'area') && isGm) {
      paintFrom.current = c;
      setPaint(new Set([cellKey(c.x, c.y)]));
    }
    else if (tool === 'edge' && isGm) {
      const first = edgeNear(px, py, map.cols, map.rows);
      setEdging({ edges: new Set(first ? [first] : []), on: !(first && map.edges?.includes(first)) });
    }
    else if (tool === 'measure') setRuler({ from: c, to: c, live: true });
    else if (tool === 'draw' && canWrite) {
      if (shape === 'text') {
        const text = prompt('Text to put on the map');
        if (text?.trim()) run(() => api('POST', `${base}/maps/${map.id}/drawings`, { kind: 'text', points: [round(px), round(py)], color, text: text.trim() }));
        return;
      }
      setSketch([round(px), round(py), round(px), round(py)]);
    } else return;
    svg.current!.setPointerCapture(e.pointerId);
  };
  const onMove = (e: PointerEvent) => {
    const c = cellOf(e);
    if (paint) {
      const k = cellKey(c.x, c.y);
      if (e.shiftKey) {
        // With Shift held, the drag fills the whole rectangle between where it started and here.
        const a = paintFrom.current, box = new Set<string>();
        for (let y = Math.min(a.y, c.y); y <= Math.max(a.y, c.y); y++) for (let x = Math.min(a.x, c.x); x <= Math.max(a.x, c.x); x++) box.add(cellKey(x, y));
        setPaint(box);
      } else if (!paint.has(k)) setPaint(new Set(paint).add(k));
    } else if (edging) {
      const { px, py } = pointAt(e);
      const near = edgeNear(px, py, map.cols, map.rows);
      if (near && !edging.edges.has(near)) setEdging({ ...edging, edges: new Set(edging.edges).add(near) });
    } else if (ruler?.live) setRuler({ ...ruler, to: c });
    else if (sketch) {
      const { px, py } = pointAt(e);
      setSketch(shape === 'freehand' ? [...sketch, round(px), round(py)] : [sketch[0]!, sketch[1]!, round(px), round(py)]);
    } else if (drag && (drag.x !== c.x || drag.y !== c.y)) setDrag({ ...drag, ...c, moved: true });
  };
  const onUp = () => {
    if (paint) {
      const cells = [...paint];
      setPaint(null);
      if (tool === 'tile') run(() => api('POST', `${base}/maps/${map.id}/tiles`, { tile: snap.tiles.some((t) => t.id === tileId) ? tileId : null, cells }));
      else if (tool === 'area') {
        if (area) {
          const next = new Set(area.cells);
          for (const k of cells) areaMode === 'add' ? next.add(k) : next.delete(k);
          run(() => api('PATCH', `${base}/maps/${map.id}/areas/${area.id}`, { cells: [...next] }));
        } else {
          // Painting with no area chosen starts a new one.
          let name = 'Area 1';
          for (let n = 2; map.areas.some((a) => a.name.toLowerCase() === name.toLowerCase()); n++) name = `Area ${n}`;
          run(async () => setAreaId((await api('POST', `${base}/maps/${map.id}/areas`, { name, cells })).id));
        }
      } else run(() => api('POST', `${base}/maps/${map.id}/cells`, { ...PAINT[tool], cells }));
    } else if (edging) {
      const { edges, on } = edging;
      setEdging(null);
      if (edges.size) run(() => api('POST', `${base}/maps/${map.id}/edges`, { edges: [...edges], on }));
    } else if (ruler?.live) setRuler({ ...ruler, live: false });
    else if (sketch) {
      const points = sketch;
      setSketch(null);
      const tiny = Math.hypot(points[points.length - 2]! - points[0]!, points[points.length - 1]! - points[1]!) < 0.1 && points.length <= 4;
      if (!tiny) run(() => api('POST', `${base}/maps/${map.id}/drawings`, { kind: shape, points: points.slice(0, 4000), color }));
    } else if (drag) {
      if (!drag.moved) setDrag(null);
      else run(() => api('PATCH', `${base}/tokens/${drag.id}`, { x: drag.x, y: drag.y })).then((ok) => !ok && setDrag(null));
    }
  };

  const area = map.areas.find((a) => a.id === areaId);
  /** The sheet an area's name links to, if it has a page set and the viewer can see that sheet. */
  const linked = (a: GridMap['areas'][number]) => { const page = a.actions.find((x) => x.do === 'page'); return page ? resolveLink(snap.entities, page.value) : undefined; };
  const tilesById = new Map(snap.tiles.map((t) => [t.id, t]));
  // Cells of the map grouped by the tile painted on them.
  const tileCells = new Map<string, string[]>();
  for (const [key, id] of Object.entries(map.tiles)) if (tilesById.has(id)) tileCells.set(id, [...(tileCells.get(id) ?? []), key]);
  const aimFrom = aiming ? tokens.find((t) => t.entityId === aim!.entityId) : undefined;
  const aimStart = aimFrom && (type === 'hex' ? cellCenter('hex', aimFrom.x, aimFrom.y) : { px: aimFrom.x + aimFrom.size / 2, py: aimFrom.y + aimFrom.size / 2 });
  const aimEnd = aimAt && cellCenter(type, aimAt.x, aimAt.y);
  const fire = (target: { x: number; y: number }) => {
    const { entityId, ability, advantage } = aim!;
    setAim(null);
    run(() => api('POST', `${base}/entities/${entityId}/use`, { ability, target, advantage }));
  };
  const sel = tokens.find((t) => t.id === selected);
  const canErase = (d: Drawing) => isGm || d.authorId === snap.me.id;
  const rulerEnds = ruler && { a: cellCenter(type, ruler.from.x, ruler.from.y), b: cellCenter(type, ruler.to.x, ruler.to.y) };
  const steps = ruler ? cellDistance(type, ruler.from, ruler.to) : 0;
  // An effect's footprint, and who stands in it.
  const covered = ruler && effect !== 'distance' && map ? templateCells(type, effect, ruler.from, ruler.to, map.cols, map.rows) : null;
  const coveredKeys = covered && new Set(covered.map((c) => cellKey(c.x, c.y)));
  const caught = coveredKeys ? tokens.filter((t) => { for (let dy = 0; dy < t.size; dy++) for (let dx = 0; dx < t.size; dx++) if (coveredKeys.has(cellKey(t.x + dx, t.y + dy))) return true; return false; }) : [];

  return (
    <section className={`board-area ${display ? 'on-display' : ''}`}>
      <div className="board-bar">
        {isGm ? (
          <select value={map.id} onChange={(e) => setViewId(e.target.value)} aria-label="Map">
            {snap.maps.map((m) => <option key={m.id} value={m.id}>{m.name}{m.id === snap.campaign.activeMapId ? ' (on the table)' : ''}</option>)}
          </select>
        ) : <strong>{map.name}</strong>}
        {isGm && !readOnly && map.id !== snap.campaign.activeMapId && (
          <button className="primary" onClick={() => run(() => api('PATCH', base, { activeMapId: map.id }))}>Show this map to players</button>
        )}
        <div className="tools" role="toolbar" aria-label="Map tools">
          {TOOLS.filter((t) => !t.gm && (canWrite || t.id === 'measure' || (t.id === 'move' && !readOnly))).map((t) => (
            <button key={t.id} title={t.hint} aria-pressed={tool === t.id} onClick={() => { setTool(t.id); setRuler(null); }}>{t.label}</button>
          ))}
        </div>
        {isGm && !readOnly && (
          <button type="button" className="build-toggle" aria-pressed={building} aria-expanded={building} title="Tools for making the map: fog, walls, tiles, areas and its settings"
            onClick={() => { if (building && TOOLS.find((t) => t.id === tool)?.gm) setTool('move'); setBuilding(!building); }}>Build</button>
        )}
        {isGm && !readOnly && building && (
          <div className="build-bar">
            <div className="tools" role="toolbar" aria-label="Tools for building the map">
              {TOOLS.filter((t) => t.gm && (t.id !== 'edge' || type === 'square')).map((t) => (
                <button key={t.id} title={t.hint} aria-pressed={tool === t.id} onClick={() => { setTool(t.id); setRuler(null); }}>{t.label}</button>
              ))}
            </div>
            <div className="tools" role="group" aria-label="Maps">
              <button onClick={() => setSettings('map')}>Map settings</button>
              <button onClick={() => setSettings('new')}>Add a map</button>
            </div>
          </div>
        )}
        {tool === 'measure' && (
          <select value={effect} onChange={(e) => { setEffect(e.target.value as typeof effect); setRuler(null); }} aria-label="What to measure" title="Drag from where an effect starts to how far it reaches. The cells it covers light up, with who stands in them.">
            <option value="distance">A distance</option>
            <option value="burst">A burst around a point</option>
            <option value="cone">A cone</option>
            <option value="line">A line</option>
            <option value="cube">A cube</option>
          </select>
        )}
        {tool === 'draw' && (
          <>
            <select value={shape} onChange={(e) => setShape(e.target.value as Drawing['kind'])} aria-label="Shape">
              {SHAPES.map((s) => <option key={s} value={s}>{SHAPE_LABEL[s]}</option>)}
            </select>
            <input type="color" value={color} onChange={(e) => setColor(e.target.value)} aria-label="Drawing colour" />
          </>
        )}
        {tool === 'tile' && (snap.tiles.length ? (
          <>
            <select value={snap.tiles.some((t) => t.id === tileId) ? tileId : ''} onChange={(e) => setTileId(e.target.value)} aria-label="Tile to paint">
              <option value="">Erase tiles</option>
              {[...snap.tiles].sort((a, b) => a.name.localeCompare(b.name)).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
            {tilesById.get(tileId) && <span className="tile-swatch" style={{ background: tilesById.get(tileId)!.imageUrl ? `center / cover url(${tilesById.get(tileId)!.imageUrl})` : tilesById.get(tileId)!.color }} aria-hidden="true" />}
            <a href={`#/c/${snap.campaign.id}/settings`}>Edit tiles</a>
          </>
        ) : (
          <>
            <button onClick={() => run(() => api('POST', `${base}/tiles/starter`))}>Add the starter tiles</button>
            <a href={`#/c/${snap.campaign.id}/settings`}>Make your own</a>
          </>
        ))}
        {tool === 'area' && (
          <>
            <select value={area ? area.id : ''} onChange={(e) => setAreaId(e.target.value)} aria-label="Area to shape">
              <option value="">New area</option>
              {[...map.areas].sort((a, b) => a.name.localeCompare(b.name)).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
            {area && (
              <select value={areaMode} onChange={(e) => setAreaMode(e.target.value as 'add' | 'remove')} aria-label="What dragging does">
                <option value="add">Drag adds cells</option>
                <option value="remove">Drag removes cells</option>
              </select>
            )}
          </>
        )}
        {tool === 'erase' && isGm && map.drawings.length > 0 && (
          <button onClick={() => confirm('Erase every drawing on this map?') && run(() => api('DELETE', `${base}/maps/${map.id}/drawings`))}>Erase all drawings</button>
        )}
        <span className="spacer" />
        {isGm && !readOnly && <UndoRedo base={base} seq={lastEvent?.seq ?? 0} />}
        <button onClick={() => setZoom(Math.max(8, zoom - (zoom <= 16 ? 4 : 8)))} aria-label="Zoom out">−</button>
        <button onClick={() => setZoom(Math.min(96, zoom + (zoom < 16 ? 4 : 8)))} aria-label="Zoom in">+</button>
        <button onClick={fit} title="Show the whole map">Fit</button>
      </div>
      {error && <p className="error board-error" role="alert">{error}</p>}
      {aiming && (
        <p className="aim-bar" role="status">
          <strong>{aim!.entityName}: {aim!.ability}.</strong> Click the map where it should go.
          <button type="button" onClick={() => setAim(null)}>Cancel</button>
        </p>
      )}
      <div className="board-scroll" ref={scroller}>
        <svg ref={svg} className={`board tool-${tool} ${iso ? 'iso' : ''}`} viewBox={`0 0 ${screen.width} ${screen.height}`} width={screen.width * zoom} height={screen.height * zoom}
          onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerLeave={() => (paint || edging) && onUp()}>
          <defs>
            <pattern id="grid" width="1" height="1" patternUnits="userSpaceOnUse">
              <path d="M1 0H0V1" className="grid-line" />
            </pattern>
            <pattern id="hatch" width="0.25" height="0.25" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
              <rect width="0.25" height="0.25" className="hatch-bg" /><path d="M0 0V0.25" className="hatch-line" />
            </pattern>
            {snap.tiles.filter((t) => t.imageUrl && tileCells.has(t.id)).map((t) => (
              <pattern key={t.id} id={`tile-${t.id}`} width="1" height="1" patternUnits="userSpaceOnUse">
                <rect width="1" height="1" fill={t.color} /><image href={t.imageUrl!} width="1" height="1" preserveAspectRatio="xMidYMid slice" />
              </pattern>
            ))}
            {tokens.filter((t) => t.imageUrl).map((t) => <clipPath key={t.id} id={`clip-${t.id}`}><circle r={(t.size / 2) * 0.82} /></clipPath>)}
          </defs>
          {/* A picture drawn at an angle lies flat on the screen; the grid is tilted to match it. */}
          {iso ? <path d={`M${size.height} 0L${screen.width} ${size.width / 2}L${size.width} ${screen.height}L0 ${size.height / 2}Z`} className="board-bg" /> : <rect width={size.width} height={size.height} className="board-bg" />}
          {map.backgroundUrl && <image href={map.backgroundUrl} width={screen.width} height={screen.height} preserveAspectRatio="none" />}
          <g transform={ground}>
          {[...tileCells].map(([id, cells]) => <path key={id} d={cellsPath(cells)} className="tile" fill={tilesById.get(id)!.imageUrl ? `url(#tile-${id})` : tilesById.get(id)!.color} />)}
          {map.gridShown !== false && (type === 'hex' ? <path d={hexGrid} className="grid-line" /> : <rect width={size.width} height={size.height} fill="url(#grid)" />)}
          <path d={cellsPath(map.walls)} className="walls" />
          {!!map.edges?.length && <path d={edgesPath(map.edges)} className="thin-walls" />}
          {edging && <path d={edgesPath(edging.edges)} className={`thin-walls drawing ${edging.on ? '' : 'removing'}`} />}
          {map.drawings.map((d) => <Shape key={d.id} d={d} onClick={tool === 'erase' && canErase(d) ? () => run(() => api('DELETE', `${base}/maps/${map.id}/drawings/${d.id}`)) : undefined} />)}
          {sketch && <Shape d={{ kind: shape, points: sketch, color }} />}
          {map.areas.filter((a) => a.cells.length).map((a) => {
            // Game masters set areas off from the editor, so a stray click on the map does nothing for them.
            const clickable = !isGm && canWrite && a.clickable && tool === 'move' && !aiming;
            const mid = areaCentre(a);
            const at = cellCenter(type, mid.x, mid.y);
            return (
              <g key={a.id} className={`area ${a.shown ? '' : 'secret'} ${clickable ? 'clickable' : ''} ${tool === 'area' && a.id === areaId ? 'selected' : ''}`} style={{ color: a.color }}
                onPointerDown={clickable ? (e) => { e.stopPropagation(); run(() => api('POST', `${base}/maps/${map.id}/areas/${a.id}/click`)); } : undefined}>
                <path d={cellsPath(a.cells)} className={type === 'hex' ? '' : 'fill'}>{clickable && <title>Click to use {a.name}</title>}</path>
                {type !== 'hex' && <path d={outline(a.cells)} className="edge" />}
                {!linked(a) && <text x={at.px} y={at.py} dy="0.35em" fontSize="0.3">{a.name}</text>}
              </g>
            );
          })}
          </g>
          {/* On an angled map the nearer token is drawn over the one behind it. */}
          {(iso ? [...tokens].sort((a, b) => a.x + a.y - b.x - b.y) : tokens).map((t) => {
            const r = t.size / 2;
            const c = type === 'hex' ? cellCenter('hex', t.x, t.y) : project({ px: t.x + r, py: t.y + r });
            return (
              <TokenPiece key={t.id} token={t} at={c} showLight={isGm && !iso} standing={iso}
                className={`token ${t.hidden ? 'hidden' : ''} ${selected === t.id ? 'selected' : ''} ${owns(t) && tool === 'move' ? 'mine' : ''}`}
                onPointerDown={(e) => {
                  if (tool !== 'move') return;
                  e.stopPropagation();
                  setSelected(t.id);
                  if (owns(t) && canWrite) {
                    svg.current!.setPointerCapture(e.pointerId);
                    setDrag({ id: t.id, x: t.x, y: t.y, moved: false });
                  }
                }} />
            );
          })}
          <g transform={ground}>
          {/* While a token is dragged it stays put and a marker shows where it will go; it walks there once the move is accepted. */}
          {drag?.moved && (() => {
            const t = tokens.find((x) => x.id === drag.id);
            if (!t) return null;
            const r = t.size / 2;
            const c = type === 'hex' ? cellCenter('hex', drag.x, drag.y) : { px: drag.x + r, py: drag.y + r };
            return <circle cx={c.px} cy={c.py} r={r * 0.82} className="token-ghost" style={{ color: t.color }} />;
          })()}
          <AnimationLayer campaignId={snap.campaign.id} mapId={map.id} />
          {/* Players get solid fog; the GM sees through it to keep working underneath. */}
          <path d={dim} className={isGm ? 'dim gm' : 'dim'} />
          <path d={unexplored} className={isGm ? 'fog gm' : 'fog'} />
          {paint && <path d={cellsPath(paint)} className="paint" />}
          {aiming && (
            <g className="aim">
              {aimStart && aimEnd && <line x1={aimStart.px} y1={aimStart.py} x2={aimEnd.px} y2={aimEnd.py} />}
              {aimAt && <path d={cellPath(type, aimAt.x, aimAt.y)} />}
              {/* Catches the click before tokens and tools do. */}
              <rect width={size.width} height={size.height} className="aim-catch"
                onPointerDown={(e) => { e.stopPropagation(); fire(cellOf(e)); }}
                onPointerMove={(e) => { const c = cellOf(e); if (c.x !== aimAt?.x || c.y !== aimAt?.y) setAimAt(c); }} />
            </g>
          )}
          {rulerEnds && (
            <g className="ruler">
              {covered && <path d={cellsPath(covered.map((c) => cellKey(c.x, c.y)))} className="effect" />}
              <line x1={rulerEnds.a.px} y1={rulerEnds.a.py} x2={rulerEnds.b.px} y2={rulerEnds.b.py} />
              <circle cx={rulerEnds.a.px} cy={rulerEnds.a.py} r="0.12" /><circle cx={rulerEnds.b.px} cy={rulerEnds.b.py} r="0.12" />
              <text x={rulerEnds.b.px} y={rulerEnds.b.py - 0.45} fontSize="0.42">
                {Math.round(steps * map.cellUnits * 100) / 100} {map.unitName} ({steps} {steps === 1 ? 'cell' : 'cells'})
              </text>
              {covered && (
                <text x={rulerEnds.b.px} y={rulerEnds.b.py + 0.75} fontSize="0.36">
                  {caught.length ? `Covers ${caught.map((t) => t.label).slice(0, 6).join(', ')}${caught.length > 6 ? ` and ${caught.length - 6} more` : ''}` : 'Nobody in it'}
                </text>
              )}
            </g>
          )}
          {/* The name of an area linked to a page opens that sheet. Drawn last, so nothing lies over the link. */}
          {map.areas.filter((a) => a.cells.length && linked(a)).map((a) => {
            const mid = areaCentre(a);
            const at = cellCenter(type, mid.x, mid.y);
            const label = <text x={at.px} y={at.py} dy="0.35em" fontSize="0.3">{a.name}</text>;
            return (
              <g key={a.id} className={`area area-name ${a.shown ? '' : 'secret'}`} style={{ color: a.color }}>
                {tool === 'move' && !aiming ? <a href={`#/c/${snap.campaign.id}/sheets/${linked(a)!.id}`} className="area-link" onPointerDown={(e) => e.stopPropagation()}><title>Open {linked(a)!.name}</title>{label}</a> : label}
              </g>
            );
          })}
          </g>
        </svg>
      </div>
      {!isGm && !readOnly && canWrite && sel && owns(sel) && (
        <div className="board-foot"><MotionEditor key={sel.id} token={sel} base={base} /></div>
      )}
      {isGm && !readOnly && (
        <div className="board-foot">
          {tool === 'area' ? (area
            ? <AreaEditor key={area.id} area={area} snap={snap} base={base} mapId={map.id} onGone={() => setAreaId('')} />
            : <p className="muted grow">Drag on the map to mark out a new area (hold Shift for a rectangle), or choose one above to change it. An area can react when tokens walk in or out, or when someone clicks it.</p>)
            : sel ? <TokenEditor key={sel.id} token={sel} base={base} entities={snap.entities} showVision={map.vision} onDone={() => setSelected(null)} />
            : <NewToken base={base} mapId={map.id} entities={snap.entities} count={tokens.length} cols={map.cols} />}
          {tool !== 'area' && sel && <MotionEditor key={`m${sel.id}`} token={sel} base={base} />}
        </div>
      )}
      {settings && isGm && !readOnly && (
        <Modal title={settings === 'new' ? 'Add a map' : `Settings for ${map.name}`} onClose={() => setSettings(null)}>
          {settings === 'new' ? (
            <MapForm base={base} parentId={map.id} tracks={snap.tracks} onDone={(id) => { setSettings(null); setViewId(id); }} />
          ) : (
            <>
              <MapForm key={`${map.id}:${map.ambienceTrackId}`} base={base} map={map} tracks={snap.tracks} />
              <section className="modal-danger">
                <h3>Delete this map</h3>
                <p className="muted">Removes the map with its tokens, walls, tiles and areas. Undo can bring it back.</p>
                <button className="danger" onClick={() => confirm(`Delete the map "${map.name}" and its tokens?`) && run(() => api('DELETE', `${base}/maps/${map.id}`)).then(() => { setSettings(null); setViewId(null); })}>
                  Delete this map
                </button>
              </section>
            </>
          )}
        </Modal>
      )}
    </section>
  );
}

const ACTION: Record<string, string> = {
  'token.moved': 'move', 'token.created': 'new token', 'token.updated': 'token change', 'token.deleted': 'token removal',
  'map.created': 'new map', 'map.updated': 'map change', 'map.deleted': 'map removal', 'entity.created': 'new sheet', 'entity.updated': 'sheet change',
  'entity.deleted': 'sheet removal', 'combat.started': 'start of combat', 'combat.updated': 'combat change', 'combat.ended': 'end of combat',
  'turn.started': 'turn', 'round.started': 'turn', 'campaign.updated': 'campaign change', 'template.saved': 'template change', 'template.deleted': 'template removal',
  'chat.message': 'command',
};
interface HistoryEntry { label: string; actor: { name: string } | null }

/** Steps back and forward through changes to maps, tokens, sheets and combat. Game masters only. */
function UndoRedo({ base, seq }: { base: string; seq: number }) {
  const [state, setState] = useState<{ undo: HistoryEntry | null; redo: HistoryEntry | null }>({ undo: null, redo: null });
  const { error, busy, run } = useAction();
  useEffect(() => {
    const timer = setTimeout(() => api('GET', `${base}/history`).then(setState, () => {}), 250);
    return () => clearTimeout(timer);
  }, [base, seq]);
  const name = (e: HistoryEntry | null) => (e ? `${ACTION[e.label] ?? e.label}${e.actor ? ` by ${e.actor.name}` : ''}` : '');
  return (
    <div className="tools" role="group" aria-label="History">
      <button disabled={!state.undo || busy} title={state.undo ? `Undo the ${name(state.undo)}` : 'Nothing to undo'} onClick={() => run(async () => setState(await api('POST', `${base}/undo`)))}>Undo</button>
      <button disabled={!state.redo || busy} title={state.redo ? `Redo the ${name(state.redo)}` : 'Nothing to redo'} onClick={() => run(async () => setState(await api('POST', `${base}/redo`)))}>Redo</button>
      {error && <span className="error" role="alert">{error}</span>}
    </div>
  );
}

function UploadButton({ base, label, onUrl }: { base: string; label: string; onUrl: (url: string) => void }) {
  const { error, busy, run } = useAction();
  return (
    <>
      <label className="file-button">{busy ? 'Uploading…' : label}
        <input type="file" accept="image/png,image/jpeg,image/gif,image/webp" disabled={busy}
          onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) run(async () => onUrl(await uploadImage(base, f))); }} />
      </label>
      {error && <span className="error" role="alert">{error}</span>}
    </>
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

function TokenEditor({ token, base, entities, showVision, onDone }: { token: Token; base: string; entities: PanelProps['snap']['entities']; showVision: boolean; onDone: () => void }) {
  const { error, run } = useAction();
  const patch = (p: Partial<Token>) => run(() => api('PATCH', `${base}/tokens/${token.id}`, p));
  const num = (key: 'sight' | 'light' | 'darkvision', label: string, hint: string) => (
    <label className="inline" title={hint}>{label}
      <input className="narrow" type="number" min={0} max={200} defaultValue={token[key]} key={token[key]}
        onBlur={(e) => Number(e.target.value) !== token[key] && patch({ [key]: Math.max(0, Math.round(Number(e.target.value) || 0)) })} />
    </label>
  );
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
      <UploadButton base={base} label={token.imageUrl ? 'Replace art' : 'Upload art'} onUrl={(imageUrl) => patch({ imageUrl })} />
      {token.imageUrl && <button onClick={() => patch({ imageUrl: null })}>Remove art</button>}
      {num('light', 'Light', 'How many cells of light this token sheds')}
      {showVision && num('sight', 'Sight', 'How many cells it can see. 0 means as far as light and walls allow')}
      {showVision && num('darkvision', 'Darkvision', 'How many cells it can see without light')}
      <label className="check"><input type="checkbox" checked={token.hidden} onChange={(e) => patch({ hidden: e.target.checked })} />Hidden from players</label>
      <button className="danger" onClick={() => run(() => api('DELETE', `${base}/tokens/${token.id}`)).then(onDone)}>Delete token</button>
      {error && <span className="error">{error}</span>}
    </div>
  );
}

/** Creates a map, or edits `map` when one is given. */
/**
 * Reads a map's picture and returns the cells that are mostly dark, which on most drawn maps is
 * the rock, the void and the walls. `darkness` is how dark a pixel must be to count, from 0 to 1.
 */
async function darkCells(url: string, cols: number, rows: number, darkness: number): Promise<string[]> {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.src = url;
  try { await img.decode(); } catch { throw new Error('The picture could not be loaded to look at.'); }
  const per = 8;
  const canvas = document.createElement('canvas');
  canvas.width = cols * per;
  canvas.height = rows * per;
  const g = canvas.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(img, 0, 0, canvas.width, canvas.height);
  let data: Uint8ClampedArray;
  try { data = g.getImageData(0, 0, canvas.width, canvas.height).data; } catch { throw new Error('This picture lives on another site that does not let it be read. Upload it here instead.'); }
  const found: string[] = [];
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      let dark = 0;
      for (let py = 0; py < per; py++) {
        for (let px = 0; px < per; px++) {
          const i = ((y * per + py) * canvas.width + x * per + px) * 4;
          // Transparent pixels are outside the drawing, which is as good as wall.
          if (data[i + 3]! < 40 || (0.2126 * data[i]! + 0.7152 * data[i + 1]! + 0.0722 * data[i + 2]!) / 255 < darkness) dark++;
        }
      }
      if (dark > per * per * 0.6) found.push(cellKey(x, y));
    }
  }
  return found;
}

/** Offers to wall off the dark parts of a map's picture, showing how many cells that would be before doing it. */
function FindWalls({ base, map }: { base: string; map: GridMap }) {
  const [darkness, setDarkness] = useState(0.22);
  const [found, setFound] = useState<string[] | null>(null);
  const [said, setSaid] = useState('');
  const { error, busy, run } = useAction();
  if (!map.backgroundUrl || map.gridType !== 'square' || map.view !== 'flat') return null;
  const fresh = found?.filter((k) => !map.walls.includes(k)) ?? [];
  return (
    <div className="stack find-walls">
      <h3>Walls from the picture</h3>
      <p className="muted">Looks at the picture and walls off the cells that are mostly dark: on most drawn maps that is the rock and the walls. Check the result and tidy it with the Wall tools.</p>
      <label>How dark counts as wall
        <input type="range" min={0.05} max={0.6} step={0.01} value={darkness} onChange={(e) => { setDarkness(Number(e.target.value)); setFound(null); setSaid(''); }} />
      </label>
      <div className="row">
        <button type="button" disabled={busy} onClick={() => run(async () => { setSaid(''); setFound(await darkCells(map.backgroundUrl!, map.cols, map.rows, darkness)); })}>Look at the picture</button>
        {found && <button type="button" className="primary" disabled={busy || !fresh.length} onClick={() => run(async () => { await api('POST', `${base}/maps/${map.id}/cells`, { layer: 'walls', cells: fresh.map((k) => k.split(',').map(Number)), on: true }); setSaid(`Added ${fresh.length} wall cells. Undo takes them back.`); setFound(null); })}>Add {fresh.length} wall cells</button>}
      </div>
      {found && <p className="muted" role="status">{found.length} of {map.cols * map.rows} cells are dark{found.length - fresh.length ? `, ${found.length - fresh.length} of them walls already` : ''}.{found.length > map.cols * map.rows * 0.8 ? ' That is most of the map: try a lower setting.' : ''}</p>}
      {said && <p className="ok" role="status">{said}</p>}
      {error && <p className="error" role="alert">{error}</p>}
    </div>
  );
}

function MapForm({ base, map, parentId, first, tracks: allTracks = [], onDone }: { base: string; map?: GridMap; parentId?: string; first?: boolean; tracks?: Track[]; onDone?: (mapId: string) => void }) {
  // Sound effects play once, so only music and ambience can be a map's background.
  const tracks = allTracks.filter((t) => t.kind === 'music');
  const [name, setName] = useState(map?.name ?? '');
  const [cols, setCols] = useState(map?.cols ?? 24);
  const [rows, setRows] = useState(map?.rows ?? 16);
  const [gridType, setGridType] = useState(map?.gridType ?? 'square');
  const [cellUnits, setCellUnits] = useState(map?.cellUnits ?? 5);
  const [unitName, setUnitName] = useState(map?.unitName ?? 'ft');
  const [backgroundUrl, setBackgroundUrl] = useState(map?.backgroundUrl ?? '');
  const [fogEnabled, setFog] = useState(map?.fogEnabled ?? false);
  const [vision, setVision] = useState(map?.vision ?? false);
  const [dark, setDark] = useState(map?.dark ?? false);
  const [gridShown, setGridShown] = useState(map?.gridShown ?? true);
  const [view, setView] = useState<GridMap['view']>(map?.view ?? 'flat');
  const [ambience, setAmbience] = useState(map?.ambienceTrackId ?? '');
  const [nested, setNested] = useState(false);
  const [imported, setImported] = useState('');
  const [importedId, setImportedId] = useState('');
  const [saved, setSaved] = useState(false);
  const { error, busy, run } = useAction();
  const fields = { name, cols, rows, gridType, cellUnits, unitName, backgroundUrl: backgroundUrl || null, fogEnabled, vision, dark, gridShown, view: gridType === 'square' ? view : 'flat', ambienceTrackId: tracks.some((t) => t.id === ambience) ? ambience : null };
  return (
    <form className="stack new-map" onSubmit={(e) => {
      e.preventDefault();
      setSaved(false);
      if (map) run(() => api('PATCH', `${base}/maps/${map.id}`, fields)).then(setSaved);
      else {
        let made = '';
        run(async () => { made = (await api('POST', `${base}/maps`, { ...fields, parentId: nested ? parentId : null })).id; }).then((ok) => { if (ok) { setName(''); onDone?.(made); } });
      }
    }}>
      {first && <><h2>Put a map on the table</h2><p className="muted">A map is a grid. Add a background image if you have one, or draw walls on the blank grid.</p></>}
      {!map && (
        <div className="stack">
          <label className="file-button">{busy ? 'Working…' : 'Import a map file (.dd2vtt, .uvtt)'}
            <input type="file" accept=".dd2vtt,.uvtt,.df2vtt,application/json" disabled={busy} onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (!file) return;
              let made = '';
              setImported('');
              run(async () => {
                let read: ReturnType<typeof readUvtt>;
                try { read = readUvtt(JSON.parse(await file.text())); } catch (err) { throw new Error(err instanceof SyntaxError ? 'That file could not be read as a Universal VTT map.' : (err as Error).message); }
                let background: string | null = null;
                if (read.image) {
                  const bytes = Uint8Array.from(atob(read.image.base64), (c) => c.charCodeAt(0));
                  background = await uploadImage(base, new File([bytes], `map.${read.image.mime.split('/')[1]}`, { type: read.image.mime }));
                }
                const created = await api('POST', `${base}/maps`, { ...fields, name: name.trim() || file.name.replace(/\.[^.]+$/, ''), cols: read.cols, rows: read.rows, gridType: 'square', view: 'flat', backgroundUrl: background, gridShown: !background, parentId: nested ? parentId : null });
                made = created.id;
                if (read.walls.length) await api('POST', `${base}/maps/${created.id}/cells`, { layer: 'walls', cells: read.walls.map((k) => k.split(',').map(Number)), on: true });
                if (read.edges.length) await api('POST', `${base}/maps/${created.id}/edges`, { edges: read.edges, on: true });
                setImported(`${read.cols} by ${read.rows} cells, ${read.walls.length} wall cells.${read.thin ? ` ${read.thin} stretches of thin wall, with floor on both sides, were drawn along the cell edges.` : ''}${read.doors ? ` The file marks ${read.doors} ${read.doors === 1 ? 'door' : 'doors'}; doorways are left open.` : ''}`);
              }).then((ok) => { if (ok) setImportedId(made); });
            }} />
          </label>
          <p className="muted">Map makers such as Dungeondraft export this: the picture, its grid and its walls in one file. Or set a map up by hand below.</p>
          {imported && <p className="notice" role="status">{imported} <button type="button" onClick={() => onDone?.(importedId)}>Open the map</button></p>}
        </div>
      )}
      <label>Map name<input value={name} onChange={(e) => setName(e.target.value)} placeholder="Goblin cave" /></label>
      <h3>Grid</h3>
      <div className="row">
        <label>Columns<input type="number" min={1} max={200} value={cols} onChange={(e) => setCols(Number(e.target.value))} /></label>
        <label>Rows<input type="number" min={1} max={200} value={rows} onChange={(e) => setRows(Number(e.target.value))} /></label>
        <label>Grid<select value={gridType} onChange={(e) => setGridType(e.target.value as GridMap['gridType'])}><option value="square">Squares</option><option value="hex">Hexes</option></select></label>
        <label>Seen from<select value={view} disabled={gridType !== 'square'} onChange={(e) => setView(e.target.value as GridMap['view'])}><option value="flat">Straight above</option><option value="iso">An angle (isometric)</option></select></label>
      </div>
      <div className="row">
        <label>One cell is<input type="number" min={0.1} step="any" value={cellUnits} onChange={(e) => setCellUnits(Number(e.target.value))} /></label>
        <label>Unit<input value={unitName} onChange={(e) => setUnitName(e.target.value)} placeholder="ft" /></label>
      </div>
      <label className="check"><input type="checkbox" checked={gridShown} onChange={(e) => setGridShown(e.target.checked)} />Draw the grid's lines over the map</label>
      <h3>Background and sound</h3>
      <label>Background image address (optional)<input value={backgroundUrl} onChange={(e) => setBackgroundUrl(e.target.value)} placeholder="https://…" /></label>
      <div className="row"><UploadButton base={base} label="Upload a background" onUrl={setBackgroundUrl} /></div>
      <label>Ambience
        <select value={tracks.some((t) => t.id === ambience) ? ambience : ''} onChange={(e) => setAmbience(e.target.value)} disabled={!tracks.length}>
          <option value="">{tracks.length ? 'Quiet' : 'No tracks yet. Add some in Settings.'}</option>
          {[...tracks].sort((a, b) => a.name.localeCompare(b.name)).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
      </label>
      <p className="muted">Starts playing for everyone when this map is put on the table.</p>
      <h3>What players see</h3>
      <label className="check"><input type="checkbox" checked={fogEnabled} onChange={(e) => setFog(e.target.checked)} />Fog of war: players see only cells you reveal</label>
      <label className="check"><input type="checkbox" checked={vision} onChange={(e) => setVision(e.target.checked)} />Line of sight: players see only what their tokens can see</label>
      <label className="check"><input type="checkbox" checked={dark} disabled={!vision} onChange={(e) => setDark(e.target.checked)} />Dark: tokens need light or darkvision to see</label>
      {map && <FindWalls base={base} map={map} />}
      {parentId && <label className="check"><input type="checkbox" checked={nested} onChange={(e) => setNested(e.target.checked)} />Nest inside the current map</label>}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="row">
        <button className={first ? 'primary' : ''} disabled={busy}>{map ? 'Save map settings' : 'Create map'}</button>
        {saved && <span className="ok" role="status">Saved</span>}
      </div>
    </form>
  );
}
