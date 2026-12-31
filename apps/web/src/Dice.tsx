import { useEffect, useState } from 'react';
import type { DiceTerm, GameEvent } from '@campaign-forge/core';

const PREF = 'campaign-forge-dice';
const wanted = () => localStorage.getItem(PREF) !== 'off';
const listeners = new Set<() => void>();

/** Whether this browser shows dice tumbling. Kept per browser, like the volume. */
export function useAnimatedDice(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(wanted);
  useEffect(() => {
    const sync = () => setOn(wanted());
    listeners.add(sync);
    return () => { listeners.delete(sync); };
  }, []);
  return [on, (next) => { localStorage.setItem(PREF, next ? 'on' : 'off'); listeners.forEach((l) => l()); }];
}

// The outline of each die as it lies on the table, in a 100 by 100 box, with the lines that give it facets.
const SHAPES: Record<string, { outline: string; facets: string }> = {
  4: { outline: '50,6 95,88 5,88', facets: 'M50 6L50 88' },
  6: { outline: '14,14 86,14 86,86 14,86', facets: '' },
  8: { outline: '50,4 92,50 50,96 8,50', facets: 'M8 50H92' },
  10: { outline: '50,4 92,42 50,96 8,42', facets: 'M8 42L50 58L92 42M50 58V96' },
  12: { outline: '50,4 79,13 96,38 96,62 79,87 50,96 21,87 4,62 4,38 21,13', facets: 'M50 24L75 42L65 72H35L25 42Z' },
  20: { outline: '50,3 91,26 91,74 50,97 9,74 9,26', facets: 'M50 22L78 68H22ZM50 3V22M91 74L78 68M9 74L22 68' },
};
const shapeFor = (sides: number | 'F') => SHAPES[sides === 'F' ? 6 : [4, 6, 8, 10, 12].includes(sides) ? sides : sides === 100 ? 10 : 20]!;
const face = (sides: number | 'F', value: number) => (sides === 'F' ? (value > 0 ? '+' : value < 0 ? '−' : '') : String(value));
const MAX_DICE = 14;

interface Die { sides: number | 'F'; value: number; kept: boolean }
interface Throw { seq: number; dice: Die[]; more: number; total: number; who: string; label: string }

function read(event: GameEvent): Throw | null {
  const p = event.payload as { terms?: DiceTerm[]; total?: number; label?: string };
  const all = (p.terms ?? []).flatMap((t) => t.rolls.map((r) => ({ sides: t.sides, value: r.value, kept: r.kept })));
  if (!all.length || typeof p.total !== 'number') return null;
  return { seq: event.seq, dice: all.slice(0, MAX_DICE), more: Math.max(0, all.length - MAX_DICE), total: p.total, who: event.actor.name, label: p.label ?? '' };
}

/** One die: it tumbles showing passing numbers, then settles on what was rolled. */
function TumblingDie({ die, index }: { die: Die; index: number }) {
  const still = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const settleAfter = 700 + index * 90;
  const [shown, setShown] = useState<number | null>(null);
  useEffect(() => {
    if (still) return;
    const top = die.sides === 'F' ? 3 : die.sides;
    const flick = setInterval(() => setShown(die.sides === 'F' ? Math.floor(Math.random() * 3) - 1 : 1 + Math.floor(Math.random() * top)), 70);
    const settle = setTimeout(() => { clearInterval(flick); setShown(null); }, settleAfter);
    return () => { clearInterval(flick); clearTimeout(settle); };
  }, []);
  const settled = shown === null;
  const shape = shapeFor(die.sides);
  const best = settled && die.sides !== 'F' && die.value === die.sides, worst = settled && die.value === 1 && die.sides === 20;
  return (
    <span className={`die ${settled ? 'settled' : ''} ${die.kept ? '' : 'dropped'} ${best ? 'best' : ''} ${worst ? 'worst' : ''}`}
      style={{ animationDuration: `${settleAfter}ms`, ['--spin' as string]: `${index % 2 ? -1 : 1}` }}>
      <svg viewBox="0 0 100 100" aria-hidden="true">
        <polygon points={shape.outline} className="die-body" />
        {shape.facets && <path d={shape.facets} className="die-facets" />}
        <text x="50" y={die.sides === 4 ? 66 : 52} className="die-number">{face(die.sides, settled ? die.value : shown)}</text>
      </svg>
    </span>
  );
}

/**
 * Dice thrown across the corner of the table when anyone rolls. What they show is what the server
 * rolled: the tumbling is only for the eye, and the log still has the full breakdown.
 */
export function DiceTray({ lastEvent }: { lastEvent: GameEvent | null }) {
  const [on] = useAnimatedDice();
  const [thrown, setThrown] = useState<Throw | null>(null);
  useEffect(() => {
    if (!on || lastEvent?.type !== 'dice.rolled') return;
    const next = read(lastEvent);
    if (!next) return;
    setThrown(next);
    const t = setTimeout(() => setThrown((now) => (now?.seq === next.seq ? null : now)), 4200);
    return () => clearTimeout(t);
  }, [lastEvent?.seq, on]);
  if (!thrown || !on) return null;
  const landed = 700 + thrown.dice.length * 90;
  return (
    // The log announces the roll to screen readers; this is the same news again, for the eye.
    <div className="dice-tray" key={thrown.seq} aria-hidden="true" onClick={() => setThrown(null)}>
      <div className="dice-thrown">
        {thrown.dice.map((d, i) => <TumblingDie key={i} die={d} index={i} />)}
        {thrown.more > 0 && <span className="dice-more">+{thrown.more} more</span>}
      </div>
      <p className="dice-total" style={{ animationDelay: `${landed}ms` }}>
        <span>{thrown.who}{thrown.label ? `, ${thrown.label}` : ''}</span><strong>{thrown.total}</strong>
      </p>
    </div>
  );
}
