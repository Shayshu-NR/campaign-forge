export {};

// Changes the music when the party walks into the boss room, and puts the map's own ambience
// back when the last of them leaves.
//
// Before using it: upload a track in Settings and call it "Boss theme" (or change the name
// below), give the map an ambience in Map settings, and set `room` to the cells of your boss
// room. Scripts that play music need game master permissions.

const room = { x: 10, y: 3, width: 4, height: 4 };
const music = 'Boss theme';
// Optional: a sound effect track to play once as the party walks in, over the music. '' for none.
const sting = '';

const inRoom = (t: Token) => t.x >= room.x && t.x < room.x + room.width && t.y >= room.y && t.y < room.y + room.height;

on('token.moved', (event) => {
  // Only tokens that belong to a player count: a monster pacing its lair should not start the music.
  const party = tokens.list(event.payload.token.mapId).filter((t) => {
    const sheet = t.entityId ? entities.get(t.entityId) : null;
    return !!sheet?.ownerId;
  });
  if (party.some(inRoom)) {
    // The sting plays only on the step that starts the music, not on every step inside the room.
    if (sting && audio.current().track?.name !== music) audio.effect(sting);
    // Playing the track that is already playing does nothing, so this is safe on every step.
    audio.play(music, { fadeIn: 0.5, fadeOut: 4 });
  } else {
    audio.ambience({ fadeOut: 6 });
  }
});

// "!music Boss theme" plays any track by name; "!music" on its own stops the music.
command('music', (args) => {
  const name = args.join(' ');
  if (name) audio.play(name);
  else audio.stop({ fadeOut: 3 });
});
