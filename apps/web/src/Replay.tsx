import { useEffect, useMemo, useRef, useState } from 'react';
import { applyEvent, type GameEvent, type Snapshot } from '@campaign-forge/core';
import { api } from './api';
import { useAction } from './App';
import { Board } from './Board';
import type { PanelProps } from './Campaign';

interface ReplayData { start: Snapshot; events: GameEvent[]; lastSeq: number; truncated: boolean }

/** A short description of an event for the replay's list. */
export function describeEvent(e: GameEvent): string {
  const p = e.payload ?? {};
  const who = e.actor?.name ?? 'Someone';
  switch (e.type) {
    case 'chat.message': return `${who}: ${p.text}`;
    case 'dice.rolled': return `${who} rolled ${p.expr} = ${p.total}${p.label ? ` (${p.label})` : ''}`;
    case 'token.moved': return `${who} moved ${p.token?.label} to ${p.token?.x}, ${p.token?.y}`;
    case 'token.created': return `${who} placed ${p.token?.label}`;
    case 'token.deleted': return `${who} removed a token`;
    case 'entity.created': return `${who} created the sheet ${p.entity?.name}`;
    case 'entity.updated': return `${who} changed the sheet ${p.entity?.name}`;
    case 'turn.started': return `Round ${p.round}: ${p.combatant?.name ?? 'someone'} is up`;
    case 'combat.started': return `${who} started combat`;
    case 'combat.ended': return `${who} ended combat`;
    case 'time.advanced': return `${who} moved the clock to ${p.date?.text}`;
    case 'session.saved': return `${who} updated the session ${p.session?.title ?? ''}`;
    case 'history.undone': return `${who} undid a change`;
    case 'history.redone': return `${who} redid a change`;
    case 'session.started': return `Session started: ${p.session?.title ?? ''}`;
    case 'session.ended': return `Session ended: ${p.session?.title ?? ''}`;
    default: return `${who}: ${e.type.replace('.', ' ')}`;
  }
}

/** Plays back what happened at the table. Game masters only: it shows everything, hidden things included. */
export function Replay({ snap, base }: PanelProps) {
  const params = new URLSearchParams(location.hash.split('?')[1] ?? '');
  const [range, setRange] = useState<{ from: number; to: number }>({ from: Number(params.get('from')) || Math.max(1, snap.lastSeq - 199), to: Number(params.get('to')) || 0 });
  const [data, setData] = useState<ReplayData | null>(null);
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(2);
  const { error, busy, run } = useAction();
  const frames = useRef<Snapshot[]>([]);
  const list = useRef<HTMLOListElement>(null);

  useEffect(() => {
    setPlaying(false);
    run(async () => {
      const d = await api<ReplayData>('GET', `${base}/replay?from=${range.from}&to=${range.to}`);
      frames.current = [d.start];
      setData(d);
      setIndex(0);
    });
  }, [base, range.from, range.to]);

  // Frame i is the table after the first i events. Frames are built once and kept.
  const frame = useMemo(() => {
    if (!data) return null;
    const f = frames.current;
    while (f.length <= index) f.push(applyEvent(f[f.length - 1]!, data.events[f.length - 1]!));
    return f[index]!;
  }, [data, index]);

  useEffect(() => {
    if (!playing || !data) return;
    if (index >= data.events.length) return setPlaying(false);
    const timer = setTimeout(() => setIndex((i) => Math.min(data.events.length, i + 1)), 1000 / speed);
    return () => clearTimeout(timer);
  }, [playing, index, speed, data]);
  useEffect(() => {
    list.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [index]);

  const total = data?.events.length ?? 0;
  const current = data && index > 0 ? data.events[index - 1]! : null;
  return (
    <div className="replay">
      <div className="replay-bar">
        <label className="inline">Show
          <select value={range.to ? 'custom' : String(snap.lastSeq - range.from + 1)} onChange={(e) => e.target.value !== 'custom' && setRange({ from: Math.max(1, snap.lastSeq - Number(e.target.value) + 1), to: 0 })}>
            {range.to > 0 && <option value="custom">Events {range.from} to {range.to}</option>}
            {[50, 200, 1000, 5000].map((n) => <option key={n} value={n}>The last {n} events</option>)}
            {![50, 200, 1000, 5000].includes(snap.lastSeq - range.from + 1) && !range.to && <option value={snap.lastSeq - range.from + 1}>From event {range.from}</option>}
          </select>
        </label>
        <button className="primary" disabled={!total} onClick={() => { if (index >= total) setIndex(0); setPlaying(!playing); }}>{playing ? 'Pause' : index >= total && total ? 'Play again' : 'Play'}</button>
        <button disabled={index <= 0} onClick={() => { setPlaying(false); setIndex(index - 1); }} aria-label="Step back">◀</button>
        <button disabled={index >= total} onClick={() => { setPlaying(false); setIndex(index + 1); }} aria-label="Step forward">▶</button>
        <input className="grow" type="range" min={0} max={total} value={index} onChange={(e) => { setPlaying(false); setIndex(Number(e.target.value)); }} aria-label="Position in the replay" />
        <span className="replay-pos">{index} of {total}</span>
        <label className="inline">Speed
          <select value={speed} onChange={(e) => setSpeed(Number(e.target.value))}>
            <option value={1}>1 a second</option><option value={2}>2 a second</option><option value={5}>5 a second</option><option value={20}>20 a second</option>
          </select>
        </label>
      </div>
      {error && <p className="error board-error" role="alert">{error}</p>}
      {data?.truncated && <p className="muted board-error">Only the first 5000 events of this stretch are loaded.</p>}
      <div className="table-layout">
        {frame ? <Board snap={frame} base={base} lastEvent={null} readOnly /> : <section className="board-empty"><p>{busy ? 'Loading…' : 'Nothing to replay yet.'}</p></section>}
        <aside className="side">
          <section className="panel">
            <h2>What happened</h2>
            <p className="muted">{current ? new Date(current.ts).toLocaleString() : 'The table as it was before the first event.'}</p>
            <ol className="replay-events" ref={list}>
              {data?.events.slice(Math.max(0, index - 40), index + 40).map((e) => {
                const i = data.events.indexOf(e) + 1;
                return <li key={e.seq}><button aria-current={i === index} className={i > index ? 'later' : ''} onClick={() => { setPlaying(false); setIndex(i); }}>{describeEvent(e)}</button></li>;
              })}
            </ol>
          </section>
        </aside>
      </div>
    </div>
  );
}
