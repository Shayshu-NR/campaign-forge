// Procedural maps. "!cave" fills the map on the table with a cave carved by a cellular automaton;
// "!cave 0.5" makes it denser. Run it again for a different cave.
export {};

command('cave', (args, ctx) => {
  if (ctx.role !== 'gm') return;
  const map = maps.active();
  if (!map) return chat.whisperGm('Put a map on the table first.');
  const density = Number(args[0]) || 0.42;
  const { cols, rows } = map;

  let grid: boolean[][] = [];
  for (let y = 0; y < rows; y++) {
    grid.push([]);
    for (let x = 0; x < cols; x++) grid[y]!.push(x === 0 || y === 0 || x === cols - 1 || y === rows - 1 || Math.random() < density);
  }
  const wallAt = (x: number, y: number) => x < 0 || y < 0 || x >= cols || y >= rows || grid[y]![x]!;
  for (let pass = 0; pass < 4; pass++) {
    grid = grid.map((row, y) => row.map((_, x) => {
      let neighbours = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if ((dx || dy) && wallAt(x + dx, y + dy)) neighbours++;
      return neighbours >= 5;
    }));
  }

  const walls: [number, number][] = [];
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) if (grid[y]![x]) walls.push([x, y]);
  maps.removeWalls(map.id, map.walls);
  maps.addWalls(map.id, walls);
  chat.whisperGm(`Carved a cave with ${cols * rows - walls.length} open cells.`);
});
