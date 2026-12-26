import { useEffect, useRef, useState } from 'react';
import type { GameEvent } from '@campaign-forge/core';
import { api } from './api';
import { useAction } from './App';
import type { PanelProps } from './Campaign';

interface Report {
  runs: number; draws: number; averageRounds: number; maxRounds: number; ms: number; errors: string[]; sampleLog: string[];
  sides: { side: string; wins: number; winRate: number }[];
  combatants: { name: string; side: string; survivalRate: number; averageHp: number; startingHp: number }[];
}
const pct = (n: number) => `${Math.round(n * 100)}%`;

/** Plays the current fight many times on a scratch copy and shows how it tends to end. */
function Simulation({ base }: { base: string }) {
  const [report, setReport] = useState<Report | null>(null);
  const [runs, setRuns] = useState(50);
  const { error, busy, run } = useAction();
  return (
    <details className="simulation">
      <summary>Simulate this fight</summary>
      <p className="muted">Plays the fight out on a copy, with your scripts and a simple attack-the-enemy script, and counts who wins. Nothing here changes.</p>
      <div className="row">
        <label className="inline">Fights<input className="narrow" type="number" min={1} max={200} value={runs} onChange={(e) => setRuns(Number(e.target.value))} /></label>
        <button disabled={busy} onClick={() => run(async () => setReport(await api('POST', `${base}/simulate`, { runs })))}>{busy ? 'Simulating…' : 'Run simulation'}</button>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {report && (
        <div className="stack" role="status">
          {report.errors.length > 0 && <p className="error">A script failed during the simulation, so treat these numbers with care: {report.errors[0]}</p>}
          <ul className="sim-sides">
            {report.sides.map((s) => (
              <li key={s.side}><span className="sim-name">{s.side}</span><span className="sim-bar"><span style={{ width: pct(s.winRate) }} /></span><span>wins {pct(s.winRate)}</span></li>
            ))}
          </ul>
          <p className="muted">{report.runs} fights, {report.averageRounds} rounds on average{report.draws ? `, ${report.draws} undecided after ${report.maxRounds} rounds` : ''}.</p>
          <table className="sim-table">
            <thead><tr><th>Combatant</th><th>Survives</th><th>Hit points left</th></tr></thead>
            <tbody>
              {report.combatants.map((c, i) => <tr key={i}><td>{c.name}</td><td>{pct(c.survivalRate)}</td><td>{c.averageHp} of {c.startingHp}</td></tr>)}
            </tbody>
          </table>
          <details><summary>One of the fights, blow by blow</summary><ol className="sim-log">{report.sampleLog.map((l, i) => <li key={i}>{l}</li>)}</ol></details>
        </div>
      )}
    </details>
  );
}

export function CombatPanel({ snap, base }: PanelProps) {
  const isGm = snap.role === 'gm';
  const { combat } = snap;
  const { error, run } = useAction();
  const [setup, setSetup] = useState<{ name: string; initiative: number; tokenId: string | null; entityId: string | null; hidden: boolean }[] | null>(null);

  const startSetup = () => {
    const mapId = snap.campaign.activeMapId;
    setSetup(snap.tokens.filter((t) => t.mapId === mapId).map((t) => ({ name: t.label, initiative: 10, tokenId: t.id, entityId: t.entityId, hidden: t.hidden })));
  };
  const current = combat.combatants.find((c) => c.id === combat.currentId);
  const myTurn = !!current?.entityId && snap.entities.find((e) => e.id === current.entityId)?.ownerId === snap.me.id;

  return (
    <section className="panel combat">
      <header className="panel-head">
        <h2>Initiative</h2>
        {combat.active && <span className="round">Round {combat.round}</span>}
      </header>
      {error && <p className="error" role="alert">{error}</p>}
      {combat.active ? (
        <>
          <ol className="order">
            {combat.combatants.map((c) => (
              <li key={c.id} className={c.id === combat.currentId ? 'current' : ''}>
                <span className="init">{c.initiative}</span>
                <span>{c.name}</span>
                {c.hidden && <span className="tag">hidden</span>}
              </li>
            ))}
          </ol>
          {!current && !isGm && <p className="muted">Something you cannot see is taking its turn.</p>}
          <div className="row">
            {(isGm || myTurn) && <button className="primary" onClick={() => run(() => api('POST', `${base}/combat/next`))}>{isGm ? 'Next turn' : 'End my turn'}</button>}
            {isGm && <button onClick={() => run(() => api('POST', `${base}/combat/end`))}>End combat</button>}
          </div>
          {isGm && <Simulation base={base} />}
        </>
      ) : setup ? (
        <form className="stack" onSubmit={(e) => { e.preventDefault(); run(() => api('POST', `${base}/combat/start`, { combatants: setup })).then((ok) => ok && setSetup(null)); }}>
          {setup.map((c, i) => (
            <div className="row" key={i}>
              <input className="grow" value={c.name} aria-label="Name" onChange={(e) => setSetup(setup.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
              <input className="narrow" type="number" value={c.initiative} aria-label={`Initiative for ${c.name}`}
                onChange={(e) => setSetup(setup.map((x, j) => (j === i ? { ...x, initiative: Number(e.target.value) } : x)))} />
              <button type="button" aria-label={`Remove ${c.name}`} onClick={() => setSetup(setup.filter((_, j) => j !== i))}>×</button>
            </div>
          ))}
          <div className="row">
            <button type="button" onClick={() => setSetup([...setup, { name: '', initiative: 10, tokenId: null, entityId: null, hidden: false }])}>Add combatant</button>
            <button className="primary" disabled={!setup.length}>Start combat</button>
            <button type="button" onClick={() => setSetup(null)}>Cancel</button>
          </div>
        </form>
      ) : isGm ? (
        <div className="row"><button onClick={startSetup}>Set up combat</button></div>
      ) : (
        <p className="muted">No combat is running.</p>
      )}
    </section>
  );
}

const DICE = ['d4', 'd6', 'd8', 'd10', 'd12', 'd20', 'd100'];

function LogLine({ e }: { e: GameEvent }) {
  const who = <span className={`who who-${e.actor.type}`}>{e.actor.name}</span>;
  if (e.type === 'dice.rolled') {
    const p = e.payload;
    return (
      <li className="roll">
        {who} rolled {p.label && <em>{p.label}</em>} {p.secret && <span className="tag">secret</span>}
        <div className="roll-line"><span className="roll-detail">{p.text}</span><strong className="roll-total">{p.total}</strong></div>
      </li>
    );
  }
  return <li>{who} <span className="msg">{e.payload.text}</span></li>;
}

export function LogPanel({ snap, base }: PanelProps) {
  const [text, setText] = useState('');
  const { error, run } = useAction();
  const end = useRef<HTMLLIElement>(null);
  const canWrite = snap.role !== 'spectator';
  // Braces matter: an effect must not return scrollIntoView's result (a promise in newer browsers).
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'nearest' });
  }, [snap.log.length]);

  const send = (input: string) => {
    const t = input.trim();
    if (!t) return;
    const m = /^\/(r|roll|gmr)\s+(.+)$/i.exec(t);
    return run(() => (m ? api('POST', `${base}/roll`, { expr: m[2], secret: m[1]!.toLowerCase() === 'gmr' }) : api('POST', `${base}/chat`, { text: t })));
  };

  return (
    <section className="panel log">
      <header className="panel-head"><h2>Log</h2></header>
      <ol className="log-lines" aria-live="polite">
        {snap.log.length === 0 && <li className="muted">Rolls and messages show up here for everyone at the table.</li>}
        {snap.log.map((e) => <LogLine key={e.seq} e={e} />)}
        <li ref={end} aria-hidden />
      </ol>
      {canWrite && (
        <>
          <div className="dice-row">{DICE.map((d) => <button key={d} onClick={() => send(`/r 1${d}`)}>{d}</button>)}</div>
          {error && <p className="error" role="alert">{error}</p>}
          <form className="row" onSubmit={(e) => { e.preventDefault(); const sent = text; setText(''); send(sent)?.then((ok) => !ok && setText(sent)); }}>
            <input className="grow" value={text} onChange={(e) => setText(e.target.value)} placeholder="Message, /r 2d6+3, or !command" aria-label="Message or roll" />
            <button className="primary">Send</button>
          </form>
        </>
      )}
    </section>
  );
}
