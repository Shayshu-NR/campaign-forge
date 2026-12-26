// Effects with a duration. "!burn Nyx 3 1d6" sets Nyx on fire for three of their turns;
// the damage is rolled and applied at the start of each one.
export {};

type Effect = { entityId: string; name: string; dice: string; turns: number };

command('burn', (args, ctx) => {
  if (ctx.role !== 'gm') return;
  const target = entities.find(args[0] ?? '');
  if (!target) return chat.whisperGm(`No sheet is called "${args[0]}".`);
  const effects = state.get<Effect[]>('effects') ?? [];
  effects.push({ entityId: target.id, name: 'Burning', dice: args[2] ?? '1d6', turns: Number(args[1]) || 3 });
  state.set('effects', effects);
  chat.send(`${target.name} is burning.`);
});

on('turn.started', (e) => {
  const who = e.payload.combatant;
  if (!who?.entityId) return;
  const remaining: Effect[] = [];
  for (const effect of state.get<Effect[]>('effects') ?? []) {
    if (effect.entityId !== who.entityId) {
      remaining.push(effect);
      continue;
    }
    const target = entities.get(effect.entityId);
    const damage = roll(effect.dice, { label: `${effect.name} on ${target.name}` }).total;
    const hp = typeof target.data.hp === 'number' ? target.data.hp : 0;
    entities.update(target.id, { data: { hp: Math.max(0, hp - damage) } });
    if (effect.turns > 1) remaining.push({ ...effect, turns: effect.turns - 1 });
    else chat.send(`${target.name} is no longer ${effect.name.toLowerCase()}.`);
  }
  state.set('effects', remaining);
});

on('combat.ended', () => state.set('effects', []));
