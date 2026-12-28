import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { directionOf, moveFrame, moveSeconds, MOVE_STYLES, POSES, spriteFor, type Direction, type Motion, type MoveStyle, type Pose, type Sprite, type Token } from '@campaign-forge/core';
import { api, uploadImage } from './api';
import { useAction } from './App';

type Point = { px: number; py: number };
const calm = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** One picture or a strip of frames, drawn to fill a token. A strip plays by stepping along it. */
/** A standing picture is drawn this many times the cell's width, and raised so that a point a sixth of the way up from its bottom edge rests on the middle of the cell. */
const STANDING_SCALE = 2, STANDING_LIFT = 0.66;

function SpriteImage({ sprite, flip, size, playing }: { sprite: Sprite; flip: boolean; size: number; playing: boolean }) {
  const run = playing && sprite.frames > 1;
  return (
    <svg x={-size / 2} y={-size / 2} width={size} height={size} viewBox="0 0 1 1" preserveAspectRatio="none" overflow="hidden" className="sprite">
      <g transform={flip ? 'translate(1 0) scale(-1 1)' : undefined}>
        <image href={sprite.url} width={sprite.frames} height="1" preserveAspectRatio="none"
          style={run ? { animation: `sprite-run ${sprite.frames / sprite.fps}s steps(${sprite.frames}) infinite`, ['--shift' as string]: `-${sprite.frames}px` } : undefined} />
      </g>
    </svg>
  );
}

/**
 * A token on the map. When its place changes it travels there in its own style instead of
 * jumping, showing its walking picture for that direction if it has one.
 */
export function TokenPiece({ token, at, className, showLight, standing = false, onPointerDown }: {
  token: Token; at: Point; className: string; showLight: boolean;
  /** On a map seen from an angle the token stands on its cell instead of lying in it. */
  standing?: boolean; onPointerDown: (e: PointerEvent) => void;
}) {
  // On an angled map the grid runs diagonally across the screen, so the four walking pictures are
  // the four diagonals: down is towards the viewer and right, left is towards the viewer and left,
  // up is away and left, right is away and right.
  const heading = (dx: number, dy: number): Direction => !standing ? directionOf(dx, dy) : dy >= 0 ? (dx >= 0 ? 'down' : 'left') : (dx < 0 ? 'up' : 'right');
  const [frame, setFrame] = useState({ ...at, lift: 0, opacity: 1, scale: 1 });
  const [moving, setMoving] = useState<Direction | null>(null);
  const [facing, setFacing] = useState<Direction | null>(null);
  const shown = useRef(at);
  const first = useRef(true);

  useEffect(() => {
    const from = shown.current;
    const distance = Math.hypot(at.px - from.px, at.py - from.py);
    const seconds = first.current || calm() ? 0 : moveSeconds(token.motion, distance);
    const wasFirst = first.current;
    first.current = false;
    if (distance > 0 && !wasFirst) setFacing(heading(at.px - from.px, at.py - from.py));
    if (!seconds) {
      shown.current = at;
      setFrame({ ...at, lift: 0, opacity: 1, scale: 1 });
      setMoving(null);
      return;
    }
    setMoving(heading(at.px - from.px, at.py - from.py));
    const started = performance.now();
    const style = token.motion.style;
    let raf = requestAnimationFrame(function tick(now) {
      const p = Math.min(1, (now - started) / (seconds * 1000));
      const f = moveFrame(style, p);
      shown.current = { px: from.px + (at.px - from.px) * f.along, py: from.py + (at.py - from.py) * f.along };
      setFrame({ ...shown.current, lift: f.lift, opacity: f.opacity, scale: f.scale });
      if (p < 1) raf = requestAnimationFrame(tick);
      else setMoving(null);
    });
    // A new move before this one ends carries on from wherever the token has got to.
    return () => cancelAnimationFrame(raf);
  }, [at.px, at.py]);

  const r = token.size / 2;
  // Walking: the picture for that direction. Standing: the idle picture. Failing either, the first
  // frame of the way it last walked, or of any picture it has, so a token with pictures never
  // drops back to a plain disc halfway through a walk.
  const lively = spriteFor(token.motion, moving ?? 'idle') ?? (moving ? spriteFor(token.motion, 'idle') : null);
  const still = lively ? null : spriteFor(token.motion, moving ?? facing ?? 'down') ?? POSES.map((pose) => spriteFor(token.motion, pose)).find(Boolean) ?? null;
  const picture = lively ?? still;

  return (
    <g transform={`translate(${frame.px} ${frame.py - frame.lift})`} opacity={frame.opacity} className={`${className} ${moving ? 'moving' : ''} ${picture ? 'sprited' : ''}`} onPointerDown={onPointerDown}>
      {token.light > 0 && showLight && <circle r={token.light + 0.5} className="light-ring" />}
      {standing && <ellipse rx={r * 0.9} ry={r * 0.45} className="token-foot" style={{ color: token.color }} />}
      {/* Standing, a disc is lifted onto its cell; a picture is drawn twice the size with its feet on the cell. */}
      <g transform={`translate(0 ${!standing ? 0 : picture ? -token.size * STANDING_LIFT : -r * 0.78}) scale(${frame.scale * (standing && picture ? STANDING_SCALE : 1)})`}>
        {picture ? (
          <>
            {/* The ring keeps selection and ownership visible under a picture that has no outline of its own. */}
            {!standing && <ellipse cy={r * 0.72} rx={r * 0.6} ry={r * 0.2} className="sprite-base" />}
            <SpriteImage sprite={picture.sprite} flip={picture.flip} size={token.size} playing={!still} />
            {/* A picture can be mostly empty space, so the whole cell is the handle. */}
            <rect x={-r} y={-r} width={token.size} height={token.size} className="sprite-hit" />
          </>
        ) : (
          <>
            <circle r={r * 0.82} fill={token.color} />
            {token.imageUrl
              ? <image href={token.imageUrl} x={-r * 0.82} y={-r * 0.82} width={r * 1.64} height={r * 1.64} preserveAspectRatio="xMidYMid slice" clipPath={`url(#clip-${token.id})`} />
              : <text className="token-initial" dy="0.35em" fontSize={r * 0.8}>{token.label.slice(0, 2)}</text>}
          </>
        )}
      </g>
      <text className="token-name" y={standing ? r * 0.45 + 0.34 : r + 0.32} fontSize="0.3">{token.label}</text>
    </g>
  );
}

const POSE_LABEL: Record<Pose, string> = { idle: 'Standing still', down: 'Walking down', up: 'Walking up', left: 'Walking left', right: 'Walking right' };

/** How one token moves: its style and speed, and a picture for each direction. */
export function MotionEditor({ token, base }: { token: Token; base: string }) {
  const { error, busy, run } = useAction();
  const motion = token.motion;
  const save = (next: Motion) => run(() => api('PATCH', `${base}/tokens/${token.id}`, { motion: next }));
  const setSprite = (pose: Pose, sprite: Sprite | null) => {
    const sprites = { ...motion.sprites };
    if (sprite) sprites[pose] = sprite;
    else delete sprites[pose];
    return save({ ...motion, sprites });
  };
  const count = Object.keys(motion.sprites).length;
  return (
    <details className="motion-editor">
      <summary>How {token.label} moves{count ? ` (${count} ${count === 1 ? 'picture' : 'pictures'})` : ''}</summary>
      <div className="stack">
        <div className="row">
          <label>Movement
            <select value={motion.style} disabled={busy} onChange={(e) => save({ ...motion, style: e.target.value as MoveStyle })}>
              {(Object.keys(MOVE_STYLES) as MoveStyle[]).map((s) => <option key={s} value={s}>{MOVE_STYLES[s]}</option>)}
            </select>
          </label>
          <label>Speed, cells a second
            <input type="number" min="0.5" max="60" step="0.5" defaultValue={motion.speed} key={motion.speed} disabled={motion.style === 'none'}
              onBlur={(e) => { const v = Math.min(60, Math.max(0.5, Number(e.target.value) || 6)); if (v !== motion.speed) save({ ...motion, speed: v }); }} />
          </label>
        </div>
        <p className="muted">
          Pictures are optional. Give one for a direction and it shows while the token walks that way; left and right mirror each other if
          you only give one. A picture can be a strip of equal frames side by side: say how many, and it plays as an animation.
        </p>
        <ul className="poses">
          {POSES.map((pose) => {
            const sprite = motion.sprites[pose];
            return (
              <li key={pose} className="row">
                <span className="pose-name">{POSE_LABEL[pose]}</span>
                {sprite && <span className="pose-thumb" style={{ backgroundImage: `url(${sprite.url})`, backgroundSize: `${sprite.frames * 100}% 100%` }} aria-hidden="true" />}
                <label className="file-button">{sprite ? 'Replace' : 'Add picture'}
                  <input type="file" accept="image/png,image/jpeg,image/gif,image/webp" disabled={busy} aria-label={`Picture for ${POSE_LABEL[pose].toLowerCase()}`}
                    onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) run(async () => { const url = await uploadImage(base, f); await api('PATCH', `${base}/tokens/${token.id}`, { motion: { ...motion, sprites: { ...motion.sprites, [pose]: { url, frames: sprite?.frames ?? 1, fps: sprite?.fps ?? 8 } } } }); }); }} />
                </label>
                {sprite && (
                  <>
                    <label className="inline">Frames
                      <input className="narrow" type="number" min="1" max="64" step="1" defaultValue={sprite.frames} key={`f${sprite.frames}`} aria-label={`Frames in the picture for ${POSE_LABEL[pose].toLowerCase()}`}
                        onBlur={(e) => { const v = Math.min(64, Math.max(1, Math.round(Number(e.target.value) || 1))); if (v !== sprite.frames) setSprite(pose, { ...sprite, frames: v }); }} />
                    </label>
                    <label className="inline">a second
                      <input className="narrow" type="number" min="1" max="30" step="1" defaultValue={sprite.fps} key={`s${sprite.fps}`} aria-label={`Frames a second for ${POSE_LABEL[pose].toLowerCase()}`}
                        onBlur={(e) => { const v = Math.min(30, Math.max(1, Number(e.target.value) || 8)); if (v !== sprite.fps) setSprite(pose, { ...sprite, fps: v }); }} />
                    </label>
                    <button type="button" disabled={busy} onClick={() => setSprite(pose, null)} aria-label={`Remove the picture for ${POSE_LABEL[pose].toLowerCase()}`}>Remove</button>
                  </>
                )}
              </li>
            );
          })}
        </ul>
        {error && <p className="error" role="alert">{error}</p>}
      </div>
    </details>
  );
}
