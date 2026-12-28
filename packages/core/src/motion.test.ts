import { describe, expect, it } from 'vitest';
import { DEFAULT_MOTION, directionOf, moveFrame, moveSeconds, parseMotion, spriteFor } from './motion.js';

describe('token movement', () => {
  it('defaults to a smooth slide', () => {
    expect(parseMotion(undefined)).toEqual({ style: 'slide', speed: 6, sprites: {} });
    expect(parseMotion({})).toEqual(DEFAULT_MOTION);
  });

  it('keeps valid settings and says what is wrong with the rest', () => {
    expect(parseMotion({ style: 'hop', speed: 3, sprites: { down: { url: '/api/assets/abc', frames: 4, fps: 10 }, up: { url: 'https://example.com/up.gif' }, left: null } })).toEqual({
      style: 'hop', speed: 3, sprites: { down: { url: '/api/assets/abc', frames: 4, fps: 10 }, up: { url: 'https://example.com/up.gif', frames: 1, fps: 8 } },
    });
    expect(() => parseMotion({ style: 'fly' })).toThrow(/motion.style/);
    expect(() => parseMotion({ speed: 0 })).toThrow(/motion.speed/);
    expect(() => parseMotion({ sprites: { sideways: { url: '/api/assets/a' } } })).toThrow(/not "sideways"/);
    expect(() => parseMotion({ sprites: { down: { url: 'javascript:alert(1)' } } })).toThrow(/down picture needs/);
    expect(() => parseMotion({ sprites: { down: { url: '/api/assets/a', frames: 0 } } })).toThrow(/frames/);
    expect(() => parseMotion({ sprites: { down: { url: '/api/assets/a', fps: 99 } } })).toThrow(/fps/);
    expect(() => parseMotion('fast')).toThrow(/must be an object/);
  });

  it('faces the way it mostly moves', () => {
    expect(directionOf(3, 0)).toBe('right');
    expect(directionOf(-1, 0)).toBe('left');
    expect(directionOf(0, -2)).toBe('up');
    expect(directionOf(0, 2)).toBe('down');
    expect(directionOf(2, -5)).toBe('up');
    expect(directionOf(-3, 3)).toBe('left');
  });

  it('takes time in proportion to distance, within limits', () => {
    expect(moveSeconds(DEFAULT_MOTION, 3)).toBe(0.5);
    expect(moveSeconds(DEFAULT_MOTION, 0.5)).toBe(0.18);
    expect(moveSeconds(DEFAULT_MOTION, 100)).toBe(1.6);
    expect(moveSeconds({ ...DEFAULT_MOTION, style: 'none' }, 5)).toBe(0);
    expect(moveSeconds({ ...DEFAULT_MOTION, speed: 2 }, 2)).toBe(1);
  });

  it('borrows the other side, mirrored, when only one sideways picture is given', () => {
    const right = { url: '/api/assets/r', frames: 4, fps: 8 };
    const motion = { ...DEFAULT_MOTION, sprites: { right } };
    expect(spriteFor(motion, 'right')).toEqual({ sprite: right, flip: false });
    expect(spriteFor(motion, 'left')).toEqual({ sprite: right, flip: true });
    expect(spriteFor(motion, 'up')).toBeNull();
    expect(spriteFor(motion, 'idle')).toBeNull();
  });

  it('starts where it was and ends where it is going, whatever the style', () => {
    for (const style of ['slide', 'hop', 'blink'] as const) {
      expect(moveFrame(style, 0), style).toMatchObject({ along: 0, lift: 0, opacity: 1 });
      expect(moveFrame(style, 1), style).toMatchObject({ along: 1, opacity: 1 });
      expect(moveFrame(style, 1).lift, style).toBeCloseTo(0);
      expect(moveFrame(style, 1).scale, style).toBeCloseTo(1);
    }
    expect(moveFrame('slide', 0.5).along).toBeCloseTo(0.5);
    expect(moveFrame('hop', 0.5).lift).toBeCloseTo(0.45);
    expect(moveFrame('blink', 0.5).opacity).toBeCloseTo(0);
    expect(moveFrame('none', 0)).toMatchObject({ along: 1 });
  });
});
