/**
 * Music, ambience and sound effects. A track is an uploaded audio file plus how to play it: volume,
 * whether and where it loops, and how long it takes to fade in and out. A campaign plays one piece
 * of music or ambience at a time for everyone at the table, and any number of sound effects over it.
 */
export const TRACK_KINDS = ['music', 'effect'] as const;
export interface Track {
  id: string;
  campaignId: string;
  name: string;
  /**
   * 'music' is music or ambience: it plays until something replaces it. 'effect' is a sound effect:
   * it plays once, over the music, and several can sound at the same time.
   */
  kind: (typeof TRACK_KINDS)[number];
  /** The uploaded audio file. */
  assetId: string;
  url: string;
  /** 0 (silent) to 1 (as recorded). */
  volume: number;
  loop: boolean;
  /** Where a loop jumps back to, in seconds from the start. The part before it plays once, as an intro. */
  loopStart: number;
  /** Where a loop jumps back from, in seconds. Null means the end of the file. */
  loopEnd: number | null;
  /** Seconds to fade in when the track starts, and out when it stops or another replaces it. */
  fadeIn: number;
  fadeOut: number;
}

/** What the table is listening to. `trackId: null` is silence. */
export interface NowPlaying {
  trackId: string | null;
  /** When it started (milliseconds since 1970), so someone who joins late hears the same moment as everyone else. */
  startedAt: number;
  /** Overrides for this play only. Null means the track's own setting. */
  volume: number | null;
  fadeIn: number | null;
  /** How long the track that was playing before takes to fade out. Null means that track's own setting. */
  fadeOut: number | null;
}
export const SILENCE: NowPlaying = { trackId: null, startedAt: 0, volume: null, fadeIn: null, fadeOut: null };

export const MAX_FADE_SECONDS = 60;

/** The part of a file that repeats, given how long the file really is. Loop points outside the file fall back to its ends. */
export function loopRegion(track: Pick<Track, 'loopStart' | 'loopEnd'>, duration: number): { start: number; end: number } {
  const end = track.loopEnd !== null && track.loopEnd > 0 && track.loopEnd < duration ? track.loopEnd : duration;
  const start = track.loopStart > 0 && track.loopStart < end ? track.loopStart : 0;
  return { start, end };
}

/**
 * Where in the file a track is, `elapsed` seconds after it started: straight through the intro,
 * then round and round the loop. Null when a track that does not loop has finished.
 */
export function playbackOffset(track: Pick<Track, 'loop' | 'loopStart' | 'loopEnd'>, duration: number, elapsed: number): number | null {
  if (!(duration > 0)) return null;
  const t = Math.max(0, elapsed);
  if (!track.loop) return t < duration ? t : null;
  const { start, end } = loopRegion(track, duration);
  return t < end ? t : start + ((t - start) % (end - start));
}
