/**
 * How a token moves across the map. Every token moves smoothly by default; a token can choose a
 * different style and speed, and pictures to show while it walks in each direction.
 *
 * A picture is one image, or a strip of equal frames side by side that plays as an animation.
 * An animated GIF or WebP works too, as a single frame.
 */
export const MOVE_STYLES = {
  slide: 'Glide to the new place',
  hop: 'Hop there in an arc',
  blink: 'Fade out and reappear there',
  none: 'Jump there at once',
} as const;
export type MoveStyle = keyof typeof MOVE_STYLES;

export const DIRECTIONS = ['down', 'up', 'left', 'right'] as const;
export type Direction = (typeof DIRECTIONS)[number];
/** 'idle' is shown while standing still. */
export const POSES = ['idle', ...DIRECTIONS] as const;
export type Pose = (typeof POSES)[number];

export interface Sprite {
  url: string;
  /** How many frames the image holds, side by side. 1 for a single picture. */
  frames: number;
  /** Frames per second. */
  fps: number;
}

export interface Motion {
  style: MoveStyle;
  /** Cells per second. */
  speed: number;
  sprites: Partial<Record<Pose, Sprite>>;
}

export const DEFAULT_MOTION: Motion = { style: 'slide', speed: 6, sprites: {} };
const MIN_SECONDS = 0.18, MAX_SECONDS = 1.6;

/** Checks and tidies a token's movement settings. Throws with a message for the person who set them. */
export function parseMotion(input: unknown): Motion {
  if (input === null || input === undefined || input === '') return DEFAULT_MOTION;
  if (typeof input !== 'object' || Array.isArray(input)) throw new Error('"motion" must be an object');
  const m = input as Record<string, unknown>;
  const style = m.style ?? 'slide';
  if (typeof style !== 'string' || !(style in MOVE_STYLES)) throw new Error(`"motion.style" must be one of ${Object.keys(MOVE_STYLES).join(', ')}`);
  const speed = m.speed ?? DEFAULT_MOTION.speed;
  if (typeof speed !== 'number' || !Number.isFinite(speed) || speed < 0.5 || speed > 60) throw new Error('"motion.speed" must be between 0.5 and 60 cells per second');
  const sprites: Motion['sprites'] = {};
  const given = (m.sprites ?? {}) as Record<string, unknown>;
  if (typeof given !== 'object' || Array.isArray(given)) throw new Error('"motion.sprites" must be an object');
  for (const [pose, raw] of Object.entries(given)) {
    if (raw === null || raw === undefined) continue;
    if (!(POSES as readonly string[]).includes(pose)) throw new Error(`"motion.sprites" can have ${POSES.join(', ')}, not "${pose}"`);
    const s = raw as Record<string, unknown>;
    if (typeof s.url !== 'string' || !s.url || s.url.length > 2000 || !/^(\/api\/assets\/|https?:\/\/)/.test(s.url)) throw new Error(`The ${pose} picture needs a "url" to an uploaded image or a web address`);
    const frames = s.frames ?? 1, fps = s.fps ?? 8;
    if (typeof frames !== 'number' || !Number.isInteger(frames) || frames < 1 || frames > 64) throw new Error(`The ${pose} picture's "frames" must be a whole number from 1 to 64`);
    if (typeof fps !== 'number' || !Number.isFinite(fps) || fps < 1 || fps > 30) throw new Error(`The ${pose} picture's "fps" must be between 1 and 30`);
    sprites[pose as Pose] = { url: s.url, frames, fps };
  }
  return { style: style as MoveStyle, speed, sprites };
}

/** Which way a move faces. A diagonal faces along whichever axis it covers more of, sideways on a tie. */
export function directionOf(dx: number, dy: number): Direction {
  if (Math.abs(dx) >= Math.abs(dy) && dx !== 0) return dx > 0 ? 'right' : 'left';
  return dy < 0 ? 'up' : 'down';
}

/** How long a move of `distance` cells takes, in seconds. Short hops are not instant and long ones do not drag. */
export function moveSeconds(motion: Motion, distance: number): number {
  if (motion.style === 'none' || distance <= 0) return 0;
  return Math.min(MAX_SECONDS, Math.max(MIN_SECONDS, distance / motion.speed));
}

/**
 * The picture for a pose. A missing left or right borrows the other one mirrored, so a single
 * side-on walk cycle is enough for both. `flip` says to mirror it.
 */
export function spriteFor(motion: Motion, pose: Pose): { sprite: Sprite; flip: boolean } | null {
  const own = motion.sprites[pose];
  if (own) return { sprite: own, flip: false };
  const other = pose === 'left' ? motion.sprites.right : pose === 'right' ? motion.sprites.left : undefined;
  return other ? { sprite: other, flip: true } : null;
}

/** Where a moving token is drawn, `p` (0 to 1) of the way through its move. Offsets are in cells. */
export function moveFrame(style: MoveStyle, p: number): { along: number; lift: number; opacity: number; scale: number } {
  const t = Math.min(1, Math.max(0, p));
  if (style === 'none') return { along: 1, lift: 0, opacity: 1, scale: 1 };
  if (style === 'blink') return t < 0.5 ? { along: 0, lift: 0, opacity: 1 - t * 2, scale: 1 - t * 0.6 } : { along: 1, lift: 0, opacity: t * 2 - 1, scale: 0.7 + (t - 0.5) * 0.6 };
  const eased = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
  if (style === 'hop') return { along: eased, lift: Math.sin(Math.PI * t) * 0.45, opacity: 1, scale: 1 + Math.sin(Math.PI * t) * 0.12 };
  return { along: eased, lift: 0, opacity: 1, scale: 1 };
}
