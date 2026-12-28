import { useEffect, useState, useSyncExternalStore } from 'react';
import { loopRegion, playbackOffset, type NowPlaying, type Track } from '@campaign-forge/core';
import { api, onLiveEvent, uploadAudio } from './api';
import { useAction } from './App';
import type { PanelProps } from './Campaign';

type Status = 'off' | 'waiting' | 'quiet' | 'loading' | 'playing' | 'error';
type Settings = Pick<Track, 'url' | 'volume' | 'loop' | 'loopStart' | 'loopEnd' | 'fadeIn' | 'fadeOut'>;
interface Voice { key: string; source: AudioBufferSourceNode; gain: GainNode; fadeOut: number }

/**
 * Plays the campaign's track in this browser. Tracks are decoded into memory and played through
 * Web Audio, because that is what makes loop points exact and fades smooth.
 */
class Player {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  /** The table's music sits under its own gain so a preview can duck it. */
  private table: GainNode | null = null;
  private buffers = new Map<string, Promise<AudioBuffer>>();
  private voice: Voice | null = null;
  private previewVoice: Voice | null = null;
  /** Sound effects in the air right now. */
  private effects = new Set<Voice>();
  private wanted = '';
  private last: { audio: NowPlaying; track: Track | undefined } | null = null;
  private listeners = new Set<() => void>();
  private volume = 1;
  status: Status = 'off';
  previewing: string | null = null;

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  private set(status: Status) {
    this.status = status;
    this.listeners.forEach((fn) => fn());
  }

  get started() { return !!this.ctx; }

  /** Browsers only let sound start from a click or key press, so this must be called from one. */
  start() {
    if (!this.ctx) {
      this.ctx = new AudioContext();
      this.master = this.ctx.createGain();
      this.table = this.ctx.createGain();
      this.table.connect(this.master).connect(this.ctx.destination);
      this.master.gain.value = this.volume;
    }
    void this.ctx.resume();
    if (this.last) void this.play(this.last.audio, this.last.track);
    else this.set('quiet');
  }

  /** Sound off: stop at once and let go of the audio device. */
  stop() {
    for (const v of [this.voice, this.previewVoice, ...this.effects]) if (v) this.fade(v, 0.05);
    this.effects.clear();
    this.voice = this.previewVoice = null;
    this.previewing = null;
    this.wanted = '';
    const ctx = this.ctx;
    this.ctx = this.master = this.table = null;
    this.buffers.clear();
    if (ctx) setTimeout(() => void ctx.close(), 200);
    this.set('off');
  }

  /** The person turned sound on in an earlier visit; it starts at their first click. */
  wait() {
    if (!this.ctx) this.set('waiting');
  }

  setVolume(volume: number) {
    this.volume = volume;
    if (this.ctx && this.master) this.master.gain.setTargetAtTime(volume, this.ctx.currentTime, 0.05);
  }

  private load(url: string): Promise<AudioBuffer> {
    const ctx = this.ctx!;
    let buffer = this.buffers.get(url);
    if (!buffer) {
      buffer = fetch(url).then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error('missing')))).then((bytes) => ctx.decodeAudioData(bytes));
      this.buffers.set(url, buffer);
      buffer.catch(() => this.buffers.delete(url));
    }
    return buffer;
  }

  private fade(voice: Voice, seconds: number) {
    const now = this.ctx!.currentTime, end = now + Math.max(0.03, seconds);
    voice.gain.gain.cancelScheduledValues(now);
    voice.gain.gain.setValueAtTime(voice.gain.gain.value, now);
    voice.gain.gain.linearRampToValueAtTime(0, end);
    voice.source.onended = null;
    voice.source.stop(end + 0.05);
  }

  /** Starts `settings` at `offset` seconds into the file, fading in. Schedules the fade-out of a track that will end by itself. */
  private begin(buffer: AudioBuffer, settings: Settings, level: number, offset: number, fadeIn: number, out: GainNode, key: string): Voice {
    const ctx = this.ctx!, now = ctx.currentTime;
    const source = ctx.createBufferSource();
    const gain = ctx.createGain();
    source.buffer = buffer;
    this.tune(source, settings, buffer.duration);
    const up = Math.max(0.03, fadeIn);
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(level, now + up);
    if (!settings.loop) {
      const left = buffer.duration - offset, down = Math.min(settings.fadeOut, Math.max(0, left - up));
      if (down > 0.03) {
        gain.gain.setValueAtTime(level, now + left - down);
        gain.gain.linearRampToValueAtTime(0, now + left);
      }
    }
    source.connect(gain).connect(out);
    source.start(0, offset);
    return { key, source, gain, fadeOut: settings.fadeOut };
  }

  private tune(source: AudioBufferSourceNode, settings: Settings, duration: number) {
    const { start, end } = loopRegion(settings, duration);
    source.loop = settings.loop;
    source.loopStart = start;
    source.loopEnd = end;
  }

  /** Makes this browser match what the table is listening to. Safe to call again whenever anything changes. */
  async play(audio: NowPlaying, track: Track | undefined) {
    this.last = { audio, track };
    if (!this.ctx) return;
    const key = audio.trackId && track ? `${track.id}:${audio.startedAt}` : '';
    const level = track ? audio.volume ?? track.volume : 0;
    if (this.voice && this.voice.key === key && track) {
      // Same play; its settings may have been edited. Volume and loop points apply as it plays.
      this.voice.gain.gain.setTargetAtTime(level, this.ctx.currentTime, 0.15);
      this.voice.fadeOut = track.fadeOut;
      if (this.voice.source.buffer) this.tune(this.voice.source, track, this.voice.source.buffer.duration);
      return;
    }
    if (this.wanted === key && key) return;
    this.wanted = key;
    if (this.voice) this.fade(this.voice, audio.fadeOut ?? this.voice.fadeOut);
    this.voice = null;
    if (!key || !track) return this.set('quiet');
    this.set('loading');
    let buffer: AudioBuffer;
    try {
      buffer = await this.load(track.url);
    } catch {
      if (this.wanted === key) this.set('error');
      return;
    }
    if (this.wanted !== key || !this.ctx || !this.table) return;
    const elapsed = (Date.now() - audio.startedAt) / 1000;
    const offset = playbackOffset(track, buffer.duration, elapsed);
    if (offset === null) return this.set('quiet');
    // Someone arriving in the middle of a track gets a short fade, not the track's slow entrance.
    const voice = this.begin(buffer, track, level, offset, elapsed > 3 ? 0.5 : audio.fadeIn ?? track.fadeIn, this.table, key);
    voice.source.onended = () => {
      if (this.voice !== voice) return;
      this.voice = null;
      this.set('quiet');
    };
    this.voice = voice;
    this.set('playing');
  }

  /** Plays a track once, over the music and over any other effects, leaving them all alone. */
  async effect(track: Track, volume: number | null) {
    if (!this.ctx) return;
    const ctx = this.ctx;
    let buffer: AudioBuffer;
    try {
      buffer = await this.load(track.url);
    } catch {
      return;
    }
    if (this.ctx !== ctx || !this.table) return;
    // A runaway script should not be able to stack sounds without end: the oldest gives way.
    if (this.effects.size >= MAX_EFFECTS) {
      const oldest = this.effects.values().next().value!;
      this.fade(oldest, 0.05);
      this.effects.delete(oldest);
    }
    const voice = this.begin(buffer, { ...track, loop: false }, volume ?? track.volume, 0, track.fadeIn, this.table, track.id);
    voice.source.onended = () => void this.effects.delete(voice);
    this.effects.add(voice);
  }

  /** Plays a track in this browser only, with settings that may not be saved yet. The table's music steps back meanwhile. */
  async preview(id: string, settings: Settings, from: 'start' | 'loop') {
    if (!this.ctx) this.start();
    this.endPreview();
    this.previewing = id;
    this.set(this.status);
    let buffer: AudioBuffer;
    try {
      buffer = await this.load(settings.url);
    } catch {
      this.previewing = null;
      this.set(this.status);
      throw new Error('This file could not be played. It may be damaged, or in a format this browser does not support.');
    }
    if (this.previewing !== id || !this.ctx || !this.master || !this.table) return;
    const { end } = loopRegion(settings, buffer.duration);
    const offset = from === 'loop' ? Math.max(0, end - 4) : 0;
    this.table.gain.setTargetAtTime(0, this.ctx.currentTime, 0.1);
    const voice = this.begin(buffer, settings, settings.volume, offset, from === 'loop' ? 0.05 : settings.fadeIn, this.master, id);
    voice.source.onended = () => this.previewVoice === voice && this.endPreview();
    this.previewVoice = voice;
  }

  endPreview(fadeOut?: number) {
    if (this.previewVoice && this.ctx) this.fade(this.previewVoice, fadeOut ?? 0.1);
    this.previewVoice = null;
    this.previewing = null;
    if (this.ctx && this.table) this.table.gain.setTargetAtTime(1, this.ctx.currentTime, 0.2);
    this.set(this.status);
  }
}

const MAX_EFFECTS = 12;
const player = new Player();
const PREF = 'campaign-forge-sound';
interface Pref { on: boolean; volume: number }
function readPref(): Pref {
  try {
    const p = JSON.parse(localStorage.getItem(PREF) ?? '{}');
    return { on: p.on !== false, volume: typeof p.volume === 'number' && p.volume >= 0 && p.volume <= 1 ? p.volume : 0.8 };
  } catch {
    return { on: true, volume: 0.8 };
  }
}

const usePlayer = () => {
  useSyncExternalStore(player.subscribe, () => `${player.status}:${player.previewing}`);
  return player;
};

/** The top bar's sound control: this person's own on/off and volume, and for game masters, what the table hears. */
export function SoundControl({ snap, base }: PanelProps) {
  const [pref, setPref] = useState(readPref);
  const { status } = usePlayer();
  const { error, busy, run } = useAction();
  const { audio } = snap.campaign;
  const track = snap.tracks.find((t) => t.id === audio.trackId);
  const isGm = snap.role === 'gm';
  const tracks = byName(snap.tracks).filter((t) => t.kind === 'music');
  const effects = byName(snap.tracks).filter((t) => t.kind === 'effect');
  const save = (next: Pref) => {
    setPref(next);
    try {
      localStorage.setItem(PREF, JSON.stringify(next));
    } catch { /* private browsing: the choice lasts for this visit */ }
  };

  // Sound that was on in an earlier visit starts at the first click or key press, as browsers require.
  useEffect(() => {
    if (!pref.on || player.started) return;
    player.wait();
    const go = () => player.start();
    addEventListener('pointerdown', go, { once: true });
    addEventListener('keydown', go, { once: true });
    return () => {
      removeEventListener('pointerdown', go);
      removeEventListener('keydown', go);
    };
  }, [pref.on]);
  useEffect(() => player.setVolume(pref.volume), [pref.volume]);
  useEffect(() => {
    void player.play(audio, track);
  }, [audio.trackId, audio.startedAt, audio.volume, track?.volume, track?.loop, track?.loopStart, track?.loopEnd, track?.fadeOut, track?.url]);
  // Sound effects are moments: played as they arrive, never replayed from history.
  useEffect(() => onLiveEvent((e) => {
    if (e.type === 'audio.effect' && e.campaignId === snap.campaign.id && e.payload?.track) void player.effect(e.payload.track, e.payload.volume ?? null);
  }), [snap.campaign.id]);
  // Leaving the campaign ends its music.
  useEffect(() => () => player.stop(), [snap.campaign.id]);

  const label = status === 'off' ? 'Sound off'
    : status === 'loading' ? `Loading ${track?.name ?? 'music'}…`
    : status === 'error' ? 'Music could not be played'
    : track && (status === 'playing' || status === 'waiting') ? track.name
    : 'Quiet';
  const play = (path: string, body: object = {}) => run(() => api('POST', `${base}/audio/${path}`, body));

  return (
    <details className="clock sound">
      <summary title="Music and ambience">{label}</summary>
      <div className="clock-menu stack">
        <label className="check">
          <input type="checkbox" checked={pref.on} onChange={(e) => { save({ ...pref, on: e.target.checked }); if (e.target.checked) player.start(); else player.stop(); }} />
          Play this campaign’s music and sound effects
        </label>
        <label>Your volume
          <input type="range" min={0} max={1} step={0.05} value={pref.volume} disabled={!pref.on} onChange={(e) => save({ ...pref, volume: Number(e.target.value) })} />
        </label>
        <p className="muted">These two are yours alone. {status === 'waiting' && 'Sound starts when you first click or press a key. '}
          {status === 'error' && 'The file may be damaged or in a format this browser cannot play. '}
          {track ? `The table is listening to “${track.name}”.` : 'Nothing is playing at the table.'}
        </p>
        {isGm && (
          <>
            <h3>Play for everyone</h3>
            {error && <p className="error" role="alert">{error}</p>}
            {tracks.length === 0
              ? <p className="muted">No music yet. <a href={`#/c/${snap.campaign.id}/settings`}>Add audio in Settings.</a></p>
              : (
                <ul className="track-pick">
                  {tracks.map((t) => (
                    <li key={t.id}><button type="button" aria-pressed={t.id === audio.trackId} disabled={busy} onClick={() => play('play', { track: t.id, restart: t.id === audio.trackId })}>{t.name}</button></li>
                  ))}
                </ul>
              )}
            <div className="row">
              <button type="button" disabled={busy || !audio.trackId} onClick={() => play('stop')}>Stop the music</button>
              <button type="button" disabled={busy} onClick={() => play('ambience')}>Back to the map’s ambience</button>
            </div>
            {effects.length > 0 && (
              <>
                <h3>Sound effects</h3>
                <ul className="effect-pick">
                  {effects.map((t) => <li key={t.id}><button type="button" onClick={() => play('effect', { track: t.id })}>{t.name}</button></li>)}
                </ul>
              </>
            )}
            <p className="muted">Sound effects play once, over the music. Each map can have its own ambience (Map settings), and scripts can use audio.play and audio.effect. <a href={`#/c/${snap.campaign.id}/settings`}>Tune tracks in Settings.</a></p>
          </>
        )}
      </div>
    </details>
  );
}

const byName = (tracks: Track[]) => [...tracks].sort((a, b) => a.name.localeCompare(b.name));
const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
/** How long a file is, read from its header without downloading all of it. */
function useDuration(url: string): number | null {
  const [duration, setDuration] = useState<number | null>(null);
  useEffect(() => {
    const el = new Audio();
    el.preload = 'metadata';
    el.onloadedmetadata = () => Number.isFinite(el.duration) && setDuration(el.duration);
    el.src = url;
    return () => {
      el.onloadedmetadata = null;
      el.removeAttribute('src');
    };
  }, [url]);
  return duration;
}

/** One track's settings. Preview plays what is in the form, saved or not, in this browser only. */
function TrackEditor({ track, base, playing }: { track: Track; base: string; playing: boolean }) {
  const music = track.kind === 'music';
  const [name, setName] = useState(track.name);
  const [volume, setVolume] = useState(track.volume);
  const [loop, setLoop] = useState(track.loop);
  const [loopStart, setLoopStart] = useState(String(track.loopStart || ''));
  const [loopEnd, setLoopEnd] = useState(track.loopEnd === null ? '' : String(track.loopEnd));
  const [fadeIn, setFadeIn] = useState(track.fadeIn);
  const [fadeOut, setFadeOut] = useState(track.fadeOut);
  const [saved, setSaved] = useState(false);
  const { error, busy, run } = useAction();
  const { previewing } = usePlayer();
  const duration = useDuration(track.url);
  const settings = { name, volume, loop: music && loop, loopStart: Number(loopStart) || 0, loopEnd: Number(loopEnd) > 0 ? Number(loopEnd) : null, fadeIn, fadeOut };
  const dirty = (Object.keys(settings) as (keyof typeof settings)[]).some((k) => settings[k] !== track[k]);
  const beyond = duration !== null && ((settings.loopEnd ?? 0) > duration || settings.loopStart >= duration);
  const preview = (from: 'start' | 'loop') => run(() => player.preview(track.id, { ...settings, url: track.url }, from));
  const seconds = (label: string, value: number, set: (n: number) => void, hint: string) => (
    <label title={hint}>{label}<input type="number" min={0} max={60} step={0.5} value={value} onChange={(e) => set(Math.max(0, Number(e.target.value)))} /></label>
  );

  return (
    <li className="track">
      <form className="stack" onSubmit={(e) => { e.preventDefault(); setSaved(false); run(() => api('PATCH', `${base}/tracks/${track.id}`, settings)).then(setSaved); }}>
        <div className="row">
          <label className="grow">Name<input value={name} onChange={(e) => setName(e.target.value)} /></label>
          <span className="muted track-length">{duration === null ? '' : `${clock(duration)} long`}{playing && <span className="tag">playing now</span>}</span>
        </div>
        <label>Volume, {Math.round(volume * 100)}%
          <input type="range" min={0} max={1} step={0.05} value={volume} onChange={(e) => setVolume(Number(e.target.value))} />
        </label>
        <div className="row">
          <label>Plays as
            <select value={track.kind} disabled={busy || playing} title={playing ? 'Stop the music before changing this' : ''}
              onChange={(e) => run(() => api('PATCH', `${base}/tracks/${track.id}`, e.target.value === 'effect' ? { kind: 'effect', loop: false } : { kind: 'music' }))}>
              <option value="music">Music or ambience</option>
              <option value="effect">A sound effect</option>
            </select>
          </label>
          {seconds('Fade in, seconds', fadeIn, setFadeIn, 'How long the track takes to reach full volume when it starts')}
          {seconds('Fade out, seconds', fadeOut, setFadeOut, 'How long it takes to fall silent when it stops or another track replaces it')}
        </div>
        {music && <label className="check"><input type="checkbox" checked={loop} onChange={(e) => setLoop(e.target.checked)} />Loop until something else plays</label>}
        {music && loop && (
          <>
            <div className="row">
              <label>Loop back to, seconds<input type="number" min={0} step="any" value={loopStart} placeholder="0, the start" onChange={(e) => setLoopStart(e.target.value)} /></label>
              <label>Loop back from, seconds<input type="number" min={0} step="any" value={loopEnd} placeholder={duration === null ? 'the end' : `${duration.toFixed(2)}, the end`} onChange={(e) => setLoopEnd(e.target.value)} /></label>
            </div>
            <p className="muted">
              Everything before the first point plays once, as an intro. Leave both empty to loop the whole file.
              {beyond && <strong> These points are past the end of the file, so the whole file will loop.</strong>}
            </p>
          </>
        )}
        {error && <p className="error" role="alert">{error}</p>}
        <div className="row">
          <button className="primary" disabled={busy || !dirty}>Save</button>
          {previewing === track.id
            ? <button type="button" onClick={() => player.endPreview(fadeOut)}>Stop preview</button>
            : <button type="button" onClick={() => preview('start')}>Preview</button>}
          {music && loop && <button type="button" onClick={() => preview('loop')} title="Plays the last few seconds before the loop point, then the jump back">Hear the loop join</button>}
          {saved && !dirty && <span className="ok" role="status">Saved</span>}
          <span className="spacer" />
          <button type="button" disabled={busy || dirty} title={dirty ? 'Save your changes first' : ''} onClick={() => run(() => (music ? api('POST', `${base}/audio/play`, { track: track.id, restart: true }) : api('POST', `${base}/audio/effect`, { track: track.id })))}>Play for everyone</button>
          <button type="button" className="danger" disabled={busy}
            onClick={() => confirm(music ? `Delete "${track.name}"? Maps that use it as ambience will go quiet.` : `Delete "${track.name}"?`) && run(() => api('DELETE', `${base}/tracks/${track.id}`))}>Delete</button>
        </div>
      </form>
    </li>
  );
}

/** The campaign's music and sound effects. Game masters only. */
export function TrackSettings({ snap, base }: PanelProps) {
  const { error, busy, run } = useAction();
  const add = (kind: Track['kind'], files: FileList | null) => files?.length && run(async () => {
    for (const file of [...files]) {
      const assetId = await uploadAudio(base, file);
      await api('POST', `${base}/tracks`, { assetId, kind, name: file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim().slice(0, 80) || 'Track' });
    }
  });
  const upload = (kind: Track['kind'], label: string) => (
    <div className="row">
      <label className="file-button">{busy ? 'Uploading…' : label}
        <input type="file" multiple accept="audio/*,.mp3,.ogg,.oga,.wav,.flac,.m4a,.aac" disabled={busy} onChange={(e) => { add(kind, e.target.files); e.target.value = ''; }} />
      </label>
      <span className="muted">MP3, OGG, WAV, FLAC or M4A, up to 25 MB each.</span>
    </div>
  );
  const list = (kind: Track['kind']) => (
    <ul className="tracks">
      {byName(snap.tracks).filter((t) => t.kind === kind).map((t) => <TrackEditor key={`${t.id}:${t.kind}`} track={t} base={base} playing={t.id === snap.campaign.audio.trackId} />)}
    </ul>
  );
  return (
    <section>
      <h2>Music and ambience</h2>
      <p className="muted">
        One piece of music or ambience plays at a time, for everyone at the table. Give a map its ambience in Map settings, pick a track
        from the sound menu in the top bar, or let a script change it, for example when someone walks into the boss room. Players only
        ever learn the name of the track that is playing.
      </p>
      {error && <p className="error" role="alert">{error}</p>}
      {upload('music', 'Add music or ambience')}
      {list('music')}
      <h2>Sound effects</h2>
      <p className="muted">
        A sound effect plays once, over the music, without interrupting it: a door, a thunderclap, a roar. Several can sound at once.
        Play them from the sound menu, or from a script with audio.effect.
      </p>
      {upload('effect', 'Add sound effects')}
      {list('effect')}
    </section>
  );
}
