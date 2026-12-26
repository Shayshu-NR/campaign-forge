// Simple enemy behaviour. At the start of every round, each token whose sheet has kind "monster"
// takes one step towards the nearest player character, going around walls and other tokens.
export {};

on('round.started', () => {
  const map = maps.active();
  if (!map) return;
  const all = tokens.list(map.id);
  const kindOf = (entityId: string | null) => (entityId ? entities.get(entityId).kind : null);
  const prey = all.filter((t) => kindOf(t.entityId) === 'character');
  if (!prey.length) return;
  const blocked = new Set([...map.walls, ...all.map((t) => `${t.x},${t.y}`)]);

  for (const monster of all.filter((t) => kindOf(t.entityId) === 'monster')) {
    const distance = (x: number, y: number) => Math.min(...prey.map((p) => Math.max(Math.abs(p.x - x), Math.abs(p.y - y))));
    let best = { x: monster.x, y: monster.y, d: distance(monster.x, monster.y) };
    if (best.d <= 1) continue; // already adjacent
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const [x, y] = [monster.x + dx, monster.y + dy];
      if (x < 0 || y < 0 || x >= map.cols || y >= map.rows || blocked.has(`${x},${y}`)) continue;
      const d = distance(x, y);
      if (d < best.d) best = { x, y, d };
    }
    if (best.x === monster.x && best.y === monster.y) continue;
    blocked.delete(`${monster.x},${monster.y}`);
    blocked.add(`${best.x},${best.y}`);
    tokens.move(monster.id, best.x, best.y);
  }
});
