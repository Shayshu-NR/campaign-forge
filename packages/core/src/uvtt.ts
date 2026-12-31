/**
 * Reads a Universal VTT map file (.dd2vtt, .uvtt, .df2vtt), as exported by Dungeondraft and other
 * map makers: a picture with its grid already worked out, and the walls drawn as lines.
 *
 * The lines become walls of both kinds: every cell a wall runs through is blocked, and where a
 * wall runs along the edge between floor and what lies beyond it, the cell beyond is blocked. A
 * wall with floor on both sides becomes a thin wall on the edge between the two cells. That
 * includes the outer walls of a building whose door opens onto ground people can walk on.
 */

export interface UvttImport {
  cols: number;
  rows: number;
  /** Blocked cells as "x,y" keys. */
  walls: string[];
  /** The picture, as it was in the file. */
  image: { mime: string; base64: string } | null;
  doors: number;
  lights: number;
  /** Thin walls, with floor on both sides: "x,y,n" for the top edge of a cell, "x,y,w" for its left. */
  edges: string[];
  /** How many thin walls there are. */
  thin: number;
}

type P = { x: number; y: number };
const point = (v: unknown): P | null => {
  const p = v as { x?: unknown; y?: unknown } | null;
  return p && typeof p.x === 'number' && typeof p.y === 'number' && Number.isFinite(p.x) && Number.isFinite(p.y) ? { x: p.x, y: p.y } : null;
};

/** Whether segment a-b crosses segment c-d (touching at an end counts). */
function crosses(a: P, b: P, c: P, d: P): boolean {
  const o = (p: P, q: P, r: P) => Math.sign((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x));
  const o1 = o(a, b, c), o2 = o(a, b, d), o3 = o(c, d, a), o4 = o(c, d, b);
  return o1 !== o2 && o3 !== o4;
}

export function readUvtt(input: unknown): UvttImport {
  const f = input as Record<string, any> | null;
  const size = point(f?.resolution?.map_size);
  if (!f || typeof f !== 'object' || !size) throw new Error('This is not a Universal VTT map: it has no "resolution.map_size"');
  const origin = point(f.resolution.map_origin) ?? { x: 0, y: 0 };
  const cols = Math.max(1, Math.min(200, Math.round(size.x))), rows = Math.max(1, Math.min(200, Math.round(size.y)));
  if (size.x > 200 || size.y > 200) throw new Error(`This map is ${Math.round(size.x)} by ${Math.round(size.y)} cells. The largest a map can be here is 200 by 200.`);

  // Walls as segments in cell units, measured from the map's top left.
  const segments: [P, P][] = [];
  for (const group of [f.line_of_sight, f.objects_line_of_sight]) {
    for (const line of Array.isArray(group) ? group : []) {
      const pts = (Array.isArray(line) ? line : []).map(point).filter((p): p is P => !!p).map((p) => ({ x: p.x - origin.x, y: p.y - origin.y }));
      for (let i = 1; i < pts.length; i++) segments.push([pts[i - 1]!, pts[i]!]);
    }
  }
  if (segments.length > 50_000) throw new Error('This map has more wall lines than can be read');

  const walls = new Set<string>();
  const inMap = (x: number, y: number) => x >= 0 && y >= 0 && x < cols && y < rows;
  // 1. A wall that runs through the body of a cell blocks it. The outer fifth of a cell does not count, so a wall along an edge blocks neither side here.
  for (const [a, b] of segments) {
    const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) * 8));
    for (let i = 0; i <= steps; i++) {
      const x = a.x + ((b.x - a.x) * i) / steps, y = a.y + ((b.y - a.y) * i) / steps;
      const cx = Math.floor(x), cy = Math.floor(y);
      const fx = x - cx, fy = y - cy;
      if (inMap(cx, cy) && fx > 0.2 && fx < 0.8 && fy > 0.2 && fy < 0.8) walls.add(`${cx},${cy}`);
    }
  }
  // 2. Which neighbouring cells a wall separates. Segments are bucketed by the cells they touch to keep this quick.
  const near = new Map<string, [P, P][]>();
  for (const s of segments) {
    const [a, b] = s;
    for (let y = Math.floor(Math.min(a.y, b.y)) - 1; y <= Math.floor(Math.max(a.y, b.y)) + 1; y++) {
      for (let x = Math.floor(Math.min(a.x, b.x)) - 1; x <= Math.floor(Math.max(a.x, b.x)) + 1; x++) {
        if (!inMap(x, y)) continue;
        const k = `${x},${y}`;
        if (!near.has(k)) near.set(k, []);
        near.get(k)!.push(s);
      }
    }
  }
  const cut = (x: number, y: number, nx: number, ny: number) => {
    const a = { x: x + 0.5, y: y + 0.5 }, b = { x: nx + 0.5, y: ny + 0.5 };
    return (near.get(`${x},${y}`) ?? []).some(([c, d]) => crosses(a, b, c, d));
  };
  // 3. Rooms: groups of open cells you can walk between without crossing a wall.
  const room = new Int32Array(cols * rows).fill(-1);
  const sizes: number[] = [];
  const edge: boolean[] = [];
  for (let start = 0; start < cols * rows; start++) {
    if (room[start] !== -1 || walls.has(`${start % cols},${Math.floor(start / cols)}`)) continue;
    const id = sizes.length;
    let count = 0, touches = false;
    const queue = [start];
    room[start] = id;
    while (queue.length) {
      const at = queue.pop()!;
      const x = at % cols, y = Math.floor(at / cols);
      count++;
      if (x === 0 || y === 0 || x === cols - 1 || y === rows - 1) touches = true;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const nx = x + dx, ny = y + dy;
        if (!inMap(nx, ny) || room[ny * cols + nx] !== -1 || walls.has(`${nx},${ny}`) || cut(x, y, nx, ny)) continue;
        room[ny * cols + nx] = id;
        queue.push(ny * cols + nx);
      }
    }
    sizes.push(count);
    edge.push(touches);
  }
  // 4. Floor is where the doors and lights are. Failing those, it is the largest room that does not run off the picture, or simply the largest.
  // A door joins the walkable space on its two sides, so both count as floor.
  const portals: P[] = [];
  for (const raw of Array.isArray(f.portals) ? f.portals : []) {
    const at = point(raw?.position), a = point(raw?.bounds?.[0]), b = point(raw?.bounds?.[1]);
    if (!at) continue;
    const length = a && b ? Math.hypot(b.x - a.x, b.y - a.y) : 0;
    if (a && b && length) portals.push({ x: at.x - ((b.y - a.y) / length) * 0.5, y: at.y + ((b.x - a.x) / length) * 0.5 }, { x: at.x + ((b.y - a.y) / length) * 0.5, y: at.y - ((b.x - a.x) / length) * 0.5 });
    else portals.push(at);
  }
  const doors = Array.isArray(f.portals) ? f.portals.filter((p: any) => point(p?.position)).length : 0;
  const lights = (Array.isArray(f.lights) ? f.lights : []).map((l: any) => point(l?.position)).filter((p: P | null): p is P => !!p);
  const floor = new Set<number>();
  const mark = (p: P, reach: number) => {
    const cx = Math.floor(p.x - origin.x), cy = Math.floor(p.y - origin.y);
    for (let y = cy - reach; y <= cy + reach; y++) for (let x = cx - reach; x <= cx + reach; x++) if (inMap(x, y) && room[y * cols + x]! >= 0) floor.add(room[y * cols + x]!);
  };
  portals.forEach((p: P) => mark(p, 0));
  lights.forEach((p: P) => mark(p, 0));
  if (!floor.size && sizes.length) {
    const order = sizes.map((n, i) => i).sort((a, b) => sizes[b]! - sizes[a]!);
    floor.add(order.find((i) => !edge[i]) ?? order[0]!);
  }
  // 5. Along the edge of the floor, the cell on the far side of a wall is blocked. Walls between two floors become thin walls on the edge between the cells.
  const edges = new Set<string>();
  if (segments.length) {
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const here = room[y * cols + x]!;
        if (here < 0 || !floor.has(here)) continue;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
          const nx = x + dx, ny = y + dy;
          if (!inMap(nx, ny) || !cut(x, y, nx, ny)) continue;
          const there = room[ny * cols + nx]!;
          if (there >= 0 && !floor.has(there)) walls.add(`${nx},${ny}`);
          else if (there >= 0 && (dx === 1 || dy === 1)) edges.add(dx === 1 ? `${nx},${ny},w` : `${nx},${ny},n`);
        }
      }
    }
  }
  const image = typeof f.image === 'string' && f.image.length > 100 ? f.image.replace(/^data:[^,]*,/, '') : null;
  const mime = !image ? '' : image.startsWith('/9j/') ? 'image/jpeg' : image.startsWith('UklGR') ? 'image/webp' : 'image/png';
  return { cols, rows, walls: [...walls], edges: [...edges], image: image ? { mime, base64: image } : null, doors, lights: lights.length, thin: edges.size };
}
