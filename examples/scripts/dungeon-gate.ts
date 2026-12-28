/// <reference path="../../sdk/campaign-forge.d.ts" />
// A gate, the lever that opens it, and a pressure plate that punishes the careless.
//
// Before using it, on the map (Areas tool):
//   - "Gate": the cells of the gate, painted with a tile that blocks movement (Tiles tool).
//   - "Lever": one cell, shown to players, clickable, within 1 cell.
//   - "Pressure plate": the trapped cells. Leave it hidden from players.
// Change the names below to match your tiles.
const closedTile = 'Wooden door';
const openTile = 'Open door';

area('Lever', {
  click: (event) => {
    const { mapId, token } = event.payload;
    const gate = maps.area(mapId, 'Gate');
    if (!gate) return log('There is no area called "Gate" on this map');
    // The gate remembers which way it is, so the lever works both ways.
    const open = state.get('gateOpen') === true;
    maps.setTiles(mapId, gate.cells, open ? closedTile : openTile);
    state.set('gateOpen', !open);
    chat.send(`${token?.label ?? 'Someone'} pulls the lever. The gate ${open ? 'slams shut' : 'grinds open'}.`);
  },
});

area('Pressure plate', {
  enter: (event) => {
    const { token, party } = event.payload;
    // Monsters know where not to step.
    if (!token || !party) return;
    const save = roll('1d20', { label: `${token.label}: dodge the darts` }).total;
    if (save >= 13) return chat.send(`${token.label} hears a click and throws themselves flat. The darts miss.`);
    const damage = roll('2d4', { label: 'Poison darts' }).total;
    chat.send(`Darts hiss out of the wall. ${token.label} takes ${damage} damage.`);
    if (token.entityId) {
      const sheet = entities.get(token.entityId);
      const hp = Number(sheet.data.hp);
      if (Number.isFinite(hp)) entities.update(sheet.id, { data: { hp: Math.max(0, hp - damage) } });
    }
  },
});
