import { DEFAULT_PROGRESSION } from './progress.js';
import { describe, expect, it } from 'vitest';
import { loopRegion, playbackOffset, SILENCE, type Track } from './audio.js';
import { DEFAULT_CALENDAR } from './calendar.js';
import { applyEvent } from './state.js';
import { EMPTY_COMBAT, type GameEvent, type Snapshot } from './types.js';

const track = (over: Partial<Track> = {}): Track => ({
  id: 't1', campaignId: 'c', name: 'Cave drips', kind: 'music', assetId: 'a'.repeat(32), url: '/api/assets/a', volume: 0.8, loop: true, loopStart: 0, loopEnd: null, fadeIn: 2, fadeOut: 2, ...over,
});

describe('where a track is', () => {
  it('plays a plain loop round and round', () => {
    expect(playbackOffset(track(), 60, 10)).toBe(10);
    expect(playbackOffset(track(), 60, 130)).toBe(10);
  });

  it('plays the intro once, then stays inside the loop points', () => {
    const boss = track({ loopStart: 8, loopEnd: 40 });
    expect(loopRegion(boss, 60)).toEqual({ start: 8, end: 40 });
    expect(playbackOffset(boss, 60, 5)).toBe(5);
    expect(playbackOffset(boss, 60, 39)).toBe(39);
    expect(playbackOffset(boss, 60, 40)).toBe(8);
    expect(playbackOffset(boss, 60, 40 + 32 * 3 + 4)).toBe(12);
  });

  it('ignores loop points that fall outside the file', () => {
    expect(loopRegion(track({ loopStart: 90, loopEnd: 120 }), 60)).toEqual({ start: 0, end: 60 });
    expect(loopRegion(track({ loopStart: 10, loopEnd: 200 }), 60)).toEqual({ start: 10, end: 60 });
  });

  it('ends a track that does not loop', () => {
    const sting = track({ loop: false });
    expect(playbackOffset(sting, 12, 3)).toBe(3);
    expect(playbackOffset(sting, 12, 12)).toBeNull();
    expect(playbackOffset(sting, 0, 0)).toBeNull();
  });
});

describe('audio events', () => {
  const base: Snapshot = {
    campaign: { id: 'c', name: 'Test', description: '', system: '', activeMapId: null, calendar: DEFAULT_CALENDAR, progression: DEFAULT_PROGRESSION, combatRules: { hp: 'hp', hpMax: 'hp_max', tempHp: 'temp_hp', armor: 'ac', initiative: 'initiative' }, time: 0, audio: SILENCE },
    role: 'player', me: { id: 'u', username: 'u' }, members: [], entities: [], templates: [], sessions: [], tracks: [], animations: [], tiles: [], maps: [], tokens: [],
    combat: EMPTY_COMBAT, log: [], lastSeq: 0,
  };
  const ev = (seq: number, type: string, payload: unknown): GameEvent => ({ seq, campaignId: 'c', type, payload, actor: { type: 'system', id: 's', name: 's' }, ts: 0 });

  it('follow what is playing, learning the track as it starts', () => {
    const playing = { trackId: 't1', startedAt: 5, volume: null, fadeIn: null, fadeOut: 4 };
    let s = applyEvent(base, ev(1, 'audio.changed', { audio: playing, track: track() }));
    expect(s.campaign.audio).toEqual(playing);
    expect(s.tracks.map((t) => t.name)).toEqual(['Cave drips']);
    s = applyEvent(s, ev(2, 'track.saved', { track: track({ volume: 0.3 }) }));
    expect(s.tracks[0]!.volume).toBe(0.3);
    s = applyEvent(s, ev(3, 'audio.changed', { audio: { ...SILENCE, startedAt: 9 }, track: null }));
    expect(s.campaign.audio.trackId).toBeNull();
    s = applyEvent(s, ev(4, 'track.deleted', { id: 't1' }));
    expect(s.tracks).toEqual([]);
    // A sound effect plays and is gone: it changes neither what is playing nor what the player knows about.
    const before = s.campaign.audio;
    s = applyEvent(s, ev(5, 'audio.effect', { track: track({ id: 't2', name: 'Door creak', kind: 'effect' }), volume: null }));
    expect(s.campaign.audio).toBe(before);
    expect(s.tracks).toEqual([]);
    expect(s.lastSeq).toBe(5);
  });
});
