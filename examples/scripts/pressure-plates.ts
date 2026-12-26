// Traps on the map. A game master places one with "!trap 5 4 2d6" (x, y, damage)
// and anything with a sheet that steps on that cell takes the damage.
export {};

type Trap = { mapId: string; x: number; y: number; damage: string };

command('trap', (args, ctx) => {
  if (ctx.role !== 'gm') return chat.send('Only the game master can set traps.');
  const map = maps.active();
  const [x, y] = [Number(args[0]), Number(args[1])];
  if (!map || !Number.isInteger(x) || !Number.isInteger(y)) return chat.whisperGm('Usage: !trap <x> <y> [damage dice]');
  const traps = state.get<Trap[]>('traps') ?? [];
  traps.push({ mapId: map.id, x, y, damage: args[2] ?? '2d6' });
  state.set('traps', traps);
  chat.whisperGm(`Trap armed at ${x},${y} on ${map.name}.`);
});

on('token.moved', (e) => {
  const { token } = e.payload;
  const traps = state.get<Trap[]>('traps') ?? [];
  const hit = traps.find((t) => t.mapId === token.mapId && t.x === token.x && t.y === token.y);
  if (!hit || !token.entityId) return;

  const target = entities.get(token.entityId);
  const damage = roll(hit.damage, { label: `Trap hits ${target.name}` }).total;
  const hp = typeof target.data.hp === 'number' ? target.data.hp : 0;
  entities.update(target.id, { data: { hp: Math.max(0, hp - damage) } });
  chat.send(`${target.name} triggers a trap and takes ${damage} damage.`);
  // A sprung trap is spent.
  state.set('traps', traps.filter((t) => t !== hit));
});
