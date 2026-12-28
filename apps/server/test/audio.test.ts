import { describe, expect, it } from 'vitest';
import { useServer, type Client } from './helpers.js';

const { server, table } = useServer();

/** A second of silence as a real WAV file. */
function wav(seconds = 1): Buffer {
  const rate = 8000, samples = rate * seconds;
  const b = Buffer.alloc(44 + samples * 2);
  b.write('RIFF', 0, 'latin1'); b.writeUInt32LE(36 + samples * 2, 4); b.write('WAVE', 8, 'latin1');
  b.write('fmt ', 12, 'latin1'); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36, 'latin1'); b.writeUInt32LE(samples * 2, 40);
  return b;
}
const upload = async (who: Client, base: string, bytes: Buffer, type = 'audio/wav') => {
  const r = await server.app.inject({ method: 'POST', url: `${base}/assets`, payload: bytes, headers: { authorization: `Bearer ${who.token}`, 'content-type': type } });
  return { status: r.statusCode, body: r.json() };
};
const addTrack = async (gm: Client, base: string, name: string, settings: object = {}) => {
  const file = await upload(gm, base, wav());
  expect(file.status).toBe(200);
  const made = await gm.call('POST', `${base}/tracks`, { assetId: file.body.id, name, ...settings });
  expect(made.status).toBe(200);
  return made.body;
};
const playing = async (who: Client, base: string) => (await who.call('GET', base)).body.campaign.audio.trackId;

describe('audio uploads', () => {
  it('accept real audio from game masters and serve it back', async () => {
    const { gm, player, base } = await table();
    const file = await upload(gm, base, wav());
    expect(file.status).toBe(200);
    const served = await server.app.inject({ method: 'GET', url: file.body.url });
    expect(served.headers['content-type']).toBe('audio/wav');
    expect(served.rawPayload.length).toBe(wav().length);
    // The type comes from the bytes: an MP3 header is audio whatever it is called, and text is not.
    expect((await upload(gm, base, Buffer.concat([Buffer.from('ID3'), Buffer.alloc(64)]), 'audio/whatever')).status).toBe(200);
    expect((await upload(gm, base, Buffer.from('<script>alert(1)</script>'), 'audio/mpeg')).status).toBe(415);
    expect((await upload(player, base, wav())).status).toBe(403);
  });
});

describe('tracks', () => {
  it('keep volume, loop points and fades, and refuse settings that make no sense', async () => {
    const { gm, player, base } = await table();
    const boss = await addTrack(gm, base, 'Boss theme', { volume: 0.6, loopStart: 8, loopEnd: 40.5, fadeIn: 0.5, fadeOut: 6 });
    expect(boss).toMatchObject({ name: 'Boss theme', volume: 0.6, loop: true, loopStart: 8, loopEnd: 40.5, fadeIn: 0.5, fadeOut: 6 });
    expect(boss.url).toMatch(/^\/api\/assets\/[0-9a-f]{32}$/);

    const changed = await gm.call('PATCH', `${base}/tracks/${boss.id}`, { volume: 0.25, loop: false, loopEnd: null });
    expect(changed.body).toMatchObject({ name: 'Boss theme', volume: 0.25, loop: false, loopStart: 8, loopEnd: null, fadeOut: 6 });

    for (const bad of [{ volume: 1.5 }, { volume: -0.1 }, { fadeIn: 500 }, { loopStart: 10, loopEnd: 5 }, { name: '' }, { fadeOut: 'slow' }])
      expect((await gm.call('PATCH', `${base}/tracks/${boss.id}`, bad)).status, JSON.stringify(bad)).toBe(400);
    // A track needs an uploaded audio file from this campaign; an image will not do.
    expect((await gm.call('POST', `${base}/tracks`, { assetId: 'f'.repeat(32), name: 'Ghost' })).status).toBe(400);
    expect((await player.call('PATCH', `${base}/tracks/${boss.id}`, { volume: 1 })).status).toBe(403);
    expect((await player.call('POST', `${base}/audio/play`, { track: 'Boss theme' })).status).toBe(403);
  });

  it('play for the whole table, and players learn only the track that is playing', async () => {
    const { gm, player, base } = await table();
    const cave = await addTrack(gm, base, 'Cave drips');
    await addTrack(gm, base, 'The mayor is the dragon');
    expect((await gm.call('GET', base)).body.tracks).toHaveLength(2);
    expect((await player.call('GET', base)).body.tracks).toEqual([]);

    const started = (await gm.call('POST', `${base}/audio/play`, { track: 'cave DRIPS', volume: 0.5, fadeIn: 1, fadeOut: 3 })).body;
    expect(started).toMatchObject({ trackId: cave.id, volume: 0.5, fadeIn: 1, fadeOut: 3, track: { name: 'Cave drips' } });
    expect(started.startedAt).toBeGreaterThan(Date.now() - 5000);
    const seen = (await player.call('GET', base)).body;
    expect(seen.campaign.audio.trackId).toBe(cave.id);
    expect(seen.tracks.map((t: any) => t.name)).toEqual(['Cave drips']);
    const events = (await player.call('GET', `${base}/events`)).body.filter((e: any) => e.type.startsWith('audio.') || e.type.startsWith('track.'));
    expect(events.map((e: any) => [e.type, e.payload.track?.name])).toEqual([['audio.changed', 'Cave drips']]);

    // Asking for what is already playing changes nothing; restart starts it over.
    const again = (await gm.call('POST', `${base}/audio/play`, { track: cave.id })).body;
    expect(again.startedAt).toBe(started.startedAt);
    await new Promise((r) => setTimeout(r, 5));
    expect((await gm.call('POST', `${base}/audio/play`, { track: cave.id, restart: true })).body.startedAt).toBeGreaterThan(started.startedAt);
    // Editing the playing track reaches players, so a volume change is heard at once.
    await gm.call('PATCH', `${base}/tracks/${cave.id}`, { volume: 0.1 });
    expect((await player.call('GET', `${base}/events`)).body.at(-1)).toMatchObject({ type: 'track.saved', payload: { track: { volume: 0.1 } } });

    expect((await gm.call('POST', `${base}/audio/stop`, { fadeOut: 8 })).body).toMatchObject({ trackId: null, fadeOut: 8 });
    expect(await playing(player, base)).toBeNull();
    expect((await gm.call('POST', `${base}/audio/play`, { track: 'No such tune' })).status).toBe(404);
  });

  it('follow the map on the table', async () => {
    const { gm, base, map } = await table();
    const cave = await addTrack(gm, base, 'Cave drips');
    const town = await addTrack(gm, base, 'Market day');
    // Giving the map on the table an ambience starts it.
    expect((await gm.call('PATCH', `${base}/maps/${map.id}`, { ambienceTrackId: cave.id })).body.ambienceTrackId).toBe(cave.id);
    expect(await playing(gm, base)).toBe(cave.id);
    const village = (await gm.call('POST', `${base}/maps`, { name: 'Village', ambienceTrackId: town.id })).body;
    const wilds = (await gm.call('POST', `${base}/maps`, { name: 'Wilds' })).body;
    expect(await playing(gm, base)).toBe(cave.id);

    await gm.call('PATCH', base, { activeMapId: village.id });
    expect(await playing(gm, base)).toBe(town.id);
    // The game master overrides it by hand, then goes back to the map's own ambience.
    await gm.call('POST', `${base}/audio/play`, { track: cave.id });
    expect((await gm.call('POST', `${base}/audio/ambience`, {})).body.trackId).toBe(town.id);
    // A map without ambience is quiet.
    await gm.call('PATCH', base, { activeMapId: wilds.id });
    expect(await playing(gm, base)).toBeNull();
    expect((await gm.call('PATCH', `${base}/maps/${wilds.id}`, { ambienceTrackId: 'nope' })).status).toBe(404);
  });

  it('go quiet and leave no loose ends when a track is deleted', async () => {
    const { gm, base, map } = await table();
    const cave = await addTrack(gm, base, 'Cave drips');
    await gm.call('PATCH', `${base}/maps/${map.id}`, { ambienceTrackId: cave.id });
    expect(await playing(gm, base)).toBe(cave.id);
    expect((await gm.call('DELETE', `${base}/tracks/${cave.id}`)).status).toBe(200);
    const after = (await gm.call('GET', base)).body;
    expect(after.campaign.audio.trackId).toBeNull();
    expect(after.tracks).toEqual([]);
    expect(after.maps[0].ambienceTrackId).toBeNull();
    expect((await server.app.inject({ method: 'GET', url: cave.url })).statusCode).toBe(404);
  });

  it('travel with an export, pointing at the same uploaded file', async () => {
    const { gm, base, map } = await table();
    const cave = await addTrack(gm, base, 'Cave drips', { loopStart: 2, loopEnd: 9, volume: 0.4 });
    await gm.call('PATCH', `${base}/maps/${map.id}`, { ambienceTrackId: cave.id });
    const file = (await gm.call('GET', `${base}/export`)).body;
    const copy = (await gm.call('POST', '/api/campaigns/import', file)).body;
    const snap = (await gm.call('GET', `/api/campaigns/${copy.id}`)).body;
    expect(snap.tracks).toMatchObject([{ name: 'Cave drips', loopStart: 2, loopEnd: 9, volume: 0.4, assetId: cave.assetId }]);
    expect(snap.tracks[0].id).not.toBe(cave.id);
    expect(snap.maps[0].ambienceTrackId).toBe(snap.tracks[0].id);
    expect(snap.campaign.audio.trackId).toBe(snap.tracks[0].id);
  });
});

describe('sound effects', () => {
  it('play over the music without changing it, for everyone', async () => {
    const { gm, player, base } = await table();
    const cave = await addTrack(gm, base, 'Cave drips');
    const creak = await addTrack(gm, base, 'Door creak', { kind: 'effect' });
    // An effect starts out as a one-shot with no fades; music as a gentle loop.
    expect(creak).toMatchObject({ kind: 'effect', loop: false, fadeIn: 0, fadeOut: 0 });
    expect(cave).toMatchObject({ kind: 'music', loop: true, fadeIn: 2, fadeOut: 2 });
    expect((await gm.call('POST', `${base}/tracks`, { assetId: creak.assetId, name: 'Odd', kind: 'jingle' })).status).toBe(400);

    const started = (await gm.call('POST', `${base}/audio/play`, { track: cave.id })).body;
    expect((await gm.call('POST', `${base}/audio/effect`, { track: 'door creak', volume: 0.4 })).body).toMatchObject({ track: { id: creak.id }, volume: 0.4 });
    expect((await gm.call('POST', `${base}/audio/effect`, { track: creak.id })).body.volume).toBeNull();
    // The music is untouched.
    expect((await gm.call('GET', `${base}/audio`)).body).toMatchObject({ trackId: cave.id, startedAt: started.startedAt });
    // Players are sent the effect with everything needed to play it, but it does not join what they hold.
    const heard = (await player.call('GET', `${base}/events`)).body.filter((e: any) => e.type === 'audio.effect');
    expect(heard.map((e: any) => [e.payload.track.name, e.payload.track.url, e.payload.volume])).toEqual([['Door creak', creak.url, 0.4], ['Door creak', creak.url, null]]);
    expect((await player.call('GET', base)).body.tracks.map((t: any) => t.name)).toEqual(['Cave drips']);

    // Turning a map's ambience into a sound effect takes it off the map.
    const { map } = { map: (await gm.call('GET', base)).body.maps[0] };
    await gm.call('PATCH', `${base}/maps/${map.id}`, { ambienceTrackId: cave.id });
    expect((await gm.call('PATCH', `${base}/tracks/${cave.id}`, { kind: 'effect' })).body.kind).toBe('effect');
    expect((await gm.call('GET', base)).body.maps[0].ambienceTrackId).toBeNull();
    expect((await player.call('POST', `${base}/audio/effect`, { track: creak.id })).status).toBe(403);
    expect((await gm.call('POST', `${base}/audio/effect`, { track: 'No such sound' })).status).toBe(404);
    expect((await gm.call('POST', `${base}/audio/effect`, { track: creak.id, volume: 3 })).status).toBe(400);
  });

  it('can be played by scripts', async () => {
    const { gm, player, base, map } = await table();
    const cave = await addTrack(gm, base, 'Cave drips');
    await addTrack(gm, base, 'Trap click', { kind: 'effect' });
    await gm.call('POST', `${base}/audio/play`, { track: cave.id });
    const token = (await gm.call('POST', `${base}/tokens`, { mapId: map.id, label: 'Nyx', x: 1, y: 1 })).body;
    await gm.call('POST', `${base}/scripts`, {
      name: 'Trap', source: `
        on('token.moved', (e) => { if (e.payload.token.x === 4 && e.payload.token.y === 4) audio.effect('Trap click', { volume: 0.7 }); });
        on('audio.effect', (e) => chat.send('Heard ' + e.payload.track.name + ' at ' + e.payload.volume));
      `,
    });
    await gm.call('PATCH', `${base}/tokens/${token.id}`, { x: 3, y: 4 });
    await gm.call('PATCH', `${base}/tokens/${token.id}`, { x: 4, y: 4 });
    const events = (await player.call('GET', `${base}/events`)).body;
    expect(events.filter((e: any) => e.type === 'audio.effect')).toHaveLength(1);
    expect(events.at(-1).payload.text).toBe('Heard Trap click at 0.7');
    expect(await playing(gm, base)).toBe(cave.id);
  });
});

describe('scripts and audio', () => {
  it('change the music when someone steps into the boss room, and back when they leave', async () => {
    const { gm, player, base, map } = await table();
    const cave = await addTrack(gm, base, 'Cave drips');
    const boss = await addTrack(gm, base, 'Boss theme');
    await gm.call('PATCH', `${base}/maps/${map.id}`, { ambienceTrackId: cave.id });
    const hero = (await player.call('POST', `${base}/entities`, { name: 'Nyx' })).body;
    const token = (await gm.call('POST', `${base}/tokens`, { mapId: map.id, label: 'Nyx', entityId: hero.id, x: 1, y: 1 })).body;
    const script = await gm.call('POST', `${base}/scripts`, {
      name: 'Boss room', source: `
        const room = { x: 6, y: 6, w: 4, h: 4 };
        const inside = (t) => t.x >= room.x && t.x < room.x + room.w && t.y >= room.y && t.y < room.y + room.h;
        on('token.moved', (e) => {
          const anyone = tokens.list(e.payload.token.mapId).some((t) => t.entityId && inside(t));
          if (anyone) audio.play('Boss theme', { fadeIn: 0.5, fadeOut: 4, volume: 0.9 });
          else audio.ambience({ fadeOut: 6 });
        });
        command('music', () => chat.send(audio.tracks().map((t) => t.name).join(', ') + ' | now: ' + (audio.current().track?.name ?? 'nothing')));
        command('hush', () => { audio.stop({ fadeOut: 1 }); });
      `,
    });
    expect(script.status).toBe(200);

    await player.call('PATCH', `${base}/tokens/${token.id}`, { x: 3, y: 3 });
    expect(await playing(player, base)).toBe(cave.id);
    await player.call('PATCH', `${base}/tokens/${token.id}`, { x: 7, y: 7 });
    const now = (await gm.call('GET', `${base}/audio`)).body;
    expect(now).toMatchObject({ trackId: boss.id, volume: 0.9, fadeIn: 0.5, fadeOut: 4 });
    // Another step inside the room does not start the music over.
    await player.call('PATCH', `${base}/tokens/${token.id}`, { x: 8, y: 7 });
    expect((await gm.call('GET', `${base}/audio`)).body.startedAt).toBe(now.startedAt);
    // The player hears it: they now hold the boss track, and only that one.
    expect((await player.call('GET', base)).body.tracks.map((t: any) => t.name)).toEqual(['Boss theme']);

    await player.call('PATCH', `${base}/tokens/${token.id}`, { x: 2, y: 2 });
    expect((await gm.call('GET', `${base}/audio`)).body).toMatchObject({ trackId: cave.id, fadeOut: 6 });

    await gm.call('POST', `${base}/chat`, { text: '!music' });
    const said = (await gm.call('GET', base)).body.log.at(-1).payload.text;
    expect(said).toBe('Boss theme, Cave drips | now: Cave drips');
    await gm.call('POST', `${base}/chat`, { text: '!hush' });
    expect(await playing(gm, base)).toBeNull();
  });

  it('do not let a player\'s script take over the music', async () => {
    const { gm, player, base } = await table();
    await addTrack(gm, base, 'Boss theme');
    const script = (await player.call('POST', `${base}/scripts`, { name: 'DJ', source: `command('dj', () => { audio.play('Boss theme'); });` })).body;
    await gm.call('POST', `${base}/scripts/${script.id}/review`, { status: 'approved' });
    await player.call('POST', `${base}/chat`, { text: '!dj' });
    expect(await playing(gm, base)).toBeNull();
  });
});
