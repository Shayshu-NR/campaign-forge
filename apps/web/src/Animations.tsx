import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ANIMATION_PRESETS, animationLength, MAX_STEPS, STEP_TYPES, timeline, type Animation, type AnimationStep, type StepType } from '@campaign-forge/core';
import { api, onLiveEvent } from './api';
import { useAction } from './App';
import type { PanelProps } from './Campaign';

// ---- aiming -------------------------------------------------------------------------------
// An ability that needs a target waits here between the click on the sheet and the click on the map.

export interface Aim { entityId: string; entityName: string; ability: string; advantage?: 'advantage' | 'disadvantage' }
let aim: Aim | null = null;
const aimListeners = new Set<() => void>();
export function setAim(next: Aim | null) {
  aim = next;
  aimListeners.forEach((fn) => fn());
}
// Walking away from the table drops the aim.
addEventListener('hashchange', () => aim && !/\/table(\/|$)/.test(location.hash) && setAim(null));
export const useAim = () => useSyncExternalStore((fn) => (aimListeners.add(fn), () => void aimListeners.delete(fn)), () => aim);

// ---- drawing ------------------------------------------------------------------------------

type Point = { px: number; py: number };
const clamp = (n: number) => Math.min(1, Math.max(0, n));
const easeOut = (p: number) => 1 - (1 - p) ** 3;
const lerp = (a: Point, b: Point, p: number): Point => ({ px: a.px + (b.px - a.px) * p, py: a.py + (b.py - a.py) * p });
const calm = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

function Step({ step, p, from, to, still }: { step: AnimationStep; p: number; from: Point; to: Point; still: boolean }) {
  const { color, size } = step;
  const at = step.at === 'from' ? from : to;
  const fade = 1 - p;
  if (step.type === 'beam' || (step.type === 'projectile' && still)) {
    // People who asked for less motion get a line that fades, in place of something flying.
    const width = step.type === 'beam' ? size : size / 2;
    return (
      <g opacity={Math.min(1, p * 8) * fade} strokeLinecap="round">
        <line x1={from.px} y1={from.py} x2={to.px} y2={to.py} stroke={color} strokeWidth={width} opacity="0.55" />
        <line x1={from.px} y1={from.py} x2={to.px} y2={to.py} stroke="#fff" strokeWidth={width / 3} opacity="0.85" />
      </g>
    );
  }
  if (step.type === 'projectile') {
    const here = lerp(from, to, p);
    const tail = step.trail ? [1, 2, 3, 4, 5, 6].map((i) => ({ at: lerp(from, to, Math.max(0, p - i * 0.035)), i })) : [];
    return (
      <g>
        {tail.map(({ at: t, i }) => <circle key={i} cx={t.px} cy={t.py} r={(size / 2) * (1 - i / 8)} fill={color} opacity={0.32 * (1 - i / 7)} />)}
        <circle cx={here.px} cy={here.py} r={size / 2} fill={color} opacity="0.5" />
        <circle cx={here.px} cy={here.py} r={size / 3.2} fill={color} />
        <circle cx={here.px} cy={here.py} r={size / 7} fill="#fff" opacity="0.9" />
      </g>
    );
  }
  if (step.type === 'burst') {
    const r = size * (still ? 1 : easeOut(p));
    return (
      <g opacity={fade}>
        <circle cx={at.px} cy={at.py} r={r} fill={color} opacity="0.55" />
        <circle cx={at.px} cy={at.py} r={r * 0.62} fill={color} opacity="0.6" />
        <circle cx={at.px} cy={at.py} r={r * 0.28} fill="#fff" opacity={0.7 * fade} />
      </g>
    );
  }
  if (step.type === 'ring') return <circle cx={at.px} cy={at.py} r={size * (still ? 1 : easeOut(p))} fill="none" stroke={color} strokeWidth={0.05 + 0.14 * fade} opacity={fade} />;
  const swell = Math.sin(Math.PI * p);
  return (
    <g opacity={swell}>
      <circle cx={at.px} cy={at.py} r={size} fill={color} opacity="0.18" />
      <circle cx={at.px} cy={at.py} r={size * 0.66} fill={color} opacity="0.28" />
      <circle cx={at.px} cy={at.py} r={size * 0.33} fill={color} opacity="0.5" />
    </g>
  );
}

/** One animation, `t` seconds in. Drawn in map units, inside an SVG. */
export function Effect({ steps, t, from, to }: { steps: AnimationStep[]; t: number; from: Point; to: Point }) {
  const still = calm();
  return (
    <g className="effect">
      {timeline(steps).map(({ step, start }, i) => (t >= start && t < start + step.duration ? <Step key={i} step={step} p={clamp((t - start) / step.duration)} from={from} to={to} still={still} /> : null))}
    </g>
  );
}

interface Playing { key: number; steps: AnimationStep[]; from: Point; to: Point; startedAt: number }
let playKey = 0;

/** Redraws every frame while anything is playing, and drops what has finished. */
function usePlayback() {
  const [playing, setPlaying] = useState<Playing[]>([]);
  const [now, setNow] = useState(0);
  useEffect(() => {
    if (!playing.length) return;
    let frame = requestAnimationFrame(function tick() {
      const t = performance.now();
      setNow(t);
      setPlaying((list) => (list.some((a) => t - a.startedAt >= animationLength(a.steps) * 1000) ? list.filter((a) => t - a.startedAt < animationLength(a.steps) * 1000) : list));
      frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [playing.length > 0]);
  const play = (steps: AnimationStep[], from: Point, to: Point, delay = 0) => {
    setNow(performance.now());
    // A script in a loop should not be able to bury the map: the oldest give way.
    setPlaying((list) => [...list.slice(-23), { key: ++playKey, steps, from, to, startedAt: performance.now() + delay * 1000 }]);
  };
  const drawn = playing.map((a) => <Effect key={a.key} steps={a.steps} t={(now - a.startedAt) / 1000} from={a.from} to={a.to} />);
  return { play, drawn, clear: () => setPlaying([]) };
}

/** The animations playing on one map, as they arrive. Goes inside the board's SVG. */
export function AnimationLayer({ campaignId, mapId }: { campaignId: string; mapId: string }) {
  const { play, drawn, clear } = usePlayback();
  useEffect(() => {
    clear();
    return onLiveEvent((e) => {
      const p = e.payload;
      if (e.type === 'animation.played' && e.campaignId === campaignId && p?.mapId === mapId && p.animation?.steps) play(p.animation.steps, p.from, p.to, Number(p.delay) || 0);
    });
  }, [campaignId, mapId]);
  return <g className="effects" aria-hidden="true">{drawn}</g>;
}

// ---- making them --------------------------------------------------------------------------

const BLANK: AnimationStep = { type: 'burst', color: '#ff8a1f', size: 2, duration: 0.6, at: 'to', trail: false, together: false };
const TYPE_LABEL: Record<StepType, string> = { projectile: 'Projectile', beam: 'Beam', burst: 'Burst', ring: 'Ring', glow: 'Glow' };
const STAGE = { width: 14, height: 5, from: { px: 2, py: 2.5 }, to: { px: 11, py: 2.5 } };

function Stage({ steps, run }: { steps: AnimationStep[]; run: number }) {
  const { play, drawn } = usePlayback();
  useEffect(() => {
    if (run) play(steps, STAGE.from, STAGE.to);
  }, [run]);
  return (
    <svg className="effect-stage" viewBox={`0 0 ${STAGE.width} ${STAGE.height}`} role="img" aria-label="Preview: the animation plays from the left marker to the right one">
      <defs><pattern id="stage-grid" width="1" height="1" patternUnits="userSpaceOnUse"><path d="M1 0H0V1" className="grid-line" /></pattern></defs>
      <rect width={STAGE.width} height={STAGE.height} className="board-bg" />
      <rect width={STAGE.width} height={STAGE.height} fill="url(#stage-grid)" />
      <circle cx={STAGE.from.px} cy={STAGE.from.py} r="0.41" className="stage-mark" />
      <path d={`M${STAGE.to.px - 0.3} ${STAGE.to.py}h0.6M${STAGE.to.px} ${STAGE.to.py - 0.3}v0.6`} className="stage-cross" />
      {drawn}
    </svg>
  );
}

function AnimationEditor({ animation, base, sounds }: { animation: Animation; base: string; sounds: string[] }) {
  const [name, setName] = useState(animation.name);
  const [steps, setSteps] = useState(animation.steps);
  const [sound, setSound] = useState(animation.sound);
  const [run, setRun] = useState(0);
  const { error, busy, run: act } = useAction();
  const [saved, setSaved] = useState(false);
  const first = useRef(true);
  // Show each change as it is made.
  useEffect(() => {
    if (first.current) return void (first.current = false);
    const timer = setTimeout(() => setRun((n) => n + 1), 250);
    return () => clearTimeout(timer);
  }, [steps]);
  const dirty = name !== animation.name || sound !== animation.sound || JSON.stringify(steps) !== JSON.stringify(animation.steps);
  const set = (i: number, patch: Partial<AnimationStep>) => setSteps(steps.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  const move = (i: number, by: number) => {
    const next = [...steps];
    [next[i], next[i + by]] = [next[i + by]!, next[i]!];
    setSteps(next.map((s, j) => (j === 0 ? { ...s, together: false } : s)));
  };
  const number = (i: number, key: 'size' | 'duration', label: string, max: number) => (
    <label>{label}
      <input type="number" min="0.05" max={max} step="0.05" value={steps[i]![key]} onChange={(e) => set(i, { [key]: Number(e.target.value) })} />
    </label>
  );

  return (
    <li className="track animation">
      <form className="stack" onSubmit={(e) => { e.preventDefault(); act(() => api('PATCH', `${base}/animations/${animation.id}`, { name, steps, sound })).then((ok) => { setSaved(ok); if (ok) setTimeout(() => setSaved(false), 2000); }); }}>
        <div className="row">
          <label className="grow">Name<input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} required /></label>
          <label>Sound
            <select value={sound} onChange={(e) => setSound(e.target.value)}>
              <option value="">None</option>
              {[...new Set([...sounds, ...(sound ? [sound] : [])])].map((s) => <option key={s}>{s}</option>)}
            </select>
          </label>
        </div>
        <Stage steps={steps} run={run} />
        <ol className="steps">
          {steps.map((s, i) => (
            <li key={i} className="step">
              <div className="row">
                <label>Step {i + 1}
                  <select value={s.type} title={STEP_TYPES[s.type]} onChange={(e) => set(i, { type: e.target.value as StepType, trail: false })}>
                    {(Object.keys(STEP_TYPES) as StepType[]).map((t) => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}
                  </select>
                </label>
                <label>Colour<input type="color" value={s.color} onChange={(e) => set(i, { color: e.target.value })} /></label>
                {number(i, 'size', s.type === 'projectile' || s.type === 'beam' ? 'Width, cells' : 'Reach, cells', 30)}
                {number(i, 'duration', 'Seconds', 10)}
                {s.type !== 'projectile' && s.type !== 'beam' && (
                  <label>Where
                    <select value={s.at} onChange={(e) => set(i, { at: e.target.value as 'from' | 'to' })}>
                      <option value="to">At the target</option>
                      <option value="from">At the start</option>
                    </select>
                  </label>
                )}
              </div>
              <div className="row">
                {s.type === 'projectile' && <label className="check"><input type="checkbox" checked={s.trail} onChange={(e) => set(i, { trail: e.target.checked })} />Leave a trail</label>}
                {i > 0 && <label className="check"><input type="checkbox" checked={s.together} onChange={(e) => set(i, { together: e.target.checked })} />Start with step {i}</label>}
                <span className="spacer" />
                <button type="button" disabled={i === 0} onClick={() => move(i, -1)} aria-label={`Move step ${i + 1} earlier`}>Earlier</button>
                <button type="button" disabled={i === steps.length - 1} onClick={() => move(i, 1)} aria-label={`Move step ${i + 1} later`}>Later</button>
                <button type="button" disabled={steps.length === 1} onClick={() => setSteps(steps.filter((_, j) => j !== i).map((x, j) => (j === 0 ? { ...x, together: false } : x)))} aria-label={`Remove step ${i + 1}`}>Remove</button>
              </div>
            </li>
          ))}
        </ol>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="row">
          <button className="primary" disabled={busy || !dirty}>Save animation</button>
          <button type="button" onClick={() => setRun((n) => n + 1)}>Play preview</button>
          <button type="button" disabled={steps.length >= MAX_STEPS} onClick={() => setSteps([...steps, BLANK])}>Add a step</button>
          {saved && <span className="ok" role="status">Saved</span>}
          {dirty && !saved && <span className="muted">Not saved yet</span>}
          <span className="spacer" />
          <button type="button" className="danger" disabled={busy}
            onClick={() => confirm(`Delete "${animation.name}"? Abilities that use it will stop showing it.`) && act(() => api('DELETE', `${base}/animations/${animation.id}`))}>Delete</button>
        </div>
      </form>
    </li>
  );
}

/** The campaign's animations. Game masters only. */
export function AnimationSettings({ snap, base }: PanelProps) {
  const { error, busy, run } = useAction();
  const [preset, setPreset] = useState(ANIMATION_PRESETS[0]!.name);
  const taken = new Set(snap.animations.map((a) => a.name.toLowerCase()));
  const add = () => run(() => {
    const chosen = ANIMATION_PRESETS.find((p) => p.name === preset);
    const stem = chosen?.name ?? 'New animation';
    let name = stem;
    for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${stem} ${n}`;
    return api('POST', `${base}/animations`, { name, steps: chosen?.steps ?? [BLANK] });
  });
  const sounds = snap.tracks.filter((t) => t.kind === 'effect').map((t) => t.name).sort((a, b) => a.localeCompare(b));
  return (
    <section>
      <h2>Animations</h2>
      <p className="muted">
        An animation is a short effect drawn on the map for everyone: a fireball flying from a character to where it lands, a bolt of
        lightning, a healing glow. Give one to an ability on a sheet and it plays when the ability is used, or play it from a script
        with animations.play.
      </p>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="row">
        <label>Start from
          <select value={preset} onChange={(e) => setPreset(e.target.value)}>
            {ANIMATION_PRESETS.map((p) => <option key={p.name}>{p.name}</option>)}
            <option value="">A blank animation</option>
          </select>
        </label>
        <button type="button" disabled={busy} onClick={add}>Add animation</button>
      </div>
      <ul className="tracks">
        {[...snap.animations].sort((a, b) => a.name.localeCompare(b.name)).map((a) => <AnimationEditor key={a.id} animation={a} base={base} sounds={sounds} />)}
      </ul>
    </section>
  );
}
